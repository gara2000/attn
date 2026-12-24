# ADR 0018 Human tasks

Status: **accepted**, 24 Dec 2026 (Firas). Decided in the lead task human-tasks#362 (its doc `Brief`, decisions 1 to 19 and the minor ones m1 to m11, confirmed by the developer on 23 and 24 Dec 2026).
Built by its slices: A, a human task from the CLI (task 373); B, docs on any task from the page; C, a human task on the page; D, human tasks on the board; E, notes on a human task; F, a pull request linked to a human task; G, hand-over to an agent; H, agents create human tasks; I, "Your tasks" in `attn stats`.
Extends ADR 0008, decision 2 ("a type decides the routine, the hand-back and the worktree"): a type may have no routine, no hand-back and no worktree.
Amends the one loop of ARCHITECTURE.md only by adding who works a task: an agent, or the developer.

## Context

The developer's own work (review this, publish to npm, decide X, write the launch story) lived outside attn.
attn showed half of what was in flight, and an agent could not wait for the developer or hand them something except through an ask.
Every task had a type, every type was an agent's routine (`TASK_TYPES`, each with a required `routine`), and Ready to Doing was done only by the daemon's claim.
Dependencies, priority, title, project and docs were already blind to the type.

## Decision

1. **A human task is a built-in type, `human`**, with no routine, no hand-back and no worktree; the daemon never starts it.
   It gets the badge, the type filter and the lists' label for free, and handing over is a change of type.
   Rejected: a field "worked by" on any task (a schema step and a second axis everywhere); a separate to-do object (no dependencies with agents' tasks, a to-do app bolted on); the names `me` (odd in an agent's tool call) and `developer` (reads as one more agent role).
2. **The same states, moved by the developer**: Backlog, Ready (held while a dependency is open), Doing (the developer said they started), Done or Dropped; no Attention, no Failed.
   Rejected: open then closed only (the board cannot show what the developer is on); states of its own (a second lifecycle).
3. **The same board, marked, with a Mine / Agents / All choice**, and the same filter in `task list`.
   Rejected: a screen "My work" (the two kinds never seen together); the mark alone (no one-click view).
4. **Dependencies both ways** between human tasks and agents' tasks.
   Rejected: none (loses what a to-do app cannot do).
5. **The first version is full**: hand-over and agents creating tasks for the developer are in.
6. **A human task is handed to an agent at any time while open**: it gets an agent type, and the agent starts fresh from the description and the developer's notes.
   Rejected: only before the developer started.
7. **An agent's task becomes the developer's only when it never started**: a change of type.
   Rejected: whenever its agent is not at work, and while it works (session, worktree, open ask to settle: the largest slice).
8. **Any agent may create a task for the developer**, as it creates any task: a lead's slice, a follow-up created after approval, in the Backlog; a lead is told when its human slice closes, like any slice.
   Rejected: leads only; nobody.
9. **A human task counts as needing the developer when an agent's task waits for it**: Ready or Doing, it shows under Needs you on the board and is counted there, with no notification of its own.
   Rejected: never (nothing says agents are stopped behind the developer); every Ready human task (the asks drown).
10. **A human task holds notes, docs and a pull request the developer can link.**
    Notes are the developer's, on human tasks only; on an agent's task what the developer writes still goes to the agent.
    Rejected: notes on any task (two boxes on an agent's page); notes only; no pull request on a new human task.
11. **A pull request linked to a human task is followed as an agent's**: checks and state shown, approval in attn, merged by the daemon in the queue, its merge closes the task; nothing is sent on a red check or a review comment.
    Rejected: followed but never merged by attn (a second rule by type).
12. **Docs on a task, for every task, from the page**: New doc on the task page; New doc on the Docs screen with a choice of task; a project doc can be moved onto a task or back; a doc still belongs to one place (ADR 0003 unchanged).
    Rejected: create only; one doc linked to several tasks (a new table and a change to ADR 0003).
13. **Human tasks have a section of their own in `attn stats`, "Your tasks"**: per human task closed Done in the period, time not started, time in Doing, total, and their sums; the agents' figures leave human tasks out.
    Rejected: the same table (the totals would mix the developer's hours with the agents').
14. **An agent may create a human task, and edit, ready or close it as any task; it never changes a type to or from `human`.**
    Hand-over is the developer's: `edit_task` refuses such a change of type; the tools' rule "only when the developer asked" for ready and close is unchanged.
    Rejected: create only (a lead could not ready its human slice); everything (work would change hands without the developer).
15. **The commands**: `attn task start <id>`, `attn task note <id> "<text>"`, `attn task link <id> <pull request's address>`; each is refused on an agent's task, naming what to use instead, and `task tell` on a human task is refused naming `task note`.
    Rejected: `task tell` writing the note (one command with two meanings).
16. **The filter**: `attn task list --mine` (human tasks) and `--agents` (the others); neither lists all, as today; the page's control reads Mine / Agents / All.
    Rejected: `--who mine|agents`.
17. **Moving a doc from the CLI**: `attn doc edit <n> --task <id>` and `--no-task`.
    Rejected: a command `doc move`.
18. **A model can be set when a human task is handed to an agent**: the hand-over names the type and, if wanted, the model; left out, the default applies as for any task.
19. **Notes are stored as the existing `developer` entry**, on a human task: no schema step; at a hand-over they are what the agent is given at its first run, as kept messages already are.
    Rejected: a new kind of entry (a schema step rebuilding the table, and code of its own to hand the notes over).

Minor, settled by the lead: a human task starts in the state `task.start` says (one created by an agent in the Backlog, m1); it closes from any open state and goes back from Doing to Ready (m2); it records a directory, and a model given for it is refused (m3); handed over, it goes to Ready from Ready or Doing and counts as never started (m4); an agent's task waits for it when it depends on it directly and is Ready and held (m6); `--mine` and `--agents` together are refused (m7); each move writes a `system` line (m8); `file_triage` refuses `human` (m10).

## How it is built

- The type's entry in `src/core/task-types.ts` says `developer: true`; everything that asks "is this a human task" reads that field (`isHuman`, `HUMAN_TYPES`, `AGENT_TYPES`), never the name.
- `task start` sets Doing without stamping `started_at`, which keeps meaning "an agent ran": a human task started by the developer still counts as never started, for the type change, the directory, the hold and the claim.
- The moves' lines are constants of `src/core/index.ts`: `STARTED_LINE`, `PUT_BACK_LINE`, `closedLine`, `REOPENED_LINE`; a release from the Backlog writes none, so the time not started is read from `created_at`.

## Consequences

- `TaskType` is a union of an agent's type and the developer's; code that reads a routine, a hand-back or a worktree reads `AGENT_TYPES` or `agentType`, and `typeRules` gives a human type none.
- The agents' instruction texts and tools' descriptions do not name `human` until slice H.
