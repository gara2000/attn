import type { Block } from "../assemble.js";

// Handing back the doc a custom type names (ADR 0016, decision 4): written under the
// type's title, the hand-back refused by sameboard without it.
export function handBackDoc(title: string): Block {
  return {
    name: "hand-back-doc",
    text: () => `**Hand it back.** Write the doc with \`doc_write\` as a doc of this task titled \`${title}\` (writing it again under the same title replaces it), if it is not written yet. Then use \`ask\`, \`kind\` \`handback\`, to report what you did in a few lines, and name the doc \`${title}\`. Sameboard refuses a hand-back while this task has no doc \`${title}\`. Then stop.`,
  };
}
