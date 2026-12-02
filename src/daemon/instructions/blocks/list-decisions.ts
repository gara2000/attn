import type { Block } from "../assemble.js";

// Listing a design's decisions in the order they constrain each other.
export const LIST_DECISIONS: Block = {
  name: "list-decisions",
  text: () => `**List the decisions** the design needs, in the order they constrain each other: one that changes another's options comes before it. Mark each critical (it shapes what the developer gets, or is costly to reverse: the developer takes it) or minor (you settle it yourself and report it in the doc). When unsure, it is critical.`,
};
