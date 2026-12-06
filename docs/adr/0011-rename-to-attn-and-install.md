# ADR 0011 Rename to attn and install

Status: **accepted**, 6 Dec 2026 (Firas). Decided in task business#120.

## Context

What exists today, and what constrains the design.

- **Install is from a git checkout only.** Node 24+, `npm install`, `npm run install-global` (build, `npm pack`, `npm install -g` the tarball). `package.json` says `"private": true`, version 0.1.0. Nothing is published.
- **The package is small and portable.** Four runtime dependencies, none native; the tarball is 306 kB (51 files, `dist/` only). Publishing to npm needs a name, no `private`, and a licence.
- **No licence yet.** Task business#117 decides it and is in Attention; there is no LICENSE file. Nothing can be published before it.
- **The name `switch` is a problem.** It is taken on npm (as are `switch-cli`, `switchd`, `switchboard`, `switch-ai`), it is a reserved word in the fish shell (`switch start` is a syntax error there), it is a Homebrew cask, and it is close to unsearchable.
- **The name is everywhere.** 1,401 lines in 135 of 210 files: the command, 11 `SWITCH_*` variables (236 mentions), the data (`~/.switch`, `switch.db`, backups `switch-v…db`, `~/.local/state/switch/daemons`), the agent tools (`mcp__switch__…`, named in the instruction text every agent reads), the branch prefix `switch/task-N`, notification titles, the page, the docs.
- **Upgrade is unguarded.** `npm i -g` replaces the files under a running daemon. The first command of the new build applies its schema steps (after the existing backup, `VACUUM INTO backups/`) while the old daemon keeps running on the store. An older build opening a newer store does not refuse (`migrate` returns when `user_version >= MIGRATIONS.length`).
- **Restarting is safe.** Stopping the daemon puts working tasks back to Ready; the next start resumes their sessions.
- **No prerequisite is checked.** With `claude` missing the daemon starts and each task fails with `could not start: spawn claude ENOENT` (tried). On an older Node, `npm i -g` only warns and the program would die on `import "node:sqlite"` before any of its code runs. `claude auth status` prints JSON with `loggedIn`, and `gh auth status` exits non-zero when logged out (both tried, Claude Code 2.1.323).
- **The first run says nothing.** `switch` alone prints over 100 lines of usage; `start` on a fresh store prints the page's address, opens nothing, suggests nothing.
- **Linux.** CI (`ubuntu-latest`) runs build, typecheck, `npm test` and the Playwright flows, green on main, all with the fake agent. No real task with the real `claude` has run on Linux; it could not be done from this task (no container runtime on the Mac). Known gaps: no default notifier and no keep-awake (both macOS programs), and daemon listing uses `ps -o lstart=`, which BusyBox lacks. Windows is untested and `ps` and signals are used throughout.
- **Agents run with full permissions.** What a stranger is told or asked before the first agent starts is task business#118's decision, not this one's.
- **Rules that bind the slices.** A change to the instruction text needs its plan approved first. Agents never run `npm run install-global` and never publish.

## Decisions

1. **Rename completely to `attn`, before anything is published.**
   The product, the npm package and the command share one name. Free on npm on 6 Dec 2026, no command of that name on PATH, no Homebrew formula or cask.
   Why: a rename will never be cheaper (nothing published, one user), and it removes the npm, fish, Homebrew and search problems at once. Attention is the product's central idea.

2. **Channel: npm only, for now.**
   `npm i -g attn`. `npx attn` works for a look; the daemon should run from an installed copy.
   Why: one slice gets to one command, and the package is already npm-shaped.

3. **Platforms: macOS supported; Linux stated once one real task has run there; Windows refused.**
   `package.json` declares `os: darwin, linux`, so npm refuses Windows with a clear error (WSL counts as Linux). An investigation runs one real task on Linux; the README then says what works.
   Why: CI suggests Linux mostly works, and saying so costs one run; the niche is on macOS.

4. **Releases: a GitHub workflow publishes when a version tag is pushed, after the developer's approval.**
   The developer runs `npm version <minor|patch>` and pushes the tag. The workflow builds, tests and publishes with npm's trusted publishing (no token stored), held by a protected environment until the developer approves. Release notes are generated from the merged pull requests.
   Why: publishing stays the developer's action, no npm login sits on the machine where agents run with full permissions, and the published build is CI's, not a laptop's.

5. **Upgrade: guards and a restart command; the user restarts.**
   Upgrade is `npm i -g attn@latest`, then `attn restart` (stop, start; tasks resume).
   A build that finds a daemon of another build running refuses to apply schema steps and says to restart. An older build refuses a newer store and says to upgrade. `attn status` and the page say when the installed build differs from the running one.
   Why: it closes both holes with the least hidden behaviour; the backup before a schema step stays as it is.

6. **Prerequisites: `attn doctor`, and `attn start` runs the same checks and refuses on a blocking one.**
   Blocking: Node below 24 (checked before anything else loads), `claude` missing, `claude` not logged in, `git` missing. Each prints one line saying what to run.
   Warning only: `gh` missing or logged out ("pull request features are off"), a Claude Code older than the one attn was checked against.
   `attn start --skip-checks` starts anyway.
   Why: a newcomer learns what is missing before the first task fails, and `doctor` is what to ask a stranger to paste.

