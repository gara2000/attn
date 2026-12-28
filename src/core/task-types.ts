// The types a task can have (ADR 0008). They are built into sameboard, the same for every
// project, and the store records only a task's type's name: the list is here.
//
// A type decides three things: the agent's routine (named here by its key; the text
// lives in src/daemon/instructions/, which maps the key to it), what the agent must
// hand back (checked when it asks with kind `handback`), and the kind of worktree.
// Since the lead (ADR 0010) it decides a fourth, the tools its agent may call: what
// only a lead may do reads the entry's `leads`.
// Since human tasks (ADR 0018) a type may have no routine at all: a type whose entry says
// `developer` is worked by the developer, has no routine, hand-back, worktree or model,
// and the daemon never starts its tasks. What asks "is this a human task" reads that one
// field (`isHuman`, `HUMAN_TYPES`), never a type's name.

/** What a type's agent must hand back. */
export type Deliverable = "pull-request" | "findings-doc" | "decision-doc" | "brief-doc";

/**
 * The kind of worktree a type's task works in: `branch`, a worktree on a branch of its
 * own (the task needs a git repository); `detached`, in a git repository a worktree at
 * the tip of the default branch with no branch, removed with whatever is in it when the
 * task closes, and outside one the task's directory.
 */
export type WorktreeKind = "branch" | "detached";

/** A type whose tasks an agent works: its routine, its hand-back, its kind of worktree. */
export interface AgentType {
  name: string;
  /**
   * The key of the type's routine, as `src/daemon/instructions.ts` knows it. A routine
   * names the work; a type names who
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
  developer?: undefined;
}

/** A type whose tasks the developer works themselves (ADR 0018): no routine, no hand-back, no worktree, never started by the daemon. */
export interface DeveloperType {
  name: string;
  /** The emoji shown before the type's name, as for an agent's type. */
  icon: string;
  /** The one field everything that asks "is this a human task" reads. */
  developer: true;
  leads?: undefined;
}

/** A built-in type: an agent's, or the developer's own. */
export type TaskType = AgentType | DeveloperType;

/** Every type, in the order they are offered. */
export const TASK_TYPES: readonly TaskType[] = [
  // A construction worker builds; a firefighter puts out what is burning; a detective finds out; a mage weighs and decides;
  // a captain leads the crew without owning the ship; a raised hand says "mine": the developer works it.
  { name: "builder", routine: "code", handsBack: "pull-request", worktree: "branch", icon: "\u{1F477}" },
  { name: "fixer", routine: "bugfix", handsBack: "pull-request", worktree: "branch", icon: "\u{1F9D1}\u200D\u{1F692}" },
  { name: "investigator", routine: "investigation", handsBack: "findings-doc", worktree: "detached", icon: "\u{1F575}\uFE0F" },
  { name: "designer", routine: "design", handsBack: "decision-doc", worktree: "detached", icon: "\u{1F9D9}" },
  { name: "lead", routine: "lead", handsBack: "brief-doc", worktree: "detached", icon: "\u{1F9D1}\u200D\u2708\uFE0F", leads: true },
  { name: "human", icon: "\u{1F64B}", developer: true },
];

/** The types whose tasks an agent works: every type whose entry does not say `developer`. */
export const AGENT_TYPES: readonly AgentType[] = TASK_TYPES.filter((t): t is AgentType => t.developer !== true);

/**
 * The agents' types a slice or a follow-up task can have: every agent's type but the lead's,
 * which leads slices rather than being one. The developer's own type is offered beside them,
 * with `HUMAN_TYPE_LINE` (slice H of human-tasks#362).
 */
export const SLICE_TYPES: readonly AgentType[] = AGENT_TYPES.filter((t) => t.leads !== true);

/** The names of the types that lead slices. */
export const LEAD_TYPES: readonly string[] = TASK_TYPES.filter((t) => t.leads === true).map((t) => t.name);

/** Whether a task of type `type` (null: none) is a lead. */
export function isLead(type: string | null): boolean {
  return type !== null && LEAD_TYPES.includes(type);
}

/** The names of the types the developer works (ADR 0018). */
export const HUMAN_TYPES: readonly string[] = TASK_TYPES.filter((t) => t.developer === true).map((t) => t.name);

/** What a human task is, in a line, for the agents: their tools' descriptions and the instruction texts that list the types. */
export const HUMAN_TYPE_LINE = "a task the developer works themselves, which no agent starts";

/** Whether a task of type `type` (null: none) is the developer's own, a human task. */
export function isHuman(type: string | null): boolean {
  return type !== null && HUMAN_TYPES.includes(type);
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

/** The agent's type named `name`, or undefined when there is none (a human type included). */
export function agentType(name: string): AgentType | undefined {
  return AGENT_TYPES.find((t) => t.name === name);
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

/** What a human type's task hands back, in the lists of types: nothing, the developer works it. */
export const HUMAN_HANDS_BACK = "nothing: you work it yourself";

/** What a built-in type's task hands back, in words: its deliverable's name, or HUMAN_HANDS_BACK. */
export function handsBackText(type: TaskType): string {
  return type.developer === true ? HUMAN_HANDS_BACK : deliverableName(type.handsBack);
}

/** What a deliverable is called in messages. */
export function deliverableName(deliverable: Deliverable): string {
  return {
    "pull-request": "a pull request",
    "findings-doc": `a doc titled ${FINDINGS_DOC}`,
    "decision-doc": `a doc titled ${DECISION_DOC} (or one whose title starts with ${ADR_PREFIX})`,
    "brief-doc": `a doc titled ${BRIEF_DOC}`,
  }[deliverable];
}
