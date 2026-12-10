import type { Block } from "../assemble.js";
import { HAND_BACK } from "./hand-back.js";

// Making the pull request green and mergeable before handing back.
export const GREEN: Block = {
  name: "green",
  text: ({ stepOf }) => `**Make it green and mergeable.** After opening the pull request, and again after every later push, do this before you call \`ask\`. If the repository has no remote, or the pull request has no checks, skip it.
   - Wait for every check to finish: \`timeout 1800 gh pr checks <url> --watch\` (30 minutes at most per wait; if the wait times out, look at \`gh pr checks <url>\` once more and count it as a round that did not get green).
   - If a check failed: read the failed jobs' logs with the tool \`check_log\` (\`gh run view <run id> --log-failed\` cannot reach the logs' host when you run confined), fix the cause on the same branch, push, and wait again.
   - If GitHub reports the pull request as conflicting with its base (\`gh pr view <url> --json mergeable\` says \`CONFLICTING\`): merge the base branch in, resolve the conflicts, run the repository's checks, push, and wait again.
   - Give up after 3 rounds of fixing and waiting without getting the pull request green and mergeable. Then still hand back (step ${stepOf(HAND_BACK)}), and say so in the first line of the ask, with what is failing.`,
};
