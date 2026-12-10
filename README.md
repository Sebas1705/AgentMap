# agent-map

A Claude Code mod that draws each request, its plan steps and what every model did under them, in a pane beside the chat.
Open it with `/mapa-agentes`. The interface is in Spanish.

- Each Claude call with its actions and tokens (new, re-read from cache, written), subagents, time, largest context and
  failed tools. A finished step shows its cost per model.
- Every request of the session, 10 a page, newest first, rebuilt from the transcript on disk. No model is called.
- A summary that folds away: plan limits, usage today, in 7 days and in total, by model and by day, from every
  transcript on this computer.

The desktop app draws a diagram; the terminal shows text.

## Install

At the prompt of a terminal session:

```
/plugin install agent-map --marketplace Sebas1705/AgentMap
```

From a shell:

```
claude plugin install agent-map --marketplace Sebas1705/AgentMap
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then Plugins, Add marketplace with
`Sebas1705/AgentMap`, then Add plugin.

## What it needs and reads

- A Claude Code version with mods (built with 2.1.341).
- `node` on `PATH` for the summary (`scripts/stats.mjs`).
- It reads your transcripts under `~/.claude/projects` and writes one cache file, `stats-cache.json`, in an `AgentStack`
  folder under `%LOCALAPPDATA%` (or your home folder). Nothing leaves your computer.
- The delegated-worker rows (local, Codex, free cloud) only appear if you run an orchestrator that writes
  `work-log.jsonl` in that folder. Without it they are simply absent.

## Test

```
node --test scripts/*.test.mjs
claude plugin test .
```

Installed copies only change with `claude plugin update agent-map@agentmap`, after bumping `version` in `plugin.json`.
