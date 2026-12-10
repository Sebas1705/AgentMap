// Tests of the global usage the agent map shows.
import assert from "node:assert/strict";
import test from "node:test";
import { scan, totals, workers } from "./stats-lib.mjs";

const call = (id, at, out, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", timestamp: at, message: { id, model, usage: { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 4, output_tokens: out } } });
const prompt = (uuid, at) => JSON.stringify({ type: "user", uuid, origin: { kind: "human" }, timestamp: at, message: { content: "x" } });

test("a call counts once, with its last usage, even when a forked session repeats it", () => {
  const first = scan([prompt("u", "2026-01-09T10:00:00Z"), call("a", "2026-01-09T10:00:00Z", 1), call("a", "2026-01-09T10:00:00Z", 10), "broken"].join("\n"));
  const fork = scan([prompt("u", "2026-01-09T10:00:00Z"), call("a", "2026-01-09T10:00:00Z", 10), call("b", "2025-12-01T10:00:00Z", 5, "claude-haiku-5-5")].join("\n"));
  const sum = totals([first, fork], Date.parse("2026-01-09T12:00:00Z"));
  assert.deepEqual(sum.all, { calls: 2, prompts: 1, fresh: 6, cached: 8, out: 15 });
  assert.equal(sum.today.out, 10);
  assert.equal(sum.week.out, 10);
  assert.deepEqual(Object.keys(sum.models).sort(), ["haiku", "opus"]);
  assert.equal(sum.days, 2);
  assert.equal(sum.daily.length, 14);
  assert.equal(sum.daily.at(-1).out, 10);
  assert.equal(sum.daily.reduce((total, d) => total + d.out, 0), 10);
});

test("delegated runs are added up by worker", () => {
  const log = ['{"event":"start","id":"1","worker":"codex"}', '{"event":"end","id":"1","worker":"codex","tokens":9}', "broken", ""].join("\n");
  assert.deepEqual(workers(log), { codex: { runs: 1, tokens: 9 } });
});
