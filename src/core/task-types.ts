// The types a task can have (ADR 0008). They are built into Switch, the same for every
// project, and the store records only a task's type's name: the list is here.
//
// A type decides three things: the agent's routine (named here by its key; the text
// lives in src/daemon/instructions/, which maps the key to it), what the agent must
// hand back (checked when it asks with kind `handback`), and the kind of worktree.

/** What a type's agent must hand back. */
export type Deliverable = "pull-request" | "findings-doc" | "decision-doc";

/**
 * The kind of worktree a type's task works in: `branch`, a worktree on a branch of its
 * own (the task needs a git repository); `detached`, in a git repository a worktree at
 * the tip of the default branch with no branch, removed with whatever is in it when the
 * task closes, and outside one the task's directory.
 */
export type WorktreeKind = "branch" | "detached";

export interface TaskType {
  name: string;
  /** The key of the type's routine, as `src/daemon/instructions.ts` knows it. */
  routine: "code" | "bugfix" | "investigation" | "design";
  handsBack: Deliverable;
  worktree: WorktreeKind;
  /** The emoji shown before the type's name, on the page and in the CLI: a person doing the type's job. */
  icon: string;
}

/** Every type, in the order they are offered. */
export const TASK_TYPES: readonly TaskType[] = [
  // A construction worker builds; a firefighter puts out what is burning; a detective finds out; a mage weighs and decides.
  { name: "feature", routine: "code", handsBack: "pull-request", worktree: "branch", icon: "\u{1F477}" },
  { name: "bugfix", routine: "bugfix", handsBack: "pull-request", worktree: "branch", icon: "\u{1F9D1}\u200D\u{1F692}" },
  { name: "investigation", routine: "investigation", handsBack: "findings-doc", worktree: "detached", icon: "\u{1F575}\uFE0F" },
  { name: "design", routine: "design", handsBack: "decision-doc", worktree: "detached", icon: "\u{1F9D9}" },
];

/** The type named `name`, or undefined when there is none. */
export function taskType(name: string): TaskType | undefined {
  return TASK_TYPES.find((t) => t.name === name);
}

/** A type's name with its emoji before it ("👷 feature"); the name alone for a type not known. */
export function typeLabel(name: string): string {
  const type = taskType(name);
  return type === undefined ? name : `${type.icon} ${name}`;
}

/** The title of the doc an investigation hands back, on its task. */
export const FINDINGS_DOC = "Findings";

/** The title of the doc a design hands back, on its task. */
export const DECISION_DOC = "Decision";

/** The start of a title that also counts as a design's decision doc, once numbered as an ADR. */
export const ADR_PREFIX = "ADR";

/** What a deliverable is called in messages. */
export function deliverableName(deliverable: Deliverable): string {
  return {
    "pull-request": "a pull request",
    "findings-doc": `a doc titled ${FINDINGS_DOC}`,
    "decision-doc": `a doc titled ${DECISION_DOC} (or one whose title starts with ${ADR_PREFIX})`,
  }[deliverable];
}
