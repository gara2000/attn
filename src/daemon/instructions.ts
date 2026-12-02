import { taskType, type TaskType } from "../core/task-types.js";
import { assembleRoutine, type Routine } from "./instructions/assemble.js";
import { AGENT_INSTRUCTIONS } from "./instructions/base.js";
import { BUGFIX_ROUTINE } from "./instructions/routines/bugfix.js";
import { CODE_ROUTINE } from "./instructions/routines/code.js";

/** Each routine a type can name, by its key. */
const ROUTINES: Record<TaskType["routine"], Routine> = { code: CODE_ROUTINE, bugfix: BUGFIX_ROUTINE };

// The full text appended to the agent's system prompt: the base instruction, then the
// routine. A typed task gets its type's routine; a task with no type gets the code
// routine when it runs in a worktree on `branch`, as before types. The text itself
// lives in instructions/: the base, the blocks, and one file per routine.
export function agentInstructions(branch?: string | null, type: string | null = null): string {
  const routine = type !== null ? ROUTINES[taskType(type)?.routine ?? "code"] : CODE_ROUTINE;
  return branch ? `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(routine, branch)}` : AGENT_INSTRUCTIONS;
}
