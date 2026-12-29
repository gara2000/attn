import type { CustomType, Phase } from "../../../core/custom-types.js";
import type { Block, Routine } from "../assemble.js";
import { GREEN } from "../blocks/green.js";
import { HAND_BACK } from "../blocks/hand-back.js";
import { handBackDoc } from "../blocks/hand-back-doc.js";
import { PULL_REQUEST } from "../blocks/pull-request.js";
import { READ_RULES } from "../blocks/read-rules.js";
import { CODE_CLOSING } from "./code.js";

// The routine of a custom type (ADR 0016, decision 3): sameboard's frame around the
// developer's text. The opening says where the agent works, then the type's opening
// text; step 1 reads the repository's rules; then the type's phases, in order; then the
// steps of its hand-back: for a pull request the code routine's last three, for a doc
// one block. The developer's text goes in as it is: only its ends are trimmed and a
// phase's further lines indented, as every block's are. Nothing in it is interpreted.

const FOLLOW = "The developer defined this type: follow its instructions and its steps, in order.";

/** A phase as a step: its title in bold, a period added unless it ends with one of `.?!:`. */
export function phaseBlock(phase: Phase): Block {
  const title = phase.title.trim();
  const heading = /[.?!:]$/.test(title) ? title : `${title}.`;
  const text = phase.text.trim().replace(/\n(?=[^\n])/g, "\n   ");
  return { name: `phase: ${title}`, text: () => `**${heading}** ${text}` };
}

export function customRoutine(type: CustomType): Routine {
  const phases = type.phases.map(phaseBlock);
  const opening = type.opening.trim();
  const withOpening = (frame: string) => (opening === "" ? frame : `${frame}\n\n${opening}`);
  const heading = `**A task of the type \`${type.name}\`.**`;
  if (type.handsBack === "pull-request") {
    return {
      opening: ({ branch }) =>
        withOpening(
          `${heading} It hands back a pull request. You are in a git worktree made for this task, on the branch \`${branch}\`. Do all your work here. Do not switch branches, do not touch any other checkout of this repository, and do not create other worktrees. ${FOLLOW}`,
        ),
      steps: [READ_RULES, ...phases, PULL_REQUEST, GREEN, HAND_BACK],
      closing: CODE_CLOSING,
    };
  }
  const title = type.docTitle ?? "";
  const handBack = handBackDoc(title);
  return {
    opening: ({ worktree }) =>
      withOpening(
        `${heading} It hands back a doc titled \`${title}\`: you do not commit, push or open a pull request. ` +
          (worktree
            ? "You are in a git worktree made for this task, at the tip of the default branch, with no branch (a detached HEAD). It is removed with everything in it when the task closes. Do not create a branch, and do not touch any other checkout of this repository."
            : "You are in the task's directory, which is the developer's own: change no file in it.") +
          ` ${FOLLOW}`,
      ),
    steps: [READ_RULES, ...phases, handBack],
    closing: ({ stepOf }) =>
      `If the developer's answer to the hand-back asks for more, do it, update the doc \`${title}\`, and hand back again as in step ${stepOf(handBack)}. Never commit, push or open a pull request.`,
  };
}
