# Install and upgrade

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
The address printed ends in `#key=…`, the page's key (see [The page](page.md#the-page)).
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

