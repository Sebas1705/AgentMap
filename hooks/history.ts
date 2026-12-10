// Rebuilds the map from what Claude Code already wrote to disk: no model is called, so it costs no tokens.
import type { Request } from '../types'
import { current, merge, modelName, node, planAll, summary, typed, workerName } from './map'

type Line = Record<string, any>

const parse = (text: string): Line[] =>
  text.split('\n').flatMap(line => {
    try {
      return [JSON.parse(line) as Line]
    } catch {
      return []
    }
  })

type Call = { id: string; time: number; side: boolean; model: string; usage: Line; uses: { id: string; name: string; input: unknown }[]; answer: string }

/** The tool calls that ended in an error, by id. */
const failures = (lines: Line[]): Set<string> =>
  new Set(
    lines.flatMap(line =>
      line.type === 'user' && Array.isArray(line.message?.content)
        ? line.message.content.filter((c: Line) => c.type === 'tool_result' && c.is_error).map((c: Line) => String(c.tool_use_id))
        : [],
    ),
  )

/** One call per message id: a streamed answer is written block by block, the last line carrying the final usage. */
function calls(lines: Line[], side: boolean): Call[] {
  const byId = new Map<string, Call>()
  for (const line of lines) {
    const message = line.message
    if (line.type !== 'assistant' || !message?.usage || message.model === '<synthetic>') continue
    const id = String(message.id ?? line.uuid)
    const call = byId.get(id) ?? { id, time: Date.parse(line.timestamp), side: side || !!line.isSidechain, model: message.model, usage: {}, uses: [], answer: '' }
    call.usage = message.usage
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === 'tool_use') call.uses.push({ id: block.id, name: block.name, input: block.input })
      if (block.type === 'text') call.answer += block.text
    }
    byId.set(id, call)
  }
  return [...byId.values()]
}

const asked = (line: Line): string | null => {
  if (line.type !== 'user' || line.isMeta || line.isSidechain || line.origin?.kind !== 'human') return null
  const content = line.message?.content
  const text = typeof content === 'string' ? content : (content ?? []).filter((c: Line) => c.type === 'text').map((c: Line) => c.text).join(' ')
  return typed(text ?? '') || null
}

/** A subagent's transcript and the id of the tool call that launched it, when its metadata says so. */
export type Side = { text: string; spawnedBy?: string }

/** Every request of a session, from its transcript, its subagents' transcripts and the work log. */
export function history(main: string, sides: Side[], log: string, session: string): Request[] {
  const failed = new Set([main, ...sides.map(side => side.text)].flatMap(text => [...failures(parse(text))]))
  const events = [
    ...parse(main).flatMap(line => {
      const text = asked(line)
      return text === null ? [] : [{ time: Date.parse(line.timestamp), text }]
    }),
    ...calls(parse(main), false).map(call => ({ time: call.time, call })),
    ...sides.flatMap(side => calls(parse(side.text), true).map(call => ({ time: call.time, call, spawnedBy: side.spawnedBy }))),
    ...parse(log)
      .filter(entry => entry.event === 'start' && entry.session === session)
      .map(run => ({ time: Date.parse(run.at), run })),
  ].sort((a, b) => a.time - b.time) as { time: number; text?: string; call?: Call; spawnedBy?: string; run?: Line }[]

  const requests: Request[] = []
  // Where each tool call was made, so that what a subagent does goes under the step that launched it.
  const origin = new Map<string, { request: Request; step: number }>()
  for (const event of events) {
    if (event.text !== undefined) {
      // Only an unfinished plan carries over to the next message.
      const before = requests.at(-1)?.steps ?? []
      const steps = before.some(step => step.status !== 'done') ? before : []
      requests.push({ at: event.time, text: event.text.slice(0, 600), steps, nodes: [] })
      continue
    }
    const from = origin.get(event.spawnedBy ?? '')
    const request = from?.request ?? requests.at(-1)
    if (!request) continue
    if (event.run) {
      request.nodes.push(node({ id: event.run.id, who: workerName(event.run.worker), model: event.run.model, label: String(event.run.goal ?? event.run.mode), status: 'running', step: current(request), at: event.time }))
      continue
    }
    const call = event.call!
    if (!call.side) request.steps = planAll(request.steps, call.uses)
    const step = from?.step ?? current(request)
    for (const use of call.uses) origin.set(use.id, { request, step })
    request.nodes.push(
      node({
        id: call.id,
        who: modelName(call.model),
        label: `${call.side ? '(subagente) ' : ''}${summary(call.uses, call.answer)}`.slice(0, 300),
        at: call.time,
        errors: call.uses.filter(u => failed.has(u.id)).length,
        step,
        fresh: (call.usage.input_tokens ?? 0) + (call.usage.cache_creation_input_tokens ?? 0),
        cached: call.usage.cache_read_input_tokens ?? 0,
        out: call.usage.output_tokens ?? 0,
      }),
    )
  }

  return merge(requests, log, session)
}
