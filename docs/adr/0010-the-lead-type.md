# ADR 0010 The lead type

Status: **accepted**, 6 Dec 2026 (Firas). Tasks that build it: manager-type#134 to #139.

A fifth task type, `lead`: one agent that scopes a feature with the developer, creates its slices, releases them, answers their agents where it can, and brings to the developer only what needs them.
(The design was discussed under the name "manager".)

## Context

What exists (main at 13ff0bc, 6 Dec 2026):

- A `design` task grounds, asks decisions in rounds, records `Decision`, creates its slices in the Backlog with types and dependencies, hands back and is closed. The developer then releases each slice, answers its plan approval and questions, and reviews its pull request.
- A slice's agent asks in three cases: a `plan` (when a fixed list of triggers holds), a `question`, a `handback`. An ask puts its task in Attention, in the developer's queue, with a notification.
- An agent lives for one turn and must end on an ask; a task has at most one open ask. Switch already wakes an agent by answering its open ask itself (the CI nudge, the merge-queue resolution).
- Agents can create tasks (`create_task`, at most 20 per task, `created_by` recorded), read and edit them (`task_list`, `task_read`, `edit_task`), and since 6 Dec make one Ready and close one (`ready_task`, `close_task`, "only when the developer asked"). No tool answers another task's ask.
- A task's description is its first prompt and is fixed once the task has started.
- Three conditions that are not states: paused (Attention with no open question), waits to merge (`WAITS_TO_MERGE`), held (`HELD`). The board has a column per state and nothing else (ADR 0009, decision 2: no Merging column).
- Approving a pull request merges it (ADR 0009); it is the developer's action and has no agent tool.
- The four types are named after the work (`feature`, `bugfix`, `investigation`, `design`); their icons are already people doing a job.

What constrains the design:

- The lead cannot stay running between events, so it must wait on an ask that is not for the developer and be woken by Switch.
- Today every answer is the developer's or Switch's own. An answer by another agent must be told apart everywhere it shows.
- A held slice starts on the poll after its dependency is Done, before anyone could revise its contract.
- The instruction text is read by every agent: a change to it needs its plan approved first (CLAUDE.md).

## Decisions

### Scoping

