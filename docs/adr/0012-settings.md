# ADR 0012 Settings for the user, a repository and a project

Status: **accepted**, 6 Dec 2026 (Firas). Decided in task system-config#109, between 3 and 6 Dec 2026.

## Context

What exists today:

- **No settings.**
  No table and no file.
  ADR 0003 says projects "record no repositories and no settings"; ADR 0002 (decision 6) says where settings would go: machine settings in the store's directory, project settings on the project in the database.
- **Environment variables**, read by the daemon when it starts: `SWITCH_MODEL`, `SWITCH_MAX_AGENTS`, `SWITCH_NOTIFY`, `SWITCH_NOTIFY_CMD`, `SWITCH_KEEP_AWAKE`, and others that stay variables (`SWITCH_HOME`, `SWITCH_PORT`, the `*_BIN` and `*_CMD` used by tests).
  A change needs a restart, and the CLI's environment can disagree with the daemon's.
- **Constants** for limits and delays (`MAX_CI_NUDGES` 3, `CHECKS_TIME_LIMIT_MS` 30 minutes, `DEFAULT_MAX_AGENTS` 10).
- **Sentences of the agents' instructions** for some behaviour: the plan step says when a plan needs approval, and that the task description can force it ("the plan needs approval", "the plan is approved in advance").
- **No repository in the store.**
  A task has a directory; a pull request has a GitHub link; the merge queue groups by that link and the base branch.
