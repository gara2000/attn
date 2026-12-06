import type { Block } from "../assemble.js";
import { RECORD_DECISION } from "./record-decision.js";
import { CUT_SLICES } from "./cut-slices.js";

/** What a routine's grounding step is about: the words it uses and the steps it refers to. */
export interface GroundingOf {
  /** What is being worked out ("the design"). */
  subject: string;
  /** The doc whose context the grounding becomes ("the decision doc"). */
  doc: string;
  /** The step that writes that doc. */
  record: Block;
  /** The step that cuts the slices. */
  cut: Block;
}

/** The grounding step of a routine that works something out before slicing it. */
export function groundBlock({ subject, doc, record, cut }: GroundingOf): Block {
  return {
    name: "ground",
    text: ({ worktree, stepOf }) => `**Ground it.** Read the project's docs (\`doc_list\`, \`doc_read\`), the decisions already taken and the roadmap first, then the code ${subject} touches; you may run it, and write scratch files ${worktree ? "in this worktree" : "in a temporary directory outside this one, never in it"}. Then state briefly what exists today and what constrains ${subject}: it becomes the context of ${doc}. If ${subject} needs facts that reading and running what exists cannot give (how something behaves, what an outside tool does), do not guess: write the doc as in step ${stepOf(record)} with what is known, the facts missing and the decisions they block, propose one \`investigation\` to find them as the only slice, and go on to step ${stepOf(cut)} with it alone.`,
  };
}

// Grounding a design in what exists, and stopping for facts nobody has yet.
export const GROUND: Block = groundBlock({ subject: "the design", doc: "the decision doc", record: RECORD_DECISION, cut: CUT_SLICES });
