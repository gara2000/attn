// A slice's ask goes to its lead first (ADR 0010, decisions 5 to 12; task 137): the rule
// WAITS_FOR_LEAD, the ask kind `waiting`, the events and the wake, the two operations
// only a lead may do, and what `stats` counts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import {
  addNote,
  answerTaskForLead,
  approvePullRequest,
  askResolution,
  askDeveloper,
  AskPassedOnError,
  claimNextReadyTask,
  closeTask,
  countOpenTasks,
  createTask,
  createTaskForAgent,
  EmptyRecommendationError,
  failTask,
  fileTriageTask,
  flowStats,
  getTask,
  isLead,
  leadsToWake,
  leadsWaiting,
  leadWaits,
  listAsksForTask,
  listConversation,
  listOpenAsks,
  listPaused,
  listPullRequests,
  maxNotes,
  MAX_NOTES_PER_LEAD,
  MAX_NOTES_PER_TASK,
  NoSliceAskError,
  NotLeadError,
  NotYourSliceError,
  nudgeForFailedChecks,
  openDatabase,
  passToDeveloper,
  pauseTask,
  readyTask,
  readyTaskForAgent,
  recordPullRequestStatus,
  registerPullRequest,
  requestPause,
  retryTask,
  SLICE_TYPES,
  SliceApprovedError,
  SlicesLeftWaitingError,
  SlicesUnansweredError,
  TASK_TYPES,
  tasksClosableByMerge,
  tasksWithLead,
  tellTask,
  UnknownAskKindError,
  waitsForLead,
  WaitingNotLeadError,
  wakeLead,
  writeAgentDoc,
  type AskKind,
  type LeadEvent,
} from "../src/core/index.js";
import { AUTOMATIC_ANSWER_START, isAutomaticAnswer, leadAnswerPrompt, leadWakeAnswer } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_LEAD } from "./asks.js";

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-lead-"));
  process.env.SWITCH_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]); // a builder slice, which registers a pull request, needs a repository
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SWITCH_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

/** Claims the one Ready task there is, which must be `id`. */
const doing = (id: number) => expect(claimNextReadyTask(db)).toMatchObject({ id });
/** A lead at work, having created a slice that is Ready. */
function leadWithSlice(type = "investigator"): { lead: number; slice: number } {
  const lead = createTask(db, "lead the tags", work, "lead").id;
  doing(lead);
  const slice = createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type }).id;
  return { lead, slice };
}
/** The lead waits for its slices; the slice starts and asks. */
function sliceAsks(lead: number, slice: number, kind: AskKind = "question", question = "Tabs or spaces?"): void {
  if (getTask(db, lead).state === "doing") askDeveloper(db, lead, "waiting for the slices", "waiting");
  if (getTask(db, slice).state === "backlog") readyTask(db, slice);
  doing(slice);
  handsBack(slice, kind);
  askDeveloper(db, slice, question, kind);
}
/** What an investigator's hand-back needs, written before it hands back: its doc Findings. */
function handsBack(slice: number, kind: AskKind = "handback"): void {
  if (kind === "handback" && getTask(db, slice).type === "investigator") writeAgentDoc(db, slice, "task", "Findings", "what was found");
}
/** Switch wakes the lead, which is then claimed: it is Doing, told of every event. */
function wake(lead: number): LeadEvent[] {
  const woken = wakeLead(db, lead, leadWakeAnswer);
  expect(woken).toBeDefined();
  doing(lead);
  return woken!.events;
}
const queue = () => listOpenAsks(db).map((a) => a.taskId);
const counts = () => Object.fromEntries(countOpenTasks(db).map((c) => [c.state, c.count]));

describe("what only a lead may do", () => {
  it("reads one field of the type's entry: the note limit, the slice types, and who is a lead", () => {
    expect(TASK_TYPES.filter((t) => t.leads).map((t) => t.name)).toEqual(["lead"]);
    expect(SLICE_TYPES.map((t) => t.name)).toEqual(["builder", "fixer", "investigator", "designer"]);
    expect(isLead("lead")).toBe(true);
    for (const type of ["builder", "fixer", "investigator", "designer", "nonsense", null]) expect(isLead(type)).toBe(false);
    expect(maxNotes("lead")).toBe(MAX_NOTES_PER_LEAD);
    expect(maxNotes("builder")).toBe(MAX_NOTES_PER_TASK);
    expect(maxNotes(null)).toBe(MAX_NOTES_PER_TASK);
  });

  it("refuses an ask of kind waiting from a task that is not a lead, and records nothing", () => {
    const id = createTask(db, "build", work, "investigator").id;
    doing(id);
    expect(() => askDeveloper(db, id, "waiting", "waiting")).toThrow(WaitingNotLeadError);
    expect(getTask(db, id).state).toBe("doing");
    expect(listAsksForTask(db, id)).toEqual([]);
  });
});

