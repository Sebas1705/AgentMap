import { expect, test } from 'claude-code/testing'

import { draw, summaryCard } from './draw'
import { history } from './history'
import { detail, facts, joinLive, merge, modelName, node, plan, planAll, spent, summary, tag, tone, totals, workerName, wrap } from './map'

const request = {
  at: Date.parse('2026-01-01T00:00:00Z'),
  text: 'add <tests>',
  steps: [
    { text: 'write them', status: 'done' as const },
    { text: 'review them', status: 'running' as const },
  ],
  nodes: [
    node({ id: 'a', who: 'CODEX', label: 'edge cases', step: 0, total: 34000 }),
    node({ id: 'b', who: 'CLAUDE OPUS', label: 'Read: map.ts', step: 0, fresh: 1200, cached: 50000, out: 300 }),
    node({ id: 'c', who: 'LOCAL', label: 'find files', step: 1, status: 'running' }),
  ],
}

const PANE = {
  plugin: 'agent-map',
  component: 'Pane',
  requestId: 'agent-map',
  props: { title: 'Agent map', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

test('plan updates follow the app semantics', () => {
  let steps = plan([], { items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }] })
  steps = plan(steps, { advance: true })
  expect(steps.map(s => s.status)).toEqual(['done', 'running'])
  expect(plan(steps, { done: [2], start: 1 }).map(s => s.status)).toEqual(['running', 'done'])
})

test('long texts go on to further lines without losing words', () => {
  expect(wrap('one two three four', 8)).toEqual(['one two', 'three', 'four'])
  expect(wrap('abcdefghijklmno', 8)).toEqual(['abcdefgh', 'ijklmno'])
  const long = 'word '.repeat(30).trim()
  const source = draw([{ ...request, text: long }], 45).sources.join('')
  expect(source.match(/word/g)!.length).toBe(30)
})

test('a group says its time, calls, context and failures', () => {
  const nodes = [node({ id: 'a', who: 'CLAUDE OPUS', label: 'x', at: 1000, fresh: 1000, cached: 9000, errors: 1 }), node({ id: 'b', who: 'CODEX', label: 'y', at: 31000, seconds: 60 })]
  expect(facts(nodes)).toBe('1m 30s · 2 calls · context 10K · 1 failure')
})

test('wrapping up closes the step in progress', () => {
  const steps = [{ text: 'a', status: 'running' as const }, { text: 'b', status: 'pending' as const }]
  expect(planAll(steps, [{ name: 'mcp__a__wrap_up', input: {} }]).map(s => s.status)).toEqual(['done', 'pending'])
})

test('a model call says what it did, who did it and what it cost', () => {
  expect(summary([{ name: 'Read', input: { file_path: 'C:\\a\\map.ts' } }, { name: 'mcp__x__update_plan', input: {} }], '')).toBe('Read: map.ts')
  expect(summary([], 'done')).toBe('replies: done')
  expect(modelName('claude-opus-5-5')).toBe('CLAUDE OPUS')
  expect(workerName('groq')).toBe('FREE CLOUD groq')
  expect(spent(request.nodes[1]!)).toBe('1K new · 50K cached · 300 out')
  expect(totals(request.nodes).map(t => [t.who, t.calls])).toEqual([['CODEX', 1], ['CLAUDE OPUS', 1], ['LOCAL', 1]])
})

test('a delegated run is named by its model, in a word that fits its column', () => {
  const log = '{"event":"start","id":"a","session":"s","worker":"cloud","model":"gemini/gemini-3-flash-preview","at":"2026-01-01T00:01:00Z"}'
  const [run] = merge([{ at: request.at, text: 'x', steps: [], nodes: [] }], log, 's')[0]!.nodes
  expect([tag(run!), detail(run!), tone(run!.who)]).toEqual(['gemini', 'free cloud · gemini-3-flash-preview', 'cloud'])
  expect(tag({ who: 'LOCAL', model: 'ollama-local/gpt-oss:20b' })).toBe('gpt-oss')
  expect(tag({ who: 'FREE CLOUD' })).toBe('cloud')
  expect(tag({ who: 'GENERAL-PURPOSE' })).toBe('general-p…')
  expect(tone('GENERAL-PURPOSE')).toBe('claude')
  expect(detail({ who: 'CLAUDE OPUS' })).toBe('')
  const source = draw([{ ...request, nodes: [run!] }]).sources.join('')
  for (const part of ['>gemini</text>', 'free cloud · gemini-3-flash-preview', 'Σ free cloud · gemini-3-flash-preview ×1']) expect(source).toContain(part)
})

