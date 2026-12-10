// Global usage across every transcript on this PC. Pure: reading files is stats.mjs's job.

/** What one transcript adds: a row per model call (id, time, model, new, cached, out) and the prompts typed by a person. */
export function scan(text) {
  const calls = new Map();
  const prompts = [];
  for (const line of text.split("\n")) {
    // Most lines are tool results: skip them without parsing.
    if (!line.includes('"type":"assistant"') && !line.includes('"kind":"human"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const at = Date.parse(entry.timestamp) || 0;
    if (entry.type === "user" && entry.origin?.kind === "human" && !entry.isMeta && !entry.isSidechain) prompts.push([entry.uuid ?? String(at), at]);
    const { message } = entry;
    if (entry.type !== "assistant" || !message?.usage || message.model === "<synthetic>") continue;
    const u = message.usage;
    // A streamed answer is written block by block under one id: the last line carries the final usage.
    calls.set(message.id ?? entry.uuid, [at, message.model, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0]);
  }
  return { calls: [...calls].map(([id, row]) => [id, ...row]), prompts };
}

const empty = () => ({ calls: 0, prompts: 0, fresh: 0, cached: 0, out: 0 });
const add = (sum, fresh, cached, out) => {
  sum.calls += 1;
  sum.fresh += fresh;
  sum.cached += cached;
  sum.out += out;
};
const dayOf = (at) => new Date(at).toLocaleDateString("sv-SE");
const familyOf = (model) => /(fable|opus|sonnet|haiku)/.exec(model)?.[1] ?? model;

/**
 * Totals for today, the last 7 days and everything. A forked or resumed session repeats the calls of the one it came
 * from, so each id counts once.
 */
export function totals(files, now) {
  const today = dayOf(now);
  const since7 = dayOf(now - 6 * 86_400_000);
  const spans = { today: empty(), week: empty(), all: empty() };
  const models = {};
  const days = new Set();
  const written = new Map();
  const seen = new Set();
  let first = 0;
  const into = (at) => {
    const day = dayOf(at);
    return [spans.all, ...(day >= since7 ? [spans.week] : []), ...(day === today ? [spans.today] : [])];
  };
  for (const file of files) {
    for (const [id, at, model, fresh, cached, out] of file.calls) {
      if (seen.has(id)) continue;
      seen.add(id);
      for (const span of into(at)) add(span, fresh, cached, out);
      add((models[familyOf(model)] ??= empty()), fresh, cached, out);
      days.add(dayOf(at));
      written.set(dayOf(at), (written.get(dayOf(at)) ?? 0) + out);
      if (at && (!first || at < first)) first = at;
    }
    for (const [id, at] of file.prompts) {
      if (seen.has(id)) continue;
      seen.add(id);
      for (const span of into(at)) span.prompts += 1;
    }
  }
  // The last 14 days, oldest first, days without use included.
  const daily = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(now - (13 - i) * 86_400_000);
    return { day: `${date.getDate()} ${date.toLocaleString("en-US", { month: "short" })}`, out: written.get(dayOf(date.getTime())) ?? 0 };
  });
  return { ...spans, models, daily, days: days.size, first };
}

/** Delegated runs by worker, from the orchestrator's log, counted as `work.mjs --stats` does. */
export function workers(log) {
  const out = {};
  for (const line of log.split("\n")) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.event === "start" || !e.worker) continue;
    const w = (out[e.worker] ??= { runs: 0, tokens: 0 });
    w.runs += 1;
    w.tokens += e.tokens ?? 0;
  }
  return out;
}
