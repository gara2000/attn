# ADR 0016 Custom agent types

Status: **accepted**, 18 Dec 2026 (Firas). Decided in the lead task custom-agents#281 (its doc `Brief`, decisions 1 to 7, confirmed by the developer on 18 Dec 2026).
Built by its slices: A, define a type from the CLI (task 299); B, a task of it runs and hands back; C, listed wherever a type is; D, a Types screen on the page.
Supersedes ADR 0008, decision 3 ("There is no user-defined type").

## Context

A task's type is one of five built into attn's code (`builder`, `fixer`, `investigator`, `designer`, `lead`, in `src/core/task-types.ts`).
Work that fits none of them (a reviewer, a docs writer, a release agent) runs on a routine written for something else, or needs a pull request to attn itself.

ADR 0008, decision 3, said types are built in, changed by pull request like any code.
It rejected types as docs in the store editable from the page (untested text would drive every agent of a type) and types as files in each repository (tasks outside a repository would have none).

What constrains a type of the developer's own:

- ADR 0008, decision 2: a type decides the routine, the hand-back and the worktree, not the model and not the tools (the lead's tools since ADR 0010).
- The developer's text comes from the developer only (ADR 0012, ADR 0013): never read from a file in a repository or a worktree, never settable by an agent tool.
- A task's type is fixed once the task first starts.

## Decision

1. **A custom type's definition lives in attn's store**, a table in the database, read and written by the CLI and the page.
   As settings (ADR 0012), it is where no agent can change it, and both surfaces reach it.
   The old objection, untested text driving every agent of a type, is answered by size limits, a preview of the assembled instructions, and the built-in types staying in code.
2. **One list for the user, every project**, as ADR 0008 has it for built-in types.
   Every reader of the list stays project-blind, and a task moved between projects keeps its type.
3. **A phase is the developer's text, framed by attn.**
   A type has opening instructions and an ordered list of phases, each a title and a text; attn numbers them.
   Attn adds around them what every type needs: where the agent works, reading the repository's rules first, and last the steps its hand-back needs (for a pull request: open it, make it green and mergeable, hand back, as a builder does).
   The developer writes only what is theirs; what attn depends on (the `pull_request` registration, the hand-back ask) cannot be left out or miswritten.
4. **A custom type hands back a pull request, or a doc whose title the developer chooses.**
   A pull request type works on a branch of its own; a doc type works with no branch and cannot register a pull request.
   Where it works follows from what it hands back: it is not a separate field.
   Attn refuses a hand-back without it, as for the built-in types, so every hand-back stays something attn can check.
5. **Defined and managed from the CLI and from the page**, built as separate slices, the CLI first.
   Everything the page does the CLI does too, and the feature is usable before the screen exists.
6. **A change to a type reaches each of its tasks at its next run**: the text is read from the store each time an agent starts or resumes.
   Removing a type is refused while an open task has it; closed tasks keep its name, shown without an icon.
   What it hands back cannot be changed while an open task of the type has started.
   It is how a built-in type's text behaves across an attn upgrade, and a mistake in a type is fixed for its running tasks without recreating them.
7. **No model per custom type, for now.**
   Its task runs on the task's own model, else the repository's, the project's or the user's `model`, as ADR 0008, decision 2, has it; one can be added later without undoing anything.

Also settled (the Brief's minor decisions): a name of lower-case letters, digits and dashes starting with a letter, at most 30 characters, never a built-in name nor an old one, and never renamed; one emoji as icon, 🧩 by default; a summary of one line, at most 200 characters; an opening text of at most 10 000 characters, 1 to 20 phases, a phase's title of at most 80 characters on one line and its text of at most 10 000; a custom type never leads.

## Rejected

- **Files in attn's home** for the definitions (decision 1): a second place where data lives beside the database, a format to parse, errors found only at a task's start, and the page could not edit them.
- **Files in a repository** (decision 1): rejected as in ADR 0008, and out of bounds, as text read from a repository is not the developer's alone.
- **Types per project** (decision 2): a type wanted twice is defined twice, and every reader of the list must know the project.
- **Built-in steps usable by name** (decision 3): the blocks' names would become a public surface, and each combination would need validating; so no built-in block other than the frame's is offered to a custom type.
- **One free text with no phases** (decision 3): no structure to show, and not what was asked.
- **A type that hands back nothing** (decision 4): nothing to verify.
- **Only the four existing deliverables** (decision 4): a `Review` would have to be called `Findings`; so there is no doc type on a branch and no unchecked type.
- **CLI only** (decision 5): long text only through files. **Page only**: nothing scriptable.
- **A copy of the definition kept on each task at its first start** (decision 6): a second schema step, and fixes would not reach running tasks; so nothing about a type is stored on a task but its name.
- **A model field in the definition, or `model.<name>` settings for custom types** (decision 7): a type does not decide the model, and the settings' options are a fixed list in code.
- **A second table, one row per phase**: nothing reads a phase alone; the phases are one JSON column.
- **A definition file (Markdown with `##` phases, or JSON) and `--from`**: everything is given by options, `--phase "<title>" <file>` in order.

## Consequences

- The table `custom_types` (schema step 48) and its rules live in `src/core/custom-types.ts`, and nowhere else; `TASK_TYPES` is unchanged.
- `attn type add|list|show|edit|remove` defines them; no agent tool creates, changes or removes a type.
- Out, and staying out: changing a built-in type, a custom type that leads, tools or permissions per type, phases tracked or gated by attn, types read from a repository or set by an agent, import or export.
- The built-in types' instruction text and the base instruction stay byte for byte as they are.
