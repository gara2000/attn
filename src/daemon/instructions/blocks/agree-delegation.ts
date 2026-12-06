import type { Block } from "../assemble.js";

// What a lead may answer in the developer's place, and what it never does.
export const AGREE_DELEGATION: Block = {
  name: "agree-delegation",
  text: () => `**Agree the delegation.** Propose, under \`Delegation\`, what a slice's agent may be answered without the developer (what the Brief settles, details that stay inside one slice and are cheap to undo) and what always goes to them, and ask with \`ask\` to confirm or correct it. Whatever is agreed, write there that you never approve a pull request, never close a slice, never widen the scope and never reverse a recorded decision.`,
};
