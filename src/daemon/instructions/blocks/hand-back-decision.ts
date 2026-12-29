import { ADR_PREFIX, DECISION_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Handing back the decision doc and the tasks created from it.
export const HAND_BACK_DECISION: Block = {
  name: "hand-back-decision",
  text: () => `**Hand it back.** Use \`ask\`, \`kind\` \`handback\`, to report: the decisions in a few lines, the name of the doc \`${DECISION_DOC}\`, and the tasks you created, each by its name (\`project#number\`) and title; add that answering \`Put it among the project's docs as ADR NNNN\` makes it an ADR. Sameboard refuses a hand-back while this task has no doc \`${DECISION_DOC}\` (or one whose title starts with \`${ADR_PREFIX}\`). Then stop.`,
};
