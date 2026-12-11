# ADR 0012 Settings for the user, a repository and a project

Status: **accepted**, 6 Dec 2026 (Firas). Decided in task system-config#109, between 3 and 6 Dec 2026.
Brought up to what was built on 11 Dec 2026, after slices S1 to S13 (tasks 153 to 165) were merged (slice S14, task 217).

How to read it: the text was written on 6 Dec 2026, before any of it was built, and is kept as written.
Where the build differs, the decision says so in a line starting "As built", and the section "As built" (before "Rejected") holds what the numbered decisions have no home for.
Where this file and `src/core/settings.ts` disagree, the code is right.
The product was called Switch when this was written: it is `attn`, the command `attn config`, the variables `ATTN_…`.
The old `SWITCH_…` variables are no longer read: a command names each one still set, on stderr, as ignored (`src/core/env.ts`).

## Context

What exists today:

- **No settings.**
  No table and no file.
  ADR 0003 says projects "record no repositories and no settings"; ADR 0002 (decision 6) says where settings would go: machine settings in the store's directory, project settings on the project in the database.
- **Environment variables**, read by the daemon when it starts: `ATTN_MODEL`, `ATTN_MAX_AGENTS`, `ATTN_NOTIFY`, `ATTN_NOTIFY_CMD`, `ATTN_KEEP_AWAKE`, and others that stay variables (`ATTN_HOME`, `ATTN_PORT`, the `*_BIN` and `*_CMD` used by tests).
  A change needs a restart, and the CLI's environment can disagree with the daemon's.
- **Constants** for limits and delays (`MAX_CI_NUDGES` 3, `CHECKS_TIME_LIMIT_MS` 30 minutes, `DEFAULT_MAX_AGENTS` 10).
- **Sentences of the agents' instructions** for some behaviour: the plan step says when a plan needs approval, and that the task description can force it ("the plan needs approval", "the plan is approved in advance").
- **No repository in the store.**
  A task has a directory; a pull request has a GitHub link; the merge queue groups by that link and the base branch.
