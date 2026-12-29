import type { CustomType } from "../core/custom-types.js";
import { agentType, isHuman, taskType, type AgentType } from "../core/task-types.js";
import { assembleRoutine, type Routine } from "./instructions/assemble.js";
import { AGENT_INSTRUCTIONS } from "./instructions/base.js";
import { BUGFIX_ROUTINE } from "./instructions/routines/bugfix.js";
import { CODE_ROUTINE } from "./instructions/routines/code.js";
import { DESIGN_ROUTINE } from "./instructions/routines/design.js";
import { INVESTIGATION_ROUTINE } from "./instructions/routines/investigation.js";
import { LEAD_ROUTINE } from "./instructions/routines/lead.js";
import { PLAN } from "./instructions/blocks/plan.js";
import { customRoutine } from "./instructions/routines/custom.js";

/** Each routine a type can name, by its key. */
const ROUTINES: Record<AgentType["routine"], Routine> = {
  code: CODE_ROUTINE,
  bugfix: BUGFIX_ROUTINE,
  investigation: INVESTIGATION_ROUTINE,
  design: DESIGN_ROUTINE,
  lead: LEAD_ROUTINE,
};

// The full text appended to the agent's system prompt: the base instruction, then the
// routine of the task's type (every task has one). A type that works on a branch gets
// its routine only with one (`branch`), the base alone without; a type that works with
// no branch gets it always, in a worktree (`worktree`) or in its directory. A name no
// type has any more is taken as the code routine. The text itself lives in
// instructions/: the base, the blocks, and one file per routine.
// A custom type (ADR 0016), given as `custom` by a caller that read it from the store, gets
// sameboard's frame around its own text (routines/custom.ts): a pull request type on its branch,
// the base alone without one, as a built-in type on a branch; a doc type always.
export function agentInstructions(
  type: string,
  branch: string | null,
  worktree: boolean = Boolean(branch),
  custom?: CustomType,
): string {
  // A human task (ADR 0018) has no agent: the daemon never claims one, so it never gets here.
  if (isHuman(type)) throw new Error(`a ${type} task has no agent, so no instructions`);
  if (custom !== undefined && custom.name === type && taskType(type) === undefined) {
    if (custom.handsBack === "doc") {
      return `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(customRoutine(custom), { worktree, branch: null })}`;
    }
    return branch ? `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(customRoutine(custom), branch)}` : AGENT_INSTRUCTIONS;
  }
  const known = agentType(type);
  if (known?.worktree === "detached") {
    return `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(ROUTINES[known.routine], { worktree, branch: null })}`;
  }
  const routine = known !== undefined ? ROUTINES[known.routine] : CODE_ROUTINE;
  return branch ? `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(routine, branch)}` : AGENT_INSTRUCTIONS;
}

/** Whether the routine of the type named has the plan step, which the `plan.approval` setting speaks to. */
export function hasPlanStep(type: string): boolean {
  const known = agentType(type);
  return known !== undefined && ROUTINES[known.routine].steps.includes(PLAN);
}

/**
 * The instructions an agent of the type named gets, as `type show <name> --instructions` and the
 * page's Types screen show them: in a worktree, a type on a branch with its branch written as a
 * placeholder. Undefined for a name no type has, and for a human type, which has no agent (ADR 0018).
 */
export function previewInstructions(type: string, custom: CustomType | undefined): string | undefined {
  const known = agentType(type);
  if (custom === undefined && known === undefined) return undefined;
  const onBranch = custom !== undefined ? custom.handsBack === "pull-request" : known!.worktree === "branch";
  return agentInstructions(type, onBranch ? "sameboard/task-<id>" : null, true, custom);
}
