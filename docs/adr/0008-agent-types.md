# ADR 0008 Agent types

Status: **accepted**, 1 Dec 2026 (Firas). Built by work F of `roadmap/Switch runs Switch`.

## Context

Every agent gets the same base instruction, and a task that runs in a git worktree also gets the one code routine: plan, build, pull request, hand back. What selects the routine is a side effect (whether the task's directory is a git repository), not what the task is. A design task or an investigation therefore runs on the routine for writing code, gets a branch it does not need, and is asked for a pull request it should not open. The kind of work is written by hand in titles ("[Design]").

## Decision

1. **A task can have a type.** One type per task, chosen at creation: `switch task create --type <name>`, the New task form, and the `create_task` tool. It can be changed with `switch task edit --type` until the task first starts, and not after. Types are the same for every project.
2. **A type decides three things**: the agent's routine, what the agent must hand back, and the kind of worktree the task gets. Nothing else: not the model, not the tools.
   Extended on 6 Dec 2026 (ADR 0010, decision 11): a type decides a fourth thing, the tools its agent may call. A `lead` alone may call `answer_task` and `pass_to_developer` and ask with kind `waiting`; the type's entry says so in one field, `leads`.
3. **Types are built into Switch, one file per type**, changed by pull request like any code. There is no user-defined type.
   Superseded on 18 Dec 2026 by ADR 0016: the developer defines types of their own, kept in attn's store; the built-in types stay in code.
4. **The first four types.**

   | Type | Routine in one line | Hands back | Works in |
   | --- | --- | --- | --- |
   | `feature` | Plan, build with tests, pull request, green and mergeable | A pull request | A worktree on its own branch |
   | `bugfix` | Reproduce with a failing test, find the cause, fix, pull request | A pull request, with the test that failed before | A worktree on its own branch |
   | `investigation` | Read and measure, change nothing | A doc `Findings`, with a recommendation and proposed follow-up tasks | A worktree with no branch |
   | `design` | Lay out the decisions with options, ask, record what was decided | A decision doc and the slices | A worktree with no branch |

5. **A task with no type behaves as today**: the base instruction and, in a git repository, the routine that `feature` names. The type is optional.
6. **The text is assembled**: the base every agent gets, then shared blocks written once (the plan and its approval rule, acceptance criteria, the pull request steps, green and mergeable, the hand-back), then the type's own part. A type's file says which blocks it uses.
7. **A worktree with no branch** for types that hand back a doc: made at the current `main`, no branch, no pull request expected, removed when the task closes. Outside a git repository such a task runs in its directory, as an untyped task does.
8. **Follow-up tasks are proposed, then created on approval.** An investigation or a design lists its follow-up tasks in its doc, each with a type and what it depends on, and asks. When the developer approves, the agent creates them in the Backlog with those types and dependencies (ADR 0007), then hands back. Nothing is created before the approval.
9. **Switch checks the hand-back.** A hand-back that lacks what the type requires is refused with a message naming what is missing, so the agent corrects it before the developer is disturbed. A plain question is never refused, and a hand-back that says why the deliverable is impossible is let through.
10. **The type is shown** in lists, on the card and on the task page, and the board can be filtered by it.

## Why

- **Routine and deliverable, not a full profile** (2): these three are what differ between kinds of work today. Model and tools per type can be added when a type proves to need them.
- **Built in** (3): the text drives every agent of that type, so it is tested and reviewed like code. One file per type also ends the conflicts on the single instruction file, which most changes touched.
- **Optional** (5): nothing existing changes, and types are adopted one task at a time. Agents' triage tasks need no type invented for them.
- **Assembled from blocks** (6): `feature` and `bugfix` share the pull request and CI steps. Written twice, they drift.
- **No branch for doc types** (7): the agent reads fresh code and can run it, without a branch nobody merges and without touching the developer's checkout.
- **Created on approval** (8): the Backlog holds only work the developer agreed to.
- **Refused, not flagged** (9): the agent can fix a missing deliverable in seconds; the developer catching it costs a round trip.

## Rejected

- **Types as docs in the store, editable from the page**: tuning without a release, but untested text would drive every agent and one bad edit breaks every task of a type.
- **Types as files in each repository**: tasks outside a repository would have none, and every repository must be set up.
- **A type required on every task**, and **a type guessed from the description**: the first taxes one-line tasks; the second runs the wrong routine silently when it guesses wrong.
- **One text with conditional sections**: every agent reads rules that do not apply to it.
- **Doc types in the developer's checkout**: the agent sees whatever state it is in and can change files being worked on.

## Consequences

- `src/daemon/instructions.ts` is split before any type is added.
- A type is not a tag: tags, when they come, are free labels for grouping and select no behaviour.
- The `design` type needs work E (dependencies in `create_task`) to hand over an ordered set of slices.
