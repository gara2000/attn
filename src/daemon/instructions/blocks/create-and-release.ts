import { BRIEF_DOC, HUMAN_TYPES } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Creating a lead's slices from their contracts, and releasing those that wait for nothing.
export const CREATE_AND_RELEASE: Block = {
  name: "create-and-release",
  text: () => `**Create and release the slices.** Once the developer approves, create each slice with \`create_task\` (\`mcp__sameboard__create_task\`), with its title, type, model and \`depends_on\`, a slice's dependencies before it, naming the numbers the earlier replies gave. Each task's description is its contract from the Brief (acceptance criteria, "Test it yourself", out of scope, its plan decisions answered) and names the doc \`${BRIEF_DOC}\` by its number in \`doc_list\`, to read with \`doc_read\`. Then make Ready with \`ready_task\` (\`mcp__sameboard__ready_task\`) each slice that depends on nothing: the approved Brief is the developer's request for it. The others wait in the Backlog. A ${HUMAN_TYPES.map((n) => `\`${n}\``).join(", ")} slice is the developer's own: create it with no model; it sends no plan and no hand-back, so you never answer it, and you are told when the developer closes it as Done or Dropped, as for any slice.`,
};
