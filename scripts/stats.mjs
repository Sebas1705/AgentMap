// Prints the global usage of Claude Code on this PC as one line of JSON. No model is called.
//   node stats.mjs <data folder>    (keeps stats-cache.json there and reads work-log.jsonl from it)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scan, totals, workers } from "./stats-lib.mjs";

const data = process.argv[2] ?? path.join(process.env.LOCALAPPDATA || os.homedir(), "AgentStack");
const root = path.join(os.homedir(), ".claude", "projects");
const cacheFile = path.join(data, "stats-cache.json");

const read = (file, fallback) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
};
const list = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
const transcripts = (dir, depth = 0) =>
  list(dir).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return transcripts(full, depth + 1);
    return e.name.endsWith(".jsonl") ? [{ file: full, session: depth === 1 }] : [];
  });

let cache = {};
try {
  cache = JSON.parse(read(cacheFile, "{}"));
} catch {
  // A half-written cache is rebuilt.
}

// Only files that changed since the last time are read again.
const next = {};
let sessions = 0;
for (const { file, session } of transcripts(root)) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    continue;
  }
  if (session) sessions += 1;
  const known = cache[file];
  next[file] = known && known.size === stat.size && known.mtime === stat.mtimeMs ? known : { size: stat.size, mtime: stat.mtimeMs, ...scan(read(file, "")) };
}
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify(next));
fs.renameSync(`${cacheFile}.tmp`, cacheFile);

console.log(JSON.stringify({ sessions, ...totals(Object.values(next), Date.now()), workers: workers(read(path.join(data, "work-log.jsonl"), "")) }));
