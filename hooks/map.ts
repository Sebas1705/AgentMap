// Pure rules of the map: plan updates, what each model did and what it cost.
import type { Node, Request, Status, Step } from '../types'

const STATUS: Record<string, Status> = { pending: 'pending', in_progress: 'running', completed: 'done' }

/** Applies one update_plan or TodoWrite input to the steps. */
export function plan(steps: Step[], input: Record<string, unknown>): Step[] {
  const items = (input.items ?? input.todos) as { content: string; status: string }[] | undefined
  if (items) return items.map(i => ({ text: i.content, status: STATUS[i.status] ?? 'pending' }))

  const next = steps.map(step => ({ ...step }))
  if (input.advance) {
    const at = next.findIndex(step => step.status === 'running')
    if (next[at]) next[at]!.status = 'done'
    const pending = next.find(step => step.status === 'pending')
    if (pending) pending.status = 'running'
  }
  for (const n of (input.done as number[] | undefined) ?? []) if (next[n - 1]) next[n - 1]!.status = 'done'
  const start = next[((input.start as number | undefined) ?? 0) - 1]
  if (start) start.status = 'running'

  return next
}

/** The plan after every plan call among some tool calls. */
export const planAll = (steps: Step[], uses: readonly { name: string; input: unknown }[]): Step[] =>
  uses.reduce((now, use) => {
    // Closing a turn checks off the step in progress.
    if (/wrap_up$/.test(use.name)) return now.map(step => (step.status === 'running' ? { ...step, status: 'done' as const } : step))
    return /update_plan$|^TodoWrite$/.test(use.name) ? plan(now, (use.input ?? {}) as Record<string, unknown>) : now
  }, steps)

/** The typed words of a prompt: the app puts its own tagged blocks around them. */
export const typed = (text: string): string => text.replace(/<([a-z_-]+)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/\s+/g, ' ').trim()

/** The step new work belongs to: the running one, or -1 for the request itself. */
export const current = (request: Request): number => request.steps.findIndex(step => step.status === 'running')

export const node = (fields: Partial<Node> & Pick<Node, 'id' | 'who' | 'label'>): Node => ({
  step: -1,
  status: 'done',
  fresh: 0,
  cached: 0,
  out: 0,
  total: 0,
  at: 0,
  seconds: 0,
  errors: 0,
  ...fields,
})

const clean = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim()

/** What one tool call was for, in a few words. */
export function action(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const short = name.startsWith('mcp__') ? name.split('__').at(-1)! : name
  const file = clean(i.file_path ?? i.path).split(/[\\/]/).at(-1)
  const what = clean(i.description) || file || clean(i.pattern ?? i.query ?? i.skill ?? i.command ?? i.url ?? i.title)
  return what ? `${short}: ${what}` : short
}

const HOUSEKEEPING = /update_plan|wrap_up|TodoWrite/

/** What a model call did: the tools it asked for, or the answer it wrote. */
export function summary(uses: readonly { name: string; input: unknown }[], answer: string): string {
  const actions = uses.filter(u => !HOUSEKEEPING.test(u.name)).map(u => action(u.name, u.input))
  if (actions.length) return actions.join('; ')
  if (uses.length) return 'updates the plan'
  return clean(answer) ? `replies: ${clean(answer)}` : 'thinking'
}

export const modelName = (id: string): string => {
  const family = /(opus|sonnet|haiku|fable)/i.exec(id)?.[1]
  return family ? `CLAUDE ${family.toUpperCase()}` : clean(id).toUpperCase() || 'CLAUDE'
}

/** The colour family of a model, shared by the diagram and the terminal. */
export function tone(who: string): 'claude' | 'local' | 'codex' | 'cloud' {
  if (who === 'LOCAL') return 'local'
  if (who === 'CODEX') return 'codex'
  // Anything else is Claude's own: a subagent started without a model goes by its type.
  return who.startsWith('FREE CLOUD') ? 'cloud' : 'claude'
}

/** The word that fits the model column of the diagram: a delegated model goes by its family. */
export function tag(n: { who: string; model?: string }): string {
  const [first = '', second] = (n.model?.split('/').at(-1) ?? '').split(/[-:]/)
  const family = first === 'gpt' && second ? `gpt-${second}` : first
  const word = (family || n.who.replace('CLAUDE ', '').replace('FREE CLOUD', 'cloud')).toLowerCase()
  return word.length > 10 ? `${word.slice(0, 9)}…` : word
}

