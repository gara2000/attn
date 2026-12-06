import type { Block } from "../assemble.js";

// Recording a lead's decisions with the reasons that let it extend them later.
export const RECORD_REASONS: Block = {
  name: "record-reasons",
  text: () => `**Record the decisions** under \`Decisions\`, numbered, each with what was chosen, why, and what was rejected and why: you will meet cases a decision does not name, and its reason is what tells whether it extends to them. List the minor ones you settled yourself as such.`,
};