describe("a lead that waits for its slices", () => {
  it("is in Attention on an ask that no list of what waits for the developer holds", () => {
    const { lead } = leadWithSlice();
    const ask = askDeveloper(db, lead, "waiting for #2", "waiting");
    expect(ask.kind).toBe("waiting");
    expect(getTask(db, lead).state).toBe("attention");
    expect(leadWaits(db, lead)).toBe(true);
    expect([...leadsWaiting(db)]).toEqual([lead]);
    expect(queue()).toEqual([]);
    expect(listPaused(db)).toEqual([]);
    expect(counts()).toEqual({ backlog: 1, leading: 1 });
    // The queue cannot be narrowed to it either: it is not a kind of ask for the developer.
    expect(() => listOpenAsks(db, "waiting")).toThrow(UnknownAskKindError);
  });

  it("is resumed by the developer's message, which answers its waiting ask", () => {
    const { lead } = leadWithSlice();
    askDeveloper(db, lead, "waiting for #2", "waiting");
    expect(tellTask(db, lead, "release the next slice")).toMatchObject({ outcome: "answered" });
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead, resume: { answer: "release the next slice", answeredBy: null } });
    expect(leadWaits(db, lead)).toBe(false);
  });
});

describe("a slice's ask", () => {
  it.each(["question", "plan", "handback"] as const)("of kind %s is with its lead, not in the developer's queue, and wakes the lead", (kind) => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice, kind, "What now?");
    expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    expect(tasksWithLead(db)).toEqual(new Map([[slice, { id: lead, project: "default" }]]));
    expect(queue()).toEqual([]);
    expect(counts()).toEqual({ "with lead": 1, leading: 1 });
    expect(leadsToWake(db)).toEqual([lead]);

    const events = wake(lead);
    expect(events).toMatchObject([
      { kind: "asked", slice: { id: slice, project: "default", title: "Add a tag", state: "attention" }, ask: { label: `${slice}-1`, kind, question: "What now?" }, answer: null },
    ]);
    const answer = listAsksForTask(db, lead)[0]!.answer!;
    expect(isAutomaticAnswer(answer)).toBe(true);
    expect(answer).toContain(`default#${slice} (Add a tag) asked, kind \`${kind}\` (ask ${slice}-1):\n\nWhat now?`);
    expect(answer).toContain(`answer it with \`answer_task\` or pass it on with \`pass_to_developer\`, task ${slice}.`);
    // Told once: the lead at work is not woken for it again, and the ask stays with it.
    expect(leadsToWake(db)).toEqual([]);
    expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    expect(queue()).toEqual([]);
  });

  it("asked while the lead works is given at the lead's next wait, in order with the others", () => {
    const { lead, slice } = leadWithSlice();
    const second = createTaskForAgent(db, lead, { title: "Second", description: "another", type: "investigator" }).id;
    readyTask(db, slice);
    doing(slice);
    askDeveloper(db, slice, "first question");
    readyTask(db, second);
    doing(second);
    askDeveloper(db, second, "second question", "plan");
    // The lead is Doing: both are with it, and nothing wakes a lead that does not wait.
    expect([...tasksWithLead(db).keys()]).toEqual([slice, second]);
    expect(leadsToWake(db)).toEqual([]);
    expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    askDeveloper(db, lead, "waiting", "waiting");
    expect(leadsToWake(db)).toEqual([lead]);
    expect(wake(lead).map((e) => [e.slice.id, e.ask.question])).toEqual([[slice, "first question"], [second, "second question"]]);
    expect(listAsksForTask(db, lead)[0]!.answer).toContain("Event 1 of 2.");
  });

  it("reaches the developer at once when its lead failed, is paused, hands back or is closed, and is with it again when it can act", () => {
    const { lead, slice } = leadWithSlice();
    readyTask(db, slice);
    doing(slice);
    askDeveloper(db, slice, "Tabs or spaces?");
    expect(queue()).toEqual([]);
    // Failed, then retried.
    failTask(db, lead, "crashed");
    expect(queue()).toEqual([slice]);
    expect(waitsForLead(db, slice)).toBeUndefined();
    retryTask(db, lead);
    expect(queue()).toEqual([]);
    doing(lead);
    // Paused, then resumed.
    requestPause(db, lead);
    pauseTask(db, lead);
    expect(queue()).toEqual([slice]);
    expect(counts()).toEqual({ attention: 2 });
    tellTask(db, lead, "carry on");
    expect(queue()).toEqual([]);
    doing(lead);
    // Waiting on the developer for a question or a plan of its own: the slice's ask stays with it.
    for (const kind of ["question", "plan"] as const) {
      askDeveloper(db, lead, "Which colour?", kind);
      expect(queue()).toEqual([lead]);
      expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
      tellTask(db, lead, "blue");
      doing(lead);
    }
    // Handing back: the slice's ask is the developer's.
    writeAgentDoc(db, lead, "task", "Brief", "the brief");
    askDeveloper(db, lead, "Here it is.", "handback");
    expect(queue()).toEqual([slice, lead]);
    tellTask(db, lead, "one more thing");
    expect(queue()).toEqual([]);
    doing(lead);
    // Closed.
    askDeveloper(db, lead, "waiting", "waiting");
    closeTask(db, lead, "done");
    expect(queue()).toEqual([slice]);
  });

  it("of a task its lead filed as triage, or created by a task that is not a lead, goes to the developer", () => {
    const { lead } = leadWithSlice();
    const triage = fileTriageTask(db, lead, "something is wrong over there", "investigator", undefined, "A bug").id;
    readyTask(db, triage);
    askDeveloper(db, lead, "waiting", "waiting");
    doing(triage);
    askDeveloper(db, triage, "how?");
    expect(queue()).toEqual([triage]);
    expect(leadsToWake(db)).toEqual([]);

    const builder = createTask(db, "build", work, "investigator").id;
    doing(builder);
    const child = createTaskForAgent(db, builder, { title: "Child", description: "follow-up", type: "investigator" }).id;
    askDeveloper(db, builder, "which way?");
    readyTask(db, child);
    doing(child);
    askDeveloper(db, child, "what?");
    expect(queue()).toEqual([triage, builder, child]);
  });
});