- **A worktree is bare when the agent arrives**: no installed dependencies, no untracked files such as a `.env`.
- **The merge is always a merge commit** (ADR 0009, decision 4), and an approved pull request is never brought up to date first (task main#98 is the deferred option).

What constrains the design:

- ADR 0002: nothing is stored in the repositories Switch works on.
  One database, owned by the core; the CLI works with the daemon stopped.
- The core runs no git: only the daemon does, through `src/daemon/git.ts`.
- Agents run with full permissions in their worktree, so a settings file there could be changed by an agent.
- A routine's text depends only on where its agent works, never on the task, and is fixed byte for byte by fixtures.
- Nothing lives in the daemon's memory that a restart must not lose.

The code was read at commit `1ada4af` (3 Dec) and the facts above checked against `origin/main` of 6 Dec.
Each slice checks its own ground again.

## Decisions

### 1. What can be set, in the first version

Seventeen options, at three levels (user, repository, project) under the task.

| Key (proposed) | What | Levels | Default | Candidate |
|---|---|---|---|---|
| `model` | Default model | user, project, repository | Claude Code's | 1 |
| `model.<type>` | Default model for one type of task | user | none | 2 |
| `agents.max` | Agents at the same time | user | 10 | 3 |
| `plan.approval` | `always`, `when-needed`, `never` | user, project, repository | `when-needed` | 5 |
| `worktree.setup` | Command run in a new worktree | repository | none | 12 |
| `worktree.base` | Branch a task starts from | repository | `origin/HEAD`, as today | 13 |
| `merge.update-branch` | Bring an approved pull request up to date before merging | repository | off | 17 |
| `merge.method` | `merge`, `squash`, `rebase` | repository | `merge` | 18 |
| `ci.nudges` | Times an agent is sent back for failed CI | user, repository | 3 | 19 |
| `merge.checks-time-limit` | Minutes checks may run at the head of the queue | repository | 30 | 20 |
| `notify.enabled` | Notifications on or off | user | on | 26 |
| `notify.events` | Which events notify | user | ask, failure, dismissal | 27 |
| `notify.command` | Notifier program | user | the system's | 28 |
| `keep-awake` | Keep the Mac awake while agents run | user | on | 29 |
| `task.start` | A new task starts `ready` or `backlog` | user | `ready` | 32 |
| `project.dir` | A project's usual directory | project | none | 35 |
| `page.conversation-order` | `newest` or `oldest` first on a task page | user | `newest` | 36 |

The last column numbers the option in the list of candidates (see "The candidates" below).

Why: each replaces a variable, a constant or a sentence that exists today, so none needs a feature built first.
Firas changed nothing in the proposed list and added the project level, which brought 35 in.

### 2. Only the plan approval rule changes what agents are told

Of the three candidates that touch the agents' text (5, 6, 21), only `plan.approval`.

Why: your own instructions already have a home (`~/.claude/CLAUDE.md`, the repository's `CLAUDE.md`), and the CI wait is a sentence nobody asked to change.

### 3. Page preferences are settings

Stored with the others, at the user level, on the same screen.

Why: the same in every browser, and one place for everything.

### 4. Three levels: user, repository, project

The project is a level too, as ADR 0002 already said.

### 5. Settings are in the database

All three levels, in the one database, read and written through the core.

Why: the CLI, the daemon and the page see the same values, checked in one place, live without a restart, and in the backups.

### 6. A repository is its GitHub name

`owner/repo`, the same for every clone, matching how the merge queue already groups pull requests.

What it brings (accepted with the choice):

- Only the daemon can learn a task's repository: it asks git for `origin`'s address when the task starts and records the name on the task.
- A repository's settings therefore act from a task's first start; before that, a task shows the project's and the user's.
- A directory with no GitHub remote has no repository settings: no set-up command, no starting branch.
- A pull request's repository is read from its link.

### 7. Task, then repository, then project, then user

The most specific value wins in that order.

Why: the repository is the more concrete fact.
Only `model` and `plan.approval` can be set at both project and repository today.
For the model, the full order is: the task's own, the repository's `model`, the project's `model`, the user's `model.<type>`, the user's `model`, Claude Code's default.

### 8. Environment variables stay, as the user's value for that daemon

`SWITCH_MODEL`, `SWITCH_MAX_AGENTS`, `SWITCH_NOTIFY`, `SWITCH_NOTIFY_CMD` and `SWITCH_KEEP_AWAKE` replace the stored user value in the daemon that has them; project and repository values still win.
The screen and the CLI say `set by SWITCH_MODEL for this daemon`.

Why: the tests and a one-off run keep working, and what acts is always shown.

### 9. The plan approval setting is a line in the first prompt

The daemon adds, after the task description in the first run's prompt, the sentence the instructions already understand: "The plan needs approval." or "The plan is approved in advance."
`when-needed` adds nothing.
A description that says one itself wins.

Why: the instruction text and its fixtures do not change.
The setting is read once, when the task first starts.

### 10. The daemon runs the set-up command

Once, right after it creates the worktree and before the agent starts: with `sh` in the worktree, its output in the task's log, 10 minutes at most.
A failure fails the task with the command's last lines; a retry runs it again.

Why: done the same way every time, at no cost in tokens.
The command is typed by you and stored in the database, where no agent can change it.

### 11. One Settings screen with a level picker

Layout A of the sketch (see "The screen" below): `/settings`, the level at the top and in the address (`?repo=owner/repo`, `?project=name`), each row showing the value that acts and where it comes from, with **Change** and **Reset**.

### 12. The merge method is the repository's choice

Merge commit, squash or rebase per repository; merge commit stays the default.
The call still names the approved commit (`--match-head-commit`).

This reverses, for a repository that asks for it, the rejection of squash in ADR 0009 (decision 4): there the commit on the base branch is not the approved one, though its content is, and a conflict resolution's merge commit leaves history.

## Rejected

| Option | Why not |
|---|---|
| Settings in a file in the store (`settings.toml`) | The page would rewrite a file you may be editing, and a typo is found only when read. |
| A repository's settings in a file committed in it | Reverses ADR 0002, each worktree sees its own copy, and an agent could change the merge method or the set-up command in its own pull request. |
| A repository is its checkout's directory | Two clones would be two repositories and a moved checkout would lose its settings; Firas preferred the one name GitHub gives. |
| Project wins over repository | Firas chose the repository as the more concrete fact. |
| Each option at only one of project or repository | Every later option would have to pick one home. |
| Removing the environment variables | Tests need another switch, and a shell profile would stop working silently. |
| Reading a variable once into the settings | A variable changed later would do nothing, unnoticed. |
| The plan rule as variants of the instruction text | A routine's text would depend on a setting, with three fixtures per routine. |
| The agent runs the set-up command | Tokens on every task, and done only as well as the agent does it. |
| Settings where the thing is (three screens) | No single view of where a value comes from. |
| Extra instructions, and the CI wait, as settings | Decision 2. |
| Merge commit everywhere | A repository whose rules forbid merge commits could not use the queue. |

## Consequences

- **A schema step**: a table of settings, and the repository's name on a task.
- **ADR 0003's "projects record no settings" ends**, and ADR 0009's decision 4 is relaxed (decision 12).
  Each slice records its part as a file in `decisions/`.
- **The daemon gains a power**: it runs a shell command you stored, once per worktree.
- **The daemon reads git's remote** for each task it starts.
- **A repository without a GitHub remote** cannot be configured.
- **Values act when used**, with no restart: the agent limit on the next poll, a merge setting on the next round of the check.
  A task that has started keeps its plan rule and its worktree.
- **Two places can give the user's value** (the store and a variable); what acts is shown.
- **`MAX_CI_NUDGES` and `CHECKS_TIME_LIMIT_MS` stop being constants.**
- **The page gains a sixth screen** and the CLI a command, `switch config`.
- **Left for later**, each a new entry in the same list when its feature exists (numbers as in "The candidates"): agents per repository (4), hiding your MCP servers (7), confinement (8), a run time limit (9), the branch name (14), the CI wait in the instructions (21), the queue on or off (22), the resolution check's strictness (23), start at login (31), a default type (33), agents' tasks made Ready (34), the dark theme (37), the board's last filters (38).

## Smaller points settled by the agent

Each can be changed in its slice's plan.

**The list of options**

- Built into Switch as data in code, one entry each (`src/core/settings.ts`: key, kind of value, default, the levels it can be set at, its variable if any), like the task types.
  The store does not list them.
- An unknown key, a value of the wrong kind or out of range, and a level the option does not have are refused by the core, so the CLI and the page refuse the same things.
- The keys in the table above are proposals; the first slice's plan fixes them.

**Storage**

- One table, a row per value set: the level, its target (nothing, a repository's name, a project's id), the key, the value as JSON, when it was written.
  A value not set has no row.
- A project's settings follow its id, so a rename keeps them; they go with the project when it is removed.
- A repository's name is stored in lower case, as GitHub compares it.
- The task's repository is a nullable column of `tasks`, written by the daemon at the task's start.
- Accepted remotes: `https://github.com/<owner>/<repo>` and `git@github.com:<owner>/<repo>`, with or without `.git`.
  Anything else is no repository.

**Reading**

- One core function gives a value and where it comes from, for a task or for a level.
  The daemon passes the variables it was started with; it also writes which ones are set in `daemon.json`, so the CLI can say so.
- `--max-agents` on `start` still wins over the variable, which wins over the stored value.
- Lowering the agent limit stops no running agent.
- The model is worked out at each run's start, as `SWITCH_MODEL` is today.

**The CLI**

- `switch config list|get|set|unset [--repo <owner/repo> | --project <name>]`; `list` shows every option of the level with its value and origin.
- `switch task create` gains `--ready`, for when `task.start` is `backlog`.
- `project.dir` fills the New task form's directory; `switch task create` keeps using the directory it is run in.

**The page**

- `GET /api/settings` (with `repo` or `project`) answers the rows of the screen; `POST /api/settings` sets one value and `POST /api/settings/reset` removes one; `GET /api/repositories` lists the repositories seen (on tasks, on pull requests, or with a setting).
- A row whose value comes from a variable is read only at the user level.
- The Projects screen links each project to its settings.
- The order button of a task page writes `page.conversation-order`.

**The set-up command**

- Runs at the top of the worktree, for every kind of worktree (a `designer`'s or an `investigator`'s too, since they run the code).
- Not run again on a resume or a retry that reuses the worktree.
- Its slice settles how a failed set-up leaves the worktree so that a retry can run it again, and whether it runs outside the one-at-a-time starts.

**The merge queue's options**

- Read on every round of the check, for the pull request's repository.
- `ci.nudges` is 0 to 10; 0 means never sent back.
- `merge.update-branch` is task main#98, which exists: it is not created again, only made to wait for slice 2.

## The slices

Each is one pull request of type `builder`.
Each of slices 1 to 12 adds its options to the list, so the screen (slice 3) shows them with no change of its own.

0. The ADR in the repository (this file).
1. Settings exist: `switch config`, and the default model.
2. The repository level (after 1).
3. The Settings screen (after 2).
4. Agents at once and keep awake (after 1).
5. Notifications (after 1).
6. The plan approval rule (after 2).
7. The worktree set-up command (after 2).
8. The branch a task starts from (after 2).
9. The merge method (after 2).
10. CI nudges and the checks time limit (after 2).
11. New task defaults (after 1).
12. The conversation order is remembered (after 1).
13. Existing: main#98, update before merging, after 2.

```
0 the ADR in the repository   (alone, any time)

1 settings + model ──┬── 2 repository level ──┬── 3 Settings screen
                     │                        ├── 6 plan approval
                     │                        ├── 7 set-up command
                     │                        ├── 8 starting branch
                     │                        ├── 9 merge method
                     │                        ├── 10 CI nudges, checks limit
                     │                        └── main#98 update before merging
                     ├── 4 agents at once, keep awake
                     ├── 5 notifications
                     ├── 11 new task defaults
                     └── 12 conversation order
```

## The candidates

The brainstorm that came first listed every thing Switch decides today in a fixed way, by number.
Its numbers are used above.
Seventeen were taken (decision 1).
These were left, for the reason given.

**Left for later** (a real setting, waiting for a feature that does not exist yet, or for numbers):

| # | Option | Why it waits |
|---|---|---|
| 4 | Agents at the same time in one repository | No limit today (decided 26 Nov) |
| 7 | Hide your own MCP servers from agents | Agents keep them |
| 8 | Permissions (confinement to the working directory) | Confinement is not built |
| 9 | Run time limit for an agent | The feature does not exist |
| 14 | Branch name (`switch/task-<n>`) | Not asked for |
| 21 | How long an agent waits for CI, and how many rounds | It is a sentence of the instruction text (decision 2) |
| 22 | The merge queue on or off for a repository | On everywhere |
| 23 | How strict the check of a conflict resolution is (ADR 0009, decision 5) | Needs real numbers |
| 31 | Start the daemon at login | Not built |
| 33 | Default type of a new task | Not asked for |
| 34 | Tasks created by agents: always Backlog, or Ready once you approved their plan | Always Backlog today |
| 37 | Dark theme | Light only |
| 38 | The board's last project, type and "show closed" | In the address only |

**Fixed** (left as they are):

- 6, extra instructions for every agent: `~/.claude/CLAUDE.md` and the repository's `CLAUDE.md` already do this.
- 10, automatic retries when an agent stops without asking (2).
- 11, the `claude` program, 30, the page's port: they stay variables, for tests.
- 15, where worktrees are (`<store>/worktrees`), 16, a closed task's worktree with uncommitted changes (kept).
- 24, delete the remote branch after a merge: left to GitHub's own setting.
- 25, how often pull requests are checked (60 seconds), 39, the default period of `switch stats` (7 days).
- The guards against a confused agent: 20 tasks created per task, 50 notes per task, 5 decisions per ask, the closeness rule of `file_triage`, 5 database backups kept, the delays of the daemon's loop.
  They protect the store; none is a preference.

## The screen

Two layouts were weighed.
Layout A was chosen (decision 11).
Both use the same API and the same CLI.

### A. One screen, a level picker (chosen)

A sixth entry in the header, `Settings`, at `/settings`.
The level is in the address (`/settings?repo=gara2000/switch`, `/settings?project=system-config`), like the board's project.

```
Settings      [ User ]  [ Repository: gara2000/switch ▾ ]  [ Project: — ▾ ]

Repository gara2000/switch

Agents
  Default model            fable                 set here            [Change] [Reset]
  Plan approval            when the plan calls   from User           [Change]
  Set-up command           npm ci                set here            [Change] [Reset]
  Branch tasks start from  origin/HEAD           default             [Change]

Pull requests
  Update before merging    off                   default             [Change]
  Merge method             merge commit          default             [Change]
  CI nudges                3                     from User           [Change]
  Checks time limit        30 min                default             [Change]
```

- Each level lists only the options that can be set there, grouped as in the candidates.
- Every row shows the value that acts and where it comes from: `set here`, `from User`, `from Project x`, `default`, or `set by SWITCH_MODEL for this daemon` (then read only at the User level).
- **Change** opens the field in place; **Reset** removes the value at this level, so the level below shows through.
- The User level adds the groups Notifications, Machine (agents at once, keep awake), New tasks and Page.
- The repository picker lists every repository Switch has seen (from tasks and pull requests) plus those with a setting.

### B. Settings where the thing is (rejected)

```
/settings            the user's settings only
/projects            each project's row gains "Settings", opening its few options in place
/repositories        a new screen: every repository seen, each with its settings
```

- Nothing new to learn for projects, which already have a screen.
- Costs: three places, a new screen that holds only settings, and no one place that shows where a value comes from.