7. **First run: a guided first task, `attn try`.**
   In a git repository it runs the checks, starts the daemon if needed, creates a ready-made `investigation` task ("what this repository is, how to build and test it") and opens the page on it. `attn` alone on a fresh store prints a short welcome naming `attn try`.
   The README's first screen is three lines: `npm i -g attn`, `cd your-repo`, `attn try`.
   Why: an investigation changes nothing in the repository, needs no `gh`, and ends with a doc and a hand-back to answer, so the newcomer sees the whole loop in minutes.

8. **Start at login: out of scope.**
   It stays a deferred slice. The README says to run `attn start` after a reboot.
   Why: not needed for a first run, and a launchd service breaks quietly when `claude`, `gh` or Node move.

## Rejected

- **Keeping the name Switch with another package name** (`switch-agents`, a scoped name) and a second command for fish users: the name installed would not be the product's, and it stays unsearchable.
- **Renaming later**: it would add a deprecated npm package and every user's store, variables and habits.
- **A Homebrew tap now**: a second repository, a formula to bump per release and a second upgrade path. Recorded as a follow-up for when prospects lack Node 24.
- **A standalone binary**: a build per platform, macOS signing and notarisation, and rework of how the CLI launches the daemon and finds the web files.
- **macOS only**, or **Linux first-class now** (default notifier and keep-awake on Linux): the first leaves Linux users to find out, the second spends two slices on a secondary audience.
- **Publishing from the developer's machine by script**: an npm login beside full-permission agents. **Publishing on every merge**: publishing stops being the developer's action.
- **An `attn upgrade` command**: it must know how attn was installed and run the package manager itself. **A daemon that restarts itself**: a detached process relaunching itself, possibly hours late.
- **Checks in `start` only**, or **warnings only**: no way to ask "is my setup right", or tasks still failing one by one.
- **Printed hints only**, or **a first-run panel on the page**: the first leaves the newcomer to pick a task that may need `gh` or CI; the second is the largest to build.
- **`attn start --at-login`** (launchd): see decision 8.

## Consequences

- The install work waits for the rename: three rename slices come first.
- The developer's own store, variables and habits change name. During the rename the old names are still read; a last slice removes that.
- Open pull requests on `switch/task-N` branches must keep being recognised until they are merged.
- Publishing depends on the licence (business#117) and on a LICENSE file in the repository.
- Three new commands (`doctor`, `restart`, `try`) and one option (`start --skip-checks`).
- A newcomer still needs Node 24+; the check says how to get it. Homebrew remains the answer if that turns people away.
- The first-run slice leaves a place for what business#118 decides about permissions (a line of consent or a safe default before the first agent starts).
- Not checked, and the developer's to check: trademarks, a domain, a GitHub organisation name, and npm's rule against names too close to existing ones, which only shows at publish time.

### The developer's own steps

Agents do none of these.

1. Now: reserve `attn` on npm (publish a placeholder, or the first real version), since the name is only free until someone takes it.
2. After each rename slice merges: `npm run install-global`, restart the daemon; after the first, set `ATTN_*` variables in place of `SWITCH_*` and move the store when told how.
3. Optional: rename the GitHub repository (GitHub redirects the old address).
4. Once: configure npm trusted publishing for the repository's release workflow, and a protected GitHub environment with the developer as required reviewer.
5. Each release: `npm version <minor|patch>`, push the tag, approve the workflow run.
6. For the Linux investigation: provide a Linux machine or a container runtime, and a `claude` login in it.

## Smaller points settled by the agent

- **Spelling.** `attn` in code, commands and the package; "Attn" at the start of a sentence in prose.
- **Old names during the rename.** The first rename slice reads `ATTN_*`, else `SWITCH_*`; and uses `~/.attn`, else an existing `~/.switch` in place (the same for `attn.db` and `switch.db`). The third slice removes this and says how to move the store. Nothing is moved without the developer.
- **Versions.** Semver below 1.0: a minor for a schema step or a change in what the user types or sees, a patch for fixes. Tags are `vX.Y.Z`.
- **`attn --version`** keeps its form: `attn 0.2.0 (abc1234)`, the package version and the commit, which for a published build is the tag's commit.
- **No update check over the network.** attn calls nothing outside; the README and the release notes say how to upgrade. This keeps "nothing sent anywhere" true.
- **npm provenance** is on for published builds (it comes with trusted publishing).
- **`npx attn`** is not blocked and not promoted: the README tells people to install.
- **The Node check** lives in a small entry file that imports nothing needing Node 24, so its message is the one seen.
- **The login check** uses `claude auth status`; that fact joins those `npm run check:claude` verifies, since it is not a documented contract.
- **`attn try`** refuses outside a git repository with one line; `--no-open` does not open the browser. Its task text lives with the other messages (`src/daemon/messages.ts`), not in the instruction text.
- **The ADR.** This doc becomes an ADR by a pull request adding it to `docs/adr/` under the next free number, with one line in `decisions/` (slice 1).
- **Deferred slices.** "Homebrew tap" is added to `docs/roadmap/deferred-slices.md` and "Start at login" stays there, in the README slice.