describe("answer_task", () => {
  it("answers the slice's ask as its lead: the slice is Ready, the answer records the lead, and its agent is told whose it is", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice);
    wake(lead);
    const answered = answerTaskForLead(db, lead, slice, "  Spaces: Brief, Decisions, line 2.  ");
    expect(answered).toMatchObject({ label: `${slice}-1`, task: { id: slice, state: "ready" }, withdrawn: [] });
    expect(waitsForLead(db, slice)).toBeUndefined();
    expect(listAsksForTask(db, slice)[0]).toMatchObject({ answer: "Spaces: Brief, Decisions, line 2.", answeredBy: { id: lead, project: "default" } });
    expect(listConversation(db, slice).at(-1)).toMatchObject({ kind: "developer", answeredBy: { id: lead, project: "default" } });
    // The lead may wait again, and the slice resumes with the answer marked as its lead's.
    askDeveloper(db, lead, "waiting", "waiting");
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: slice, resume: { answer: "Spaces: Brief, Decisions, line 2.", answeredBy: { id: lead, project: "default" } } });
    const prompt = leadAnswerPrompt(claimed.resume!.question, claimed.resume!.answer, claimed.resume!.answeredBy!);
    expect(prompt).toContain(`Your lead answered, not the developer. The lead is task default#${lead}`);
    expect(prompt).toContain("Spaces: Brief, Decisions, line 2.");
    expect(prompt).not.toContain("The developer answered");
  });

  it("is refused once the developer approved the slice's pull request: it waits to merge, and the approval stays", () => {
    const { lead, slice } = leadWithSlice("builder");
    askDeveloper(db, lead, "waiting", "waiting");
    readyTask(db, slice);
    doing(slice);
    const pr = registerPullRequest(db, slice, "https://github.com/o/r/pull/1").pullRequest;
    handsBack(slice);
    askDeveloper(db, slice, "done", "handback");
    recordPullRequestStatus(db, pr.id, { state: "open", head: "a".repeat(40), base: "main" });
    approvePullRequest(db, slice);
    expect(waitsForLead(db, slice)).toBeUndefined();
    const [event] = wake(lead);
    expect(leadWakeAnswer([event!])).toContain("The developer approved its pull request meanwhile, and it waits to merge: there is nothing to answer.");
    expect(() => answerTaskForLead(db, lead, slice, "criterion 2 is unproved")).toThrow(SliceApprovedError);
    expect(() => passToDeveloper(db, lead, slice, "approve")).toThrow(SliceApprovedError);
    expect(listPullRequests(db, slice)[0]!.approvedHead).toBe("a".repeat(40));
    // Nothing is left for the lead to answer: it may wait again.
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
  });

  it("is refused for a caller that is not a lead, for a task the lead did not create, and for an empty answer", () => {
    const { lead, slice } = leadWithSlice();
    const other = createTask(db, "someone else's", work, "investigator").id;
    const builder = createTask(db, "decide", work, "designer", undefined, "backlog").id;
    sliceAsks(lead, slice);
    wake(lead);
    expect(() => answerTaskForLead(db, builder, slice, "x")).toThrow(NotLeadError);
    expect(() => answerTaskForLead(db, other, slice, "x")).toThrow("answer_task is only for a lead task, and this task is not one.");
    expect(() => answerTaskForLead(db, lead, other, "x")).toThrow(NotYourSliceError);
    expect(() => answerTaskForLead(db, lead, 999, "x")).toThrow("task 999 was not created by this task");
    expect(() => answerTaskForLead(db, lead, slice, "  ")).toThrow("The answer is empty.");
    expect(getTask(db, slice).state).toBe("attention");
    expect(listAsksForTask(db, slice)[0]!.answer).toBeNull();
  });

  it("is refused when the slice has no ask waiting, never having asked", () => {
    const { lead, slice } = leadWithSlice();
    expect(() => answerTaskForLead(db, lead, slice, "x")).toThrow(NoSliceAskError);
    expect(() => answerTaskForLead(db, lead, slice, "x")).toThrow(`default#${slice} is in backlog and has no ask waiting. Nothing was changed.`);
  });
});

