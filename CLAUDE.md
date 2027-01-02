# Working in sameboard

Rules and commands for agents.
What sameboard is: [README.md](README.md).
How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

## Read before working

- [ARCHITECTURE.md](ARCHITECTURE.md), including the loop at its top.
  Every change serves one step of that loop.
- The decisions: the list in ARCHITECTURE.md (up to 1 Dec 2026, where ADR 0001 to ADR 0007 are named) and, after it, one file each in `decisions/` (`cat decisions/*.md`).
  The full text of each ADR is a file in [`docs/adr/`](docs/adr/), named `NNNN-short-slug.md`.
- The rest of sameboard's own design docs, in [`docs/`](docs/): `roadmap/` (what comes next), `product/` (what sameboard is for), `explorations/` (options weighed before a decision).
  They are files in git, not sameboard project docs, because sameboard's own work is split across several sameboard projects and an agent reads and writes only its own project's docs.

## How work is done

- One task is one vertical slice: one behaviour a person can run and see.
  If it cannot be demonstrated, stop and say the task is too big.
- One pull request per task, small enough to review in one sitting.
- Do not add a component, a dependency, or a tool that the task did not ask for.
  Propose it in the pull request description instead.
- Do not decide architecture.
  Where a choice is needed (a library, a storage format, a boundary), stop and ask, with two or three options and a recommendation.
- Problems noticed outside the task are not fixed: look at the open triage tasks first (`triage_list`), add a sighting with `triage_seen` to one that is the same problem, file each new one with `file_triage` (a Backlog task marked triage), and list them in the pull request description, for information, saying that tasks were filed.

## Every pull request

