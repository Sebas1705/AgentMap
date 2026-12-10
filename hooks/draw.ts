// The diagram as a terminal timeline, read top to bottom: a time column, then fixed indents for request, step and action.
// Every piece is placed by its own x, because a viewer may collapse the spaces that would otherwise indent it.
import type { Request, Status, Node, Span as Usage, Stats } from '../types'
import { duration, facts, short, spent, totals, tone, wrap } from './map'

// One Svg source holds at most 131072 characters: a very long request goes on in a further one.
const MOST = 110_000
const CHAR = 7.2
const LINE = 18
const MARK: Record<Status, string> = { pending: '○', running: '◐', done: '✔', failed: '✘' }

const STYLE = `<style>
text{font-family:'Cascadia Code','Cascadia Mono',Consolas,monospace;font-size:12px;white-space:pre}
.ink{fill:#1f2328}.dim{fill:#6e7781}.rail{fill:#afb8c1}.claude{fill:#8250df}.local{fill:#1a7f37}.codex{fill:#0969da}.cloud{fill:#9a6700}
.pending{fill:#6e7781}.running{fill:#bc4c00}.done{fill:#1a7f37}.failed{fill:#cf222e}.b{font-weight:700}.big{font-size:22px;font-weight:700}.small{font-size:10px}.track{fill:#eaeef2}.tile{fill:#f6f8fa}.soft{fill:#c3a6f0}.guide{stroke:#d0d7de}
@media (prefers-color-scheme:dark){
.ink{fill:#e6edf3}.dim{fill:#8b949e}.rail{fill:#484f58}.claude{fill:#bc8cff}.local{fill:#56d364}.codex{fill:#58a6ff}.cloud{fill:#e3b341}
.pending{fill:#8b949e}.running{fill:#f0883e}.done{fill:#56d364}.failed{fill:#ff7b72}.guide{stroke:#30363d}.track{fill:#30363d}.tile{fill:#262b33}.soft{fill:#6e4fb0}}
</style>`

const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

// Where each level starts, in pixels. The time column sits left of all of them.
const AT = { time: 4, request: 48, step: 60, action: 84, label: 144 }

const clock = (at: number) => (at ? new Date(at).toTimeString().slice(0, 5) : '')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Day and month, in the machine's time zone. */
export const day = (at: number) => (at ? `${new Date(at).getDate()} ${MONTHS[new Date(at).getMonth()]}` : '')
const name = (who: string) => who.toLowerCase().replace('claude ', '')

const KIND: Record<string, string> = { five_hour: '5h session', seven_day: 'week' }
const SERIES = ['claude', 'codex', 'local', 'cloud']

