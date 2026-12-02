import type { Block } from "../assemble.js";

// The evidence a bug fix owes: the test failed before the fix and passes after.
export const SHOW_THE_TEST: Block = {
  name: "show-the-test",
  text: () => `**Show the test.** Commit the reproducing test before the fix, so the history shows it, and keep the output of its failing run. After the fix, run it again and see it pass. The pull request and your hand-back name the reproducing test and show that it failed before the fix and passes after.`,
};
