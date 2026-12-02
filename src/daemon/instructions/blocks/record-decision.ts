import { DECISION_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Writing the decision doc a design hands back.
export const RECORD_DECISION: Block = {
  name: "record-decision",
  text: () => `**Record.** Write the decision doc with \`doc_write\` as a doc of this task titled \`${DECISION_DOC}\` (writing it again under the same title replaces it), in this order: the context; the decisions, numbered, each with what was chosen and why; what was rejected, and why; the consequences; then the smaller points you settled yourself, listed as such. Keep it on this task: put it among the project's docs, or number it as an ADR, only when the task or the developer asks.`,
};
