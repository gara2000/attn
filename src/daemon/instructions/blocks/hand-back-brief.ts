import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Handing back the Brief and the slices created from it.
export const HAND_BACK_BRIEF: Block = {
  name: "hand-back-brief",
  text: () => `**Hand it back.** Use \`ask\`, \`kind\` \`handback\`, to report: the outcome in a line, the name of the doc \`${BRIEF_DOC}\`, and the tasks you created, each by its name (\`project#number\`), its title, and whether it is Ready or in the Backlog. Switch refuses a hand-back while this task has no doc \`${BRIEF_DOC}\`. Then stop.`,
};
