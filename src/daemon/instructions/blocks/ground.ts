import type { Block } from "../assemble.js";
import { RECORD_DECISION } from "./record-decision.js";
import { CUT_SLICES } from "./cut-slices.js";

// Grounding a design in what exists, and stopping for facts nobody has yet.
export const GROUND: Block = {
  name: "ground",
  text: ({ worktree, stepOf }) => `**Ground it.** Read the project's docs (\`doc_list\`, \`doc_read\`), the decisions already taken and the roadmap first, then the code the design touches; you may run it, and write scratch files ${worktree ? "in this worktree" : "in a temporary directory outside this one, never in it"}. Then state briefly what exists today and what constrains the design: it becomes the context of the decision doc. If the design needs facts that reading and running what exists cannot give (how something behaves, what an outside tool does), do not guess: write the doc as in step ${stepOf(RECORD_DECISION)} with what is known, the facts missing and the decisions they block, propose one \`investigation\` to find them as the only slice, and go on to step ${stepOf(CUT_SLICES)} with it alone.`,
};
