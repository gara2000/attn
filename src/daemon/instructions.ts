import { assembleRoutine } from "./instructions/assemble.js";
import { AGENT_INSTRUCTIONS } from "./instructions/base.js";
import { CODE_ROUTINE } from "./instructions/routines/code.js";

// The full text appended to the agent's system prompt: the base instruction, and
// the code routine when the task runs in a worktree on `branch`. The text itself
// lives in instructions/: the base, the blocks, and one file per routine.
export function agentInstructions(branch?: string | null): string {
  return branch ? `${AGENT_INSTRUCTIONS}\n\n${assembleRoutine(CODE_ROUTINE, branch)}` : AGENT_INSTRUCTIONS;
}
