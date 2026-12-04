# ADR 0003 Project, task and doc

Formerly ADR 2 in NoteCove.

Status: **accepted**, 26 Nov 2026. Related: `adr/0002 Where the data lives`.

## Context

Switch had tasks only. Work now spans several products and repositories, and plans and notes need a home. This ADR fixes the three things Switch organises and how they relate.

## Decision

```
Project ──┬──< Task ──┬──< Ask
          │           └──< Doc    (task doc: a plan, a report)
          └──< Doc                (project doc: independent of any task)

Task ──▶ a directory, usually inside a git repository
```

**Project**

1. A project is a named group of tasks and docs, created by the user.
2. A **default project** is created at first launch. It can be renamed, never archived or removed.
3. A project is **not** tied to a repository. Repositories are not recorded on projects: a project's repositories are the ones its tasks work in. One project can therefore span several repositories, and one repository can serve several projects.
4. A project with **no tasks and no docs** can be removed. Any other can only be **archived**: hidden from lists and the board, kept in the store, and restorable. Archiving is refused while the project has open tasks.

**Task**

1. A task always belongs to **exactly one project**. Created without one, it goes to the default project.
2. A task can be **moved** to another project at any time, in any state. Its asks and its docs move with it.
3. A task keeps one **global number** for life. It is shown with its project, `switch#42`; commands accept the bare number. Moving a task changes only the name shown, never the number, branch, worktree or log.
4. A task records the directory its agent works in, as before. The project does not constrain it.

**Doc**

1. A doc is a titled Markdown text that belongs to **exactly one project**.
2. A doc is either a **project doc** (no task) or a **task doc** (attached to one task of that project). A task doc's project is always its task's project.
3. Docs are written and read by the developer (page, CLI) and by agents (a tool).

## Rejected

- **Project derived from the repository:** cannot span repositories, and two products in one repository cannot be told apart.
- **A registered list of repositories per project:** a step before the first task in any new repository, for no present need.
- **Per-project task numbers** (`SWIT-12`): moving a task would change its id and break its branch, worktree, log and every earlier reference.
- **Removing a project that has history:** it would delete or silently relocate closed tasks and docs.

## Consequences

- Per-repository settings on a project are not possible yet; they would need the registered list.
- Numbers within a project have gaps.
- Planning notes become project docs in Switch, not files in a repository.
