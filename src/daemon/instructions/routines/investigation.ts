import type { Routine } from "../assemble.js";
import { FINDINGS } from "../blocks/findings.js";
import { FOLLOW_UPS } from "../blocks/follow-ups.js";
import { HAND_BACK_FINDINGS } from "../blocks/hand-back-findings.js";
import { INVESTIGATE } from "../blocks/investigate.js";
import { QUESTION } from "../blocks/question.js";
import { READ_RULES } from "../blocks/read-rules.js";

// The routine of an investigation (ADR 0008, decisions 4, 7 and 8): read and measure,
// change nothing, write the findings, have the follow-up tasks approved before
// creating them, hand back. In a git repository it runs in a worktree with no branch.
export const INVESTIGATION_ROUTINE: Routine = {
  opening: ({ worktree }) =>
    `**Investigating.** This task asks a question: you read and measure, change nothing, and hand back a doc of findings. ` +
    (worktree
      ? "You are in a git worktree made for this task, at the tip of the default branch, with no branch (a detached HEAD). It is removed with everything in it when the task closes. Do not create a branch, and do not touch any other checkout of this repository."
      : "You are in the task's directory, which is the developer's own: change no file in it."),
  steps: [READ_RULES, QUESTION, INVESTIGATE, FINDINGS, FOLLOW_UPS, HAND_BACK_FINDINGS],
  closing: ({ stepOf }) =>
    `If the developer's answer to the hand-back asks for more, investigate further, update the doc, and hand back again as in step ${stepOf(HAND_BACK_FINDINGS)}. Never commit, push or open a pull request.`,
};
