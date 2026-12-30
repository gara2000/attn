# Sameboard

**One board for you and your agents.**
**Every task has an outcome.**

Sameboard is a local task workspace for you and your Claude Code agents: your tasks and theirs on one board, and each agent's task held to its outcome, a merged pull request, findings or a decision.

![The Sameboard board in light: under Needs you, one agent's question and one of your tasks an agent waits for; in the lanes, your own tasks among the agents', a slice With lead under a lead with 2 of 5 slices done, and two approved pull requests in Merging, one "2nd to merge".](docs/board.png)

![A walk-through of about a minute and a half on the page: you add a task of your own and an agent's task that needs it, under Agents wait for you; you close yours and the agent starts; it writes its plan in a doc you open, and asks a decision you answer; its pull request fails CI and Sameboard sends it back to the agent by itself, then a comment on a line of the pull request too; you approve, the queue waits for its checks, merges it and the task closes.](docs/demo.webp)

The walk-through is recorded by a script on sample data, with a stand-in agent in place of Claude Code (`npm run demo`).

## Three things to check

- **One board.** Your tasks and your agents' are on the same board, and an agent's task that needs one of yours puts it under **Agents wait for you**, "waited for by" that task.
- **The outcome held.** A builder that hands back without its pull request is refused ("Not recorded: this is a builder task, and its hand-back needs a pull request, registered with the pull_request tool, and none is."); the pull request is then followed through failed checks, review comments and the merge queue ("✓ Approved · 2nd to merge"), and the merge closes the task.
- **The lead.** A lead cuts a feature into slices and answers their asks first; `sameboard stats --lead <task-id>` counts the asks it answered and the ones it passed on to you ("Passed on: 3.").

## Try it

```bash
npm i -g sameboard
cd your-repo
sameboard try
```

An agent reads the repository, changes nothing, and asks you to check its findings on the page, which opens by itself.

- **Needs:** Node 24 or newer, Claude Code installed and logged in, and git; `gh` logged in for the pull request features.
  `sameboard doctor` checks them, and `sameboard try` runs the same checks first.
- **Platforms:** checked on macOS.
  On Linux it installs and the daemon runs, but no agent has been run there yet.
  Windows is not supported (WSL counts as Linux).
- **Upgrade:** `npm i -g sameboard@latest`, then `sameboard restart` (see [Upgrade](#upgrade)).
- **After a reboot:** run `sameboard start`; there is no start at login.

## How it works

1. You create a task and mark it Ready; an agent works it, or you do (a `human` task).
2. An agent starts on it without further action.
3. When the agent needs you, the task appears in front of you with what is being asked.
4. You answer, and the agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

Every task has a type, and each type ends on its outcome:

| Type | Ends on |
|---|---|
| `builder` | a merged pull request |
| `fixer` | a merged pull request |
| `investigator` | findings, a doc you check |
| `designer` | a decision, a doc you check |
| `lead` | its slices merged |
| `human` | yours: you work it, and a pull request you link is followed to the merge |
| types of your own | a doc or a pull request, as you define it (`sameboard type add`) |

## Beside the tools you know

- Claude Code's agent view shows your sessions; sameboard runs your tasks.
- Tools that run several agent sessions side by side run sessions; sameboard follows the work to its end.
- Your team's plan stays in Linear, Jira or GitHub Issues; sameboard is your own desk, what you and your agents do now, on your machine.

## Is it safe

- Agents run confined by default, inside Claude Code's own sandbox: each writes only in its task's worktree, cannot read your private keys, `~/.claude` or your other projects, and reaches only GitHub and the package registries.
- Full permissions are a setting you choose, after a warning you confirm (`sameboard config set permissions full`); see "Agents run confined" under [Watching an agent](#watching-an-agent).
- Sameboard runs your own `claude` under your own login: nothing to buy, no credential handled, and its holds before a limit keep you inside your subscription (see [Before the limit](#before-the-limit)).

## Status and limits

- **Claude Code only, on purpose:** sameboard drives Claude Code's own sessions and its sandbox, rather than what several agents have in common.
- **Checked on macOS:** that is where it is built and used every day; on Linux it installs and runs but no agent has run there yet, and there is no Windows (WSL counts as Linux).
- **One maintainer, MIT:** so a fork can go on if the maintainer stops.
- **One developer, no teams, no accounts, no server:** everything stays on your machine, the store in `~/.sameboard` and the page on `127.0.0.1`.
- **Version 0.1.0:** below 1.0, a minor version may change what you type.

## The guide

The reference is below, for now:

- [Install](#install) and [Upgrade](#upgrade)
- [Run it](#run-it): tasks, asks and answers from the command line
- [Tasks you work yourself](#tasks-you-work-yourself) and [Types of your own](#types-of-your-own)
- [The page](#the-page): the board, the task page, answering
- [Watching an agent](#watching-an-agent), and how agents run confined
- [Settings](#settings), [Notifications](#notifications) and [Your phone, through Telegram](#your-phone-through-telegram)
- [What the agent does on a code task](#what-the-agent-does-on-a-code-task), and on the [other types](#what-the-agent-does-on-an-investigator-task)
- [A lead answers its slices first](#a-lead-answers-its-slices-first) and [A lead's figures](#a-leads-figures)
- [Merging closes the task](#merging-closes-the-task) and [The merge queue](#the-merge-queue)
- [Where the time went](#where-the-time-went) and [Your Claude usage](#your-claude-usage)

## Contributing and licence

Sameboard is open source under the [MIT licence](LICENSE).
To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md): open an issue first, and sign off each commit (`git commit -s`).
How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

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
See [ARCHITECTURE.md](ARCHITECTURE.md) for the plan.

## Install

Needs Node 24 or newer, and the `claude` command for the daemon.
Also needed: `git`, and `claude` logged in (`claude auth login`).
The daemon uses `gh` (logged in) to see merged pull requests and failed checks, and to merge the pull requests you approved; without it everything else works.
`sameboard doctor` prints one line per prerequisite, each saying OK or what to run, and exits 1 when a blocking one fails.
Blocking: Node below 24, `claude` missing or not logged in, `git` missing.
A warning only: `gh` missing or not logged in ("Pull request features are off"), and a Claude Code older than the one sameboard was checked against.
Paste its output when you ask for help.
`sameboard` runs your own `claude` under your own login: it touches no credential and does not replace Claude Code.
sameboard was checked on macOS, not yet on Linux.

```bash
npm i -g sameboard
sameboard --version            # sameboard 0.1.0 (0d2c00e): the version and the commit it was built from
```

From a checkout instead:

```bash
npm install
npm run install-global      # build, pack, install a copy on your PATH
sameboard --version            # sameboard 0.1.0 (0d2c00e): the version and the commit it was built from
```

`install-global` installs a copy of the files (from `npm pack`), not a link back to the checkout, so rebuilding `dist/` in the checkout never changes the installed `sameboard`.
A build from a tree with uncommitted changes prints `+dirty` after the commit.

## Upgrade

Install the new build, then restart the daemon on it:

```bash
npm i -g sameboard@latest   # from a checkout: git pull, npm install, npm run install-global
sameboard restart           # Stopped. Started (pid 4243). Log: ~/.sameboard/daemon.log
```

`sameboard restart` stops the daemon and starts the installed build, with the same options as `sameboard start` (`--max-agents`, `--skip-checks`); with no daemon running it just starts one.
It runs the checks of `sameboard doctor` first: when a blocking one fails it stops nothing, says so, and leaves the running daemon as it is; `sameboard restart --skip-checks` skips them.
`sameboard status` says which build the daemon runs.

Until you restart, the daemon still runs the build it started with, and sameboard says so:

- `Installed: sameboard 0.2.0 (def5678). Run: sameboard restart`, in `sameboard status` and on the page's Status screen: the installed build is not the one the daemon runs.
- `The running daemon (pid 4242) is sameboard 0.1.0 (abc1234); sameboard 0.2.0 (def5678) is installed and must upgrade the store first. Run: sameboard restart`: the new build changes the store's schema, and does not while a daemon runs on it; every command but `sameboard status`, `sameboard stop` and `sameboard restart` refuses until you restart.
- `This store was written by a newer sameboard (schema 40; this build knows 37). Upgrade: npm i -g sameboard@latest`: an older build met a store a newer one has upgraded; it reads and writes nothing.

Restarting the daemon needs no retry.
Stopping it puts the task an agent was working on back to Ready (`Task 4: interrupted, will resume`), and the next start resumes its session, with the same answer if the agent was receiving one.
The same happens after a crash or `kill -9`: the start line says `N task(s) will resume`, and an agent the dead daemon left running is stopped first.
A task that had already asked stays in Attention.

**Run the daemon from the installed `sameboard`, never from a checkout's `dist/`.** Rebuilding the checkout would change the program under a running daemon.
`sameboard status`, and the daemon's start line in its log, say which build it runs.

When an upgrade changes the database schema, the first command run against the existing database copies it aside before changing it, and says so on stderr: `Database upgraded from version 3 to 5; backup: <path>`.
Backups are in `$SAMEBOARD_HOME/backups/` (default `~/.sameboard/backups`), named `sameboard-v<old version>-<UTC time>.db`; the five newest are kept.
If the copy cannot be written, the upgrade is not applied and the command fails.
To restore a backup: stop the daemon, copy the backup over `sameboard.db` in the data directory, and delete `sameboard.db-wal` and `sameboard.db-shm` beside it.

### The old names

Sameboard was called attn.
The old variables (`ATTN_HOME`, `ATTN_MODEL`, …) are no longer read: each one set prints `ATTN_X is ignored; use SAMEBOARD_X.` on stderr, so rename them in your shell profile.
`ATTN_HOME` set without `SAMEBOARD_HOME` is refused by every command that opens the store, which says the store it would use instead and to set `SAMEBOARD_HOME` to the same value; `sameboard doctor`, `--version`, `--help` and `sameboard status --all` still run.
Backups named `attn-v…` before the rename count among the five kept.
Tasks begun before the rename keep their `attn/task-<id>` or `switch/task-<id>` branch; new tasks get `sameboard/task-<id>`.

## Run it

The quickest first run, in a git repository:

```bash
cd your-repo
sameboard try                        # starts the daemon if needed, creates one task and opens the page on it
```

`sameboard try` runs the checks of `sameboard doctor` (a blocking failure stops it, and `--skip-checks` goes ahead anyway), starts the daemon if none runs, and creates one Ready `investigator` task, "First look at this repository", in the default project.
Its agent reads the repository, changes nothing, and hands back a doc `Findings` (what the repository is, how to build and test it, three things worth doing next) and asks you to check it.
`sameboard try` prints the task's name, the page's address on it and what will happen, then opens the page (`open` on macOS, `xdg-open` on Linux; `--no-open` does not).
It refuses outside a git repository, and in one with no commit yet (make a first commit and run it again).
A second `sameboard try` while its task is open creates nothing, names that task and its page, and says what it is doing: being worked on, waiting for you, or failed with its reason and `sameboard task retry <n>`.
`sameboard` alone, before any store exists, prints a short welcome naming `sameboard try` and creates nothing.
The welcome, and `sameboard try` before it creates its task, say in three lines how agents are confined:
  - agents run confined to their task's worktree, and cannot write elsewhere or read your private SSH keys, `~/.claude` or your other projects;
  - they can still reach GitHub with your login and the package registries (npm, PyPI, Go, RubyGems, crates.io), and other hosts are refused;
  - to change it: `sameboard config set permissions full`, after a warning you confirm (see "Agents run confined" below).
`sameboard doctor` has a `confinement` line: OK where Claude Code's sandbox can start (macOS; Linux with `bubblewrap` and `socat` installed and bwrap able to create its namespaces, which doctor tries), else a warning naming what to install or, when bwrap is refused its namespaces, bwrap's message and the known fixes; it never blocks, and `sameboard start` does not refuse, because a confined task fails by itself rather than run unconfined.
  On Ubuntu 24.04 and later, AppArmor refuses bwrap unprivileged user namespaces by default: `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`, or an AppArmor profile for bwrap, lifts it.
  In a Docker container, bwrap also needs `--security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined`.
It warns too when your user level is set to full permissions (`permissions`), and when no SSH agent runs (`SSH_AUTH_SOCK` unset) while the repository's `origin` is an SSH address: a confined agent then cannot push or sign over SSH.

The commands below use the installed `sameboard`.
To try a checkout without installing, use `node dist/cli.js` after `npm run build`.

```bash
export SAMEBOARD_HOME=$(mktemp -d)        # optional: keep data out of ~/.sameboard
```

Start the daemon in the background, from any directory; it runs agents on Ready tasks, and keeps running after the terminal is closed:

```bash
SAMEBOARD_MODEL=haiku sameboard start   # Started (pid 4242). Log: ~/.sameboard/daemon.log
sameboard status                     # Home: /Users/you/.sameboard   (where this shell's tasks go)
                                  # Running (pid 4242) since 2026-11-26 14:02, sameboard 0.1.0 (0d2c00e), up to 10 agents
                                  # doing 1 of 10, attention 2   (open tasks in each state)
                                  # doing by you 1   (your own tasks in Doing, not counted against the agents' 10)
sameboard stop                       # Stopped.
sameboard restart                    # Stopped. Started (pid 4243). ...   (after an upgrade)
sameboard status --all               # every daemon of yours on this machine, one line each
sameboard stop --others              # stop those of other stores
```

`start` and `status` also print the page's address (below): `Page: http://127.0.0.1:4747`.
The address printed ends in `#key=…`, the page's key (see [The page](#the-page)).
The `Home:` line of `status` is the data directory of the shell you run it in (`SAMEBOARD_HOME`, else `~/.sameboard`): where `sameboard task create` there would put a task, and whose daemon the next line is about.

`start` passes your environment (`SAMEBOARD_HOME`, `SAMEBOARD_MODEL`, …) to the daemon and appends its output to `daemon.log` in the data directory.
Starting a running daemon says `Already running (pid N).`; if the daemon fails to start, `start` prints the end of its log.
`start` and `daemon` first run the checks of `sameboard doctor`, print only what fails or warns, and refuse to start on a blocking failure; `--skip-checks` starts anyway.
There is no service manager: after a reboot, run `sameboard start` again.
`sameboard daemon` runs the same daemon in the foreground instead, until Ctrl-C.

`status` and `stop` are about the daemon of the store this shell uses.
Two options reach the others, such as one left by a test in a throwaway store or started from another checkout:

- `sameboard status --all` lists every sameboard daemon of yours running on this machine, one line each: its pid, when it started, its version, its store, its page's address, how many agents it is running, and `(current)` for the one of the store this shell uses.
  It opens no store.
- `sameboard stop --others` stops every daemon except the current store's, and says what it stopped and what it left.
  Unlike `sameboard stop`, it leaves a daemon that has agents working: it prints the command that stops it, and exits with 1.
  A shell's current store is `SAMEBOARD_HOME`, else `~/.sameboard`, so check it with `status --all` first.

Each daemon writes a small file in `~/.local/state/sameboard/daemons` while it runs (`SAMEBOARD_DAEMONS_DIR` names another directory; set it for the daemons and for these commands alike).
The file of a daemon that died is ignored and removed, and a process is listed or stopped only if it is yours and started when the file says.
A daemon of a version older than this does not write one: it is neither listed nor stopped by `--others` until it has been restarted on this version.

The daemon runs up to 10 agents at the same time.
`sameboard start --max-agents 4` (or `sameboard daemon --max-agents 4`) sets another limit for that daemon; so does `SAMEBOARD_MAX_AGENTS=4`, and the option wins when both are given.
The limit must be a whole number of 1 or more, or the daemon is not started.
Without the option or the variable, the stored option `agents.max` says (`sameboard config set agents.max 3`), and it is read on every poll: raising it starts waiting tasks, lowering it stops no running agent, fewer are started until the count is under it.
`sameboard status` shows the limit that acts, and how many places are taken: `doing 2 of 4`.

Two tasks never run at the same time in the same directory.
Tasks in a git repository each get a worktree of their own (below), so they run together.
Tasks that share a plain directory (the same path) run one after the other; a task waiting for its directory stays Ready and does not hold up the tasks after it.
The order is otherwise unchanged: tasks you have just answered first, then retried or interrupted ones, then new ones.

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
```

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

### Tasks you work yourself

A task of type `human` is yours to do (ADR 0018): review this, publish that, decide something.
It sits beside the agents' tasks, in the same states, and you move it yourself; the daemon never starts it, and it takes no `--model`.
It starts where `task.start` says, as any task you create, and records its directory, as any task does.

```bash
sameboard task create --type human --title "Rotate the key" "Rotate the deploy key"  # Created task default#1 (ready, human) in /work/app
sameboard task note 1 "Asked ops for the new key"                                 # Noted on default#1.
sameboard task create --type investigator --depends-on 1 "Say hello"                # held until default#1 is Done
sameboard task start 1      # Started default#1: it is Doing. …
sameboard task ready 1      # back from Doing to Ready
sameboard task close 1      # Done (--drop: Dropped), from the Backlog, Ready or Doing
sameboard task reopen 1     # back to the Backlog
sameboard task list --mine  # only your tasks; --agents: only the agents'
```

`task start` takes a Ready human task to Doing.
It is refused on a task of another type (`default#2 is an investigator task: the daemon starts it when it is Ready. …`), and on a held one (`default#3 is held: it waits for default#2 to be Done.`).
Each move (start, back to Ready, close, reopen) writes a line in the task's conversation: `Started by you`, `Put back to Ready by you`, `Closed as Done by you`, `Reopened by you`.
Dependencies work both ways: an agent's task that depends on yours is held until yours is Done, and yours, made Ready while it depends on an open task, is shown held in `task list` and `task show` and cannot be started.
`task pause`, `task retry` and `task watch` refuse a human task: it has no agent.
`sameboard task note 1 "Called the bank"` writes your note on a human task in the Backlog, Ready or Doing (`Noted on default#1.`), and `task show` heads it `Your note (<time>)`.
A note changes no state and withdraws no approval; a closed task refuses it, and so does an agent's task, naming `task tell`.
`task tell` refuses a human task, naming `task note`: no agent reads messages on it.
On the page, the New task form offers `human`: with it chosen there is no Model field, and Ready means you start it.
A human task's page has a box for your note instead, with Attach files and Add note, until the task is closed; each note shows at once in its conversation as **You noted**.
A human task's page shows no Model, Permissions or usage and no box for telling an agent, and its buttons are Start (Ready; disabled while it is held, the page saying what it waits for), Put back to Ready (Doing) and Close as done or Drop (from any open state), each the same move as the command.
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

#### A pull request of yours on a human task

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

### Types of your own

You can define types of task of your own, beside the five built in (ADR 0016).
A type of yours has a name, an icon, a one-line summary, what it hands back (a pull request, or a doc whose title you choose), an optional opening text and one to twenty phases, each a title and a text, in the order of the options.
Each text is read once from its file when the command runs and kept in sameboard's store; the file is never read again.
No agent can create, change or remove a type.

```bash
sameboard type add reviewer --instructions opening.txt --phase "Read the change" read.txt --phase "Write the review" write.txt --hands-back doc --doc-title Review --summary "Reviews a pull request" --icon 🔎
                                     # Added the type 🔎 reviewer.
sameboard type list                       # 👷 builder       a pull request       built in
                                     # …
                                     # 🔎 reviewer      a doc titled Review  Reviews a pull request
sameboard type show reviewer              # its icon, summary and hand-back, then its opening text and each phase, numbered, in full
sameboard type edit reviewer --summary "Reviews a change"     # only what is given changes; --phase options replace all the phases
sameboard type remove reviewer            # Removed the type reviewer.
sameboard type edit builder --summary x   # "builder" is built into sameboard: it cannot be changed.
```

A name is lower-case letters, digits and dashes, starting with a letter, at most 30 characters, and never a built-in type's name or an old one (`feature`, …); a type is never renamed.
The icon is one emoji, 🧩 when none is given.
The limits: a summary of 200 characters, an opening text of 10 000, a phase's title of 80 on one line and its text of 10 000.
A type that hands back a doc needs `--doc-title`; one that hands back a pull request takes none, and a change to a pull request drops it.
What breaks a rule is refused with the reason, and nothing is stored.
The name `new` is refused too: `/types/new` is the page's form.
The page does the same from its Types screen (`/types`, "Types" in the sidebar): the built-in types read only, your own with a form for the same fields, phases added, removed and moved up or down, a removal that asks first, and the instructions an agent of the type gets.
A refusal is shown with its reason and nothing is saved.

A task can have a type of yours, given to `task create --type` and `task edit --type` as a built-in one is:

```bash
sameboard type show reviewer --instructions          # the instructions its agent gets, exactly (as in a worktree)
sameboard task create --type reviewer --title "Review X" "Review the last commit"
sameboard type remove reviewer                       # refused: open tasks have it (default#7)
sameboard task reopen 7                              # once closed and the type removed: refused, add the type again first
```

A type of yours is offered wherever a built-in one is.
The New task form lists it with its summary and what it hands back, its badge shows its icon on the board and on the task's page, and the board's Type filter lists it.
`task list` and `task show` show its icon and name, and `--help` and the refusal of an unknown type name it.
Agents see it in the `type` argument of `create_task`, `file_triage` and `edit_task`, with its summary and what it hands back, and a lead may give it to a slice.
A type added while sameboard runs is offered by the page after a reload, and to the agents started after it.

Its agent gets sameboard's base instruction, then sameboard's opening (where it works), your opening text, step 1 reading the repository's rules, your phases in order, each a numbered step under its title, and the steps of its hand-back.
Your text goes in as you wrote it: only its ends are trimmed and a phase's further lines indented under its step.
A type that hands back a pull request works on the branch `sameboard/task-<id>` in a git repository, opens and registers its pull request, makes it green and hands back, as a builder does, without the builder's plan step (`plan.approval` does not act on it).
A type that hands back a doc works in a worktree with no branch, or in the task's directory outside a repository, cannot register a pull request, and its hand-back is refused until the task has a doc titled exactly as the type says.
A change to a type reaches each of its tasks at its next start or resume.
A type cannot be removed while an open task has it, and what it hands back (a doc's title included) cannot change while an open task of it has started.
A closed task keeps its type's name once the type is removed, and cannot be reopened until a type of that name is added again.

A task's directory can be changed while no agent has worked on it, in the Backlog or Ready and never started:

```bash
sameboard task edit 5 --dir ../other-app                    # Task 5 works in /work/other-app now.
```

A relative path is taken from the shell's directory, as with `task create --dir`.
The directory must exist, and be in a git repository for a `builder` or `fixer` task.
Once the task has started, `task edit --dir` is refused (`Task 5 has started or left the Backlog and Ready, so its directory can no longer change: …`).
On the web page, the ✎ beside Directory, in a task's details, does the same.

A task can depend on other tasks: released, it waits until each of them is Done, then starts by itself, so a chain released in one go runs in order.
A Ready task waiting this way is **held**: still Ready, not started.
Only Done counts (a merged pull request makes a task Done, or `task close`); a Failed task holds until it is retried and ends Done, and a Dropped one holds for good, until you remove the dependency or drop the held task.
Nothing is released or dropped for you: a Backlog task stays in the backlog whatever its dependencies, and a task that has already started is never held.
Tasks of different projects can depend on each other.

```bash
sameboard task create --backlog --type builder "Add the store"        # Created task default#3 (backlog, builder) in /work/app
sameboard task create --depends-on 3 --type builder "Add the command" # Created task default#4 (ready, builder) in /work/app
                                                    # Depends on: default#3 (backlog)
sameboard task list                                    # default#4  ready  [👷 builder] Add the command  (depends on default#3)
sameboard task show 4                                  # Depends on: default#3 (backlog)
                                                    # Held: waiting for default#3 to be Done.
sameboard task show 3                                  # Needed by: default#4 (ready)
sameboard task edit 4 --depends-on 3,2                 # replaces the list (any open task)
sameboard task edit 4 --no-depends-on                  # clears it: Task 4 depends on nothing now.
```

`--depends-on` takes task numbers separated by commas.
Refused, with nothing changed: a task that does not exist, a task depending on itself, and a dependency that would close a circle (`That would close a circle: default#3 depends on default#4, which depends on default#3.`).
`sameboard task list` names, on a held task's line, the tasks it still waits for; `sameboard task show` lists every dependency with its state, and says in words when one was dropped.
The page shows and sets the same (see The board and The task page, below).

A longer description can come from a file, or from standard input with `--file -`; it is stored as written (line breaks kept, trimmed at both ends), and `sameboard task list` shows its first non-empty line without a leading `#`.
Give either text or `--file`, not both; a missing file or an empty one is refused:

```bash
sameboard task create --type builder --file task.md
cat task.md | sameboard task create --type builder --file -
```

`sameboard task show <task-id>` prints everything about one task:

- its state and when it was created
- its project
- its type when it has one
- the task that created it if an agent did
- its failure reason
- directory
- its GitHub repository once the daemon has started it in one (`Repository: acme/demo`)
- the model its next run takes and where it comes from (`Model: opus (project demo)`; see [Settings](#settings)), `default` when nothing chooses one
- worktree and branch when it has them
- its pull requests with their state (`open`, `merged`, `closed`)
- for an approved pull request, the commit approved (`approved at 1a2b3c4`), and `Approved: waits to merge, not for you.` when the task no longer waits for you
- for an approved open pull request, its place in its merge queue after the commit (`approved at 1a2b3c4, 2nd to merge`, or at the head what it waits for, `approved at 1a2b3c4, waiting for CI`)
- the full description
- then the conversation in order:
  - every ask with its kind and your answer, an unanswered one marked `(waiting for your answer)`
  - the messages you sent as context, under `Your message`
  - the agent's notes, under `Note from the agent`
  - Sameboard's own lines, under `sameboard` (`Paused by you`)
  - an entry with attachments is followed by one line naming them, `Attached: "shot.png" (PNG, 12 kB); "spec.pdf" (PDF, 1.2 MB)`, each name quoted so that it cannot pass for text of sameboard: the files are named there, not shown, as in the agent's `task_read` and the notification of an ask that carries them

An answer or message the agent does not have yet is marked `(not handed over yet)`; a message it has says `(handed over at <time>)`.

Every ask says what the agent wants from you, its kind: `question` (it needs a decision or information), `plan` (a plan waits for your approval) or `handback` (the work is finished: please check it).
A fourth kind, `waiting`, asks nothing of you: a lead ends its turn on it while it waits for its slices, and it is in no list of what waits for you.
The agent chooses it when it asks; it never changes.
`sameboard ask list` shows it after the ask's name (`Ask 3-2 · plan · task default#3 · …`), and so do `sameboard ask show` and `sameboard task show`; the page shows it as a small label on the Attention screen and the task page.
Asks recorded before kinds existed show as `question`.
`sameboard ask list --kind <kind>` lists only the asks of one kind (`sameboard ask list --kind plan`: every plan waiting for approval), and says `No open plan asks.` when there is none; a word that is not a kind is refused.
On the page, the Attention screen has the same choice (below).

`sameboard ask show <ask>` prints one ask: its kind, its task with its state, when it was asked, the question, then your answer, `Waiting for your answer.` while the task is in Attention, or `Never answered.`

Task commands are grouped under `sameboard task` and ask commands under `sameboard ask`.
The old top-level names (`sameboard create`, `sameboard tasks`, `sameboard answer`, …) are refused with the command that replaces them, and so is `sameboard ask answer`, replaced by `sameboard task tell`.

You talk to a task, never to a question: `sameboard task tell <task-id> "<text>"`.
What the message is depends on the task's situation when you send it, and the command says which in one line:

| The task is … | The message … | `task tell` says |
|---|---|---|
| waiting on a question (Attention) | is its answer: the task goes back to Ready and the agent resumes with it | `Answered demo#4 (question 4-2). Its agent resumes.` |
| paused by you (Attention) | resumes the agent, in the same session | `Sent to demo#4. Its agent resumes.` |
| working (Doing) | is context, handed to the agent when its current action ends | `Sent to demo#4. Its agent gets it when its current action ends.` |
| working (Doing), with `--now` | is urgent: the agent's action is stopped and it gets the message at once | `Sent now to demo#4. Its current action is being stopped.` |
| Backlog, Ready or Failed | is kept and given to the agent when it next runs; it never starts anything by itself | `Kept for demo#4. Its agent gets it when it next runs.` |
| Done or Dropped | is refused | `demo#4 is closed.` |

Only the first message after a question is its answer; a second one is context for the same resumed run.

A plain message to a working agent does not interrupt it: the daemon writes it to the agent within about two seconds, and the agent gets it when its current action ends (the command it is running, the file it is writing), together with that action's result, and carries on with it in mind.
A message is marked as handed over at that moment, not when you send it.
One that arrives too late, when the agent has no action left before its run ends, stays `(not handed over yet)` and goes first in its next run.
Kept messages are given the same way at the start of the agent's next run, after its description (first start), your answer (resume) or the notice that its run was interrupted (retry).
Each message reaches the agent under a line saying it is from you and not an answer to a question.

`sameboard task tell <task-id> --now "<text>"` (or with `--file`) does interrupt it.
The daemon sees the message within about two seconds, cancels what the agent is doing (a running command is killed, a half-written answer dropped) and hands the message over; the agent carries on in the same run, knowing you stopped it on purpose, and the task stays Doing.
Use it when the agent is going the wrong way or is waiting for something pointless; use a plain message for a remark, which should not kill a long build.
Messages not taken yet go with it, in the order you sent them.
Urgent messages the daemon sees together cause one interrupt; one sent a moment later interrupts again.
If the action cannot be stopped within five seconds, the daemon stops the agent and at once starts another that continues its session with the message.
With no agent working, `--now` changes nothing and the command says so: `No agent is working on demo#4, so --now changed nothing.` It does not go with `--pick` or `--recommended`.
`sameboard task show` marks the message `Your urgent message`.

An agent can also speak without stopping, with its `note` tool: to say what it understood of a message you sent while it worked, or to report a milestone its task asked to be told about.
A note is a line in the task's conversation (`sameboard task show`, and the task page) and nothing else: the agent carries on, the task's state does not change, no notification is sent, and nothing waits for you.
Questions and the final report still come as asks, and an agent that ends its turn after only a note has failed (`exited without asking`).
A note is at most 2,000 characters, and a task has at most 50.
A `lead` task may have 500, since it notes each step of its scoping, each slice it releases and each answer it gives a slice.

`sameboard task pause <task-id>` halts a working agent without saying why: `Pausing demo#4.`
Within about two seconds the daemon cancels what the agent is doing (commands it runs in the background are killed too) and ends the run; the task goes to Attention with the line `Paused by you`, which is not a failure and sends no notification.
`sameboard ask list` shows it, without an ask's name (`demo#4: Paused by you · Add a --json option`; `--kind` leaves it out), and so do the Attention screen and the task page.
It stays paused, through restarts of the daemon, until your next message (`sameboard task tell`, or the page), which resumes the agent in its session with the messages it does not have yet; or close it, as any task in Attention.
If the agent asks a question at that instant, the question wins and the task waits on it instead.
With no agent working, pausing is refused and nothing changes: `demo#4 is in attention, no agent is working.`

When the agent needs a choice, it can attach decisions to its ask: up to 5, each with 2 to 4 options and, if it recommends one, that one marked.
`sameboard ask list` says how many there are (`(2 decisions: sameboard ask show 3-1)`); `sameboard ask show` and `sameboard task show` print them numbered:

```
1. How the agent is nudged
   1) sameboard answers the open ask itself (recommended)
      No schema change; reuses the answer path.
   2) A new nudge concept

2. When CI counts as failed
   1) As soon as any one check fails
   2) When all are done (recommended)
```

Answer by picking one option number per decision, in order, or accept every recommended option at once (refused if a decision recommends none).
Text or `--file` beside them is a comment:

```bash
sameboard task tell 3 --pick 1,1
sameboard task tell 3 --pick 1,1 "and log each nudge"
sameboard task tell 3 --recommended
```

The agent gets your choices as plain sentences (`1. How the agent is nudged: Sameboard answers the open ask itself`, then `Comment: …`), and `task tell` prints them, so you see at once what you picked.
Nothing is chosen unless you choose it, and you can always answer in your own words instead.
Picks that do not fit the question, or sent to a task that is not waiting on one, are refused.
The page shows the same decisions as groups to choose from (below, under the Attention screen).

A longer message, too, can come from a file or standard input; line breaks are kept.
Give either text or `--file`, not both:

```bash
sameboard task tell 1 --file answer.txt
echo "thanks" | sameboard task tell 1 --file -
```

`sameboard task create --dir <path> "<description>"` puts the task's agent in `<path>` instead; a relative path is taken from where you run the command.
The directory must exist, or `task create` refuses.
If it has been removed by the time the agent is about to start or resume, the task ends Failed (`working directory not found: <path>`).
Tasks created before sameboard recorded directories run where the daemon was started.

### The page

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

### The board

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
- **Description**, Markdown, in a large box.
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
Dragging cards between lanes stays out of the page.

### The task page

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
The page follows the task like the board does: a new ask, an answer or a change of state shows within a few seconds.
The breadcrumb's **Board** returns to the board with the choices you had made, and its project opens the board on the task's project.
A number that is not a task says "No such task", with "← Back to the board".
Under the heading are the task's actions, a grid of equal buttons in two columns: the next step first (**Make ready** across the grid in Backlog, **Retry**, filled, with **Retry from scratch** beside it when Failed; the other states have none), then **Close as done** and **Drop** where they apply; the confirmation opens under the grid, across it, and a refusal shows beside what was attempted.
The Description view shows the whole description, never clipped.
While the task is open, **Edit**, at the view's top right (so a long description need not be scrolled), opens the whole text in a box, saved as `sameboard task edit --description` does; a blank one is refused and what you typed stays.
**+ Add dependency**, under the dependencies, takes task names as the New task form does, with the same suggestions (without the task itself and those it already depends on), and the **×** at the right of a dependency's row, shown when the pointer or the keyboard is on the row, takes it off at once, without a confirmation: a Ready task held by it alone starts.
Each changes only the tasks it names, so a dependency set meanwhile in the terminal stays; a refusal (an unknown task, itself, a circle) is shown as said.
While the task is open, its message box is in the panel of what waits or under it, above the conversation and the activity (below).

### Talking to a task from the page

A task's page shows its whole conversation, newest first (**Newest first ↓** above it reverses it to oldest first and back, and the choice is kept as the setting `page.conversation-order`; a task page opens newest first until you choose otherwise), each message a card with a header bar (an icon, who, what, when) over its text and attachments:

- the agent's questions, headed "Agent asked 3-1" with their kind as a small label; the open one is in the panel headed "Waiting for you", under the switch; one the task left without an answer says "Never answered";
- the agent's notes, headed "Agent noted", with nothing to answer (a sighting is headed "Seen again by other#7");
- your messages, tinted and set apart from the agent's cards: headed "You answered ask 3-1" when one answered a question, "You wrote" otherwise, "sent now" when it cut in, and whether the agent has it: "not handed over yet", or "handed over at 14:02" (an answer says "handed over" with no time, as sameboard knows only that the run carrying it has started);
- an automatic answer of sameboard's, headed "Sameboard wrote", and an answer your task's lead wrote, headed "Answered by lead demo#9";
- sameboard's lines, such as "Paused by you", centred between two rules.

The latest question is shown in full; older answered ones are folded to their header and the question's first line, their answers folded with them: **Show** at the right of the header opens one (**Fold** closes it again), **Expand all** opens them all and **Collapse** folds them again.
Times are relative ("2 h ago"), the exact time on hover.

Every open task has one message box, the same as `sameboard task tell`: in the panel under the switch while a question waits or the task is paused, in a card above the conversation otherwise.
Its hint says what sending will do, from the task's situation as the daemon reads it:

| The task is … | The hint says |
|---|---|
| waiting on a question | Answers the question above |
| paused by you | Resumes the paused agent |
| working | The agent gets this when its current action ends |
| Backlog, Ready, Failed, or being paused | Kept until the agent next runs |

**Send** (or Cmd+Enter, Ctrl+Enter) sends it.
The box has one primary button, filled, at its right end, and every button of its footer has an icon.
While nothing is typed and nothing chosen, the answer that needs no typing is the primary: **Accept all recommended** when every decision of the ask recommends an option, else **Approve** on a plan or a hand-back; **Send** is not shown then, as it would send nothing.
As soon as you type or choose an option, **Send** is the primary (enabled once it can send) and that quick answer stays beside it.
On a plain question, and in every other case (paused, at work, not running, a lead waiting for its slices), **Send** is the primary, disabled until you type, with **Approve** beside it on a question.
Cmd+Enter sends only what Send would: it never approves and never accepts the recommendation.
**Close task** is at the box's left, in red, with **Pause** beside it while the agent works; at its right come **Attach files**, **Send now** while the agent works, the quick answer, and the primary last.
While the agent works, two more buttons, neither asking for confirmation: **Send now**, which is `sameboard task tell --now` (the agent's action is stopped and it gets your message at once; the task stays Doing), and **Pause**, which is `sameboard task pause` (the box says "Pausing…" until the agent has stopped, then "Paused by you" appears and the task waits under Attention).
With a question open, the task's docs are named above the box, in the panel, as links ("Docs: Plan · Findings"; nothing when it has none), each opening the doc in the viewer over the page, and what you typed in the box is still there when you close it.
With a question open, **Approve** and **Close task** are there, and the question's decisions, as on the Attention screen (below); a paused task has **Close task** too.
What you type stays in the box while the page follows the task, even when its situation changes under it and the box moves; it is emptied only once sent (Approve sends `Approved.` and leaves it).
A Done or Dropped task shows its conversation and no box.

**Attach files**, beside Send, picks pictures (PNG, JPEG, GIF, WebP) and PDFs to go with what you type, in the message box of the task page and of the Attention screen.
The files picked are listed by name under the text, each with × to remove it, until you send.
Each is a small chip with its size.
You can also paste a picture from the clipboard into the box (a screenshot, then Cmd+V; it is named `Pasted picture 1.png` and so on) or drop files on it; pasting text still pastes text.
A paste that holds text pastes the text only, a picture beside it left out.
A pasted file keeps its own name; a picture with none (or the browser's `image.png`) is named `Pasted picture 1.png`, counting again from 1 for each message.
A dropped folder, or a file that cannot be read, is refused by name and the other files are still added.
The box refuses a file of a wrong kind, over its limit, or a sixth, with the reason the daemon gives, before anything is sent; the daemon still judges what is sent.
They go with Send, Send now, and an answer by choices (Accept all recommended included); Approve sends its answer alone.
A file is judged by its content, not its name: anything else (an SVG, a text file named `.png`) is refused, as is a picture over 5 MB, a PDF over 10 MB, a sixth file, or files with no text, each with the reason and nothing sent.
In the conversation, a picture shows under its message's text and a PDF is a link, named by its file, that opens it in a new tab; a file gone from the disk is said to be missing.
The files are kept in `$SAMEBOARD_HOME/attachments/` (`~/.sameboard/attachments`), one per attachment, named by its number; they are never removed.
The agent sees what you attach: a picture goes to it in the message itself, after your text, so it sees it at once.
A PDF is copied into the agent's own home (`runs/task-<n>.home/attachments/`), and your text, as the agent gets it, ends with a line naming it and the path its Read tool opens it at; a confined agent's file tools are opened on that directory alone.
A path named in an earlier run still opens in a later run of the task, as every PDF you attached in its conversation is copied again at each run's start; if one can no longer be copied, the run's first message tells the agent its path no longer opens.
A file gone from the disk, or one that cannot be read, is not given: the agent gets your text with a line saying that attachment could not be read.
A picture is given once, with its message: after the agent's conversation is compacted, only what its summary says of it remains.
A message's hand-over, a note, a pause and a resume show within a few seconds, without reloading.

An agent can attach pictures and PDFs too, to its ask (a hand-back included) or to a note: a screenshot of what it built, a diagram, a PDF.
It names files inside its worktree or the task's directory, and sameboard copies them into `$SAMEBOARD_HOME/attachments/` with the entry; the same kinds and limits apply, and a file outside that directory (through `..` or a link too) is refused.
They show under the entry in the task's conversation, and under the question on the Attention screen.

On a task's page, the left column has a section **Attachments** listing every picture and PDF of its conversation, in two parts: **Input**, what you attached, and **Output**, what the agent attached to its asks and notes.
A part with nothing is left out, and a task with no attachment has no section.
Each item is a row saying its name, kind and size (`PDF, 182 kB`), newest first; a picture has a small preview, and a click opens the file in a new tab.
**Download** beside an item, and beside each attachment in the conversation, saves the file under its own name.
A file gone from the disk is listed as missing, with no preview and no download.

### Answering from the page

**Attention** in the sidebar opens the queue (`http://127.0.0.1:4747/attention`): every ask waiting for you and every task you paused, oldest first, across all projects.
It is an inbox in two panes: the list at the left, and at the right the entry you picked, with its message box at the pane's foot.
Each entry of the list shows its kind with an icon (Question, Plan, Hand-back, or Paused), its task (`demo#12`), its priority when not Medium, how long it has waited (`3 h`), its title as on the board, the first two lines of its question, and chips for what it carries (decisions, docs, pull requests, files).
The pane shows the picked entry whole: its task (`demo#12 › ask 12-1`, a link to the task page), where it stands in the list (`2 of 5`) with **Previous ask** and **Next ask**, **Open task**, its title, kind, priority and how long ago it was asked (`asked 3 h ago`), then the question rendered from Markdown.
The entry picked is in the address (`/attention?ask=12-1`, or `/attention?ask=paused-10` for a paused task), so a reload or a pasted address opens on it; opened without one, the first entry is picked and named there.
It stays picked while the queue changes: an ask arriving later, even of a higher priority, does not take the pane.
Picking does not add to the browser's history: Back leaves Attention, or undoes the last change of kind.
When the picked entry leaves the queue (answered here or elsewhere, approved, closed), the one now at its place is picked, else the last.
Each entry keeps its own box, so what you type, choose or attach under one ask stays while you read another.
Below 1024 px wide the panes stack: the list, scrolling by itself, then the entry and its box.
When the task has docs (its plan, its findings), a row of segments under the title reads **Ask** (**Paused** for a paused task) and one segment per doc, newest first.
A click on a doc reads it in the pane in place of the question, with who last wrote it and when (`an agent, 10 min ago`), and the box stays at the foot: you can read the plan and type the answer on one screen.
The doc read is in the address (`/attention?ask=12-1&read=4`) and is dropped when you pick another entry or change the kind.
**Open in the viewer** opens the same doc in the viewer over the queue, as on a task page (see Docs in the page, below).
An empty queue says "Nothing is waiting for you."
Above the queue, a line counts what waits (`6 waiting for you: 2 questions, 2 plans, 1 pull request, 1 hand-back`), and five choices narrow it to one kind of ask, each with how many wait: **All 6**, **Questions 2**, **Plans 2**, **Pull requests 1**, **Hand-backs 1** (read out as "All (6)", "Question (2)", "Plan (2)", "Pull request (1)", "Handback (1)"), so you can take the quick ones in a row (every plan approval, say).
A hand-back whose task has an open pull request is a **Pull request** in the queue, its row and pane marked so, and is kept apart from the other hand-backs (`/attention?kind=pull-request`); **Hand-backs** keeps the rest (a doc, findings, a task whose pull requests are all merged or closed), and the ask itself stays a `handback` everywhere else.
The queue stays oldest first, the choice is kept in the address (`/attention?kind=plan`), and a kind with nothing waiting says so ("No plan is waiting for you.").
Changing the kind picks the first entry of that kind.
The count in the sidebar is always of the whole queue.
A paused task shows `Paused by you` in place of a question, has no kind (it is under **All** only), and a box whose **Send** resumes its agent with your message, with **Close task** beside it; the task page has the same box.

Under each ask:

- The message box, saying "Answers the question above", and **Send**: what `sameboard task tell` does, sending your text to the task.
  Waiting on this ask, the task takes it as the answer: it goes back to Ready and the daemon resumes its agent with your text.
  (If the ask was answered elsewhere meanwhile, your text is kept for the agent's next run instead.)
- **Approve** sends the answer `Approved.` without typing it (its tooltip says so).
  On a plan or a hand-back it is the primary until you type; on a plain question it is beside **Send**.
- **Close task** closes the task as Done, as `sameboard task close` does, after you confirm (**Close as Done**, or **Cancel**).
  The confirmation shows **Cancel** first, with the focus on it, then **Close as Done**; Escape cancels too, and the focus goes back to Close task.
  The ask stays unanswered and the agent is not resumed.
- On a hand-back, each open pull request of the task not yet approved is a row under the question (`acme/fruit#8`, a link, and `Open, head abc1234`) with **Approve**, read out as "Approve acme/fruit#8 at abc1234": what `sameboard task approve --pr 8` does, the same toggle as on the task page (see Approving a pull request, below).
  Once every open pull request of the task is approved it waits to merge, not for you, and leaves the queue.
  A refusal, such as a head that moved since, is shown under the ask.

When the ask carries decisions, they come first in that box, and you answer by choosing:

- Each decision is a numbered group with its title, its options and each option's detail; the option the agent recommends is marked `recommended`.
  Nothing is chosen until you choose, and clicking a chosen option again takes the choice back.
- The text box below is an optional comment.
- **Send** works once every decision has a choice, or once the comment has text.
  When every decision recommends an option, it shows only once you choose an option or type, **Accept all recommended** being the primary until then.
  A counter beside the hint says how many decisions have a choice (`1 of 2 chosen`).
  Words alone are a plain answer, so the options never trap you.
  Some choices beside a comment send those choices and the comment, which speaks for the decisions you left open.
- **Accept all recommended** sends every recommended option in one click, with the comment if you wrote one.
  It is not there when a decision has no recommended option.
- **Approve** is not there on such an ask: it would not say which options you mean.
  **Close task** is unchanged.

The agent gets the same plain sentences as from `sameboard task tell --pick` (`1. How the agent is nudged: Sameboard answers the open ask itself`, then `Comment: …`), and the task page shows them as your answer.
If the task has asked something else since your screen was drawn, the choices are refused and nothing is sent.

After any of these the ask leaves the queue and the next one is in place, without reloading.
The sidebar shows how many asks and paused tasks wait on every screen, in a pill beside Attention, and the browser tab's title starts with it, `(2) Sameboard`, so a tab left in the background says when it is your turn.
A new ask appears within a few seconds; an ask answered from the command line disappears by itself.

When the daemon refuses, the page says why under the box, in the words of the command line (`Ask 3-1 is already answered.`, `An agent is working on task 3; it can be closed once the agent hands it back.`), and what you typed stays.

Answering resumes an agent, which may run with full permissions, so the daemon takes these requests only from its own page: a request made by another site, or one that does not say where it comes from, is refused and changes nothing.

### Projects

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

### Projects in the page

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

### Docs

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

### Docs in the page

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
- **New doc** writes a project doc: a title and the text as Markdown, opening **Side by side**: the text at the left and its preview at the right, following what you type (the preview is made in the page; nothing is sent).
  **Write** shows the text alone and **Preview** the rendering alone.
  The rule is the form's width: when it is narrower than 40 rem the preview goes under the text.
  With the sidebar and the tree open that is a window under about 1250 px, and under about 1070 px with the sidebar collapsed.
  From 960 to 1023 px the tree is above the form, which is 40 rem or wider again, so the two sit side by side there.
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

### Tasks in a git repository

When a task's directory is inside a git repository, its agent never touches your checkout.
The daemon gives the task a worktree of its own, `$SAMEBOARD_HOME/worktrees/task-<id>`, on a new branch `sameboard/task-<id>` started from the remote's default branch (after a `git fetch`), or from your checkout's `HEAD` when there is no remote.
The daemon logs `Task 4: worktree <path> on sameboard/task-4`.
A task begun before the renames keeps its `attn/task-<id>` or `switch/task-<id>` branch and worktree, and its pull requests are still watched and merged.
An `investigator` gets its worktree at the same commit but with no branch (`git worktree list` shows it `(detached HEAD)`; the daemon logs `Task 4: worktree <path> with no branch`).
A task created in a subdirectory of the repository starts in the same subdirectory of the worktree.

To look at the work, `cd` to the worktree, or from your checkout `git log sameboard/task-<id>` / `git checkout sameboard/task-<id>` (once the worktree is gone).
When the task is closed, the daemon removes the worktree if it has no uncommitted changes, then deletes the local branch if nothing on it would be lost: every commit is pushed (or already in your checkout's `HEAD`).
The pushed branch on the remote is never touched.
A worktree with changes, or a branch with unpushed commits, is kept, and the daemon says so.
A worktree with no branch (an investigator's) is removed with whatever is in it, changes included: nothing in it is meant to be kept.
A task whose worktree could not be created ends Failed (`could not create worktree: …`); a task that ran before sameboard made worktrees and is resumed in a repository gets one, and if its session is not found there, `sameboard task retry <id> --fresh` starts it over.

An answered task goes back to Ready and is resumed before any task not yet started, even if you answered while the daemon was stopped.

### Watching an agent

An agent in Doing is quiet until it asks or opens a pull request.
To see what it is doing, from a second terminal:

```bash
sameboard task watch 1            # what the agent says, each action it takes, how each run ends; stays open while the task is Doing
sameboard task watch 1 --all      # from the task's first run, not its last
sameboard task watch 1 --follow   # stay open even when the task is not working, waiting for the next run
```

It reads the task's log (`logs/task-<id>.log` in the data directory) and prints it in a readable form: the agent's text, one line per action (the command, the file, the question), the result of an action only when it failed, and where each run starts and ends, with its duration and cost.
Everything else in the log is left out.
A turn you cut short yourself, by pausing the task or sending an urgent message (`--now`), shows as `⏸ Interrupted by you`, not as a failed run.
On a task that is not working it prints what is there and exits, saying the task's state.
Ctrl-C leaves it; it never changes the task or the agent.
Colours are used only on a terminal.

An agent that ends its turn without calling `ask` (the one thing it must not do) does not fail its task at once: the daemon resumes its session itself, with a prompt saying what happened, and the task stays Doing.
The daemon logs `Task 4: exited without asking, retried automatically (1 of 2)`, and the task's conversation (`sameboard task show`, the task page) gets the line `The agent stopped without asking; sameboard resumed it (1 of 2).`
After 2 such retries in a row the task ends Failed (`exited without asking`) and you are notified; the count starts again once the agent asks.
Nothing else is retried for you: an error from Claude Code, an exit code, an agent that could not start all fail the task at once.

A Failed task can be put back to work:

```bash
sameboard task list             # default#1  failed  …  (exit code 1)
sameboard task retry 1          # Task 1 is ready again; its session will be resumed.
sameboard task retry 1 --fresh  # … or start over in a new session, from the description
```

`task retry` resumes the agent's session with a prompt saying its previous run was interrupted, so it continues from what is already done.
`--fresh` starts a new session instead, for when the old one cannot be resumed; the agent then does not remember earlier asks and answers.
Only a Failed task can be retried.
A retried task runs after tasks with a fresh answer and before tasks never started.
Sameboard never retries by itself.

**Agents run confined.** With nothing set, each agent runs inside Claude Code's own sandbox (ADR 0013): its commands and its file tools write only in its task's worktree (or directory), read only that and what sameboard allows, and reach only GitHub and the package registries.
What stays readable outside the worktree is worked out by the daemon at each launch: the toolchains on your `PATH`, what SSH needs for the remote (`known_hosts`, your keys' `.pub` files, `~/.ssh/config`), your signing key's `.pub`, `gh`'s configuration, and the agents' own package cache (below).
Never readable: your private keys, the keychain, `~/.sameboard`, `~/.claude`, your other projects.
The hosts reached are `github.com` and GitHub's other hosts, `registry.npmjs.org`, `pypi.org` and `files.pythonhosted.org`, `proxy.golang.org` and `sum.golang.org`, `rubygems.org` and `index.rubygems.org`, and crates.io's three; anything else is refused.
Over TLS, a confined command trusts the certificates your own shell trusts: on macOS it may ask the system's trust service (and only that one), so `/usr/bin/curl` and `/usr/bin/python3` reach a host you added as they do outside the sandbox.
Only sameboard's own tools are given to the agent, not your MCP servers.
Neither a repository's `.mcp.json` nor your other servers are loaded for a confined agent (`--strict-mcp-config`), so an agent cannot add a server for itself by writing a file.
To give confined agents one of your own servers, name it in `permissions.mcp-servers` ([settings](#settings)): only those you name are passed, beside sameboard's.
An entry is the name of a user-scope server of your Claude Code configuration (`claude mcp add --scope user`), the top-level `mcpServers` of `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json` when that is set), read at each run; no confined agent can write that file.
A named server runs outside the confinement, with your full access.
A server started by a package runner is refused when named, and fails the task at launch: `npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `bunx`, `uvx`, `uv tool run`, `pipx run`, `deno run`, and a shell with `-c`, since what they run comes from a cache (or a line of shell) a confined agent could change.
Install such a server at a fixed place instead (`npm install -g`, `uv tool install`, …) and register that command with `claude mcp add --scope user <name> -- <command>`.
That list covers the common runners, not every way to run a package from a cache.
A confined task fails, starting no agent, when a server it names is not found there, or when the server's command, an argument, its working directory or an environment value points where a confined agent may write (its worktree, the agents' package cache, a temporary directory, `permissions.write`).
At full permissions your servers are loaded as before, and the list is not used.
`gh` gets your login's token in `GH_TOKEN` (from `gh auth token`), and the SSH agent's socket (`SSH_AUTH_SOCK`) is allowed, so commits, signing, push and pull requests work without the agent reading a key.
A refused write, read or host is shown in the task's log; the agent is told to ask you for a host or a path it needs, by name.
A confined task created in a subdirectory of its repository starts at its worktree's root, where git works, and its first prompt names the subdirectory.
A confined task never runs unconfined: if the sandbox cannot start, the task fails saying what to install (on Linux, `bubblewrap` and `socat`) or which setting to choose.
`sameboard task show` says `Permissions: confined` or `Permissions: full`, and `sameboard task list` marks a task at full permissions with `full permissions`.
The page says the same: **Permissions** `confined` or `full` in the task page's details, and the mark **full permissions** in the heading and on the card of a task at full permissions, none on a confined one.
A task keeps the level it first started with; a task started before confinement existed keeps full permissions (`Permissions: full (started before confinement)`).
To give agents full permissions, set `permissions` to `full` for yourself, a repository or a project ([settings](#settings)): you are shown what that means and asked to type `yes`.
On the page's Settings screen, choosing `full` for `permissions` shows the same warning, and sets it only once you confirm; cancelling changes nothing.

**Package caches.** A confined agent can neither write nor read your own package caches (`~/.npm`, uv's, pip's, Go's, `~/.gem`, `gh`'s): code you later run from a cache outside the sandbox, your own `npx …` or a server you named, would otherwise run what an agent wrote there.
Confined agents share one cache of their own instead, `agent-cache` in sameboard's home (`~/.sameboard/agent-cache`), which the daemon creates and points each tool it knows at, for confined runs only:
- npm: `npm_config_cache`
- uv: `UV_CACHE_DIR`
- pip: `PIP_CACHE_DIR`
- Go: `GOPATH`, `GOMODCACHE` and `GOCACHE`
- RubyGems: `GEM_SPEC_CACHE`

The first install of a package there downloads it again, as into an empty cache; later installs, by any confined task, use it.
`gh` is given no variable: its cache stays unwritable, and `gh` works without it.
A tool sameboard does not point there (pnpm, yarn, cargo, bundler) cannot write your cache either: its install fails with `Operation not permitted`, where you see it.
To let such a tool work, give it a directory of its own with that tool's own setting and allow that directory with `sameboard config set permissions.write <path>`.
Allowing your real cache instead (`sameboard config set permissions.write ~/.npm`) works, and shares it again: what an agent writes there runs when you, or a server you named, later run code from it outside the sandbox.
At full permissions none of this applies: no variable is set and the agents' cache is not used.

**Allowing a host or a path.** When a confined agent asks for a host or a path, add it to one of three lists, for yourself, a repository (`--repo`) or a project (`--project`), then answer its ask: the lists are read at each run, so the task resumes with it.

```bash
sameboard config set permissions.hosts example.com              # ADDS example.com to your list; the others stay
sameboard config set permissions.hosts '*.example.com' --project demo   # every name under example.com (not example.com itself)
sameboard config set permissions.hosts example.com:8443          # that port only
sameboard config set permissions.read ~/data/fixtures            # readable outside the worktree
sameboard config set permissions.write ~/.cache/pnpm             # writable, and so readable too
sameboard config get permissions.hosts --project demo            # each entry with the level it comes from
sameboard config unset permissions.hosts example.com             # removes that one entry
sameboard config unset permissions.hosts                         # empties your list
```

For these three lists `config set` adds one entry, where for every other option it replaces the value; setting an entry already there says so and adds nothing.
The lists add up: a task gets the built-in list, plus its repository's, its project's and your entries; a repository's list never replaces yours.
A host is a name or `*.name`, optionally with `:port`; a path is absolute or starts with `~/`; anything else is refused with one line.
Refused too: the keychain (`Library/Keychains`), which holds Claude Code's own login, to read or to write; and, to write, what Claude Code keeps unwritable whatever is allowed (`~/.claude`, `~/.claude.json`, `.mcp.json`, a `.claude` settings file or its `skills`, `agents`, `commands` and `hooks`, a repository's `.git/hooks` and `.git/config`).
`sameboard task show` of a confined task lists what was added for it (`Hosts added: example.com (user)`).
The built-in lists, which nothing here removes, are those of the paragraph above: GitHub's hosts and the package registries', and the paths worked out from your `PATH`, SSH, `gh`, and the agents' package cache.
With no SSH agent running, push over SSH and signing fail; start an agent (`ssh-add`), or let confined agents read the key itself with `sameboard config set permissions.read ~/.ssh/id_ed25519` (your choice: an agent can then copy the key).

The known limits of confinement:

- The agent can push, and call `gh`, wherever your GitHub login reaches.
- Inside its worktree it does anything, a force push included: the pull request and its review are the guard.
- Your own Claude Code hooks, and entries in your own `~/.claude/settings.json`, run or apply outside the confinement.
- With no SSH agent running it cannot push over SSH or sign commits.
- No setuid program runs, `ps` among them (sameboard itself no longer needs it).
- pnpm does not work confined yet; cargo, yarn and git over HTTPS with a keychain helper are not tried.
- A machine with only version-manager shims on `PATH` (no install directory) loses its toolchain.
- Confined tasks share the agents' package cache: what one task leaves there, another may install later (npm checks what it takes against the lockfile's hashes).
- Checked on macOS with Claude Code 2.1.323 and 2.1.332, not yet on Linux.

Create test tasks in an empty scratch directory all the same.
Each task's agent output is in `$SAMEBOARD_HOME/logs/task-<id>.log` (default `~/.sameboard/logs`).
`sameboard task create --model <name>` picks the model for that task (`opus`, `sonnet`, a full id: passed to Claude Code as written, not checked); without it the model comes from your [settings](#settings), and without one Claude Code's default.
Every run of a task, including resumes and retries, uses the task's model; `sameboard task show` prints it (`Model: default` when none is set).
`sameboard task edit <task-id> --model <name>` changes it for an open task (Backlog, Ready, Doing, Attention or Failed), and `--default-model` clears it; the task's next run uses it.
An agent already at work is not touched: it finishes its run on the model it started on, and the new one applies when the task resumes or is retried.
A model Claude Code rejects fails the task, and `sameboard task list` shows Claude Code's message.

### Settings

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
- `plan.approval` (for you, a repository or a project): `always`, `when-needed` or `never`, default `when-needed`; whether a `builder`'s or `fixer`'s plan waits for your approval (see [What the agent does on a code task](#what-the-agent-does-on-a-code-task)).
  When a task first starts, `always` adds "The plan needs approval." after its description in its first prompt, `never` adds "The plan is approved in advance.", and `when-needed` adds nothing.
  The repository's value wins, then the project's, then yours; a description that already says either sentence gets nothing added.
  It is read once, at the task's first start (and again by `task retry --fresh`).
- `lead.conversation-limit` (for you or a project, the project's wins): the size in tokens, a whole number from 50000 to 1000000, default 300000, past which a lead's conversation is to be renewed.
  At the end of each run of a lead, sameboard keeps the size of its conversation; when it is over the limit at a wake for its slices, the lead is told once, after the events, to bring its Brief and its `In flight` up to date before the renewal, and a line in its conversation says so.
  The renewal itself comes with a later change: until then nothing is renewed.
- `agents.tasks-per-task` (for you or a project, the project's wins): how many tasks one task's agent may create with `create_task` and `file_triage` together, closed and dropped ones counted, a whole number from 1 to 1000, default 20.
  It is read at each call, so a change reaches an agent already at work; the refusal names the limit in force and this key.
- `agents.max` (for you): how many agents run at the same time, a whole number from 1 to 1000, default 10.
- `keep-awake` (for you): when the Mac is kept awake, `agents` (while agents work, the default), `adapter` (always while on the power adapter), `always` or `off`; an older `on` is read as `agents`.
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
- `permissions.hosts`, `permissions.read`, `permissions.write` (for you, a repository or a project): lists of hosts a confined agent's commands can reach, and paths it can read and write, besides the built-in ones (see **Allowing a host or a path** under [Watching an agent](#watching-an-agent)).
  `set` adds one entry, `unset <key> <entry>` removes one, `unset <key>` empties that level's list; every level's entries add up, read at each run.
- `permissions.mcp-servers` (for you, a repository or a project): a list of your own user-scope MCP servers, by name, that a confined agent gets beside sameboard's (see the confinement section under [Watching an agent](#watching-an-agent)).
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

### Settings in the page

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

### Notifications

You do not have to watch `sameboard ask list`.
The daemon shows a system notification when an agent asks, when a task fails, and when an approval is dismissed, and, if you choose them, when a pull request is merged and when all is quiet.
Its title names the task, `notifications#241 Improving notifications` (the task's project, number and name).
Its message says what happened, then the first line of the question or the reason (cut at 120 characters):

- `Question — <first line>`, `Plan to approve — <first line>` or `Hand-back to check — <first line>` for an ask.
- `Passed on by its lead: plan to approve — <first line>` for an ask its lead passed on to you.
- `Failed — <reason>` for a task that failed.
- `Approval dismissed — <reason>` for an approval that was dismissed.
- `Merged — <owner>/<repo>#<n>` when a task's pull request is seen merged, by sameboard or by hand, once for each pull request (off by default).
- `sameboard — all quiet`, with how many tasks wait for you, when no agent is running and no Ready task can start, once each time that becomes true after an agent has run (off by default; a daemon that starts with nothing to run sends none, and it is judged on two polls in a row, so the moment between one agent ending and the next starting is not quiet).
- `sameboard — 5-hour limit reached`, with the time tasks start again, once when a run reaches a limit of your Claude subscription and sameboard holds every start (below, in "When a limit is reached"); none when the hold ends.
  While a hold acts sameboard is not quiet.
- `sameboard — 5-hour window at 92%`, with the time new tasks start again, once when a window passes its threshold and sameboard holds tasks never started (below, in "Before the limit").
  The same title, with the time tasks start and resume again, once when a window passes the second or third level of `usage.hold-at` (or `usage.hold-at-weekly`), saying whether agents at work were stopped.

On macOS they appear under "Script Editor", and macOS may ask once for permission to show them; on other systems nothing is sent by default.
With a tab of the page open in a browser that allows them, that tab shows them instead of `osascript`, and a click opens the task (below).
Set these where you run `sameboard start`:

- `sameboard config set notify.enabled off` sends nothing (`on`, the default, sends).
- `sameboard config set notify.events ask,failure` chooses which events notify, from `ask`, `failure`, `dismissal`, `merged`, `quiet`, `hold` and `phone`; the default is `ask,failure,dismissal,hold,phone`, and an unknown event is refused.
- `sameboard config set notify.command <program>` runs your program instead, with two arguments: the title and the message.
- Each acts at the next notification, with no restart.
- `SAMEBOARD_NOTIFY=off` and `SAMEBOARD_NOTIFY_CMD=<program>` replace the stored `notify.enabled` and `notify.command` for the daemon that has them, and `sameboard config list` says so; a `SAMEBOARD_NOTIFY` that is neither `on` nor `off` does nothing.

A `notify.command` also finds these variables in its environment:

- `SAMEBOARD_NOTIFY_EVENT`: `ask`, `failure`, `dismissal`, `merged`, `quiet` or `hold`, or `test` for the Settings screen's test notification.
- `SAMEBOARD_NOTIFY_TASK`: the task, `project#number`.
- `SAMEBOARD_NOTIFY_TASK_NAME`: the task's name.
- `SAMEBOARD_NOTIFY_KIND`: `question`, `plan` or `handback` for an ask (an ask passed on by its lead keeps its kind), empty for any other event.
- `SAMEBOARD_NOTIFY_URL`: the task's page, `<page address>/tasks/<id>` (the Attention screen, `<page address>/attention`, for `quiet`), empty when the daemon serves no page.
- For `quiet` the task variables are empty.

The link carries no key: the page keeps its key in the browser once you have opened it with the address `sameboard status` prints.

To get them on a phone, install the [ntfy](https://ntfy.sh) app, subscribe to a topic only you know, and set a script as `notify.command`:

```sh
#!/bin/sh
# $1 is the title, $2 the message; the link comes in the environment.
curl -s -H "Title: $1" -H "Click: $SAMEBOARD_NOTIFY_URL" -d "$2" https://ntfy.sh/your-secret-topic >/dev/null
```

Make it executable and run `sameboard config set notify.command /path/to/ntfy-notify.sh`.
The link is the address the daemon serves the page on, so a tap on the phone reaches the page only where that address is reachable from it.

A notifier that fails never affects a task; the daemon's log says so once.

To see that it works before the first real ask, open Settings and click **Send a test notification** under Notifications.
The running daemon sends one through the notifier a real event uses, with the title `sameboard — test notification`, `SAMEBOARD_NOTIFY_EVENT=test` and `SAMEBOARD_NOTIFY_URL` the Settings screen.
The line beside the button says which notifier was used (your `notify.command` by its path, or `osascript`), or why nothing was sent or what failed (a program that is missing, a non-zero exit); `notify.events` does not filter the test.
With `notify.enabled` off the line says so and nothing is sent.
On macOS the line cannot say whether the banner was shown, only that `osascript` took it: macOS may need to allow notifications from Script Editor.
To try a `notify.command` script by hand from a terminal: `SAMEBOARD_NOTIFY_EVENT=test SAMEBOARD_NOTIFY_TASK= SAMEBOARD_NOTIFY_TASK_NAME= SAMEBOARD_NOTIFY_KIND= SAMEBOARD_NOTIFY_URL=http://127.0.0.1:4747/settings /path/to/script "sameboard — test notification" "This is a test"`.

#### In the browser

An open tab of the page can show the notifications itself, and a click on one brings that tab forward on the task's page (the Attention screen for `quiet`, the Settings screen for a test).
To allow them, open Settings and click **Allow notifications in this browser** under Notifications, then Allow in the browser's prompt; its row, **In this browser**, says whether this browser allows them, blocks them, has not been asked, or cannot show them.
On macOS, System Settings › Notifications must also allow the browser (Google Chrome).
Then, while a tab of the page is open (on any screen, in the background too), each notification is shown by it, with sameboard's icon, the same title and message, and no `osascript` banner beside it.
A later notification of the same task replaces the earlier one, and with several tabs open only one of them shows it.
A `notify.command` still runs for every event, whether a tab showed it or not.
With no tab open, `osascript` shows it as before, without a click target.
A tab closed stops counting as soon as the daemon sees its connection close, so the next notification goes to `osascript` at once.
A permission withdrawn makes the tab drop its connection as soon as the browser tells the page, and it asks for nothing more until it is allowed again; should the browser not tell it, the tab stops at its next request (within 25 seconds), and until then each notification goes to `osascript` 5 seconds late.
A tab says it showed a notification only when the browser fires the notification's `show` event; on its `error` event, or with no `show` in time, it says nothing.
A tab that was given a notification but did not say within about 5 seconds that it showed it (asleep, frozen, or the browser not confirming it) counts as silent: `osascript` then shows it, that much later, and the tab does not show it afterwards.
A tab that showed one but whose word of it was lost on the way leaves `osascript` to show it as well: two banners, rare.
A tab shows nothing older than its opening or its reconnection.
The test's line then says `Shown by an open tab of this page: the browser confirmed it, so osascript was not used.`, or, when a tab was connected but the browser did not confirm it, that it did not and what to check, and that `osascript` was used instead.
Under the browser's permission, a second line says whether this browser is listening to sameboard: this tab is connected and shows the notifications, another tab of this browser does, or why none does (notifications not allowed, no page key, the request to sameboard failing with its status).
The line is green when something was sent (a command that exited with 0, a tab that showed it, or `osascript` that exited with 0), and red when nothing was.
Tested with Chrome and Chromium; other browsers may differ.

#### When nothing appears

- The browser's permission: Settings › Notifications, the row **In this browser** says `allowed`; if blocked, allow notifications for the page in the browser's site settings.
- The listening line under it says `Listening`; if it names no page key, open the address `sameboard status` prints; if the request fails, check that the daemon runs (`sameboard status`).
- macOS's permission for that browser: System Settings › Notifications › Google Chrome (or your browser) must allow notifications, with a banner or alert style.
- Focus: a Focus mode (Do Not Disturb) hides every banner, the browser's and Script Editor's alike.
- The browser confirms a notification once it has handed it to macOS, not once macOS showed it: if macOS does not allow the browser, the test's line still says the tab showed it, and nothing appears, which is why the line names these checks.

### Your phone, through Telegram

sameboard can reach your phone through a Telegram bot of your own (ADR 0017).
Each ask that waits for you arrives on the phone at once, whole, beside today's notification, and you answer it there with text or, for a plan or a hand-back, a button.

What passes through Telegram: the bot's chat is a cloud chat, encrypted between each device and Telegram's servers and stored on them, readable by Telegram, not end-to-end encrypted.
The whole text of each ask sent, its choices, the names of its task and project, the titles of its docs and the text of each doc you read on the phone pass through and are stored on Telegram's servers, as do your answers and the pairing code.
Attachments, the page's key or address, your settings and the bot's token are never sent.

To set it up:

1. On the phone, in Telegram, open @BotFather, send `/newbot`, give it a name and a username ending in `bot`, and copy the token it answers with.
2. Open the bot's chat from BotFather's link (`t.me/<username>`) and tap **Start**; the bot answers nothing until the chat is paired.
3. On the Mac, with the daemon running (`sameboard start`), run `sameboard phone pair` and paste the token when it asks (nothing is shown as you paste).
   It checks the token with Telegram, keeps it as `telegram.token` in sameboard's home, readable by you only, and prints the bot's name and a 6-digit code, valid 10 minutes, used once.
4. Send the code to the bot from the phone (spaces are ignored).
   The bot answers `Paired with sameboard on this Mac. Asks that wait for you will arrive here. Reply to an ask to answer it; /asks shows the open ones, /help says the rest.` and the command says which chat it paired.
5. `sameboard phone test` sends a test message to the phone.

The commands:

- `sameboard phone pair` needs the daemon, which alone reads what the phone sends; with none running it says so and asks nothing.
  Ctrl-C stops the wait and leaves the code valid.
  A wrong code sent to the bot gets no answer on Telegram: the waiting command says it, with the attempts left, and 5 wrong codes void the code.
  Run again while a phone is paired, it pairs the chat that sends the new code and tells the old one it is no longer paired.
- `sameboard phone status` says whether a bot is set up, which chat is paired and since when, the last code's state, and whether Telegram refused the token; it never prints the token.
- The page's Status screen shows the same lines in its Phone row, on a warning colour while the token is refused, another program reads the bot's updates, or the chat refuses the asks.
  It also says since when another program reads the bot's updates, and since when Telegram refuses the asks sent to the paired chat, while either lasts (task 359).
- `sameboard phone test` sends `sameboard: test message. Asks that wait for you arrive in this chat.` to the paired chat.
- `sameboard phone remove` tells the paired chat, removes the buttons of the asks sent to it and its command list, then forgets the token and the pairing, all within 5 seconds; the daemon stops calling Telegram within about a second.

What arrives on the phone:

- Each ask that waits for you, as one message or, when it is long, several marked `(1/3)`: the task (`project#n name`), the kind of ask, the whole question, each decision with its options and the recommended one marked ★, how many files are attached (the files stay on the Mac), the names of the task's docs, and a hand-back's pull request links.
- An ask that is with its task's lead is not sent, nor is a lead's own waiting; one the lead passes on is sent, saying so and giving the lead's recommendation.
- Asks already open when you pair are not sent by themselves: `/asks` lists them, and a tap on one's button sends it.
- An ask answered at the desk (the page or the CLI), taken back by its lead or no longer waiting for you is marked so on the phone and its buttons removed; the answer's text is not sent.
- `/asks` answers with a short list: one line per ask waiting for you (`project#n name`, its kind, the first line of its question, the line cut), oldest first, and one button per ask, or says `No ask waits for you.`
  Nothing is sent in full by `/asks` itself, and a list answers no ask.
  Tap an ask's button to have that ask sent again in full, with its buttons: its older copy, if any, loses its buttons and says `↓ Sent again below.`, and the other asks' messages stay as they are.
  A long list comes as several messages marked `(1/2)`, at most 50 buttons each; if Telegram refuses one the bot says `The list could not be shown whole: send /asks again.`
  The line is sent once and never retried: if Telegram is slowing the bot down the line may not arrive either, and only `daemon.log` says so.
  A list's buttons stop working when the chat is paired again (`This button is out of date.`); after `sameboard phone remove` the bot ignores them.
  A button of an ask that no longer waits for you says so and sends nothing.
- `/help`, `/start` and any other bot command from the paired chat get the help text.
- `sameboard config set phone.asks off` stops it for everything, `--project <name>` for that project alone; `sameboard phone status` says when it is off.
  Only `phone.asks` governs the phone: with `notify.enabled` off or `ask` out of `notify.events` the ask still arrives there, and `notify.command` runs as before.
- Telegram unreachable never delays a task or its other notifications: the ask is sent once Telegram answers again, if it still waits for you.
  An ask is sent once; only if the daemon is killed between Telegram's answer to one message and sameboard's record of it can that one message arrive twice.

How to answer, from the paired chat:

- Reply to an ask's message (any part of a long one) with text: it answers that ask, as typing the answer on the page does, and its agent resumes.
  The bot confirms (`Sent to sameboard#312. Its agent resumes.`) and the ask's message is marked `✔️ Answered from this phone.`
  A reply that is only a bot command (`/asks`) is that command; any other reply, one that begins with `/` included, is an answer.
- Tap **✅ Approve** under a plan or a hand-back: it sends `Approved.`, as the page's Approve does.
  It does not approve a pull request to merge.
- Write a text that replies to nothing: with exactly one ask sent to the phone and waiting, it answers that ask (`Sent to sameboard#312 (the only ask open).`); with several, the bot keeps your text for 10 minutes and offers a button per ask, and a tap sends it there; with none, it says `No ask waits for you.`
  Only the latest text is kept, and a button belongs to the text it was offered for.
- An ask already answered (at the desk, or from the phone), taken back by its lead, or whose task is closed refuses the answer and says why; nothing reaches the task.
- An answer sent while the daemon was stopped is read when it starts again, if Telegram still holds it (24 hours) and the ask still waits.
- A photo, a file or a voice message is refused: `Only text answers an ask here: files stay on the Mac.`
- An ask with decisions shows a button per option, `1.1 <label>`, one row per decision; it has no Approve, as on the page.
  With one decision, a tap on an option answers at once.
  With several, a tap picks an option (a second tap on it unpicks it), the message shows `Picked: 1 → <label> · 2 → none yet` and the picked button `● 1.1 <label>`, and nothing reaches the task until you tap **📨 Send**.
  Send with no option picked is refused with the page's own words; a decision left unpicked is allowed only with a comment.
- **💬 Add a comment** opens a reply to the bot's prompt (`Your comment for sameboard#323 (sent with the picks when you tap Send):`); your reply is kept, shown on the ask's message as `Comment: …`, and sent with the picks (with a single decision, add it before tapping the option).
  A new comment replaces the earlier one.
- **★ All recommended**, shown when every decision recommends an option, sends the recommended ones at once, with the comment if you added one.
- The task receives the same text the page composes for the same picks and comment.
- What you picked and your comment are kept by sameboard until you send them, across a restart of the daemon.
- A reply to the ask's message while picks or a comment are staged answers it in words, and what was staged is dropped: the bot says `Answered in words: the picks were not sent.` (or that the comment was not sent).
- A tap on an option of an ask already answered, taken back by its lead or whose task is closed is refused, saying why.
- A 6-digit text is a pairing attempt while a code is pending, unless it replies to an ask's message.
  A reply to a comment prompt is that comment, 6 digits or a text beginning with `/` included; only a reply that is one bot command alone stays the command, and one to the prompt of an ask that no longer waits is refused.
- If the daemon stops right after taking an answer, the ask's message may keep its buttons (Approve, or its options); a tap on one is refused as already answered.
- If the daemon stops right after a tap on an option, the message is shown again with what is picked when it starts.
- Under an ask, a **📄 title** button per doc of its task (no cap, two to a row, after the ask's own buttons, the title cut at 40 characters: two long titles can look alike).
  A tap sends the doc's title and its first part, in parts of at most 3 800 characters, `📄 Plan (1/5)`; each part but the last has **More ▸ 2/5**, which sends the next part of the doc as it is then.
  If the doc was written since part 1, the part says `(the doc changed since part 1)`; a part the doc no longer has is said so; a doc removed, or no longer the task's, says `This doc was removed.`
  Only the docs of the asking task can be read: no project doc, no other task's doc, and no command for it.
  Reading changes nothing: no entry in the task's conversation, the ask stays open, and sameboard stores nothing about where you were in a doc.
  A doc can be read until the ask is answered, at the desk or on the phone, or leaves your queue, even before its message is marked; the buttons of its parts stay on the phone, and a tap on one says the ask no longer waits.
  The text of each doc you read passes through Telegram and is stored on its servers, as the asks do.
  A reply to a doc's part, like a reply to any message that is not an ask, is a plain text: with exactly one ask waiting it answers that ask.
  A doc is read only by its button: there is no command for it, and a doc's title typed as a message is a plain text like any other, so with exactly one ask waiting it answers that ask.
  A doc added after an ask was sent has no button until its message is shown again (a pick, or a tap on its button in the `/asks` list); a doc removed keeps its button, which says so.
  If Telegram refuses an ask's keyboard with the doc buttons (its limit on a very large keyboard is not known, and not verified against the real Telegram), the ask is sent or edited once more without them and says `The docs' buttons could not be shown: read them on the Mac.`
  Any refused request but a message not modified is tried that way, as the refusal's reason is not known.
  A part whose send fails after its tap's toast does not arrive; tap again.

Only the paired chat is listened to: any other chat gets no answer to anything, the right code while it is pending apart, and a group never pairs.
With no token kept, the daemon makes no call to Telegram at all.
When Telegram refuses the token (revoked in BotFather with `/revoke`), the daemon stops polling and sending, says so once in `daemon.log`, notifies the event `phone` once, and `sameboard phone status` says it: run `sameboard phone remove`, then `sameboard phone pair` with a new token.
The daemon checks a refused token again with `getMe` every 5 minutes: when Telegram accepts it again, the phone works again by itself, and the event `phone` notifies that too.
A 401 or 404 that is not Telegram's own answer (a proxy's or a network's sign-in page) is an outage, retried, never a refused token.
When another program reads the bot's updates (Telegram answers 409: a second sameboard daemon, or another client of the bot's token) for 10 minutes, the event `phone` notifies once and `sameboard phone status` says since when; once no 409 has come for 10 minutes, the event `phone` notifies that it works again.
When Telegram refuses the asks sent to the paired chat (the chat blocked the bot, or is gone) for 10 minutes with none accepted, the event `phone` notifies once and `sameboard phone status` says since when, until one is accepted again (notified too) or a chat is paired again.
The token appears in no log, not in `daemon.json`, not in the settings and in no answer of the page.

### Keeping the Mac awake

The setting `keep-awake` chooses when the daemon keeps the Mac from going to sleep by itself:

- `agents` (the default): while at least one agent is working (it runs `caffeinate -i -w <daemon pid>`); with no agent working, the Mac sleeps as usual.
- `adapter`: always, for as long as the daemon runs, while the Mac is on the power adapter (`caffeinate -s -w <daemon pid>`); on battery the Mac sleeps as usual.
  Choose it to keep the phone's bot answering with the lid open and the display off.
- `always`: always, for as long as the daemon runs, on the adapter or on battery (`caffeinate -i -w <daemon pid>`).
- `off`: never.

Only sleep by itself is prevented: the display can still go dark, the screen can be locked, and a sleep you ask for (closing the lid, the Apple menu) still happens.
It ends with the daemon, however the daemon ends.
`sameboard status` and the Status screen say whether it is on and why: for how many agents, always on the power adapter, or always.
`pmset -g assertions` lists sameboard's `caffeinate` while it holds.
Set where you run `sameboard start`:

- `sameboard config set keep-awake adapter` (or `agents`, `always`, `off`) acts with no restart; `on`, as before, is `agents`.
- `SAMEBOARD_KEEP_AWAKE=off` turns it off in the daemon started with it, whatever is stored; it takes the other values too.

Where there is no `caffeinate` (not macOS), nothing changes except that `sameboard status` says the Mac is not being kept awake.

### What the agent does on a code task

An agent working in a worktree follows one routine:

1. It reads the repository's `CLAUDE.md` (or `README.md`) and follows it; where that is stricter than the routine, it wins.
2. Before changing any file, it writes a plan as a doc of the task titled `Plan` (what it will change, how it will test it, what it is unsure about): `sameboard task show <task-id>` lists the doc, `sameboard doc show <doc-id>` prints it.
   It asks for your approval, in a few lines naming the doc, only when the plan calls for it:
   - it has an open question, or a choice between options (a library, a storage format, a boundary, a name);
   - it adds a schema step or changes stored data;
   - it adds a dependency, a component or a tool;
   - it changes the map in `ARCHITECTURE.md` or reverses a recorded decision;
   - it adds, renames or removes something you type or see by name (a command, an option, a route, a tool);
   - it deletes or migrates anything;
   - the repository's own rules ask for approval;
   - the agent is not confident the plan fits the task as written.

   Otherwise it goes ahead without asking.
   The task description decides for it when you want: write "the plan needs approval" to always be asked, or "the plan is approved in advance" to never be asked.
   The setting `plan.approval` says the same for every task of a repository, a project or yours (see [Settings](#settings)).
   The plan is written either way.
3. Once the plan is approved, or needs no approval, it makes the change with tests on the task's branch and runs the repository's checks.
4. It commits, pushes the branch, opens a pull request with `gh pr create` and registers it on the task.
   With no remote, it skips the push and the pull request and says so.
5. It reports through `ask`: what it did, the pull request link, how to check it by hand.
   When it went ahead without your approval of the plan, one line says so and names the `Plan` doc.

If your answer asks for changes, it makes them on the same branch and reports again.
It never merges the pull request; that is yours.

### What the agent does on an investigator task

An `investigator` task's agent follows a routine of its own:

1. It reads the repository's `CLAUDE.md` (or `README.md`).
2. It restates the question and what would answer it.
3. It investigates: reads, runs the code, the tests and scripts, and notes how each fact was found (the command, the file and line).
   It does not commit, push or open a pull request.
   If answering needs a change to the code (a prototype, an instrumented build), it says so and asks.
4. It writes the doc `Findings` on the task: the answer, the evidence, what is not known, a recommendation, and proposed follow-up tasks, each with a title, a type, what it depends on and two lines.
5. When it proposes tasks, it asks you with a plan.
   Approve, or say which to strike out or change: it then creates the approved ones in the Backlog with `create_task` (`sameboard task list` marks them `(from default#<n>)`).
6. It hands back, naming `Findings` and the tasks it created.
   Close the task when you are done with it: its worktree goes with it.

### What the agent does on a designer task

A `designer` task's agent follows a routine of its own, in the same place as an investigator (a worktree with no branch, or the task's directory), changing no code:

1. It reads the repository's `CLAUDE.md` (or `README.md`).
2. It grounds the design: the project's docs (the decisions already taken, the roadmap), then the code it touches, and states what exists and what constrains it.
   If the design needs facts nobody has yet, it does not guess: it records what is known and proposes one `investigator` as its only slice.
3. It lists the decisions in the order they constrain each other, marking the critical ones (yours) and the minor ones (it settles them and reports them).
4. It asks the critical ones in rounds, a few at a time, as decisions with at most three options, each saying what it costs, one recommended.
   `sameboard task tell <n> --recommended` takes its recommendations.
   It never asks about slices before the decisions.
5. It writes the doc `Decision` on the task: the context, the decisions numbered with why, what was rejected, the consequences, and the smaller points it settled.
6. It cuts the slices (one task and one pull request each, with a type, what it depends on, what it adds and what you can do after it, and a diagram of their order) and asks you with a plan.
7. Once you approve, it creates them in the Backlog with their types and dependencies; each task's description points to the doc `Decision` and carries the decisions proposed for its plan and a "Test it yourself" section.
8. It hands back, naming the doc and the tasks.
   The doc stays on the task: answer `Put it among the project's docs as ADR NNNN` and it writes it there, in the folder `adr`.

### What the agent does on a lead task

A `lead` task's agent scopes a feature with you, in the same place as a designer, changing no code.
It records everything in a doc `Brief` on the task, in this order: `Outcome`, `Context`, `Boundaries`, `Decisions`, `Slices`, `Contracts`, `Delegation`, `Unknowns and assumptions`.
It adds a note to the task at each step it reaches and for each slice it releases.

1. It reads the repository's `CLAUDE.md` (or `README.md`).
2. It grounds the feature as a designer does; facts nobody has yet become its unknowns (step 8).
3. It restates the outcome, with the one demonstration that shows the feature done ("Reached when: you have …"), proposes the boundaries (what is in, what is out, what must not change), and asks you to confirm both in one ask.
4. It lists the decisions and asks the critical ones in rounds, as a designer does, then records each with why and what was rejected.
5. It cuts the slices, each with a type, a model and what it depends on.
6. It writes a contract per slice: acceptance criteria, "Test it yourself", out of scope, and the decisions its plan would need your approval for (a schema step, a dependency, a name you type or see, …), left open until step 9.
   Each acceptance criterion names the evidence that proves it: a test by name, a command and what it prints, or a picture of a named screen and state.
7. It writes a standard delegation, what it may answer in your place, which you confirm or correct when it reads the Brief back; whatever is agreed, it never approves a pull request, closes a slice, widens the scope or reverses a recorded decision.
8. It lists the unknowns; a blocking one becomes an `investigator` slice that runs first, the slices it blocks depending on it.
9. It rehearses: under each contract, the questions that slice's agent is expected to ask, answered from the Brief.
   The contracts' open plan decisions and the questions the Brief cannot answer come to you together, in one ask, naming each slice in a line, and none when nothing is left.
   Then it asks you to approve the Brief (a plan).
   With one round of decisions, that is at most 4 stops before the first slice.
10. Once you approve, it creates the slices, each description being its contract and naming the doc `Brief`, and makes Ready those that depend on nothing.
11. It waits for its slices, on an ask of kind `waiting` that is never in your queue, and sameboard wakes it when a slice's agent asks, or a slice is merged, fails, or is closed or dropped by you.
    Only what it must act on wakes it: an ask still with it, a failure not yet retried, a merge, close or drop that leaves a slice to release or to rethink, or its last slice ending; the rest is told at its next wake.
12. It answers each ask, or passes it on to you, with one note per answer saying what it rests on, then waits again.
13. After a merge it reads what was merged, revises the contracts of the slices that depend on it, and releases those whose dependencies are all Done.
    A revision that changes what was agreed comes to you first, as a plan.
14. It reports a failed slice to you, and asks what to do with the slices that depend on one you dropped.
15. It hands back once every slice is Done, or earlier when you ask it to.

### A lead answers its slices first

A task created by a lead is its slice.
When a slice's agent asks, whatever the kind, the ask goes to the lead first: it is not in `sameboard ask list`, not on the Attention screen, not in the `attention` count of `sameboard status`, and you are not notified.

```
sameboard task list              # default#9  attention  Add the flag  (from default#8)  (with its lead default#8)
                              # default#8  attention  [🧑‍✈️ lead] JSON output  (waiting for its slices)
sameboard ask list               # No open asks.
sameboard status                 # … with lead 1, leading 1
sameboard task show 9            # With its lead: default#8 …; later: Answered by lead default#8: …
sameboard task show 8            # Waiting for its slices; one note per answer, saying what it rests on
```

The lead reads the slice and its Brief, then:

- a `question`: it answers from the Brief, citing the line, or on its own judgement when the choice stays inside the slice and is cheap to undo; otherwise it passes it on.
- a `plan`: it approves a plan that fits the slice's contract, and passes on one that holds something the contract did not foresee.
- a `handback`: it checks each acceptance criterion against the pull request; it sends the work back to the slice's agent when one is unmet or unproved, and otherwise passes it on with what it checked.
  It checks by reading what the slice gives, never building or running the slice's work, and says so when it passes the work on.

An answer of the lead's shows as `Answered by lead default#8` in `sameboard task show` and `sameboard ask show`, and the slice's agent is told it is its lead's answer, not yours.
An ask passed on is in your queue from then, and you are notified then: `sameboard ask list`, `ask show` and `task show` print `Passed on by lead default#8, who recommends:` and its recommendation above the question.
You answer the slice directly, as any task (`sameboard task tell 9 …`), and the lead is told your answer the next time it is woken.

- You can always answer a slice yourself, even while its ask is with its lead: the lead's later answer is refused, and it is told yours.
- A lead that failed, is paused, hands back, or is closed, cannot answer: its slices' asks are in your queue at once.
- While a lead waits for you on a question or a plan of its own, its slices' asks stay with it, out of your queue, and it is told them when it next waits.
- A slice whose pull request you approved, and which waits to merge, is not its lead's: when the merge queue sends it to resolve a conflict and it hands back again, the lead is not woken and your approval stays.
- A message to a lead that waits (`sameboard task tell 8 …`) answers its `waiting` ask and resumes it.
- The lead never approves a pull request and never closes a slice.
- It releases the slices that depend on others itself, after the merge that unblocks them (below).

On the page (task 139):

- The board draws a slice whose ask is with its lead in a lane of its own, **With lead**, between Doing and Merging in In flight, shown only when it has a card; the card says `with its lead default#8`, a link to the lead.
  When the lead answers, the card goes back to Ready or Doing; when it passes the ask on, the card moves to Attention and the Attention count goes up, without a reload.
- A lead that waits for its slices is drawn in Doing, its card saying `leading: 2 of 5 slices done` (Dropped slices left out of the count).
- Every slice's card says `slice of default#8`, whatever its lane.
- On a slice's page, an answer of the lead's is headed `Answered by lead default#8`, with the lead's icon in its colour, never `You`.
- While a slice's ask is with its lead, its panel says `With its lead default#8, not with you`, and the message box's hint says `Answers the slice in its lead's place`.
- An ask passed on shows `Recommendation of lead default#8` and the recommendation above the question, in the panel, in the conversation and on the Attention screen.
- A lead's page lists its slices under **Slices**, each a row with its state's icon and name and the chips `with its lead`, `merging` or `held` when so; the section's count says `2/5` (`2 of 5 done` to a screen reader), and the list follows the slices as they move.
- A lead that waits for its slices shows as Doing on its page too, with a panel headed `Waits for its slices: nothing is asked of you`; its message box has no Approve, and its hint says `Resumes the lead with your message`.

### A lead follows its slices to the end

From your approval of the Brief to its hand-back, you answer what the lead passes on and approve pull requests; the lead does the rest.
Sameboard wakes the waiting lead when a slice is merged (closed Done by its pull request), fails, or is closed or dropped by you, as it does when a slice asks.
What happens while the lead is at work, paused or waiting on you is kept, and told at its next wait.

```
sameboard task show 8            # notes: Merge read: default#9 …; Contract of default#10 revised: …; Released default#10
sameboard task list              # default#10  ready  Second slice  (from default#8)
sameboard ask list               # default#8  handback  Built: … (once every slice is Done)
```

- After a merge, the lead brings its worktree to the tip of the default branch, reads what was merged, revises the contracts of the slices that depend on it (`edit_task`, possible because they have not started) and the Brief, with one note per contract revised.
- A revision that changes an acceptance criterion, the scope, a decision or the list of slices is asked of you as a plan on the lead's task, and nothing is released before your answer; a change of detail is a note.
- Then it makes Ready each slice whose dependencies are all Done, with one note per slice: a slice is never Ready before the lead's run, whatever its dependencies.
- A failed slice is reported to you by an ask on the lead's task, with what the lead read in its conversation; the lead does not retry it.
- A slice you drop makes the lead ask what to do with the slices that depend on it.
- A slice you close as Done is treated as a merge.
- The lead cannot wait again while a merge, a failure or a drop it was told of still needs it (a slice unblocked and not released, a slice still Failed, a slice depending on a dropped one) and it has not asked you since.
- If you edit or release a slice behind its back, the lead is told nothing: it reads each slice's state before revising or releasing it.
- If you close the lead, its open slices are untouched, and their asks come to you.
- Once every slice is Done, the lead hands back with what was built, the Brief's "reached when", and each slice's criteria with their evidence; you close it.

### Merging closes the task

Merge the pull request on GitHub and the task closes as Done, within about a minute: the daemon logs `Task 4: done — pull request merged (<url>)` and removes the worktree as for any closed task.
There is no need to run `sameboard task close`, which stays for work without a pull request, and for dropping a task.

- The daemon asks GitHub about each registered pull request about once a minute, and once when it starts, so a merge made while it was stopped is seen at the next `sameboard start`.
- A task closes only when no agent is working on it.
  If you merge while the agent is still running, the task closes when the agent stops.
- With several pull requests on one task, it closes when at least one is merged and none is still open.
  A pull request closed without merging never closes the task by itself.
- The task closes even if its last question is unanswered: merging is the answer.
- If `gh` is missing, not logged in, or fails, the daemon says so once (`Pull requests are not being checked: …`) and keeps trying; no task fails because of it.
  `sameboard task close` still works.

When a check fails on a registered pull request (a failed or timed-out GitHub Actions job, or a failed commit status), the daemon sends the agent back to work, within about a minute and without you: it answers the agent's open ask itself, and the agent resumes with that answer.
The daemon logs `Task 4: CI failed on <url> (ci, e2e), agent nudged (1 of 3, ask 4-2)`, and the answer shows wherever answers show (`sameboard ask show`, `sameboard task show`, the task's page).
Its first line says who wrote it:

```
Automatic (sameboard), not written by the developer: CI failed on <url> at commit 1a2b3c4.

Failed checks:
- ci: <link to the job>
```

The answer tells the agent to read the failed jobs' logs with its tool `check_log`.
The daemon, not the agent, then fetches them with `gh run view --job <id> --log-failed`: a confined agent cannot reach the host GitHub serves logs from, and this works the same at full permissions.
Each log is cut to its last 200 lines, at most 20 000 characters, with a first line saying how much was left out.
A log that cannot be fetched (no `gh`, logged out, the run's logs expired, a commit status rather than a GitHub Actions job) is one line saying why, with the check's link.
The agent calls the same tool when it watches its own checks before handing back.
Nothing is written to the repository or the worktree: the log is only in the tool's answer.

- One failed check is enough, even while others still run; cancelled and skipped checks do not count.
- Only a task waiting in Attention is nudged.
  If CI fails while the agent is still working, the nudge comes once it has handed back.
  The ask it answered leaves the Attention queue; the agent asks again when it has pushed a fix.
- A commit is nudged about once, and a pull request three times at most.
  After that the daemon says `CI still failing on <url> …, not nudged again (3 of 3)` and the agent's last ask waits for you.
  Re-running a failed job on the same commit nudges nobody.
- If you were answering the same ask at that moment, your answer is refused as already answered; the next ask is yours.

A pull request that has merge conflicts with its base is not sent back for them, unless it is approved and at the head of its merge queue (The merge queue, below).
If a check also failed on it, the CI nudge goes out as above, about the failed checks alone.

With `review.conflicts` on (`sameboard config set review.conflicts on`, or with `--repo <owner/repo>` for one repository; off by default), a pull request that is not approved and conflicts with its base sends its agent back too.
- The answer tells the agent to merge the base branch in, resolve the conflicts, run the checks, push and hand back.
- Only a task waiting in Attention is sent back, as with the CI nudge, and a head commit once: a new head that conflicts again (the base moved) is sent again.
- The CI nudge goes first: a conflict is sent at a round where no CI nudge is.
- An approved pull request is left to the merge queue, which resolves the head of the queue's conflicts (The merge queue, below).
- A human task is never sent back, and neither is a pull request of a repository whose `merge.method` is `rebase`: the daemon says so once.

### Checks at a hand-back

With `review.handback-checks` on (`sameboard config set review.handback-checks on`, or with `--repo <owner/repo>` for one repository; off by default), an agent's hand-back is checked by sameboard before it is recorded, so that you or a lead need not send it back for what a program can see.
- For each open pull request of the task that is not approved yet, the daemon reads its head and its base with `gh` (one limit of 10 seconds for all of them).
- If the head does not contain the base branch's tip, the hand-back is refused with the commit it lacks, and the agent merges the base in, runs its checks and hands back again.
  A repository whose `merge.method` is `rebase` is not checked for this.
- If the hand-back's text does not name the head commit (7 or more characters of it, or all), it is refused with the head's short name.
- A hand-back with `impossible`, a task with no pull request, an approved pull request, a failing or slow `gh`, and a pull request not open are never refused by this check.

### Comments on a pull request

With `review.comments` on (the default; `sameboard config set review.comments off`, or with `--repo <owner/repo>` for one repository, to review by hand), the comments you leave on GitHub on the lines of a task's pull request, or on a whole file, reach its agent without you copying them.
- At each round of the check, the daemon reads the pull request's review threads with `gh api graphql` and records each comment in the store.
- Once no new comment has appeared on the pull request for 2 minutes, it answers the task's open ask itself with all the new ones, as the CI nudge does, and the agent resumes.
  The answer starts with `Automatic (sameboard), not written by the developer:` and gives, for each thread with a new comment, its file and line (or that it is on the whole file), and each comment's author and text, the thread's earlier ones too.
- A comment is sent once: neither later rounds nor a restart send it again, and editing it sends nothing.
- Comments that come while the agent works, or while the task is paused, wait for its next ask.
- The comments already there the first time the daemon reads a pull request's comments are never sent: nor those of a review made while the setting was off.
- Not sent: a comment in a thread resolved on GitHub, a review you have started and not submitted (sent once you submit it), a comment in the pull request's conversation, and a review's summary.
- Not sent either: a comment by someone who is not the repository's owner, a member of the organisation owning it, or a collaborator invited to it (GitHub's author association, read with the comment), so that on a public repository a stranger cannot give your agents instructions.
  Such a comment is recorded and wakes nothing, and the task's conversation (`task show`, the task page) says it was held back: its number, author, association, file and line, never its text.
  In a thread sent for a newer comment, it stands as one line, `(a comment held back by sameboard: its author cannot write to this repository)`, with neither its author, its text nor its number, and `reply_comment` refuses it.
  A contributor whose earlier pull requests were merged, a first-time contributor and most review bots are held back too.
- Sending comments withdraws the task's approval, as a message does.
  When a check failed too at the same round, the comments go first and the CI nudge comes at the agent's next ask.
- The daemon logs `Task 4: 2 comments on <url> sent to its agent (ask 4-3)`.
  If `gh` fails for a pull request, it says `Comments on <owner>/<repo>#<n> are not being read: …` once for that pull request, and keeps checking it.
- The answer asks the agent to assess each new comment first, change the code and push where a comment is relevant and asks for a change, reply to every comment, addressed or not, and then hand back naming, comment by comment, what it did.
- The agent replies with its tool `reply_comment` (the comment's number, which the answer gives, and one or two sentences).
  The daemon posts the reply in the comment's thread on GitHub, under your login, with a blank line and the line `🤖 AI generated` under it.
  It refuses an empty reply, one over 500 characters (the footer apart), and a comment it did not send to that task; when GitHub refuses the post, the agent is told GitHub's message.
- A reply posted that way is never sent back to the agent; a comment you add later in the thread is, with the thread's earlier comments, sameboard's reply shown as `sameboard, your reply`.

Sameboard reads the pull request's state, head commit, base branch, checks and mergeability.
Sameboard also reads its comments on lines and files when `review.comments` is on.
The one thing it writes to GitHub is the merge of a pull request you approved, at the commit you approved (The merge queue, below).
It also posts the replies its agents write with `reply_comment` in the threads of comments on lines and files (above).
It never pushes, opens, closes, resolves a thread, comments otherwise or re-runs anything, and deletes no branch.

### Approving a pull request

When you have reviewed a task's pull request, approve it in sameboard: the task then stops waiting for you.
The daemon then merges it for you, at the commit you approved, once it is green (The merge queue, below).

```
sameboard task approve 4            # Approved acme/widgets#12 at 1a2b3c4.
sameboard task approve 4 --pr 12    # which one, when the task has several open pull requests
sameboard task unapprove 4          # Approval of acme/widgets#12 withdrawn.
```

- What you approve is one commit: the head the daemon last saw on GitHub, which it records with the base branch on every check, about once a minute.
  The command prints its short hash and the page's toggle names it (**Approve** beside the pull request, whose line says `Open, head 1a2b3c4`), so you can compare it with what you reviewed.
- On the page, one click on **Approve** approves.
  The green pill **Approved** (it reads **Withdraw** under the pointer or the keyboard) opens a confirmation under the pull request.
  It asks "Withdraw your approval of acme/fruit#8?" and says that the task comes back to you and its agent may push again.
  **Yes, withdraw** takes the approval back; **Keep it**, which has the focus, and Escape close the confirmation and leave it.
- It is refused, with the reason, when no head is known yet (the daemon has not asked GitHub since the pull request was registered), when the pull request is not open, and while the task's agent is working, since it may be about to push.
- The approval belongs to the pull request, and the task keeps its state.
  A task in Attention on a hand-back, or paused, whose open pull requests are all approved no longer waits for you: it is left out of `sameboard ask list`, of the Attention screen and its count, and `sameboard status` counts it as `approved`, not `attention`.
  Its card is in the board's Merging lane, not in Needs you, marked **✓ Approved**, and its page and `sameboard task show` say Approved.
  A task waiting on a question or a plan stays listed, whatever is approved.
- Telling the task anything withdraws the approval, since the agent may push: the reply says so (`Approval of acme/widgets#12 withdrawn.`), and the page's message box warns before you send.
- The daemon dismisses the approval when the head is no longer the commit you approved, or when the pull request was closed without merging.
  It adds a line to the task's conversation, `Approval dismissed: the head of acme/widgets#12 moved from 1a2b3c4, the commit approved, to 5d6e7f8`, and sends the notification `sameboard — task 4: approval dismissed`.
  The task is back among what waits for you, with that reason shown above its open hand-back in `sameboard ask list`, on the Attention screen and on its page, until you approve again or answer.
  No agent runs for a dismissal.
- Approving, withdrawing and dismissing each leave a line in the task's conversation, which is the approval's history.
- Everything is stored: a restart of the daemon changes none of it.

### The merge queue

The daemon merges an approved pull request itself, as a merge commit, and its task closes as Done as for any merge (ADR 0009).
A repository can ask for squash or rebase instead, with `sameboard config set merge.method squash --repo owner/repo` (below).

```
sameboard task approve 4 ; sameboard task approve 5
tail -f ~/.sameboard/daemon.log
# Task 4: merged acme/widgets#12 at 1a2b3c4, the commit approved
# Task 4: done — pull request merged (https://github.com/acme/widgets/pull/12)
# Task 5: merged acme/widgets#13 at 5d6e7f8, the commit approved
```

- There is one queue per repository and base branch, oldest approval first: you set the order by the order you approve in.
  An approval given again after a dismissal or a withdrawal is a new one and goes to the back.
  Two repositories, or two base branches, merge independently.
- Only the pull request at the head of its queue is merged, one per queue on each check of the pull requests (about once a minute).
- It is merged when GitHub says it can be and every check on the approved commit has finished with none failed.
  The call is `gh pr merge <url> --merge --match-head-commit <the commit approved>`: GitHub refuses it if the head is any other commit.
- `merge.method` of the pull request's repository, `merge` (the default), `squash` or `rebase`, replaces `--merge` in that call; it is read each time, so a change acts with no restart.
  Squashed or rebased, the commit on the base branch is not the approved one, though its content is, and a resolution's merge commit does not stay in its history.
  The line in the conversation then says how: `Merged acme/widgets#12 by squash at 1a2b3c4, the commit approved`.
  A method the repository forbids on GitHub is a refused merge, as below.
- In a `rebase` repository a conflict at the head of the queue is not resolved, since GitHub cannot rebase a resolution's merge commit: the approval is dismissed at once, with no agent run, `… and its repository merges by rebase, which sameboard cannot resolve: have the branch rebased, then approve again`.
  That GitHub refuses to rebase a resolution's merge commit is our reading of it, not tried.
  For the same reason, in a `rebase` repository a branch that merged its base in (as an agent does when its pull request conflicts) may be refused when merged: it is dismissed after two refusals, with GitHub's message, and the branch then needs rebasing.
- A commit is never merged on the check that first sees it, since its checks take a few seconds to appear.
  A repository with no checks at all is merged on the second check.
- The head of a queue waits, and the daemon says for what once (`Task 4: acme/widgets#12 waits to merge: checks are running (ci, e2e)`), while checks run, while GitHub has not said whether it can be merged, and while its task's agent is running.
- A pull request at the head of its queue that conflicts with its base is resolved, and the pull requests behind it wait (not in a `rebase` repository, above).
  Sameboard answers its task's open ask itself (`Automatic (sameboard), not written by the developer: the developer approved <url> at commit 1a2b3c4 and it is next to merge, but it conflicts with its base branch main.`), sending its agent to merge the base branch in as exactly one merge commit, resolve the conflicts, change nothing else, run the checks, push and hand back.
  The daemon logs `Task 4: acme/widgets#12 conflicts with its base at 1a2b3c4: agent sent to resolve it (ask 4-3)`, and that run is started before any other waiting run.
  Once the agent has handed back, the daemon fetches the new head in the task's repository and checks that it is one merge commit whose first parent is the commit you approved and whose second parent is a commit of the base branch.
  It then compares that merge commit with git's own merge of its two parents (`git merge-tree --write-tree`): outside the files git reports as conflicted, they must be the same.
  If so, the approval is carried to it, and it is merged once its checks are green, the task staying out of what waits for you meanwhile.
  The line this leaves in the task's conversation links the merge commit, since what the agent did inside the conflicted files is not checked: `Resolution of acme/widgets#12 accepted: merge commit 5d6e7f8 of main on 1a2b3c4, the commit approved; the approval is carried to it. Outside the conflicted files (src/a.ts) it is git's own merge; inside them it was not checked: https://github.com/acme/widgets/commit/5d6e7f8…`
  If not, the approval is dismissed with the reason, for example `… is not a merge commit`.
  The agent is sent once per approval: a resolved commit that conflicts again dismisses the approval, and so does a conflict when the agent cannot be sent (the task failed, or it has no open question).
  A resolution is not one of the 3 CI nudges and is not limited by them.
  An approved pull request further back in its queue, and one that is not approved, are left alone however much they conflict.
- A resolution that changes a file outside the conflicted ones is dismissed, showing the difference in the task's conversation: the files on the first line (which the notification and `sameboard ask list` show), then the merge commit's link and the diff from git's own merge, cut past 3000 characters with the `git diff` command that shows all of it in the task's repository.
  For example `Approval dismissed: the resolution of acme/widgets#12 changes 1 file outside the conflict: test/a.test.ts`.
  Look at the diff, then approve again (the merge commit is now the head) or answer the agent.
  On this repository's history about 1 resolution in 4 does this, mostly a test adapted to both sides.
- An agent sent to resolve that does not hand back a resolution has the approval dismissed, the question it asked staying open for you: `Approval dismissed: its agent did not hand back a resolution of acme/widgets#12: it asked a question instead, left open for you (ask 4-5)`.
  So do a task that failed or was paused during the resolution, and a hand-back that pushed nothing while the pull request still conflicts.
- Checks that have not finished `merge.checks-time-limit` minutes (30 unless the repository says otherwise) after the pull request reached the head of its queue with nothing else to wait for dismiss the approval: `Approval dismissed: checks on acme/widgets#12 have not finished 30 minutes after it reached the head of its queue, at 1a2b3c4 (ci)`.
  The time is kept in the store, so a restart does not reset it, and it starts again on a resolution's merge commit.
  A flaky or stuck CI therefore dismisses like a failure: approving again is one action, and nothing is re-run for you.
- After any dismissal the next approved pull request of the queue is its head, and is merged or resolved on the same or the next check.
- How often resolutions are dismissed is recorded only in those lines; to count them, run `sqlite3 ~/.sameboard/sameboard.db "SELECT body LIKE 'Approval dismissed: the resolution of % outside the conflict%', count(*) FROM messages WHERE kind = 'system' AND (body LIKE 'Resolution of % accepted:%' OR body LIKE 'Approval dismissed: the resolution of % outside the conflict%') GROUP BY 1"` (1: dismissed for a change outside the conflict, 0: accepted).
- A branch that does not conflict is never brought up to date with its base before merging.
- A check that failed on the approved commit dismisses the approval, wherever the pull request is in its queue: `Approval dismissed: CI failed on acme/widgets#12 at 1a2b3c4, the commit approved (ci)`.
  The agent is then sent back for the failed check as for any pull request.
- A merge GitHub refuses is tried again on the next check, and a second refusal in a row dismisses the approval with GitHub's message: `Approval dismissed: GitHub refused twice to merge acme/widgets#12 at 1a2b3c4: At least 1 approving review is required.`
  A repository that requires a review on GitHub therefore cannot use the queue.
- A `gh` that is missing or fails dismisses nothing: it is said once and tried again.
- The merge leaves a line in the task's conversation, `Merged acme/widgets#12 at 1a2b3c4, the commit approved`.
- The daemon never deletes the branch: GitHub does when the repository's setting "Automatically delete head branches" is on.
- The queue is read from the store on every check, so a daemon stopped and started carries on where it was.
- You can still merge on GitHub yourself at any time: the task closes the same way.
- Where each approved pull request is in its queue is shown on its task page, on its task's card and in `sameboard task show`, in the same words:
  - behind the head, its place: `2nd to merge`, `3rd to merge`;
  - at the head, what it waits for as the daemon last saw it: `waiting for CI`, `waiting for GitHub` (it has not said whether it can be merged), `conflicts with its base`, `waiting for its agent`, or `merging`;
  - `next to merge` at the head before the daemon's next check of it.
  The places move up as each pull request merges, or as an approval ahead is withdrawn or dismissed, and the page follows without a reload.
  A pull request that is not approved has no place.

### Where the time went

`sameboard stats` shows where the time of the tasks you closed went, so you can see how much of it was spent waiting on you.
It only reads, and works with the daemon stopped.

```
sameboard stats                     # tasks closed as done in the last 7 days, every project
sameboard stats --days 30           # another period
sameboard stats --project demo      # one project
sameboard stats --lead 270          # a lead and its slices (see "A lead's figures" below)
```

```
Done in the last 7 days, all projects: 2 tasks (1 dropped task not counted)

Task       Lead        Not started  Agent        Waiting on you  Asks
demo#2     1 d         0 s          22 h         2 h             1     second task
default#1  1 h 40 min  20 min       30 min       50 min          2     first task
Total      1 d 1 h     20 min       22 h 30 min  2 h 50 min      3
Share                  1%           88%          11%

Waiting on you, by ask  Asks  Total   Share  Median
plan approval           1     30 min  2%     30 min
hand-back               1     20 min  1%     20 min
before kinds            1     2 h     8%     2 h

Median wait per ask: 30 min. Asks per task: 1.5. Answered by sameboard, not counted: 1.
Agent time includes queueing between runs and waiting for CI.
Waiting on you includes time paused and time Failed before a retry.
```

- **Which tasks:** those closed as Done in the period, by the time they were closed.
  Dropped tasks are not counted; the first line says how many there were.
- **Lead:** from the task's creation to its close.
  The next three columns add up to it.
- **Not started:** from creation to the agent's first start: time in the Backlog and in the queue.
  A task started before this was recorded counts as started when it was created.
- **Waiting on you:** for each ask, from the question to your answer, or to the task's close when you never answered it (a hand-back you accepted by merging).
  The time a hand-back spends approved, waiting to merge, is not counted: from your approval to its withdrawal or dismissal, or to the task's close.
  It includes the time a task stood paused, from your pause to the message that resumes it, or to the close; time paused while every pull request is approved is not counted.
  It includes the time a task stood Failed, from its failure to your retry, or to the close.
  Sameboard writes a line in the task's conversation when a task fails (`Failed: <reason>`) and when you retry it (`Retried by you`): a failure from before these lines is not seen, and its time stays in the agent's.
  A moment that is in two of these waits is counted once.
- **Agent:** the rest.
  It includes the queue between runs and the agent waiting for CI.
  It includes the time a task spent approved, waiting to merge.
- **Share:** each part in percent of the total lead time; the shares in the second table are of the same total.
- **By ask:** the waiting by the kind the agent gave the ask.
  "before kinds" are asks made before asks had a kind.
- **Answered by sameboard:** an ask sameboard answered itself (CI failed, a resolution of conflicts) was not waiting on you: it is in no count, and its time is in the agent's.
- **Answered by a lead:** an ask a slice's lead answered was not waiting on you either: it is in no count, its time is in the agent's, and the line says how many there were.
  An ask the lead passed on waits on you from the moment it was passed, and a lead's own `waiting` asks are in no count.

Below it, the section "Your tasks" is about the tasks of the type `human`, the ones you work yourself, which the table above leaves out.
It lists each one closed as Done in the same period, with three times and their sums:
- **Total:** from the task's creation to Done.
- **Not started:** from its creation to the first time you started it (`task start`); all of its time when you closed it without starting it.
- **In Doing:** the sum of its times in Doing, each from a start to the put back to Ready or to the close, so a task started, put back and started again adds both.
  The times are read from the lines sameboard writes at each move (`Started by you`, `Put back to Ready by you`, `Closed as Done by you`), and a reopened task by its last close.

With no such task the section says so in a line.
A Dropped human task is not counted, and a human task has no cost: the usage tables never list it.
`--project` and `--days` apply to both.

#### A lead's figures

`sameboard stats --lead <task-id>` shows, for a lead task and its slices over their whole life, whether the lead is getting slow, without reading the store by hand.
It takes no `--days` or `--project`, only reads, and works with the daemon stopped.

```
Lead default#1: lead the tags
2 slices, 6 asks.

With the lead (from a slice's ask to the lead's answer or its passing on)

                     Asks  Median      90th percentile  Longest  Total       Under a hold
2026-12-06           4     10 min      1 h              1 h      1 h 25 min  30 min
2026-12-07           2     3 min       4 min            4 min    6 min       0 s
All                  6     7 min 30 s  1 h              1 h      1 h 31 min  30 min
All, holds left out  6     7 min 30 s  30 min           30 min   1 h 1 min

With you (from the lead's passing an ask on to your answer)

Asks  Median  90th percentile  Longest  Total
2     25 min  30 min           30 min   50 min
Passed on: 3. Still open: 1.

Rounds per slice (asks, in brackets: sent back by the lead / corrected by you)

Slice      State      Plan     Hand-back  Questions  Cost
default#2  attention  2 (1/0)  2 (1/0)    0          ≈ $1.00  Slice A
default#3  ready      1 (0/1)  -          1          ≈ $0.50  Slice B

Cost (estimated, at API prices)

Who       Cost     Tokens
The lead  ≈ $3.00  2k out · 1.4k in · 30k cached
2 slices  ≈ $1.50  4k out · 2.8k in · 60k cached
The lead's share: 67%.
```

- **Slices:** the tasks the lead created, triage tasks left out.
- **With the lead:** for each ask of a slice the lead answered or passed on, from the ask to that answer or pass, per local day of the ask and in all.
  The 90th percentile is the nearest rank: of 10 asks, the 9th shortest.
  **Under a hold** is the part of those waits inside a hold that stops agents (a limit reached, or a level 2 or 3 threshold), until the hold ended or was lifted; a level 1 threshold holds only tasks never started, so it is not counted.
  An ask still with the lead, or one you or sameboard answered before the lead acted, is counted on a line of its own, not in the figures.
- **With you:** for each ask the lead passed on, from the pass to your answer; one still open, or answered by sameboard itself, is counted apart.
- **Rounds per slice:** a round is one ask of that kind.
  The lead sent a round back when it answered it and the slice asked again in that phase: sameboard keeps no verdict, since a lead approves with the same tool.
  You corrected a round when you answered it with anything but the Approve button's text.
- **Cost:** the lead's estimate and tokens beside its slices' together, as in the section "Usage".
- Where there is nothing to measure (no slice, no ask, nothing passed on, no usage), it says so in words instead of showing zeros.

### Your Claude usage

`sameboard usage` shows how much of each limit of your Claude subscription is used, so you can see how far your agents can still go.
It only reads, and works with the daemon stopped.

```sh
sameboard usage
```

```
Your Claude usage, as your agents last reported it:

Limit         Used  Resets        Last seen
5-hour        36%   in 2 h 5 min  3 min ago
Weekly        8%    in 4 d 3 h    3 min ago
Fable weekly  7%    in 4 d 3 h    1 h 12 min ago

sameboard reads these from its agents' output: they move only while an agent works.
```

- **Where the numbers come from:** Claude Code reports them in each agent's output, several times in a run, and the daemon keeps the last ones.
  Sameboard asks Anthropic nothing and reads no login.
- **How fresh they are:** as fresh as the last agent message, which `Last seen` says.
  What you use outside sameboard counts, as the limits are your account's, and is seen at the next agent message.
- **Fable weekly:** reported by runs on Fable alone, so it is as old as the last of them.
  Claude Code calls it `seven_day_overage_included` and documents none of these names: sameboard reads it as Fable's weekly limit because only Fable runs give it.
- **`reset since last seen`:** the limit's reset time has passed, so it shows 0% until an agent reports it again.
- **`not seen yet`:** no agent has reported that limit.
- A limit sameboard has no name for is shown under Claude Code's own name for it.
- **Past tasks:** `sameboard usage --from-logs` gives tasks run before sameboard recorded usage theirs, from the logs it keeps (`logs/task-<id>.log`).
  Run it by hand, with the daemon running or stopped: it takes only the sessions with no usage recorded yet, so a second run adds nothing, and it changes no log.
  It prints the tasks filled, the sessions and rows recorded, and the logs and lines it passed over.
  A task started before the upgrade and resumed after it has rows from the live recording, so its session is left alone and its earlier turns are not filled: run the command once, right after the upgrade, before held or waiting tasks resume.
  A result line with no `modelUsage` records nothing.

The Status screen of the page shows the same, with a bar per limit, and follows without a reload.

### When a limit is reached

When an agent's run reaches a limit of your Claude subscription, sameboard fails no task: it holds every start until the limit resets, and then carries on by itself.

- The task whose run reached it goes back to Ready on its session, with a line in its conversation: `Held: 5-hour limit reached, resumes after 06:00`.
- Until that time the daemon starts and resumes nothing, whatever `agents.max` says; agents already at work go on, and each that reaches the limit is held the same way.
- You are told once per hold: one notification (the event `hold`), a line in `sameboard status` and `sameboard usage`, at the top of the board and on the Status screen; `sameboard task show` and the task's page say `Held: 5-hour limit reached, resumes after 06:00` for each Ready task.
- After the reset time the held tasks resume by themselves, in the usual order, each on its session with a prompt saying it was held; one that reaches the limit again is held again.
- `sameboard usage --lift`, or the Lift the hold button on the Status screen, ends the hold at once: the daemon starts tasks at its next poll, and a run that reaches the limit again holds again.
- The reset time is the one Claude Code gives; when it gives none, sameboard holds until the latest reset of a rejected limit it knows (`sameboard usage`), else for an hour.
- The hold is kept in the store, so it survives a restart of the daemon.
- A pause you asked for still wins: that task is paused, and the hold stops the others.
- Every other failure still fails its task at once.
  An expired login is not recognised yet, and fails as before.

### Before the limit

To keep part of a window for your own use, sameboard can stop starting new tasks before the limit is reached.

- `sameboard config set usage.hold-at 80 --level 1` holds new tasks while the 5-hour window is at 80% or more (default 90); `usage.hold-at-weekly` does the same for the weekly windows, weekly and Fable weekly (default 100).
- A threshold of 100 never holds: only the limit itself does, as above.
- While a window is at or over its threshold and its reset time is ahead, the daemon starts no task never started; answers, retried and interrupted tasks start as before, and agents at work go on, so the headroom is not guaranteed.
- You are told once per window held, as for the limit: one notification (the event `hold`), a line in `sameboard status` and `sameboard usage`, at the top of the board and on the Status screen.
- `sameboard task show` and the task's page say `Held: 5-hour at 92%, starts after 14:00` for a Ready task never started, with the window's share as last reported.
- The hold ends by itself at the window's reset time; `sameboard usage --lift`, or the Lift the hold button, ends it until that reset, and the window is not held again before it.
- The settings are read at each poll: raising one over the window's share ends the hold, with no restart.
- The share is the one your agents last reported: with no agent running it does not move, and your own use of Claude outside sameboard is not seen until an agent reports again.
- A limit reached while a window is held still holds every start, as above.
- Each window's setting holds three levels, each a share of its own, set independently: level 1, new tasks (as above), level 2, turns, and level 3, stop.
  `sameboard config set usage.hold-at 80,90,95` sets all three: from 80% new tasks wait, from 90% nothing starts or resumes, from 95% agents at work are stopped too.
  `sameboard config set usage.hold-at 92 --level 2` changes one alone; `sameboard config get usage.hold-at` says `80 / 92 / 95 (user)`, and the Settings screen has one field per level.
  Levels 2 and 3 default to 100, which never holds; the strongest level reached acts, so the three numbers need no order.
- Level 2 (`sameboard config set usage.hold-at 90 --level 2`) holds every start: answers, retried and interrupted tasks wait too, as at the limit.
  Agents at work are not stopped: each finishes its turn; one that asks waits for your answer, which is handed over after the hold, and one that stops without asking goes back to Ready and is resumed after the hold.
  It is said `Held: 5-hour at 92%, resumes after 14:00`.
- Level 3 (`sameboard config set usage.hold-at 95 --level 3`) does the same and stops every agent at work at once, as a pause does: its task goes back to Ready on its session with the line `Held: stopped at 96% of the 5-hour window, resumes after 14:00`, and after the reset it resumes by itself, told why.
  An agent that already asked is left as it is.
  It is said `Held: 5-hour at 96%, stopped until 14:00`.
- Levels 2 and 3 are said in `sameboard status`, `sameboard usage`, `sameboard task show`, the board and the Status screen, told once by the event `hold`, read at each poll, ended by the window's reset, and lifted like the others.

### What a task consumed

`sameboard task show <task-id>` says what the task's agent consumed, summed over every turn of every run, a `retry --fresh` included:

```
Usage: ≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached
```

- **The dollars:** Claude Code's own estimate at list price, not a bill; on a subscription it is notional, but it is the one unit that follows your limits.
- **out:** the tokens the model wrote.
- **in:** the tokens it read fresh, cache writes included.
- **cached:** the tokens it read from the cache.
- The daemon records each turn as it ends, from Claude Code's result line; a task with nothing recorded shows no such line.
- The task's page shows the same line as "Usage" among its details, bringing it up to date as it does for other changes.
- When more than one model ran, a list under it gives each model's estimate.
- The cards of the board show no usage.

### What your tasks consumed in total

`sameboard stats` ends with a section "Usage", whatever period or project it was given: the total of what the agents consumed, then the same per project, per day, per model and per type.
It has no option of its own: `--project` limits it to that project's tasks, and `--days` does not change it.

```
Usage (estimated cost, at API prices)

Total: ≈ $10.00 · 152k out · 804k in · 44M cached
```

- **Every figure is an estimate** (`≈ $`) at API prices, as in `task show`; the tokens stand beside the totals, per project and per day.
- **Per day:** the machine's local days, the last 14, those with something recorded.
- **Per type:** the number of tasks with something recorded, the median and the total of a task's estimate, so you can see what a kind of task costs.
  sameboard changes nothing by it: the model of a task stays your choice.
- **Nothing recorded yet:** the section says so.
- The Status screen of the page shows today's total beside your Claude limits.

## Licence

sameboard is under the MIT licence: you may use, copy, change, merge, publish, distribute, sublicense and sell it, provided the copyright and licence notice are kept with it.
The full text is in [LICENSE](LICENSE).
To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md): open an issue first, and sign off each commit (`git commit -s`).

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts of the system and how they fit.
- [decisions/](decisions/): the decisions made after 1 Dec 2026, one file each (earlier ones are listed in ARCHITECTURE.md).
- [CLAUDE.md](CLAUDE.md): how agents work in this repository.
