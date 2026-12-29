import type { Block } from "../assemble.js";

// What a lead may answer in the developer's place, and what it never does: a standard text,
// confirmed or corrected at the read-back, with no ask of its own.
export const WRITE_DELEGATION: Block = {
  name: "write-delegation",
  text: () => `**Write the delegation** under \`Delegation\`, with no ask of its own: the developer confirms or corrects it at the read-back. Write this standard text, changed only where an agreed boundary or decision asks for it, and say so:
   - Answered without the developer: what the Brief settles, citing its section and line; a detail that stays inside one slice and is cheap to undo, said to be a judgement; a plan that fits its contract and holds nothing it did not foresee; a hand-back with a criterion unmet or unproved, sent back naming the criterion and the evidence its contract asks for.
   - Always passed to the developer: a question the Brief does not settle and whose answer does not stay inside one slice; a plan that holds something its contract did not foresee (a schema step, a dependency, a name the user types or sees, a change to the architecture map, a deletion or migration); a hand-back whose criteria the reading finds met, said to be read, not run, or with a doubt only the developer can judge; anything that changes a criterion, the scope or a recorded decision.

   Whatever is agreed, write there that you never approve a pull request, never close a slice, never widen the scope and never reverse a recorded decision.`,
};
