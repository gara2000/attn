# ADR 0021 Dragging on the Board

Status: **accepted**, 31 Dec 2026 (Firas). Decided in the lead task dragging-tasks#476 (its doc `Brief`, decisions 1 to 7 and the minor ones m1 to m8, and its doc `Moves matrix`, agreed by the developer cell by cell on 31 Dec 2026).
Built by its slices: S1, back to the Backlog and start from it (task 477); S2, the moves matrix in the core, its drop route and this ADR (task 478); S3, drag a card between lanes; S4, drop a card on Done or Dropped.
It extends ADR 0018's m2 (a human task goes back from Doing to Ready): a human task also goes from Doing to the Backlog and from the Backlog to Doing in one move, recorded in `decisions/2026-12-31-human-task-backlog-moves.md`; ADR 0018's text is left as it is.
It reverses what the guide's page said since the Board's redesign (B3a of ui-improvement#270): "Dragging cards between lanes stays out of the page", which no ADR recorded.

## Context

- A task changed state on the Board only through its card's ⋯ menu (`actionsFor` in `web/src/TaskActions.tsx`, a copy in the page of what the core allows), each action a route of `src/daemon/page.ts` calling a core function (`readyTask`, `startTask`, `closeTask`, `retryTask`).
- The Board's lanes: Needs you (Attention, Failed, Agents wait for you), In flight (Backlog, Ready, Doing, With lead, Merging) and Closed (Done, Dropped) when "Show closed" is on.
  With lead, Merging and Agents wait for you are conditions drawn as lanes, not states; a lead waiting for its slices is drawn in Doing.
- Nothing returned a task to the Backlog, and a human task started only from Ready; S1 (task 477) added both.
- The page had no drag-and-drop library, and CLAUDE.md asks for no dependency or component without the developer.

## Decision

1. **The moves are those of the matrix below**, agreed by the developer cell by cell.
   Three cells were chosen apart: Failed → Ready is Retry, never from scratch (rejected: refused, Retry in the menu only); a human task's Backlog → Doing is one move that makes it Ready and starts it (rejected: refused, Ready first); closing by drag follows the menu exactly, Merging, With lead and waiting leads included (rejected: a narrower rule for drags, which would differ from the menu's).
2. **The matrix lives in the core, in one place**: `dropRule` in `src/core/moves.ts` says, for a task's facts and a lane, whether the drop is taken and which move it makes, or why it is refused, in a sentence.
   The cards of `GET /api/tasks` carry the lanes that take them (`dropLanes`), and one route performs a drop: `POST /api/tasks/<n>/drop` with `{ "to": "<lane>" }` (`dropTask` in `src/core/index.ts`), which calls the core's existing function for the move and answers a refused cell with the matrix's sentence, changing nothing.
   The lanes are named as the Board's `data-state` names them: `backlog`, `ready`, `doing`, `withLead`, `merging`, `attention`, `failed`, `waited`, `done`, `dropped`.
   Why: the page copies no rule, and every refusal is the core's text.
   Rejected: the matrix in the page beside `actionsFor`, calling the existing routes (the rule written twice, and refusals of moves with no route worded by the page).
3. **The drag is hand-written pointer events.**
   Why: no dependency, and the dragged card is drawn by the page, themed and visible in screenshots.
   Rejected: the browser's own drag-and-drop (its picture of the card is not themable and absent from screenshots); a library such as dnd-kit (a new dependency in the bundle).
4. **Done and Dropped appear as a bar docked at the bottom of the window while a card is dragged**, leaving when the drag ends.
   Why: always in reach without scrolling, and no lane moves under the pointer.
   Rejected: two lanes added at the right of In flight (the row shifts, out of reach from Needs you); the Closed section opened during the drag (needs scrolling while dragging).
5. **A drop on Done or Dropped confirms, both, as the menu does.**
   Why: closing releases the tasks that depend on it and tells its lead, which reopening does not undo.
   Rejected: only Dropped confirming; neither confirming.
   The route itself confirms nothing, as the `close` route does not: the confirmation is the page's.
6. **A refusal is a notice over the Board that stays until dismissed**, naming the task, the lane and why; it goes when closed or when another drag starts.
   Rejected: a notice that leaves by itself (gone before read); the reason shown on the lane (too narrow for a sentence).
7. **The matrix is recorded in this ADR.**
   Why: the developer asked for it.

Minor, settled by the lead: a human task's Backlog → Doing held by a dependency is refused whole and stays in the Backlog (m1); a drop on the lane the card is drawn in does nothing, sends nothing and says nothing (m2); each new move writes a `system` line (m3); "never started" is the core's existing reading, the one `dirChangeable` uses (m4); with "Show closed" on, the Done and Dropped lanes of Closed take drops too, with the same confirmation, and the docked bar appears in every drag (m5); a drop that is Retry asks no confirmation (m6); this ADR's file name, and the change to ADR 0018's m2 recorded in `decisions/` (m7); the ⋯ menu keeps reading `actionsFor`, not rebuilt on the matrix (m8).

