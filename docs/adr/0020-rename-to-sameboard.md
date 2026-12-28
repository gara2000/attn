# ADR 0020 Rename to sameboard

Status: **accepted**, 28 Dec 2026 (Firas). Decided in task marketing#415, by the developer in rounds on 28 Dec 2026.
It amends ADR 0019: the name `attn`, and the category sentence of its decision 11, which takes the new name and nothing else.
The name itself was chosen in task marketing#360 and is not reopened.

## Context

What exists today (read on `main` at c9ec44a, 28 Dec 2026), and what constrains the design.

- **The name is taken.** Another project in the same field uses `attn` with the same command (github.com/SolenesInc/attn), npm refused the package `attn` as too similar to existing packages, and the npm organisation `attn` is taken.
  The developer is the only user and nothing is published, so the rename is cheapest now.
- **The size.** The name is on 3,238 lines of 271 files: `src/` 663, `web/` 121, `test/` 1,256, `e2e/` 180, `scripts/` 114, README 461, the other root documents 122, `docs/` 265, `decisions/` 37.
- **The package and the command.** `package.json` has `"name": "attn"` and `"bin": { "attn": "dist/bin.js" }`, and links to `github.com/gara2000/attn`.
  The repository is public; nothing is on npm.
- **The variables.** Every one is read through `env` in `src/core/env.ts` (`ATTN_<name>`); `ignoredOldVariables` names each `SWITCH_*` still set, and `SWITCH_HOME` without `ATTN_HOME` is refused by every command that opens the store.
- **The store's names.** The home `~/.attn` else an existing `~/.switch`, `attn.db` else `switch.db`, backups `attn-v…db`, the daemons' list `~/.local/state/attn` else `switch`, and the mark `.attn-agent-home`.
  `src/core/old-store.ts` holds the old paths, the warning of `attn status` and `attn move-store`, which refuses while a daemon runs or a task has a worktree inside a home that would move.
- **The developer's own store.** The home is given by `ATTN_HOME` in their shell profile, so no worktree's path changes with the rename.
  On 28 Dec the developer ran `attn move-store`: the store holds `attn.db` and the daemons' list is `~/.local/state/attn`; `~/.local/state/switch` is gone.
  `~/.switch` is a symbolic link to the same directory, not a second store.
- **The agents' side.** The MCP server is keyed `attn` in the configuration the daemon writes at each launch, and its tools are named `mcp__attn__*` in the instruction text (25 lines, and 11 fixtures in `test/fixtures/instructions/`).
  The configuration and the text are given again at every launch, a resume included (`RESUME_ARGS` in `src/daemon/channel.ts`).
  A new task's branch is `attn/task-<id>`; a task keeps the branch recorded on it.
  `src/core/watch.ts` strips `mcp__(attn|switch)__` when it shows a tool's name.
- **The page.** The header `X-Attn-Key`, the browser's `attn.key` and `attn.nav`, the Web Lock `attn-notifications`, the event `attn-notification-permission`, the title `Attn`, the sidebar's name and the name of automatic lines in a conversation.
- **The last rename** (ADR 0011, 6 to 9 Dec): three slices, the package, command, variables and store with the old names read as a fallback; then the tools, the branch prefix and the instruction text; then the old variables dropped and `move-store`.
- **What the finding of marketing#419 says about the tools.**
  Task marketing#419 ran the real `claude` (Claude Code 2.1.332, haiku, repository at c9ec44a) against a stand-in MCP server: a session started with the server keyed `attn` and resumed with `RESUME_ARGS` and the server keyed `sameboard`.
  The resumed init listed `mcp__sameboard__ping` and no `mcp__attn__` tool in 18 of 18 resumed runs (six scenarios of three rounds, two of them confined), and the call to the new tool succeeded in 18 of 18; a call to the old name gave `No such tool available`.
  The condition: in every resumed run the model reached the tool through Claude Code's tool search (`ToolSearch`, `select:mcp__sameboard__ping`) before calling it, so that path must work for attn's real tools, about 25 of them with long descriptions, which the stand-in did not test.
  Not measured: sonnet and opus, a long resumed conversation full of earlier `mcp__attn__*` calls, and the real instruction text.
  The confined settings name no server (no line matches `attn`, `sameboard` or `mcp`).
- **The board.** No pull request is open on the repository, and the developer's other work on it is not visible from the rename's lead.
- **Rules that bind the slices.**
  A change to the instruction text needs its plan approved first.
  Agents never run `npm run install-global`, never publish, never rename the repository and never edit the developer's shell profile or store.
  A decision is one new file in `decisions/`; the Decisions list of ARCHITECTURE.md is closed.
  Every pull request passes `npm run verify`.

