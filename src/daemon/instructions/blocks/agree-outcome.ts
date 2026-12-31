import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// A lead's first agreement with the developer, in one ask: what the feature is for, how they
// will see it done, and what it includes, leaves out and must leave alone.
export const AGREE_OUTCOME: Block = {
  name: "agree-outcome",
  text: ({ worktree }) => `**Agree the outcome and the boundaries.** Restate the request in a few lines: the problem, who has it, what will be different, and the one demonstration that shows the whole feature done, written "Reached when: you have …". When it is a look or a taste that only the developer can judge, say so beside it${worktree ? ": the demonstration before your hand-back will give its pictures, and its verdict will be not demonstrated" : ""}. Below it, propose the boundaries: what is in, what is out (and stays out even when a slice's agent finds it tempting), and what must not change: existing behaviour, recorded decisions, files or components not to touch. Most wrong answers given in the developer's place are scope growing: what is out matters as much as what is in. Ask with \`ask\`, once for both, whether they are right, and correct them as the developer says; nothing else starts before they confirm them. Write the outcome under \`Outcome\` in \`${BRIEF_DOC}\`, what grounding found under \`Context\`, and the boundaries under \`Boundaries\`.`,
};
