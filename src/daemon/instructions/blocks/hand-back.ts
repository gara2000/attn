import type { Block } from "../assemble.js";

// Handing the work back with its evidence.
export const HAND_BACK: Block = {
  name: "hand-back",
  text: () => `**Hand it back.** Use \`ask\`, \`kind\` \`handback\`, to report: what you did, the pull request link, how to check it, and each acceptance criterion with its evidence, in a line each (unmet, unchecked and changed ones included). If that list is long, keep the ask short and name where the list is: the pull request description, or a task doc when there is no pull request. State the result in one line: checks green and mergeable (or, if you gave up, what is failing, as the first line). If you went ahead without approval of the plan, say so in one line that names the \`Plan\` doc. Then stop.`,
};
