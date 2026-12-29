import type { Block } from "../assemble.js";

// Opening the pull request and registering it.
export const PULL_REQUEST: Block = {
  name: "pull-request",
  text: ({ branch }) => `**Open a pull request.** Commit on \`${branch}\`, push it, and open a pull request with \`gh pr create\`, then register it with the \`pull_request\` tool (\`mcp__sameboard__pull_request\`), giving its full link: merging it then closes the task. Describe what changed and how to check it by hand, then list the acceptance criteria from the plan, each with its evidence: the test that proves it, or the command you ran and what it printed, or, for the web page, what you saw and where. Say plainly of a criterion that is not met, or that you did not check; never leave one out. A criterion that changed during the work is shown as changed, with the reason. If the repository has no remote, skip the push and the pull request and say so.`,
};