describe("pass_to_developer", () => {
  it("puts the ask in the developer's queue with the lead's recommendation, and the lead may wait again", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice, "plan", "The plan adds a table.");
    wake(lead);
    const passed = passToDeveloper(db, lead, slice, " Approve: the table is small. Not answered: the contract did not foresee a schema step. ");
    expect(passed).toMatchObject({
      taskId: slice,
      kind: "plan",
      question: "The plan adds a table.",
      recommendation: "Approve: the table is small. Not answered: the contract did not foresee a schema step.",
      passedBy: { id: lead, project: "default" },
    });
    expect(passed.passedAt).toMatch(/^\d{4}-/);
    expect(waitsForLead(db, slice)).toBeUndefined();
    expect(listOpenAsks(db)).toMatchObject([{ taskId: slice, recommendation: passed.recommendation, passedBy: { id: lead, project: "default" } }]);
    expect(listConversation(db, slice)[0]).toMatchObject({ kind: "question", recommendation: passed.recommendation, passedAt: passed.passedAt });
    askDeveloper(db, lead, "waiting", "waiting");
    expect(counts()).toEqual({ attention: 1, leading: 1 });
    // Passed on, it is the developer's: the lead can neither answer it nor pass it on again.
    wakeNothing(lead);
  });
  function wakeNothing(lead: number): void {
    expect(leadsToWake(db)).toEqual([]);
    expect(leadWaits(db, lead)).toBe(true);
  }

  it("is refused for a caller that is not a lead, a task the lead did not create, an empty recommendation and an ask already passed on", () => {
    const { lead, slice } = leadWithSlice();
    const other = createTask(db, "someone else's", work, "investigator").id;
    sliceAsks(lead, slice);
    wake(lead);
    expect(() => passToDeveloper(db, other, slice, "x")).toThrow(NotLeadError);
    expect(() => passToDeveloper(db, lead, other, "x")).toThrow(NotYourSliceError);
    expect(() => passToDeveloper(db, lead, slice, " ")).toThrow(EmptyRecommendationError);
    expect(queue()).toEqual([]);
    passToDeveloper(db, lead, slice, "yours");
    expect(() => passToDeveloper(db, lead, slice, "again")).toThrow(AskPassedOnError);
    expect(() => answerTaskForLead(db, lead, slice, "after all")).toThrow(`you already passed ask ${slice}-1 of default#${slice} on to the developer`);
    expect(listOpenAsks(db)[0]!.recommendation).toBe("yours");
  });
});

describe("a lead that would wait", () => {
  it("is refused while an ask it was told of is neither answered nor passed on, and names it", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice);
    wake(lead);
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow(SlicesUnansweredError);
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow(`default#${slice} (ask ${slice}-1)`);
    expect(getTask(db, lead).state).toBe("doing");
    passToDeveloper(db, lead, slice, "yours");
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
  });

  it("is not refused for an ask it has not been told of yet: it is woken with it at once", () => {
    const { lead, slice } = leadWithSlice();
    readyTask(db, slice);
    doing(slice);
    askDeveloper(db, slice, "asked while the lead works");
    askDeveloper(db, lead, "waiting", "waiting");
    expect(leadsToWake(db)).toEqual([lead]);
  });
});

