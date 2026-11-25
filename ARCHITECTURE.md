# Architecture

The map of the system: what the parts are and how they fit. Keep it to one page. How a component works inside belongs in its code, not here.

## The loop

Every component exists to serve one of these steps.

1. The developer creates a task and marks it Ready.
2. An agent starts on it without further action.
3. When the agent needs the developer, the task appears in the attention queue with what is being asked.
4. The developer answers. The agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

## Components

| Component | Owns | Status |
|---|---|---|
| Core | The database file and every operation on it | skeleton |
| CLI | Argument parsing and output | skeleton |

Status is one of: planned, skeleton, working.

## How they connect

`CLI → Core → SQLite file`. Dependencies point one way.

## Decisions

Dated, one line each, newest last: what was chosen and why.

- 2026-11-25 — Language: TypeScript on Node (current LTS), because one language serves the CLI, the daemon and later the GUI.
- 2026-11-25 — Store: SQLite through Node's built-in `node:sqlite` with plain SQL, because two tables need no ORM and no database server.
- 2026-11-25 — Agent tool: MCP over HTTP, served by the daemon, using the official MCP SDK, because Claude Code connects to it headless and a token per run identifies the calling task.
- 2026-11-25 — Launching the agent: `claude -p` with `--session-id` on the first turn and `--resume` after, because the session survives restarts and long gaps.
- 2026-11-25 — CLI: Node's built-in argument parser, because four commands need no framework.
- 2026-11-25 — Tests: vitest.
- 2026-11-25 — Layout: one package, npm, no monorepo; split when the GUI arrives.
- 2026-11-25 — One core module owns the database and holds every operation; the CLI and the daemon's MCP endpoint both call it, and nothing else touches the tables.
