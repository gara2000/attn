import type { Block } from "../assemble.js";
import { planTriggerList } from "./plan.js";
import { REHEARSE } from "./rehearse.js";

// A lead's contract for each slice, its foreseeable plan decisions written open, to be asked
// with the rehearsal's questions in one ask.
export const WRITE_CONTRACTS: Block = {
  name: "write-contracts",
  text: ({ stepOf }) => `**Write a contract per slice**, under \`Contracts\`, one heading each: its acceptance criteria, checkable statements of behaviour a person can run and see, each with the evidence that proves it: a test by name, a command and what it prints, or a picture of a named screen and state; "Test it yourself", the commands that show it; what is out of scope for it; and its plan decisions, written open for now. Write in each contract that the evidence of a run (a test's or a command's output, a picture) names the commit it ran on, so that the reading can tell it from the pull request's head. For the plan decisions, walk for each slice the cases in which its agent's plan will need the developer's approval:
${planTriggerList()}

   Do not ask them here. Write each case that holds for a slice (a schema step, a new dependency, a name the user types or sees, a change to the architecture map, a deletion or migration) in its contract as open, with its options and the one you recommend: step ${stepOf(REHEARSE)} asks them all at once, and its answers close them.`,
};
