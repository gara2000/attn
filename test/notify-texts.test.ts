import { describe, expect, it } from "vitest";
import { askNotice, taskNotification } from "../src/daemon/notify.js";

const task = { id: 4, project: "web", title: "Fix the build", description: "long text" };

describe("the notifications' texts and facts", () => {
  it("names the task in the title and the kind of ask in the message", () => {
    expect(askNotice(task, "question", "\n Which one?\nmore", false, "http://127.0.0.1:4747")).toEqual({
      event: "ask",
      title: "web#4 Fix the build",
      message: "Question — Which one?",
      task: "web#4",
      taskName: "Fix the build",
      kind: "question",
      url: "http://127.0.0.1:4747/tasks/4",
    });
    expect(askNotice(task, "plan", "p", false, undefined)).toMatchObject({ message: "Plan to approve — p", kind: "plan", url: "" });
    expect(askNotice(task, "handback", "h", false, undefined).message).toBe("Hand-back to check — h");
  });

  it("says an ask passed on by its lead, keeping its kind", () => {
    expect(askNotice(task, "handback", "h", true, undefined)).toMatchObject({
      message: "Passed on by its lead: hand-back to check — h",
      kind: "handback",
    });
  });

  it("says an ask passed on by sameboard, its lead having left it (task 499)", () => {
    expect(askNotice(task, "plan", "p", "sameboard", undefined)).toMatchObject({ message: "Passed on by sameboard: plan to approve — p", kind: "plan" });
  });

  it("gives a failure and a dismissal no kind, and cuts only the text after the lead", () => {
    const failed = taskNotification(task, { event: "failure", lead: "Failed", text: "x".repeat(300), pageUrl: "http://h:1" });
    expect(failed).toMatchObject({ event: "failure", kind: "", title: "web#4 Fix the build", url: "http://h:1/tasks/4" });
    expect(failed.message).toBe(`Failed — ${"x".repeat(120)}`);
    expect(taskNotification(task, { event: "dismissal", lead: "Approval dismissed", text: "why" }).message).toBe("Approval dismissed — why");
  });
});