- **A worktree is bare when the agent arrives**: no installed dependencies, no untracked files such as a `.env`.
- **The merge is always a merge commit** (ADR 0009, decision 4), and an approved pull request is never brought up to date first (task main#98 is the deferred option).

What constrains the design:

- ADR 0002: nothing is stored in the repositories attn works on.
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
| `merge.update-branch` | Bring an approved pull request up to date before merging | repository | off | 17 (not built: task main#98) |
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

As built: sixteen of the seventeen exist, with these keys and levels; `merge.update-branch` does not (task main#98 is still open).
`model.<type>` is one option for each type of task (`model.builder`, `model.fixer`, `model.investigator`, `model.designer`, `model.lead`).
Six options came from outside the design (section "As built"): `permissions` and its four lists, from ADR 0013.
`ci.nudges` was built at the user and repository levels, `merge.checks-time-limit` at the repository level, as proposed.
`notify.events` takes `ask`, `failure` and `dismissal`, all three by default; `notify.command` is the notifier program, the system's by default.
`merge.checks-time-limit` is 5 to 240 minutes, `ci.nudges` 0 to 10, `agents.max` 1 to 1000.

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

As built (slice S3): the daemon records a task's repository at each run's start, not only the first, from `origin`'s address: `https://github.com/`, `git@github.com:` or `ssh://git@github.com/`, with or without `.git`; anything else is none.
An option is read for a repository by its name alone, which is how the merge queue reads it for a pull request.

### 7. Task, then repository, then project, then user

The most specific value wins in that order.

Why: the repository is the more concrete fact.
Only `model` and `plan.approval` can be set at both project and repository today.
For the model, the full order is: the task's own, the repository's `model`, the project's `model`, the user's `model.<type>`, the user's `model`, Claude Code's default.

As built: the order is as written, and three options (`model`, `plan.approval`, `permissions`) and the lists of `permissions.*` can be set at both project and repository, as the other options at the levels the table gives.
A list option does not follow "the most specific wins": the entries of every level that applies add up (kind `list`, section "As built").

### 8. Environment variables stay, as the user's value for that daemon

`ATTN_MODEL`, `ATTN_MAX_AGENTS`, `ATTN_NOTIFY`, `ATTN_NOTIFY_CMD` and `ATTN_KEEP_AWAKE` replace the stored user value in the daemon that has them; project and repository values still win.
The screen and the CLI say `set by ATTN_MODEL for this daemon`.

As built: five options have a variable (`ATTN_MODEL`, `ATTN_MAX_AGENTS`, `ATTN_NOTIFY` for `notify.enabled`, `ATTN_NOTIFY_CMD` for `notify.command`, `ATTN_KEEP_AWAKE`), and only at the user level.
A command's option is an origin like a variable: `--max-agents` on `start` and `daemon` wins over `ATTN_MAX_AGENTS`, which wins over the stored value, and shows as `set by --max-agents for this daemon` (slice S5).
A variable whose value is not of the option's kind is ignored.
The CLI reads the running daemon's variables from `daemon.json`, and none when no daemon runs.

Why: the tests and a one-off run keep working, and what acts is always shown.

### 9. The plan approval setting is a line in the first prompt

The daemon adds, after the task description in the first run's prompt, the sentence the instructions already understand: "The plan needs approval." or "The plan is approved in advance."
`when-needed` adds nothing.
A description that says one itself wins.

Why: the instruction text and its fixtures do not change.
The setting is read once, when the task first starts.

As built (slice S7): the sentences are in `src/daemon/messages.ts`, added to a builder's or fixer's first prompt.

### 10. The daemon runs the set-up command

Once, right after it creates the worktree and before the agent starts: with `sh` in the worktree, its output in the task's log, 10 minutes at most.
A failure fails the task with the command's last lines; a retry runs it again.

Why: done the same way every time, at no cost in tokens.
The command is typed by you and stored in the database, where no agent can change it.

As built (slice S8): it differs from the first text in three points, settled by the slice.
- It runs unconfined, with your permissions, beside the one-at-a-time starts, so a slow `npm ci` delays no other start.
- The worktree is recorded only once the command succeeded; a failure removes the worktree and its new branch and forgets the session, so a retry runs it again as a first start, with nothing kept in the daemon's memory.
- Setting it asks no confirmation: it prints a notice that it runs unconfined (section "As built").

### 11. One Settings screen with a level picker

Layout A of the sketch (see "The screen" below): `/settings`, the level at the top and in the address (`?repo=owner/repo`, `?project=name`), each row showing the value that acts and where it comes from, with **Change** and **Reset**.

As built (slice S4): the rows, their origins, their groups and their warnings come from the core's list through `GET /api/settings`, so a later option shows with no change to the page.

### 12. The merge method is the repository's choice

Merge commit, squash or rebase per repository; merge commit stays the default.
The call still names the approved commit (`--match-head-commit`).

This reverses, for a repository that asks for it, the rejection of squash in ADR 0009 (decision 4): there the commit on the base branch is not the approved one, though its content is, and a conflict resolution's merge commit leaves history.

As built (slice S10): the options are `merge.method` (`merge`, `squash`, `rebase`), read on every round for the pull request's repository.
A conflict at the head of the queue in a `rebase` repository is dismissed with no agent run, since GitHub cannot rebase a resolution's merge commit; that is our reading of GitHub, not tried.

## As built

What the numbered decisions have no home for.

### The options today

Every option of `src/core/settings.ts`, in the order the lists show them.
The levels are U (user), R (repository), P (project); the groups are those of the Settings screen.

| Key | Kind | Levels | Default | Group | Came from |
|---|---|---|---|---|---|
| `model` | `text` | U R P | Claude Code's | Agents | S2, S3 |
| `model.<type>` (five) | `text` | U | none | Agents | S2 |
| `plan.approval` | `choice` | U R P | `when-needed` | Agents | S7 |
| `agents.max` | `number` 1 to 1000 | U | 10 | Machine | S5 |
| `keep-awake` | `onoff` | U | on | Machine | S5 |
| `notify.enabled` | `onoff` | U | on | Notifications | S6 |
| `notify.events` | `multichoice` | U | all three | Notifications | S6 |
| `notify.command` | `text` | U | the system's | Notifications | S6 |
| `ci.nudges` | `number` 0 to 10 | U R | 3 | Pull requests | S11 |
| `merge.checks-time-limit` | `number` 5 to 240 | R | 30 | Pull requests | S11 |
| `merge.method` | `choice` | R | `merge` | Pull requests | S10 |
| `worktree.base` | `text` | R | the remote's default branch | Worktrees | S9 |
| `worktree.setup` | `text`, with a notice | R | none | Worktrees | S8 |
| `page.conversation-order` | `choice` | U | `newest` | Page | S13 |
| `permissions` | `choice`, with a confirmation | U R P | `confined` | Permissions | ADR 0013 |
| `permissions.hosts` | `list` of hosts | U R P | none added | Permissions | ADR 0013 |
| `permissions.read` | `list` of paths | U R P | none added | Permissions | ADR 0013 |
| `permissions.write` | `list` of paths | U R P | none added | Permissions | ADR 0013 |
| `permissions.mcp-servers` | `list` of server names, with a notice | U R P | none | Permissions | ADR 0013 |
| `task.start` | `choice` | U | `ready` | New tasks | S12 |
| `project.dir` | `text`, an existing directory | P | none | New tasks | S12 |

`attn config list` prints the options of the user level, `--repo <owner/repo>` those of a repository, `--project <name>` those of a project, each with its value and origin.
Not built: `merge.update-branch`.

### The kinds of value

The design named none.
Each is checked and shown in one place of the core (`checkValue`, `valueText`), never by code of an option's own, so the CLI and the page refuse the same things and a later option needs no new code.
- `text`: one line, not blank, kept trimmed (S2).
  With `directory: true` it takes an existing directory, absolute or starting with `~/`, kept as its absolute path (`project.dir`, S12).
- `number`: a whole number within the option's `range` (S5).
- `onoff`: typed and shown `on` or `off`, stored as a boolean (S5).
- `choice`: one of the option's `choices` (S13).
- `multichoice`: several of the option's `choices`, typed comma-separated, stored in the choices' order; an empty list is refused, since `notify.enabled` off already means none (S6).
- `list`: entries added and removed one at a time, stored as a JSON array.
  `config set` adds one entry, `config unset` with an entry removes it, and without one clears the level's list; the entries of every level that applies add up, each shown with its level.
  Each entry is checked as a host, a path or a server's name (`checkEntry`).
  It came with ADR 0013, for the `permissions.*` options.

### Options from outside the design

`permissions` and its lists `permissions.hosts`, `.read`, `.write` and `.mcp-servers` were added by ADR 0013 (agent permissions), at the three levels, and sit on the same list as the others.
What they mean, and how confinement works, is that ADR's, not this one's.

### A confirmation, and a notice

- **A value that needs a confirmation** has `confirm` on its entry: `permissions full` is set only once its warning was confirmed (the CLI asks you to type a confirmation, or takes `--yes`; the page shows the same words in a dialog and sends the value once confirmed).
  Without the confirmation the core refuses it (`ConfirmationNeededError`).
- **A notice** is one line said when a value is set, after it is stored: `worktree.setup` says the command runs unconfined with your permissions, `permissions.mcp-servers` that a named server runs outside the confinement.
  It asks nothing.

### Groups

Each option has a `group`, the heading the Settings screen shows it under: Agents, Machine, Notifications, Pull requests, Worktrees, Page, Permissions, New tasks.
The groups come in the order they first appear in the list, and a test checks that every option has one.
A new option with a group shows on the screen with no change to the page.

### Origins

What acts for a value, and where it comes from, is one of: the task, a repository, a project, the user's stored value, a variable (`set by ATTN_MODEL for this daemon`), a command's option (`set by --max-agents for this daemon`), or the default.
A row whose value comes from a variable or a command's option is read only at the user level.

### The routes

The page reads and writes settings through the daemon, which checks with the core's functions the CLI uses.
- `GET /api/settings`, with `repo` or `project` for a level (the user's with neither): the rows of the screen, with their origins and warnings.
- `POST /api/settings`: sets one value, or adds one entry of a list, with whether its warning was confirmed.
- `POST /api/settings/reset`: removes one value, or one entry of a list.
- `GET /api/repositories`: the repositories seen on tasks and pull requests, or with a setting, for the level picker.
The first three were written by the conversation-order slice (S13) for the user's level, and extended with the repository and project levels, lists and warnings by the Settings screen (S4).

### What each slice settled that the design left open

- S2: values are rows of one `settings` table, a project's by its id, kept on rename and removed with the project; the CLI uses the running daemon's variables from `daemon.json`.
- S3: a repository is read from `origin` at each run's start; a pull request's from its link.
- S5: the limit is read live on every poll, and lowering it stops no running agent; `daemon.json` is rewritten when it changes; this ended the decision of 26 Nov that the limit is fixed for a daemon's run.
- S6: the notification options are read at each notification.
- S7: the plan sentence is added after the description of a builder's or fixer's first prompt, and a description that says either wins.
- S8: the set-up command runs unconfined, beside the one-at-a-time starts; a failure removes the worktree and its new branch, so a retry runs it again.
- S9: `worktree.base` names a branch of `origin`; a branch `origin` lacks fails the task naming the setting; a failed fetch uses the checkout's own `origin/<branch>`, never `HEAD`, which would silently be the wrong branch; the pull request's target is told to the agent by a line in its first prompt, since `gh pr create` targets the default branch, and the routine's text stays the same.
- S10: a conflict at the head of the queue in a `rebase` repository is dismissed with no agent run.
- S11: `ci.nudges` 0 never sends an agent back; a pull request with more nudges than a lowered limit gets no more.
- S12: `task.start` and `project.dir` as in "Smaller points"; the New task form's directory is filled by `project.dir` only.
- S13: the first kind written for a page preference, and the routes above.

### What is left open

- Agents can reach the page's write routes (`POST /api/settings` and the others), so a confined agent that can reach the daemon's port could change a setting: task system-config#215.
- Bringing an approved pull request up to date before merging (`merge.update-branch`, candidate 17): task main#98, not built.
- The task page shows `default` for a task with no model of its own, not the model that would act: task system-config#169.
- The candidates still "left for later", above.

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
- **The page gains a sixth screen** (`/settings`) and the CLI a command, `attn config`.
- **Left for later**, each a new entry in the same list when its feature exists (numbers as in "The candidates"; 7 and 8 have since been built, see "The candidates"): agents per repository (4), a run time limit (9), the branch name (14), the CI wait in the instructions (21), the queue on or off (22), the resolution check's strictness (23), start at login (31), a default type (33), agents' tasks made Ready (34), the dark theme (37), the board's last filters (38).

## Smaller points settled by the agent

Each can be changed in its slice's plan.

**The list of options**

- Built into attn as data in code, one entry each (`src/core/settings.ts`: key, kind of value, default, the levels it can be set at, its variable if any), like the task types.
  The store does not list them.
- An unknown key, a value of the wrong kind or out of range, and a level the option does not have are refused by the core, so the CLI and the page refuse the same things.
- The keys in the table above are proposals; the first slice's plan fixed them, and they were kept for every later slice.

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
- The model is worked out at each run's start, as `ATTN_MODEL` is today.

**The CLI**

- `attn config list|get|set|unset [--repo <owner/repo> | --project <name>]`; `list` shows every option of the level with its value and origin.
- `attn task create` gains `--ready`, and `--backlog` for the other way: they override `task.start`, which is the state `task create` and the New task form start a task in (slice S12); agents' tasks start in the Backlog whatever it says.
- `project.dir` fills the New task form's directory; `attn task create` keeps using the directory it is run in.

**The page**

- `GET /api/settings` (with `repo` or `project`) answers the rows of the screen; `POST /api/settings` sets one value and `POST /api/settings/reset` removes one; `GET /api/repositories` lists the repositories seen (on tasks, on pull requests, or with a setting).
- A row whose value comes from a variable is read only at the user level.
- The Projects screen links each project to its settings.
- The order button of a task page writes `page.conversation-order`.

**The set-up command**

- Runs at the top of the worktree, for every kind of worktree (a `designer`'s or an `investigator`'s too, since they run the code).
- Not run again on a resume or a retry that reuses the worktree.
- Its slice settled how a failed set-up leaves the worktree, and whether it runs outside the one-at-a-time starts (decision 10, as built).

**The merge queue's options**

- Read on every round of the check, for the pull request's repository.
- `ci.nudges` is 0 to 10; 0 means never sent back, and a pull request that already had more nudges than a lowered limit gets no more.
- `merge.update-branch` is task main#98, which exists and is not built (section "As built", what is left open).

## The slices

Each is one pull request of type `builder`, named S1 to S13 in the order below; the numbers 0 to 12 of the first text are the slug's minus one.
The order changed on 7 Dec 2026, after S2 merged: S2 built one kind of value (a line of text), so S5 wrote the kinds "whole number" and "on or off" and S13 the kind "one of a fixed list", and the slices that use a kind waited for the one that wrote it (Firas's choice).
It replaces the order first drawn here.

| Slug | Task | What | Waited for |
|---|---|---|---|
| S1 | system-config#153 | The ADR in the repository (this file) | nothing |
| S2 | system-config#154 | Settings exist: `attn config`, and the default model | nothing |
| S3 | system-config#155 | The repository level | S2 |
| S4 | system-config#156 | The Settings screen | S3 |
| S5 | system-config#157 | Agents at once and keep awake (wrote `number` and `onoff`) | S2 |
| S6 | system-config#158 | Notifications (wrote `multichoice`) | S2, S5 |
| S7 | system-config#159 | The plan approval rule | S3, S13 |
| S8 | system-config#160 | The worktree set-up command | S3 |
| S9 | system-config#161 | The branch a task starts from | S3 |
| S10 | system-config#162 | The merge method | S3, S13 |
| S11 | system-config#163 | CI nudges and the checks time limit | S3, S5 |
| S12 | system-config#164 | New task defaults | S2, S13 |
| S13 | system-config#165 | The conversation order is remembered (wrote `choice`) | S2 |
| S14 | task 217 | This file brought up to what was built | S1 to S13 |

Not a slice: main#98, update an approved pull request before merging, after S3.
It is not built.

```
S2 ──┬── S3 repository level ──┬── S4 Settings screen
     │                         ├── S8 set-up command
     │                         ├── S9 starting branch
     │                         ├── S7 plan approval ........ also S13
     │                         ├── S10 merge method ........ also S13
     │                         ├── S11 CI nudges, limit .... also S5
     │                         └── main#98 update before merging (not built)
     ├── S5 agents at once, keep awake ── S6 notifications
     └── S13 conversation order ── S12 new task defaults
```

Each of S5 to S13 added its options to the list, and S4 shows them with no change of its own.

## The candidates

The brainstorm that came first listed every thing attn decides today in a fixed way, by number.
Its numbers are used above.
Seventeen were taken (decision 1), and 7 and 8 were built later by ADR 0013.
These were left, for the reason given.

**Left for later** (a real setting, waiting for a feature that does not exist yet, or for numbers):

| # | Option | Why it waits |
|---|---|---|
| 4 | Agents at the same time in one repository | No limit today (decided 26 Nov) |
| 9 | Run time limit for an agent | The feature does not exist |
| 14 | Branch name (`attn/task-<n>`) | Not asked for |
| 21 | How long an agent waits for CI, and how many rounds | It is a sentence of the instruction text (decision 2) |
| 22 | The merge queue on or off for a repository | On everywhere |
| 23 | How strict the check of a conflict resolution is (ADR 0009, decision 5) | Needs real numbers |
| 31 | Start the daemon at login | Not built |
| 33 | Default type of a new task | Not asked for |
| 34 | Tasks created by agents: always Backlog, or Ready once you approved their plan | Always Backlog today |
| 37 | Dark theme | Light only |
| 38 | The board's last project, type and "show closed" | In the address only |

**Built since, elsewhere** (taken from this list, by ADR 0013):

| # | Option | Where it is now |
|---|---|---|
| 7 | Hide your own MCP servers from agents | `permissions.mcp-servers`: a confined agent gets attn's server and the servers named there |
| 8 | Permissions (confinement to the working directory) | `permissions` (`confined` or `full`) and its lists, ADR 0013 |

**Fixed** (left as they are):

- 6, extra instructions for every agent: `~/.claude/CLAUDE.md` and the repository's `CLAUDE.md` already do this.
- 10, automatic retries when an agent stops without asking (2).
- 11, the `claude` program, 30, the page's port: they stay variables, for tests.
- 15, where worktrees are (`<store>/worktrees`), 16, a closed task's worktree with uncommitted changes (kept).
- 24, delete the remote branch after a merge: left to GitHub's own setting.
- 25, how often pull requests are checked (60 seconds), 39, the default period of `attn stats` (7 days).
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
- Every row shows the value that acts and where it comes from: `set here`, `from User`, `from Project x`, `default`, or `set by ATTN_MODEL for this daemon` (then read only at the User level).
- **Change** opens the field in place; **Reset** removes the value at this level, so the level below shows through.
- The User level adds the groups Notifications, Machine (agents at once, keep awake), New tasks and Page.
- The repository picker lists every repository attn has seen (from tasks and pull requests) plus those with a setting.

### B. Settings where the thing is (rejected)

```
/settings            the user's settings only
/projects            each project's row gains "Settings", opening its few options in place
/repositories        a new screen: every repository seen, each with its settings
```

- Nothing new to learn for projects, which already have a screen.
- Costs: three places, a new screen that holds only settings, and no one place that shows where a value comes from.
