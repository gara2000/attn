# ADR 0013 A safe default for agent permissions

Status: **accepted**, 7 Dec 2026 (Firas). Decided in task business#118.

## Context

The problem:

- **Every agent is started with `--dangerously-skip-permissions`.**
  On the author's machine that is a known risk.
  On a stranger's machine with real projects and credentials it is the objection that ends a trial before it starts (doc `Findings` of task 116, "three things block any outreach").
- **Who has it.**
  The first outside users: solo developers on Claude Code, macOS first, Linux once it is stated as supported (ADR 0011, decision 3).
- **What will be different.**
  No agent starts with more access to the machine than the person knowingly chose.
  Out of the box an agent is confined to its task's worktree as far as the routines allow (commit, push, pull request, install, tests and Switch's own tools keep working).
  Full permissions stay possible, as a choice made in so many words.
  The page and the CLI say which level each task runs at.

### What exists today

Read at `origin/main` 379b817, 7 Dec 2026.

- **One line gives the permissions.**
  `src/daemon/index.ts`, in `run`: `["-p", ...CHANNEL_ARGS, "--dangerously-skip-permissions"]`, then `--append-system-prompt`, `--mcp-config <runs/task-N.mcp.json>`, `--session-id` or `--resume`.
  No `--settings`, no `--strict-mcp-config`.
  The agent inherits the daemon's whole environment.
