import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";
import { WRITE_CONTRACTS } from "./write-contracts.js";

// Testing that the Brief answers what the slices' agents will ask, asking at most once what is
// left (the contracts' open plan decisions and the questions the Brief cannot answer), then
// asking its approval.
export const REHEARSE: Block = {
  name: "rehearse",
  text: ({ stepOf }) => `**Rehearse, then read back.** Under each slice's contract, write the questions its agent is expected to ask (its plan's approval, its doubts mid-work), each answered from the Brief, naming the section the answer rests on. Then, if anything is left to ask, ask it in one \`ask\`: the plan decisions left open in step ${stepOf(WRITE_CONTRACTS)} and the questions the Brief cannot answer, together, the choices as \`decisions\` (at most five; any more in the question's text, each with the option you recommend). The developer has not seen the slices yet: the ask lists each slice it concerns in a line, its title and what it adds. Record each answer in the slice's contract. When nothing is left, ask nothing. Then ask with \`ask\`, \`kind\` \`plan\`, in a few lines: the outcome, the slices' titles, the delegation to confirm or correct (the standard text, or what you changed in it), and the name of the doc \`${BRIEF_DOC}\`; then stop and wait. Nothing is created before the developer approves. If they change something, update the Brief and ask again.`,
};