- Updates ARCHITECTURE.md if the map changed: a component added, what a component owns, or how two components connect.
- Updates the page of [the guide](docs/guide/) for the subject if what a user can do changed (install, tasks, talking, page, agents, pull-requests, leads, types, notifications or usage), never the README, which stays a first screen and links.
- Says how to demonstrate the change.
- Passes `npm run verify` on the branch with the base branch merged in before review is asked for (GitHub's checks also run on each pull request and push to main, decisions/2026-12-28-ci-on-pull-requests.md).
  The description carries the last lines of that run: the test counts of `npm test` and of the browser flows.
  A known flaky test that fails is rerun alone and named in the description with its triage task; any other failure is fixed.

## Commands

From a checkout (Node 24 or newer; `.node-version` says 26):

- Install: `npm install`
- Build: `npm run build`
- Test: `npm test` (the CLI tests run `dist/cli.js`, so build first)
- Check Claude Code's input protocol: `npm run check:claude` (by hand, never in `npm test` or CI: it starts the real `claude` on a cheap model, `SAMEBOARD_CHECK_MODEL` or haiku, and says which facts `src/daemon/channel.ts` relies on hold, interrupts included).
  Run it after every Claude Code upgrade, and before changing that module.
  It then checks the confinement's facts (`scripts/check-claude-confinement.mjs`): it starts `claude` with the settings `src/daemon/confinement.ts` builds, at the root of a linked worktree in a scratch area under the home, removed when it ends, and judges each fact by its effect.
  Run it also before changing `src/daemon/confinement.ts`.
  It also checks pictures in the message (an image block after the text, with the picture fixtures in `scripts/fixtures/`) and `--add-dir` on the run home's `attachments/` (the Read tool opens a PDF there, nothing else of the run home, and no settings or CLAUDE.md are taken from it).
- Check the DCO sign-off of a branch's commits: `npm run check:signoff -- <base> [<head>]` (`scripts/check-signoff.mjs`, merge commits left out); the `dco` workflow runs it on pull requests from forks only, so agents' commits need no sign-off.
- Scan a branch's commits for secrets (tokens, private keys): `npm run check:secrets -- <base> [<head>]`, or a text with `npm run check:secrets -- --text < <file>` (`scripts/check-secrets.mjs`, by hand, never in `npm test`).
  It runs gitleaks, installed once (`brew install gitleaks`), with `.gitleaks.toml`: the default rules, and the tests' fake secrets allowed by their exact text, never by path.
  A new fake secret in a test is added there by name (`test/secrets.test.ts` checks the fake Telegram tokens).
  The `secrets` workflow runs it on a pull request's commits, title and description, with the base's script and allow-list.
- Before review: `npm run verify` (build, typecheck, `npm test`, `npm run test:e2e`, `npm run check:package`, stopping at the first failure; run `npx playwright install chromium` once).
- Typecheck: `npm run typecheck` (both tsconfigs: `tsconfig.json` for `src/`, `web/tsconfig.json` for `web/` and `e2e/`)
- Web page: `npm run build` puts it in `dist/web`, served by the daemon.
  `npm run dev:web` runs Vite's server with live reload, forwarding `/api` to a daemon already running on `SAMEBOARD_PORT` (default 4747).
  Open it once with the key the daemon's own address carries (`http://localhost:5173/#key=…`, the key from `sameboard status`).
  Component tests (`web/**/*.test.tsx`, jsdom) run in `npm test`.
- Browser flows: `npm run test:e2e` (Playwright, Chromium; build first, and `npx playwright install chromium` once).
  A failed flow leaves its trace in `test-results/<flow>/trace.zip` (`trace: "retain-on-failure"` in `e2e/playwright.config.ts`), opened with `npx playwright show-trace <path>`.
  `npm test` never needs a browser.
- Pictures of the page: `npm run screenshots [-- <directory>]` (`scripts/screenshots.mjs`; build first): a daemon on throwaway sample data with the fake agent, one PNG per screen in light and in dark at 1440 wide, in `screenshots/` (ignored by git) unless a directory is given.
  It also names every text below WCAG AA contrast, and is never part of `npm test` or `npm run verify`.
  `npm run screenshots -- --screen <name>[,<name>] [<directory>]` takes only those screens' pictures and runs only their measures (`board`, `task`, `attention`, `docs`, `projects`, `status`, `settings`, `types`), and its report names only what was measured.
  `SAMEBOARD_SCREENSHOTS_ONLY=<picture>,<picture>` takes only the pictures of those names (`board-menu`, `task-cards`, …), their contrast measured at rest, and runs no other measure.
  `SAMEBOARD_SCREENSHOTS_ONLY=docs-row` runs Attention's docs row checks alone, and takes no picture.
  `docs-checks` among the names of `SAMEBOARD_SCREENSHOTS_ONLY` runs the Docs screens' checks beside those pictures.
  `task-activity` is the task page on Activity (task 384): the second Doing entry of `RUNS` has `activity: true`, and `settle` does not wait for an activity request that carries a position (`heldOpen`), which the daemon holds.
  `task-activity-waits` is a task in Attention on Activity (task 395): the second entry of `RUNS` has `activity: true` too, so that its run shows under the one line of what waits.
  Light and dark run at the same time, each in a process of its own with its own daemon and home, both stopped and removed however the run ends; what they print comes at the end, light's first, then one report.
  It waits for the page's answers from the daemon (`settle`) and for the next frame (`frames`), never a fixed delay, but for a CSS transition.
- The walk-through in the README: `npm run demo [-- <directory>]` (`scripts/demo.mjs`; build first, `npx playwright install chromium` once, and `brew install ffmpeg webp` once).
  It plays one scenario on the real page in a throwaway home with the fake agent and the fake `gh`, the daemon in its own process with its pull request check every second, and leaves `demo.webp` and `demo.webm` in the directory, default `docs/` (`docs/demo.webm` is ignored by git).
  The scenario: your task and an agent's waiting for it, yours closed and the agent started, its doc read from the ask and a decision picked, a pull request sent back by a failed check, approved, merged once its checks pass.
  Its captions and pointer are drawn by the script over the recorded page, through the CSSOM (the page's CSP refuses a `<style>`), and its only holds are a caption's reading time after the page shows what it says.
  They are popovers in the top layer, shown again after each of the page's modal dialogs opens, so no dialog covers them.
  It is never part of `npm test` or `npm run verify`.
  Before a release it is run by hand, and the new `docs/demo.webp` is committed in the release's pull request.
- The lead's walk-through in the README: `npm run demo -- --scenario lead [<directory>]` (the same script and set-up, task 448), leaving `demo-lead.webp` and `demo-lead.webm` (ignored by git).
  The daemon runs two agents at most, so the fake agent's runs come in a known order.
  The scenario: the lead's scoping stops (the outcome and the boundaries approved, a round of decisions, the plan decision left open by its rehearsal, the Brief read and approved), then three slices created, a slice's ask answered with `answer_task`, another's hand-back passed on to you with `pass_to_developer`, its pull request approved and merged, the board counting 1 of 3 slices done, and `sameboard stats --lead` drawn in a terminal panel over the page.
  `--scenario first` is the default; any other name is refused.
  Before a release it is run by hand too, and the new `docs/demo-lead.webp` is committed in the release's pull request.
- Install a stable copy on your PATH: `npm run install-global` (build, `npm pack`, `npm install -g` the tarball).
  Agents never run it: upgrading the installed copy is the developer's action.
  `sameboard --version` says which build is installed.
- Publish a release: the developer's steps are in [RELEASING.md](RELEASING.md): `npm version <minor|patch>`, `git push --follow-tags`, then approve the run of the `release` workflow (`.github/workflows/release.yml`), which checks the tag against `package.json` and that its commit is on `main`, builds, tests, publishes with npm's trusted publishing and creates the GitHub release.
  `gh workflow run release` is a dry run: the same jobs and approval, `npm pack --dry-run` in place of `npm publish`, no GitHub release.
  `prepack` runs `npm run build`, so `npm pack` and `npm publish` always pack a fresh build of the tree they run in (and `install-global` builds once, through it).
  A tree with uncommitted changes is not refused: its build says `+dirty` in `sameboard --version`, so check `git status` first.
  Agents never publish, never push a tag and never start the `release` workflow (ADR 0011): publishing is the developer's action.
- Check the package as installed: `npm run check:package` (`scripts/check-package.mjs`, the last step of `npm run verify`, and run by the `ci` and `release` workflows) packs the tarball through `prepack`, refuses a file outside `dist/`, `LICENSE`, `THIRD-PARTY-NOTICES`, `README.md` and `package.json`, installs it with `npm i --prefix` into an empty directory, and runs the installed `sameboard --version` and `sameboard doctor` there, against the tests' fakes of `claude` and `gh`.
- The package carries `THIRD-PARTY-NOTICES`, written by the page's build (`thirdPartyNotices` in `scripts/third-party-notices.mjs`, a plugin of `web/vite.config.ts`) from the modules and files the bundle holds, each package's own licence file read; a bundled package with none fails the build.
  It is not in git (`.gitignore`).
- Run the CLI: `node dist/cli.js <command>`.
  Set `SAMEBOARD_HOME` to a throwaway directory to keep data out of `~/.sameboard`.
  The commands:
  - `task create|list|show|tell|note|pause|approve|unapprove|ready|start|backlog|link|move|edit|close|retry|reopen|watch`
  - `ask list|show`
  - `project add|list|rename|archive|restore|remove`
  - `doc add|list|show|edit|remove`
  - `type add|list|show|edit|remove`
  - `config list|get|set|unset`, each with `--repo <owner/repo>` or `--project <name>` for that level
  - `stats`
  - `usage`
  - `phone pair|status|test|remove`
  - `doctor`
  - `try`
  - `start`
  - `restart`
  - `stop`
  - `status`
  - `daemon`
- A task can have a title (`task create --title "<title>"`; `task edit <task-id> --title "<title>"` or `--no-title`, at any time while it is open).
  The limit is `MAX_TASK_TITLE` in `src/core/index.ts`, and the same number in the store's CHECK.
  What names a task in every list, card and heading is `taskName` in `src/core/index.ts`: its title, else the first line of its description, cut.
- Every task has a type (`task create --type builder`, required; `task edit <task-id> --type <name>`, until it first starts; there is no `--no-type`).
  The types are in `src/core/task-types.ts`, `investigator`, `designer` and `lead` working in a worktree with no branch, removed with whatever is in it when the task closes:
  - `builder`
  - `fixer`
  - `investigator`
  - `designer`
  - `lead`
  - `human`
  An old name (`feature`, `bugfix`, `investigation`, `design`) is refused naming the new one (`RENAMED_TYPES`); the routine keys and files keep the old names, as they name the work.
- A `human` task is the developer's own (ADR 0018): its entry in `TASK_TYPES` says `developer: true`, and what asks "is this a human task" reads that field (`isHuman`, `HUMAN_TYPES`, `AGENT_TYPES` in `src/core/task-types.ts`), never the name.
  It has no routine, hand-back, worktree or model; the claim and `interruptDoingTasks` leave it out, and `task start` (`startTask` in `src/core/index.ts`) takes it from Ready to Doing without stamping `started_at`.
  Its moves' lines are `STARTED_LINE`, `PUT_BACK_LINE`, `closedLine` and `REOPENED_LINE` there.
  `startTask` also takes a human task in the Backlog, made Ready and then Doing in its one transaction, so that `heldBy` refuses a held one whole (task 477).
  The developer's notes on it are `noteTask` there (`task note`, `POST /api/tasks/<n>/notes`): a `developer` entry never handed over, changing no state and withdrawing no approval (decision 19); `tellTaskWithin` refuses a human task (`HumanTaskTellError`), and `noteTask` any other (`NotHumanNoteError`).
  The hand-over (decision 6) is a change of type in `changeTask` there, and nowhere else: a human task given an agent's type goes from Ready or Doing to Ready (a Backlog one stays) and gets `handedOverLine`; an agent's task never started made human gets `madeYoursLine`.
    Since a human task never stamps `started_at` or a session, a handed-over task is claimed and held as a task never started, and its notes reach the first run as kept messages (`undeliveredContext`).
    `TaskTypeFixedError` words the refusal of a started task made human apart.
    The page's controls are `HandOverForm` (the Type row's ✎, `handOverable`) and **Make it mine** in `RailActions` (`makeMineable`), in `web/src/TaskActions.tsx`.
  `task list --mine` keeps human tasks and `--agents` the others.
  Which human tasks an agent's task waits for (the board's Agents wait for you, under Needs you) is `waitedForBy` in `src/core/index.ts`, and nowhere else.
  The page reads `developer` and `waitedForBy` from `GET /api/tasks`, and `developer` from `GET /api/types` and `GET /api/tasks/<id>`, never a type's name; the board's Mine / Agents / All is `byWho` in `web/src/BoardView.tsx`, kept as `?who=`.
  `countOpenTasks` counts a Doing human task as `doing by you`, never in `doing`, so that "doing N of max" counts agents only.
  The page reads the same field from the daemon, as `developer` on `GET /api/types` and `GET /api/tasks/<n>` (`TaskTypeSummary`, `TaskDetail` in `src/daemon/page.ts`), never the name: the New task form hides Model for it, and the task page (`web/src/TaskView.tsx`, `actionsFor` in `web/src/TaskActions.tsx`) shows Start, Put back to Ready and the closings and no agent's controls.
  The page's start is `POST /api/tasks/<n>/start` (`startTask`); its put-back is the `ready` route.
  `task link <task-id> <address>` is `linkPullRequest` in `src/core/index.ts`, which only a human task takes (`NotHumanTaskError`), and the page's is `POST /api/tasks/<n>/link`; the agents' `pull_request` stays `registerPullRequest`.
  A human task's pull request is approved in Doing too (`approvePullRequest`), a merge closes it from Doing (`tasksClosableByMerge`), and the daemon's `merge` merges it while it is Doing; a conflict at the head of its queue dismisses the approval with `humanConflictReason` in `src/daemon/messages.ts`, no agent sent.
  An agent's `create_task` accepts it (in the Backlog, with no model), `file_triage` refuses it, and `edit_task` refuses a change of type to or from it (`agentTypeNames`, `HumanTypeForAgentError`).
  The instruction texts that list the types a slice or a follow-up can have name it with `HUMAN_TYPE_LINE` of `src/core/task-types.ts` (`sliceTypeList` in `src/daemon/instructions/blocks/slice-types.ts`).
