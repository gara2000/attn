# Architecture

The map of the system: what the parts are and how they fit. Keep it to one page. How a component works inside belongs in its code, not here.

## The loop

Every component exists to serve one of these steps.

1. The developer creates a task and marks it Ready.
2. An agent starts on it without further action.
3. When the agent needs the developer, the task appears in the attention queue with what is being asked.
4. The developer answers. The agent resumes without further action.
5. Steps 3 and 4 repeat until the work is accepted, and the task closes.

## Components

| Component | Owns | Status |
|---|---|---|

None yet. A component is added here by the slice that introduces it.

Status is one of: planned, skeleton, working.

## How they connect

Nothing to connect yet. Dependencies point one way.

## Decisions

Dated, one line each, newest last: what was chosen and why.

No decisions yet.
