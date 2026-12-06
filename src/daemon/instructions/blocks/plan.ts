import type { Block } from "../assemble.js";

/** When a plan needs the developer's approval, one case each: the plan block lists them, and a lead walks them for each slice. */
export const PLAN_TRIGGERS: readonly string[] = [
  "the plan has an open question, or a choice between options (a library, a storage format, a boundary, a name);",
  "it adds a schema step or changes stored data;",
  "it adds a dependency, a component or a tool;",
  "it changes the map in `ARCHITECTURE.md` (a component, what one owns, how two connect) or reverses a recorded decision;",
  "it adds, renames or removes something the user types or sees by name (a command, an option, a route, a tool);",
  "it deletes or migrates anything;",
  "the repository's own rules ask for approval;",
  "you are not confident the plan fits the task as written.",
];

/** The triggers as a list inside a step: each item indented by three spaces. */
export const planTriggerList = (): string => PLAN_TRIGGERS.map((t) => `   - ${t}`).join("\n");

// The plan, with its acceptance criteria and the rule for when it needs approval.
export const PLAN: Block = {
  name: "plan",
  text: ({ next }) => `**Plan first.** Before changing any file, work out what you will change, how you will test it, and anything you are unsure about. Open the plan with a section "Acceptance criteria": a short list of checkable statements of what will be true when the task is done, in terms of behaviour a person can run and see. Take them from the task description where it gives them; otherwise propose them. Write that plan with \`doc_write\` as a doc of this task titled \`Plan\` (writing it again under the same title replaces it). Write it for every task, however small the change: a one-line plan is still a plan. Then decide whether the plan needs the developer's approval. It does when any of these holds:
${planTriggerList()}

   If it does, ask for approval with \`ask\`, \`kind\` \`plan\`, in a few lines that name the doc, then stop and wait. Otherwise go on to step ${next()} without asking. The task description can decide for you: "the plan needs approval" means always ask, "the plan is approved in advance" means never ask.`,
};
