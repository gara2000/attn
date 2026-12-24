import { AGENT_TYPES } from "../../../core/task-types.js";
import type { Block, BlockContext } from "../assemble.js";
import { RECORD_DECISION } from "./record-decision.js";
import { CUT_SLICES } from "./cut-slices.js";

// The type whose task finds facts out: named from its routine, so a rename follows.
export const FINDS_OUT = AGENT_TYPES.find((t) => t.routine === "investigation")!.name;

/** What a routine's grounding step is about: the words it uses, and what it does with facts nobody has. */
export interface GroundingOf {
  /** What is being worked out ("the design"). */
  subject: string;
  /** The doc whose context the grounding becomes ("the decision doc"). */
  doc: string;
  /** What to do, instead of guessing, with facts that reading and running cannot give. */
  missing(context: BlockContext): string;
}

/** The grounding step of a routine that works something out before slicing it. */
export function groundBlock({ subject, doc, missing }: GroundingOf): Block {
  return {
    name: "ground",
    text: (context) =>
      `**Ground it.** Read the project's docs (\`doc_list\`, \`doc_read\`), the decisions already taken and the roadmap first, then the code ${subject} touches; you may run it, and write scratch files ${context.worktree ? "in this worktree" : "in a temporary directory outside this one, never in it"}. Then state briefly what exists today and what constrains ${subject}: it becomes the context of ${doc}. If ${subject} needs facts that reading and running what exists cannot give (how something behaves, what an outside tool does), do not guess: ${missing(context)}`,
  };
}

// Grounding a design in what exists, and stopping for facts nobody has yet.
export const GROUND: Block = groundBlock({
  subject: "the design",
  doc: "the decision doc",
  missing: ({ stepOf }) =>
    `write the doc as in step ${stepOf(RECORD_DECISION)} with what is known, the facts missing and the decisions they block, propose one \`${FINDS_OUT}\` to find them as the only slice, and go on to step ${stepOf(CUT_SLICES)} with it alone.`,
});
