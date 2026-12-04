# Path to self-hosting

The stages between the finished skeleton (`roadmap/Skeleton roadmap`) and the point where Switch runs its own development with no other tool. **This path is finished**; it is kept as the record of how Switch got here. What follows it is `roadmap/Switch runs Switch`.

Last updated: 28 Nov 2026.

## Where we are

```
Skeleton ──▶ Stage A ──▶ Stage B ──▶ Stage C ──▶ NOTECOVE OUT ──▶ roadmap/Switch runs Switch
(done)       (done)      (done)      (done)      (28 Nov 2026)
```

Stages A, B and C are merged. Since 28 Nov 2026 Switch tasks are created, answered and closed in Switch itself, and the planning notes are these docs. agentmesh and NoteCove are no longer used for Switch; the NoteCove project stays as a read-only history of the tasks up to stage C.

## The one hazard of self-hosting

An agent improving Switch must not edit and rebuild the program that is running it. So the **running Switch** is an installed copy, and the **code being changed** is a worktree per task.

```
RUNNING                               CHANGING

Installed switch (stable copy)
        │
        ▼
     Daemon ──── runs an agent in ───▶  Worktree, task 12 ──┐
        │                                                   ├─ pull request, merged ──▶ main
        └─────── runs an agent in ───▶  Worktree, task 13 ──┘                            │
                                                                                         │
Installed switch  ◀──────── you upgrade: install, restart the daemon ────────────────────┘
```

The upgrade routine is in the README: merge, `npm run install-global`, restart the daemon, check `switch --version`.

## Stage A — Switch builds Switch (done, 26 Nov 2026)

| Slice | What it added |
| --- | --- |
| A1 Install | A stable copy of `switch` on the PATH, and `switch --version` |
| A2 Working directory per task | `switch task create --dir <path>` |
| A3 Git worktree per task | A worktree and a branch per task; the agent never touches the main checkout |
| A4 Work routine | Plan, approval, branch, pull request, hand back |
| A5 Long descriptions | `switch task create --file` |
| A6 Task detail and long answers | `switch task show`, `switch ask answer --file` |
| A7 Retry | `switch task retry` |
| A8 Database backup | The database is copied aside before a schema step |
| A9 Checks on every pull request | Build, typecheck and tests in GitHub Actions |

## Stage B — Switch runs like agentmesh (done, 27 Nov 2026)

| Slice | What it added |
| --- | --- |
| B1 Backlog | `switch task create --backlog`, `switch task ready` |
| B2 Background daemon | `switch start`, `stop`, `status` |
| B3 Notification | A system notification when a task needs you |
| B4 Resume after a restart | A task found Doing at start is resumed |
| B5 Several agents at once | A limit above one (`--max-agents`) |
| B6 Model per task | `switch task create --model` |
| B7 Pull request closes the task | The agent registers its pull request; the daemon watches it; a merge closes the task (`adr/0004 Pull requests are watched by the daemon`) |
| B8 Planning notes in Switch | Done differently from the plan, on 28 Nov 2026: a Switch task added folders to docs, and the notes were imported by hand into the default project under `product`, `roadmap`, `adr` and `explorations`, with the decisions renumbered by date |

## Stage C — Switch shows the work (done, 28 Nov 2026)

Built on `adr/0002 Where the data lives`, `adr/0003 Project, task and doc` and `adr/0005 The web interface`.

| Slice | What it added |
| --- | --- |
| C0 Decision: the web stack | `adr/0005 The web interface`; the options are in `explorations/Web stack: the options` |
| C1 Projects | A default project, `switch project`, tasks shown as `<project>#<number>`, `switch task move` |
| C2 Docs | Project docs and task docs, `switch doc`, agent tools; the plan of a task is a task doc |
| C3a Web foundation | The daemon serves a React page, live |
| C3 Board | Open tasks in a column per state |
| C4 Task page | Description, conversation, docs, pull requests |
| C5 Attention queue | Answer, approve and close from the page |
| C6 Act from the page | Create, make ready, close, drop, retry, move |
| C7 Docs in the page | Read, write and edit docs |
| C8 Agents create tasks | The `create_task` tool; the new task waits in the Backlog |

## Built through Switch since then (28 Nov 2026)

The first tasks run by Switch on itself:

- The data directory in `switch status` and on the Status screen.
- Cmd+Enter sends an answer; pull requests sit right after the description; a pull request shows as Open, Merged or Closed; the New task form starts in Ready.
- Docs have folders (`switch doc add --folder`).
- `switch task watch`: follow what a task's agent does, readably.
- `switch task edit --model`: change the model of an open task.
- The tests run on a throwaway store and can never reach the real one.

## What comes next

Self-hosting is reached. The work from here (agents are interactive, dependencies between tasks, attach) is in `roadmap/Switch runs Switch`.

## Not on this path

Agent types (a routine per kind of work), agents observing other tasks, priority, ask kinds, confinement, cost tracking, reopen, project settings, search. They are in `roadmap/Deferred slices`.
