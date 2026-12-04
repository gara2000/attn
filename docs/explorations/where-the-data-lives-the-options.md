# Where the data lives: the options

Status: **decided 26 Nov 2026**, see `adr/0002 Where the data lives` and `adr/0003 Project, task and doc`. The decision differs from the recommendation below on two points: projects are created by the user and not tied to a repository, and docs live in Switch's store. Written 26 Nov 2026. It must be settled before stage C (the board needs to know what a "project" is) and before B8 (where notes go). See `roadmap/Path to self-hosting`.

## What "the data" is

Five kinds, and they do not all have to live in the same place.

| Kind | Examples | Nature |
| --- | --- | --- |
| Working state | tasks, asks, pull requests, task documents (C5) | Changes every few seconds, written by the daemon and the CLI at the same time, never reviewed |
| Runtime files | agent logs, per-run config, worktrees, database backups, the daemon's pid | Belongs to this machine, can be large, safe to lose |
| Planning notes | one-pager, roadmap, decisions | Written by people, change slowly, agents must read them |
| Settings | model, number of agents, notifications | Some belong to the machine, some to a project |
| The code | the repository | Already in git |

## Today

Everything is in one directory, `~/.switch` (or `SWITCH_HOME`): one database, one daemon. A task only records the directory its agent works in. There is no notion of a project, and planning notes are in NoteCove.

```
~/.switch/
  switch.db        tasks, asks
  logs/  runs/  worktrees/  backups/
        ▲
        │ one daemon
        ├── task 12 → ~/work/switch        (worktree)
        ├── task 13 → ~/work/agentmesh     (worktree)
        └── task 14 → ~/notes              (plain directory)
```

## The options

### Option 1 — One store, one daemon, no projects (today)

Keep it as it is. The board shows one list; at most it can be filtered by directory.

- **For:** nothing to build. One attention queue, one limit on agents, one page, one notification source. A task needs no repository.
- **Against:** with three repositories the board mixes everything. Nowhere to put a setting that belongs to one repository (its default model, its branch to start from). Nothing to attach notes to.

### Option 2 — One store, one daemon, projects as a label on tasks

Still one database and one daemon. A **project** is a named thing tasks belong to, normally one repository. The board, the queue and the notes page can be filtered by project; a project can carry settings.

```
~/.switch/switch.db
  projects:  switch → ~/work/switch      agentmesh → ~/work/agentmesh
  tasks:     12 (switch)   13 (agentmesh)   14 (no project)
        ▲
        │ one daemon, one attention queue, one page
```

Two ways to get projects:

- **2a, derived:** the project is the git repository the task was created in, found automatically. No command to learn. A task outside a repository has no project.
- **2b, declared:** `switch project add switch ~/work/switch`, then `switch create --project switch`. Allows a project of several repositories and a project without a repository, at the price of a registration step.
- **For:** keeps everything option 1 has (one queue across all work, which is the reason the product exists). Adds grouping and per-project settings with one column or one small table. Moving between the two ways later is cheap.
- **Against:** all projects share one database file: one upgrade, one backup, no way to hand a single project to someone else. A work project and a personal one sit in the same file (a second `SWITCH_HOME` already solves that).

### Option 3 — One store per project, one daemon

Each project has its own database and runtime files, either under `~/.switch/projects/<name>/` or in the repository. One daemon opens all of them.

```
~/.switch/projects/switch/switch.db      logs/ worktrees/
~/.switch/projects/agentmesh/switch.db   logs/ worktrees/
        ▲            ▲
        └── one daemon ──┘   one page, built by reading every store
```

- **For:** a project can be deleted, moved or backed up alone. A broken database touches one project.
- **Against:** task numbers repeat (task 4 of which project?), so every command needs a project name. The attention queue and the board must merge several databases. A schema upgrade has to succeed on every store. Tasks without a project need a store of their own. More code for a benefit one developer on one machine rarely needs.

### Option 4 — A `.switch/` directory in each repository, one daemon per project

Like git: the data is found by walking up from the current directory, and `switch start` in a repository starts that repository's daemon.

