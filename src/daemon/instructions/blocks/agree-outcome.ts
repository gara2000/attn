import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// A lead's first agreement with the developer: what the feature is for, and how they will see it done.
export const AGREE_OUTCOME: Block = {
  name: "agree-outcome",
  text: () => `**Agree the outcome.** Restate the request in a few lines: the problem, who has it, what will be different, and the one demonstration that shows the whole feature done, written "Reached when: you have …". Ask with \`ask\` whether it is right, and correct it as the developer says; nothing else starts before they confirm it. Write it under \`Outcome\` in \`${BRIEF_DOC}\`, and what grounding found under \`Context\`.`,
};
