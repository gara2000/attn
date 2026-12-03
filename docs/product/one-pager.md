# One-pager

The reference every later decision is held against. Source: the product brief (Google Doc "Await: Product Brief", draft 1). "Switch" is the working name. If this page and a task disagree, the page wins or the page is changed first.

## Who it is for

One developer who already delegates daily work to Claude Code and runs three or more sessions in parallel. They choose their own tools and pay for their own agent subscription.

## The problem

With several agents running, the developer's attention is the limit. Agent state is hidden inside sessions, agents wait unnoticed for an answer, every switch back costs context, and plans and findings are scattered across transcripts.

## What Switch is

A task workspace where agents pick up tasks and every point that needs a human decision arrives in one attention queue. The developer stops checking sessions and returns to a task only when it is their turn.

## The one loop

This loop is the product. Everything else waits until it works end to end.

1. The developer creates a task and marks it Ready.
2. An agent starts on it without further action.
3. When the agent needs the developer, the task appears in the attention queue with what is being asked.
4. The developer answers. The agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

## What it will not do (for now)

- Teams, sharing, permissions, accounts
- Agents other than Claude Code
- Running or billing agents on our infrastructure: agents run in the developer's own Claude Code
- Sync with Jira, Linear or GitHub Issues (a link in the description is enough)
- More than one task type, custom types, per-type lifecycles
- A document editor, standalone documents
- Pull request tracking and automatic closing on merge
- A board or status view, notifications, mobile
- Crash recovery beyond "the task says it failed"

Each of these is in the brief or was built in the first attempt. They come back one at a time, each as its own slice, after the loop works.

## How we build it

- A walking skeleton first: the loop above in its thinnest form, driven from the simplest surface.
- Then one vertical slice at a time. A slice adds one behaviour the developer can run and see; if it cannot be demonstrated, it is too big.
- One or two agents at a time until the skeleton works.
- Architecture decisions are taken by Firas and written in one architecture page that is updated with every slice.

## Done, for the first version

Firas runs his own agent work through Switch for one week without opening a terminal to check on an agent.

Longer term (from the brief): 10 developers Firas does not know still use it weekly, four weeks after they started.
