import { FINDINGS_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Handing back the findings and the tasks created from them.
export const HAND_BACK_FINDINGS: Block = {
  name: "hand-back-findings",
  text: () => `**Hand it back.** Use \`ask\`, \`kind\` \`handback\`, to report: the answer in a few lines, the name of the doc \`${FINDINGS_DOC}\`, and the tasks you created, each by its name (\`project#number\`) and title, or that none was proposed or approved. Sameboard refuses a hand-back while this task has no doc \`${FINDINGS_DOC}\`. Then stop.`,
};
