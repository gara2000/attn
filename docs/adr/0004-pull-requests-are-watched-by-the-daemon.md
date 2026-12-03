# ADR 0004 Pull requests are watched by the daemon

Formerly an unnumbered ADR in NoteCove.

**Status:** accepted, 26 Nov 2026 (Firas) · slice B7 of `roadmap/Path to self-hosting`

## Context

A merged pull request should close its task. Something has to learn that a pull request was merged. Agentmesh runs one pr-monitor process per worker.

## Decision

**One watcher, inside the daemon.** About once a minute the daemon asks `gh` about every registered pull request that is still open, records the result in the database, and closes the task when the closing rule allows.

- It runs on its own timer, not as a step of the 2-second poll, so a slow `gh` never delays starting an agent.
- It checks once at daemon start, so merges made while the daemon was stopped are seen at once.
- "Ask GitHub" (once a minute) and "close what can be closed" (every poll, database only) are separate, so a task merged while its agent was running closes as soon as the agent stops.
- All `gh` calls go through one module, `src/daemon/github.ts`.

## Why

- The job has no state of its own: everything is in the database or on GitHub. A missed merge is only late, never lost.
- The daemon stays the one owner of task state changes nobody typed, announced in one log.
- Per-task monitors exist in agentmesh because it has no daemon and no database. Switch has both; per-task processes would only add spawning, tracking and leaks across restarts.

## Rejected

| Design | Why not |
| --- | --- |
| One monitor process per task | N processes to track and respawn; solves a problem Switch does not have |
| A separate watcher process | A second thing to start, stop and report on; its isolation is had with a timeout |
| GitHub webhook | Needs a public address and per-repository setup; still needs polling as fallback |
| Check when the developer runs a command | Nothing happens unless you look; the CLI would depend on the network |
| The agent watches | Agents do not run between asks; tokens spent on a job needing no intelligence |

## Consequences

- Nothing is watched while the daemon is stopped.
- Cost: one request per open pull request per minute (GitHub allows 5,000 an hour). If that ever matters, a batched query or a webhook replaces the inside of the one module; the table, the tool and the closing rule stay.
