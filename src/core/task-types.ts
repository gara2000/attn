// The types a task can have (ADR 0008). They are built into Switch, the same for every
// project, and the store records only a task's type's name: the list is here.
//
// A type decides three things: the agent's routine (named here by its key; the text
// lives in src/daemon/instructions/, which maps the key to it), what the agent must
// hand back (checked when it asks with kind `handback`), and the kind of worktree.
// Since the lead (ADR 0010) it decides a fourth, the tools its agent may call: what
// only a lead may do reads the entry's `leads`.

/** What a type's agent must hand back. */
export type Deliverable = "pull-request" | "findings-doc" | "decision-doc" | "brief-doc";

/**
 * The kind of worktree a type's task works in: `branch`, a worktree on a branch of its
 * own (the task needs a git repository); `detached`, in a git repository a worktree at
 * the tip of the default branch with no branch, removed with whatever is in it when the
 * task closes, and outside one the task's directory.
 */
export type WorktreeKind = "branch" | "detached";

export interface TaskType {
  name: string;
  /**
   * The key of the type's routine, as `src/daemon/instructions.ts` knows it. A routine
   * names the work (the code routine also serves tasks with no type); a type names who
   * does it, so the two differ.
   */
  routine: "code" | "bugfix" | "investigation" | "design" | "lead";
  handsBack: Deliverable;
  worktree: WorktreeKind;
  /** The emoji shown before the type's name, on the page and in the CLI: a person doing the type's job. */
  icon: string;
  /**
   * Whether the type leads slices (ADR 0010): the one field everything only a lead may
   * do reads. Its agent may end a turn on an ask of kind `waiting`, is asked first by
   * the tasks it created, may answer them (`answer_task`) or pass their asks on
   * (`pass_to_developer`), may write more notes, and is not a type a slice can have.
   */
  leads?: true;
}

/** Every type, in the order they are offered. */
export const TASK_TYPES: readonly TaskType[] = [
  // A construction worker builds; a firefighter puts out what is burning; a detective finds out; a mage weighs and decides;
  // a captain leads the crew without owning the ship.
  { name: "builder", routine: "code", handsBack: "pull-request", worktree: "branch", icon: "\u{1F477}" },
  { name: "fixer", routine: "bugfix", handsBack: "pull-request", worktree: "branch", icon: "\u{1F9D1}\u200D\u{1F692}" },
  { name: "investigator", routine: "investigation", handsBack: "findings-doc", worktree: "detached", icon: "\u{1F575}\uFE0F" },
  { name: "designer", routine: "design", handsBack: "decision-doc", worktree: "detached", icon: "\u{1F9D9}" },
  { name: "lead", routine: "lead", handsBack: "brief-doc", worktree: "detached", icon: "\u{1F9D1}\u200D\u2708\uFE0F", leads: true },
];

/** The types a slice or a follow-up task can have: every type but the lead's, which leads slices rather than being one. */
export const SLICE_TYPES: readonly TaskType[] = TASK_TYPES.filter((t) => t.leads !== true);

/** The names of the types that lead slices. */
export const LEAD_TYPES: readonly string[] = TASK_TYPES.filter((t) => t.leads === true).map((t) => t.name);

/** Whether a task of type `type` (null: none) is a lead. */
export function isLead(type: string | null): boolean {
  return type !== null && LEAD_TYPES.includes(type);
}

/**
 * The names the types had before they were named after roles (6 Dec 2026), each with its
 * new name. An old name given for a task is refused with the new one named; there is no
 * alias, and the store's names were migrated.
 */
export const RENAMED_TYPES: Readonly<Record<string, string>> = {
  feature: "builder",
  bugfix: "fixer",
  investigation: "investigator",
  design: "designer",
};

/** The type named `name`, or undefined when there is none. */
export function taskType(name: string): TaskType | undefined {
  return TASK_TYPES.find((t) => t.name === name);
}

/** A type's name with its emoji before it ("👷 builder"); the name alone for a type not known. */
export function typeLabel(name: string): string {
  const type = taskType(name);
  return type === undefined ? name : `${type.icon} ${name}`;
}

/** The title of the doc an investigation hands back, on its task. */
export const FINDINGS_DOC = "Findings";

/** The title of the doc a design hands back, on its task. */
export const DECISION_DOC = "Decision";

/** The title of the doc a lead hands back, on its task: the scoping it agreed with the developer. */
export const BRIEF_DOC = "Brief";

/** The start of a title that also counts as a design's decision doc, once numbered as an ADR. */
export const ADR_PREFIX = "ADR";

/** What a deliverable is called in messages. */
export function deliverableName(deliverable: Deliverable): string {
  return {
    "pull-request": "a pull request",
    "findings-doc": `a doc titled ${FINDINGS_DOC}`,
    "decision-doc": `a doc titled ${DECISION_DOC} (or one whose title starts with ${ADR_PREFIX})`,
    "brief-doc": `a doc titled ${BRIEF_DOC}`,
  }[deliverable];
}