- **Where an agent works.**
  A worktree in `$SWITCH_HOME/worktrees/task-<n>` (the repository's `.git` is elsewhere), or the task's directory itself when it is not a git repository.
- **Switch's tools are HTTP.**
  The MCP server is the daemon, at `http://127.0.0.1:<port>/mcp` with a token per task.
  Claude Code itself calls it, not a shell command.
- **The agent's own home.**
  `SWITCH_HOME` is a throwaway directory (`runs/task-<n>.home`) and the CLI refuses to work in it, but nothing stops a shell command from reading or writing the real `~/.switch`.
- **What the routines need:**
  `git` (commit, fetch, push), `gh` (`gh pr create|view|diff|checks`, `gh run`), the project's own install and tests (for Switch: `npm install`, `npm test`, which listens on local ports and starts daemons), and the MCP tools.
- **Settings exist** (system-config#154, merged).
  `src/core/settings.ts` holds one entry per option (`SETTING_OPTIONS`: key, kind, default, levels, variable, about).
  The only kind of value is `text`.
  `switch config list|get|set|unset [--project <name>]`.
  The repository level is in the table and the types but no option has it yet: it is system-config#155 (in Attention on 7 Dec).
  The Settings screen is system-config#156 (Backlog).
- **The rename to `attn`** (ADR 0011) is under way in the project `one-command-install`.
  #144 is the command, #145 the tools, the branch prefix and the instruction text, #148 the removal of old names.
  `doctor` is #146, the first run `attn try` is #149, the Linux run is #150, the README's first screen #152.
  None merged on 7 Dec: the code says `switch`.
- **Recorded decisions that bind this:**
  - ARCHITECTURE.md, 25 Nov: "The agent runs with `--dangerously-skip-permissions`; confinement is a later slice."
  - `docs/roadmap/deferred-slices.md`: "Confinement" and "Only Switch's tools" unchecked.
  - ADR 0011: "What a stranger is told or asked before the first agent starts is task business#118's decision"; "The first-run slice leaves a place for what business#118 decides".
  - ADR 0012: "hide your own MCP servers" (7) and "permissions" (8) are left for later, "a new entry in the same list when its feature exists".
    Its order is task, repository, project, user.
    Settings are in the database, where no agent can change them.
  - CLAUDE.md: what speaks Claude Code's input protocol lives in `src/daemon/channel.ts`; a change to the instruction text needs its plan approved first; a new ADR is a file in `docs/adr/` added by a pull request; a decision is a new file in `decisions/`.
- **The machine it was tried on:**
  macOS 27.2 arm64, Claude Code 2.1.323; no `docker`, `podman` or `bwrap`.
  `git` pushes over SSH and signs commits with an SSH key; `gh` keeps its token in the keychain; `node` is installed under `~/.local/share/mise`.

### What Claude Code offers

Docs read on 6 Dec 2026 (`code.claude.com/docs/en/`) and `claude --help` of 2.1.323.

- **The Bash sandbox** (`sandboxing.md`, `settings-reference.md`), off by default, set with `--settings '{"sandbox":{…}}'`.
  - It covers "shell commands only. Claude's file tools, MCP servers, and hooks run outside it."
  - Writes: the working directory, a temp directory, added directories.
    In a linked worktree it "also allows writes to the main repository's shared `.git` directory"; `hooks/` and `config` there stay denied.
  - Reads: "Most of the machine, including credential files", narrowed with `filesystem.denyRead` and `allowRead`.
  - Network: through a proxy with an allowlist of domains "which start empty".
    Under `bypassPermissions` a new host is "allowed without a prompt"; `network.strictAllowlist: true` refuses it in every mode.
  - The escape: the agent may retry a command with `dangerouslyDisableSandbox`.
    `allowUnsandboxedCommands: false` turns that off, and passed by `--settings` it also makes a repository's own settings unable to widen the sandbox (2.1.285+).
  - macOS: Seatbelt, nothing to install.
    Linux and WSL2: `bubblewrap` and `socat`, sometimes an AppArmor profile.
    When it cannot start, commands run **unsandboxed** unless `failIfUnavailable: true`.
  - Named incompatibilities: `docker`; `gh` and other Go tools "may fail TLS verification under Seatbelt"; git over SSH "can fail" on macOS.
    `enableWeakerNetworkIsolation` gives macOS's trust service to Go tools.
    `network.allowMachLookup` names further Mach services a command may look up; Claude Code counts it among the settings that weaken isolation (read on 12 Dec 2026).
- **File tools:** `permissions.blockWritesOutsideWorkingDirectories` (2.1.314+) and `blockReadsOutsideWorkingDirectories` make Read, Edit and Write refuse outside paths "in every permission mode, including `bypassPermissions`".
  Deny rules also hold in every mode.
- **Permission modes** in `-p`: `manual`, `acceptEdits`, `dontAsk`, `auto` (a classifier), `bypassPermissions`.
  `--permission-prompt-tool` lets an MCP tool answer prompts (documented, absent from `--help`).
- **Rules are not a boundary for the shell** (docs).
- **For unattended runs the docs say:** "The sandboxed Bash tool on its own constrains only shell commands, so it is not sufficient for fully unattended runs".
  They recommend a container, a VM or the sandbox runtime (`srt claude`, beta) around `--dangerously-skip-permissions`.
- **Other flags:** `--strict-mcp-config` (only the servers of `--mcp-config`), `--setting-sources`.

### What was tried

Claude Code 2.1.323, macOS, a scratch repository with a linked worktree, model haiku, `-p`.
Attempts from a shell command:

| Attempt | Unconfined | Sandbox alone | Sandbox, GitHub and npm allowed, strict list, weaker network isolation |
|---|---|---|---|
| Write in the worktree | works | works | works |
| Write outside it, or in `$HOME` | works | refused | refused |
| `git commit` in the worktree (signed with an SSH key) | works | works | works |
| Write `.git/hooks` or `.git/config` of the repository | works | refused | refused |
| List `~/.ssh`, `~/.aws`, `~/.claude`, `~/.switch`, other projects | works | **works** | works (refused with the read block below) |
| `curl` a host not allowed | works | refused | refused: "host is not on the allow list" |
| `git ls-remote` over SSH to GitHub | works | refused | works |
| `npm view` | works | refused | works once `~/.npm` is writable |
| `gh api user`, `gh pr list` | works | fails (TLS) | **works** with `enableWeakerNetworkIsolation` |
| Listen on a local port, reach `127.0.0.1` | works | refused | works with `allowLocalBinding` |
| Command retried with `dangerouslyDisableSandbox` | — | still sandboxed | still sandboxed |

The settings of the last column, as passed:

```
{"sandbox":{"enabled":true,"failIfUnavailable":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false,"enableWeakerNetworkIsolation":true,"network":{"strictAllowlist":true,"allowedDomains":["github.com","api.github.com","registry.npmjs.org"],"allowLocalBinding":true},"filesystem":{"allowWrite":["~/.npm"]}},"permissions":{"blockWritesOutsideWorkingDirectories":true}}
```

They were passed with `--dangerously-skip-permissions --strict-mcp-config`.

File tools under `--dangerously-skip-permissions`:

- With the sandbox alone the Write tool **wrote outside the worktree**.
- With `blockWritesOutsideWorkingDirectories` it was refused.
- Read of `/etc/hosts` was refused with `blockReadsOutsideWorkingDirectories`.

With `blockReadsOutsideWorkingDirectories`, shell commands lost the home too.
`~/.ssh`, `~/work`, `~/.switch` were unreadable, but also `gh`'s config (`~/.config/gh/config.yml`), the SSH `known_hosts` and public key (so push and signed commits failed), and `node` itself (`command not found`: it lives under the home).
So the read block needs a list of what stays readable.

Not tried: Linux, any container, `srt`, a whole builder routine under the sandbox, a resumed session, a task that is not in a worktree.

### What constrains the feature

1. **Pushing and `gh` need a credential the agent can use.**
   Whatever lets the agent push lets it push anywhere that credential reaches.
   Narrower credentials are out; this is a stated limit.
2. **The home is unreadable only with a list of exceptions** that differs per machine: where the toolchain is, how git authenticates (SSH agent, key files, HTTPS helper), how commits are signed.
3. **The network allowlist is per project in practice.**
   Someone must be able to add a host.
4. **The repository level of settings and the Settings screen are not merged**, and the rename to `attn` is under way.
5. **Linux cannot be checked from the machine this was decided on.**
6. **Claude Code's facts move.**
   `autoAllowBashIfSandboxed` changes default in 2.1.324.
   What Switch relies on needs a check like `npm run check:claude`.

### The four options weighed

| | Protects against | Breaks in the routines | Set-up for the user | macOS and Linux |
|---|---|---|---|---|
| **Claude Code's sandbox and settings** (chosen) | A destructive command outside the worktree; reading secrets (with the read block); a fetched page making the agent send data to an unlisted host. Not: a push or `gh` call wherever the login reaches; anything inside the worktree. | Nothing once configured, as tried: `gh` needs weaker network isolation, installs need their cache writable and their registry listed, tests need local ports. Unknown hosts and unusual toolchain paths fail until allowed. | None on macOS; two packages on Linux. | macOS tried; Linux by the docs, not tried. |
| **A container or VM per agent** | The same and more: the whole process, tools and MCP servers included. | Logins for `claude`, `git` and `gh` inside; each project's toolchain as an image; the MCP server reached from inside. | Docker (a VM on macOS), images, a heavy first run. | Both, with a runtime installed. Not tried. |
| **Permission modes with an allowlist, prompts in the Attention queue** | What a person refuses when asked. Rules are not a boundary for shell commands. | Every unlisted command waits for an answer; a new kind of ask; an undocumented tool contract. | None. | Both. |
| **No confinement, informed consent** | Nothing; it informs. | Nothing. | None. | Both. |

## Boundaries

### In

- **A permission level per agent run**, with a confined level as the default and full permissions as an explicit choice: how the daemon launches Claude Code at each level.
- **What "confined" covers**: writes outside the worktree, reads of secrets, the network, and Claude Code's own file tools, not only shell commands.
- **The routines still working when confined**: commit, push, pull request, install, tests, Switch's tools, including whatever `gh` needs.
- **Where the level is set and what wins**, as an entry in ADR 0012's settings.
- **What the person is told before full permissions take effect**, and at first start.
- **Showing the level**: the task page, `task show`, the place where it is set.
- **Seeing a refusal and acting on it**: a host or a path the agent was refused is visible to the developer, who can allow it.
- **Never silently unconfined**: where confinement cannot start, the task does not run at full permissions without the person having chosen it.
- **A check of the facts relied on**, in the manner of `npm run check:claude`.
- **Linux**: stated plainly (decision 9).
- **The record**: this ADR, a line in `decisions/`, README (its warning), ARCHITECTURE.md, the two boxes of `deferred-slices.md`.

### Out, and staying out

- **A container or VM per agent built by Switch**, and the sandbox runtime `srt` (decision 1).
- **Narrower GitHub credentials** (a fine-grained token, a GitHub App, a deploy key per repository) and anything else that limits what a push or `gh` can reach on GitHub.
  A confined agent can still push to, or call `gh` on, anything the person's login reaches: a known limit.
- **Guarding what the agent does inside its worktree**: a destructive command there, a bad commit, a malicious dependency it installs.
  The pull request and its review are the guard.
- **Building the settings system** (ADR 0012's slices) and **the rename and install** (ADR 0011's slices).
  This feature depends on them and adds its entries; it does not build them.
- **A run time limit, quotas and cost** (task #119; quotas and cost: ADR 0015).
- **Confining the daemon itself, or authenticating the page.**
- **Windows.**
- **Changing the person's own Claude Code settings** (`~/.claude/settings.json`) or anything in the repositories worked on (ADR 0002).
- **Organisation-managed policy.**
- **Auto mode, permission prompts in the Attention queue, a per-task level, detection of refusals with an Allow button** (decisions 2, 6, 7): each a possible later task, none built here.

### Must not change

- **The loop and the routines' steps, and the instruction text.**
  No decision taken needs a change to it.
  A slice that finds it needs one stops and asks.
- **The input protocol** (`src/daemon/channel.ts`) and its twin `test/fixtures/fake-agent.mjs`.
- **Full permissions remain possible** for whoever chooses them: the author's own work must not get slower or break.
- **Tests never start the real `claude`** and never need a sandbox to pass (`npm test`, CI).
- **ADR 0012's order and store**: repository, project, user; in the database; an agent cannot change its own level.
- **The agent's throwaway home** and the token per task on the MCP server.
- **A task that has started keeps the level it started with**, as it keeps its plan rule (ADR 0012).

## Decisions

### 1. Claude Code's own sandbox and settings confine the agent, passed at launch by the daemon

Why: nothing to install on macOS, no new dependency, tried and working with `gh` included.

Extends to: any hardening that stays within Claude Code's own settings.
Does not extend to adding a wrapper or a runtime.

### 2. What is outside the limits is refused; the agent reads why and carries on, or asks

Inside the walls nothing prompts: bypass mode within the sandbox, with the file-tool keys.

Why: no cost in attention, no change to the instruction text.

Accepted limit: inside the walls the agent does anything, a force push with the person's credentials included.

### 3. Nothing in the home is readable outside the worktree, except a list Switch allows

Allowed: toolchains found on PATH, `~/.gitconfig`, `gh`'s config, what SSH needs to push and sign (not private keys where an SSH agent holds them), package caches.
The exact list is found by slice A (#172) and accepted by the developer with its hand-back before C (#174) builds it.

Why: it matches "a machine with real projects and credentials"; a list of known secret places would leave other projects and unlisted secrets readable.

Extends to: `~/.switch` (the live store) and `~/.claude` credentials, unreadable to shell commands.

### 4. A confined agent gets only Switch's tools, and the MCP servers the person names

Why hidden: those servers run outside the sandbox with full access, a way out and a way in.

Revised on 10 Dec 2026 (task business#176, the Brief's decision 27).
The setting first chosen (`permissions.own-tools`, dropping `--strict-mcp-config` at `kept`) was not built: slice E found that without the flag Claude Code loads a `.mcp.json` from the working directory, which a confined agent can write, so the agent could start any command outside the sandbox on its next run.

What holds instead:

- Every confined run keeps `--strict-mcp-config`.
- The daemon passes, beside Switch's own server, the servers named in the list `permissions.mcp-servers` (user, project and repository levels, adding up as decision 11 says), and nothing else.
- An entry is the name of a user-scope server of the person's Claude Code configuration, the top-level `mcpServers` of `~/.claude.json`, which the daemon reads at each run; no confined agent can write that file.
- A named server not found, or one whose definition points where a confined agent may write, fails the task.
- A named server started by a package runner (`npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `bunx`, `uvx`, `uv tool run`, `pipx run`, `deno run`, a shell with `-c`) is refused when set and fails the task at launch: what it runs comes from a cache a confined agent may write; the list covers the common runners, not every way.
- Setting an entry says, in one line, that the server runs outside the confinement with full access; no confirmation.

At full permissions the person's servers are kept, as today, and the list is not used.

### 5. A built-in list of hosts: GitHub and the common package registries, plus localhost; the rest refused until allowed

Strict in every mode (`strictAllowlist`).
Hosts are added at the user, project or repository level.

Why: limits where a secret or the source can be sent, while a first `npm install` works.

### 6. A refusal reaches the developer through the agent's own ask; the developer allows the host or path in the settings; it applies when the task resumes

Why: no new mechanism; answering starts a new run, which reads the settings again.

Accepted limit: a refusal the agent worked around is only in the task's log.

### 7. The level is set at the user, project and repository levels; confined is the default for every store, the developer's included

No per-task option, so an agent creating tasks can never choose the level.

Why: one rule, and the developer uses what strangers get; one command gives full permissions back at the user level.

### 8. Choosing full permissions takes a warning that must be confirmed; it is recorded, and every task that runs with it carries a mark

The CLI prints the warning and asks to confirm (or takes `--yes` for scripts); the page shows the same text in a dialog.
The mark is on the task page, the card, `task list` and `task show`.

### 9. Fail closed everywhere; Linux is checked by ADR 0011's Linux investigation, not here

Where the sandbox cannot start, the task does not start and says what to install or which setting to choose.
The README says confinement is checked on macOS and not yet on Linux.
ADR 0011's Linux run (one-command-install#150) gains one line, added by the developer: a confined task end to end.

### 10. The names

- The setting `permissions`, values `confined` (default) and `full`.
- The lists `permissions.hosts`, `permissions.read`, `permissions.write`.
- `permissions.mcp-servers`, a list of the person's own user-scope MCP servers by name (decision 4, as revised).

### 11. Lists add up across levels

A host or path allowed for the user, the project or the repository is allowed, with the built-in list.

Why: replacing would silently drop what was allowed everywhere.

It differs, for lists only, from ADR 0012's decision 7 (the most specific level wins), which still holds for `permissions`.

### 12. Slice C adds a schema step and a file

A nullable column on `tasks` for the level the task started with.
`src/daemon/confinement.ts` builds the settings given to Claude Code at launch, kept out of `channel.ts`.
ARCHITECTURE.md's map gains that line.

### 13. Slice C waits for the settings' repository level (system-config#155)

Extends to: no environment variable sets the level, in any slice.

### 14. The warning's text

> Full permissions: agents run Claude Code with every permission check off and no sandbox. An agent can read, change and delete any file your account can, run any command, reach any host, and use every credential on this machine (SSH keys, cloud logins, your GitHub login). A page or an issue it reads can make it do so. Set it only where that is acceptable.

The CLI then asks `Type yes to set it:`; `--yes` confirms for a script.

### 15. What is shown

`task show` has a line `Permissions: confined` or `Permissions: full`.
A task at full permissions carries the mark `full permissions` on its page, its card and in `task list`.
A confined task carries no mark.

### 17. `gh` gets its token from the daemon: `GH_TOKEN` in a confined agent's environment

Decided on 8 Dec 2026, from slice A's findings (the doc `Findings` of business#172).
The daemon runs `gh auth token` (through `src/daemon/github.ts`) and sets the variable; where `gh` is not logged in it sets nothing and `gh` fails confined as it would unconfined.
Why: a readable keychain gave a sandboxed command Claude Code's own login (against decision 3).
Rejected: `~/Library/Keychains` readable; `gh` not logged in when confined.
Accepted limit: the agent can read that token; it could use it anyway.

### 18. A failed check's log is fetched by the daemon and handed to the agent

Slice J (business#185).
Why: the log's host is a numbered Azure blob name; the daemon is not confined and already runs `gh`.
Rejected: `*.blob.core.windows.net` on the built-in list (any Azure storage account could receive data); a known limit (a red check sending the agent back blind when confined).

### 19. SSH: the agent's socket is allowed when `SSH_AUTH_SOCK` is set; private key files stay unreadable

With no SSH agent running, push over SSH and signing fail with their message; the person starts an agent or adds the key with `permissions.read`.
Rejected: the private key file readable when no agent runs.

### 20. Untried entries

crates.io's three hosts are kept on the built-in list; cargo's and pnpm's cache paths are left out.
pnpm does not work confined yet: stated in the README.
Rejected: keeping all, marked; leaving out everything not tried.

### 21. The confined profile is the one of the doc `Findings` of business#172

Accepted through the developer's picks of 8 Dec 2026: the settings template and launch of its section 3; the rules R1 to R7 for what stays readable (section 4); the built-in hosts (section 5); the writable caches, each also readable (section 6).
Proven on Claude Code 2.1.323 and 2.1.332.
Slice C builds exactly that; anything wider goes to the developer.
Slice C opens less in one place, approved by the lead: a signing key named by a path not ending in `.pub` is opened as `<path>.pub` only.

Revised on 10 Dec 2026 (task business#194, slice K, the Brief's decision 30), opening less: section 6's writable caches are replaced by one cache of the agents' own.
A confined agent wrote the person's package caches (`~/.npm`, uv's, Go's, `~/.gem`, `gh`'s), and whatever later runs code from them outside the sandbox (the person's own `npx …`, a named server) ran what the agent wrote.

What holds instead:

- None of the person's package caches is writable or readable in the settings `src/daemon/confinement.ts` builds; the daemon no longer asks npm, uv or Go where theirs are.
- Confined agents write `<attn home>/agent-cache`, created by the daemon and shared between confined tasks.
- The daemon points each tool it knows at it, in a confined agent's environment only, as it passes `GH_TOKEN`: npm (`npm_config_cache`), uv (`UV_CACHE_DIR`), pip (`PIP_CACHE_DIR`), Go (`GOPATH`, for its checksum database, `GOMODCACHE`, `GOCACHE`), RubyGems (`GEM_SPEC_CACHE`); each was tried in a real confined run, cold and warm.
- `gh` gets no variable: its only one, `XDG_CACHE_HOME`, also moves Claude Code's own cache (it made `claude/staging` there), which would then lie where every confined agent writes; `gh` works with its cache unwritable.
- A tool not pointed there fails closed (seen for pnpm: its install refused, the person's store untouched); the person may allow a path with `permissions.write`, their real cache included, which shares it again.
- At full permissions nothing is set and the directory is not used.

Rejected: a cache per task; keeping the person's caches with slice E's refusal of package runners alone (a block-list, which fails open on a runner it does not name); `XDG_CACHE_HOME` for `gh`.

Revised on 12 Dec 2026 (task business#190, the developer's decision), opening one Mach service: the template gains `"allowMachLookup": ["com.apple.TrustEvaluationAgent"]` in `sandbox.network`, beside `enableWeakerNetworkIsolation`.
Confined, `/usr/bin/curl https://example.com` failed with `(60) unable to get local issuer certificate`, example.com added to the hosts, where the developer's shell reached it.
Apple's LibreSSL, which `/usr/bin/curl` and `/usr/bin/python3` use, checks a chain against `/etc/ssl/cert.pem` first and then asks macOS's trust service (TEA), which the sandbox profile did not allow; example.com's root (SSL.com TLS ECC Root CA 2022) is not in `cert.pem`.
With the key, on Claude Code 2.1.332, both got 200, and every fact of `npm run check:claude` still held, although Claude Code counts the key among the settings that weaken isolation.

What holds:

- The key is built in only: the person's lists (`permissions.hosts`, `.read`, `.write`) cannot add a Mach service.
- `settingsText` does not require it: without it TLS only trusts less.
- No keychain file is opened, so decision 17 still holds.
- It differs from `com.apple.sysmond`, rejected in decision 25: the trust service answers whether a chain is trusted and lists nothing, where `sysmond` let every confined command list the machine's processes.
- The host list still decides what is reached: the key widens which certificates are trusted, not which hosts.

### 22. attn stops needing `ps`

Slice I (business#183), so that attn's own tests pass confined.
Rejected: attn's own project at full permissions as the answer; `npm test` taken out of the sandbox.
Until I merges, the developer sets `permissions full` for the attn repository once C lands.

### 23. A follow-up task that a slice proposes is created by the lead

So that it is a slice of business#118 whose asks come to the lead first.

### 24. A confined task created in a subdirectory of its repository starts at its worktree's root

Its first prompt names the subdirectory.
Why: Claude Code opens a linked worktree's shared `.git` only for an agent started at the root, so git failed anywhere below it.
Rejected: the main checkout's `.git` readable and writable (it would open its hooks, which run later outside the sandbox); a known limit.
At full permissions the agent still starts in the subdirectory.
Decided on 9 Dec 2026.

### 25. The process table is read from the kernel's own tables

`/proc` on Linux, `sysctl` through `/usr/bin/perl` on macOS, with nothing added to the confined profile.
Rejected: `pgrep` with `allowMachLookup: com.apple.sysmond` (every confined command could list the machine's processes; no start time); the registry files alone (no guard against a reused pid).
Accepted by the developer: Linux unproved when it merged; no fallback to `ps` where perl is missing.
Decided on 9 Dec 2026.

### The decision of 25 Nov ends with slice C

ARCHITECTURE.md's closed list says, on 25 Nov: "The agent runs with `--dangerously-skip-permissions`; confinement is a later slice."
That decision ends when the slice "Agents run confined by default" (C) merges.
This ADR does not edit that closed list.

## Rejected

- **Decision 1:**
  - The sandbox runtime around the whole process (`srt`): a beta dependency, untried with Switch's channel.
  - A container per agent: Docker for the user, logins inside, weeks of work, a heavy first run.
  - Consent alone: it is the outcome the task refused.
- **Decision 2:**
  - Auto mode on top: tokens, can stall a routine after three blocks, untried under `-p`.
  - Each prompt as an ask in the queue: a new kind of ask and tool on an undocumented contract, many interruptions.
- **Decision 3:** everything readable except known secret places.
- **Decision 4:** the person's own servers kept by default.
- **Decision 5:**
  - GitHub only: almost every first task would fail on its install.
  - An open network: the prompt-injection case.
- **Decision 6:** for now, the daemon detecting refusals and an Allow button on the task page (a possible follow-up once this is in use).
- **Decision 7:**
  - Existing stores keeping full permissions: a second rule to build and explain.
  - A per-task option: can be added later.
- **Decision 8:** a warning printed with no confirmation.
- **Decision 9:** an investigation slice of this feature on Linux (no Linux machine today).
- **Decision 10:**
  - `sandbox` on/off: names the mechanism, and "off" hides what it means.
  - `confinement` worktree/none: less familiar.
- **Decision 11:** the most specific level's list replaces the others.
- **Decision 12:** no column, the level worked out at every run (a task would change level mid-work).
- **Decision 13:** shipping first with an environment variable (a variable giving full permissions with no confirmation, and a second way to set it).

## Consequences

Known limits, stated in the README by slice C and here:

- A confined agent can push and call `gh` wherever the person's login reaches.
- Inside its worktree it does anything.
- The person's own hooks, and the MCP servers they name, run outside the confinement.
- Claude Code's WebFetch reads any page.
- A refusal the agent worked around is only in the task's log.

Other consequences:

- Unknown hosts and unusual toolchain paths fail until allowed.
- A host allowed while a task works acts at its next run: a message sent to a working agent does not restart it.
- Confinement is checked on macOS and not yet on Linux, until one-command-install#150 does.
- ADR 0012 gains entries: `permissions`, `permissions.hosts`, `permissions.read`, `permissions.write`, `permissions.mcp-servers`.
- The store gains one nullable column on `tasks`, and the daemon one file, `src/daemon/confinement.ts`.

Unknowns and assumptions:

- **Unknown: the exact profile under which a builder's routine passes with the home unreadable** (toolchain paths, SSH and signing, package caches, Switch's own tests, a resumed session, a directory that is not a worktree, the failure when the sandbox cannot start).
  The lists of readable paths and hosts are in the doc `Findings` of business#172 (slice A, "The confined profile"), and are not copied here.
- **Unknown: Linux.**
  Assumed: `failIfUnavailable` makes a confined task fail closed there.
- **Assumed: system-config#155, #156 and one-command-install#146, #149 merge as their ADRs describe.**
- **Assumed: answering an ask starts a new `claude` process**, so settings are read again (decision 6).
- **Assumed: each slice uses the names the code has when it starts** (`switch` or `attn`).

## Smaller points settled by the lead

- **m1. `gh` runs inside the sandbox**, with `enableWeakerNetworkIsolation` on macOS.
  Tried and working.
  No exemption of `gh` from the sandbox (an exempted `gh` runs with full access and can run shell aliases).
- **m2. WebFetch and WebSearch stay available** to a confined agent: they read pages, outside the shell sandbox; what a page can make the agent do is limited by the walls.
- **m3. The agent's escape is off** (`allowUnsandboxedCommands: false`), which also stops a repository's own `.claude` settings from widening the walls.
- **m4. A task keeps the level it started with**, recorded at its first start; a change of the setting acts on tasks that start after it.
  The lists of hosts, paths and MCP servers are read at every run (decision 6 needs it).
- **m5. What a confined agent is told** is one line in its first prompt, in `src/daemon/messages.ts` (as ADR 0012's decision 9 does for the plan rule), not in the instruction text.
  It says that the agent runs confined, and that a refused host or path is asked for by name with `ask`.
- **m6. A task that started before the upgrade** has no level recorded and keeps full permissions for its later runs.
  `task show` says `Permissions: full (started before confinement)`.
- **m7. The developer's own hooks** (user settings) keep running at both levels: they are the person's code.
  Slice A reports what they can reach.
- **m8. The core refuses `full` without a confirmation passed by its caller**, so the page cannot skip it.
  The CLI asks and passes it; with no terminal it refuses and names `--yes`.
- **m9. An empty or invalid settings string is a launch failure**, never a launch: `confinement.ts` cannot produce an empty string, and the daemon fails the task on exit status 1 with `sandbox required but unavailable`.
- **m10. `task list` marks a task not yet started whose level would be full** (the lead's judgement, from the developer's own test).
- **m11. A signing key path not ending in `.pub` is opened as `<path>.pub` only**, which opens less than doc 158's rule.

## The slices

| | Task | Title | Type | Model | Depends on | After it, you can |
|---|---|---|---|---|---|---|
| A | business#172 | The confined profile: settings under which a builder's routine passes on macOS | investigator | fable | nothing | read the exact settings, the lists of readable paths and hosts, and what was tried, and accept or correct them before anything is built |
| B | business#173 | Record the permissions decision as ADR 0013 | builder | sonnet | nothing | read the ADR in `docs/adr/` |
| C | business#174 | Agents run confined by default, full permissions by a confirmed setting | builder | opus | #172, system-config#155 | start a task with nothing set and see it confined in `task show`; set full permissions with `config set` after confirming the warning |
| D | business#175 | Allow a host or a path for confined agents | builder | opus | #174 | add a host or a path at the user, project or repository level and see a resumed task reach it |
| E | business#176 | Keep your own MCP servers for confined agents | builder | sonnet | #174 | set one option and see a confined agent list your servers again |
| F | business#177 | The page shows the permission level and asks before full permissions | builder | opus | #174, system-config#156 | see the mark on a task page and the board, and the warning dialog on the Settings screen |
| G | business#178 | Check the Claude Code facts confinement relies on | builder | opus | #174 | run one command by hand after a Claude Code upgrade and read which facts still hold |
| H | business#179 | First run and doctor say how agents are confined | builder | sonnet | #174, one-command-install#146, one-command-install#149 | read in `doctor` whether confinement can start, and in the first run what agents can and cannot reach |

```
#172 A profile (investigator) ──┐
                                ├── #174 C confined by default ──┬── #175 D allow a host or path
system-config#155 ──────────────┘                                ├── #176 E keep own MCP servers
                                                                 ├── #177 F the page            (+ system-config#156)
#173 B the ADR  (alone)                                          ├── #178 G check the facts
                                                                 └── #179 H first run, doctor   (+ one-command-install#146, #149)
```

The outcome ("you have, on a fresh store and without setting anything, started a task in a real repository, and read the level it runs at, and seen the refusals, and the commit, push and pull request work; then given one project full permissions, been told what that means, and seen the page say so") is reached after slices C (#174), D (#175) and F (#177).
