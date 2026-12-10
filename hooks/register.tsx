import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Node, Request, Stats } from '../types'
import { draw, summaryCard } from './draw'
import { history } from './history'
import { MARK, current, joinLive, merge, modelName, node, planAll, spent, summary, typed } from './map'

const PANE = 'agent-map'
const requests = atom({ plugin: 'agent-map', key: 'requests' } as const, [], { shape: 'requests-4' })
// Which page of requests the pane shows: 0 holds the newest.
const page = atom({ plugin: 'agent-map', key: 'page' } as const, 0)
const PAGE = 10
const isFolded = atom({ plugin: 'agent-map', key: 'folded' } as const, false)
const global = atom({ plugin: 'agent-map', key: 'stats' } as const, null as Stats | null, { shape: 'stats-2' })

const blank = (text: string): Request => ({ at: Date.now(), text, steps: [], nodes: [] })

/** Changes the open request, opening one if work ran before any prompt was seen. */
const onLast = (list: Request[], change: (r: Request) => Request): Request[] => {
  const last = list.at(-1) ?? blank('(antes de abrir el mapa)')
  return [...list.slice(0, -1), change(last)]
}

const retag = (list: Request[], id: string, patch: Partial<Node>): Request[] =>
  list.map(r => ({ ...r, nodes: r.nodes.map(n => (n.id === id ? { ...n, ...patch } : n)) }))

// A read returns at most 4 MiB: a long transcript is read in pieces.
const PIECE = 4_000_000

const isWanted = (line: string) => line.includes('"type":"assistant"') || line.includes('"kind":"human"') || line.includes('"is_error":true')

/** Replaces the map with the one rebuilt from disk. Says what it did, for the button and the command. */
const load = async ($: EngineInterface): Promise<string> => {
  const since = Date.now()
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const base = (await $.env.get('LOCALAPPDATA')) ?? home
  // Asked to the engine: the variable that shells get is not set where a mod runs.
  const session = await $.session.id()
  if (!home) return 'No encuentro tu carpeta de usuario.'

  // Piece by piece, keeping only the lines the map is made of: tool results are most of a transcript.
  const lines = async (path: string) => {
    const { size } = await $.fs.stat(path)
    const wanted: string[] = []
    let rest = ''
    for (let from = 0; from < size; from += PIECE) {
      const found = (rest + (await $.fs.read(path, { offset: from, length: PIECE }))).split('\n')
      rest = found.pop() ?? ''
      wanted.push(...found.filter(isWanted))
    }
    if (isWanted(rest)) wanted.push(rest)
    return wanted.join('\n')
  }

  const projects = `${home}/.claude/projects`
  for (const entry of await $.fs.list(projects).catch(() => [])) {
    const file = `${projects}/${entry.name}/${session}.jsonl`
    const main = await lines(file).catch(() => null)
    if (main === null) continue
    const folder = `${projects}/${entry.name}/${session}/subagents`
    const agents = (await $.fs.list(folder).catch(() => [])).filter(a => a.name.endsWith('.jsonl'))
    const sides = await Promise.all(
      agents.map(async a => {
        const meta = await $.fs.read(`${folder}/${a.name.replace('.jsonl', '.meta.json')}`).catch(() => '{}')
        return { text: await lines(`${folder}/${a.name}`).catch(() => ''), spawnedBy: /"toolUseId":"([^"]+)"/.exec(meta)?.[1] }
      }),
    )
    const log = await $.fs.read(`${base}/AgentStack/work-log.jsonl`).catch(() => '')
    const list = history(main, sides, log, session)
    if (!list.length) return 'El historial aún no tiene peticiones.'
    await update($, requests, now => joinLive(list, now, since))
    await update($, page, () => 0)
    return `Historial cargado: ${list.length} peticiones.`
  }
  return 'No encuentro el historial de esta sesión.'
}

