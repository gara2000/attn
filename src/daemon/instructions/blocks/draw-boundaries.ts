import type { Block } from "../assemble.js";

// What a lead's feature includes, leaves out, and must leave alone.
export const DRAW_BOUNDARIES: Block = {
  name: "draw-boundaries",
  text: () => `**Draw the boundaries.** Propose what is in, what is out (and stays out even when a slice's agent finds it tempting), and what must not change: existing behaviour, recorded decisions, files or components not to touch. Ask with \`ask\` to confirm or correct them, then write them under \`Boundaries\`. Most wrong answers given in the developer's place are scope growing: what is out matters as much as what is in.`,
};
