import type { Block } from "../assemble.js";

// Reading the repository's rules.
export const READ_RULES: Block = {
  name: "read-rules",
  text: () => `**Read the rules.** Read \`CLAUDE.md\` in the repository (or \`README.md\` if there is none) and follow it. Where it is stricter than these instructions, it wins.`,
};
