# Sameboard beside the tools you know

This page answers "why not X" with what was checked.
Sameboard stands beside these tools, not against them: each has a case where it is the better choice, and the page says so.

## How to read it

- Every fact about another tool was checked on **25 Dec 2026**, on macOS, with Claude Code 2.1.332 and sameboard 0.1.0.
- **Tried** means it was run here, from a task to a pull request, through its command line, with Claude Haiku on one throwaway repository.
- **Read** means it was read in the tool's own repository or documentation and not run.
  A read cell can be wrong in practice.
- A fact not found is left out, never guessed.
  A tool is not said to lack something unless the page says it was looked for and not found.
- What was tried is Claude Code's agent view (2.1.332), T3 Code (0.1.17, 19 Dec 2026) and Paseo (0.22.4, 23 Dec 2026).
  Everything else here was read.
- What the trial could not show: it saw each tool through its command line and never its window or phone app.
  No pull request was merged by any tool, so every "merges" cell is read.
  CI could only fail, never pass, and there was one GitHub account, so a comment "from someone else" could not be made.
  Each tool ran one task, so nothing here measures quality or speed.
- Stars are from `gh api` on 25 Dec 2026.

The page is a snapshot.
A tool changes with each release: a cell is true of the version and the date beside it, and no later.
It is checked again when the developer has tried the main tools by hand, and the "checked on" date above moves only when that is done.

## Where sameboard stands

Three things together, none of which was found in another tool:

- Your own Claude subscription: sameboard runs your own `claude` under your own login.
- Your tasks and your agents' on one board, with your own tasks marked as yours.
- A type of task with an outcome it is held to: a hand-back refused without its pull request or doc, the pull request followed through failed checks and review comments to the merge, and the merge closes the task.

Each alone is shared with other tools below.
The weakest cells of that claim are named in each section.

## Claude Code's agent view

Agent view is in Claude Code itself.
Version 2.1.332 was tried; the documentation read describes up to 2.1.358.

| | Agent view | Sameboard |
|---|---|---|
| Shows that an agent waits | **Tried:** `claude agents --json` gives `"status": "waiting"`; the screen lists it under "Needs input" with the question and its options | The board's Needs you, with the ask and its decisions |
| Answering | **Tried:** a key on the row opens a reply box; press 1 or 2, or type | On the page, the CLI or Telegram |
| A pull request's red check | **Tried:** nothing happened until the session was told by hand; then it fixed it | Sent back to the agent by default, for every task |
| A reviewer's comment | **Tried:** nothing happened | Sent back for a trusted author, when `review.comments` is on |
| Merging | **Read:** the documentation says to review and merge it yourself | Approve, then it merges in a queue |
| Confinement | **Tried:** a worktree, and no prompt for a push or `gh pr create`. **Read:** the OS sandbox is optional and off | Confined by default, inside Claude Code's sandbox |
| Tasks, types, dependencies, backlog | **Read:** none | Yes |
| Agents | **Read:** Claude only | Claude Code only, on purpose |
| Licence, price | **Read:** closed; needs an Anthropic account | MIT, free |
| Stars | 160,403 | |

Also tried: agent view lists sameboard's own agents among its sessions, without sameboard's states.

**Agent view is the better choice** when you want nothing to install, use Claude only and want a list of sessions and their questions.
It is already in Claude Code, and the question and its options are on the row, answered with one key.

## Orchestrators

These run several agent sessions side by side.
Three were tried and four read.

### Tried

