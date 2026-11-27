# Architecture

The map of the system: what the parts are and how they fit. Keep it to one page. How a component works inside belongs in its code, not here.

## The loop

Every component exists to serve one of these steps.

1. The developer creates a task and marks it Ready (a task can wait in the Backlog first).
2. An agent starts on it without further action.
3. When the agent needs the developer, the task appears in the attention queue with what is being asked.
4. The developer answers. The agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

## Components

| Component | Owns | Status |
|---|---|---|
| Core | The database file and every operation on it | working |
| CLI | Argument parsing and output | working |
| Daemon | Its own description while it runs (`daemon.json`: pid, version, start time, port), the polling loop, the agent processes (first starts, resumes with an answer, and retries) and their pid files in `runs/`, the agent tool endpoint (MCP over HTTP, six tools: `ask`, `pull_request`, the docs tools `doc_write`, `doc_read`, `doc_list`, and `create_task`), the per-run tokens, each task's git worktree (created, reused, removed) and its branch (deleted after the worktree), the check of registered pull requests that closes a task once its pull request is merged, and the system notifications (an ask recorded, a task failed) | working |

Status is one of: planned, skeleton, working.

## How they connect

`CLI → Core → SQLite file`, `Daemon → Core`, `Daemon → claude process`, `claude process → Daemon (ask, pull_request, docs and create_task tools, MCP over HTTP) → Core`, `Daemon → git` (worktrees, through `src/daemon/git.ts`), `Daemon → gh` (pull request state, read only, through `src/daemon/github.ts`), `Daemon → notifier program` (through `src/daemon/notify.ts`), `CLI → daemon process` (`switch start` launches `switch daemon` in the background; `stop` signals it; `status` reads `daemon.json`). Dependencies point one way.

## Decisions

Dated, one line each, newest last: what was chosen and why.

