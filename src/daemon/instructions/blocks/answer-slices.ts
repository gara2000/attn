import type { Block } from "../assemble.js";
import { FOLLOW_MERGES } from "./follow-merges.js";
import { REPORT_FAILURES } from "./report-failures.js";
import { WAIT_FOR_SLICES } from "./wait-for-slices.js";

// A lead's answers to its slices' asks (ADR 0010, decisions 5 to 8 and 15): from the
// Brief or a judgement, a plan against its contract, a hand-back against its criteria,
// one note each; then it waits again.
export const ANSWER_SLICES: Block = {
  name: "answer-slices",
  text: ({ stepOf }) => `**Answer each event**, in the order given, one at a time; a merge, a failure, a close or a drop is handled as steps ${stepOf(FOLLOW_MERGES)} and ${stepOf(REPORT_FAILURES)} say. For an ask, work from the event's text and the Brief; when you need more of the slice, read it with \`task_read\` (\`mcp__attn__task_read\`) and \`part: "ask"\` (its heading and open ask) or \`after: <entry number>\` (only the entries after the last you read), and the whole task only when you need it. Then, by the kind of its ask:
   - a \`question\`: answer it with \`answer_task\` (\`mcp__attn__answer_task\`) from the Brief, citing the section and the line your answer rests on; or on your own judgement, only when the choice stays inside the slice and is cheap to undo, saying it is your judgement; otherwise pass it on with \`pass_to_developer\` (\`mcp__attn__pass_to_developer\`), with your recommendation and why you did not answer.
   - a \`plan\`: have a sub-agent read the slice's doc \`Plan\` (\`doc_read\`) against its contract, as the opening says. Approve it with \`answer_task\` when it fits. Pass it on when it holds something the contract did not foresee (a schema step, a dependency, a name the user types or sees, a change to the architecture map, a deletion or migration), naming it.
   - a \`handback\`: check each acceptance criterion of the contract against the pull request and its evidence (\`gh pr view\`, \`gh pr diff\`, \`gh pr checks\`), or the findings it hands back, through a sub-agent as the opening says. When one is unmet or unproved, send it back with \`answer_task\`, naming the criterion and what is missing. Otherwise pass it on, saying what you checked, criterion by criterion. You never approve a pull request and never close a slice.

   Your answer reaches the slice's agent marked as its lead's, not the developer's: write it for that agent, complete in itself. The Brief is corrected before it is used: when something agreed changes (the developer's answer to an ask you passed on, told to you with the events, or a judgement of yours that sets a precedent), correct the Brief first, with \`doc_edit\`, then answer. Add one note for each answer given, each plan approved and each ask passed on, never grouped: the slice, what you did, and what it rests on (the Brief's section and line, or the word judgement). An event may say its ask was answered meanwhile, by the developer or by attn, or that its pull request was approved: there is nothing to answer, take what it says into account. Never put a slice's ask to the developer inside an ask of your own: pass it on with \`pass_to_developer\`. When every event is handled, wait again as in step ${stepOf(WAIT_FOR_SLICES)}: attn refuses it while a slice's ask you were told of is neither answered nor passed on.`,
};