describe("the developer's own answer to a slice with its lead", () => {
  it("is accepted, the lead's later answer is refused, and the lead is told at its next wake, which it does not cause", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice);
    wake(lead);
    expect(tellTask(db, slice, "Tabs.")).toMatchObject({ outcome: "answered", task: { state: "ready" } });
    expect(listAsksForTask(db, slice)[0]).toMatchObject({ answer: "Tabs.", answeredBy: null });
    expect(() => answerTaskForLead(db, lead, slice, "Spaces.")).toThrow(
      `default#${slice} is ready and has no ask waiting: its ask ${slice}-1 was answered meanwhile, by the developer or by Switch itself.`,
    );
    expect(() => passToDeveloper(db, lead, slice, "x")).toThrow(NoSliceAskError);
    // Nothing is left with the lead, so it may wait; the answer alone does not wake it.
    askDeveloper(db, lead, "waiting", "waiting");
    expect(leadsToWake(db)).toEqual([]);
    // The slice asks again: the lead is told of the answer first, then of the ask.
    doing(slice);
    askDeveloper(db, slice, "And the width?");
    const events = wake(lead);
    expect(events.map((e) => [e.kind, e.ask.label, e.answer])).toEqual([["answered", `${slice}-1`, "Tabs."], ["asked", `${slice}-2`, null]]);
    const text = listAsksForTask(db, lead).at(-1)!.answer!;
    expect(text).toContain(`The developer answered ask ${slice}-1 (question) of default#${slice} (Add a tag) themselves.`);
    expect(text).toContain("The developer's answer:\nTabs.");
  });

  it("before the lead was told of the ask is told with it: there is nothing to answer", () => {
    const { lead, slice } = leadWithSlice();
    readyTask(db, slice);
    doing(slice);
    askDeveloper(db, slice, "Tabs or spaces?");
    tellTask(db, slice, "Tabs.");
    doing(slice);
    askDeveloper(db, lead, "waiting", "waiting");
    const events = wake(lead);
    expect(events.map((e) => [e.kind, e.answer])).toEqual([["asked", "Tabs."], ["answered", "Tabs."]]);
    expect(listAsksForTask(db, lead)[0]!.answer).toContain("It was answered meanwhile by the developer, so there is nothing to answer");
    // Nothing is left unanswered: the lead may wait again.
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
  });

  it("to an ask the lead passed on is told to the lead too", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice);
    wake(lead);
    passToDeveloper(db, lead, slice, "yours");
    askDeveloper(db, lead, "waiting", "waiting");
    tellTask(db, slice, "Tabs.");
    doing(slice);
    handsBack(slice);
    askDeveloper(db, slice, "done", "handback");
    expect(listAsksForTask(db, lead).length).toBe(2);
    wake(lead);
    expect(listAsksForTask(db, lead)[1]!.answer).toContain(`The developer answered ask ${slice}-1 (question) of default#${slice} (Add a tag) themselves, which you had passed on.`);
  });
});

describe("Switch's own answer to a slice with its lead (the CI nudge)", () => {
  it("answers it whoever it waits for; the lead is told it was answered meanwhile, and its tool is refused", () => {
    const { lead, slice } = leadWithSlice("builder");
    readyTask(db, slice);
    doing(slice);
    const pr = registerPullRequest(db, slice, "https://github.com/o/r/pull/1").pullRequest;
    handsBack(slice);
    askDeveloper(db, slice, "done", "handback");
    expect(waitsForLead(db, slice)).toBeDefined();
    expect(nudgeForFailedChecks(db, pr.id, "a".repeat(40), () => `${AUTOMATIC_ANSWER_START} CI failed.`)).toMatchObject({ nudged: true });
    expect(getTask(db, slice).state).toBe("ready");
    doing(slice);
    askDeveloper(db, lead, "waiting", "waiting");
    wake(lead);
    expect(listAsksForTask(db, lead)[0]!.answer).toContain("It was answered meanwhile by Switch itself, so there is nothing to answer");
    expect(() => answerTaskForLead(db, lead, slice, "x")).toThrow(NoSliceAskError);
  });
});

describe("the notes of a lead", () => {
  it("are allowed while it answers, one per answer", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice);
    wake(lead);
    answerTaskForLead(db, lead, slice, "Spaces.");
    addNote(db, lead, `Answered default#${slice}: spaces (Brief, Decisions, line 2).`);
    expect(listConversation(db, lead).filter((m) => m.kind === "note").map((m) => m.body)).toEqual([
      `Answered default#${slice}: spaces (Brief, Decisions, line 2).`,
    ]);
  });
});

