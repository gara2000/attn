# Switch runs Switch

The work after `roadmap/Path to self-hosting`. From here Switch is built in Switch: each slice is a Switch task, its plan is a task doc, and these docs are the planning notes. Slices not yet placed in a work are in `roadmap/Deferred slices`.

Last updated: 1 Dec 2026.

## The works

Three works; they touch different parts of Switch and run in parallel. Each has its own project: `agent-interaction` (D), `task-dependencies` (E), `agent-types` (F).

```
                 ┌──▶ Work D — Agents are interactive ──▶ Attach (watch an agent work)
Self-hosting ────┼──▶ Work E — Dependencies between tasks ──┐
(done)           └──▶ Work F — Agent types ◀────────────────┘ (F5 needs E)
```

Tasks of a work carry its slice in their title: `D3 — …`, `E1 — …`.

## Work D — Agents are interactive

Today an agent can be reached only when it asks. Work D lets you talk to a task at any moment: add context while its agent works, cut in when it is going wrong, or pause it. The design is `adr/0006 Talking to an agent`.

```
D1 Conversation model ──▶ D2 One path: tell ──▶ D3 Open channel ──▶ D4 Cut in: tell --now ──▶ D5 Pause ──┐
        │                                                                                                ├──▶ D7 The page ──▶ AGENTS ARE INTERACTIVE
        └──▶ D6 The agent's note tool ───────────────────────────────────────────────────────────────────┘
```

