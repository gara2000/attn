import type { Block } from "../assemble.js";

// Having the developer take the critical decisions, a few at a time.
export const ASK_ROUNDS: Block = {
  name: "ask-rounds",
  text: () => `**Ask in rounds.** Ask the critical decisions with \`ask\`, attached as \`decisions\`, a few per round, those that constrain the rest first. Each decision has at most three options, each saying in its detail what it costs, and the one you recommend, with why. Never ask about the slices before the decisions are taken. After each answer, revise the remaining decisions and their options to fit what was decided, and ask the next round, until every critical decision is taken.`,
};
