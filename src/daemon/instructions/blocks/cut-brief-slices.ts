import { SLICE_TYPES } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Cutting a lead's feature into slices, recorded in its Brief.
export const CUT_BRIEF_SLICES: Block = {
  name: "cut-brief-slices",
  text: () => `**Cut the slices.** Cut the work into slices, each one task and one pull request, demonstrable on its own. Write them under \`Slices\`, each with a title naming it, a type (${SLICE_TYPES.map((t) => `\`${t.name}\``).join(", ")}, or none), the model suited to its work, what it depends on (among the slices, or existing tasks by number), and what the developer can do after it; then a text diagram of their order. Do not ask about them yet.`,
};