| Slice | What it adds | What you can do after it |
| --- | --- | --- |
| **D1 Conversation model** | One `messages` table per task, in order; the `asks` table migrated into it; `switch task show`, the task page and the Attention screen read it. No change in behaviour | Nothing new; everything that worked still works on the new store |
| **D2 One path: tell** | `switch task tell <task> "<text>"` (or `--file`). To a task waiting on a question it is the answer; to any other open task it is kept and handed over at its next run; to a closed task it is refused. `switch ask answer` is removed; the page's answer box sends a message to the task | Answer by talking to the task; leave a thought on a Backlog, Ready, working or Failed task |
| **D3 Open channel** | The agent is started with its input open. A message to a working agent is handed over when its current action ends, and marked delivered. The end of a run is read from the agent's output. All of Claude Code's input protocol in one module, with a check against the real `claude` | Add context to an agent while it works |
| **D4 Cut in** | `tell --now`: the action in progress is cancelled and the message handed over at once; the same run continues | Stop a wrong action and redirect in one sentence |
| **D5 Pause** | `switch task pause <task>`: the action is cancelled, the run ends, the task waits in Attention with "Paused by you"; the next message resumes it | Halt an agent without having to say why yet |
| **D6 The agent's note tool** | A `note` tool: a line in the conversation, no stop, no state change, no notification; one sentence about it in the instruction text | See the agent acknowledge a message or report progress without it stopping |
| **D7 The page** | The task page shows the whole conversation (questions, your messages with their delivery mark, notes, Switch's lines) and always has a message box, with "send now" and Pause while the agent works | Do all of the above from the browser |

Two things to settle inside the slices, not before:

- **D4 starts with a check.** That an interrupt cancels the running action is verified. That the same process then accepts the message and carries on is not. If it does not, `--now` ends the run and resumes the session with the message, which gives the same result a few seconds slower.
- **D1 is a migration of real data** (every ask and answer so far). It is the slice to review most carefully; the backup before a schema step already protects it.

**State on 1 Dec 2026:** D1 to D4 are merged, D5 is with its agent, D6 and D7 are in the Backlog. The tasks are in the project `agent-interaction`.

**Reached when:** you have corrected a working agent from the page without waiting for it to ask.

### After work D — attach

Watch a working agent on its task page: its actions and output as they happen, beside the conversation work D builds. `switch task watch` is the first step of it, in the terminal; its formatting is written to be reused by the page.

## Work E — Dependencies between tasks

A task can depend on other tasks: released, it waits until they are Done, then starts by itself. The design is `adr/0007 Dependencies between tasks`.

```
E1 Store, CLI and the daemon holds ──┬──▶ E2 The page shows and sets dependencies ──┐
                                     │                                              ├──▶ TASKS RUN IN ORDER
                                     └──▶ E3 Agents order the tasks they create ────┘
```

| Slice | What it adds | What you can do after it |
| --- | --- | --- |
| **E1 Store, CLI, daemon** | The dependencies of a task in the store; `switch task create --depends-on`, `switch task edit --depends-on` and `--no-depends-on`; circles and self-dependency refused; the daemon does not start a Ready task until every task it depends on is Done; `switch task list` and `switch task show` say what a task depends on and what needs it, with a dropped dependency called out | Release a whole chain at once from the terminal and let it run in order |
| **E2 The page** | A held task's card and page show `depends on …` with that task's state and a link; the task page shows what needs it; the New task form and the task page set and change dependencies | See why a Ready task is not starting, and wire tasks from the browser |
| **E3 Agents order their tasks** | The `create_task` tool takes the dependencies of the new task; the instruction text says when to use it | An agent that splits work into several tasks hands you a chain, not a pile |

E2 and E3 both need E1 and are independent of each other.

**State on 1 Dec 2026:** E1 and E2 are merged, E3 is with its agent. The tasks are in the project `task-dependencies`. Tasks created from now on state their order as real dependencies, not as a sentence.

**Reached when:** you have released several dependent tasks together and each started when the one before it was Done, without you watching.

## Work F — Agent types

A task has a type, and the type decides how its agent works and what it hands back. The design is `adr/0008 Agent types`.

```
F1 Blocks and files ──▶ F2 The type on a task, ──┬──▶ F3 Bug fix ─────────────────────────────┐
(no behaviour change)   with feature             ├──▶ F4 Investigation (worktree, no branch) ─┼──▶ AGENTS WORK BY TYPE
                                                 └──▶ F5 Design (needs F4, and E1 + E3) ──────┘
```

| Slice | What it adds | What you can do after it |
| --- | --- | --- |
| **F1 Blocks and files** | The instruction text split into the base, shared blocks and one file per routine; the text every agent receives is unchanged, and a test proves it | Nothing new; later slices stop colliding on one file |
| **F2 The type on a task** | The type in the store; `switch task create --type`, `switch task edit --type` until the task starts; the New task form; `create_task` takes it; shown in lists, on the card and the page, with a filter on the board. `feature` is the first type, and a hand-back without a pull request is refused for it. A task with no type behaves as before | Say what kind of work a task is, and see it |
| **F3 Bug fix** | The `bugfix` type: reproduce with a failing test first, the plan is the diagnosis, then the shared pull request blocks | Hand over a bug and get the test that proves it was there |
| **F4 Investigation** | The `investigation` type; the worktree with no branch; hands back a `Findings` doc with a recommendation and proposed follow-up tasks, created on your approval | Ask a question about the code and get an answer, not a pull request |
| **F5 Design** | The `design` type: the decisions with options, asked as decisions on an ask; a decision doc; the slices created on approval, with their types and dependencies | Run a design discussion like this one inside Switch |

F3 and F4 both need F2 and are independent. F5 needs F4 (the worktree with no branch, follow-up tasks on approval) and work E's E1 and E3.

**Reached when:** a design task has produced a decision doc and a chain of typed tasks that you released together and that ran in order.

## Where the works meet

They change different things (D: the conversation and how the daemon talks to an agent; E: which Ready task the daemon picks), so they can run side by side. Both add a schema step: the one merged second goes after the first, as each task already says.

Work F changes the instruction text, which D5 and D6 also touch (one sentence each). F1 moves that text into several files: whichever of F1, D5 and D6 merges later carries its sentence to the new place.