/** The dashboard above the map: plan limits, usage by span, output by day, by model and by delegated worker. */
export function summaryCard(stats: Stats, columns = 80): { source: string; height: number } {
  const width = Math.min(900, Math.max(340, Math.round(columns * 8)))
  const inner = width - 8
  const parts: string[] = []
  let y = 4

  const text = (x: number, at: number, value: string, style: string, extra = '') =>
    parts.push(`<text x="${x}" y="${at}" class="${style}"${extra}>${escape(value)}</text>`)
  const box = (x: number, at: number, w: number, h: number, style: string) =>
    parts.push(`<rect x="${x.toFixed(1)}" y="${at.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${h.toFixed(1)}" rx="3" class="${style}"/>`)
  const title = (value: string) => {
    y += 26
    text(4, y, value, 'dim b')
    y += 8
  }
  /** A labelled horizontal bar: the share is between 0 and 1. */
  const meter = (label: string, share: number, value: string, style: string) => {
    const start = 4 + 11 * CHAR
    const room = Math.max(60, inner - 11 * CHAR - 13 * CHAR)
    text(4, y + 11, label, 'ink')
    box(start, y + 2, room, 11, 'track')
    box(start, y + 2, room * Math.min(1, share), 11, style)
    text(width - 4, y + 11, value, 'dim', ' text-anchor="end"')
    y += 19
  }

  y += 14
  const since = stats.first ? ` · since ${day(stats.first)} ${new Date(stats.first).getFullYear()}` : ''
  text(4, y, `${stats.sessions} sessions · ${stats.days} days of use${since}`, 'ink b')

  if (stats.limits.length) {
    title('PLAN LIMITS')
    for (const limit of stats.limits) {
      const reset = limit.resetsAt ? new Date(limit.resetsAt).getTime() : 0
      const style = limit.percentUsed >= 80 ? 'failed' : limit.percentUsed >= 50 ? 'running' : 'done'
      meter(KIND[limit.kind] ?? limit.kind, limit.percentUsed / 100, `${Math.round(limit.percentUsed)}%${reset ? ` → ${clock(reset)}` : ''}`, style)
    }
  }

  // Three tiles with the figure that matters in big type.
  y += 14
  const tile = (inner - 16) / 3
  const spans = [['TODAY', stats.today], ['7 DAYS', stats.week], ['TOTAL', stats.all]] as const
  spans.forEach(([label, u], i) => {
    const x = 4 + i * (tile + 8)
    box(x, y, tile, 120, 'tile')
    text(x + 10, y + 18, label, 'dim b')
    text(x + 10, y + 44, short(u.out), 'ink big')
    text(x + 10, y + 59, 'output tokens', 'dim small')
    text(x + 10, y + 73, `${u.prompts} requests`, 'ink small')
    text(x + 10, y + 86, `${short(u.calls)} calls`, 'dim small')
    text(x + 10, y + 100, `${short(u.fresh)} new`, 'dim small')
    text(x + 10, y + 113, `${short(u.cached)} cached`, 'dim small')
  })
  y += 120

  const daily = stats.daily ?? []
  if (daily.length) {
    title(`OUTPUT PER DAY · last ${daily.length}`)
    const most = Math.max(1, ...daily.map(d => d.out))
    const step = inner / daily.length
    const high = 56
    text(width - 4, y - 8, `max ${short(most)}`, 'dim small', ' text-anchor="end"')
    daily.forEach((d, i) => {
      const h = d.out ? Math.max(2, (d.out / most) * high) : 1
      box(4 + i * step + 1, y + high - h, step - 3, h, i === daily.length - 1 ? 'claude' : d.out ? 'soft' : 'track')
      // Every other day, counted from today, so labels do not run into each other.
      if ((daily.length - 1 - i) % 2 === 0) text(4 + i * step + step / 2, y + high + 13, d.day, 'dim small', ' text-anchor="middle"')
    })
    y += high + 16
  }

  // One stacked bar of what each model wrote, then its legend.
  const models = Object.entries(stats.models).sort((a, b) => b[1].out - a[1].out)
  title('BY MODEL · output tokens')
  const whole = Math.max(1, stats.all.out)
  let x = 4
  models.forEach(([, u], i) => {
    const w = (u.out / whole) * inner
    box(x, y, w - 1, 14, SERIES[i % SERIES.length]!)
    x += w
  })
  y += 18
  models.forEach(([model, u], i) => {
    box(4, y + 4, 9, 9, SERIES[i % SERIES.length]!)
    text(18, y + 13, `${model}  ${Math.round((u.out / whole) * 100)}%`, 'ink')
    text(width - 4, y + 13, `${short(u.out)} · ${short(u.calls)} calls`, 'dim', ' text-anchor="end"')
    y += 18
  })

  const workers = Object.entries(stats.workers)
  if (workers.length) {
    title('WORKERS · tokens')
    const most = Math.max(1, ...workers.map(([, w]) => w.tokens))
    for (const [worker, w] of workers) meter(`${worker} ×${w.runs}`, w.tokens / most, short(w.tokens), worker === 'codex' ? 'codex' : 'local')
  }
  y += 14

  return { source: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" viewBox="0 0 ${width} ${y}">${STYLE}${parts.join('')}</svg>`, height: y }
}

/** Draws the given requests in full, in the order given, each one top to bottom as it happened. */
export function draw(requests: Request[], columns = 80): { sources: string[]; width: number; height: number } {
  const width = Math.min(900, Math.max(340, Math.round(columns * 8)))
  const sources: string[] = []
  let parts: string[] = []
  let size = 0
  let height = 0
  let y = 4
  let stamped = ''
  let today = ''

  const add = (part: string) => {
    parts.push(part)
    size += part.length
  }

  const close = () => {
    y += 8
    sources.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" viewBox="0 0 ${width} ${y}">${STYLE}${parts.join('')}</svg>`)
    height += y
    parts = []
    size = 0
    y = 4
  }

  const put = (x: number, value: string, style: string) => add(`<text x="${x}" y="${y - 5}" class="${style}">${escape(value)}</text>`)

  /** The time of the next line, written only when the minute changes. */
  const stamp = (at: number) => {
    const now = clock(at)
    if (day(at) && today && day(at) !== today) {
      put(AT.time, day(at), 'dim b')
      y += LINE
      stamped = ''
    }
    today = day(at) || today
    if (now && now !== stamped) put(AT.time, now, 'dim')
    stamped = now || stamped
  }

  /** A text that goes on to further lines when it does not fit, all of them starting at the same x. */
  const paragraph = (x: number, value: string, style: string, at = 0, most = 6) =>
    wrap(value, Math.floor((width - x - 4) / CHAR), most).forEach((part, i) => {
      y += LINE
      if (i === 0) stamp(at)
      put(x, part, style)
    })

  const guide = (x: number, from: number, to: number) => {
    if (to > from) add(`<line x1="${x}" y1="${from}" x2="${x}" y2="${to}" class="guide"/>`)
  }

  const action = (n: Node) => {
    const top = y
    paragraph(AT.label, n.label, n.status === 'failed' ? 'failed' : 'ink', n.at)
    add(`<text x="${AT.action}" y="${top + LINE - 5}" class="${tone(n.who)} b">${escape(name(n.who))}</text>`)
    const meta = [
      n.status === 'running' ? 'running…' : spent(n),
      n.seconds ? duration(n.seconds) : '',
      n.errors ? `✘ ${n.errors} with errors` : '',
    ].filter(Boolean).join(' · ')
    if (meta) paragraph(AT.label, meta, n.status === 'running' ? 'running' : n.errors ? 'failed' : 'dim')
    y += 3
  }

  for (const request of requests) {
    if (size > MOST / 2) close()
    y += 8
    today = day(request.at)
    stamped = ''
    paragraph(AT.request, `❯ ${request.text}`, 'ink b', request.at, 12)
    const about = [day(request.at), facts(request.nodes)].filter(Boolean).join(' · ')
    if (about) paragraph(AT.step, about, 'dim')
    y += 6

    const header = (index: number, at: number) => {
      const step = request.steps[index]!
      y += 4
      paragraph(AT.step, `${MARK[step.status]} ${index + 1}. ${step.text}`, step.status === 'pending' ? 'dim' : `${step.status} b`, at)
    }

    // In the order things happened: a step is headed where work on it starts, or starts again.
    const seen = new Set<number>()
    let current = -1
    let top = y
    for (const n of [...request.nodes].sort((a, b) => a.at - b.at)) {
      const full = size > MOST
      if (n.step !== current || full) {
        guide(AT.step + 3, top + 4, y - 4)
        if (full) close()
        if (n.step !== current && request.steps[n.step]) {
          header(n.step, n.at)
          seen.add(n.step)
        }
        current = n.step
        top = y
      }
      action(n)
    }
    guide(AT.step + 3, top + 4, y - 4)
    request.steps.forEach((_, i) => {
      if (!seen.has(i)) header(i, 0)
    })

    if (request.nodes.length) {
      y += 8
      paragraph(AT.request, 'total', 'dim b')
      for (const s of totals(request.nodes)) paragraph(AT.step, `Σ ${name(s.who)} ×${s.calls}  ${spent(s) || 'no data'}`, tone(s.who))
    }
    y += 10
  }

  if (!requests.length) paragraph(AT.request, 'No requests yet.', 'dim')
  close()

  return { sources, width, height }
}
