import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Block } from "../assemble.js";

// Testing that the Brief answers what the slices' agents will ask, then asking its approval.
export const REHEARSE: Block = {
  name: "rehearse",
  text: () => `**Rehearse, then read back.** Under each slice's contract, write the questions its agent is expected to ask (its plan's approval, its doubts mid-work), each answered from the Brief, naming the section the answer rests on. Ask the developer now those the Brief cannot answer, and add their answers. Then ask with \`ask\`, \`kind\` \`plan\`, in a few lines: the outcome, the slices' titles, and the name of the doc \`${BRIEF_DOC}\`; then stop and wait. Nothing is created before the developer approves. If they change something, update the Brief and ask again.`,
};