test('runs of this session join the open request and end', () => {
  const open = [{ at: request.at, text: 'x', steps: [], nodes: [] }]
  const log = [
    '{"event":"start","id":"a","session":"s","worker":"codex","goal":"tests","at":"2026-01-01T00:01:00Z"}',
    '{"event":"start","id":"b","session":"other","worker":"local","at":"2026-01-01T00:01:00Z"}',
    '{"event":"end","id":"a","session":"s","status":"pass","tokens":5000}',
    'broken',
  ].join('\n')
  const out = merge(open, log, 's')
  expect(out[0]!.nodes.map(n => [n.who, n.status, n.total])).toEqual([['CODEX', 'done', 5000]])
  expect(merge(out, log, 's')).toBe(out)
})

test('the diagram shows each action, the cost of a finished step and escapes text', () => {
  const { sources, height } = draw([request])
  const source = sources.join('')
  for (const part of ['add &lt;tests&gt;', 'edge cases', '34K tokens', 'Σ codex ×1', 'running', 'total', 'prefers-color-scheme'])
    expect(source).toContain(part)
  expect(height > 300).toBe(true)
  expect(source.length < 131072).toBe(true)
  expect(source).not.toContain('<rect')
  expect(draw([request], 45).width).toBe(360)
  expect(draw([request], 300).width).toBe(900)
})

test('the desktop gets the diagram and the terminal gets text', async ($, on) => {
  on('state.get', (_, e) => (JSON.stringify(e).includes('"folded"') ? { value: { value: undefined, version: 0 } } : JSON.stringify(e).includes('"stats"') ? { value: { value: undefined, version: 0 } } : JSON.stringify(e).includes('"page"') ? { value: { value: 0, version: 1 } } : { value: { value: { shape: 'requests-4', value: [request] }, version: 1 } }))
  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await desktop.find({ type: 'Svg' }))?.props.source).toContain('edge cases')
  await desktop.unmount()
  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await terminal.find({ type: 'Text', text: /CODEX\]/ }))?.text).toContain('34K')
  await terminal.unmount()
})

const line = (value: unknown) => JSON.stringify(value)
const said = (at: string, content: string) => line({ type: 'user', origin: { kind: 'human' }, timestamp: at, message: { content } })
const did = (at: string, id: string, content: unknown[], output: number) =>
  line({ type: 'assistant', timestamp: at, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: output }, content } })

test('the history rebuilds requests, plan, actions and delegated runs once each', () => {
  const main = [
    said('2026-01-01T10:00:00Z', '<system-reminder>x</system-reminder> write tests'),
    did('2026-01-01T10:00:01Z', 'm1', [{ type: 'tool_use', name: 'mcp__a__update_plan', input: { items: [{ content: 'write', status: 'in_progress' }] } }], 1),
    did('2026-01-01T10:00:01Z', 'm1', [{ type: 'tool_use', name: 'Read', input: { file_path: '/a/map.ts' } }], 50),
    'broken',
  ].join('\n')
  const log = [
    '{"event":"start","id":"r","session":"s","worker":"codex","goal":"tests","at":"2026-01-01T10:00:02Z"}',
    '{"event":"end","id":"r","session":"s","status":"pass","tokens":900,"at":"2026-01-01T10:01:00Z"}',
  ].join('\n')
  const out = history(main, [{ text: did('2026-01-01T10:00:03Z', 'a1', [{ type: 'text', text: 'seen' }], 7) }], log, 's')
  expect(out.length).toBe(1)
  expect(out[0]!.text).toBe('write tests')
  expect(out[0]!.nodes.map(n => [n.who, n.label, n.step, n.out || n.total])).toEqual([
    ['CLAUDE OPUS', 'Read: map.ts', 0, 50],
    ['CODEX', 'tests', 0, 900],
    ['CLAUDE OPUS', '(subagente) replies: seen', 0, 7],
  ])
})

