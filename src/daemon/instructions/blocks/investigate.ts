import type { Block } from "../assemble.js";

// Reading and measuring without changing anything, noting how each fact was found.
export const INVESTIGATE: Block = {
  name: "investigate",
  text: ({ worktree }) => `**Investigate.** Read the code, its history and the docs, and measure: you may run the code, the tests and scripts, and write scratch files ${worktree ? "in this worktree" : "in a temporary directory outside this one, never in it"}. Note how each fact was found: the command you ran and what it printed, or the file and line. Change nothing: do not commit, push or open a pull request. If answering needs a change to the code (a prototype, an instrumented build), do not turn the task into one: ask with \`ask\`, saying what you would change and why, and wait.`,
};
