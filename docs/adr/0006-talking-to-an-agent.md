# ADR 0006 Talking to an agent

Formerly ADR 4 in NoteCove.

Status: **accepted**, 27 Nov 2026 (Firas). Implemented by stage D of `roadmap/Path to self-hosting`. Related: `adr/0003 Project, task and doc`, `adr/0005 The web interface`.

## Context

An agent could be reached only when it asked: `ask` ended its turn and the developer answered that ask. While it worked it was deaf, so wrong work could not be corrected and context could not be added. Claude Code's headless mode accepts input while running (`--input-format stream-json`): a message is handed to the agent when its current action ends, and an interrupt request cancels the action in progress. Both were verified by experiment on Claude Code 2.1.323, not from documentation. A later stage will let the developer attach to a working agent and watch it; it will read what this stage stores.

## Decision

**The journey**

1. **One path.** The developer talks to a **task**, never to a question: `switch task tell <task> "<text>"`, and one message box per task in the page. `switch ask answer` is removed. The attention queue stays, as the list of tasks waiting on the developer.
2. **What a message is, is decided by the task's situation when it is recorded:**

```
Task is …                         The message …
─────────────────────────────────────────────────────────────────────────────
waiting on a question (Attention)  is the answer; the agent resumes with it
paused by you (Attention)          resumes the agent with it
working (Doing)                    is context, handed over when the current action ends
not running (Backlog, Ready,       is kept and handed over at the next run;
  Failed)                            it never starts anything by itself
closed (Done, Dropped)             is refused
```

1. **Urgency is a flag, not another path.** `tell --now` cancels the action in progress and hands the message over at once; the agent continues the same run with it. Without an agent working, `--now` changes nothing.
2. **Pause.** `switch task pause <task>` cancels the action in progress and ends the run. The task goes to **Attention** with a line written by Switch ("Paused by you"). The next message resumes it. No new state.
3. **The agent can speak without stopping.** A `note` tool adds a line to the task's conversation and lets the agent carry on. A note changes no state and sends no notification. `ask` stays the only way to wait for the developer.

**The model**

1. **One conversation per task,** stored as one `messages` table in order: the agent's questions and notes, the developer's messages, Switch's own lines. A developer message records what it was (the answer to which question, or context) and when it was handed to the agent. The `asks` table is migrated into it. A task still has at most one open question.
2. **The agent process lives for one turn, as before.** While it works, its input stays open for messages, `--now` and pause. When the turn ends the daemon closes the input and the process exits; the next message starts a new process that resumes the session. Messages not handed over before a run ended go first in the next one.
3. **The end of a run is read from the agent's output** (its result line), no longer from the process exiting by itself. A run that ends with no open question and no pause is still Failed.
4. **Everything that speaks Claude Code's input protocol is in one module of the daemon,** with a check that can be run by hand against the real `claude`, because the protocol is not a documented contract.

## Rejected

- **Two paths** (`answer` for questions, `tell` for context): the developer must first work out which situation the task is in, and the page needs two boxes.
- **Every message cuts in:** a passing remark would kill a long build or leave a file half written.
- **A Paused state:** an eighth state for what is already "waiting for the developer".
- **A message that wakes a task** (retries a Failed one, readies a Backlog one): sending a message must never start an agent.
- **Keeping asks and adding a second table:** every reader would merge two tables by time, and the same typed sentence would be stored two ways.
- **Keeping the process alive while it waits:** idle processes for hours, and the resume path is needed after a restart anyway.

## Consequences

- The task page and the Attention screen (C4, C5) move from asks to the conversation; their answer box becomes the task's message box.
- An answer can no longer be sent "to ask 3-1": a message to a task that has just asked is its answer, even if the developer had not read the question. The page shows the open question above the box to make that visible.
- Agents may over-use `note`; its instruction text and the absence of notifications limit the cost.
- A Claude Code release may change the input protocol; point 9 confines the repair to one file.
