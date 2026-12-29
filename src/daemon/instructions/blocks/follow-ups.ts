import { FINDINGS_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Proposing the follow-up tasks, and creating those the developer approves.
export const FOLLOW_UPS: Block = {
  name: "follow-ups",
  text: ({ next }) => `**Propose the follow-up tasks.** If you propose none, go on to step ${next()}. Otherwise ask with \`ask\`, \`kind\` \`plan\`, in a few lines: the answer, the titles of the proposed tasks, and the name of the doc \`${FINDINGS_DOC}\`; then stop and wait. Nothing is created before the developer approves. When they approve, create each task they kept with \`create_task\` (\`mcp__sameboard__create_task\`), with its type and \`depends_on\`, a task's dependencies before it, naming the numbers the earlier replies gave. Do not create a task the developer struck out, and change one as they asked. If they ask for more investigation instead, do it, update \`${FINDINGS_DOC}\`, and ask again.`,
};
