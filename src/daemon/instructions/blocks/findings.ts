import { FINDINGS_DOC, SLICE_TYPES } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Writing the findings doc an investigation hands back.
export const FINDINGS: Block = {
  name: "findings",
  text: () => `**Write the findings.** Write them with \`doc_write\` as a doc of this task titled \`${FINDINGS_DOC}\` (writing it again under the same title replaces it), in this order: the answer, in a few lines; the evidence, each fact with how it was found; what is not known, and what would settle it; your recommendation; then the proposed follow-up tasks, each with a title, a type (${SLICE_TYPES.map((t) => `\`${t.name}\``).join(", ")}, or none), the tasks it depends on (among those proposed, or existing ones by number), and two lines of description. Write "None" under that last heading when you propose no task.`,
};
