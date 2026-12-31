# Sameboard

**One board for you and your agents.**
**Every task has an outcome.**

Sameboard is a local task workspace for you and your Claude Code agents: your tasks and theirs on one board, and each agent's task held to its outcome, a merged pull request, findings or a decision.

![The Sameboard board in light: under Needs you, one agent's question and one of your tasks an agent waits for; in the lanes, your own tasks among the agents', a slice With lead under a lead with 2 of 5 slices done, and two approved pull requests in Merging, one "2nd to merge".](docs/board.png)

![A walk-through of about a minute on the page: you add a task of your own and an agent's task that needs it, under Agents wait for you; you close yours and the agent starts; it writes its plan in a doc you open, and asks a decision you answer; its pull request fails CI and Sameboard sends it back to the agent by itself; you approve, the queue waits for its checks, merges it and the task closes.](docs/demo.webp)

The walk-through is recorded by a script on sample data, with a stand-in agent in place of Claude Code (`npm run demo`).

## Three things to check

- **One board.** Your tasks and your agents' are on the same board, and an agent's task that needs one of yours puts it under **Agents wait for you**, "waited for by" that task.
- **The outcome held.** A builder that hands back without its pull request is refused ("Not recorded: this is a builder task, and its hand-back needs a pull request, registered with the pull_request tool, and none is."); the pull request is then followed through failed checks, review comments and the merge queue ("✓ Approved · 2nd to merge"), and the merge closes the task.
- **The lead.** A lead cuts a feature into slices and answers their asks first; `sameboard stats --lead <task-id>` counts the asks it answered and the ones it passed on to you ("Passed on: 3.").

  ![A walk-through of about a minute on the page: a lead cuts a feature into three slices; a slice's ask goes to the lead, under With lead, and the lead answers it; another slice's hand-back is passed on to you with the lead's recommendation; you approve its pull request, the queue merges it and the lead's card says 1 of 3 slices done; sameboard stats --lead counts the two asks that went to the lead and the one passed on to you.](docs/demo-lead.webp)

  The walk-through is recorded by a script on sample data, with a stand-in agent in place of Claude Code (`npm run demo -- --scenario lead`).

## Try it

```bash
npm i -g sameboard
cd your-repo
sameboard try
```

An agent reads the repository, changes nothing, and asks you to check its findings on the page, which opens by itself.

- **Needs:** Node 24 or newer, Claude Code installed and logged in, and git; `gh` logged in for the pull request features.
  `sameboard doctor` checks them, and `sameboard try` runs the same checks first.
- **Platforms:** checked on macOS.
  On Linux it installs and the daemon runs, but no agent has been run there yet.
  Windows is not supported (WSL counts as Linux).
- **Upgrade:** `npm i -g sameboard@latest`, then `sameboard restart` (see [Upgrade](docs/guide/install.md#upgrade)).
- **After a reboot:** run `sameboard start`; there is no start at login.

## How it works

1. You create a task and mark it Ready; an agent works it, or you do (a `human` task).
2. An agent starts on it without further action.
3. When the agent needs you, the task appears in front of you with what is being asked.
4. You answer, and the agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

Every task has a type, and each type ends on its outcome:

| Type | Ends on |
|---|---|
| `builder` | a merged pull request |
| `fixer` | a merged pull request |
| `investigator` | findings, a doc you check |
| `designer` | a decision, a doc you check |
| `lead` | its slices merged |
| `human` | yours: you work it, and a pull request you link is followed to the merge |
| types of your own | a doc or a pull request, as you define it (`sameboard type add`) |

## Beside the tools you know

- Claude Code's agent view shows your sessions; sameboard runs your tasks.
- Tools that run several agent sessions side by side run sessions; sameboard follows the work to its end.
- Your team's plan stays in Linear, Jira or GitHub Issues; sameboard is your own desk, what you and your agents do now, on your machine.

## Is it safe

- Agents run confined by default, inside Claude Code's own sandbox: each writes only in its task's worktree, cannot read your private keys, `~/.claude` or your other projects, and reaches only GitHub and the package registries.
- Full permissions are a setting you choose, after a warning you confirm (`sameboard config set permissions full`); see "Agents run confined" under [Watching an agent](docs/guide/agents.md#watching-an-agent).
- Sameboard runs your own `claude` under your own login: nothing to buy, no credential handled, and its holds before a limit keep you inside your subscription (see [Before the limit](docs/guide/usage.md#before-the-limit)).

## Status and limits

- **Claude Code only, on purpose:** sameboard drives Claude Code's own sessions and its sandbox, rather than what several agents have in common.
- **Checked on macOS:** that is where it is built and used every day; on Linux it installs and runs but no agent has run there yet, and there is no Windows (WSL counts as Linux).
- **One maintainer, MIT:** so a fork can go on if the maintainer stops.
- **One developer, no teams, no accounts, no server:** everything stays on your machine, the store in `~/.sameboard` and the page on `127.0.0.1`.
- **Version 0.1.0:** below 1.0, a minor version may change what you type.

## The guide

The reference is in [docs/guide/](docs/guide/), one page for each subject:

- [Install and upgrade](docs/guide/install.md): [Install](docs/guide/install.md#install), [Upgrade](docs/guide/install.md#upgrade), [The old names](docs/guide/install.md#the-old-names) and [Run it](docs/guide/install.md#run-it), the daemon
- [Tasks](docs/guide/tasks.md): creating, types, titles, priority, dependencies, directories, and [Tasks you work yourself](docs/guide/tasks.md#tasks-you-work-yourself)
- [Talking to your agents](docs/guide/talking.md): asks and answers, `task tell`, pausing, decisions, notes
- [The page](docs/guide/page.md): the board, the task page, Attention, Projects, Docs and Settings
- [Agents](docs/guide/agents.md): worktrees, [confinement](docs/guide/agents.md#watching-an-agent), watching an agent, and what the agent does on a [code task](docs/guide/agents.md#what-the-agent-does-on-a-code-task) and on the [other types](docs/guide/agents.md#what-the-agent-does-on-an-investigator-task)
- [Pull requests](docs/guide/pull-requests.md): [merging closes the task](docs/guide/pull-requests.md#merging-closes-the-task), comments, approving and [the merge queue](docs/guide/pull-requests.md#the-merge-queue)
- [Leads](docs/guide/leads.md): a lead [answers its slices first](docs/guide/leads.md#a-lead-answers-its-slices-first), and [a lead's figures](docs/guide/leads.md#a-leads-figures)
- [Types of your own](docs/guide/types.md)
- [Notifications, your phone and keeping the Mac awake](docs/guide/notifications.md)
- [Usage and where the time went](docs/guide/usage.md): [where the time went](docs/guide/usage.md#where-the-time-went) and [your Claude usage](docs/guide/usage.md#your-claude-usage)

## Contributing and licence

Sameboard is open source under the [MIT licence](LICENSE).
To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md): open an issue first, and sign off each commit (`git commit -s`).
How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

## Licence

sameboard is under the MIT licence: you may use, copy, change, merge, publish, distribute, sublicense and sell it, provided the copyright and licence notice are kept with it.
The full text is in [LICENSE](LICENSE).
To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md): open an issue first, and sign off each commit (`git commit -s`).

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts of the system and how they fit.
- [decisions/](decisions/): the decisions made after 1 Dec 2026, one file each (earlier ones are listed in ARCHITECTURE.md).
- [CLAUDE.md](CLAUDE.md): how agents work in this repository.
