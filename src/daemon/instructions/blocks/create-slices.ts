import { DECISION_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Creating the slices the developer approved, each a task that carries what it needs.
export const CREATE_SLICES: Block = {
  name: "create-slices",
  text: () => `**Create the slices.** Once the developer approves, create each slice they kept with \`create_task\` (\`mcp__sameboard__create_task\`), with its type and \`depends_on\`, a slice's dependencies before it, naming the numbers the earlier replies gave. Each task's description holds: the slice in its title; the doc \`${DECISION_DOC}\` by its number in \`doc_list\`, to read with \`doc_read\`; what the slice adds; the decisions proposed for its own plan; a section "Test it yourself" with the commands that show it working; and "Done when". Do not create a slice the developer struck out, and change one as they asked.`,
};