1. **The lead scopes in nine steps and records them in one task doc, the `Brief`**, the source it answers from. Ground; agree the outcome and its "reached when"; draw the boundaries (in, out, must not change); take the decisions in rounds, each recorded with why and what was rejected; cut the slices; write a contract per slice; agree the delegation; list the unknowns (a blocking one is an `investigation` slice that runs first); rehearse (write the questions each slice's agent is expected to ask and answer them from the Brief, asking the developer those it cannot) and read back for approval with kind `plan`. Nothing is created before the approval.
   Why: what a slice's agent asks is predictable, so a brief that answers those questions in advance is what lets someone answer in the developer's place. The reasons are recorded because the lead will meet cases a decision does not name.
2. **Every slice's contract is written up front.** A contract holds the acceptance criteria, "Test it yourself", what is out of scope for the slice, and the foreseeable plan decisions answered now: for each slice the lead walks the plan-approval triggers (a schema step, a new dependency, a name the user types or sees, a change to the architecture map, a deletion or migration) and puts each "yes" to the developer once.
   Why: one long conversation at the start instead of an interruption per slice.
3. **Contracts are revised after each merge.** When a slice is merged, the lead reads what was merged and revises the contracts of the slices that depend on it (`edit_task`, possible because they have not started), before they are released.
   Why (the developer's addition): later slices are scoped before earlier ones have taught anything.
4. **A revision needs the developer's approval only when it changes what was agreed**: acceptance criteria, scope, a decision, or the list of slices come as a `plan` on the lead's task; a change of detail (a file moved, a name the merged slice chose) is a note.

### Authority

5. **The lead answers a slice from the Brief, plus its own judgement on reversible details** that stay inside one slice and are cheap to undo. Every judgement is a note on the lead's task saying it was a judgement.
6. **The lead approves a slice's plan that fits its contract.** Anything the contract did not foresee (an unplanned schema step, dependency, name) is passed to the developer.
7. **The lead checks a slice's hand-back before the developer sees it.** A criterion unmet or unproved is sent back to the slice's agent; otherwise the hand-back is passed to the developer with a note of what was checked.
8. **The lead never approves a pull request, never closes a slice, never widens the scope, never reverses a recorded decision.** There is no tool for the first; the others are the routine's rule.

### Mechanism

9. **One session.** The lead is one task whose session is resumed for each event, so the agent that scoped the work answers. The Brief is its written memory.
   Events wait in turn: two slices asking together are handled one after the other.
10. **The lead waits on an ask of its own kind, and Switch wakes it.** After releasing, its turn ends on an ask of kind `waiting`, which is never in the developer's queue and notifies nobody. Switch answers it itself with the events since the last wake: a slice asked, a slice was merged, a slice failed, a slice was closed or dropped, the developer answered a slice directly.
    Why: it is the mechanism of the CI nudge, with no process kept alive.
11. **An ask from a slice of a lead goes to the lead first, of every kind, and reaches the developer only when the lead passes it on** (the developer's rule). The lead has two new tools, both refused unless the caller is a lead and the task named was created by it:
    - `answer_task`: answers the slice's open ask. The answer records the lead's task, shows as `Answered by lead <project>#<n>`, and the slice's agent is told it comes from the lead.
    - `pass_to_developer`: passes the slice's open ask on, with the lead's recommendation and why it did not answer. The task then appears in the developer's queue, the recommendation above the question, and the notification is sent then. The developer answers the slice directly; the lead is told the answer at its next wake.
12. **"With its lead" is a condition, not a state**: Attention, an open ask, created by a lead that can act, and the ask not passed on. One fact is stored, on the question's row: when it was passed on. One rule in the core (`WAITS_FOR_LEAD`), which `ask list`, the Attention screen, the counts and the notifications follow, as they follow `WAITS_TO_MERGE`.
    Why: the same shape as paused, waits to merge and held; a stored state would touch the claim, the nudges, the merge queue, pause, stats, the CLI and the page.
13. **The board draws it in a column of its own, `With lead`, and the merge queue gets one too** (the developer's choice). Both are conditions drawn as columns, not states. This reverses the part of ADR 0009, decision 2, that refused a Merging column.
14. **The lead releases each slice itself, once revised.** On approval of the Brief it makes Ready the slices that depend on nothing (`ready_task`, the approved Brief being the developer's request). After each merge it revises, then makes Ready the slices that merge unblocked. The rest wait in the Backlog, not Ready and held.
    Why: a slice released early would start on its old contract, which cannot change once it has started.
15. **The main steps and the judgements are notes on the lead's task** (the developer's addition): each scoping step reached, each slice released, each answer given with the line of the Brief it rests on or the word judgement, each ask passed on, each revision.

### Names

16. **The type is called `lead`** (the developer's choice, over `manager` and `epic`): a tech lead scopes, answers from what was agreed and reviews first, without shipping on their own authority; `manager` suggests the approvals it does not have.
17. **The other types are renamed to roles too** (the developer's addition), so that every type names who does the work, as `lead` does and as the icons already do. The four new names are not chosen here: slice M6 proposes them and the developer picks.

## Rejected

- **Lighter contracts, or contracts written just before release**: fewer questions up front, but the lead could answer little alone, or the developer is needed during the run.
- **Answering only what the Brief settles**: safer, but details of no consequence would still interrupt the developer.
- **Every plan approval to the developer**: one interruption per slice, most of them foreseeable.
- **A fresh agent per event**: small parallel runs, but everything said that did not reach the Brief is lost, and more new mechanism.
- **Escalations relayed on the lead's task**: one place to answer, but a retelling in both directions and one ask at a time.
- **Hand-backs straight to the developer**: the developer would catch what the contract already says.
- **All slices Ready at once, held by dependencies**: no room for the revision after a merge.
- **A revision always, or never, approved**: an interruption per merge, or agreed criteria changing unseen.
- **A new stored state for "with its lead"**: a table rebuild and every reader of a state to teach.
- **A lead that retries a failed slice**: retrying stays the developer's (2026-11-25).
- **The names `manager` and `epic`**: the first overstates its authority; the second reads badly where the agent acts ("answered by epic").

## Consequences

- The loop at the top of `ARCHITECTURE.md` gains a case: a slice's agent that needs someone is first seen by its lead.
- A type now decides a fourth thing, the tools it may call (`answer_task`, `pass_to_developer`), which ADR 0008, decision 2, had left out.
- An answer has three possible authors: the developer, Switch, a lead. `switch stats` should count the time a slice waits for its lead as the agent's, not the developer's (not in the slices below; to file when M2 lands).
- A lead's worth is bounded by its Brief: a thin Brief means most asks are passed on, which is safe but saves little.
- The developer still approves every pull request and closes the lead's task.
- `design` stays (under its new name after M6): a lead is for work to be delivered, a design for a decision alone.
- M6 renames stored type names and what the developer types (`--type`), so it carries a schema step and touches every place a type's name is written, the instruction text and its fixtures included. M1 and M6 both edit `src/core/task-types.ts`: whichever merges second adapts.

## Smaller points, settled by the agent

- The type: `lead`, routine `lead`, hands back a task doc `Brief` (checked like `Decision`), detached worktree. Before revising it brings its worktree to the tip of the default branch (`git fetch`, `git checkout --detach`).
- The note limit of 50 per task is 500 for a lead.
- The 20 tasks per task limit stays.
- The developer can always answer a slice directly, even while it is with its lead; the lead's late answer is refused as already answered.
- "A lead that can act" is one that is Doing, Ready, or in Attention on a `waiting` ask. When it failed, is paused or is closed, its slices' asks go straight to the developer.
- While the lead waits on the developer for its own question, events queue and are given in order with the answer's run.
- A failed slice is reported to the developer by the lead (an ask on its own task) and not retried.
- When every slice is Done, the lead hands back with what was built, criterion by criterion, and the developer closes it.
- A waiting lead's card is drawn in the Doing column with `leading: 2 of 5 slices done`, since nothing is asked of the developer. M4's plan may change this.
- Which events have been told to the lead must be stored; proposed for M2's plan: a small table of events (lead, slice, kind, when, told when), written by the core where each thing happens.
- The CI nudge and the merge-queue resolution answer a slice's open ask as today, whoever it waits for.

## Slices

### M1 — The `lead` type scopes and writes the Brief
- Type: `feature`. Depends on: nothing.
- Adds: the type's entry, its routine (the nine scoping steps, the contract per slice, the notes for each step), the hand-back check on the doc `Brief`, the note limit, creation of the slices on approval with their contracts as descriptions, and release of the slices that depend on nothing. In this slice the lead then hands back, as a design does.
- The instruction text changes: the plan needs approval.
- After it: create `--type lead`, be walked through the scoping, approve a Brief, and see the first slices start. You still answer every slice yourself.

### M2 — A slice's ask goes to its lead first
- Type: `feature`. Depends on: M1.
- Adds: the ask kind `waiting` and the wake by Switch on a slice's ask; `WAITS_FOR_LEAD` and the passed-on column; `answer_task` and `pass_to_developer`; the author of an answer recorded and shown in `task show`; `task list` saying `with its lead`; the routine's part on answering (the Brief or a judgement, plan approval against the contract, the hand-back check, notes).
- The largest slice: its plan may propose to split the store and tools from the routine.
- After it: a slice's question is answered by the lead with a note saying why, or arrives in your queue with a recommendation; a hand-back arrives checked. Dependent slices are still released by you, or by telling the lead.

### M3 — The lead follows merges: revise, release, finish
- Type: `feature`. Depends on: M2.
- Adds: the wake on a slice merged, failed, closed or dropped, and on your direct answer; the routine's part on revising contracts after a merge, asking you when a revision changes what was agreed, releasing the next slices, reporting a failed slice, and the final hand-back when all are Done.
- After it: approve the Brief, then only answer what is passed on and approve pull requests, until the lead hands the feature back.

### M4 — The page shows led work
- Type: `feature`. Depends on: M2.
- Adds: the board column `With lead`; on a slice's page the lead's recommendation above a passed-on ask and `Answered by lead`; on the lead's page its slices with their states; the waiting lead's card line.
- After it: follow a led feature from the browser.

### M5 — A board column for the merge queue
- Type: `feature`. Depends on: nothing.
- Adds: a column `Merging` drawing the tasks that wait to merge (`WAITS_TO_MERGE`), in queue order, out of the Attention column. Records the reversal of ADR 0009, decision 2, for the column.
- After it: see at a glance what is approved and waiting to merge.

### M6 — The task types are named after roles
- Type: `feature`. Depends on: nothing.
- Adds: new names for `feature`, `bugfix`, `investigation` and `design`, each a role, proposed in the plan for the developer to pick; the stored names migrated by a schema step; the CLI, the tools, the page, the instruction text and the docs following. The old names typed are refused with the new one named.
- After it: `task create --type <role>` for every type, and every list and badge showing roles.

### M7 — Add the lead type's ADR to docs/adr
- Independent: depends on nothing.
- Adds: this ADR, `docs/adr/0010-the-lead-type.md`, and a line in `decisions/` recording it.
- After it: the design of the `lead` type is in the repository, read beside its slices.

### Order

```
M1 Scope and Brief ──▶ M2 Asks go to the lead ──┬──▶ M3 Merges: revise, release, finish ──▶ A FEATURE DELIVERED BY ITS LEAD
                                                └──▶ M4 The page
M5 Merge queue column (independent)
M6 Types named after roles (independent)
M7 Lead ADR in docs/adr (independent)
```