## Decisions

1. **The command is `sameboard` alone.**
   One name for the product, the package and the command; whoever wants shorter writes a shell alias.
   Why: a second name to keep free and explain, for good; it can be added later at no cost.
2. **The package is `sameboard`, unscoped; `@sameboard/cli` is the fallback** if npm's similarity rule refuses it at the publish.
   The rule is tested only by a real publish; the organisation `sameboard` is the developer's.
   The fallback, if needed, is a small task after the refused publish, not part of this rename.
   Why: the install line is the command's name.
3. **The Switch generation is dropped now.**
   The code that reads `~/.switch`, `switch.db` and `~/.local/state/switch`, and names the `SWITCH_*` variables, is removed.
   `switch/task-<id>` branches still work, a task keeping its recorded branch, and `Automatic (Switch)` lines stay recognised.
   Why: the developer ran `attn move-store` on 28 Dec and the lead checked the store, so one store needs no second generation.
4. **The old variables `ATTN_*` are not read.**
   From the first slice that renames them, each one set is named on stderr as ignored (as `ignoredOldVariables` does for `SWITCH_*`), and `ATTN_HOME` without `SAMEBOARD_HOME` is refused by every command that opens the store, so that nothing opens a wrong store.
   Why: a fallback is a behaviour to build, test and remove, for one line of one file.
5. **The old store names are used in place until `sameboard move-store`, and the last slice removes that code once the developer has moved.**
   `~/.attn`, `attn.db` and `~/.local/state/attn` are used where they exist and the new ones do not; `sameboard status` warns; `sameboard move-store` moves them, refusing as today.
   Old `attn-v…` backups are kept and counted.
   Why: keeping the code for good would keep `attn` in the code for a store nobody has, and no fallback would make an empty database beside the old one at a start before the renames.
6. **The developer moves their store in the same sitting as the first install.**
   One human slice after the slice that renames the command, variables and store: stop, install, `ATTN_HOME` to `SAMEBOARD_HOME` in `~/.zshrc`, `sameboard move-store`, start, `sameboard status`.
   The home does not move (it is given by the variable), so no worktree is touched and `move-store` has nothing to refuse but a running daemon.
   Why: moving at the end would be one more step, and the last slice would wait for it.
