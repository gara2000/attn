# One-pager

The reference every later decision is held against. Source: the product brief (Google Doc "Await: Product Brief", draft 1), revised by ADR 0019. "Sameboard" is the working name. If this page and a task disagree, the page wins or the page is changed first.

## Who it is for

One developer who uses Claude Code on their own subscription, runs several agents at once, and wants their own tasks and their agents' managed in one place. They choose their own tools and pay for their own agent subscription.

## The problem

With several agents running, the developer's attention is the limit. Agent state is hidden inside sessions, agents wait unnoticed for an answer, every switch back costs context, and plans and findings are scattered across transcripts. Your own work lives somewhere else, so no place shows what you and your agents are each waiting for.

## What Sameboard is

Sameboard is a local task workspace for you and your Claude Code agents: your tasks and theirs on one board, and each agent's task held to its outcome, a merged pull request, findings or a decision. The developer stops checking sessions and returns to a task only when it is their turn.

## The one loop

This loop is the product. Everything else waits until it works end to end.

1. The developer creates a task and marks it Ready. A task is worked by an agent, or by the developer (a `human` task, ADR 0018).
2. An agent starts on it without further action.
3. When the agent needs the developer, the task appears in front of them with what is being asked.
4. The developer answers. The agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

## What it will not do

- Teams, sharing, permissions, accounts
- Agents other than Claude Code
- Running or billing agents on sameboard's infrastructure: agents run in the developer's own Claude Code
- What a tracker has for your own tasks: due dates, sub-tasks, recurring tasks, a calendar
- Telemetry

## Later, on evidence

Sync with GitHub Issues or another tracker is the likely next step, decided after the launch from what users ask. Until then a link in the description is enough.

## Built since the first version

- Types of task, and types of your own
- Documents on tasks and projects
- Pull request tracking and automatic closing on merge
- A board, notifications and the phone
- Recovery after a crash

## How we build it

- A walking skeleton first: the loop above in its thinnest form, driven from the simplest surface.
- Then one vertical slice at a time. A slice adds one behaviour the developer can run and see; if it cannot be demonstrated, it is too big.
- One or two agents at a time until the skeleton works.
- Architecture decisions are taken by Firas and written in one architecture page that is updated with every slice.

## Done, for the first version

Firas runs his own agent work through sameboard for one week without opening a terminal to check on an agent.

Longer term (from the brief): 10 developers Firas does not know still use it weekly, four weeks after they started.