/** What the column leaves out: where a delegated run went and its full model, or a long subagent type. */
export function detail(n: { who: string; model?: string }): string {
  const where = n.who.toLowerCase().replace('claude ', '')
  const model = n.model?.replace(/^.*\//, '')
  if (model) return `${where} · ${model}`
  return where.length > 10 ? where : ''
}

export const workerName = (worker: string): string =>
  worker === 'local' ? 'LOCAL' : worker === 'codex' ? 'CODEX' : worker === 'cloud' ? 'FREE CLOUD' : `FREE CLOUD ${worker}`

type Entry = Record<string, any>

/** Adds this session's work.mjs runs, from its log, to the request that was open when each began. */
export function merge(requests: Request[], log: string, session: string): Request[] {
  const events = log.split('\n').flatMap(line => {
    try {
      const entry = JSON.parse(line) as Entry
      return entry.session === session && entry.id ? [entry] : []
    } catch {
      return []
    }
  })

  let changed = false
  const out = requests.map(request => ({ ...request, nodes: [...request.nodes] }))
  for (const event of events) {
    const known = out.find(r => r.nodes.some(n => n.id === event.id))
    if (event.event === 'start' && !known) {
      const owner = [...out].reverse().find(r => r.at <= Date.parse(event.at))
      if (!owner) continue
      owner.nodes.push(node({ id: event.id, who: workerName(event.worker), model: event.model, label: clean(event.goal ?? event.mode), status: 'running', step: current(owner), at: Date.parse(event.at) }))
      changed = true
    } else if (event.event === 'end' && known) {
      const at = known.nodes.findIndex(n => n.id === event.id)
      const status: Status = event.status === 'pass' ? 'done' : 'failed'
      if (known.nodes[at]!.status === status) continue
      known.nodes[at] = { ...known.nodes[at]!, status, total: event.tokens ?? 0, seconds: event.seconds ?? 0 }
      changed = true
    }
  }

  return changed ? out : requests
}

export const short = (n: number): string => (n >= 1e9 ? `${Math.round(n / 1e6)}M` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n))

export function spent(n: { fresh: number; cached: number; out: number; total: number }): string {
  if (n.total) return `${short(n.total)} tokens`
  if (!n.fresh && !n.cached && !n.out) return ''
  return `${short(n.fresh)} new · ${short(n.cached)} cached · ${short(n.out)} out`
}

/** Totals per model of some nodes. */
export function totals(nodes: Node[]): (Node & { calls: number })[] {
  const byWho = new Map<string, Node & { calls: number }>()
  for (const n of nodes) {
    const key = `${n.who} ${n.model ?? ''}`
    const sum = byWho.get(key) ?? { ...node({ id: key, who: n.who, model: n.model, label: '' }), calls: 0 }
    sum.calls += 1
    sum.fresh += n.fresh
    sum.cached += n.cached
    sum.out += n.out
    sum.total += n.total
    byWho.set(key, sum)
  }
  return [...byWho.values()]
}

export const duration = (seconds: number): string =>
  seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m` : seconds >= 60 ? `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s` : `${Math.round(seconds)}s`

/** Time between the first and last thing of a group, counting how long a delegated run went on. */
export function elapsed(nodes: Node[]): number {
  const timed = nodes.filter(n => n.at)
  if (!timed.length) return 0
  return (Math.max(...timed.map(n => n.at + n.seconds * 1000)) - Math.min(...timed.map(n => n.at))) / 1000
}

/** What is known about a group beyond tokens: time, calls, the largest context read and failed tools. */
export function facts(nodes: Node[]): string {
  const context = Math.max(0, ...nodes.map(n => n.fresh + n.cached))
  const errors = nodes.reduce((sum, n) => sum + n.errors, 0)
  const seconds = elapsed(nodes)
  return [
    seconds ? duration(seconds) : '',
    nodes.length ? `${nodes.length} ${nodes.length === 1 ? 'call' : 'calls'}` : '',
    context ? `context ${short(context)}` : '',
    errors ? `${errors} ${errors === 1 ? 'failure' : 'failures'}` : '',
  ].filter(Boolean).join(' · ')
}

/** Breaks a text into lines of at most `width` characters, cutting a word only when it is longer than a line. */
export function wrap(value: string, width: number, most = 6): string[] {
  const max = Math.max(8, width)
  const lines: string[] = []
  let line = ''
  for (let word of value.replace(/[*`#]/g, '').split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > max) {
      lines.push(line)
      line = ''
    }
    while (word.length > max) {
      lines.push(word.slice(0, max))
      word = word.slice(max)
    }
    line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  if (lines.length > most) return [...lines.slice(0, most - 1), `${lines[most - 1]!.slice(0, max - 1)}…`]
  return lines.length ? lines : ['']
}

/**
 * The history just rebuilt plus what happened live since the reading started: those requests and calls may not be in
 * the files that were read. A call that is in both is told apart by its token counts, as the ids differ.
 */
export function joinLive(rebuilt: Request[], live: Request[], since: number): Request[] {
  const out = rebuilt.map(request => ({ ...request, nodes: [...request.nodes] }))
  const key = (n: Node) => (n.out ? `${n.fresh}/${n.cached}/${n.out}` : n.id)
  const known = new Set(out.flatMap(r => r.nodes.map(key)))
  for (const request of live) {
    const missing = request.nodes.filter(n => n.at >= since && !known.has(key(n)))
    const last = out.at(-1)
    if (request.at >= since && last?.text !== request.text) out.push({ ...request, nodes: missing })
    else if (last) last.nodes.push(...missing)
  }
  return out
}

export const MARK: Record<Status, string> = { pending: '○', running: '◐', done: '●', failed: '✕' }