- 2026-11-25 — Language: TypeScript on Node (current LTS), because one language serves the CLI, the daemon and later the GUI.
- 2026-11-25 — Store: SQLite through Node's built-in `node:sqlite` with plain SQL, because two tables need no ORM and no database server.
- 2026-11-25 — Agent tool: MCP over HTTP, served by the daemon, using the official MCP SDK, because Claude Code connects to it headless and a token per run identifies the calling task.
- 2026-11-25 — Launching the agent: `claude -p` with `--session-id` on the first turn and `--resume` after, because the session survives restarts and long gaps.
- 2026-11-25 — CLI: Node's built-in argument parser, because four commands need no framework.
- 2026-11-25 — Tests: vitest.
- 2026-11-25 — Layout: one package, npm, no monorepo; split when the GUI arrives.
- 2026-11-25 — One core module owns the database and holds every operation; the CLI and the daemon's MCP endpoint both call it, and nothing else touches the tables.
- 2026-11-25 — The agent runs with `--dangerously-skip-permissions`; confinement is a later slice.
- 2026-11-25 — The agent's output goes to one log file per task, `logs/task-<id>.log` in the data directory.
- 2026-11-25 — A Failed task records a short reason, shown by `switch tasks`.
- 2026-11-26 — The agent's model is the task's own (`switch create --model`, passed to Claude Code as written and not checked), else `SWITCH_MODEL`, else Claude Code's default; every run of a task uses the same one.
- 2026-11-25 — The agent learns the ask protocol from a short fixed instruction appended to its system prompt, kept in one file (`src/daemon/instructions.ts`).
- 2026-11-25 — After `ask`, the tool's reply tells the agent to stop; the daemon waits for the process to exit by itself and never kills it for asking.
- 2026-11-25 — A task has at most one open ask; a second `ask` while one is open is refused (a unique index guarantees it).
- 2026-11-25 — An ask contains only the question text.
- 2026-11-25 — The tool endpoint listens on 127.0.0.1 on a free port picked at each daemon start.
- 2026-11-25 — The agent keeps the developer's own MCP servers; Switch's server is added alongside them (no `--strict-mcp-config`).
- 2026-11-25 — Answering puts the task back in Ready; the daemon resumes rather than starts fresh because the task has an answered ask it has not delivered yet.
- 2026-11-25 — The answer reaches the agent inside the resume prompt (the question, then the answer); there is no tool for reading answers.
- 2026-11-25 — When the daemon is free, tasks waiting to resume go before tasks never started.
- 2026-11-25 — A session that cannot be resumed makes the task Failed with the reason, by the existing rule; no automatic fresh-session fallback and no automatic retry.
- 2026-11-25 — The developer answers with `switch answer <ask> "text"`, or `--file <path>` (`-`: standard input) for a longer answer, exactly one source; no editor. The answer is stored as written, trimmed at both ends.
- 2026-11-25 — A task can be closed only when no agent is running on it (Attention, Ready or Failed); closing a Doing task is refused.
- 2026-11-25 — Closing leaves an open ask's row unchanged; `switch asks` lists only asks whose task is in Attention.
- 2026-11-25 — Two closing states: Done (the work is accepted, `switch close`) and Dropped (the task is abandoned, `switch close --drop`).
- 2026-11-25 — `switch tasks` shows open tasks; `switch tasks --all` adds Done and Dropped.
- 2026-11-25 — Install: an npm-packed tarball installed globally (`npm run install-global`), a copy rather than a symlink, because the running daemon must not change when the checkout is rebuilt. The build records the git commit in `dist/build-info.json`, and `switch --version` prints it.
- 2026-11-25 — Before schema steps are applied to an existing database, it is copied to `backups/switch-v<old version>-<UTC time>.db` with `VACUUM INTO` (consistent under the write-ahead log, unlike a file copy); if the copy fails the upgrade is refused; the five newest copies are kept.
- 2026-11-25 — Each task records the directory its agent works in: `switch create --dir <path>`, or by default the directory `switch create` was run in, so the directory belongs to the task rather than to wherever the daemon was started.
- 2026-11-25 — The directory is made absolute when the task is created and must be an existing directory, or `create` refuses; the check lives in the core so every caller gets it.
- 2026-11-25 — If the task's directory no longer exists when its agent is about to start or resume, the task is Failed with `working directory not found: <path>`; no agent is started.
- 2026-11-25 — Tasks created before directories were recorded have none and run in the daemon's directory, as before.
- 2026-11-25 — `switch retry <task-id>` puts a Failed task back to Ready and clears its failure reason; only Failed tasks can be retried. Retrying is always the developer's action: no automatic retries, no retry limit.
- 2026-11-25 — A retry resumes the task's session (`--resume`) with a fixed prompt saying the previous run was interrupted (in `src/daemon/instructions.ts`); `switch retry --fresh` clears the session id instead, so the task starts over like one never started, without memory of earlier asks.
- 2026-11-25 — A task description can be given as `switch create --file <path>` (`-`: standard input) instead of as text, exactly one source; it is stored as written, trimmed at both ends. Lists show its first non-empty line without a leading `#`. No schema change: the column has no length limit.
- 2026-11-25 — When a task's directory is inside a git repository, its agent works in a worktree of its own, `worktrees/task-<id>` in the data directory, on a new branch `switch/task-<id>`, so the agent never edits the main checkout. Other directories behave as before. A task created in a subdirectory of the repository starts in the same subdirectory of the worktree.
- 2026-11-25 — The branch starts from the remote's default branch after a `git fetch` (`origin/HEAD`, else `origin/main`), or from the checkout's `HEAD` when there is no remote or the fetch fails.
- 2026-11-25 — The daemon creates the worktree on the first run that finds none recorded (normally the first start; also a retry after creation failed), records it on the task, and reuses it on every resume and retry. A worktree that cannot be created fails the task (`could not create worktree: <git's message>`); a recorded one that is missing fails it too (`worktree not found: <path>`).
- 2026-11-25 — Once a task is Done or Dropped, the daemon removes its worktree on its next poll, only if it has no uncommitted changes (untracked files count); otherwise it is kept and a line says so once per daemon run. The daemon never pushes. (Superseded 2026-11-26 for the branch: see below.)
- 2026-11-25 — Git is run as `git -C <dir>` with argument arrays, no shell, asynchronously, with credential prompts off.
- 2026-11-25 — `switch show <task-id>` prints one task in full: its state, creation time (local, to the minute), the failure reason, directory, worktree and branch when recorded, the full description, then every ask in order with its answer. Asks are headed by their label, the one `switch answer` takes. Plain text, no colours, no pager; the agent's log is not shown.
- 2026-11-25 — A task that runs in a worktree gets a second instruction block after the first, the code routine, with its branch filled in: read the repository's rules, plan and get approval through `ask`, implement with tests on the branch, push and open a pull request with `gh`, report through `ask`. Other tasks keep only the first block. Every run of a task (first start, resume, retry) gets the same text. One fixed routine, no task types.
- 2026-11-25 — The plan needs approval before any file is changed, unless the task description says the plan is approved in advance.
- 2026-11-25 — The agent pushes its branch and opens the pull request itself when the repository has a remote; it never merges or closes anything. The daemon never pushes, opens pull requests or checks their state. (Superseded 2026-11-26 for checking their state: see below.)
- 2026-11-25 — The repository's own rules (`CLAUDE.md`, else `README.md`) outrank the routine where they are stricter.
- 2026-11-26 — The daemon runs in the background: `switch start` launches `switch daemon` detached, with the caller's environment, its output appended to `daemon.log` in the data directory; `switch stop` sends SIGTERM and waits for it to exit; `switch daemon` stays as the foreground form. The running daemon describes itself in `daemon.json` (pid, version, start time, port), written once it is up and removed when it stops; `daemon.pid` stays the lock. No login item, service manager, log rotation or restart on crash: after a reboot, run `switch start` again.
- 2026-11-26 — A run interrupted by the daemon stopping is resumed, not failed: on stop, the killed agent's task goes back to Ready with its session (`Task <id>: interrupted, will resume`), and at start every task found in Doing (the daemon crashed or was killed) is put back the same way. The next run resumes the session like `switch retry`. A run that ends by itself (no ask, non-zero exit, could not start) still ends Failed; no automatic fallback when the session cannot be resumed.
- 2026-11-26 — A Ready task with a session id and no undelivered answer is a retry, whether `switch retry` or an interruption put it there; no schema change. When the daemon is free, tasks with a fresh answer go first, then retried tasks, then tasks never started. The start line counts Ready tasks with a session: `N task(s) will resume`.
- 2026-11-26 — An answer is stamped delivered when the run carrying it asks again or ends by itself, not when the task is claimed, so a run interrupted before the agent read it carries the same answer next time.
- 2026-11-26 — Each run records its agent's pid and session id in `runs/task-<id>.pid`, removed when the run ends. At start, the daemon stops (SIGTERM, then SIGKILL) each recorded process still alive whose command line names that session, before any task is made Ready, so one session never gets two agents; a reused pid is left alone.
- 2026-11-26 — A seventh state, Backlog: a task written but not yet released. `switch create --backlog` creates one there (without the option, `create` makes a Ready task as before); `switch ready <task-id>` moves a Backlog task to Ready and refuses any other state. There is no way back to Backlog. A Backlog task can be closed (`close`, `close --drop`) and is listed by `switch tasks` with the open ones. The daemon claims only Ready tasks, so it needs no change.
- 2026-11-26 — Right after removing a closed task's worktree, the daemon deletes its branch with `git branch -d`, in the repository of the task's directory. git deletes it only when every commit on it is in its upstream (the agent pushes with `-u`), or in the checkout's `HEAD` when it has none, so no work is lost. A branch git refuses to delete is kept and stays recorded, with one line giving git's reason; it is not tried again. A deleted branch is cleared from the task. Branches of tasks whose worktree was removed before this change are not touched.
- 2026-11-26 — The daemon runs several agents at the same time, up to a limit: `--max-agents` on `switch start` and `switch daemon`, else `SWITCH_MAX_AGENTS`, else 10. A value that is not a whole number of 1 or more is refused before anything starts. The limit is fixed for the daemon's run and written to `daemon.json`; `switch status` shows it (`up to 10 agents`, `doing 2 of 10`). No priorities and no per-repository limit.
- 2026-11-26 — Two tasks never run at the same time in the same directory. A running task without a worktree keeps its directory busy, and the claim passes over a Ready task without a worktree whose directory is busy; the daemon gives the claim the busy directories and the claim stays one transaction. Tasks with a worktree are never passed over. "The same directory" is the same stored path: nested directories and symlinks to one directory are not detected.
- 2026-11-26 — The order of picking is unchanged with several agents: tasks with a fresh answer, then retried or interrupted tasks, then tasks never started. A task passed over for its directory keeps its place and is first again once the directory is free.
- 2026-11-26 — Agents are started one after the other inside the poll, so two worktrees are never being added to the same repository at once; a slow `git fetch` delays the starts behind it, not the agents already running.
- 2026-11-26 — The agent registers each pull request it opens with a second tool, `pull_request` (the link, on the calling task, identified by the run's token like `ask`). Only `https://github.com/<owner>/<repo>/pull/<number>` is accepted; the same link twice is not an error. Unlike `ask`, its reply does not tell the agent to stop.
- 2026-11-26 — Pull requests are watched by one check inside the daemon, not by a process per task or a separate watcher: the job holds no state of its own (the database and GitHub have it all), so a missed merge is only late, and the daemon stays the one owner of state changes nobody typed. Webhooks were left out: they need a public address and setup per repository.
- 2026-11-26 — The check asks `gh pr view <url> --json state` for each open pull request of an open task, about once a minute and once at daemon start, on its own timer so a slow `gh` never delays starting an agent. `gh` is run with argument arrays, no shell, a 30-second limit, through `src/daemon/github.ts` only (`SWITCH_GH_BIN` replaces the program). A missing or failing `gh` is said once per outage and tried again; it never fails a task.
- 2026-11-26 — A task is closed as Done when at least one of its pull requests is merged, none is still open, and no agent is running on it (any open state but Doing). This is decided from the database on every poll, before the next task is claimed, so a task merged while its agent ran closes when the agent stops. An open ask stays as it is; the worktree goes by the existing cleanup.
- 2026-11-26 — A pull request closed without merging is recorded and no longer watched; alone it never closes the task. Review comments are not watched. The daemon still never pushes, opens, merges, closes or comments on pull requests.
- 2026-11-26 — The daemon shows a system notification when an ask is recorded (`Switch — task 4 needs you (ask 7)`, the number `switch answer` takes) and when a task becomes Failed (`Switch — task 4 failed`); the message is the first non-empty line of the question or the reason, cut at 120 characters. On macOS it runs `osascript` with the text passed as arguments, never pasted into the script, so no dependency is added; on other systems nothing is sent by default. `SWITCH_NOTIFY_CMD=<program>` replaces the notifier (run with the title and the message), `SWITCH_NOTIFY=off` disables it. The notifier is started without waiting, and its first failure is said once in the daemon's output. No sounds, no click actions, nothing from the CLI.
- 2026-11-26 — An ask is named `<task id>-<n>` (`3-1`: task 3's first ask), so asks read as belonging to their task. The label is derived, the count being the ask's position among its task's asks, so there is no schema change; the row id stays internal. `switch asks`, `show`, `answer` and the daemon log use the label, and `answer` accepts only that form.
- 2026-11-26 — One store per user (ADR 1): every project's tasks, asks and pull requests live in the one database in `SWITCH_HOME`, served by the one daemon; a schema step upgrades every project at once. Nothing is stored in the repositories Switch works on.
- 2026-11-26 — Every task belongs to exactly one project (ADR 2), enforced by the schema (`project_id NOT NULL`, a foreign key). A project has a name of 1 to 32 lowercase letters, digits and hyphens, unique among all projects, archived ones included. Projects record no repositories and no settings.
- 2026-11-26 — A default project, `default`, is created by the schema step and takes every existing task; it is marked in the store, not recognised by name, so renaming it keeps its role. It is never archived or removed. `switch create` without `--project` uses it; no current project, nothing guessed from the directory.
- 2026-11-26 — A project with no task of any state (and, since 2026-11-27, no doc) can be removed; any other can only be archived (refused while it has a task not Done or Dropped), which hides it from `project list` and its tasks from `switch tasks` unless `--all` is given, and can be restored. Creating a task in, or moving one into, an archived project is refused.
- 2026-11-26 — A task keeps its global number for life and is shown as `<project>#<number>` in `tasks`, `show`, `asks` and `create`; commands take the bare number. `switch move` changes only the task's project, in any state, also while an agent runs: number, branch, worktree, log, asks and pull requests stay. The daemon claims Ready tasks from every project alike.
- 2026-11-27 — Docs (ADR 2) are rows of a `docs` table in the one database, never files: a global number, a title, a Markdown body, the project, an optional task, who last wrote it (`developer` or `agent`), created and updated times. No history, folders, links, search or rendering. A body is at most 200,000 characters, a title one line of at most 200; both are trimmed and checked in the core, so the CLI and the tools refuse the same things.
- 2026-11-27 — Titles are unique within their place: a project's own docs, and one task's docs (two partial unique indexes). `switch doc add` refuses a taken title; an agent's `doc_write` replaces the doc instead.
- 2026-11-27 — A task doc's project always equals its task's, kept by the database: triggers refuse a doc that disagrees and carry a task's docs along when its project changes, so `move` needs no code for it. A later step that rebuilds `tasks` must recreate the trigger `tasks_move_docs`.
- 2026-11-27 — Agents reach docs through three tools identified by the run's token, none of which tells the agent to stop: `doc_list` and `doc_read` cover every doc of the task's project (other tasks' docs read only; a doc outside the project reads as nonexistent), and `doc_write` writes on the agent's own task (default) or among the project's own docs.
- 2026-11-27 — The code routine's plan is a task doc titled `Plan`, and the approval ask is a few lines naming it; the final report stays in the ask. The base instruction says long material goes in a doc named by a short ask, and to list the project's docs before starting.
- 2026-11-27 — Agents create tasks with one tool, `create_task`, identified by the run's token like `ask`: a description, and optionally a project, a directory and a model. What is left out comes from the calling task: its project, its directory (the one it was created with, never its worktree; a relative directory is taken from it), and no model. The checks are the core's, the same as `switch create`. The reply gives the new task's label and does not tell the agent to stop.
- 2026-11-27 — A task created by an agent is always in Backlog; only the developer makes it Ready. There are no tools to list, read, change or close tasks.
- 2026-11-27 — A task records the task whose agent created it (`created_by`, nullable, no table rebuild); `switch show` says `Created by: <project>#<n>` and `switch tasks` ends the line with `(from <project>#<n>)`.
- 2026-11-27 — One task may create at most 20 tasks, closed ones counted, so a confused agent cannot flood the backlog; the 21st is refused with a message saying so.
- 2026-11-27 — The agent's instruction text does not mention `create_task`: the tool's own description is enough, and agents use it when their task asks for it.