describe("where the time went (stats)", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-12-06T10:00:00.000Z") + minutes * 60_000).toISOString();
  const stamp = (table: string, id: number, column: string, minutes: number) =>
    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(at(minutes), id);

  it("counts a lead's waiting asks nowhere, an ask a lead answered apart, and a passed-on ask from when it was passed", () => {
    const { lead, slice } = leadWithSlice();
    sliceAsks(lead, slice); // lead's waiting ask, slice's first ask
    wake(lead);
    answerTaskForLead(db, lead, slice, "Spaces.");
    askDeveloper(db, lead, "waiting", "waiting");
    doing(slice);
    handsBack(slice);
    askDeveloper(db, slice, "done", "handback");
    wake(lead);
    passToDeveloper(db, lead, slice, "checked");
    askDeveloper(db, lead, "waiting", "waiting"); // never answered: the lead is closed while it waits
    tellTask(db, slice, "merged");
    closeTask(db, slice, "done");
    closeTask(db, lead, "done");

    // The slice: created 0, started 0, first ask 10 to 20 (the lead's), hand-back at 30, passed on at 50, answered at 60, closed at 60.
    const [first, firstAnswer, handback, handbackAnswer] = listConversation(db, slice).filter((m) => m.kind !== "system");
    for (const id of [lead, slice]) {
      stamp("tasks", id, "created_at", 0);
      stamp("tasks", id, "started_at", 0);
      stamp("tasks", id, "state_since", 60);
    }
    stamp("messages", first!.id, "created_at", 10);
    stamp("messages", firstAnswer!.id, "created_at", 20);
    stamp("messages", handback!.id, "created_at", 30);
    db.exec("DROP TRIGGER messages_passed_once"); // the test moves the time it was passed on
    stamp("messages", handback!.id, "passed_at", 50);
    stamp("messages", handbackAnswer!.id, "created_at", 60);

    const stats = flowStats(db, { isAutomatic: isAutomaticAnswer, now: new Date(at(61)) });
    expect(stats.byLead).toBe(1);
    expect(stats.automatic).toBe(0);
    expect(stats.byKind).toEqual([{ kind: "handback", asks: 1, waitMs: 10 * 60_000, medianMs: 10 * 60_000 }]);
    const times = Object.fromEntries(stats.tasks.map((t) => [t.id, t]));
    expect(times[slice]).toMatchObject({ waitingMs: 10 * 60_000, agentMs: 50 * 60_000, asks: 1 });
    // The lead waited on nobody: its waiting asks, answered by Switch or never, are not the developer's.
    expect(times[lead]).toMatchObject({ waitingMs: 0, asks: 0 });
  });
});

describe("the schema step", () => {
  it("rebuilds messages keeping every row and id, with its indexes and triggers, and lets a waiting ask in", () => {
    // A store of the version before, with a conversation in it: questions answered and open, context, a note, a sighting.
    const one = createTask(db, "one", work, "investigator").id;
    const two = createTask(db, "two", work, "investigator").id;
    doing(one);
    askDeveloper(db, one, "first?", "plan");
    tellTask(db, one, "yes");
    doing(one);
    tellTask(db, one, "now!", { now: true });
    addNote(db, one, "a note");
    askDeveloper(db, one, "open?", "question", [{ title: "Which", options: [{ label: "a" }, { label: "b" }] }]);
    db.prepare("INSERT INTO messages (task_id, kind, body, seen_by) VALUES (?, 'note', 'seen again', ?)").run(two, one);
    // The newest message is deleted: its id must not be given again after the rebuild.
    const last = db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', 'gone') RETURNING id").get(two) as { id: number };
    db.prepare("DELETE FROM messages WHERE id = ?").run(last.id);
    db.exec(BEFORE_LEAD);
    const columns = "id, task_id, kind, body, created_at, answers, delivered_at, ask_kind, decisions, urgent, resumes, seen_by";
    const before = db.prepare(`SELECT ${columns} FROM messages ORDER BY id`).all();
    expect(before.length).toBe(6);
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 36 });
    expect(readdirSync(join(home, "backups")).length).toBe(1);
    expect(db.prepare(`SELECT ${columns} FROM messages ORDER BY id`).all()).toEqual(before);
    expect(db.prepare("SELECT count(*) AS n FROM messages WHERE passed_at IS NOT NULL OR recommendation IS NOT NULL OR answered_by IS NOT NULL").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM lead_events").get()).toEqual({ n: 0 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    // Ids are never reused.
    const next = db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'note', 'new') RETURNING id").get(two) as { id: number };
    expect(next.id).toBe(last.id + 1);
    const names = (type: string) =>
      (db.prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'messages' AND type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type) as { name: string }[]).map((r) => r.name);
    expect(names("index")).toEqual(["messages_one_answer", "messages_task"]);
    expect(names("trigger")).toEqual(["messages_answer_own_question", "messages_fixed", "messages_one_open_question", "messages_passed_once"]);
    // The rules still hold: one open question per task, a fixed kind, an answer of its own task; and a waiting ask is let in.
    expect(() => db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'question', 'second open')").run(one)).toThrow("at most one open question");
    expect(() => db.prepare("UPDATE messages SET ask_kind = 'handback' WHERE task_id = ? AND kind = 'question'").run(one)).toThrow("a message keeps its task, kind and question");
    expect(() => db.prepare("INSERT INTO messages (task_id, kind, body, ask_kind) VALUES (?, 'question', 'w', 'waiting')").run(two)).not.toThrow();
    expect(() => db.prepare("INSERT INTO messages (task_id, kind, body, ask_kind) VALUES (?, 'question', 'w', 'nonsense')").run(createTask(db, "three", work, "investigator").id)).toThrow("CHECK");
    expect(listOpenAsks(db).map((a) => [a.taskId, a.question, a.decisions.length])).toEqual([[one, "open?", 1]]);
  });
});

