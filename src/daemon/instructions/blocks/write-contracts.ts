import type { Block } from "../assemble.js";
import { planTriggerList } from "./plan.js";

// A lead's contract for each slice, its foreseeable plan decisions answered up front.
export const WRITE_CONTRACTS: Block = {
  name: "write-contracts",
  text: () => `**Write a contract per slice**, under \`Contracts\`, one heading each: its acceptance criteria, checkable statements of behaviour a person can run and see; "Test it yourself", the commands that show it; what is out of scope for it; and its plan decisions, answered now. For those, walk for each slice the cases in which its agent's plan will need the developer's approval:
${planTriggerList()}

   Put each case that holds for a slice (a schema step, a new dependency, a name the user types or sees, a change to the architecture map, a deletion or migration) to the developer now, once, with \`ask\` and its choices as \`decisions\`, several slices' in one round, and record each answer in the slice's contract. They have not seen the slices yet: the ask lists each slice it concerns in a line, its title and what it adds.`,
};