## The matrix

A row is where the card is when it is picked up, a column the lane it is dropped on.
**Yes** = the drop does the move; **No** = the drop is refused with a message on the Board and the card stays.
"exists" = the move existed in the ⋯ menu and the CLI before; **NEW** = the transition was added by S1, to the core, the CLI and the ⋯ menu too.
A drop on the lane the card is already in does nothing and says nothing.

### An agent's task (builder, fixer, investigator, designer, lead, custom types)

| From ↓ / To → | Backlog | Ready | Doing | Done | Dropped |
|---|---|---|---|---|---|
| **Backlog** | n/a | Yes (exists: Make ready) | No: the daemon starts it | Yes (exists) | Yes (exists) |
| **Ready, never started** (held by a dependency or not) | Yes (**NEW**) | n/a | No: the daemon starts it | Yes (exists) | Yes (exists) |
| **Ready, started before** (answered, retried or put back by a usage hold, waiting to resume) | No: it has a session and work behind it | n/a | No: the daemon starts it | Yes (exists) | Yes (exists) |
| **Doing**, an agent at work | No | No | n/a | No: closed once the agent hands back | No |
| **Doing** lane, a lead waiting for its slices | No | No | n/a | Yes (exists) | Yes (exists) |
| **With lead** (its ask is with its lead) | No | No | No | Yes (exists) | Yes (exists) |
| **Merging** (approved, waits to merge) | No | No | No | Yes (exists) | Yes (exists) |
| **Attention** | No | No: it resumes when you answer | No | Yes (exists) | Yes (exists) |
| **Failed** | No | Yes (exists: Retry, never "from scratch") | No | Yes (exists) | Yes (exists) |
| **Done** | No | No | No | n/a | No |
| **Dropped** | No | No | No | No | n/a |

### A human task (yours)

| From ↓ / To → | Backlog | Ready | Doing | Done | Dropped |
|---|---|---|---|---|---|
| **Backlog** | n/a | Yes (exists: Make ready) | Yes (**NEW**: makes it Ready and starts it, in one move), refused while a dependency holds it | Yes (exists) | Yes (exists) |
| **Ready** | Yes (**NEW**) | n/a | Yes (exists: Start), refused while a dependency holds it | Yes (exists) | Yes (exists) |
| **Doing** | Yes (**NEW**) | Yes (exists: Put back to Ready) | n/a | Yes (exists) | Yes (exists) |
| **Done** | No | No | No | n/a | No |
| **Dropped** | No | No | No | No | n/a |

A human card shown under **Agents wait for you** is Ready or Doing: it moves by its state's row above.

### Lanes that never take a drop

| Dropped on | Any card |
|---|---|
| **With lead** | No: a task is there because its ask is with its lead |
| **Merging** | No: a task is there because its pull request is approved (approve it on its page) |
| **Attention** | No: a task is there because its agent asked |
| **Failed** | No: a task is there because its run failed |
| **Agents wait for you** | No: a task is there because an agent's task depends on it |

## How it is built

- `src/core/moves.ts` holds the matrix (`dropRule`, its sentences, `dropLanes`) and nothing else: it reads a task's facts (`DropFacts`) and decides.
- `dropFacts` in `src/core/index.ts` reads those facts from what the core already knows: the state, the type's `developer`, "never started" as `dirChangeable` reads it, the Attention conditions (`WAITS_TO_MERGE`, `WAITS_FOR_LEAD`, a lead's `waiting` ask), `waitedForBy`, and for a human task in the Backlog or Ready whether a dependency is not Done; no schema step, no stored data.
- `dropTask` there makes each taken cell's move through `readyTask`, `backlogTask`, `startTask`, `retryTask` (never `fresh`) or `closeTask`, which check their own rules again: a refusal of theirs (a dependency holds the start, the task changed meanwhile) is answered with their own words.
- A held human task's Doing is taken by the matrix and refused by `startTask` with its words (m1); the card's `dropLanes` leaves Doing out while it is held.
- A drop on the lane the card is drawn in is refused in the core with "It is already in <lane>.", so that the route changes nothing; the page sends none (m2).
- A drop on a lane that never takes one gives that lane's reason, also when the lane is the card's state (a Merging, With lead or waiting lead's card dropped on Attention); a human card under Agents wait for you dropped on its state's lane is told "It is already <state>: it shows under Agents wait for you."

## Consequences

- A move the Board offers by drag is a cell of `dropRule`: a new move is a change to this ADR and to that one table, never a rule of the page's.
- The ⋯ menu still reads `actionsFor` (m8): the menu and the matrix agree by the developer's choice, cell by cell, not by code.