7. **Every agent gets the new tools' names at its next launch, a resume included, proven first by an investigation.**
   The daemon writes the MCP configuration and passes the instruction text again at every launch, so after the install of the tools slice each agent's next launch has the server `sameboard`, the tools `mcp__sameboard__*` and a text naming them.
   The investigation (marketing#419) holds this, with the condition named in the context: the resumed agent reaches the new tool through Claude Code's tool search.
   The tools slice proves the resume by a test with the fake agent; what the investigation could not cover (the real server's tools, sonnet and opus, a long conversation of old calls) is settled on the real build by the developer's second install (H2): a task started before it resumes and calls `ask` or `note`.
   How that build is installed without stranding anyone: the tools slice is merged while no other slice of this rename is at work; the developer's step is stop, `npm run install-global`, start; stopping puts agents at work back to Ready and the start resumes them.
   Only tasks of the developer's other projects and the rename's lead cross the change.
8. **The page's names in the browser are all renamed, and nothing old is read:** `X-Sameboard-Key`, `sameboard.key`, `sameboard.nav`, the lock `sameboard-notifications`, the event `sameboard-notification-permission`.
   Once, after the install, the developer opens the address `sameboard status` prints; the sidebar forgets whether it was collapsed; a tab left open is reloaded.
   Why: copying the old stored key once is code to test and remove, to save one click in one browser.
9. **The logo mark's letter becomes "s", nothing else:** same square, font and colours.
   Why: leaving "a" would stand for nothing; a new logo is out of scope.
10. **The GitHub repository moves to the organisation: `sameboard/sameboard`.**
    The developer created the organisation `sameboard` on 28 Dec and transfers the repository themselves; GitHub redirects the old address.
    A task's repository is read from `origin`'s address and a pull request's from its link, so the settings stored at the repository level under `gara2000/attn` stop applying: the developer sets them again under `sameboard/sameboard` and changes `origin`, in the same human slice.
    No code migrates them, since that would be a change of behaviour.
    Why: a rename under the account would need a second move later, and no rename would leave the public address carrying the name being left.
11. **The category sentence takes the new name and nothing else:** "Sameboard is a local task workspace for you and your Claude Code agents: your tasks and theirs on one board, and each agent's task held to its outcome, a merged pull request, findings or a decision."
    The tagline has no name and does not change.
    ADR 0019 keeps its text, with one line added under its status: amended by ADR 0020, the name.
    Why: rewording would reopen a positioning decision inside a rename.
12. **The slices are merged one at a time, each within the hour it is handed back, with a freeze.**
    From the start of the first code slice to the merge of the last, the developer starts no new builder or fixer task on this repository, in any project, and merges or closes first what is near its end; a pull request that stays open merges `main` as usual.
    The slices for the tools and the page run side by side, everything else in sequence; there are three installs by the developer.
    Each code slice also corrects the lines of README, CLAUDE.md and ARCHITECTURE.md that name what it renames, so that they never say something false on `main`.
    Why: without a freeze every task in flight conflicts with each slice, and one slice with one install would be unreadable, with store, tools and text changing together and no working step to go back to.
13. **The rename's lead corrects the open tasks that name attn, name for name, after the last slice merges.**
    With `edit_task`, the title and description of marketing#344, #365, #399, #400, #402 and #406: `attn-cli` and the package `attn` become `sameboard`, the command and `ATTN_*` likewise, the repository's address `sameboard/sameboard`; nothing else is reworded, and each change is listed in the hand-back.
    marketing#406 also gets the last human slice as a dependency.
    Task #366 names nothing; #369 and #407 have started and keep their text; the launch story's title "attn builds attn" is the developer's to decide.
    Why: #344 and #365 say `attn-cli` in commands to run and #406 says to publish `attn`; leaving them would mislead, and the developer correcting them by hand is work the lead can do.

## Rejected

- **A second command in `bin`** (`sboard` is free; `sb` and `sbd` are npm packages): a second name to keep free and explain for good.
- **Scoped from the start** (`@sameboard/cli`): the install line would not be the command's name.
- **Carrying two generations of old names**, for one store.
- **Reading the old `ATTN_*` variables as a fallback during the rename**: a behaviour to build, test and remove for one line of one file.
- **Keeping the store's fallback code for good**: it would keep `attn` in the code for a store nobody has.
  **No fallback at all**: a start before the renames would make an empty database beside the old one.
- **Moving the store at the end**: one more step, and the last slice would wait for it.
- **No investigation of the resume**: it would be found out on real tasks, this rename's lead among them.
  **Old tasks keeping `mcp__attn__*` until they close**: a record of which name a task started with, two versions of the instruction text, and `attn` in the code until the last old task closes.
- **Copying the old stored page key once**: code to test and remove, to save one click in one browser.
- **Leaving the logo's letter "a"**, which would stand for nothing.
- **A rename of the repository under the account**: a second move later.
  **No rename**: the public address would carry the name being left.
- **Rewording the category sentence**: a positioning decision reopened inside a rename.
- **No freeze**: every task in flight conflicts with each slice.
  **One slice and one install**: unreadable, and store, tools and text would change together with no working step to go back to.
- **Leaving the Backlog tasks that name attn as they are**, or **the developer correcting them by hand**.

## Consequences

- Until the last slice merges, `main` is renamed in steps and works after each merge; the running daemon and its agents keep working on the installed build until the developer installs the next one.
- The developer's own steps are three installs and one transfer of the repository, each a `human` slice with its own check.
- Tasks started under attn resume under the new tools' names after the second install; the condition of marketing#419 (tool search) is settled on the real build by the developer's second install.
- Branches and pull requests already open keep their `attn/task-<id>` and `switch/task-<id>` names, and conversations stored under `Attn` or `Automatic (Switch)` stay recognised.
- The settings stored at the repository level under `gara2000/attn` stop applying until the developer sets them again under `sameboard/sameboard`.
- The code that names the old `ATTN_*` variables stays after the last slice, as the `SWITCH_*` one did; only the store's fallback and `move-store` go.
- After the rename, `git grep -i attn` on `main` names only history: the ADRs, `decisions/`, the code that reads the old names, and what the developer decides to keep.
- ADRs 0001 to 0019 and `decisions/` are not rewritten, so they say `attn` and `switch` for good; this ADR names `attn` where it tells the history.
- Not part of the rename: the publish to npm (marketing#406), the release workflow (marketing#344), the README's first screen (marketing#365, #366), a new logo or colours, a domain, a trademark search, the Telegram bot's name and the scratch repository `gara2000/attn-rivals-scratch`.
- The Attention screen, the state `attention`, the setting keys, the routes under `/api` and the schema do not change; no schema step is expected.
- Not checked, and the developer's: whether npm accepts `sameboard` (only the real publish shows it), and trademarks.

### The developer's own steps

Agents do none of these.

0. Done on 28 Dec: the npm organisation `sameboard`, the GitHub organisation `sameboard`, and `attn move-store` (the Switch names).
1. Before approving the Brief: merge or close what is near its end, and start no new builder or fixer task on this repository until the last install (the freeze).
2. **H1**, after the slice for the command, package, variables and store merges: stop, install, uninstall the old `attn`, set `SAMEBOARD_HOME` in `~/.zshrc` in place of `ATTN_HOME`, `sameboard move-store`, change the settings that name `ATTN_*`, start, `sameboard status`.
3. **H2**, after the slices for the tools and for the page merge: stop, install, start, open the keyed address, check a resumed task; then transfer the repository to `sameboard/sameboard`, change `origin`, and set the repository-level settings again.
4. **H3**, after the last slice (nothing but history says attn) merges: stop, install, start, the checks of the outcome's "reached when", remove `~/.switch`, lift the freeze.
5. After the rename's lead hands back: the publish, marketing#406, as `sameboard` 0.1.0 (out of this rename).

## Smaller points settled by the agent

- **Spelling.** `sameboard` in code, commands and the package; "Sameboard" at the start of a sentence, in the page's title and sidebar, and as the name of automatic lines in a conversation.
  The case follows today's text: where a text says `attn` the new one says `sameboard`, where it says `Attn`, `Sameboard`.
  So the automatic answer's start is `Automatic (sameboard), not written by the developer:`; `Automatic (attn)` and `Automatic (Switch)` stay recognised, and so does the held line `… while attn holds every start`.
- **Branches.** New tasks' branches are `sameboard/task-<id>`; a task keeps the branch recorded on it.
- **The agent's home mark** is `.sameboard-agent-home` (a run's home is made again at each launch).
- **Identifiers** of the code that carry the name are renamed with it (`attnHome` to `sameboardHome`, and so on), by the rename's lead's judgement at the plan of its first code slice.
- **`src/core/watch.ts`** strips `mcp__sameboard__` as well as the two old prefixes, since old logs stay.
- **Files named after the product** are renamed with it (`e2e/attn.ts` to `e2e/sameboard.ts`, its type `Attn` to `Sameboard`).
- **Old `ATTN_*` names** stay in the code that names them after the last slice; only the store's fallback and `move-store` are removed (decisions 4 and 5).
- **History that keeps the old name:** `docs/adr/0001` to `0019` (0019 gaining its one line), `decisions/`, `docs/roadmap/switch-runs-switch.md`, `path-to-self-hosting.md` and `skeleton-roadmap.md`, `docs/product/walking-skeleton.md` and `docs/explorations/`.
  Renamed: `docs/product/one-pager.md` and `docs/roadmap/deferred-slices.md`, which say what the product is and what comes next.
- **`~/.switch`.** Once the Switch names are dropped the link does nothing; the developer may remove it (H3).
- **Slice titles** on the board begin with `Rename <its letter>:`, so that they are told from the project's other tasks.
- **The slices' contract.** The evidence of a run names the commit it ran on; a sentence changes only where the name is in it; nothing is reworded, refactored or fixed on the way.
- **This ADR.** It records the decisions of marketing#415's Brief; it takes none.
  Where the Brief and the doc `Rename: names and what changes` of marketing#360 differ, the Brief wins: the Switch generation is dropped (the doc left it open), the repository moves to the organisation `sameboard/sameboard` (the doc said a rename, an organisation optional), and the command is `sameboard` alone.
- **The check of the fact** "a resumed session takes a renamed server's tools" is proposed by marketing#419 for `npm run check:claude`; it is a one-time rename, so adding it is left to the developer.

## Slices

| | Title | Type | After it, the developer can |
|---|---|---|---|
| S1 | Check that a resumed Claude Code session takes a renamed MCP server's tools (marketing#419) | investigator | read whether decision 7 holds |
| S2 | This ADR | builder | read the rename's decisions |
| A | The command, the package, the variables and the store | builder | build a `sameboard` command that runs on a store with the new or the old names |
| H1 | Install, change the variable, move the store | human | type `sameboard status` on their own store |
| B | The agents' tools and the branches (after H1 and S1) | builder | see a new task's agent call the new tools from a new branch |
| C | The page (after H1) | builder | see the page titled Sameboard, with its key under the new names |
| H2 | Install the tools and page build; move the repository | human | open the page as Sameboard, see old tasks resume |
| D | Nothing but history says attn | builder | run `git grep -i attn` and read only history |
| H3 | Install the final build, check the rename is reached | human | tick the outcome's checks, and lift the freeze |
