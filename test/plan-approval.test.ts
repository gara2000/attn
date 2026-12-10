import { describe, expect, it } from "vitest";
import { TASK_TYPES } from "../src/core/task-types.js";
import { hasPlanStep } from "../src/daemon/instructions.js";
import { PLAN_APPROVED_IN_ADVANCE, PLAN_NEEDS_APPROVAL, planApprovalLine } from "../src/daemon/messages.js";

// The plan.approval setting's sentence in a first prompt (decision 9 of the settings design).
describe("planApprovalLine", () => {
  const task = { title: null, description: "fix the login bug" };

  it("gives the sentence the plan step understands for always and never, and none for when-needed", () => {
    expect(planApprovalLine("always", task)).toBe(PLAN_NEEDS_APPROVAL);
    expect(planApprovalLine("never", task)).toBe(PLAN_APPROVED_IN_ADVANCE);
    expect(planApprovalLine("when-needed", task)).toBeUndefined();
  });

  it("adds nothing when the description or the title already says either sentence, in any case", () => {
    expect(planApprovalLine("never", { title: null, description: "x\n\nthe plan needs approval" })).toBeUndefined();
    expect(planApprovalLine("always", { title: null, description: "The Plan Is Approved In Advance." })).toBeUndefined();
    expect(planApprovalLine("always", { title: "t: the plan is approved in advance", description: "x" })).toBeUndefined();
  });
});

describe("hasPlanStep", () => {
  it("is true for the builder and fixer routines only", () => {
    expect(TASK_TYPES.filter((t) => hasPlanStep(t.name)).map((t) => t.name)).toEqual(["builder", "fixer"]);
    expect(hasPlanStep("no-such-type")).toBe(false);
  });
});
