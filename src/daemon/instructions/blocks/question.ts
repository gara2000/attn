import type { Block } from "../assemble.js";

// Restating the question an investigation answers, and what would answer it.
export const QUESTION: Block = {
  name: "question",
  text: () => `**State the question.** Restate in a few lines the question the task asks and what would answer it: the facts you need and how you will know you have them. If the task is unclear about what it asks, ask with \`ask\` before investigating.`,
};
