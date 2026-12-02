import type { Block } from "../assemble.js";

// Finding the cause, and what the plan of a bug fix holds.
export const DIAGNOSE: Block = {
  name: "diagnose",
  text: () => `**Diagnose.** Find the cause, not the symptom, and where else the same cause may bite. The plan you write next holds three things: the reproduction, the diagnosis and the intended fix, and its acceptance criteria start with "the reproducing test passes". Keep the fix as small as the cause allows.`,
};
