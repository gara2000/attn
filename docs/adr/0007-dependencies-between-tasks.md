# ADR 0007 Dependencies between tasks

Status: **accepted**, 28 Nov 2026 (Firas). Built by work E of `roadmap/Switch runs Switch`.

## Context

Work is cut into slices that build on each other. Switch has no way to say so: the order lives in a sentence at the top of each task ("cannot start before D1 is merged") and in the developer's memory. A dependent task therefore sits in the Backlog until its developer notices that the task before it is done, and a task released too early builds on code that is not there.

## Decision

1. **A task can depend on other tasks.** The store holds the list; a task may depend on several tasks and several may depend on it. The tasks can be in different projects. A task cannot depend on itself, and a dependency that would close a circle is refused.
2. **A dependency is met when the task depended on is Done.** A merged pull request already makes a task Done; a task with no pull request is Done when it is closed as done. Nothing else is checked: not the merge by itself, not the installed version.
3. **Dependencies only hold a Ready task.** Backlog and Ready keep their meaning: the developer releases a task when they choose. A Ready task with a dependency that is not met is not started; it starts by itself once every dependency is Done. A Backlog task stays in the Backlog whatever its dependencies. A task that has already started (Doing, Attention, Failed and retried) is never held.
4. **No new state.** A held task is Ready. Being held is worked out from the dependencies each time it is needed (when the daemon picks a task, when a list or a page is shown) and stored nowhere, so it cannot disagree with them.
5. **A held task says so.** Lists, the task page and its card on the board show `depends on <project>#<n>` with that task's state. The task depended on shows which tasks need it.
6. **A dropped or failed dependency holds.** Failed is not final, so the dependent task simply waits. If the task depended on is Dropped, the dependent task stays held and shows that it is held by a dropped task; the developer removes the dependency or drops the task. Nothing is dropped or released automatically.
7. **The word is "depends on".** `switch task create --depends-on 25,30`; `switch task edit 26 --depends-on 25` replaces the list and `--no-depends-on` clears it, on any open task.
8. **The developer and agents can declare dependencies.** The CLI and the page for the developer; the `create_task` tool takes the dependencies of the task it creates, so an agent that splits work into several tasks can order them. Tasks created by agents still wait in the Backlog.

```
Backlog ──(you release)──▶ Ready ──(every dependency Done?)──▶ Doing
                             │              │
                             │              no: stays Ready, shown "depends on default#25 (doing)"
                             │
                             └─ no dependency: starts as today
```

## Why

- **Done, not merged or installed** (2): one rule for tasks with and without a pull request, and a signal Switch already has. An agent works in a worktree cut from `main`, so it has the code of a Done task without the running Switch being upgraded.
- **Hold only Ready** (3): releasing a task stays a decision of the developer. A chain released in one go then runs in order by itself; a chain left in the Backlog does nothing.
- **Computed, not stored** (4): a stored "waiting" state would have to be kept in step with the dependencies through every close, drop, retry, edit and crash.
- **Hold on Dropped** (6): starting a task whose base was abandoned is worse than a task that waits and says why.

## Rejected

- **Released automatically from the Backlog** when dependencies are met: the Backlog would stop meaning "not until I say".
- **A confirmation after Done** (for example after upgrading the installed copy): brings back the manual step this removes.
- **Dropped counts as met**, and **dropping a task drops its dependents**: the first starts work on a missing base, the second closes tasks nobody asked to close.
- **Starting a dependent task from the unmerged branch of the task before it**: saves waiting for the merge, but every review change to the first branch has to be carried into the second.

## Consequences

- The daemon's choice of the next task gains one condition; nothing listens for "a task became Done".
- Stage D's tasks, which state their order in a sentence, get real dependencies once the first slice of E is installed.