| | T3 Code 0.1.17 (19 Dec 2026) | Paseo 0.22.4 (23 Dec 2026) |
|---|---|---|
| Shows that an agent waits | **Tried:** `t3 thread start --wait` exits with code 2; `t3 thread list` says `needs input` | **Tried:** `paseo wait` ends on "Agent is waiting for permission: question" |
| Answering | **Tried:** `t3 thread send <id> "<answer>"` | **Tried:** no answer command; the request was denied and the answer sent as a message |
| A pull request's red check | **Tried:** after being asked to watch it, it read the failed check and reported the cause. **Read:** the watch is off until asked or toggled | **Tried:** after being asked to subscribe, it read the failed check and reported the cause. **Read:** nothing subscribes by itself |
| A reviewer's comment | **Tried:** a comment from the same account did not wake it in 7 minutes. **Read:** it wakes on "someone else" commenting | **Tried:** woken within about a minute, it changed the code and pushed |
| Merging | **Read:** buttons, auto-merge, stack merge | **Read:** buttons for merge, auto-merge and a local merge; no queue |
| Confinement | **Tried:** a worktree only when asked; no prompt at any point. **Read:** the default is "Full access", no sandbox | **Tried:** a worktree; stopped more than ten times to ask. **Read:** no sandbox |
| One agent over others | **Read:** `delegate_task`, `create_threads`; no agent answering another's question found | **Read:** agents create and prompt agents; no agent answering another's prompt found |
| Tasks, types, dependencies, backlog | **Read:** none; a thread is the unit | **Read:** none |
| Phone | **Read:** iOS and Android apps | **Read:** iOS and Android apps, web UI |
| Agents | **Read:** Claude Code, Codex, OpenCode, Copilot and more | **Read:** 11 native, more through ACP |
| Licence, price | **Read:** MIT, free | **Read:** Apache-2.0, free; a paid cloud Hub is optional |
| Stars | 111,648 | 28,879 |

**T3 Code is the better choice** when you want several agents (Codex, Copilot, others) from one place, or to drive it from a script: its command line was the cleanest of the three tried, with an exit code for "waits" and a command that answers.
**Paseo is the better choice** when you want a daemon you reach from a phone app, with no account: its own apps, an optional relay, and a subscription to checks and comments that woke the agent.

### Read only

| | Orca 1.4.322 (24 Dec 2026) | cmux 0.65.2.2 (27 Oct 2026) | Paradev 2.0.24 (24 Dec 2026) | Agent Orchestrator 0.16.2 (19 Dec 2026) |
|---|---|---|---|---|
| Shape | **Read:** Electron app, headless `orca serve`, phone apps | **Read:** Mac terminal, cloud VMs | **Read:** desktop app, CLI, phone apps | **Read:** desktop app with an `ao` CLI, phone apps |
| A pull request's red check | **Read:** a red chip and a "Fix broken checks" button; not automatic for ordinary worktrees | **Read:** nothing found | **Read:** shown; "Fix findings" by hand; automatic through paid Automations | **Read:** "go back to the worker that owns the branch until the PR is approved" |
| A reviewer's comment | **Read:** no automatic send-back found for ordinary worktrees | **Read:** nothing found | **Read:** shown; send lines to an agent by hand | **Read:** the same as red checks |
| Merging | **Read:** button, GitHub auto-merge, merge queue | **Read:** none found | **Read:** a button, on the phone too, merge queue | **Read:** `ao pr merge`, by a person or the orchestrator |
| Confinement | **Read:** "not a security sandbox"; permission-bypass flags pre-filled by default | **Read:** none for local agents; prompts kept | **Read:** "not a sandbox"; skip-permissions flags by default | **Read:** "It does not confine a process that runs as your OS user" |
| One agent over others | **Read:** experimental, off by default: a coordinator, tasks with dependencies, workers that ask it | **Read:** agents message agents | **Read:** an `orchestrate` skill and MCP server | **Read:** an orchestrator agent receives workers' questions |
| Tasks from issues | **Read:** a Tasks view of GitHub, Linear and Jira items | **Read:** none found | **Read:** a board from Linear, GitHub or the app | **Read:** a board with lanes |
| Agents | **Read:** any CLI agent | **Read:** any terminal agent | **Read:** about 21, plus custom | **Read:** several |
| Licence, price | **Read:** MIT, free | **Read:** GPL-3.0 and BUSL-1.1; cloud and phone $15 to $200 a month | **Read:** MIT; Pro $20 a user a month | **Read:** Apache-2.0 |
| Stars | 212,654 | 29,320 | 17,708 | 16,190 |

