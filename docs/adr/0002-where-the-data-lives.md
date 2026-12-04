# ADR 0002 Where the data lives

Formerly ADR 1 in NoteCove.

Status: **accepted**, 26 Nov 2026. Options and their trade-offs: `explorations/Where the data lives: the options`. Related: `adr/0003 Project, task and doc`.

## Context

Switch holds working state (projects, tasks, asks, pull requests, docs), runtime files (logs, worktrees, backups) and settings. It will serve several projects and repositories. The product's promise is one attention queue for all of a developer's agents.

## Decision

1. **One central store per user:** the directory `~/.switch` (or `SWITCH_HOME`). Nothing is stored in the repositories Switch works on.
2. **One database** in it holds all working state for every project: projects, tasks, asks, pull requests and docs.
3. **One daemon** serves every project: one attention queue, one limit on running agents, one page, one source of notifications.
4. **Runtime files** (agent logs, per-run files, worktrees, backups) live beside the database and belong to the machine.
5. **Docs live in the store**, not in repositories, because a project is not tied to one repository. A repository's own files (`CLAUDE.md`, `README.md`, its `docs/`) stay part of the code: agents read them as files and Switch does not manage them.
6. **Settings:** machine settings in the store's directory; project settings on the project, in the database.
7. **A fully separate world** (work and personal) is a second `SWITCH_HOME` with its own daemon.

```
~/.switch/                      one daemon, one queue, one page
  switch.db     projects, tasks, asks, pull requests, docs
  logs/  runs/  worktrees/  backups/

~/work/switch/   ~/work/agentmesh/   …      code only; agents work in worktrees of these
```

## Rejected

- **A store per project, one daemon:** task numbers repeat and the queue must merge several databases.
- **A **`**.switch/**`** directory per repository with its own daemon:** several queues, no shared agent limit, the agent sits next to the data.
- **Tasks as files committed in the repository:** every state change is a commit and each worktree sees a stale copy.

## Consequences

- A single file to back up; a schema change upgrades every project at once.
- One project cannot be handed to another person or machine on its own. Sharing needs a server, which is a later step.
- Docs are not versioned by git and agents reach them through a tool.