/** Refreshes the global summary: a script reads the transcripts, only the ones that changed since last time. */
const loadStats = async ($: EngineInterface) => {
  const base = (await $.env.get('LOCALAPPDATA')) ?? (await $.env.get('HOME'))
  const ran = await $.process.run(['node', `${$.plugin.root}/scripts/stats.mjs`, `${base}/AgentStack`], { timeoutMs: 120_000 })
  if (ran.exitCode !== 0) return
  const { rateLimits } = await $.session.usage()
  const found = JSON.parse(ran.stdout) as Omit<Stats, 'limits'>
  await update($, global, () => ({ ...found, limits: rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })) }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'mapa-agentes', description: 'Mapa del plan, qué hace cada modelo y cuánto gasta' })

    const base = (await $.env.get('LOCALAPPDATA')) ?? (await $.env.get('HOME'))
    if (base) {
      $.clock.every(2000, async () => {
        const list = await read($, requests)
        if (!list.length) return
        const session = await $.session.id()
        const log = await $.fs.read(`${base}/AgentStack/work-log.jsonl`).catch(() => '')
        if (merge(list, log, session) !== list) await update($, requests, now => merge(now, log, session))
      })
    }

    return next(e)
  })

  on('command.run', { command: 'mapa-agentes' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Mapa de agentes' })
    // Not awaited: the first reading of every transcript takes some seconds.
    void loadStats($).catch(() => {})
    return { text: `Mapa abierto. ${await load($)}` }
  })

  on('prompt.submit', async ($, e, next) => {
    const text = typed(e.text)
    if (!e.isMeta && text && !text.startsWith('/'))
      await update($, requests, list => [...list, blank(text.slice(0, 600))])
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    if (!input.agentId && /update_plan$|wrap_up$|^TodoWrite$/.test(e.tool))
      await update($, requests, list => onLast(list, r => ({ ...r, steps: planAll(r.steps, [{ name: e.tool, input }]) })))
    return next(e)
  })

  // One model request of any loop: what it did and what it cost.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const usage = result.usage
    await update($, requests, list =>
      onLast(list, r => {
        const owner = e.agentId ? r.nodes.find(n => n.id === e.agentId) : undefined
        const steps = e.agentId ? r.steps : planAll(r.steps, result.toolUses)
        const call = node({
          id: `${e.turnId}-${e.index}`,
          who: modelName(usage?.model ?? e.model),
          label: `${owner ? '(subagente) ' : ''}${summary(result.toolUses, result.answer)}`.slice(0, 500),
          at: Date.now(),
          step: owner ? owner.step : current({ ...r, steps }),
          fresh: (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
          cached: usage?.cache_read_input_tokens ?? 0,
          out: usage?.output_tokens ?? 0,
        })
        return { ...r, nodes: [...r.nodes, call] }
      }),
    )
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const id = e.tool_use_id
    await update($, requests, list =>
      onLast(list, r => ({
        ...r,
        nodes: [...r.nodes, node({ id, who: modelName(e.model ?? e.subagentType), label: `lanza subagente: ${e.description}`, status: 'running', step: current(r), at: Date.now() })],
      })),
    )
    const result = await next(e)
    // The spawn resolves once the agent started: its id ties its later calls and its end to this node.
    const agentId = (result as { agentId?: string }).agentId
    if (agentId) await update($, requests, list => retag(list, id, { id: agentId }))
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const { agentId } = e as unknown as { agentId?: string }
    if (agentId) await update($, requests, list => retag(list, agentId, { status: 'done' }))
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const list = await read($, requests)
    const stats = await read($, global)
    const folded = await read($, isFolded)
    const fold = () => update($, isFolded, now => !now)
    const reload = async () => {
      $.ui.toast(await load($).catch(() => 'No pude leer el historial.'))
      await loadStats($).catch(() => $.ui.toast('No pude calcular el resumen global.'))
    }

    const pages = Math.max(1, Math.ceil(list.length / PAGE))
    const shown = Math.min(await read($, page), pages - 1)
    const end = list.length - shown * PAGE
    // Newest request first; inside each one, things run top to bottom.
    const visible = list.slice(Math.max(0, end - PAGE), end).reverse()
    const where = `peticiones ${Math.max(0, end - PAGE) + 1}–${end} de ${list.length}`
    const older = () => update($, page, () => Math.min(shown + 1, pages - 1))
    const newer = () => update($, page, () => Math.max(shown - 1, 0))

    if (e.surface !== 'terminal') {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      const nav = (at: string) => (
        <Box flexDirection="row" gap={1}>
          {shown > 0 && <Button key={`newer-${at}`} label="‹ Más recientes" onPress={newer} />}
          {shown < pages - 1 && <Button key={`older-${at}`} label="Más antiguas ›" onPress={older} />}
        </Box>
      )
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <Button key="fold" label={folded ? '▸ Resumen global' : '▾ Resumen global'} onPress={fold} />
            {/* Folded, the limits stay in sight. */}
            {folded && stats && <Text dimColor>{stats.limits.map(l => `${l.kind === 'five_hour' ? '5h' : l.kind === 'seven_day' ? 'semana' : l.kind} ${Math.round(l.percentUsed)}%`).join(' · ')}</Text>}
          </Box>
          {!folded && (stats ? <Svg source={summaryCard(stats, e.props.bodyColumns).source} alt="Resumen global de uso de Claude" /> : <Text dimColor>Calculando el resumen global…</Text>)}
          <Box flexDirection="row" justifyContent="space-between">
            <Text dimColor>{list.length ? where : '$ mapa-agentes'}</Text>
            <Button key="reload" label="↻ Recargar" onPress={reload} />
          </Box>
          {nav('top')}
          {(visible.length ? visible.flatMap(r => draw([r], e.props.bodyColumns).sources) : draw([], e.props.bodyColumns).sources).map(source => (
            <Svg source={source} alt="Petición, pasos del plan y consumo de cada modelo" />
          ))}
          {nav('bottom')}
        </Box>
      )
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        <Button key="reload" label="Recargar historial" onPress={reload} />
        {list.length === 0 && <Text>Todavía no hay peticiones.</Text>}
        {stats && <Text>{`Global: ${stats.sessions} sesiones · ${stats.all.prompts} peticiones · hoy ${stats.today.calls} llamadas`}</Text>}
        {list.length > 0 && <Text dimColor>{where}</Text>}
        {shown > 0 && <Button key="newer" label="Más recientes" onPress={newer} />}
        {shown < pages - 1 && <Button key="older" label="Más antiguas" onPress={older} />}
        {visible.map(r => (
          <Box flexDirection="column" marginTop={1}>
            <Text bold wrap="wrap">{`◆ ${r.text}`}</Text>
            {r.steps.map((s, i) => (
              <Text wrap="wrap">{`  ${MARK[s.status]} ${i + 1}. ${s.text}`}</Text>
            ))}
            {r.nodes.map(n => (
              <Text wrap="wrap">{`    ${MARK[n.status]} [${n.who}] ${n.label} · ${spent(n)}`}</Text>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}
