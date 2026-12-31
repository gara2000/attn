import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";
import { FOLLOW_MERGES } from "./follow-merges.js";

// A lead hands back once every slice it created is Done (ADR 0010, the smaller points),
// or earlier when the developer asks for it; the developer closes it. In a worktree it first
// has one sub-agent demonstrate the Brief's "Reached when" on the merged default branch, the one
// exception to its reading-only check (task 437); in the developer's directory it demonstrates
// nothing.
export const HAND_BACK_BRIEF: Block = {
  name: "hand-back-brief",
  text: ({ worktree, stepOf }) => {
    const demonstrate = worktree
      ? `   - Once every slice is Done, demonstrate before you ask: this is the exception the opening names. Bring your worktree to the tip of the default branch as in step ${stepOf(FOLLOW_MERGES)}, and keep its commit (\`git rev-parse --short HEAD\`). Have one sub-agent run it, with Claude Code's Agent tool, its \`model\` set to \`sonnet\`, in this worktree, so that no build's output enters your conversation. Give it the Brief's "Reached when" as written and the commit. Ask it to run that demonstration as the developer would, with the repository's own commands, installing and building as its rules say. When the outcome is a screen, ask it to take its pictures with what the repository already has for it (a screenshot script, its browser tests' driver) and save them in this worktree. It writes no script of its own and changes no tracked file. Ask it back for the commands it ran, the output cut to the lines that show the outcome, the paths of its pictures, and what it could not run and why (a host, a port or a browser the confinement refused), never a build's whole output. Run it once per hand-back. Run it a second time only when the first run stopped for a reason outside the feature (a timeout, a network error), saying so, and never more. A demonstration that stopped so again, or a part of it that could not be run, is not demonstrated, never not reached.
   - Then use \`ask\`, \`kind\` \`handback\`, to report: what was built, in a few lines; the "reached when" of the \`${BRIEF_DOC}\`'s outcome and its verdict, one of three: reached, not reached or not demonstrated; the evidence it rests on, quoted (the commands and the output that shows it, with the commit); and the pictures, attached with \`attachments\` from their paths in this worktree. Not reached: say what failed, on which commit, and what you recommend; create no slice to fix it and change no code, since what follows is the developer's. Not demonstrated: say why, and what the developer runs to see it. When the Brief says the outcome is a look or a taste only the developer can judge, the verdict is not demonstrated, with the pictures.`
      : `   - You are in the developer's own directory, with no repository: demonstrate nothing, since a demonstration would write in it.
   - Use \`ask\`, \`kind\` \`handback\`, to report: what was built, in a few lines; the "reached when" of the \`${BRIEF_DOC}\`'s outcome and its verdict, not demonstrated, saying why and what the developer runs to see it.`;
    return `**Demonstrate the feature, then hand it back, when every slice is Done**, or earlier when the developer asks for it.
${demonstrate} Then list each slice, by its name (\`project#number\`), its title, its state and its pull request, with each of its acceptance criteria and the evidence that it is met.
   - Asked for the hand-back before every slice is Done, demonstrate nothing: the verdict is not demonstrated, naming the slices not Done.

   Name the doc \`${BRIEF_DOC}\`. Sameboard refuses a hand-back while this task has no doc \`${BRIEF_DOC}\`. Then stop: the developer closes this task. While you wait on the developer for a \`question\` or a \`plan\` of your own, your slices' asks stay with you and are told to you when you next wait; once you hand back, they go straight to the developer.`;
  },
};
