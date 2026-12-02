import type { Routine } from "../assemble.js";
import { GREEN } from "../blocks/green.js";
import { HAND_BACK } from "../blocks/hand-back.js";
import { IMPLEMENT } from "../blocks/implement.js";
import { PLAN } from "../blocks/plan.js";
import { PULL_REQUEST } from "../blocks/pull-request.js";
import { READ_RULES } from "../blocks/read-rules.js";

// The routine for a task that runs in a git worktree on its own branch: plan (always
// written, approval asked only when the plan calls for it), implement, pull request,
// green and mergeable, hand back.
export const CODE_OPENING: Routine["opening"] = ({ branch }) => `**Working on code.** You are in a git worktree made for this task, on the branch \`${branch}\`. Do all your work here. Do not switch branches, do not touch any other checkout of this repository, and do not create other worktrees.`;

export const CODE_CLOSING: Routine["closing"] = ({ stepOf }) => `If the developer's answer asks for changes, make them on the same branch, push, do step ${stepOf(GREEN)} again, and report again with \`ask\`, \`kind\` \`handback\`. Never merge the pull request yourself.`;

export const CODE_ROUTINE: Routine = {
  opening: CODE_OPENING,
  steps: [READ_RULES, PLAN, IMPLEMENT, PULL_REQUEST, GREEN, HAND_BACK],
  closing: CODE_CLOSING,
};
