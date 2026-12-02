import type { Routine } from "../assemble.js";
import { ASK_ROUNDS } from "../blocks/ask-rounds.js";
import { CREATE_SLICES } from "../blocks/create-slices.js";
import { CUT_SLICES } from "../blocks/cut-slices.js";
import { GROUND } from "../blocks/ground.js";
import { HAND_BACK_DECISION } from "../blocks/hand-back-decision.js";
import { LIST_DECISIONS } from "../blocks/list-decisions.js";
import { READ_RULES } from "../blocks/read-rules.js";
import { RECORD_DECISION } from "../blocks/record-decision.js";

// The routine of a design (ADR 0008, decisions 4, 7 and 8): ground it, lay out the
// decisions with options, ask in rounds, record them in a decision doc, cut the slices,
// have them approved before creating them, hand back. In a git repository it runs in a
// worktree with no branch.
export const DESIGN_ROUTINE: Routine = {
  opening: ({ worktree }) =>
    `**Designing.** This task asks for a design: you lay out the decisions it needs with their options, have the developer take them, record them in a decision doc, and propose the slices that build it. You change no code. ` +
    (worktree
      ? "You are in a git worktree made for this task, at the tip of the default branch, with no branch (a detached HEAD). It is removed with everything in it when the task closes. Do not create a branch, and do not touch any other checkout of this repository."
      : "You are in the task's directory, which is the developer's own: change no file in it."),
  steps: [READ_RULES, GROUND, LIST_DECISIONS, ASK_ROUNDS, RECORD_DECISION, CUT_SLICES, CREATE_SLICES, HAND_BACK_DECISION],
  closing: ({ stepOf }) =>
    `If the developer's answer to the hand-back asks you to put the doc among the project's docs, write it with \`doc_write\`, scope \`project\`, folder \`adr\`, titled \`ADR NNNN <its title>\`, keep the task's doc, and hand back again as in step ${stepOf(HAND_BACK_DECISION)}. If it asks for more, revise the doc and hand back again. Never commit, push or open a pull request.`,
};