**Agent Orchestrator is the better choice** when you want the same loop as sameboard with a desktop window and more agents.
Of everything read, it alone states sameboard's central sentence as its own: checks, comments and conflicts go back to the worker.
This was read, not tried, and whether it does what it writes is not known.
**Orca is the better choice** for one agent directing others on a large job: it is the only tool read whose workers ask a coordinator and whose tasks have dependencies, and it has GitHub's merge queue.
**cmux is the better choice** when you want to stay in a terminal and only be told which pane waits: its own documentation calls it "a primitive, not a solution".
**Paradev is the better choice** for a reviewing screen: diffs, comments, tasks from Linear and GitHub, and merging from the phone.

## Trackers with agents

Both were read only, through extracts of their pages, so a wording may not be exact.
Jira was not read, and is not on the page.

| | Linear | GitHub Issues with Copilot coding agent |
|---|---|---|
| The hand-over | **Read:** an issue is delegated to an agent while a human stays its assignee | **Read:** the issue is assigned to Copilot, and you are added as an assignee |
| Human and agent side by side | **Read:** the same issue object and lists; views filter by delegate | **Read:** the same lists and Projects; the agent is a bot among the assignees |
| Waiting and answering | **Read:** a session state `awaitingInput`; the human replies in the session | **Read:** no question tool documented; you steer with `@copilot` in a comment |
| CI and comments | **Read:** left to the agent's vendor | **Read:** workflows do not run on the agent's pushes until a person approves; "Agent Merge" (opt-in, paid) reacts to failed workflows and review feedback |
| Merging | **Read:** you merge it from Linear; a merged pull request moves the issue to Done | **Read:** a person merges; the agent cannot approve or merge |
| Where the agent runs | **Read:** the vendor's cloud | **Read:** an Actions runner or a cloud sandbox |
| Types, dependencies, backlog | **Read:** templates, priorities, cycles, triage, sub-issues; no checked deliverable found | **Read:** issue types, sub-issues, blocked-by, Projects; no checked deliverable found |
| Agents | **Read:** its own, Cursor, Codex, Devin, Copilot and others; Claude through MCP | **Read:** Copilot, Claude and Codex, billed through Copilot |
| Price | **Read:** agents on every plan, the free one included | **Read:** a paid Copilot plan |

Both put the human and the agent on the same issue, one as owner and one as worker.
Neither was found to have a task that is the human's alone and marked as such, which is what a sameboard `human` task is: work no agent takes, which agents' tasks can wait for.

**Linear or GitHub Issues is the better choice** for a team, and for work that already lives in issues: shared ownership, cloud agents, nothing running on your machine.
Your team's plan stays there.
Sameboard is your own desk beside it: what you and your agents do now, on your machine.

## What sameboard lacks

Sameboard does not do these, and each is something several of the tools above have, as tried or read on 25 Dec 2026:

- Other agents than Claude Code: all seven orchestrators have them (tried for T3 Code and Paseo, which listed their providers; read for the others).
- A native phone app with push: T3 Code, Paseo, Orca, Paradev, Agent Orchestrator and cmux (read).
  Sameboard answers through Telegram.
- GitHub's auto-merge: Orca, Paradev and T3 Code (read).
- Tasks taken from GitHub, Linear or Jira issues: Orca, Paradev, Agent Orchestrator, and the trackers themselves (read).
- A screen to read diffs and review a pull request: Paradev, Orca, T3 Code and cmux (read).
- Remote machines, SSH and cloud workspaces: Orca, cmux, Paradev and T3 Code (read).
- Size and age: the tools above have 16,000 to 213,000 stars; sameboard is one maintainer's, version 0.1.

## What none of them was seen to have

"Seen" means tried for three tools and read for the others, and silence in documentation is weak evidence.

- A task with a type whose hand-back is refused when its deliverable is missing: none of the seven tools or two trackers has a type or a checked deliverable (read).
- The pull request followed by default for every task, not on request: T3 Code and Paseo do it on request (tried), Orca by a button, Paradev in a paid tier (read).
  Agent Orchestrator writes that it does the same as sameboard (read).
- Agents confined by default: Orca and Paradev start Claude with permissions skipped by default (read), and T3 Code's default was "Full access" and prompted for nothing (tried).
- New work held before the subscription limit: Orca, Paradev and T3 Code show usage or switch accounts, and none was found to hold a start (read).
- Your own tasks marked as yours, with "Agents wait for you": not found in any of the seven; the trackers put human and agent on one issue (read).

Where several tools do the same, the page says so above.
