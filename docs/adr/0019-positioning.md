# ADR 0019 Positioning

Status: **accepted**, 26 Dec 2026 (Firas). Decided in task marketing#363, 25 and 26 Dec 2026, by the developer in four rounds.
It replaces the positioning of section 4 of the findings of marketing#360, whose evidence on the field stands.
Amended by ADR 0020: the name.

## Context

**What exists today**

- The repository is still private and `attn` is not on npm; version 0.1.0, MIT (ADR 0014).
  1,027 commits since 25 Nov 2026, 18 ADRs, 132 one-line decisions.
- Human tasks are built and merged (ADR 0018, 23 and 24 Dec 2026): the type `human`, Mine / Agents / All on the board, "Agents wait for you", notes, a linked pull request followed to the merge, hand-over both ways, agents creating tasks for the developer, "Your tasks" in `attn stats`.
- The README opened with "a task workspace for a developer who runs several Claude Code sessions in parallel" and "one attention queue", and had no picture. `package.json`'s description said "attention queue" too.
- The one-pager named as its reader one developer running three or more sessions, and listed nine things attn will not do, of which five have since been built.

**What constrains it**

- "Parallel agents" and "an attention queue" are crowded: many orchestrators, and Claude Code's own agent view has a "Needs input" list.
- "Humans and agents in one workspace" is crowded too, by larger products: Linear, GitHub and Jira each let an issue be assigned to a coding agent, running in the vendor's cloud for a team, on a plan, premium requests or credits.
  Read from web searches on 25 Dec 2026, not tried.
- None of the developer's three points (your own Claude subscription; your tasks and your agents' in one place; agents guided to an outcome by the task's nature) differentiates attn alone.
  Local orchestrators and agent view share the first; trackers own the second; roles as a persona are everywhere.
  The three together were seen in no field, and the third, said as an outcome attn checks and follows to its end, was seen nowhere.
- Nothing about a rival was tried first-hand.
  A public text may name a field by what it is for; it may state a fact about a named tool only once marketing#369 has tried it.
- Anthropic's legal page says the plans' limits "assume ordinary, individual usage", which bounds how the subscription is spoken of.
- ADR 0014, decision 2: attn says nothing about a later team layer.

The three points against four fields, as read on 25 Dec 2026 and not tried (a cell "not seen" means not described in what was read, which is weak evidence):

| Point | Local orchestrators | Claude Code itself | Trackers with agents | attn |
|---|---|---|---|---|
| Your own Claude subscription | Yes | Yes | No, or not simply | Yes |
| Your tasks and your agents' in one place | Not seen | No | Yes, with all a tracker has | Yes, in a light form |
| An outcome held by the task's nature | Not seen | Not seen | Partly: a draft pull request whatever the task | Yes: a deliverable checked, followed to the merge |

## Decisions

1. **Who is in the workspace: "you and your agents".**
   attn speaks to one developer, as "you", and of "your agents".
   It says one developer in the sentence itself, so "no teams" surprises nobody, and it is not the trackers' wording.
2. **What leads the message: one place first, then the outcome.**
   Every text opens on one place for your tasks and your agents', and follows at once with the outcome each agent's task is held to.
   Your machine and your subscription come third, as how it runs.
   The workspace alone is a to-do list beside a session list, and the path to the merge alone is one more orchestrator; together they say who does what.
   "From a task to a merged pull request" is the `builder`'s case of "every type of task has an outcome attn holds the agent to".
3. **Who attn is for:** one developer who uses Claude Code on their own subscription, runs several agents at once, and wants their own tasks and their agents' managed in one place.
4. **The category sentence:** "attn is a local task workspace for you and your Claude Code agents: your tasks and theirs on one board, and each agent's task held to its outcome, a merged pull request, findings or a decision."
   Where space is short it is cut after "one board".
5. **The tagline:** "One board for you and your agents. Every task has an outcome."
6. **The word is "type", always with its outcome.**
   attn says "type", never "role": a builder or a fixer ends on a merged pull request, an investigator on findings, a designer on a decision, a lead on its slices merged; a type of your own on a doc or a pull request; a `human` task is yours.
   "Type" is the product's own word (`--type builder`), and "role" is heard as a prompt with a name.
7. **The three proofs, shown everywhere, in this order:**
   1. One board: your tasks and the agents' together, and an agent's task waiting for yours, the board saying so ("Agents wait for you").
   2. The outcome held: a hand-back refused without its deliverable; the pull request followed through CI failures, review comments and the merge queue; the merge closes the task.
   3. The lead: a lead cuts a feature into slices and answers their asks first, with the count of asks that never reached you (`attn stats --lead`).

   Confinement is said under "Is it safe" and the holds before the limit beside the subscription; neither is a proof.
   The lead is the only proof with a number of its own, and it is what makes "you answer decisions" true.
8. **How attn speaks of the others:** each field is named once, by what it is for, and attn stands beside the tracker, not against it.
   - Claude Code's agent view shows your sessions; attn runs your tasks.
   - The orchestrators, no tool named, run sessions side by side; attn follows the work to its end.
   - The trackers: your team's plan stays in Linear, Jira or GitHub Issues; attn is your own desk, what you and your agents do now, on your machine.

   A comparison page that names tools comes only from what marketing#369 tried.
