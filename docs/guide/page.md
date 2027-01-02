# The page

## The page

The daemon serves a page in your browser at `http://127.0.0.1:4747`; `sameboard status` prints the address (`Page: …`).
It has six screens named in its sidebar:

- the board (below), which is the first one and leads to each task's own page
- Attention (below), where you answer
- Docs (below), where you read and write a project's docs
- Projects (below), where you add, rename, archive and delete projects
- Status, which shows what `sameboard status` shows: the daemon's data directory, the build it runs, since when, and how many open tasks are in each state
  It also shows your Claude usage, as `sameboard usage` does.
- Settings (see [Settings in the page](#settings-in-the-page)), where you read and change every setting, yours, a repository's or a project's

It keeps itself up to date: a task created or changed from the command line, or by an agent, shows within a few seconds without reloading.
A mark at the foot of the sidebar says whether the page is connected; when the daemon stops it says the connection is lost, and it recovers by itself once the daemon is back.
Under the screens, the sidebar lists **Projects**: **All projects** and each project, with how many asks and paused tasks wait in it; picking one opens the board on it, keeping the board's other filters, and the one the board shows is highlighted.
The button at the foot of the sidebar collapses it to its icons, each naming itself on hover, and expands it again; the browser keeps the choice across reloads.
Collapsed, a project with asks waiting shows their count in a small badge on its letter.
After an upgrade an open page reloads itself.

- `SAMEBOARD_PORT=<port>` (set where you run `sameboard start`) serves the page on another port.
- If the port is taken, the daemon still starts and runs agents without the page, and says why: `Page not available: port 4747 is in use`, in `sameboard start`, `sameboard status` and its log.
- The page is reachable only as `127.0.0.1` or `localhost` on this machine, and refuses requests made by other sites.
- The page answers only a browser that has its key: open, once per browser, the address `sameboard status` prints, which ends in `#key=…`.
  The page keeps the key in that browser and takes it out of the address, so every other address of the page then works as written, across restarts and upgrades.
  A browser without the key sees one screen saying to run `sameboard status`, and nothing of your tasks.
  The key is what keeps another program of this machine out, a confined agent's command included: it reaches `127.0.0.1` but cannot read the key, kept in `page.key` in the data directory.
  A confined agent's commands are refused that file by name, so the key stays hidden where the data directory is not under your home (`SAMEBOARD_HOME=/opt/sameboard`), a place confinement does not otherwise hide.
  The whole data directory is hidden from confined agents' commands, wherever it lies: of it, an agent's commands read only its own worktree, the agents' package cache and its own throwaway home.
  Removing that file and running `sameboard restart` makes a new key, and every browser then needs the new address.

## The board

The page's first screen shows every open task as a card, in three sections laid out by what needs you.
Its heading names the project picked in the sidebar, or **All projects**, with the count of the tasks it shows under it (`Board, 14 open tasks`).
**Needs you** holds the tasks in Attention, then those in Failed, as wide cards edged in their state's colour, each saying how long it has waited (`Attention for 5 min`); with none, it says `Nothing waits for you.`
A third part, **Agents wait for you**, shown only when it has a card, holds your own tasks (type `human`), Ready or Doing, that an agent's task waits for: a Ready, held task of another type that depends on it directly.
Such a card leaves its lane, says `waited for by demo#2`, and counts in Needs you's count; the sidebar's count and the Attention screen stay about asks.
**In flight** holds a lane per state of the work under way: Backlog, Ready, Doing, With lead (only when it has a card) and Merging; an empty lane says `No tasks`.
A card moves by itself as its task goes on.
It shows the task's name (`demo#12`), its title (or, when it has none, the first line of its description, cut at 80 characters), its type, the last folder name of its directory, its model when one was given, and how long it has been in its state (`5 min`, `3 h`, `2 d`).
A held task's card stays in Ready and names the tasks it waits for, `depends on demo#3 (doing)`, as a warning when one was dropped; the line goes when they are Done.
A task whose pull requests you approved is in the Merging lane with the mark **✓ Approved** on its card: it waits to merge, not for you (see Approving a pull request, below).
The card of a task with an approved pull request also says where it is in its merge queue, **✓ Approved · 2nd to merge** or **✓ Approved · waiting for CI** (see The merge queue, below), and follows the queue as it moves.
The card of a task at full permissions carries the mark **full permissions**; a confined task's carries none (see Agents run confined, below).
A card shows its task's priority as a label (`Highest`, `High`, `Low`, `Lowest`); a Medium task's carries none.
Every lane and each part of Needs you lists its cards highest priority first, then the oldest first, Merging aside, which keeps the order of the merge queue.

- The project is picked in the sidebar's **Projects** (see above): all projects (the default) or one of them.
  Archived projects are not offered, and their tasks are not shown.
- The bar with the title, **New task** and these controls stays in view while the board scrolls.
- **Mine / Agents / All** chooses whose tasks show: yours (type `human`), the agents', or both (the default).
  It combines with the other controls; with **Agents** and the type `human` chosen, the board is empty.
- **Type** chooses between all types (the default) and one type.
- **Priority** is **All**, pressed to begin with, then a chip per level, highest first: with All pressed every card shows, and otherwise only the cards of the levels chosen.
  A click on a level's name shows that level alone, and a second click on it shows all again.
  A click on a level's round check adds it to the levels chosen or takes it out, leaving the others as they are.
  A click on **All** shows every level again.
- **Show closed** adds a third section, **Closed**, with a lane for Done and one for Dropped.
  Turning it on scrolls the board to Closed.
- The choices are part of the address (`http://127.0.0.1:4747/?project=demo&type=builder&closed=1`), so a view can be bookmarked.
  The levels chosen are part of it as `priority=highest,high`, highest first, the parameter absent when All is pressed.
  Mine and Agents are part of it as `who=mine` and `who=agents`, absent for All.

**New task** opens a form in a pop-up over the board (the board dimmed behind, not moved; ✕, Esc or Cancel close it, a click outside does not), what `sameboard task create` takes:

- **Title**, optional: a short name for the card, at most 80 characters.
- **Description**, Markdown, in a large box that formats as you type (`# ` makes a heading, `**bold**` bold, `- ` a list), and is stored as Markdown.
- **Project**, the one the board shows to begin with (the default project when it shows all).
- **Directory**, an absolute path (`~/` is your home).
  It suggests the directories the project's tasks already use, most recent first; there is no file browser.
  When the project chosen (the board's, at opening) has a `project.dir`, the field is filled with it; a project without one leaves the field as it is.
  A directory that does not exist is refused with the reason, and nothing is created.
- **Model**, optional.
- **Priority**: Highest, High, Medium, Low or Lowest, Medium to begin with.
  Each level is a chip, chosen with one click (or the arrow keys), the chosen one in its level's colour.
- **Type**, required: one of the types, each with what it hands back (`builder (hands back a pull request)`); none is chosen to begin with, and the form cannot be sent until one is.
- **Depends on**, optional: the tasks it depends on, by number or as `project#number` (`25, default#30`), separated by commas or spaces.
  Typing suggests the open tasks whose number (`2`) or `project#number` (`def`, `default#2`) starts that way, each with its state and title; a click, or the arrow keys and Enter, fills it in the way it was being typed (`25` or `default#25`).
  The down arrow in an empty field lists them all, Escape closes the list.
  A task not suggested (a closed one) can still be typed.
  A project that is not the task's own is refused (`Task 3 is default#3, not demo#3.`).
- **Starts in** Ready or Backlog, starting on your `task.start` (Ready when it is not set).

A refusal is shown as the daemon said it and what you typed stays.
Once created, the task is on the board.

Each card's **⋯** opens a popover headed "Actions for demo#3", with the task's actions one under the other, only those that apply to its state (Esc, a click outside, scrolling or resizing the page, or moving the keyboard out of it close it); the task page (below) has the same actions, grouped by what they do, and where each is there is said after it:

- **Make ready** (Backlog): `sameboard task ready`.
  On the task page: the filled button across the actions' grid, under the heading.
- **Put back to Backlog** (Ready and never started, an agent's or a human task, and a human task in Doing): `sameboard task backlog`.
  On the task page: a button across the actions' grid, beside **Put back to Ready** on a human task in Doing.
- **Start** (a human task Ready, or in the Backlog, where it makes it Ready and starts it in one move): `sameboard task start`.
  On the task page: the filled button on a Ready task, and beside **Make ready** on one in the Backlog.
- **Close as done** and **Drop** (any state no agent works in: Backlog, Ready, Attention, Failed): `sameboard task close [--drop]`, each after a confirmation.
  On the task page: two equal buttons side by side under the next step, Drop in red text, each confirming under them, across the grid.
- **Retry** and **Retry from scratch** (Failed): `sameboard task retry [--fresh]`.
  On the task page: Retry is the filled button at the top of the actions' grid, Retry from scratch beside it.
- **Reopen** (Done or Dropped, on the task page only): `sameboard task reopen`, after a confirmation that names the tasks it holds again; once done the page says so, and the task is back in Attention, Paused or the Backlog, with "Reopened by you" in its conversation.
  It is the button at the top of the actions, under the heading.
- **Move to project…** (any state, when another active project exists): `sameboard task move`, choosing the project.
  On the task page: a click on **Project**'s value in the details, then on the project, moves it at once.
- **Change model…** (any open state: Backlog, Ready, Doing, Attention, Failed): `sameboard task edit --model`, typing the model's name; an emptied field goes back to the default.
  On the task page: the ✎ beside **Model** in the details.
- **Change type…** (Backlog): `sameboard task edit --type`, choosing one of the types; a task that has already started once is refused as the daemon says.
  On the task page: a click on **Type**'s value in the details, then on the type, changes it at once.
  On a human task's page the ✎ beside **Type** is **Hand to an agent…** instead, in the Backlog, Ready and Doing (see Tasks you work yourself).
  On a human task's card in the Backlog, the board's menu offers **Hand to an agent…** in its place, opening the same form (the type and a model).
- **Make it mine** (an agent's task never started, on the task page only): `sameboard task edit --type human --default-model`.

After an action the board and the page update without reloading; a refusal (the task changed meanwhile) is shown as said.
Each lane's title and each card carry the icon of its state, in the state's colour.

### Dragging a card

A card can also be dragged to the lane of the state you mean, with the mouse (ADR 0021):
- Press a card and move it: a copy of it follows the pointer, and its place in its lane stays marked with a dashed outline.
  A press released without moving still opens the task; the ⋯ and the links inside a card work as before.
- While you drag, the lanes that take the card are tinted and outlined, and the others are greyed with a dashed outline; which lanes take it is the daemon's answer, the same rules as the CLI's.
- Dropped on a lane that takes it, the card moves there without reloading, the move written in its conversation as the menu's would be:
  - Backlog → Ready, and Ready → Backlog for an agent's task never started
  - your own task: Backlog → Ready or Doing, Ready → Backlog or Doing, Doing → Ready or Backlog (Doing is refused while a task it depends on is open)
  - Failed → Ready, which is Retry (never from scratch)
- Dropped on a lane that refuses it, the card stays where it was, and a notice at the top right of the window names the task, the lane and why, in the daemon's words.
  It stays until you close it (✕) or start another drag.
- Escape, or letting go outside every lane, ends the drag and changes nothing; letting go on the card's own lane does nothing.
- Dragging near the window's top or bottom edge scrolls the board.
- While you drag, a bar appears at the bottom of the window with two targets, Done and Dropped, whether Closed is shown or not, and goes when the drag ends.
  Dropped on one the card can close to, it opens a confirmation naming the task, as the menu's does; Yes closes it, Cancel or Escape changes nothing.
  With Closed shown, its Done and Dropped lanes take the drop too, with the same confirmation.
  A card that cannot be closed (an agent's task at work, a closed task) is refused in the notice, with no confirmation.
- Over the bar the board does not scroll.
- Dragging is for the mouse only: on the keyboard, or by touch, the ⋯ menu makes every move.

## The task page

Each state has one colour, the same on the board and on the task page: Backlog slate, Ready sky, Doing indigo, Attention amber, Failed red, Done emerald, Dropped slate and struck through.
The task page has a round pill of it, with its icon, under the title, and its panel of what waits (below) edged in it; a Ready task that waits for its dependencies says "held" in its pill, outlined with a dashed line, and a paused task says "paused".
The state's name is always beside the colour.

Clicking a card opens its task at an address of its own (`http://127.0.0.1:4747/tasks/12`).
On a window at least 1024px wide the page has two columns.
The left one, about 23rem wide, stays in view while the page scrolls (and scrolls by itself when taller than the window).
It holds the heading: the breadcrumb **Board › demo › demo#12**, the task's title, as on the board, with a ✎ beside it while the task is open, which opens a box to change it, emptied to remove it, then the state's pill and the time in that state on one line, then the task's conditions (the mark **✓ Approved** when its pull requests are approved, **leading** while a lead waits for its slices, **slice of** its lead, the triage badge, **full permissions**).
Under the heading come the actions, the details, the dependencies (while the task is open, or when it has any), the pull requests (when it has any) and the docs.
The right column starts with a switch, **Conversation (n) | Activity | Description** (n counts the conversation's messages), with **Expand all** and **Newest first ↓** in its row while the conversation is shown.
The page opens on the conversation, except a Backlog or Ready task nothing has been said on yet (no ask, no pause), which opens on its description; the view then changes only by the switch, and what you typed, chose or attached in the message box (or typed in the description's box) stays across a switch.
The view chosen is in the address (`/tasks/12?view=activity`, also `view=conversation` and `view=description`), so a link or a reload opens the task on it; without it the page opens as said above, and the breadcrumb's **Board** leaves it out.
**Activity** shows what the agent of the task's last run said and did, in the form `sameboard task watch` prints: the run's start, the agent's text, each tool call on one line, a failed tool's result, an interruption and the end of each turn.
While the task is Doing it is live: each message of the agent appears whole as soon as Claude Code writes it, without reloading.
Otherwise it shows the last run read back, ending with its end or its interruption; a task whose agent never ran says "The agent has not run on this task yet.".
The view follows the latest line while you are at the bottom of the page; scrolled up, it stays where you are and offers **Jump to latest**.
On a task that waits for you (a question, a pause, a failure, a lead waiting for its slices), Activity shows what waits as one line, with the same words as the panel's heading on Conversation and a link **Open in Conversation**, so that the run starts right under it; the question, its decisions and its answer box are on Conversation, and a draft typed there is kept.
It only reads: while the agent works the message box, with **Pause** and **Send now**, stays above it, and a message sent from there shows the agent's reaction in it.
It asks the daemon for news only while it is chosen and the browser tab is shown, and carries on from where it was when you come back.
The browser tab's title names the task too: `(2) demo#12 Fruit · Sameboard` (the number of asks waiting stays in front; other screens say `Sameboard`).
Below 1024px there is one column: the left one first, full width, its details closed under **Details** until opened, then the right column, its switch first.

The details are rows of an icon, a name and a value, those that can change first, then a hairline and the facts of the run:

- the project: a click on it, when another active project exists, opens the list of the projects, and a click on one moves the task at once
- the type, with its emoji: a click on it, while the task is in the Backlog, opens the list of the types, and a click on one changes it at once
- the priority, always (`Medium` too): a click on it, while the task is open, opens the five levels, and a click on one changes it at once
- the model (`default` when none was given), a ✎ beside it opening, under it, the model's text field
- the permissions its agent runs with, or would start with: `confined` or `full`, as `sameboard task show` says them
- the branch
- what it consumed, and the part of each model
- the creation time, short (`Dec 18, 06:50 PM`), the full date on hover
- the directory, with a ✎ while it can change, and the worktree; a long path shows its end, the whole path on hover

A list opens with the keyboard too (Enter or Space on the value), on the current choice: ↑ and ↓ move, Home and End go to the ends, Enter or Space picks, Escape or Tab close it without saving, and the focus goes back to the value; a click outside closes it.
A refusal is shown under the details.
The branch, directory and worktree each have a **Copy** icon, shown when the pointer or the keyboard is on its row, that puts the value on the clipboard and says "Copied".
Under them are the sections **Dependencies**, **Pull requests**, **Docs**, **Attachments** and **Slices**, each with a count (Slices "2/5") and a chevron: a click on its name folds it.
They are open when the page opens, whatever the width, and are not remembered.
A task whose agent is told rules of yours has a section **Rules** too, after Attachments, closed when the page opens: its count says how many, and opened it lists each rule in the order the agent is told them, with the level it comes from (`user`, `project work`, `repository acme/app`).
A task with no rule in scope, and a human task, have no Rules section.
Each rule is one line, its end fading out when it is longer; a click on it shows it whole, and another folds it back.
**Dependencies** has the subheadings **Depends on** and **Needed by**, each task a row with its state's icon, its id, its title (struck through when Dropped) and its state's name; a dropped one is called out, and with none the section says "None yet.".
The pull requests show as `owner/repo#91`, a row with an icon in its state's colour (a pull request, a merge or a closed one), the name as a link that opens the pull request in a new tab, and under it its state and head: **Open, head 1a2b3c4**, **Merged** or **Closed**.
An open one has at its right the toggle **Approve** (see Approving a pull request, below); an approved one says **Open, approved at 1a2b3c4** and has the green pill **Approved**, which asks before withdrawing (below).
An approved open one also says where it is in its merge queue, **Open, approved at 1a2b3c4, 2nd to merge** or **waiting for CI**, and the words change by themselves as the queue moves (see The merge queue, below).
The docs are rows with a file icon, their title and who wrote last (the agent or you) and when, newest first (`you, 20 min ago`); a click on a row opens the doc in a viewer over the page (see Docs in the page, below).
Under them, in any state of the task, **+ New doc** writes a doc on the task in the editor and comes back to the task page once saved; with none yet the section says "No docs yet.".
Under the switch, above the conversation and the activity, what waits is one panel with a header, edged in the colour of its state, when there is something to say:

- in Attention, a panel headed "Waiting for you", the ask's label, its kind and its age, then the open question, the docs to read and the message box that answers it (amber; the question is not shown a second time in the conversation)
- a paused task's panel headed "Paused by you", with the box that resumes it (amber)
- a Failed task's panel headed "Failed", over its reason, in full (red); sameboard's line "Failed: …" stays in the conversation
- a lead's panel headed "Waits for its slices: nothing is asked of you", with its box (violet)
- a held task's "Held: waits for demo#3 ● Doing", each a link with its state, a dropped one called out with a warning sign (sky; the panel goes once they are Done), or "Held:" and the limit of the subscription; a hold shows above both views, under the switch

Doing, Backlog, a Ready task not held, Done and Dropped have none.
The conversation shows every message newest first, under the message box of a task at work or not run, in a card under the switch (see Talking to a task from the page, below).
With no message it says "No messages yet.", or under an open ask "Nothing before the question above.".
Descriptions, asks, answers and docs are rendered from Markdown (GitHub flavour: tables, code blocks, task lists).
HTML written in them is shown as text, never run, and links open in a new tab.
Images from other sites do not show: the page loads images only from its own address.
Something written and not saved is not lost by leaving: a doc being written or edited, a type on Types, the New task form with a title or a description, a message or an answer with words or files, a task's description being edited.
While one holds something, closing or reloading the tab makes the browser warn in its own words.
Going to another screen of the page (Back, Forward, a link, Cancel on a doc) first asks **Leave without saving?**, with **Keep writing** (also Escape) and **Leave without saving**.
Nothing is asked for a form not changed, or once it is saved or sent.
The page follows the task like the board does: a new ask, an answer or a change of state shows within a few seconds.
The breadcrumb's **Board** returns to the board with the choices you had made, and its project opens the board on the task's project.
A number that is not a task says "No such task", with "← Back to the board".
Under the heading are the task's actions, a grid of equal buttons in two columns: the next step first (**Make ready** across the grid in Backlog, **Retry**, filled, with **Retry from scratch** beside it when Failed; the other states have none), then **Close as done** and **Drop** where they apply; the confirmation opens under the grid, across it, and a refusal shows beside what was attempted.
The Description view shows the whole description, never clipped.
While the task is open, **Edit**, at the view's top right (so a long description need not be scrolled), opens the whole text in a box that formats as you type and has the focus, saved as Markdown as `sameboard task edit --description` does, and a description you did not change is saved as it was; a blank one is refused and what you typed stays.
**+ Add dependency**, under the dependencies, takes task names as the New task form does, with the same suggestions (without the task itself and those it already depends on), and the **×** at the right of a dependency's row, shown when the pointer or the keyboard is on the row, takes it off at once, without a confirmation: a Ready task held by it alone starts.
Each changes only the tasks it names, so a dependency set meanwhile in the terminal stays; a refusal (an unknown task, itself, a circle) is shown as said.
While the task is open, its message box is in the panel of what waits or under it, above the conversation and the activity (below).
The message box formats Markdown as you type it (a heading, bold, a list, a code block shown as such) and sends Markdown; see [Talking to a task from the page](talking.md#talking-to-a-task-from-the-page).
Something copied from a web page or a mail and pasted there keeps its structure (tables, lists, bold, links, code), stored as Markdown; its colours, styles and a table's column alignment are left out, and plain text pasted is read as Markdown.
A task item (`- [ ] todo`, or `[ ] ` typed at a line's start) shows as a checkbox in the box, ticked or unticked by a click, and is stored as `- [x]` or `- [ ]`.

## Projects

Every task belongs to one project.
Sameboard starts with one, `default`, and a task created without `--project` goes there.
A task keeps its number for life, across projects; lists show it with its project, `switch#4`, and commands take the bare number.

```bash
sameboard project add switch            # Added project switch.
sameboard task create --project switch --type builder "Add a --json option"
                                     # Created task switch#3 (ready, builder) in /work/app
sameboard task list                     # every active project's open tasks
sameboard task list --project switch    # that project's only
sameboard task move 3 default           # Moved task 3 to default (was switch).
sameboard project list                  # default  2 open
                                     # switch   0 open
sameboard project rename default inbox  # the default keeps its role under the new name
```

- A name is 1 to 32 lowercase letters, digits and hyphens, unique among all projects, archived ones included.
- `task move` works in any state, even while an agent runs: only the project changes; number, branch, worktree, log and asks stay.
  Moving into an archived project is refused.
- `project archive <name>` hides a project with no open task (only Done and Dropped ones) from `project list` and its tasks from `sameboard task list`; `project list --all` and `task list --all` still show them, and `project restore <name>` brings it back.
  Creating a task in an archived project is refused.
- `project remove <name>` deletes a project that has no task and no doc at all; one with history can only be archived.
- The default project can be renamed, never archived or removed.

The daemon runs Ready tasks from every project the same way; its log still says `Task 4`.

## Projects in the page

**Projects** in the sidebar opens `http://127.0.0.1:4747/projects`: every project as a table, the active ones first (each with its number of open tasks, the asks waiting for you in it, and links to its board, its docs and its settings), then the archived ones.
Each action is the `sameboard project` command of the same name, with the same rules and the same refusals, shown as said:

- **New project**, which opens a dialog where you type the name and press **Add project**: `sameboard project add`.
- **Rename…**, in the row's ⋯ menu: `sameboard project rename`, also for the default project and for an archived one.
- **Archive…**, in the row's ⋯ menu (asks you to confirm): `sameboard project archive`; refused while the project has an open task, and the refusal stays under the row until you start another action on it.
  Close its tasks or move them first, with **Move to project…** on a card's menu or the list of **Project** on the task page.
- **Restore**, on an archived project: `sameboard project restore`.
- **Delete…**, in the row's ⋯ menu (asks you to confirm): `sameboard project remove`; only a project with no task and no doc can be deleted, any other is refused and can be archived instead.

The default project's menu offers only **Rename…**.
Each active project also links to its settings (`/settings?project=<name>`).
A board or docs address that names a renamed or deleted project (`/?project=old-name`) no longer finds it.

## Docs

A doc is a titled Markdown text kept in sameboard's database (never as a file).
It belongs to a project: either among the project's own docs (rules, context, notes for every task), or attached to one of its tasks (a plan, a report).
Docs have a number of their own, like tasks.

```bash
sameboard doc add --project demo --title "House rules" --file rules.md   # Added doc 1 to demo.
cat notes.md | sameboard doc add --task 4 --title "Notes" --file -        # Added doc 2 to demo#4.
sameboard doc list --project demo     # 1  House rules  demo    2026-11-27 14:02
                                   # 2  Notes        demo#4  2026-11-27 14:05
sameboard doc show 1                  # the title, where it belongs, who last wrote it, then the text
sameboard doc edit 1 --title "Rules" --file rules-v2.md                  # either option, or both
sameboard doc edit 1 --task 4         # Moved doc 1 to task demo#4.
sameboard doc edit 1 --no-task        # Moved doc 1 to project demo.
sameboard doc remove 2
```

- `doc edit --task <task-id>` moves a doc onto a task of its project (a project doc leaves its folder), from the project's own docs or from another task; `--no-task` puts it back among the project's own docs, in no folder.
  A task of another project is refused, and so is a title already taken where it goes.
  The doc a task's type hands back (an investigator's `Findings`, a designer's `Decision` or `ADR…`, a lead's `Brief`, a type of yours' doc) stays on its task while the task is open, and moves once it is Done or Dropped.

A project's own docs can be sorted into folders, so that decisions, a roadmap and notes are not one flat list:

```bash
sameboard doc add --project demo --folder adr --title "0001 Stack" --file stack.md
sameboard doc list --project demo     # 1  House rules     demo
                                   # 3  adr/0001 Stack  demo
sameboard doc list --project demo --folder adr                           # that folder only
sameboard doc edit 3 --folder decisions                                  # move it to another folder
sameboard doc edit 3 --no-folder                                         # take it out of its folder
```

- A folder is one name on a project doc: lower case letters, digits and dashes, up to 32, one level.
  There is no list of folders to manage: a folder exists while a doc is in it.
  A task doc has no folder; `--folder` with `--task` is refused.
- A doc in a folder is shown as `<folder>/<title>` by the command line and the agents' tools, and in the page wherever its folder is not already said: a doc's heading, **Written lately**, the tree's tooltip.
  In the page's tree of docs it is named by its title alone, under its folder.
  Titles stay unique across the whole project, not per folder.
- `doc list` shows a project's own docs with those in no folder first, then each folder in alphabetical order, then its tasks' docs.
  `doc show` names the folder with where the doc belongs.

- Without `--project` or `--task`, `doc add` puts the doc in the default project.
  `doc list` without an option lists the docs of every active project; `--project` includes its tasks' docs; `--task` only that task's.
- A title is one line of up to 200 characters, unique among a project's own docs and among one task's docs.
  The text is at most 200,000 characters, stored as written (trimmed at both ends).
  There is no history of earlier versions.
- `sameboard task show <task-id>` lists the task's docs.
  A task's docs move with it to another project.
  A project that has docs cannot be removed.

Agents use docs too, through three tools: `doc_list` and `doc_read` reach every doc of the task's project (other tasks' docs are read only), and `doc_write` writes on the agent's own task or among the project's own docs, replacing a doc of the same title there.
`doc_edit` replaces one exact text of such a doc (`title`, `old_text`, `new_text`, and `scope` as `doc_write`) without sending the rest, and is refused when the text is not found exactly once.
`doc_list` gives each doc's folder and can list one folder only (for example a project's decisions), and `doc_write` can put a project doc in a folder (when it replaces a doc and names no folder, the doc keeps its own).
Agents are told to put long material in a doc and keep their asks short, and to look at the project's docs before starting, so a project doc is the place for context every task should know.

## Docs in the page

**Docs** in the sidebar shows a project's docs as a tree at the left of every Docs screen (`http://127.0.0.1:4747/docs?project=demo`; without a project, the default project's).
At its top, **Project: demo** chooses another project, and the pencil beside it, named **New doc**, writes a doc of the project or of one of its tasks.
**Project docs**, its own, come first with their count: those in no folder, then each folder in alphabetical order, as `sameboard doc list` orders them, each folder a row with its count that folds and unfolds.
**Task docs** follow with their count: each task heads its docs as a link straight to it (`demo#12` and its title).
Each doc is a row with its title, an icon for whether you or an agent wrote it last, and how long ago (the full date on hover), most recently written first; the doc you read is marked.
The tree's foot counts them (`13 docs: 9 of the project in 3 folders, 4 written for 3 tasks`, or `No docs yet`).
The tree stays in view and scrolls by itself while the doc scrolls; below 1024 pixels wide it comes first, above the doc.
Before a doc is picked, the screen shows the five written last, each with its folder, its task and its age.
The tree follows changes by itself: a doc written by an agent or from the command line appears within a few seconds.

- A doc opens beside the tree on its own page (`/docs/4`), at its top, rendered from Markdown like the task page: code blocks keep their alignment, HTML is shown as text, images from other sites do not show.
  A bar stays at the top while it scrolls: **Docs of demo** (a link), and for a task doc its task (a link), the doc's `<folder>/<title>`, **Edit** and **Delete**.
  In a window under 500 pixels high the bar scrolls away with the text, so that a long title does not hide it.
  Under it, a line says where it belongs, who wrote it last and how long ago (the full date on hover), and its number.
- On a task page, a task's doc opens in a viewer over the page, about as wide as the reading column, the page dimmed behind it.
  Its header stays in place while the text scrolls: the title, `doc 4 · last written by …, when`, **Edit** (with a pencil), **Delete** and an **X** named Close.
  The **X**, Escape or a click outside closes it, and the task page is where it was, scroll position included.
  The open doc is in the address (`/tasks/12?doc=4`, beside the board's choices): the browser's Back closes it, a reload keeps it open, and the address can be pasted; a number that is not a doc of that task shows the task page alone.
  **Edit** comes back to the task page with the doc open; **Delete**, once confirmed in its popover, closes the viewer.
- On the Attention queue, a waiting task's doc opens in the same viewer over the queue from **Open in the viewer** (`/attention?ask=12-1&read=4&doc=4`, beside the entry picked, the doc read and the chosen kind), closed the same ways; what you typed in a box stays, and **Edit** comes back to the queue with the doc open.
- **New doc** writes a project doc: a title and the text as Markdown, in one box that formats as you type (a heading, bold text, a list, a table or a code block is drawn as you write it).
  There is no preview to switch to: the box is the preview.
  The box fills the window under the title, at least 24 rem tall, and scrolls inside.
  A doc you open with **Edit** and save without typing is stored exactly as it was; the first save after a change writes the text as the box writes Markdown (a table re-padded, `*` bullets as `-`), and `sameboard doc show` prints it.
  HTML in a doc stays text in the box.
  **Save** opens the new doc.
  Its **Place**, above the title, says where the doc goes: **Project demo** (the default) or one of the project's tasks, open or closed, newest first (`demo#12 Its title`).
  From a task page's **New doc** it is that task, and **Save** goes back to the task page, the doc in its Docs.
- **Edit** opens the same editor, beside the doc's project's tree, with the doc's title and text, a doc an agent wrote included; saving makes you its last writer.
  If the doc was written by anyone else after you opened it (an agent, the command line, another tab), the page says so, and **Save** is refused rather than overwriting it: your text stays in the box to copy.
- **Move**, on a doc's page beside **Edit**, opens a small popover: **Move to** chooses among the project's own docs and the project's tasks (the doc's own place left out), and **Move doc** moves it, as `sameboard doc edit --task` and `--no-task` do; the doc stays open, in its new place in the tree.
  A refusal (a title already taken there, the doc its task hands back while the task is open) is shown beside **Move** in the core's words.
- **Delete** asks you to confirm in a small popover under it, on a doc's page and in the viewer alike (**Cancel**, focused, or **Delete doc**; Escape or a click outside cancels), then deletes the doc for good.

The page refuses the same things as `sameboard doc` (an empty title or text, a title already taken in the same place, a project that is archived), in the same words, and keeps what you typed.
Docs are added to tasks from a task's page, the Docs screen, the command line or agents; the page edits, moves and deletes them.
Folders are set from the command line or by agents; editing a doc in the page keeps its folder.

## Settings

`sameboard config` sets options for yourself, or for one project with `--project <name>`.
It sets them for one GitHub repository with `--repo <owner/repo>`, whichever clone or project its tasks are in.
Values are kept in the store and read each time they are used: a change acts from the next use, with no daemon restart.

```bash
sameboard config list                              # every option you can set, its value and where it comes from
sameboard config set model sonnet                  # Set model to sonnet for you.
sameboard config set model opus --project demo     # Set model to opus for project demo.
sameboard config set model.designer opus           # the model of designer tasks
sameboard config get model --project demo          # opus (project demo)
sameboard config list --project demo               # model  opus  project demo
sameboard config unset model --project demo        # the user's value acts again
sameboard config set model opus --repo acme/demo   # Set model to opus for repository acme/demo.
sameboard config set plan.approval always --repo acme/demo  # every plan of acme/demo waits for you
sameboard config list --repo acme/demo             # model  opus  repository acme/demo
sameboard config set worktree.base develop --repo acme/demo  # its tasks start from origin/develop
sameboard config set worktree.setup 'npm ci' --repo acme/demo  # run in each new worktree of acme/demo
sameboard config set permissions full --project demo  # the warning, then: Type yes to set it:
sameboard config set permissions full --yes        # the same for a script, confirmed
```

The options:

- `model` (for you, a repository or a project): the model of a task created without `--model`.
- `model.<type>` (for you; `model.builder`, `model.fixer`, `model.investigator`, `model.designer`, `model.lead`): the model of that type's tasks created without one.
- `plan.approval` (for you, a repository or a project): `always`, `when-needed` or `never`, default `when-needed`; whether a `builder`'s or `fixer`'s plan waits for your approval (see [What the agent does on a code task](agents.md#what-the-agent-does-on-a-code-task)).
  When a task first starts, `always` adds "The plan needs approval." after its description in its first prompt, `never` adds "The plan is approved in advance.", and `when-needed` adds nothing.
  The repository's value wins, then the project's, then yours; a description that already says either sentence gets nothing added.
  It is read once, at the task's first start (and again by `task retry --fresh`).
- `lead.conversation-limit` (for you or a project, the project's wins): the size in tokens, a whole number from 50000 to 1000000, default 300000, past which a lead's conversation is to be renewed.
  At the end of each run of a lead, sameboard keeps the size of its conversation; when it is over the limit at a wake for its slices, the lead is told once, after the events, to bring its Brief and its `In flight` up to date before the renewal, and a line in its conversation says so.
  The renewal itself comes with a later change: until then nothing is renewed.
- `lead.wake-up` (for you or a project, the project's wins): `resume` or `fresh-when-cold`, default `resume`; how a lead is woken for its slices.
  With `resume`, every wake-up resumes the lead's session, as before.
  With `fresh-when-cold`, a wake-up that sameboard answers itself more than 55 minutes after the lead's last run starts a new session, which reads the lead's doc `Brief` (see [A lead's wake-up in a new session](leads.md#a-leads-wake-up-in-a-new-session)).
  Turn it on for one lead with `sameboard config set lead.wake-up fresh-when-cold --project <name>`, and off again with `sameboard config unset lead.wake-up --project <name>`, at any time; it is read at each wake-up.
- `lead.side-wake` (for you or a project, the project's wins): `on` or `off`, default `off`; whether a lead that waits for you on a question or a plan of its own is woken for its slices, its ask left open (see [A lead woken for its slices while it waits for you](leads.md#a-lead-woken-for-its-slices-while-it-waits-for-you)).
  It is read at each poll.
- `agents.tasks-per-task` (for you or a project, the project's wins): how many tasks one task's agent may create with `create_task` and `file_triage` together, closed and dropped ones counted, a whole number from 1 to 1000, default 20.
  It is read at each call, so a change reaches an agent already at work; the refusal names the limit in force and this key.
- `agents.max` (for you): how many agents run at the same time, a whole number from 1 to 1000, default 10.
- `keep-awake` (for you): when the Mac is kept awake, `agents` (while agents work, the default), `adapter` (always while on the power adapter, as `agents` on battery), `always` or `off`; an older `on` is read as `agents`.
- `usage.hold-at` (for you): three shares in percent of the 5-hour window, 1 to 100, default `90 / 100 / 100`, one per level (below, in "Before the limit"): from the first no task never started is started, from the second no task starts or resumes and agents at work finish their turn, from the third agents at work are also stopped; set as `80,90,95`, or one with `--level <n>`.
- `usage.hold-at-weekly` (for you): the same three for the weekly windows, weekly and Fable weekly, default `100 / 100 / 100`; 100 holds nothing before the limit.
- `ci.nudges` (for you or a repository, the repository's wins): how many times sameboard sends an agent back for failed CI on one pull request, a whole number from 0 to 10, default 3; 0 never sends it back.
- `review.comments` (for you or a repository, the repository's wins): `on` or `off`, default `on`; whether new comments on the lines and files of a task's pull request are sent to its agent, which answers each in its thread (see **Comments on a pull request** under the CI nudge below).
- `review.conflicts` (for you or a repository, the repository's wins): `on` or `off`, default `off`; whether a task's agent is sent back to merge the base branch in when its pull request, not approved yet, conflicts with its base (see the CI nudge below).
- `review.handback-checks` (for you or a repository, the repository's wins): `on` or `off`, default `off`; whether a hand-back is refused, in the agent's own call, while its pull request's head lacks the base branch's tip or the hand-back does not name the head commit (see **Checks at a hand-back** below).
- `merge.checks-time-limit` (for a repository): the minutes checks may run on a pull request at the head of its queue before its approval is dismissed, a whole number from 5 to 240, default 30.
- `merge.method` (for a repository; `merge`, `squash` or `rebase`, default `merge`): how an approved pull request of the repository is merged (see The merge queue, below).
- `worktree.base` (for a repository): the name of a branch of `origin`, such as `develop`, that the repository's new tasks start from, after a fetch, instead of the remote's default branch (`origin/HEAD`, else `origin/main`, else `HEAD`).
  It is read when a task's worktree is created, so a task already started keeps where it started.
  A branch `origin` does not have fails the task, naming `worktree.base`; when the fetch fails, the task starts from the checkout's own `origin/<branch>` from an earlier fetch, and fails naming the setting if there is none.
  A task on a branch is told, in its first prompt, to open its pull request against that branch (`gh pr create --base <branch>`) and to merge `origin/<branch>` in.
- `worktree.setup` (for a repository; none by default): a command the daemon runs once in each new worktree of the repository, right after creating it and before the agent starts, such as `npm ci` or `cp "$SAMEBOARD_CHECKOUT/.env" .`.
  It runs with `sh -c` at the top of the worktree, with the daemon's environment plus `SAMEBOARD_CHECKOUT`, the checkout's top directory; its output goes to the task's log (`logs/task-<n>.log`), and it may run 10 minutes.
  It runs unconfined, with your own permissions, whatever `permissions` says: it can reach the network and files a confined agent cannot; setting it prints a line saying so, and asks no confirmation.
  It is read from the settings only, never from a file in the repository, and no agent tool can set it; the page's settings API, though, is reachable from a confined agent's commands (triage task system-config#215), so only set it on a machine where that is acceptable.
  A non-zero exit, or running over 10 minutes, fails the task with the command and its last lines; the worktree is removed, and `sameboard task retry` makes a new one and runs the command again.
  It is not run again on a resume, nor on a retry of a task whose set-up succeeded, nor for a task with no GitHub repository.
- `page.conversation-order` (for you; `newest` or `oldest`, default `newest`): which end of a task page's conversation comes first.
  It takes one of the choices only, and is refused with them named otherwise.
- `permissions` (for you, a repository or a project): `confined` or `full`, default `confined`; how a task's agent runs, read when the task first starts, the most specific level winning.
  Setting `full` prints what it means and asks you to type `yes`; anything else changes nothing; `--yes` confirms for a script, and without a terminal and without `--yes` it is refused.
  Setting `confined`, and `unset`, ask nothing.
- `permissions.hosts`, `permissions.read`, `permissions.write` (for you, a repository or a project): lists of hosts a confined agent's commands can reach, and paths it can read and write, besides the built-in ones (see **Allowing a host or a path** under [Watching an agent](agents.md#watching-an-agent)).
  `set` adds one entry, `unset <key> <entry>` removes one, `unset <key>` empties that level's list; every level's entries add up, read at each run.
- `permissions.mcp-servers` (for you, a repository or a project): a list of your own user-scope MCP servers, by name, that a confined agent gets beside sameboard's (see the confinement section under [Watching an agent](agents.md#watching-an-agent)).
  `sameboard` is refused, and so is a name not among the user-scope servers of your Claude Code configuration; setting one prints a line saying it runs outside the confinement, with your full access; no confirmation is asked.
  Entries add up across levels like the other lists; `sameboard task show` of a confined task lists them (`MCP servers: sameboard, docs (user)`).
- `task.start` (for you; `ready` or `backlog`, default `ready`): the state a task you create (`sameboard task create`, the New task form) starts in unless you say; `--backlog` and `--ready` say otherwise.
- `project.dir` (for a project; none by default): the directory the New task form fills in when that project is chosen.
  It must be an existing directory, absolute or `~/…`, when it is set, and is kept as its absolute path; a directory gone since is still shown, and a task created with it is refused.
  `sameboard task create` does not read it: it uses `--dir`, else the directory it is run in.

A task's model is, in order: its own (`--model`), its repository's `model`, its project's `model`, your `model.<type>` for its type, your `model`, Claude Code's default.
It is worked out when each run starts.
A task's repository is learnt by the daemon when it starts the task, from the address of the `origin` remote of its directory: `https://github.com/<owner>/<repo>`, `git@github.com:<owner>/<repo>` or `ssh://git@github.com/<owner>/<repo>`, with or without `.git`.
Before its first start, and in a directory with no such remote, a task has no repository, and its project's and your values act.
A repository is named `owner/repo`, in lower case whatever case you type; anything else given to `--repo` is refused, as is `--repo` with `--project`.
`SAMEBOARD_MODEL`, when the daemon was started with it, replaces your stored `model` in that daemon; a repository's, a project's or a type's still wins.
`sameboard config list` then shows `set by SAMEBOARD_MODEL for this daemon`, and `sameboard task show` too.
`SAMEBOARD_MAX_AGENTS` and `SAMEBOARD_KEEP_AWAKE` do the same for `agents.max` and `keep-awake`, and `--max-agents` on `start` and `daemon` wins over `SAMEBOARD_MAX_AGENTS`: `config list` then shows `set by --max-agents for this daemon`.
Both CI options are read on every round of the check, for the repository of the pull request (from its link), so a change acts with no restart; a pull request that already had more nudges than a lowered `ci.nudges` gets no more.
The CLI reads that from the running daemon (`daemon.json`), not from the shell it runs in: with no daemon running, no variable acts.
An unknown option, a level the option does not have, an empty value, a value outside an option's choices and an unknown project are refused.
The page's order button on a task writes `page.conversation-order`, so the order you chose is kept across reloads and in every browser, and `sameboard config unset page.conversation-order` puts open pages back to newest first.
A project's settings are kept when it is renamed and removed with it.

## Settings in the page

**Settings** in the sidebar opens `http://127.0.0.1:4747/settings`: what `sameboard config list` shows, for the level picked in the bar pinned at the top.
- **User** is yours; **Repository** picks the first repository sameboard has seen (on tasks, in pull requests' links, with a setting), and the select beside it another; **Project** the first active project, and its select another.
- **Repository** is disabled until sameboard has seen one.
- The level is in the address: `/settings`, `/settings?repo=owner/repo`, `/settings?project=name`.

Every option that can be set at that level is a row of its group's panel, with its one line, the value that acts and where it comes from; a group's heading says how many are set here:

- `set here`
- `from User`
- `from Project <name>`
- `from Repository <owner/repo>`
- `default`
- `set by SAMEBOARD_MODEL for this daemon` (or `--max-agents`, or another option's variable): read only at the User level, until the daemon is restarted without it

**Change** opens a field of the option's kind under its row: a line of text, a whole number within its range, a choice as buttons, or several choices as checkboxes.
An on/off option has no **Change**: its row shows a switch, and one click on it turns the option on or off at this level at once (a read-only one shows its value as text).
A list (`permissions.hosts`, `.read`, `.write`) shows every entry that acts with where it comes from; **Add** adds one at this level, and the **×** beside an entry set here takes it out.
**Reset**, shown when a value is set at this level, removes it, as `sameboard config unset` does, so the level below shows through.
A refused value is shown as `sameboard config set` says it, and what you typed stays.
A value with a warning (`permissions` set to `full`) shows the warning and is set only once you confirm it; **Cancel** sets nothing.
A `config set` in a terminal shows on an open screen within a few seconds.

