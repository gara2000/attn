import { taskType, type TaskType } from "../core/task-types.js";
import { assembleRoutine, type Routine } from "./instructions/assemble.js";
import { AGENT_INSTRUCTIONS } from "./instructions/base.js";
import { BUGFIX_ROUTINE } from "./instructions/routines/bugfix.js";
import { CODE_ROUTINE } from "./instructions/routines/code.js";
import { DESIGN_ROUTINE } from "./instructions/routines/design.js";
import { INVESTIGATION_ROUTINE } from "./instructions/routines/investigation.js";
import { LEAD_ROUTINE } from "./instructions/routines/lead.js";

/** Each routine a type can name, by its key. */
const ROUTINES: Record<TaskType["routine"], Routine> = {
  code: CODE_ROUTINE,
  bugfix: BUGFIX_ROUTINE,
  investigation: INVESTIGATION_ROUTINE,
  design: DESIGN_ROUTINE,
  lead: LEAD_ROUTINE,
};

// The full text appended to the agent's system prompt: the base instruction, then the
// routine. A typed task gets its type's routine; a task with no type gets the code
// routine when it runs in a worktree on `branch`, as before types. A type that works on
// a branch gets its routine only with one; a type that works with no branch gets it
// always, in a worktree (`worktree`) or in its directory. The text itself lives in
// instructions/: the base, the blocks, and one file per routine.
export function agentInstructions(
  branch?: string | null,
  type: string | null = null,
  worktree: boolean = Boolean(branch),
): string {
  const known = type !== null ? taskType(type) : undefined;
  if (known?.worktree === "detached") {
    return `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(ROUTINES[known.routine], { worktree, branch: null })}`;
  }
  const routine = known !== undefined ? ROUTINES[known.routine] : CODE_ROUTINE;
  return branch ? `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(routine, branch)}` : AGENT_INSTRUCTIONS;
}