9. **The limits: a section "Status and limits" on the first screen, each with its reason.**
   Four lines, with no apology, and the version: Claude Code only, on purpose; checked on macOS, Linux as marketing#368 finds it, no Windows (WSL counts as Linux); one maintainer, MIT, so a fork can go on; one developer, no teams, no accounts, no server; version 0.1.
10. **The one-pager is revised in place, sync moved to "later, on evidence".**
    It gains who it is for (decision 3), a sentence in the problem (your own work lives somewhere else, so no place shows what you and your agents are each waiting for), the category sentence, and who works a task in the loop (an agent, or you).
    "What it will not do" keeps teams, other agents than Claude Code and running agents on attn's infrastructure, and gains what a tracker has for your own tasks and telemetry.
    "Later, on evidence" names sync with GitHub Issues or another tracker as the likely next step, decided after the launch from what users ask.
    The five lines since built are named as built.
11. **The launch story "attn builds attn":** one feature followed end to end, human tasks, built by attn in two days: the problem, the feature, the numbers (read from the developer's own store with attn's read-only commands, unflattering ones included, a cost called an estimate), what broke, the limits and how to try it.
12. **The README's first screen puts the proofs before the install:** name, tagline and category sentence; the picture and the walk-through; the three proofs; try it; how it works; beside the tools you know; is it safe; status and limits; the guide; contributing and licence.
13. **The one picture is the board, with all three proofs on it:** a still, in light, from the sample data of `npm run screenshots`.
14. **The demo is a walk-through recorded by a script,** playing the three proofs in order on the real page with the fake agent, recorded again at each release; the developer's own voiced video, with a real agent on a real repository, is theirs to make for the launch.

## Rejected

- **"Humans and agents"**: the plural promises a team attn does not have, and it is the sentence the trackers already use. **"A developer and their agents"**: two voices.
- **The path to the merge leading, human tasks as one proof**: it reads as an orchestrator with a better pipeline. **Two messages, one per text**: a reader of both does not know what attn is. **The machine and the subscription leading**: every orchestrator says it, and it invites the question of "ordinary, individual usage".
- **The one-pager's reader as written**: it says nothing of the developer's own tasks. **Small teams as the aim**: a promise ADR 0014, decision 2, refused.
- **"A board", plainly**: undersells the daemon and leaves findings and decisions out. **"You do your tasks. Your agents finish theirs."**: promises that agents always finish.
- **"Role" in the pitch**: two words for one thing, the crowded one in front.
- **Confinement as the third proof**: it is Claude Code's sandbox configured by attn, and the lead would become a feature.
- **attn as a solo developer's tracker**: the comparison attn loses. **Naming nobody on the README**: the first question, "why not agent view", stays unanswered where the reader looks.
- **The limits above the pitch**, or **on a page of their own**: a launch thread names them within the hour.
- **Keeping "no sync with trackers"**: declined; sync is named as the likely next step. **A positioning page beside the one-pager**: two references, and "the page wins" would no longer say which.
- **A GIF as the one picture**: one proof only, heavy in git. **The developer's video only**: to be recorded again each time the page changes. **A command `attn demo`**: it convinces nobody who has not installed, and `attn try` is already the live first run.

## Consequences

- "Attention queue", "orchestrator", "parallel agents" and "role" leave attn's descriptions of itself.
  The name `attn` and the page's Attention screen stay: they name a part, no longer the product.
- attn now stands next to the trackers.
  Every text must give the second half (the outcome, on your machine) with the first, or the reader compares human tasks with a tracker's issues, which have due dates, sub-tasks and teams.
- Naming sync as the likely next step is a public hint at a feature not designed.
  The first request after the launch will be an import from GitHub Issues, and the answer is "not yet, tell us what you need".
- The first screen keeps a section that does not sell (the limits) and puts the install about 25 lines down.
- The recorded walk-through is staged on sample data with a stand-in agent, and says so in one line.
- The comparison page waits for marketing#369; until then the README names fields, not tools.
- `package.json`'s description, the README's opening, the welcome `attn` prints and the repository's description on GitHub all change to the same sentence; the last is the developer's to set.
- The one-pager is the reference every later decision is held against: a task that widens human tasks towards a tracker, or attn towards teams, is held against it.

## Smaller points

- The voice is "you" everywhere, the category sentence included.
- The subscription is spoken of as "nothing to buy, no credential handled, your own `claude` under your own login", never as getting more out of a plan.
  The holds before the limit are described as keeping you inside it.
- The opening line of the problem, where one is needed: "your work in one tool, your agents in six terminals".
- The short form for places with one line (the package's description, the repository's): "A local task workspace for you and your Claude Code agents: your tasks and theirs on one board."
- Each proof on the first screen is one line and one fact that can be checked in the product (a refusal's text, "✓ Approved · 2nd to merge", a figure of `attn stats --lead`).
- The table of types on the first screen lists the built-in types with their outcomes, then `human` as "yours", then "types of your own".
- The picture is committed under `docs/` at a size fit for git, in light, with an alternative text that says what it shows.
- The comparison page states only what marketing#369 tried, each cell dated, and says where another tool is the better choice.

## Slices

Built by marketing#363's slices: this ADR and the one-pager (marketing#364 onward), then the README's first screen (marketing#365), the recorded walk-through, the comparison page and the launch numbers (marketing#407).
