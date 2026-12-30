# Deferred slices

What was left out of `product/Walking skeleton` while deciding its five slices (`roadmap/Skeleton roadmap`). Each line is one small slice. A checked box means the slice is merged on `main`. The order of work is in `roadmap/Path to self-hosting` (stages A to C, finished) and `roadmap/attn runs attn` (works D and E); the slice number is given in brackets.

Last checked against `main`: 28 Nov 2026.

## The attention queue

- [ ] **Ask kinds**: an ask says whether it is a question or a "finished, please check" report, and the queue shows which.
- [ ] **Suggested answers**: the agent can attach a few options; you answer by number.
- [x] **Long answers**: `sameboard ask answer <ask> --file <path>`, or `--file -` for standard input. (A6) Opening your editor is not built.
- [x] **Notification**: a system notification when a task lands in Attention. (B3)
- [ ] **Talk to a working agent**: one path to the task, `sameboard task tell`; context while it works, `--now` to cut in, `pause`, and the agent's `note` tool. (Work D, `adr/0006 Talking to an agent`)

## Running agents

- [x] **Several agents at once**: a limit above one, with the per-session rule kept. (B5)
- [x] **Working directory per task**: `sameboard task create --dir <path>`. (A2)
- [x] **A git worktree per task**: the daemon creates and removes it, so parallel tasks in one repository do not collide. (A3)
- [x] **Confinement**: run the agent limited to its working directory instead of with full permissions. (ADR 0013, slice C)
- [x] **Model per task**: `sameboard task create --model <name>`. (B6)
- [x] **Change the model of an open task**: `sameboard task edit <task-id> --model <name>`.
- [x] **Only sameboard's tools**: an option to hide your own MCP servers from the agent.
  Shipped as the reverse: a confined agent gets only sameboard's tools and the servers you name in `permissions.mcp-servers`; an agent at full permissions keeps all of yours. (ADR 0013, slice E)
- [ ] **Run time limit**: stop an agent that has run too long without asking.
- [ ] **Stop asking twice**: end an agent that keeps working after it has asked.

## Failure and recovery

- [x] **Retry**: `sameboard task retry <task-id>` puts a Failed task back to work, resuming its session. (A7)
- [x] **Resume after a daemon restart**: a task interrupted by a stop or a crash is resumed instead of failed. (B4)
- [ ] **Fresh session when resume fails**: start again with the description and the question-and-answer history. (`sameboard task retry --fresh` exists, by hand and without the history.)
- [x] **Pause on rate limit or expired login**: hold all tasks and say why, instead of failing them one by one. (ADR 0015, for the limit; built for the limit of the Claude subscription by task 277. The expired login is not built: triage task cost-tracking#280.)
- [ ] **Close a running task**: `sameboard task close` on a Doing task stops its agent.
- [ ] **Doing with no agent**: a task that says Doing while no agent works on it is noticed and can be retried or closed.
- [x] **Reopen**: bring a Done or Dropped task back. (`sameboard task reopen <task-id>`, task 297; the page's button is task 298.)

## Tasks

- [x] **Backlog**: `sameboard task create --backlog`, and `sameboard task ready` to release the task. (B1)
- [x] **Priority**: a priority on tasks, used to choose which Ready task goes first.
- [ ] **Title and description**: a short title separate from the full description; edit either.
- [x] **Long descriptions**: `sameboard task create --file <path>`, or `--file -` for standard input. (A5)
- [x] **Task detail**: `sameboard task show <task-id>` with the description, every ask and answer, and the failure reason. (A6)
- [x] **Work routine for code tasks**: plan, approval, branch, pull request, hand back. (A4) The single routine that agent types will later replace.
- [ ] **Agent types**: a type on the task (feature, bug fix, investigation, design) that selects the agent's routine, what it hands back and the kind of worktree. (Work F, `adr/0008 Agent types`)
- [x] **Projects**: user-created projects, a default one, tasks moved between them. (C1)
- [x] **Docs**: project docs and task docs in the store; the agent attaches its plan to its task. (C2)
- [x] **Doc folders**: a project doc can be in a folder; lists and the Docs screen group by it.
- [x] **Pull requests**: the agent registers its pull request; a merge closes the task. (B7)
- [ ] **Closed asks**: stamp the ask of a closed task as closed, instead of leaving it open and hidden.
- [x] **Agents create tasks**: an agent tool that creates a task, which waits in the Backlog. (C8)
- [ ] **Agents observe tasks**: agent tools to list tasks and read one (state, asks, docs), so an agent can follow the tasks it created.
- [ ] **Dependencies between tasks**: a Ready task waits until the tasks it depends on are Done, then starts by itself. (Work E, `adr/0007 Dependencies between tasks`)

## Seeing what happens

- [x] **Follow an agent**: `sameboard task watch <task-id>` shows or follows the agent's output in readable form.
- [x] **Cost**: record tokens and cost per run and show them per task. (ADR 0015.)
- [x] **Attach** (after work D): watch a working agent's actions and output as they happen on its task page, beside its conversation. (Tasks 383 and 384: the Activity view.)
- [ ] **Letter by letter**: the agent's text in the Activity view as it is written, not a whole message at a time (Claude Code's partial messages, `--include-partial-messages`: an investigation first, then a change to every agent's launch arguments, `src/daemon/channel.ts`, the fake agent and `npm run check:claude`; decision 3 of the Brief of task 269).

## The daemon and the product around it

- [x] **Background daemon**: `sameboard start`, `sameboard stop`, `sameboard status`. (B2)
- [ ] **Start at login**: run the daemon as a system service.
- [ ] **Homebrew tap**: `brew install` bringing its own Node.
- [x] **Install**: `sameboard` on your PATH with one command, and `sameboard --version`. (A1)
- [x] **Database backup**: the database is copied aside before a schema step. (A8)
- [x] **HTTP API**: the operations exposed over HTTP under `/api`, on a fixed port, as the base of the page. (C3a)
- [x] **Web board**: tasks by state, live. (C3)
- [x] **Web task page**: description, conversation, docs, pull requests. (C4)
- [x] **Web attention queue**: open asks, answer and close from the browser. (C5)
- [x] **Web actions**: create, make ready, close, drop, retry and move from the page. (C6)
- [x] **Web docs**: read, write and edit docs from the page. (C7)
- [x] **Continuous integration**: build, typecheck and tests on every pull request. (A9)
- [ ] **Linter** in the checks.
- [ ] **Session retention**: keep Claude Code from deleting the session of a task that waits a long time.
