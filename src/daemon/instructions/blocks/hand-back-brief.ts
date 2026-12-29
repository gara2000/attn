import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// A lead hands back once every slice it created is Done (ADR 0010, the smaller points),
// or earlier when the developer asks for it; the developer closes it.
export const HAND_BACK_BRIEF: Block = {
  name: "hand-back-brief",
  text: () => `**Hand it back when every slice is Done**, or earlier when the developer asks for it. Use \`ask\`, \`kind\` \`handback\`, to report: what was built, in a few lines; the "reached when" of the \`${BRIEF_DOC}\`'s outcome, and whether it is reached; then each slice, by its name (\`project#number\`), its title, its state and its pull request, with each of its acceptance criteria and the evidence that it is met. Name the doc \`${BRIEF_DOC}\`. Sameboard refuses a hand-back while this task has no doc \`${BRIEF_DOC}\`. Then stop: the developer closes this task. While you wait on the developer for a \`question\` or a \`plan\` of your own, your slices' asks stay with you and are told to you when you next wait; once you hand back, they go straight to the developer.`,
};
