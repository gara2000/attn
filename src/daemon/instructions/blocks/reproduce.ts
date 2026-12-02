import type { Block } from "../assemble.js";

// A bug fix starts from a reproduction.
export const REPRODUCE: Block = {
  name: "reproduce",
  text: () => `**Reproduce the bug.** Before anything else, write a test that fails because of the bug, and run it to see it fail for that reason. When a test is not possible, find the exact steps that show the bug and what they print. If you cannot reproduce the bug, do not guess a fix: ask with \`ask\`, saying what you tried and what you saw.`,
};
