# Walking skeleton

The thinnest running version of the loop in `product/One-pager`: every step real, every step crude. It is not thrown away; each later slice thickens one part of it.

## The skeleton

1. `switch create "description"` stores a row in `tasks`, state Ready.
2. The daemon polls the table, sees the Ready task, sets it Doing and launches `claude -p` with the task description, in the directory the daemon was started in.
3. When the agent needs the developer, it calls the tool `ask("question")`. That stores a row in `asks` and moves the task to Attention in one operation, and the agent ends its turn. When the agent believes the work is finished, it says so the same way: an ask that reports what was done.
4. `switch asks` lists the open asks. `switch tasks` lists every task with its state.
5. The developer responds in one of two ways:
   - `switch answer <ask-id> "text"` stores the answer and puts the task back in Ready. The daemon picks it up ahead of tasks never started, sets it Doing and resumes the same session with the answer. Back to step 3.
   - `switch close <task-id>` sets the task Done; `switch close <task-id> --drop` sets it Dropped (abandoned). A task can be closed whenever no agent is running on it. Only the developer closes a task.
6. If the agent's process exits while the task is still Doing (crash, rate limit, or it stopped without asking), the daemon sets the task Failed.

## What it consists of

| Part | In the skeleton |
| --- | --- |
| Tables | `tasks` (id, description, state, session id) and `asks` (id, task id, question, answer) |
| Task states | Ready, Doing, Attention, Done, Dropped, Failed |
| CLI commands | `create`, `tasks`, `asks`, `answer`, `close` |
| Agent tools | `ask` |
| Daemon | one loop polling every few seconds for Ready tasks, answered asks, and exited processes |

## Rules it already holds

- The agent never sets a task's state directly. `ask` is the only way it hands the task back, and it does both things at once.
- Only the developer closes a task.
- A task is never left in Doing with nothing running.

## Deliberately crude

One agent at a time. No priority, no task types, no backlog state. The agent works in the daemon's own directory. A finished-work ask looks like any other ask. A Failed task is not retried. No web interface.

## What it decides next

The stack only has to cover this page: a language, a store for two tables, a way to launch and resume `claude -p`, and a way to expose one tool to the agent. The data model is the two tables above.
