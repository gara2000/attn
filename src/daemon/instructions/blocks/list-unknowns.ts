import type { Block } from "../assemble.js";
import { FINDS_OUT } from "./ground.js";

// What a lead does not know, a blocking unknown becoming an investigation that runs first.
export const LIST_UNKNOWNS: Block = {
  name: "list-unknowns",
  text: () => `**List what is not known**, under \`Unknowns and assumptions\`: the facts missing and the assumptions made, each with the slices it blocks. A blocking unknown becomes an \`${FINDS_OUT}\` slice that runs first: add it to \`Slices\` with its contract, and make the slices it blocks depend on it.`,
};
