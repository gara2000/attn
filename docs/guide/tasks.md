# Tasks

## What it does

The full loop runs from the command line.
A local web page shows:

- the tasks on a board
- each task in full on a page of its own
- the asks waiting for you with a box to answer them (Cmd+Enter or Ctrl+Enter sends)
- each task's whole conversation with a box to talk to it, cut in or pause it
- the daemon's status

It does from the board and the task page what the CLI does to a task: create, make ready, close, drop, retry, move.
You create a task; the daemon (`sameboard start` runs it in the background) runs Claude Code on Ready tasks, several at the same time (up to 10 by default).
When the agent needs you, or believes the work is done, it asks: the task moves to Attention and `sameboard ask list` shows the question.
`sameboard task tell` gives the agent your answer, and the daemon resumes the same session with it; told to a task that is not waiting on a question, it is kept and handed to the agent at its next run.
`sameboard task pause` halts a working agent; the task then waits in Attention for your next message, which resumes it.
When the work is accepted, `sameboard task close` ends the task as Done; `sameboard task close --drop` ends it as Dropped.
A task whose agent opened a pull request closes by itself as Done once you merge it, and when CI fails on that pull request the agent is sent back to fix it without you.
A pull request you approve in sameboard is merged by the daemon once its checks are green, so you need not merge it yourself.
Each task records the directory its agent works in; in a git repository, the agent works in a worktree and branch of its own.
A task can be closed whenever no agent is working on it.
An agent that stops without asking ends Failed (`exited without asking`); `sameboard task retry` puts a Failed task back to work, continuing its session.
`sameboard task reopen` brings a Done or Dropped task back, its agent resuming the same session.
See [ARCHITECTURE.md](../../ARCHITECTURE.md) for the plan.
## Creating tasks
Then take a task from creation to close (same `SAMEBOARD_HOME`).
Each task's agent works in the task's own directory: the one `sameboard task create` is run in, or the one given with `--dir`:

```bash
mkdir /tmp/scratch && cd /tmp/scratch
sameboard task create --type investigator "Ask me apples or pears, then write my answer in your findings"
                        # Created task default#1 (ready, investigator) in /tmp/scratch (macOS: /private/tmp/scratch)
sameboard task list        # default#1  doing  …
sameboard ask list         # Ask 1-1 · question: the agent's question (task 1, its first ask)
sameboard task tell 1 "pears"    # Answered default#1 (question 1-1). Its agent resumes.
sameboard task show 1      # the task in full: state, directory, description, the conversation
sameboard ask list         # Ask 1-2 · handback: the agent says the work is done
sameboard task close 1     # accept it: Closed task 1 (done).
sameboard task list        # open tasks only: No open tasks.
sameboard task list --all  # closed tasks too: default#1  done  …
```

