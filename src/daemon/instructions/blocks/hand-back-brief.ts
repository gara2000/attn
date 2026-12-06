import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Handing back the Brief and the slices created from it, once the developer asks for it: until then a lead waits for its slices.
export const HAND_BACK_BRIEF: Block = {
  name: "hand-back-brief",
  text: () => `**Hand it back when the developer asks for it.** Use \`ask\`, \`kind\` \`handback\`, to report: the outcome in a line, the name of the doc \`${BRIEF_DOC}\`, and the tasks you created, each by its name (\`project#number\`), its title and its state. Switch refuses a hand-back while this task has no doc \`${BRIEF_DOC}\`. Then stop. While you wait on the developer for an ask of your own, your slices' asks go straight to them.`,
};
