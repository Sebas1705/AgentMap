export type Status = 'pending' | 'running' | 'done' | 'failed'
export type Step = { text: string; status: Status }

/** One thing one model did: a call of Claude (what it asked for, or its answer), a subagent or a delegated run. */
export type Node = {
  id: string
  step: number
  who: string
  /** The model a delegated run used, as its log names it. */
  model?: string
  label: string
  status: Status
  /** Tokens read for the first time, tokens re-read from the cache and tokens written. */
  fresh: number
  cached: number
  out: number
  /** A total that does not say how it splits, as local and Codex runs report it. */
  total: number
  /** When it happened (ms since 1970), how long a delegated run took and how many tool calls failed. */
  at: number
  seconds: number
  errors: number
}

export type Request = { at: number; text: string; steps: Step[]; nodes: Node[] }

/** Usage added up over a span of time. */
export type Span = { calls: number; prompts: number; fresh: number; cached: number; out: number }

/** The plan limits of the account and the usage of every transcript on this PC. */
export type Stats = {
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  sessions: number
  days: number
  first: number
  today: Span
  week: Span
  all: Span
  models: Record<string, Span>
  /** Tokens written on each of the last days, oldest first. */
  daily?: { day: string; out: number }[]
  workers: Record<string, { runs: number; tokens: number }>
}

declare module 'claude-code' {
  interface PluginState {
    'agent-map': { requests: Shaped<Request[]>; page: number; stats: Shaped<Stats | null>; folded: boolean }
  }
}
