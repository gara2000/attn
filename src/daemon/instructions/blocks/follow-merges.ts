import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";
import { WAIT_FOR_SLICES } from "./wait-for-slices.js";

// A lead after a slice is merged (ADR 0010, decisions 3, 4 and 14): it reads what was
// merged, revises the contracts of the slices that depend on it, asks the developer
// only when a revision changes what was agreed, then releases the slices it unblocked.
export const FOLLOW_MERGES: Block = {
  name: "follow-merges",
  text: ({ worktree, stepOf }) => `**After a merge, revise, then release.** For an event saying a slice was merged, or closed Done by the developer:
   - ${
     worktree
       ? "Bring your worktree to the tip of the default branch: `git fetch`, then `git checkout --detach origin/<default branch>` (its name: `git symbolic-ref --short refs/remotes/origin/HEAD`). Have a sub-agent read what was merged, as the opening says: the slice's pull request (`gh pr view`, `gh pr diff`) and the code as it now is, against the contracts of the slices that depend on it."
       : "Have a sub-agent read what was merged, as the opening says: the slice's pull request (`gh pr view`, `gh pr diff`), against the contracts of the slices that depend on it."
   } Add a note saying what you read and what it changes for the slices left.
   - Read each slice that depends on it with \`task_read\`: the developer may have edited or released it meanwhile, and a slice that has started keeps its contract. Revise the contract of each that has not started, with \`edit_task\` (\`mcp__sameboard__edit_task\`), and the \`${BRIEF_DOC}\` with it, so that it fits what was merged. One note per contract revised, saying what changed; none when nothing did.
   - A revision that changes what was agreed (an acceptance criterion, the scope, a decision, or the list of slices) needs the developer: ask with \`ask\`, \`kind\` \`plan\`, on your own task, saying what changes and why, and release nothing before the answer. A change of detail (a file moved, a name the merged slice chose) is a note. So is evidence added to a criterion of a slice not started, as the opening allows; changing the criterion itself still needs the developer.
   - Then make Ready with \`ready_task\` each slice whose dependencies are now all Done, and only those: a slice is never made Ready before then. One note per slice released.

   Then go on with the next event, and wait again as in step ${stepOf(WAIT_FOR_SLICES)}: sameboard refuses it while a slice the merge unblocked is neither released nor asked about.`,
};