`task show` also lists, under `Rules:`, the rules of yours its agent is told, one per line with its level ([Rules for your agents](agents.md#rules-for-your-agents)).

To abandon a task instead, `task close <task-id> --drop` ends it as Dropped.
A task can be closed whenever no agent is working on it (Attention, Ready or Failed); closing a Doing task is refused.
`task reopen <task-id>` brings a Done or Dropped task back: in Attention on the ask it was closed on, else paused (your next message resumes its session), or in the Backlog if its agent never ran.
It names the tasks that depend on it and are held again, and its old merged pull request does not close it again: a pull request registered after the reopen does, once merged.
A pull request still open at the reopen carries over into the reopened work, and closes the task when it is merged.

To write a task down without starting it, create it in the backlog; `task ready` releases it for the daemon.
Only a backlog task can be made ready, and a backlog task can be closed like any other:

```bash
cd /work/app                                        # a git repository: a builder needs one
sameboard task create --backlog --type builder "Add a --json option"  # Created task default#2 (backlog, builder) in /work/app
sameboard task list                                    # default#2  backlog  [👷 builder] Add a --json option
sameboard task ready 2                                 # Task 2 is ready.
sameboard task backlog 2                               # Task 2 is back in the Backlog.
```

`task backlog <task-id>` puts a Ready task back to the Backlog while it has never started (held by a dependency or not), keeping its dependencies, priority, model and directory, and writes `Put back to Backlog by you` in its conversation.
A Ready task whose agent has started before (answered, retried, or put back by a usage hold) is refused (`default#2 has started before: its agent has a session and work behind it, so it cannot go back to the Backlog. …`), as is a task in any other state but a human task in Doing.
A lead is not told when its slice goes back to the Backlog: the slice waits there until it is made ready again.

To have every task you create wait in the backlog unless you say otherwise, set `sameboard config set task.start backlog`; `--ready` then creates one Ready, and `--backlog` with `--ready` is refused.
Tasks created by agents (`create_task`, `file_triage`) start in the backlog whatever it says.

An agent can open tasks too, with its `create_task` tool, when its task asks for follow-up work or a plan split into pieces.
Such a task always waits in the backlog until you make it ready; it is in the same project and directory as the task that created it (the directory that task was created with, not its worktree), unless the agent names others, and runs on the model the agent chose for its work (its tool tells it to pick one, such as `haiku` for small mechanical work, `sonnet` for ordinary features and fixes, `opus` for hard design or investigation), or the default model if it names none.
`sameboard task list` marks it `(from demo#1)` and `sameboard task show` says `Created by: demo#1`.
One task can create at most 20, closed and dropped ones counted; `agents.tasks-per-task` (below) raises it, for you or a project.
The agent can give the tasks the new one depends on, its own task included (the tool's `depends_on`), so a plan split into pieces arrives in order: released together, the pieces run one after the other (dependencies, below).
They are visible on the waiting tasks (`sameboard task show`, the page) before you release anything.

An agent that notices a problem outside its task (a bug, a wrong doc) files it with its `file_triage` tool, instead of fixing it.
The agent gives a title, the description and the model suited to the fix (the default model if it names none); sameboard does the rest: the task is always in the backlog, in the same project and directory as the task that filed it, and marked as triage.
`sameboard task list` marks it `(triage from demo#1)`, `sameboard task show` says `Triage: filed by demo#1`, and the page shows a `triage from demo#1` badge on its card and its screen, where `demo#1` is a link to the task that filed it.
The mark stays when you make the task ready.
Triage tasks count towards the same limit.

Before filing, the agent looks at what is already filed: `triage_list` lists the open triage tasks of every project (the same problem may have been filed from any of them), with how many times each was seen, and `triage_read` reads one in full.
When its problem is already there (the same cause, or the same symptom in the same place, not merely the same file), the agent adds a sighting with `triage_seen` instead of filing it again: a short note of what it saw, where and on which commit.
The sighting lands in the triage task's conversation, starts nothing, notifies nobody and does not count towards that limit.
You see how often the problem was seen: `(triage from demo#1, seen 3 times)` in `sameboard task list`, `Triage: filed by demo#1, seen 3 times` and each sighting under `Seen again by other#7` in `sameboard task show`, and `triage from demo#1 · seen 3 times` on the page, where each sighting is headed `Seen again by other#7` in the conversation.
As a safety net, `file_triage` files nothing when the description is close to an open triage task (at least 3 significant words in common, making up at least 40% of the shorter description's); it names that task and the agent either adds a sighting or confirms (`confirm: true`) that it is a different problem.
Nothing is merged or dropped for you.

A task's description can be changed while it is open (not Done or Dropped), from the command line, from the page (**Edit** in the Description view of the task page) or by an agent with its `edit_task` tool (only for tasks of its own project).
An agent reads the description when its task first starts, so change it before the task is made ready: a task that has started keeps the description it started with, and sameboard says so.
The same tool changes the title, the model, the type and the dependencies of a task of the agent's project, under the rules of `sameboard task edit` (the type only until the task first starts, the title's limit, no circle of dependencies).
An agent reads its project's tasks with its `task_list` tool (the open ones, or all with `closed`) and one in full with `task_read`, as `sameboard task list` and `sameboard task show` print them: it never needs the `sameboard` command for them.
When you ask it to, in the task's description or in an answer, an agent makes a Backlog task of its project Ready with its `ready_task` tool, as `sameboard task ready` does, and closes one as Done or as Dropped with `close_task` (`drop: true`), as `sameboard task close [--drop]` does.
Both refuse a task of another project and the agent's own task, and `close_task` refuses a task an agent is working on; each tool's description tells the agent to use it only when you asked for it, and its reply tells it to mention what it did in its ask.

```bash
sameboard task edit 2 --description "Add a --json option to task list"   # Task 2's description changed.
sameboard task edit 2 --description-file task.md                          # or from a file (--description-file -: standard input)
```

A task can have a **title**: a short name, one line of at most 80 characters, shown on its card on the board and wherever tasks are listed.
Give it with `--title` when you create the task, or in the **Title** field of the page's New task form.
Without one, the task is named by the first line of its description, cut at 80 characters with `…`.
A title that is blank, longer than 80 characters or on two lines is refused, and nothing is created or changed.
It can be changed or removed while the task is open, started or not: it names the task and is no part of what the running agent was told.
The agent of a titled task reads the title above the description when it first starts.
An agent always gives a title to the tasks it creates and the problems it files: `title` is required by `create_task` and `file_triage`.

```bash
sameboard task create --type builder --title "JSON output for task list" "Add a --json option to task list, printing one object per task."
sameboard task list                                       # default#3  ready  [👷 builder] JSON output for task list
sameboard task show 3                                     # Title: JSON output for task list
sameboard task edit 3 --title "task list --json"          # Task 3 is titled "task list --json" now.
sameboard task edit 3 --no-title                          # Task 3 has no title now: it is named by the first line of its description.
```

Every task has a priority: highest, high, medium (the default), low or lowest.
Give it with `--priority` when you create a task, and change it on an open task in any state (a running agent is not told).
`task show` always names it, and `task list` marks the tasks that are not Medium.
What waits for you, on the Attention screen and in `sameboard ask list`, is ordered by its task's priority, highest first, then oldest first; the Attention screen marks the rows whose task is not Medium.
`task list --min-priority <level>` keeps that level and above, so `--min-priority high` shows High and Highest.
`task list --sort priority` puts the highest first, then the oldest; without it the list stays in the order the tasks were created.
The two options combine with each other, `--all` and `--project`, and when they leave no task the message says `No task matches.`
When more tasks wait than agents may run, the daemon takes the higher priority first: among answered tasks, among retried ones and among tasks never started, in that order of groups as before.

```bash
sameboard task create --type builder --priority high "Fix the login redirect"
sameboard task edit 3 --priority low                      # Task 3 has priority Low now.
```

A task can have a **type**, which says what kind of work it is: it chooses the routine its agent follows and what the agent must hand back.
Types are built into sameboard, the same for every project.
There are six, five for agents and one for you:

- `builder`: plan, build with tests, open a pull request, make it green and mergeable; it hands back a pull request and works in a worktree on its own branch, so it is refused in a directory that is not in a git repository.
- `fixer` reproduces the bug with a failing test before fixing it (or, when a test is not possible, with exact steps and what they print), diagnoses the cause, plans, fixes as small as the cause allows, and hands back a pull request that names the reproducing test and shows it failed before the fix and passes after; if it cannot reproduce the bug it asks instead of guessing.
  It works on a branch like `builder`.
- `investigator`: read and measure, change nothing; it hands back a doc titled `Findings` on the task (the answer, the evidence with how each fact was found, what is not known, a recommendation, and proposed follow-up tasks).
  In a git repository it works in a worktree with no branch, at the tip of the remote's default branch, where it may run the code, the tests and scripts and leave scratch files: it does not commit, push or open a pull request, and the worktree is removed with everything in it when the task closes.
  Outside a repository it runs in its directory.
  When it proposes follow-up tasks it asks you to approve them (a plan); it creates in the Backlog, with their types and dependencies, only those you approve, then hands back naming them.
- `designer`: lay out the decisions a piece of work needs with their options, have you take the critical ones in rounds of questions (each a decision with at most three options and a recommendation), record them, and cut the work into slices.
  It hands back a doc titled `Decision` on the task (or one whose title starts with `ADR`), and works where an investigator does, changing no code.
  It proposes the slices as a plan, each with a type and what it depends on; it creates in the Backlog only those you approve, each depending on the slices before it, then hands back naming the doc and the tasks.
- `lead`: scope a feature with you and create its slices, each with a contract (acceptance criteria, "Test it yourself", out of scope, and the decisions its plan would have asked, answered up front).
  It hands back a doc titled `Brief` on the task, and works where an investigator does, changing no code.
  Once you approve the Brief, it creates the slices, makes Ready those that depend on nothing (the others wait in the Backlog), then hands back naming them.
  Then it stays: each ask of a slice's agent reaches the lead before you, and it answers it or passes it on to you with a recommendation (below, "A lead answers its slices first").
  After each merge it revises the slices left and releases those the merge unblocked, and once every slice is Done it hands back (below, "A lead follows its slices to the end").
- `human`: a task you work yourself (ADR 0018), beside the agents' tasks; no agent starts it, and it has no routine, no hand-back, no worktree and no model (below, "Tasks you work yourself").

Each type has its emoji, a person doing its job, shown before its name in `task list`, `task show` and on the page (its card, its screen, the board's Type filter and the new-task form):

- 👷 `builder`, the construction worker who builds
- 🧑‍🚒 `fixer`, the firefighter who puts out what is burning
- 🕵️ `investigator`, the detective who finds out
- 🧙 `designer`, the mage who weighs and decides
- 🧑‍✈️ `lead`, the captain who leads the crew without owning the ship
- 🙋 `human`, a raised hand: yours

The types were named after the work until 6 Dec 2026: `feature`, `bugfix`, `investigation` and `design` are now `builder`, `fixer`, `investigator` and `designer`.
Tasks stored under the old names were renamed when the store was upgraded, and an old name given for a task (`--type`, the agents' tools, the page) is refused with its new name.

Every task has a type: `task create` without `--type` is refused with the list of types (`A task needs a type. The types are: builder, fixer, investigator, designer, lead, human.`), and so are the New task form, the page's API and an agent's `create_task` and `file_triage`.
There is no default and no "None".

```bash
sameboard task create --type builder "Add a --json option"  # Created task default#5 (ready, builder) in /work/app
sameboard task create --type investigator "Why is the test suite slow?"  # Created task default#6 (ready, investigator) in /work/app
sameboard task create --type designer "Design tags for tasks"  # Created task default#7 (ready, designer) in /work/app
sameboard task create --type lead "Add a --json option to task list"  # Created task default#8 (ready, lead) in /work/app
sameboard task create --type nonsense "x"                   # "nonsense" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.
sameboard task create --type feature "x"                    # "feature" is no longer a type of task: it was renamed "builder". The types are: …
sameboard task list                                         # default#5  ready  [👷 builder] Add a --json option
sameboard task show 5                                       # Type: 👷 builder
sameboard task edit 5 --type fixer                          # Task 5 is a fixer task now.
sameboard task edit 5 --type builder                        # Task 5 is a builder task now.
```

The type can be changed until the task first starts, never removed; after that `task edit --type` is refused (`Task 5 has started, so its type can no longer change: …`).
A human task never starts in that sense (no agent runs it), so its type can change while it is open: that is handing it to an agent (see Tasks you work yourself, below).
An agent gives a type to every task it creates with `create_task` and every problem it files with `file_triage`.
A task from before types got one when sameboard upgraded its store: `builder` if it had worked on a branch or registered a pull request, `investigator` otherwise.
Sameboard checks a typed task's hand-back: when the agent of a `builder` or `fixer` task hands back without having registered a pull request, that of an `investigator` without a doc `Findings` on its task, or that of a `designer` without a doc `Decision` (or one whose title starts with `ADR`) on its task, the hand-back is refused and the agent is told what is missing, so you are not disturbed for it.
A `lead`'s hand-back is refused in the same way while its task has no doc `Brief`.
An investigator's or a designer's agent that registers a pull request is refused too.
A lead's is refused too.
An agent that cannot deliver says why (the `ask` tool's `impossible`), and its reason is shown with the hand-back, `Handed back without a pull request: <why>`.
Questions and plans are never refused.

## Tasks you work yourself

A task of type `human` is yours to do (ADR 0018): review this, publish that, decide something.
It sits beside the agents' tasks, in the same states, and you move it yourself; the daemon never starts it, and it takes no `--model`.
It starts where `task.start` says, as any task you create, and records its directory, as any task does.

```bash
sameboard task create --type human --title "Rotate the key" "Rotate the deploy key"  # Created task default#1 (ready, human) in /work/app
sameboard task note 1 "Asked ops for the new key"                                 # Noted on default#1.
sameboard task create --type investigator --depends-on 1 "Say hello"                # held until default#1 is Done
sameboard task start 1      # Started default#1: it is Doing. …
sameboard task ready 1      # back from Doing to Ready
sameboard task backlog 1    # back from Ready or Doing to the Backlog
sameboard task close 1      # Done (--drop: Dropped), from the Backlog, Ready or Doing
sameboard task reopen 1     # back to the Backlog
sameboard task list --mine  # only your tasks; --agents: only the agents'
```

`task start` takes a Ready human task to Doing.
A human task in the Backlog is started in one move, made Ready and then Doing; while a dependency holds it, the whole move is refused and it stays in the Backlog.
It is refused on a task of another type (`default#2 is an investigator task: the daemon starts it when it is Ready. …`), and on a held one (`default#3 is held: it waits for default#2 to be Done.`).
Each move (start, back to Ready, close, reopen) writes a line in the task's conversation: `Started by you`, `Put back to Ready by you`, `Closed as Done by you`, `Reopened by you`.
A move back to the Backlog writes `Put back to Backlog by you`, and a start from the Backlog writes `Started by you` alone.
Dependencies work both ways: an agent's task that depends on yours is held until yours is Done, and yours, made Ready while it depends on an open task, is shown held in `task list` and `task show` and cannot be started.
`task pause`, `task retry` and `task watch` refuse a human task: it has no agent.
`sameboard task note 1 "Called the bank"` writes your note on a human task in the Backlog, Ready or Doing (`Noted on default#1.`), and `task show` heads it `Your note (<time>)`.
A note changes no state and withdraws no approval; a closed task refuses it, and so does an agent's task, naming `task tell`.
`task tell` refuses a human task, naming `task note`: no agent reads messages on it.
On the page, the New task form offers `human`: with it chosen there is no Model field, and Ready means you start it.
A human task's page has a box for your note instead, with Attach files and Add note, until the task is closed; each note shows at once in its conversation as **You noted**.
A human task's page shows no Model, Permissions or usage and no box for telling an agent, and its buttons are Start (Ready; disabled while it is held, the page saying what it waits for), Put back to Ready (Doing) and Close as done or Drop (from any open state), each the same move as the command.
It also offers Start in the Backlog, beside Make ready, and Put back to Backlog in Ready and in Doing.
`task list --mine` lists only human tasks and `--agents` only the others, each with the other options of `task list`; both together are refused.
An agent's `create_task` can create a human task for you, in the Backlog with no model, and a lead is told when you close its human slice, as for any slice.
`file_triage` refuses the type `human`, and `edit_task` refuses a change of type to or from it.
An agent's `ready_task` and `close_task` treat a human task as any task, and refuse one you are working on (Doing): only you put it back to Ready or close it from there.
`task edit --type` changes a task never started to or from `human`, as any type; a human task you started still counts as never started, since no agent ran it.
Handing a human task to an agent is `task edit <id> --type <agent type> [--model <name>]`, at any time while it is open (Backlog, Ready or Doing), to any type but `human`, a custom type or `lead` included:
  `sameboard task edit 1 --type investigator --model haiku` prints `Task 1 is an investigator task now. Its agent starts afresh from its description and your notes once it is claimed (Ready).`
  A task in the Backlog stays there (`It stays in the Backlog until you make it Ready.`); one Ready or Doing goes to Ready, and is then claimed, and held by its dependencies, as a task never started.
  It runs on the model given, else on the default, and its conversation gets the line `Handed by you to an investigator agent, on model haiku`.
  Its agent's first run is given the description, then your notes, oldest first, as messages kept for it.
  Its docs and its pull requests stay on it: a pull request you linked stays registered and counts as registered for a builder's or a fixer's hand-back, and its agent may register its own too.
  A type that works on a branch is refused outside a git repository, as at creation.
  Once its agent has started, it can no longer be made yours again.
An agent's task that never started becomes yours with `task edit <id> --type human` (`--default-model` too if it has a model), with the line `Made your own task by you (was builder)`; one that has started is refused (`Task 5 has started, so it can no longer be made yours: only a task whose agent never started can change hands.`).
On a human task's page, the ✎ beside **Type** (Backlog, Ready or Doing) is **Hand to an agent…**: it opens a form with the agents' types, a **Model** field (empty: the default) and **Hand over**.
On the page of an agent's task that never started (Backlog, or Ready and never started), **Make it mine** under the heading makes it yours, its model removed.
`sameboard status` and the Status screen count a human task in Doing as `doing by you`, apart from `doing`, so that `doing 2 of 10` counts only agents.
On the board, a human task's card is edged in its own colour with its type marked (🙋 human), and shows no model and no permissions; **Mine / Agents / All** shows yours, the agents' or both (see The board, below).

### A pull request of yours on a human task

`task link <task-id> <address>` links a pull request you opened yourself to an open human task, and sameboard follows it as an agent's: its state and head on the task's page and in `task show`, your approval, the merge by the daemon in the queue, and the task closed as Done by the merge.

```bash
sameboard task link 1 https://github.com/acme/app/pull/42  # Linked https://github.com/acme/app/pull/42 to default#1: sameboard follows it from the daemon's next check.
sameboard task approve 1    # once the daemon has seen its head (about a minute): Approved acme/app#42 at 98b7b32.
```

It is refused on a task of another type (`default#2 is a builder task: its agent registers its own pull requests. …`), on a closed task, and for an address that is not `https://github.com/<owner>/<repo>/pull/<number>`.
On the page, the Pull requests section of an open human task has a field for the address and a Link button.
You approve it in Ready or in Doing (an agent's task in Doing is still refused, its agent may push), and the daemon merges it at the commit approved when it is the head of its queue, under the same rules as an agent's: its repository's `merge.method`, its checks green, the queue's order.
The merge closes the task as Done, from Ready or Doing.
A red check or a comment on its lines sends nothing and starts nothing: there is no agent; a check that fails on the commit approved dismisses the approval, as on any task, with the reason in the task's conversation.
A conflict at the head of its queue dismisses the approval too (`… and its task is yours: merge the base in yourself, then approve again`), and the queue goes on.
There is no unlink: close a wrong pull request on GitHub (closed without merging, it is no longer followed and never closes the task alone), or drop the task.
A link to a pull request already merged closes the task as Done at the daemon's next check, once none of its pull requests is open.

