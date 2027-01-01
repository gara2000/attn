# Agents

## Tasks in a git repository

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

## Watching an agent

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
A run that ends on a network error of its request to the API (the API server cannot be reached, an `API Error` naming `ENOTFOUND` and the like) is started again too, on its session, up to 3 times in a row, after 30 seconds, 2 minutes and 5 minutes.
The task stays Doing meanwhile, and its conversation gets the line `The agent's request failed on a network error; sameboard will start it again in 30 seconds (1 of 3).`
After the third retry it ends Failed with the error and you are notified; an expired login or any other error is never retried.
During the wait the task keeps its place among the agents (`agents.max`), a pause acts at once, and a hold that begins meanwhile holds the retry as it holds every start: the task goes back to Ready with the hold's line and resumes when the hold lifts.
To close it during the wait, pause it first: as for any agent at work, a task in Doing cannot be closed.
Nothing else is retried for you: an error from Claude Code, an exit code, an agent that could not start all fail the task at once.
The network error above is the one error from Claude Code that is retried.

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
To give confined agents one of your own servers, name it in `permissions.mcp-servers` ([settings](page.md#settings)): only those you name are passed, beside sameboard's.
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
To give agents full permissions, set `permissions` to `full` for yourself, a repository or a project ([settings](page.md#settings)): you are shown what that means and asked to type `yes`.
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
`sameboard task create --model <name>` picks the model for that task (`opus`, `sonnet`, a full id: passed to Claude Code as written, not checked); without it the model comes from your [settings](page.md#settings), and without one Claude Code's default.
Every run of a task, including resumes and retries, uses the task's model; `sameboard task show` prints it (`Model: default` when none is set).
`sameboard task edit <task-id> --model <name>` changes it for an open task (Backlog, Ready, Doing, Attention or Failed), and `--default-model` clears it; the task's next run uses it.
An agent already at work is not touched: it finishes its run on the model it started on, and the new one applies when the task resumes or is retried.
A model Claude Code rejects fails the task, and `sameboard task list` shows Claude Code's message.

## Rules for your agents

Rules are standing instructions of yours, one line each, that every agent in scope is told at each run.
Set them for yourself (every agent), for a project (every agent of its tasks) or for a repository (every agent working in it):

```
sameboard config set rules "Never mention sameboard in anything you write outside it"
sameboard config set rules "Write pull requests in English" --project work
sameboard config set rules "Use conventional commits" --repo acme/app
sameboard config get rules --project work        # each rule with the level it comes from
sameboard config unset rules "Write pull requests in English" --project work   # removes that one, typed exactly
```

The Settings screen does the same, under Agents, at each level.
A rule is one line of at most 500 characters, and a level holds at most 20.
The levels add up: an agent is told your rules, then its project's, then its repository's, each level in the order you set them, and a rule at two levels once.
A task whose repository has not been seen yet (before its first start, or in a directory with no GitHub remote) gets no repository's rules.
They come at the end of the agent's instructions, under the heading "**The developer's rules.**", which tells it to follow each throughout the task, inside sameboard and outside it, and that where one is stricter than the instructions above or the repository's own rules, it wins.
The agent is not told which level a rule comes from.
You see which rules reach a task, each with its level, in `sameboard task show <task-id>` (under `Rules:`, one per line) and in the section **Rules** of its page; a human task has none.
A rule added or removed reaches a task at its next run, a resumed one included.
Sameboard does not check that an agent followed a rule, and does not change what sameboard itself writes (the branch `sameboard/task-<n>`, the footer of a review reply).
No agent tool reads or changes rules, and `sameboard type show --instructions` shows none: it has no task.

## What the agent does on a code task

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
   The setting `plan.approval` says the same for every task of a repository, a project or yours (see [Settings](page.md#settings)).
   The plan is written either way.
3. Once the plan is approved, or needs no approval, it makes the change with tests on the task's branch and runs the repository's checks.
4. It commits, pushes the branch, opens a pull request with `gh pr create` and registers it on the task.
   With no remote, it skips the push and the pull request and says so.
5. It reports through `ask`: what it did, the pull request link, how to check it by hand.
   When it went ahead without your approval of the plan, one line says so and names the `Plan` doc.

If your answer asks for changes, it makes them on the same branch and reports again.
It never merges the pull request; that is yours.

## What the agent does on an investigator task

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

## What the agent does on a designer task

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

