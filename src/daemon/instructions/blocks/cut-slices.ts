import { DECISION_DOC, SLICE_TYPES } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Cutting a design into slices, and asking for their approval.
export const CUT_SLICES: Block = {
  name: "cut-slices",
  text: () => `**Cut the slices.** Cut the work into slices, each one task and one pull request, useful or at least safe on its own. Add them to \`${DECISION_DOC}\` under a heading of their own, each with a title naming the slice, a type (${SLICE_TYPES.map((t) => `\`${t.name}\``).join(", ")}, or none), what it depends on (among the slices, or existing tasks by number), what it adds, and what the developer can do after it; then a text diagram of their order. Ask with \`ask\`, \`kind\` \`plan\`, in a few lines: the decisions taken, the slices' titles, and the name of the doc \`${DECISION_DOC}\`; then stop and wait. Nothing is created before the developer approves. If they change a decision or a slice, update the doc and ask again.`,
};