```
~/work/switch/.switch/switch.db      ◀── daemon A
~/work/agentmesh/.switch/switch.db   ◀── daemon B
```

- **For:** nothing to register; the commands "just work" where you stand. Projects are fully isolated. Deleting the repository deletes its tasks.
- **Against:**
  - **Several attention queues.** You are back to checking each project, which is the problem Switch exists to remove. One page and one notification stream would need a second program above the daemons.
  - **No shared limit.** Three projects with three agents each is nine agents; the limit that protects the machine and the account is per daemon.
  - **The agent sits next to the data.** It runs with full permissions in that repository and could read or damage the database and other tasks' logs. Worktrees of the repository inside the repository need ignore rules.
  - **Daemons to keep track of:** which are running, on which version, after a reboot.
  - **Tasks without a repository** have nowhere to go.

### Option 5 — Tasks as files committed in the repository

Each task is a Markdown file in the repository, state included, versioned with the code.

- **For:** history and review of tasks for free; works without a daemon for reading; shared through git with other people.
- **Against:** every state change is a commit, or the files are always dirty. Each worktree has its own copy of the task files, so an agent sees stale states and its branch carries task changes into its pull request. Two writers at once (daemon and CLI) need locking that SQLite gives for free. Asks and answers arriving every minute do not fit a commit history.

## Comparison

|  | 1 Today | 2 Label | 3 Store per project | 4 Per repository, daemon each | 5 Files in git |
| --- | --- | --- | --- | --- | --- |
| One attention queue for everything | yes | yes | yes, by merging | **no** | no |
| One limit on running agents | yes | yes | yes | **no** | no |
| Group and filter by project | no | yes | yes | yes | yes |
| Settings per project | no | yes | yes | yes | yes |
| Tasks outside a repository | yes | yes | awkward | **no** | no |
| Agent kept away from the data | yes | yes | yes if central | **no** | no |
| Move or delete one project alone | no | no | yes | yes | yes |
| Work to build from today | none | small | large | large | very large |

## The planning notes are a separate question

Whatever is chosen above, the notes do not belong in the database. Three places are possible:

- **In the repository, under **`**docs/**` (what B8 plans). Agents read them in their worktree with no tool, they are versioned and reviewed with the code, and they survive Switch itself. The notes page (C6) only renders them. Editing a note is a commit.
- **In Switch's database.** Editable from the page at once, but agents need a tool to read them, and they are tied to one machine.
- **In **`****~/.switch/projects/<name>/notes/****`**.** Plain files outside the repository: easy to edit, but not versioned and invisible to agents unless they are told where to look.

Task documents (C5: an agent's plan or report) are different again: they belong to one task, are written through a tool and must not end up in the pull request, so they go with the working state.

## Recommendation

Four decisions, each with a proposed answer.

1. **Where the working state lives: one central store** (`~/.switch`, option 1 and 2). The single queue and the single agent limit are the product; options 4 and 5 give them up, and option 3 pays a lot of code to get them back.
2. **How many daemons: one.** A second, separate world (work and personal) is a second `SWITCH_HOME`, which already works.
3. **Projects: yes, as a label (option 2), starting derived (2a).** The project of a task is the repository it was created in. That gives the board its grouping and the notes page its `docs/` folder with no new command. Declared projects (2b) come when a project needs to span repositories.
4. **Notes: in each repository's **`**docs/**`, rendered by Switch. Settings follow the same split: machine settings in `~/.switch`, project settings in a file in the repository, when the first one is needed.

```
~/.switch/                         one daemon, one queue, one page
  switch.db   (tasks carry their project = their repository)
  logs/ runs/ worktrees/ backups/

~/work/switch/                     ~/work/agentmesh/
  docs/        planning notes        docs/
  CLAUDE.md    rules for agents      CLAUDE.md
```

What this gives up: handing one project's tasks to someone else, and keeping tasks when the machine is lost (a backup of one file covers that). Both point to the same later step, a shared server, and none of the local options would have provided it.

## If the recommendation is taken

- A small slice before C1: record the repository root on each task when it is created, and show and filter by it in `switch tasks`.
- B8 goes ahead as written.
- `ARCHITECTURE.md` gets one Decisions line per decision above.
