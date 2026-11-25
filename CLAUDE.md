# Working in Switch

Rules and commands for agents. What Switch is: [README.md](README.md). How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

## Read before working

- [ARCHITECTURE.md](ARCHITECTURE.md), including the loop at its top. Every change serves one step of that loop.

## How work is done

- One task is one vertical slice: one behaviour a person can run and see. If it cannot be demonstrated, stop and say the task is too big.
- One pull request per task, small enough to review in one sitting.
- Do not add a component, a dependency, or a tool that the task did not ask for. Propose it in the pull request description instead.
- Do not decide architecture. Where a choice is needed (a library, a storage format, a boundary), stop and ask, with two or three options and a recommendation.
- Problems noticed outside the task go in the pull request description under "Noticed", not into new tasks.

## Every pull request

- Updates ARCHITECTURE.md if the map changed: a component added, what a component owns, or how two components connect.
- Updates README.md if what a user can do changed.
- Says how to demonstrate the change.

## Commands

None yet.

## Conventions

None yet.

## Keeping this file true

Add a rule when a mistake has been made twice, or when a command or convention comes into existence. Nothing speculative. When a rule stops being true, delete it in the pull request that made it untrue.