test('the command loads the history of the session the engine names', async ($, on) => {
  const main = [said('2026-01-01T10:00:00Z', 'hello'), did('2026-01-01T10:00:01Z', 'm1', [{ type: 'text', text: 'seen' }], 3)].join(String.fromCharCode(10))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? '/home/a' : undefined }))
  on('session.id', () => ({ value: 's' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.list', (_, e) => ({ value: e.path?.endsWith('projects') ? [{ name: 'p', kind: 'dir' }] : [] }))
  on('fs.stat', () => ({ value: { kind: 'file', size: main.length, mtimeMs: 0, isLink: false } }))
  on('fs.read', (_, e) => (e.path.endsWith('s.jsonl') ? { value: main } : { value: '' }))

  const ran = await $.command.run({ command: 'agent-map', args: '' })
  expect(JSON.stringify(ran)).toContain('History loaded: 1 requests')
})

test('every request is kept, a long one split so each drawing fits', () => {
  const many = Array.from({ length: 900 }, (_, i) => node({ id: `n${i}`, who: 'CLAUDE OPUS', label: `action ${i} ${'x'.repeat(200)}`, at: i + 1 }))
  const { sources } = draw([{ at: 1, text: 'long', steps: [], nodes: many }], 80)
  expect(sources.length > 1).toBe(true)
  expect(sources.every(s => s.length < 131072)).toBe(true)
  expect(sources.join('').match(/action /g)!.length).toBe(900)
})

test('a subagent hangs from the step that launched it, even after the plan moved on', () => {
  const plan = (at: string, id: string, items: unknown[]) => did(at, id, [{ type: 'tool_use', id, name: 'mcp__a__update_plan', input: { items } }], 1)
  const two = (a: string, b: string) => [{ content: 'one', status: a }, { content: 'two', status: b }]
  const main = [
    said('2026-01-01T10:00:00Z', 'do it'),
    plan('2026-01-01T10:00:01Z', 'p1', two('in_progress', 'pending')),
    did('2026-01-01T10:00:02Z', 'm1', [{ type: 'tool_use', id: 'spawn', name: 'Agent', input: { description: 'x' } }], 2),
    plan('2026-01-01T10:00:03Z', 'p2', two('completed', 'in_progress')),
  ].join(String.fromCharCode(10))
  const side = { text: did('2026-01-01T10:00:09Z', 's1', [{ type: 'text', text: 'ready' }], 3), spawnedBy: 'spawn' }
  expect(history(main, [side], '', 's')[0]!.nodes.at(-1)!.step).toBe(0)
})

test('a reload keeps what happened while it was reading, once', () => {
  const call = (id: string, at: number, out: number) => node({ id, who: 'CLAUDE OPUS', label: id, at, out })
  const rebuilt = [{ at: 1, text: 'a', steps: [], nodes: [call('m1', 2, 10)] }]
  const live = [
    { at: 1, text: 'a', steps: [], nodes: [call('old', 3, 5), call('t-1', 101, 10), call('t-2', 102, 20)] },
    { at: 103, text: 'new one', steps: [], nodes: [] },
  ]
  const joined = joinLive(rebuilt, live, 100)
  expect(joined.map(r => r.text)).toEqual(['a', 'new one'])
  expect(joined[0]!.nodes.map(n => n.id)).toEqual(['m1', 't-2'])
})

test('a drawn request says its date', () => {
  const at = new Date(2026, 2, 5, 10, 0).getTime()
  expect(draw([{ at, text: 'x', steps: [], nodes: [] }]).sources[0]).toContain('5 Mar')
})

test('the summary shows the limits, the spans, the models and the workers', () => {
  const span = { calls: 3, prompts: 2, fresh: 1000, cached: 5000, out: 200 }
  const { source } = summaryCard({ limits: [{ kind: 'five_hour', percentUsed: 82 }], sessions: 4, days: 2, first: 0, today: span, week: span, all: span, models: { opus: span }, workers: { codex: { runs: 1, tokens: 9 } } })
  for (const part of ['4 sessions', '5h session', '82%', 'class="failed"', 'opus  100%', 'codex ×1', '<rect']) expect(source).toContain(part)
})

test('the summary folds away and comes back with its button', async ($, on) => {
  on('env.get', () => ({ value: undefined }))
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const label = async () => (await pane.find({ type: 'Button', key: 'fold' }))?.props.label
  expect(await label()).toBe('▾ Global summary')
  await pane.press({ key: 'fold' })
  expect(await label()).toBe('▸ Global summary')
  await pane.press({ key: 'fold' })
  expect(await label()).toBe('▾ Global summary')
  await pane.unmount()
})