// M3 (task 138): the lead follows merges, failures, closes and drops to the end.
describe("a lead follows its slices to the end", () => {
  /** A lead at work with two slices, the second depending on the first, the first Ready. */
  function leadWithTwo(): { lead: number; first: number; second: number } {
    const lead = createTask(db, "lead the tags", work, "lead").id;
    doing(lead);
    const first = createTaskForAgent(db, lead, { title: "First", description: "contract 1", type: "builder" }).id;
    const second = createTaskForAgent(db, lead, { title: "Second", description: "contract 2", type: "investigator", dependsOn: [first] }).id;
    readyTaskForAgent(db, lead, first);
    return { lead, first, second };
  }
  /**
   * A slice of the waiting lead opens a pull request and hands back; the lead is woken with
   * it and passes it on; the developer approves it, it is merged and the daemon closes it.
   */
  function merges(lead: number, slice: number, url = "https://github.com/o/r/pull/1"): void {
    if (getTask(db, slice).state === "ready") doing(slice);
    const pr = registerPullRequest(db, slice, url).pullRequest;
    askDeveloper(db, slice, "done", "handback");
    expect(wake(lead).map((e) => e.kind)).toEqual(["asked"]);
    passToDeveloper(db, lead, slice, "every criterion is met");
    askDeveloper(db, lead, "waiting", "waiting");
    recordPullRequestStatus(db, pr.id, { state: "open", head: "a".repeat(40), base: "main" });
    approvePullRequest(db, slice);
    recordPullRequestStatus(db, pr.id, { state: "merged", head: "a".repeat(40), base: "main" });
    for (const { taskId } of tasksClosableByMerge(db)) closeTask(db, taskId, "done", { merged: true });
  }

  it("is woken by a merge, told the pull request; the slice it unblocks stays in the Backlog until the lead releases it", () => {
    const { lead, first, second } = leadWithTwo();
    askDeveloper(db, lead, "waiting for #2", "waiting");
    merges(lead, first);
    expect(getTask(db, first).state).toBe("done");
    // The approved slice's hand-back was never the lead's: it woke nobody before the merge.
    expect(leadsToWake(db)).toEqual([lead]);
    expect(getTask(db, second).state).toBe("backlog");
    const events = wake(lead);
    expect(events.map((e) => [e.kind, e.slice.id, e.merged])).toEqual([["merged", first, ["https://github.com/o/r/pull/1"]]]);
    expect(leadWakeAnswer(events)).toContain(`default#${first} (First) was merged (https://github.com/o/r/pull/1) and is Done.`);
    expect(getTask(db, second).state).toBe("backlog");
    // It may not wait past it…
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow(SlicesLeftWaitingError);
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow(`default#${first} merged, and a slice that depends on it is unblocked but not released`);
    // …until it releases the slice it unblocked.
    readyTaskForAgent(db, lead, second);
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
  });

  it("asks the developer for a revision that changes what was agreed, and may then wait without releasing", () => {
    const { lead, first, second } = leadWithTwo();
    askDeveloper(db, lead, "waiting", "waiting");
    merges(lead, first);
    wake(lead);
    askDeveloper(db, lead, "The merge changes criterion 2 of the second slice: approve?", "plan");
    expect(queue()).toEqual([lead]);
    tellTask(db, lead, "Hold it for now.");
    doing(lead);
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
    expect(getTask(db, second).state).toBe("backlog");
  });

  it("is woken by a slice that failed, must report it, and is not refused once the slice was retried", () => {
    const { lead, first } = leadWithTwo();
    askDeveloper(db, lead, "waiting", "waiting");
    doing(first);
    failTask(db, first, "the agent crashed");
    expect(leadsToWake(db)).toEqual([lead]);
    const events = wake(lead);
    expect(events.map((e) => e.kind)).toEqual(["failed"]);
    expect(leadWakeAnswer(events)).toContain(`default#${first} (First) failed: the agent crashed.`);
    expect(leadWakeAnswer(events)).toContain("Do not retry it");
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow("failed and is still Failed");
    // One ask on the lead's own task reports it; the slice is not retried.
    askDeveloper(db, lead, `default#${first} failed: the agent crashed. Retry it?`);
    expect(queue()).toEqual([lead]);
    expect(getTask(db, first).state).toBe("failed");
    tellTask(db, lead, "I retried it.");
    retryTask(db, first);
    doing(lead);
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
  });

  it("is woken when the developer closes a slice as Done or drops one, and must ask about the slices left on a drop", () => {
    const { lead, first, second } = leadWithTwo();
    askDeveloper(db, lead, "waiting", "waiting");
    closeTask(db, first, "dropped");
    let events = wake(lead);
    expect(events.map((e) => e.kind)).toEqual(["dropped"]);
    expect(leadWakeAnswer(events)).toContain(`The developer dropped default#${first} (First).`);
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow("dropped, and a slice still in the Backlog depends on it");
    askDeveloper(db, lead, "The first slice was dropped: drop the second too?");
    tellTask(db, lead, "No: make it depend on nothing.");
    doing(lead);
    askDeveloper(db, lead, "waiting", "waiting");
    closeTask(db, second, "done");
    events = wake(lead);
    expect(events.map((e) => e.kind)).toEqual(["closed"]);
    expect(leadWakeAnswer(events)).toContain(`The developer closed default#${second} (Second) as Done, with no pull request merged.`);
  });

  it("keeps an event that happens while it cannot be woken, and is told it when it next waits", () => {
    const { lead, first } = leadWithTwo();
    doing(first);
    failTask(db, first, "crashed");
    // The lead is at work: nothing wakes it, the event waits.
    expect(leadsToWake(db)).toEqual([]);
    expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    askDeveloper(db, lead, "waiting", "waiting");
    expect(leadsToWake(db)).toEqual([lead]);
    expect(wake(lead).map((e) => e.kind)).toEqual(["failed"]);
  });

  it("records nothing for a closed lead", () => {
    const { lead, first } = leadWithTwo();
    askDeveloper(db, lead, "waiting", "waiting");
    closeTask(db, lead, "done");
    closeTask(db, first, "dropped");
    expect(db.prepare("SELECT count(*) AS n FROM lead_events").get()).toEqual({ n: 0 });
  });

  it("does not get the hand-back of an approved slice (the merge queue's resolution), while its own question keeps its slices' asks", () => {
    // Rule 1 and rule 2 of 6 Dec 2026, together.
    const { lead, first } = leadWithTwo();
    const second = createTaskForAgent(db, lead, { title: "Third", description: "contract 3", type: "investigator" }).id;
    readyTaskForAgent(db, lead, second);
    doing(first);
    const pr = registerPullRequest(db, first, "https://github.com/o/r/pull/1").pullRequest;
    askDeveloper(db, first, "done", "handback");
    recordPullRequestStatus(db, pr.id, { state: "open", head: "a".repeat(40), base: "main" });
    // The lead asks the developer a question of its own: the slice's hand-back stays with it.
    askDeveloper(db, lead, "Which colour?");
    expect(queue()).toEqual([lead]);
    expect(waitsForLead(db, first)).toEqual({ id: lead, project: "default" });
    // The developer approves the slice from its page; Switch sends it to resolve a conflict.
    approvePullRequest(db, first);
    expect(waitsForLead(db, first)).toBeUndefined();
    expect(askResolution(db, pr.id, "a".repeat(40), `${AUTOMATIC_ANSWER_START} resolve the conflict`)).toMatchObject({ asked: true });
    doing(first);
    const before = db.prepare("SELECT count(*) AS n FROM lead_events WHERE slice_id = ?").get(first);
    askDeveloper(db, first, "resolved", "handback");
    // It hands back again: no event, not with its lead, and the approval stays.
    expect(db.prepare("SELECT count(*) AS n FROM lead_events WHERE slice_id = ?").get(first)).toEqual(before);
    expect(waitsForLead(db, first)).toBeUndefined();
    expect(listPullRequests(db, first)[0]!.approvedHead).toBe("a".repeat(40));
    // Meanwhile the other slice asks: with the lead, not in the developer's queue.
    doing(second);
    askDeveloper(db, second, "Tabs or spaces?");
    expect(queue()).toEqual([lead]);
    expect(counts()).toMatchObject({ "with lead": 1, approved: 1 });
    // The lead is answered and waits: it is told the other slice's ask, and the first's first
    // hand-back only as answered meanwhile; never the hand-back after the resolution.
    tellTask(db, lead, "blue");
    doing(lead);
    askDeveloper(db, lead, "waiting", "waiting");
    const told = wake(lead);
    const text = leadWakeAnswer(told);
    expect(told.filter((e) => e.slice.id === second).map((e) => e.kind)).toEqual(["asked"]);
    expect(text).toContain("Tabs or spaces?");
    expect(text).not.toContain("resolved");
    expect(text).toContain("It was answered meanwhile by Switch itself, so there is nothing to answer");
  });

  it("hands back once every slice is Done, its Brief passing the check", () => {
    const { lead, first, second } = leadWithTwo();
    askDeveloper(db, lead, "waiting", "waiting");
    merges(lead, first);
    wake(lead);
    readyTaskForAgent(db, lead, second);
    askDeveloper(db, lead, "waiting", "waiting");
    doing(second);
    writeAgentDoc(db, second, "task", "Findings", "found");
    askDeveloper(db, second, "here", "handback");
    wake(lead);
    passToDeveloper(db, lead, second, "criteria met");
    askDeveloper(db, lead, "waiting", "waiting");
    closeTask(db, second, "done");
    wake(lead);
    expect(() => askDeveloper(db, lead, "Built: both slices.", "handback")).toThrow();
    writeAgentDoc(db, lead, "task", "Brief", "the brief");
    expect(askDeveloper(db, lead, "Built: both slices.", "handback").kind).toBe("handback");
    expect(queue()).toEqual([lead]);
  });
});