- The developer's own types of task are rows of the table `custom_types`, defined with `sameboard type add|list|show|edit|remove` (ADR 0016).
  Their rules and limits (`MAX_TYPE_NAME`, `MAX_PHASES`, …) are `src/core/custom-types.ts`, and nowhere else.
  The CLI reads each file given once and stores its text; no agent tool creates, changes or removes a type.
  The page's Types screen (`web/src/TypesView.tsx`, `/types`, `/types/new`, `/types/<name>`) writes them through `POST /api/types`, `PATCH` and `DELETE /api/types/<name>` in `src/daemon/page.ts`, under the page's key, calling the same core functions; it copies no rule, and shows the core's message.
  The assembled instructions of a type are `previewInstructions` in `src/daemon/instructions.ts`, called by `type show --instructions` and by `GET /api/types/<name>`.
  The guards of a type in use are `CustomTypeInUseError` (409); `new` is refused as a name.
  `type`'s options are parsed by `typeCommand` in `src/cli.ts`, which takes `--phase "<title>" <file>`'s two values out before `parseArgs`.
  On `type show` it also takes out `--instructions`, a flag there (the assembled text), while on `add` and `edit` it names the opening-text file.
  What a type decides for a task, built in or custom (its hand-back, its kind of worktree), is read through `typeRules` there, never `taskType` alone.
  A custom type's agent text is `customRoutine` in `src/daemon/instructions/routines/custom.ts`, around the developer's text put in as it is (ends trimmed, a phase's further lines indented); `test/fixtures/instructions/custom-doc-routine.txt` and `custom-pull-request-routine.txt` pin it for the types of `test/custom-type-samples.ts`.
  The daemon reads the type from the store at every launch and passes it to `agentInstructions`.
  Every list of types (`GET /api/types`, `type list`, the help and refusals naming the types, `task list` and `task show`'s label) reads `listTypes`, `typeNames` or `typeLabelFor` in `src/core/custom-types.ts`, never `TASK_TYPES` alone.
  The agent tools' descriptions of `type` (`typeArgumentDescription`, `createTaskDescription`, `fileTriageDescription`, `editTaskDescription` in `src/daemon/endpoint.ts`) take the store and are built in `buildServer`, so a type added meanwhile is named for the agents started after it.
  The instruction text of built-in types lists only built-in slice types (`SLICE_TYPES`).
- The times of "Your tasks" in `sameboard stats` (a human task's time not started, in Doing and in total) are made by `yourTasks` in `src/core/index.ts`, called by `flowStats`, and nowhere else; `flowStats` leaves human tasks out of its agents' figures (`HUMAN_TYPES_SQL`).
  `statsText` and `yourTasksText` in `src/cli.ts` only show them.
- A task's directory changes with `task edit <task-id> --dir <path>` (and the ✎ beside Directory on its page) while no agent has worked on it: in the Backlog, or Ready and never started (`TaskDirFixedError` in `src/core/index.ts`).
- A task goes back to the Backlog with `task backlog <task-id>` (`backlogTask` in `src/core/index.ts`, `POST /api/tasks/<n>/backlog`, the ⋯ menu's **Put back to Backlog**): a Ready task never started (`dirChangeable`), of any type, and a human task in Doing, with `PUT_BACK_TO_BACKLOG_LINE`, which `yourTasks` reads as it reads `PUT_BACK_LINE` (task 477).
  Any other task is refused with `TaskNotBackloggableError`; the cards of `GET /api/tasks` carry `dirChangeable`, which `actionsFor` in `web/src/TaskActions.tsx` reads to offer it on a Ready agent's task.
- The moves of dragging a card on the Board (ADR 0021, task 478) are the matrix of `dropRule` in `src/core/moves.ts`, and nowhere else: for a task's facts (`dropFacts` in `src/core/index.ts`) and a lane, the move taken or the sentence of a refusal.
  The lanes are `BOARD_LANES` there, the names of the Board's `data-state`; the cards of `GET /api/tasks` carry the lanes that take them as `dropLanes`.
  A drop is `POST /api/tasks/<n>/drop` with `{ "to": "<lane>" }` (`dropTask` in `src/core/index.ts`): the move through the core's existing function for it, or `DropRefusedError` (409) with the matrix's sentence, nothing changed.
  The ⋯ menu still reads `actionsFor` (m8 of the Brief of dragging-tasks#476), not the matrix.
- A Done or Dropped task is brought back with `task reopen <task-id>` (`reopenTask` in `src/core/index.ts`, which returns the dependents held again).
  Its `tasks.reopened_at` makes `tasksClosableByMerge` count only the pull requests registered after it.
  Its pull requests still open at the reopen are re-dated to it, so they carry over.
- A task's open pull request is approved with `task approve <task-id> [--pr <number>]` and the approval withdrawn with `task unapprove` (ADR 0009).
  The rule that says which tasks then no longer wait for the developer is `WAITS_TO_MERGE` in `src/core/index.ts`, and nowhere else.
- A run that ends on a network error is started again by the daemon itself (task 435): `isTransientError` in `src/daemon/channel.ts` reads it (`TurnResult.transient`), and nowhere else.
  The tries and waits are `TRANSIENT_RETRIES` and `TRANSIENT_WAITS_MS` in `src/daemon/index.ts` (shortened by the options `transientRetries` and `transientWaitsMs`), the timer is `startAgainLater` there, the line is `networkRetryLine` and `recordNetworkRetry` in `src/core/index.ts`, and the prompt `NETWORK_RETRY_PROMPT` in `src/daemon/messages.ts`.
  The task stays Doing during the wait, so a lead keeps its slices' asks; the count is in the daemon's memory.
  A waiting task keeps its place among `agents.max` and its directory (`waitingToRetry`), a pause or a task no longer Doing clears its timer at the next poll (`settleWaitingRetries`), and a hold acting when the wait ends puts it back to Ready with the hold's line (`holdTask`).
  A run that never took its prompt, a fresh wake's included, gets it again through `again`, on a new session if it was starting one.
- With `review.comments` on for its repository, the comments on the lines and files of a task's open pull request are read at the pull request check (`reviewThreads` in `src/daemon/github.ts`), recorded in the table `review_comments` (`recordReviewComments` in `src/core/index.ts`) and the new ones sent to its agent by an automatic answer (`sendReviewComments` there, the text `reviewCommentsAnswer` in `src/daemon/messages.ts`) once none has appeared for `REVIEW_QUIET_MS` in `src/daemon/index.ts`.
  What is recorded, what is never sent and when the rest is sent are those two functions of the core, and nowhere else; `test/fixtures/fake-gh.mjs` answers the read from `FAKE_GH_COMMENTS`.
  A reply posted with `reply_comment` is recorded with `posted` set (`recordPostedReply` there) and is never sent; the footer and the limit are `REPLY_FOOTER` and `MAX_REPLY` there, and the fake answers the reply call from the same file, appending the reply to it.
  Only a comment whose author association is in `TRUSTED_ASSOCIATIONS` (`trustedAuthor` there, and nowhere else) is ever sent: any other is recorded with `not_sent = 'untrusted'`, named without its text by `heldBackLine` in the task's conversation, and shown in a sent thread as `HELD_BACK_COMMENT` of `src/daemon/messages.ts`; the fake reads each comment's `authorAssociation` from the file, a comment without one being a stranger's.
- With `review.conflicts` on for its repository (off by default, task 412), a task's open pull request that is not approved and that GitHub says conflicts is sent back to its agent by an automatic answer (`conflictAnswer` in `src/daemon/messages.ts`), once per head commit, by `sendBackForConflict` in `src/core/index.ts` (`pull_requests.conflict_sent_head`), and nowhere else.
  The daemon calls it in the pull request check after the CI nudge, never for a repository whose `merge.method` is `rebase`.
- With `review.handback-checks` on for its repository (off by default, task 432), the `ask` of kind `handback` of a task with an open pull request not approved is refused in the same call when its head lacks the base's tip, or the text does not name the head commit.
  The rule is `handBackCheck` in `src/core/index.ts`, and nowhere else; `handBackTargets` there says which pull requests are read, after the cheap refusals, and `handBackFacts` in `src/daemon/github.ts` reads them under one limit (`HAND_BACK_CHECK_MS`, shortened by the endpoint's `handBackCheckMs`), refusing nothing when it fails.
  The fake `gh` answers the comparison from `FAKE_GH_STATES`' `compare:<owner>/<repo>`.
- A task created by a `lead` task is its slice: its ask is with its lead first (ADR 0010), which `task list` and `task show` say (`with its lead <project>#<n>`, `Waiting for its slices`).
  The rule that says which asks are with a lead and not the developer's is `WAITS_FOR_LEAD` in `src/core/index.ts`, and nowhere else.
  What only a lead may do reads `leads` on its type's entry (`isLead` in `src/core/task-types.ts`), never the type's name or its routine's key.
- A lead's conversation size is read from the stream only in `src/daemon/channel.ts` (`size`), kept at a run's end on the lead's task (`conversation_tokens`) and compared with `lead.conversation-limit` at a wake for its slices in `wakeLead` (`src/core/index.ts`), which tells it once (`limit_told_at`); the texts are `conversationLimitParagraph` and `conversationLimitLine` in `src/daemon/messages.ts`.
  The lead is renewed at the next wake sameboard answers after that (`leadRenewal` there): the daemon's `run` writes `/compact` and `RENEWAL_INSTRUCTIONS` through `Channel.compact`, then the wake text with `renewedParagraph` first when it worked; the lines are `renewedLine` and `renewalFailedLine` in `src/daemon/messages.ts`.
- A lead waiting for the developer on a `question` or `plan` of its own is woken for its slices with `lead.side-wake` on (task 498, S1 of the doc `Decision` of kaizen#434): which leads is `leadsToSideWake`, and the wake `sideWakeLead`, in `src/core/index.ts`, and nowhere else; `wakeLead`, `WAITS_FOR_LEAD`, `LEAD_CAN_ACT` and `WAKES` are as they were.
  A lead Ready or Doing with its own `question` or `plan` open is in a side run: the rule is `SIDE_RUN` there (read through `sideRunAsk`), never stored, and read whatever the setting says now.
  Its ask stays in `listOpenAsks` until answered; its own `ask` is refused by `askDeveloper` (`SideRunAskError`).
  A Failed lead is in no side run: with its ask still open, the ask stays unlisted until `task retry`; with the answer recorded before it failed, the answer stays owed and the run after `task retry` is resumed with it.
  A message to it is its ask's answer (task 500, S3): `tellTaskWithin` stores it with `storeAnswer`'s `keepState`, the lead's state unchanged, and the lead is in the gap until the run that carries the answer: the rule `ANSWER_OWED` there (an undelivered answer recorded since its Doing began), read by `owedAnswer`, refusing its `ask` with `AnswerOwedError`.
  The claim that resumes a task with an answer starts its run one millisecond after that answer at the least, so `ANSWER_OWED` never reads a run's own answer as owed.
  A lead is in `SIDE_RUN` while its own ask is open and in `ANSWER_OWED` once that ask is answered and the answer not yet given, never in both, since the answer closes the ask; `ANSWER_OWED` holds only while it is Doing, and Ready it is an answered task as any, claimed with the answer.
  The side wake's message is a `developer` entry that answers nothing, marked only by its first line (`SIDE_WAKE_START`, read by `isSideWake` in `src/daemon/messages.ts`), so it is given and stamped as a kept message (`undeliveredContext`, `markHandedOver`), without the developer's heading.
  Its texts are `sideWakeMessage`, `sideRetryPrompt` and `sideWakeLine` there; `task show`, `task_read` and the task route's `automatic` show the entry as sameboard's.
  The daemon's `launch` runs a claimed task marked `side` resumed on its session, never fresh, never renewed, and its run's end calls `endSideRun`, else `endAnsweredSideRun` (back to Ready for the answer), before any resume for having stopped without asking.
  A run resumed with the developer's answer while the side wake's message is still owed gives the message, `sideAnsweredParagraph` of `src/daemon/messages.ts` and the answer in its one prompt (`Run.ahead`).
- A lead's wake can start a new session (task 466): whether it does is decided once, in `wakeLead` (`freshWake` in `src/core/index.ts`), and nowhere else, from the setting `lead.wake-up`, `COLD_WAKE_MS`, an earlier answered `waiting` ask and `hasInFlight` of its doc `Brief`.
  The store marks such a wake only by its answer's second paragraph (`FRESH_SESSION_START`, read by `isFreshWake` in `src/daemon/messages.ts`), after the automatic first line, so `isAutomaticAnswer` still holds.
  The daemon's `launch` splits what continues the task (`continues`) from what resumes its session (`resumes`): a fresh wake takes a new id from `renewSession` at each launch and runs with `--session-id`, and its answer is delivered only once its prompt is taken.
  Its texts are `freshSessionParagraph`, `freshWakePrompt` and `freshSessionLine` in `src/daemon/messages.ts`; the lead's last answers are `lastLeadAnswers` in the core, cut to `MAX_LAST_ANSWER` where they are worded.
- Settings are options listed as data in `src/core/settings.ts` (`SETTING_OPTIONS`) and values in the store's `settings` table, set with `config set <key> <value> [--project <name>]`.
  What acts for a task or at a level, and where it comes from, is `settingValue` there, and nowhere else.
  What notifies is read at each notification by `notifySettings` in `src/daemon/notify.ts`: `notify.enabled`, `notify.events`, `notify.command`.
  Where a notification goes (the `notify.command`, an open tab of the page through `BrowserNotices` in `src/daemon/browser-notices.ts`, `osascript`) is `choose` there, for the events and the test alike, and nowhere else.
  A later option is a new entry in that list; its keys are those of the settings `Decision` (task system-config#109).
  Each entry names its `group`, the heading the Settings screen (`/settings`, `web/src/SettingsView.tsx`) shows it under, which reads the options from `GET /api/settings` and needs no change for a new one.
  Its kind is `text`, `number` (with its `range`), `onoff`, `choice` (one of its `choices`) or `multichoice` (several of its `choices`, typed comma-separated, stored in their order), each checked and shown by `checkValue` and `valueText` there, never by code of the option's own.
  A sixth kind, `list` (with its `entries`, a host, a path or an MCP server's name, checked by `checkEntry`), is stored as a JSON array: `setSetting` adds one entry, `unsetSetting` with an entry removes one, and the entries of every level that applies add up, each with its level, in `listEntries` there.
  A seventh kind, `levels` (with its `range` and its `parts`), is one number per part, typed comma-separated, shown `90 / 100 / 100` and stored as a JSON array; `setSetting`'s `part` (`config set --level <n>`) changes one alone, and the Settings screen shows one number field per part.
  A `text` entry with `directory: true` (`project.dir`) takes an existing directory, checked in `checkValue` and kept as its absolute path.
  `task.start` (`newTaskState` there) is the state `task create` and the New task form start a task in; agents' tasks start in the Backlog whatever it says.
  A repository is its GitHub name in lower case (`repositoryName` there); a task's is recorded by the daemon at each run's start from `origin`'s address, a pull request's read from its link, and an option is read for a repository by name alone with `settingValue(db, key, { level: "repository", repository })`.
- The developer's rules for agents are the `list` setting `rules` (group Agents, user, project and repository levels, no variable): `config set rules "<rule>"` adds one, `config unset rules "<rule>"` removes one.
  A rule is one line of at most `MAX_RULE` (500) characters, and a level holds at most `MAX_RULES` (20), both in `src/core/settings.ts`, checked by `checkEntry` and `setSetting` for the entry kind `rule` alone.
  A task's rules, each with its level, the user's then its project's then its repository's, are `taskRules` there, and nowhere else.
  The daemon's launch adds them after the type's instructions with `withRules` and `RULES_HEADING` in `src/daemon/instructions/rules.ts`, nothing with none (`test/fixtures/instructions/rules.txt` pins the text); `previewInstructions` shows none.
  `task show` (`Rules:`) and `GET /api/tasks/<n>` (its field `rules`, each `rule` with `from`, worded by `originText`) read `taskRules` too, none for a human task; the task page's section Rules (`RuleGroup` in `web/src/TaskView.tsx`, closed at first through `Group`'s `startOpen`) only shows that field.
  Each rule there is `Rule`: one line (`rule-line` in `web/src/index.css`, faded at its end with `is-cut` when measured longer than the line), shown whole by a click (`is-open`, `aria-expanded`).
- A conversation entry can carry attachments, pictures and PDFs: what a file may be (its kind by its first bytes, the limits) is `src/core/attachments.ts`, and nowhere else.
  Their rows are the table `attachments`, their files `attachments/<id>` beside the database (`attachmentsDir` in `src/core/index.ts`), and the page reads each from `GET /api/attachments/<id>` under the key and shows it from a `blob:` address (`web/src/Attachments.tsx`).
  An agent attaches through `ask` and `note`: each token keeps its run's place (`RunPlace`, the directory it starts in and the worktree's root or the task's directory), and a file is read only by its real path inside that root, never by the path given.
  Nothing inside sameboard's home is attached unless the root is in it (the run's own worktree), the file is opened without blocking and proved after the open to be the one inside (its device and inode), and a path missing, outside or in the store gets one answer: `is not a file inside the working directory`.
- Every task has a priority, Highest, High, Medium (the default), Low or Lowest: `task create --priority <level>`, `task edit <task-id> --priority <level>` (any open state, there is no `--no-priority`; `--priority medium` puts it back).
  The levels, their order and the default are `PRIORITIES` and `DEFAULT_PRIORITY` in `src/core/priority.ts`, and nowhere else.
  The store keeps the rank, 1 (Lowest) to 5 (Highest); everything outside the store speaks the names, typed in lower case and shown capitalised.
  `task show` names it always, `task list` only when it is not Medium.
  `task list --min-priority <level>` keeps a level and above and `task list --sort priority` puts the highest first, then the lowest id, both in the `task list` branch of `main` in `src/cli.ts`; any other `--sort` value is refused.
- A task can depend on others: `task create --depends-on <id>,<id>`, `task edit <task-id> --depends-on <id>,<id>` (replaces the list) or `--no-depends-on` (clears it).
  A Ready task never started is held, not started, until each is Done.
- `sameboard try [--no-open] [--model <name>] [--skip-checks]` is `trySameboard` in `src/cli.ts`: in a git repository, the checks, the daemon if none runs, and one Ready `investigator` task whose title and text are `TRY_TASK_TITLE` and `TRY_TASK_DESCRIPTION` in `src/daemon/messages.ts`.
  `sameboard` alone with no database prints `WELCOME`, and opens no store.
- `sameboard usage` prints the limits of the Claude subscription (`claudeUsage` in `src/core/index.ts`), which the daemon records from the `rate_limit_event` lines of its agents' output (read in `src/daemon/channel.ts`, kept by `recordClaudeUsage`).
  The names of the limits are `CLAUDE_LIMITS` there, and nowhere else; a key it does not name is shown as it is.
  The fake agent emits such a line when `FAKE_AGENT_LIMITS` is set.
  With `FAKE_AGENT_LIMITS_FIRST=1` (or `limitsFirst` in a `FAKE_AGENT_RUNS` entry) that line comes at the start of its turn, before its sleep.
- `GET /api/tasks/<number>/activity[?after=<position>]` of the page answers a task's last run as display blocks (task 383).
  The reading of a run from a position is `readActivity` in `src/core/watch.ts`, beside the renderer, and nowhere else; the route, its hold and its numbers (`ACTIVITY_HOLD_MS`, `ACTIVITY_POLL_MS`, shortened by the listener's `activity` option) are in `src/daemon/page.ts`.
  `task watch` in `src/cli.ts` keeps its own reading.
  The page's Activity view is `web/src/Activity.tsx` (task 384): its requests are `useActivity`'s, and nowhere else, restarted only by the view being chosen, the tab shown or the task's `state`, never by `/api/events`.
  The task page's view is its address's `?view=` (`conversation`, `activity`, `description`), which `boardSearch` in `web/src/TaskView.tsx` leaves out of the links to the Board.
  The fake agent shows activity with `FAKE_AGENT_ACTIVITY=1` (or `activity` in a `FAKE_AGENT_RUNS` entry): a `system/init` line, then its action in three steps of assistant text and `tool_use`, the second's result failed, and an assistant text after each line it takes mid-turn.
- `sameboard phone pair|status|test|remove` pairs the developer's phone with a Telegram bot of their own (ADR 0017), in `src/phone-command.ts`.
  What the pairing means (the one-row table `phone_pairing`, the code and its attempts, what an update means, the texts) is `src/core/phone.ts`, and nowhere else.
  Of what an update means, `phone.ts` decides the pairing attempts, the date rule and the bot commands, and hands every answer to `src/core/phone-answers.ts`.
  What an update from the paired chat means as an answer (a reply, a plain text, a tap on Approve or on a kept text's button, a message that is not text) is `src/core/phone-answers.ts`, and nowhere else.
  The taps on an ask's decisions (an option, All recommended, Add a comment, Send) and the replies to a comment prompt are there too; the picks staged and the comment are columns of `phone_asks`, read through `stagedOf` in `src/core/phone-asks.ts`, and an ask's message is edited to show them by the action `refresh`, built from the store when it is made (`refreshOf`).
  A message that is no reply and begins with a bot command is that command, a reply that is one command alone is that command, and any other reply answers.
  `APPROVED` is `src/core/approval.ts`, which the page imports.
  An answer is `tellTaskWithin` (the rules of `tellTask`, which wraps it) inside `handleUpdate`'s transaction, which also records the update's id, so it is neither lost nor given twice; the row of its ask ends as `phone` there, and the message is edited after the commit.
  The asks on the phone (the table `phone_asks`, which asks are chosen, their messages and parts, the outbox and the marks) are `src/core/phone-asks.ts`, and nowhere else; an ask is chosen only by `queueAskForPhone`, called from `choose`'s destination in `createNotifier`, and the developer's asks are `listOpenAsks`'s.
  `/asks` answers with a short list (`askListMessages` in `src/core/phone-asks.ts`: a line and a button `l:<ask>:<pairing's time, base 36>` per ask, no cap, in messages of at most `LIST_BUTTONS`), which sends no ask and answers none; a tap on a button is `tapEffect`'s and sends that one ask again through `resendAsk` there, and nowhere else.
  Only `phone.asks` (`phoneAsksOn`) governs the phone; `notify.enabled` and `notify.events` never do.
  `pair` alone needs the daemon, the only poller; the CLI calls Telegram itself for `getMe`, the test message and the line at `remove`.
  The token is the file `telegram.token` in the home (`telegramTokenPath`), never an argument, never in the store, `daemon.json`, a log, a route or any output; it is in the confined runs' `hidden` list beside `page.key`.
  Tests reach only `test/fixtures/fake-telegram.mjs`, an HTTP server of the test's own process with a side door in JavaScript (`push`, `pushUpdate`, `tap`, `sent`, `messages`, `edits`, `current`, `callbackAnswers`, `commands`, `loseNextAnswer`, `holdSend`, `release`, `delayNextAnswer`, `delayNextEdit`, `refuseMethod`, `allowMethod`, `maxButtons`, `requests`, `revoke`, `mode`), and use an obviously fake token; CLI processes that call it are run asynchronously, never with `spawnSync`.
  Reading a doc of the asking task from the phone (a tap on a doc's button or on More, `d:` data, the doc's part built by `docPart`) is `src/core/phone-answers.ts` too, and nowhere else: the doc's task is checked at each tap, the position travels in the button's data, and no doc's text or title is logged.
- `sameboard usage --from-logs` is `fillUsageFromLogs` in `src/daemon/usage-logs.ts`: by hand only, it reads each `logs/task-<id>.log` through `readLog` in `src/daemon/channel.ts` and records, with `recordTurnUsage`, the turns of the sessions with no row yet, each at the last timestamp read before its result line, else the log file's time.
  It changes no log, and runs again adds nothing.
- What each turn consumed is read from the result line's cumulative `modelUsage` only in `src/daemon/channel.ts` (`usage`), recorded as the session's growth by `recordTurnUsage` in `src/core/index.ts` into the table `runs`, and worded by `usageText` there, and nowhere else (`task show`'s `Usage:` line).
  The sums of the table `runs` (the store's total, per project, per local day, per model and per type) are made by `usageSummary` there, and nowhere else: `sameboard stats` and `GET /api/usage/totals` only show them.
  Every estimate in it is worded by `costText` there, and the part of each model comes from `taskUsageByModel`.
  Never sum assistant lines' usage, nor `model_usage_since_last_result`.
  The fake agent emits `modelUsage` on its result lines, cumulative per session across resumes, when `FAKE_AGENT_USAGE` (or `usage` in a `FAKE_AGENT_RUNS` entry) gives a turn's growth.
- A lead's figures (the waits of its slices' asks with it and with the developer, their time under a hold, the rounds per slice and phase, its cost beside its slices') are made by `leadStats` in `src/core/index.ts`, and nowhere else: `sameboard stats --lead <task-id>` only shows them (task 351).
  A round sent back is one the lead answered and the slice followed by another of its kind; one corrected is answered by the developer with anything but `APPROVED`.
  Its scoping (its own asks before its first slice, or so far, and their wait), the decisions of its own asks read back by `readPicks` in `src/core/decisions.ts` as the recommended option, another or the developer's words, the passed asks answered with `APPROVED` alone per kind, and its cost per slice ask are made there too (task 430).
  Since task 430 a round sent back is read from the verdict the lead's answer records (`messages.verdict`, schema step 56), and the inference above is kept for an answer recorded before it.
- A run that ends on a limit of the Claude subscription (`api_error: "usage_limit_reached"`) is recognised only in `src/daemon/channel.ts` (`TurnResult.limit`), from the real lines kept in `test/fixtures/limit/` (the limit cannot be provoked, so `npm run check:claude` does not check it).
  The daemon then holds every start: the table `holds`, written and read only by `recordHold`, `activeHold`, `liftHold`, `holdTask` and `heldResumes` in `src/core/index.ts`; the wording of a hold is `heldLine` in `src/daemon/messages.ts`, and nowhere else.
  `sameboard usage --lift`, `POST /api/hold/lift` and the Status screen's button lift it.
- Before the limit, the settings `usage.hold-at` (the 5-hour window, default 90) and `usage.hold-at-weekly` (the weekly windows, default 100), user level only, hold tasks never started while a window's share in `claude_usage` is at or over them (decisions 6 and 7 of ADR 0015, task 278).
  Such a hold is a row of `holds` with `kind = 'threshold'` (schema step 47), recorded at each poll by `recordThresholdHolds` in `src/core/index.ts` and read by `thresholdHold`, and nowhere else; the windows and their settings are `HOLD_THRESHOLDS` there.
  The daemon then claims with `neverStarted: false`; `activeHold` is the hold of every start: a limit's, else a level's below.
  A window an agent still at work reported rejected is passed to it as `waiting` and left to that run's end, which records the limit's hold when it ends on it, so one window is told once.
  Meanwhile, while such a window is over its threshold, `waitingOverThreshold` there keeps tasks never started from starting, with no row and nothing told.
  The wording is `thresholdLine` and `thresholdNotification` in `src/daemon/messages.ts`, and `holdText` chooses between it and `heldLine`.
  The fake agent ends its turn on the limit, with the same three lines, when `FAKE_AGENT_LIMIT_REACHED` (or `limitReached` in a `FAKE_AGENT_RUNS` entry) gives the limit and its reset time.
- Each window's thresholds have three levels (task 345): `usage.hold-at` and `usage.hold-at-weekly` are settings of the kind `levels`, three numbers whose names are `HOLD_LEVEL_NAMES` in `src/core/settings.ts` (new tasks, turns, stop), default `90 / 100 / 100` and `100 / 100 / 100`.
  Level 2 holds every start, answers and retries included, agents at work finishing their turn; level 3 does too, and stops every agent at work at once.
  Such a hold is a row of `holds` with `kind = 'turns'` or `'stop'` (schema step 52), recorded at each poll by `recordLevelHolds` in `src/core/index.ts` (the levels are `HOLD_LEVELS` there), before the threshold holds, and read by `activeHold` after a limit's and by `stopHold`.
  At each level the strongest hold reached acts, and no order is required between the three numbers.
  A stopped task's line is `stoppedLine` (it begins with `STOP_HELD_LINE_START`, which `heldResumes` reads as `stop`), and its next run gets `STOPPED_RESUME_PROMPT` or `STOPPED_PARAGRAPH`, in `src/daemon/messages.ts`; the other texts are `levelLine` and `levelNotification` there.
- `sameboard doctor` and the checks `start` and `daemon` run first are in `src/daemon/prerequisites.ts`; `start --skip-checks` and `daemon --skip-checks` skip them.
  `restart` runs them before it stops anything, and refuses without stopping on a blocking one; `restart --skip-checks` skips them.
  The program `sameboard` runs is `dist/bin.js` (`src/bin.ts`), which checks the Node version (`src/node-check.ts`) before loading `dist/cli.js`; tests run either.
  The checks run `CLAUDE_BIN` and `GH_BIN` (through `env`), and `vitest.config.ts` points both at the fakes, which answer `--version` and `auth status`.
- Run the daemon: `node dist/cli.js start [--max-agents <n>]` (background, output in `$SAMEBOARD_HOME/daemon.log`), `node dist/cli.js status`, `node dist/cli.js stop`, `node dist/cli.js restart [--max-agents <n>] [--skip-checks]` (the checks, then stop and start); or `node dist/cli.js daemon` in the foreground, where Ctrl-C stops it.
  Each agent runs confined to its task's worktree or directory (`task create --dir <path>`, default the directory `task create` is run in), or with full permissions where `permissions` is set to `full`, so create test tasks in an empty scratch directory.
  The confined settings are built by `src/daemon/confinement.ts` (ADR 0013, the profile of the doc `Findings` of business#172); a path, a host or a sandbox key wider than that profile is the developer's decision.
  A confined agent is also started with `--add-dir` on `runs/task-<id>.home/attachments/` alone, where the daemon copies the developer's PDFs for its Read tool; a wider path is the developer's decision.
  A confined agent is started with `--strict-mcp-config` and gets sameboard's server and, next to it, the MCP servers named in `permissions.mcp-servers`, read from the user scope of `~/.claude.json` by `src/core/claude-servers.ts`, and nothing else.
- Environment variables:
  - Each is read through `env` in `src/core/env.ts`, and nowhere else: `SAMEBOARD_X` only; each old `ATTN_X` set is named on stderr as ignored (`ignoredOldVariables`).
    `ATTN_HOME` without `SAMEBOARD_HOME` is refused by every command that opens the store (`main` in `src/cli.ts`).
  - `SAMEBOARD_HOME` (data directory, default `~/.sameboard`; `vitest.config.ts` points it at a throwaway directory for every test run, removed when the run ends, so a test that sets no home never reaches `~/.sameboard`, and a test that sets its own puts back `RUN_HOME` from `test/run-home.ts`, never deletes the variable)
  - An agent's `SAMEBOARD_HOME` is a directory of its own, `runs/task-<id>.home`, holding `.sameboard-agent-home` and removed when the run ends (the daemon's `launch`).
    The CLI refuses to work in it: agents change sameboard only through the MCP tools, and set a `SAMEBOARD_HOME` of their own to try the CLI.
    The agent also gets `SAMEBOARD_DAEMONS_DIR` in that directory, `SAMEBOARD_PORT=0`, and `SAMEBOARD_NOTIFY` and `SAMEBOARD_KEEP_AWAKE` off.
  - `SAMEBOARD_DAEMONS_DIR` (the directory of the user's list of running daemons, default `~/.local/state/sameboard/daemons`; `vitest.config.ts` and `e2e/sameboard.ts` set it, and a daemon started by hand for a test sets it too, so that `stop --others` run there never stops the developer's daemon)
  - `SAMEBOARD_MODEL` (in the daemon started with it, replaces the user's stored `model` setting; the CLI reads the running daemon's from `daemon.json`, never its own shell's)
  - `SAMEBOARD_PORT` (the web page's port, default 4747; `0` takes any free port, and `vitest.config.ts` sets that for every test run so tests never take 4747)
  - `SAMEBOARD_MAX_AGENTS` (how many agents the daemon runs at the same time, replacing the stored `agents.max` in that daemon, default 10; `--max-agents` on `start` and `daemon` wins over it)
  - `SAMEBOARD_CLAUDE_BIN` (program to run instead of `claude`; tests point it at `test/fixtures/fake-agent.mjs`)
  - `SAMEBOARD_GH_BIN` (program to run instead of `gh`; tests point it at `test/fixtures/fake-gh.mjs`)
  - `SAMEBOARD_TELEGRAM_API` (the Bot API's address instead of `https://api.telegram.org`; `vitest.config.ts` and `e2e/sameboard.ts` set `http://127.0.0.1:0`, which nothing can answer, and the phone's tests point it at the fake Telegram)
  - `SAMEBOARD_NOTIFY=off` (the daemon sends no notifications, replacing the stored `notify.enabled`; `on` replaces it the other way, any other value is ignored; `vitest.config.ts` sets it for every test run)
  - `SAMEBOARD_KEEP_AWAKE=off` (the daemon does not keep the Mac awake, replacing the stored `keep-awake`; it takes `agents`, `adapter`, `always` and `on`, the old name of `agents`, too; `vitest.config.ts` sets it for every test run; `SAMEBOARD_KEEP_AWAKE_CMD` replaces `caffeinate`, given the same arguments, tests point it at `test/fixtures/fake-keep-awake.mjs`)
  - `SAMEBOARD_KEEP_AWAKE_POWER_CMD` (replaces `pmset`, given `-g batt`, where the daemon reads whether the Mac is on battery for `keep-awake`'s `adapter`; `vitest.config.ts` points it at `test/fixtures/fake-power.mjs`, AC unless `FAKE_POWER_FILE` holds `battery`)
  - `SAMEBOARD_NOTIFY_CMD` (replaces the stored `notify.command`: program the daemon runs instead of the system notifier, with two arguments: the title and the message, and `SAMEBOARD_NOTIFY_EVENT`, `SAMEBOARD_NOTIFY_TASK`, `SAMEBOARD_NOTIFY_TASK_NAME`, `SAMEBOARD_NOTIFY_KIND` and `SAMEBOARD_NOTIFY_URL` in its environment, set for it only and not read by sameboard; tests point it at `test/fixtures/fake-notifier.mjs`)
- Agent tools, served by the daemon:
  - `ask` (`mcp__sameboard__ask`; its `impossible` says why a typed task's hand-back lacks what its type requires; its kind `waiting` is a lead's, which sameboard answers itself when a slice asks)
    Its `attachments`, as `note`'s, is a list of paths to pictures and PDFs inside the run's working directory, copied into the store with the entry (`readAttachments` in `src/daemon/endpoint.ts`, then the core's `checkAttachments`); one refused refuses the whole call, and a `waiting` ask takes none.
  - `pull_request` (`mcp__sameboard__pull_request`, registers a pull request link on the calling task)
  - the docs tools `doc_write`, `doc_read`, `doc_list` (`mcp__sameboard__doc_*`, reaching the calling task's project)
  - `doc_edit` (`mcp__sameboard__doc_edit`, replaces one exact text of a doc of the calling task, or of the project with `scope: project`; refused when the text is absent, found more than once, unchanged by it, or the result is over `doc_write`'s limit)
  - `create_task` (`mcp__sameboard__create_task`, creates a Backlog task recording the calling task as its creator; `title` names it, required; `depends_on` lists the numbers of the tasks it depends on, `type` its type, required)
    How many tasks one task may create, with `file_triage` counted, is the setting `agents.tasks-per-task`, read for the creating task at each call by `taskCreationLimit` in `src/core/index.ts`, and nowhere else.
  - `priority` on `create_task`, `file_triage` and `edit_task` is a level's name in lower case (`PRIORITIES` in `src/core/priority.ts`), optional.
    Left out, a task `create_task` makes from a task whose type leads (`isLead`) has its creator's priority at that moment, and any other task, a triage task included, is Medium.
    A priority given wins, and a lead's later change does not reach its slices (`createTaskForAgent` in `src/core/index.ts`).
  - `file_triage` (`mcp__sameboard__file_triage`, files a Backlog task marked triage from a title, a description and a type, required; when the description is close to an open triage task it files nothing and names it, unless `confirm` is true)
  - `triage_list`, `triage_read` and `triage_seen` (`mcp__sameboard__triage_*`: the open triage tasks of every project, one in full, and a sighting added to one, a note in its conversation recording the calling task, from which the count of sightings is worked out)
  - `task_list` and `task_read` (`mcp__sameboard__task_*`: the tasks of the calling task's project, open ones or with `closed` all, and one in full, in any state, each conversation entry numbered; `task_read` with `part: "ask"` gives its heading and open ask alone, with `after: <entry number>` its heading and only the later entries; nothing is stored about what a caller read)
  - `edit_task` (`mcp__sameboard__edit_task`, changes an open task of the calling task's project: its description, title, model, type, priority and dependencies, under the rules of `task edit`; `null` clears a field, `depends_on: []` the list)
  - `ready_task` and `close_task` (`mcp__sameboard__ready_task`, `mcp__sameboard__close_task`: a Backlog task of the calling task's project made Ready, and a task of it closed as Done or, with `drop`, Dropped, under the rules of `task ready` and `task close`, never the calling task itself; each description says to use it only when the developer asked)
  - `note` (`mcp__sameboard__note`, adds a line to the calling task's conversation without stopping the agent)
    It takes `attachments` as `ask` does.
  - `check_log` (`mcp__sameboard__check_log`: the failed checks of the calling task's open pull requests, or of the one `url` names, each with its log fetched by the daemon, `failedCheckLog` in `src/daemon/github.ts`, and cut by `cutLog` in `src/daemon/endpoint.ts`; told of by the CI nudge and the green step)
  - `reply_comment` (`mcp__sameboard__reply_comment`: a reply in the thread of a comment on a line or a file that sameboard sent to the calling task, posted by the daemon, `replyToComment` in `src/daemon/github.ts`, with the line `🤖 AI generated` added; refused for an empty text, one over `MAX_REPLY` characters, or a comment not sent to that task)
    It is refused for a comment whose thread already ends with sameboard's reply after it (`replyTarget` in `src/core/index.ts`).
    When its time limit runs out it says the outcome is unknown, and the comment's `reply_tried_at` stays set until the next check reads a reply ending with the footer in that thread, kept as sameboard's (`recordReviewComments`).
  - `answer_task` and `pass_to_developer` (`mcp__sameboard__answer_task`, `mcp__sameboard__pass_to_developer`: a lead answers the open ask of a task it created, so that its agent resumes, or passes it on to the developer with a recommendation; both refused unless the calling task is a `lead` and the task named was created by it)
    `answer_task` takes `verdict`, `approved` or `sent_back` (`VERDICTS` in `src/core/index.ts`), required for a plan or a hand-back and refused for a question; the refusal names the argument and its values (`VerdictRequiredError`), so a lead started before it recovers in the same turn.

## Conventions

- Everything that speaks Claude Code's input protocol (the launch arguments for it, the lines written to the agent, the reading of its output for echoes and the result line) lives in `src/daemon/channel.ts` and nowhere else.
  `test/fixtures/fake-agent.mjs` speaks the same protocol: a change to one is a change to the other.
- A test stops no daemon by hand for safety's sake: `test/daemons.ts` (through `test/setup.ts`, `test/global-setup.ts` and `e2e/global-setup.ts`) finds and stops every daemon a run started, at the end of each test and of the run, however the run ends, and fails the run if one is left.
  A test that runs a process with an environment of its own keeps `process.env` in it, which is how its daemons are recognised.
- The daemon runs `gh` only through `src/daemon/github.ts`, as it runs `git` only through `src/daemon/git.ts`.
- Everything that speaks Telegram (the Bot API's address, `fetch`, its methods, its errors, the token's file, the polling loop) lives in `src/daemon/telegram.ts` and nowhere else, for the daemon and the CLI alike.
  Every error text leaving it has the token replaced by `<token>`; never log an address, a request or an error object of it as it is.
- Everything that speaks Milkdown (its editor, its presets and plugins, ProseMirror's view) lives in `web/src/MarkdownField.tsx` and nowhere else: the page's one box that edits Markdown, a string in and a string out, calling `onChange` only for a change the developer made.
  Its look is `markdown-field` and `markdown-field-input` in `web/src/index.css`.
- The page's guard against leaving with something typed and not saved lives in `web/src/LeaveGuard.tsx` and nowhere else (task 495): `LeaveGuard`, mounted once around `App` by `web/src/main.tsx` under a data router (`createBrowserRouter`), holds the router's one blocker, the `beforeunload` listener and the confirmation.
  A form that holds typed text only says so with `useUnsaved(<changed>)`, and calls what it returns before its own save moves to another screen.
  A move that keeps the path (another search) is never held.
  A component test that needs the guard renders under `Guarded` of `web/src/guarded.tsx` and reads the browser's warning with `asksToStay` there.
- Tests type into a `MarkdownField` through one helper, never `fireEvent.change` or Playwright's `fill` (whose text Milkdown's input rules never see): `typeInto` in `web/src/typing.ts` for the component tests (with `pressKey`, `clearField` and `fieldText`), `typeInBox` in `e2e/sameboard.ts` for the browser flows, and `typeMarkdown` in `scripts/screenshots.mjs`.
- The page's theme lives in `web/src/index.css` and nowhere else: its Tailwind theme variables (light, and dark under `prefers-color-scheme`), the shared looks (`btn`, `btn-primary`, `card`, `field`, `badge`) and the shell's classes.
  The marks' classes are `chip` (with `chip-plain` and `chip-warn`) and `task-id`, and the buttons' kinds `btn-quiet`, `btn-danger` and `btn-danger-fill`.
  The shell is a sidebar, and its classes are `logo-mark`, `side-link`, `side-link-icon`, `project-swatch`, `project-swatch-all`, `count-pill`, `count-pill-warn` and `rail-dot`.
  The Board's classes are `lane` (a lane of In flight or Closed), `task-card` (its cards) and `need-card` (a card of Needs you, with `need-attention` or `need-failed` for its edge).
  Dragging a card (task 479, `web/src/BoardDrag.tsx`) uses `drag-ghost` (the copy that follows the pointer), `drag-source` (the card's place kept in its lane), `drop-open` and `drop-closed` (a lane that takes the card or refuses it, read from its `dropLanes`), `drop-over` (the lane under the pointer), `need-region` (a region of Needs you, boxed when marked) and `drop-notice` (the notice of a refused drop, with the daemon's sentence).
  Done and Dropped are dropped on through the bar docked at the bottom during a drag (task 480, `CloseBar` in `web/src/BoardDrag.tsx`: `close-bar` and `close-target`) and Closed's lanes, a drop the daemon's `dropLanes` lists asking `DropConfirm` (`web/src/DropConfirm.tsx`) first, and any other sent at once.
  The Board's bar and menus use `filter` (the type select), `segmented` and `segment` (the priority toggles), `switch` (a checkbox drawn as a switch, Show closed), `popover` (a card's actions, opened from its ⋯) and `menu-btn` (the ⋯, at 60% until its card is hovered or it is focused), with `menu-row` for each action in the popover.
  A human task's mark on the Board is `chip-human` (its type), `task-card-human` (a lane's card) and `need-waited` (a card of Agents wait for you), on the tokens `--color-human`, `--color-human-soft` and `--color-human-ink`.
  The Task page's classes are `state-pill` (its state's pill, round) and `reveal` (Copy, shown with its row's hover or keyboard focus), and its tokens `--color-lead-soft` and `--color-lead-ink` (a lead's marks).
  Its left column's sections are `ctx-group` (a folding `<details>`, with `ctx-chevron` in its summary, turning when open), and a pull request's approval is `approve-toggle` (with `is-approved` once approved: the green pill that opens a confirmation, never withdraws by itself).
  Its right column's panel of what waits is `ask-panel` (edged in Attention's colour, with `ask-failed`, `ask-held` or `ask-lead` for another edge).
  Attention's choice of kind uses `segmented` and `segment` with a `count-pill` in each, and the rule `.segment[aria-pressed="true"] .count-pill` keeps the pressed segment's count on `surface`.
  Screens and marks name its tokens (`bg-surface`, `text-ink-muted`, `bg-state-done`, …) and never a colour, a font or a shadow of their own; one the theme lacks is added there.
- Every route under `/api` of the page listener answers only a request carrying the page's key (`X-Sameboard-Key`, checked by `protection` in `src/daemon/page.ts`), `/api/events` alone left out, so it must never carry data.
  The key reaches a browser only through the home (`page.key`, `ensurePageKey` in `src/daemon/control.ts`) and the address the CLI prints (`keyedAddress`): never serve it, log it or write it to `daemon.json`.
  A confined run is refused the file by name (`hidden` of `readMachine`, `denyRead` in `src/daemon/confinement.ts`), since the read block hides only the home and the common mount points; a copy of the key anywhere else would not be.
  A test's requests carry it through `test/page-key.ts`; the browser flows through `e2e/playwright.config.ts`, `e2e/key.spec.ts` alone going the way a browser gets it.
- The daemon runs a repository's worktree set-up command (`worktree.setup`) only through `src/daemon/setup.ts`, unconfined, with `SAMEBOARD_CHECKOUT` set; daemon tests shorten its 10 minutes with `setupTimeLimitMs`.
  It is the developer's text from the settings only: never read it from a file in a repository or a worktree, and never give an agent tool a way to set it.
- A routine's text depends only on where its agent works (`Place` in `src/daemon/instructions/assemble.ts`: a worktree or not, its branch or none), never on the task: `test/fixtures/instructions/` holds one file per routine and place (`code-routine.txt`, `investigation-routine.txt` and `design-routine.txt` in a worktree, `investigation-routine-directory.txt` and `design-routine-directory.txt` in the task's directory).
  A lead's are `lead-routine.txt` and `lead-routine-directory.txt`.
- The types of task live in `src/core/task-types.ts`, one entry each (its name, the key of its routine, what it hands back, its kind of worktree); `src/daemon/instructions.ts` maps a routine's key to its text.
  The store records only a task's type's name.
- The agent's instruction text (appended to its system prompt) lives in `src/daemon/instructions/` and nowhere else: the base every agent gets (`base.ts`), the blocks, each a step written once (`blocks/`, one file each), and one file per routine, naming its blocks in order (`routines/`).
  `src/daemon/instructions.ts` only chooses.
  A block never writes a step's number: it takes it from the assembler (`stepOf`, `next`).
  The prompts, automatic answers and message headings live in `src/daemon/messages.ts`.
- Tests import these texts rather than copying them, with one exception: `test/fixtures/instructions/` holds the assembled instruction text byte for byte, so a change of wording edits it too and its diff shows the text as the agent reads it.
- A change to that instruction text needs the plan approved before any file is changed: every agent of every task reads it.
- A new ADR, roadmap or other design doc of sameboard is a Markdown file in `docs/<folder>/` (lower-case slug, an ADR numbered `NNNN-`), added by a pull request, never a sameboard project doc.
  A `designer` task cannot commit: it hands back its doc `Decision`, and making it an ADR is a pull request adding it to `docs/adr/`.
- A decision is recorded as a new file in `decisions/`, named `YYYY-MM-DD-short-slug.md`, holding one line: `- YYYY-MM-DD — what was chosen, and why`.
  Never add a line to the Decisions list in `ARCHITECTURE.md`: it is closed, and `npm test` fails if it grows.
  One file each, so two pull requests that both record a decision do not conflict.
- In `README.md`, the pages of `docs/guide/`, `ARCHITECTURE.md` and `CLAUDE.md`, one sentence per line, the next sentences of a bullet indented under it: git merges line by line, so two pull requests that each add a sentence to one long line conflict.
  Add a sentence or a list item rather than rewriting an existing one.
  Never reflow or rewrap text the task does not change.
  What tasks keep adding to (commands, options, variables, tools, details a screen shows) is a list, one item per line.
  `test/docs-lines.test.ts` fails on a line that holds a second sentence or more than 500 characters (tables, code blocks and the closed Decisions list of `ARCHITECTURE.md` left out).

## Keeping this file true

Add a rule when a mistake has been made twice, or when a command or convention comes into existence.
Nothing speculative.
When a rule stops being true, delete it in the pull request that made it untrue.
