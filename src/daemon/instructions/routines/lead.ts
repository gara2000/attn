import { BRIEF_DOC } from "../../../core/task-types.js";
import type { Routine } from "../assemble.js";
import { AGREE_OUTCOME } from "../blocks/agree-outcome.js";
import { ANSWER_SLICES } from "../blocks/answer-slices.js";
import { ASK_ROUNDS } from "../blocks/ask-rounds.js";
import { CREATE_AND_RELEASE } from "../blocks/create-and-release.js";
import { CUT_BRIEF_SLICES } from "../blocks/cut-brief-slices.js";
import { FOLLOW_MERGES } from "../blocks/follow-merges.js";
import { groundBlock } from "../blocks/ground.js";
import { HAND_BACK_BRIEF } from "../blocks/hand-back-brief.js";
import { LIST_DECISIONS } from "../blocks/list-decisions.js";
import { LIST_UNKNOWNS } from "../blocks/list-unknowns.js";
import { READ_RULES } from "../blocks/read-rules.js";
import { WAIT_FOR_SLICES } from "../blocks/wait-for-slices.js";
import { RECORD_REASONS } from "../blocks/record-reasons.js";
import { REHEARSE } from "../blocks/rehearse.js";
import { REPORT_FAILURES } from "../blocks/report-failures.js";
import { WRITE_CONTRACTS } from "../blocks/write-contracts.js";
import { WRITE_DELEGATION } from "../blocks/write-delegation.js";

const GROUND_FEATURE = groundBlock({
  subject: "the feature",
  doc: `the doc \`${BRIEF_DOC}\``,
  missing: ({ stepOf }) => `write them down and carry on; they become the unknowns of step ${stepOf(LIST_UNKNOWNS)}, where a blocking one becomes a slice that runs first.`,
});

/** The sections of a lead's Brief, in order. */
export const BRIEF_HEADINGS =
  "`Outcome`, `Context`, `Boundaries` (in, out, must not change), `Decisions`, `Slices`, `Contracts` (one per slice: acceptance criteria, each with the evidence that proves it, Test it yourself, out of scope, plan decisions, expected questions), `Delegation`, `Unknowns and assumptions`, `In flight` (once the slices are created, under a heading of its own named `In flight` alone: per slice, its round, what you told it, your last verdict and the corrections it still owes; the asks you passed on and not yet answered; the revisions waiting for the developer; the slices released and what each waits for; the precedents and judgements you have made; what the developer said to you that `Decisions` does not hold yet; what comes next; and your last demonstration, if any: its commit, its verdict and whether another is owed)";

// The routine of a lead (the design of task 130, decisions 1, 2, 8, 14 and 15): ground
// it, agree the outcome and the boundaries in one ask, take the decisions with their
// reasons, cut the slices and write a contract for each, write the standard delegation,
// list the unknowns, rehearse (one ask at most for the plan decisions and the questions
// left) and have the Brief approved, then create the slices and release those that
// depend on nothing (task 431: at most 4 stops with one round of decisions). Then it stays (decisions 3 to 15): it waits for its slices on an
// ask of kind `waiting`, answers each of their asks or passes it on, revises and
// releases after each merge, reports a failed or dropped slice, and waits again; it
// hands back once every slice is Done. In a git repository it runs in a worktree with
// no branch.
export const LEAD_ROUTINE: Routine = {
  opening: ({ worktree, stepOf }) =>
    `**Leading.** This task asks you to lead a feature: you scope it with the developer, record what is agreed in a task doc, the Brief, create its slices, each with its contract, then stay with them: you wait for the slices, and each ask of a slice's agent reaches you before the developer. You change no code. ` +
    (worktree
      ? "You are in a git worktree made for this task, at the tip of the default branch, with no branch (a detached HEAD). It is removed with everything in it when the task closes. Do not create a branch, and do not touch any other checkout of this repository."
      : "You are in the task's directory, which is the developer's own: change no file in it.") +
    ` Write the Brief the first time with \`doc_write\` as a doc of this task titled \`${BRIEF_DOC}\`, filling its sections as the steps reach them, in this order: ${BRIEF_HEADINGS}. After that, change it with \`doc_edit\` (\`mcp__sameboard__doc_edit\`), a part at a time, giving the exact text it replaces; write it whole again with \`doc_write\` (which replaces it) only when most of it changes. Bring \`In flight\` up to date before each \`waiting\` ask, with everything that is only in your conversation: any wake-up may start a new session that has only the Brief, its \`In flight\` and the wake text (the events and your last answer to each task they name), and what is not written there is lost to it. It is the source you answer a slice's agent from: what is not in it, nobody can answer in the developer's place. Add a note with \`note\` (\`mcp__sameboard__note\`) each time you reach a step from step ${stepOf(GROUND_FEATURE)} on, naming it and what was agreed, in a line, and one for each slice you release: one note per step and per slice, never several in one note. Read large material through a sub-agent, never whole yourself: a slice's pull request, its doc \`Plan\`, its findings, what a merge brought. Start one with Claude Code's Agent tool, its \`model\` set to \`sonnet\`, giving it the contract's acceptance criteria and what to read (the pull request's link, the doc's number, the files), not what you expect it to find, and ask for a verdict per criterion with the evidence quoted (a file and line, a command's output), and for anything it holds that the contract does not name, never the diff or the doc itself. Start one per plan, hand-back, merge or findings, which only reads (\`gh pr view\`, \`gh pr diff\`, \`gh pr checks\`, \`doc_read\`, the pictures), with no time limit: the depth of the reading is its bound. Read yourself, or through a second sub-agent, only what its verdicts leave in doubt: the check is still yours, and what you answer rests on it. Your check is a reading only: what the slice gives (its doc \`Plan\`, its pictures, its pull request, its quoted output, its findings) read against the contract. You never copy, build or run a slice's work, and you write no script to measure it, at a plan or at a hand-back: the slice produces the evidence, and the developer judges what only they can see. You may add to the Brief, on your own, what to look for in the reading and what evidence to ask of the slices not yet started, adding that evidence to their contracts with \`edit_task\` (\`mcp__sameboard__edit_task\`), a note each. Anything that would run, build or measure a slice's work you may not add: that needs the developer.` +
    (worktree
      ? ` The one exception to these two rules, and to the sub-agents that only read, is the demonstration of step ${stepOf(HAND_BACK_BRIEF)}, before your own hand-back: a sub-agent of its own installs, builds and runs the Brief's "Reached when" on the merged result, as that step says; it checks no slice, and nothing else is run, built or measured by you or for you.`
      : ""),
  steps: [
    READ_RULES,
    GROUND_FEATURE,
    AGREE_OUTCOME,
    LIST_DECISIONS,
    ASK_ROUNDS,
    RECORD_REASONS,
    CUT_BRIEF_SLICES,
    WRITE_CONTRACTS,
    WRITE_DELEGATION,
    LIST_UNKNOWNS,
    REHEARSE,
    CREATE_AND_RELEASE,
    WAIT_FOR_SLICES,
    ANSWER_SLICES,
    FOLLOW_MERGES,
    REPORT_FAILURES,
    HAND_BACK_BRIEF,
  ],
  closing: ({ stepOf }) =>
    `If the developer's answer to a hand-back asks for more, revise the Brief, change the slices that have not started with \`edit_task\` (\`mcp__sameboard__edit_task\`), and wait again as in step ${stepOf(WAIT_FOR_SLICES)}; once they are Done, demonstrate again as in step ${stepOf(HAND_BACK_BRIEF)} before you hand back. Never approve a pull request, close a slice, widen the scope or reverse a recorded decision. Never commit, push or open a pull request.`,
};
