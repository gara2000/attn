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
  backlogTask,
  claimNextReadyTask,
  closeTask,
  countOpenTasks,
  createTask,
  createTaskForAgent,
  editTask,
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
  recordConversationSize,
  leadRenewal,
  recordRenewal,
  recordRenewalFailure,
  setSetting,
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
  COLD_WAKE_MS,
  hasInFlight,
  MAX_LAST_ANSWER,
  leadStats,
  type AskKind,
  type LeadEvent,
} from "../src/core/index.js";
import { FRESH_SESSION_START, freshSessionLine, freshSessionParagraph, freshWakePrompt, isFreshWake, AUTOMATIC_ANSWER_START, RENEWAL_INSTRUCTIONS, conversationLimitLine, conversationLimitParagraph, isAutomaticAnswer, leadAnswerPrompt, leadWakeAnswer, renewalFailedLine, renewedLine, renewedParagraph } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_CONVERSATION_SIZE, BEFORE_LEAD } from "./asks.js";

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-lead-"));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]); // a builder slice, which registers a pull request, needs a repository
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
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
    const other = createTaskForAgent(db, lead, { title: "Other", description: "another", type: "investigator" }).id;
    askDeveloper(db, lead, "waiting", "waiting");
    readyTask(db, slice);
    doing(slice);
    const pr = registerPullRequest(db, slice, "https://github.com/o/r/pull/1").pullRequest;
    handsBack(slice);
    askDeveloper(db, slice, "done", "handback");
    recordPullRequestStatus(db, pr.id, { state: "open", head: "a".repeat(40), base: "main" });
    approvePullRequest(db, slice);
    expect(waitsForLead(db, slice)).toBeUndefined();
    // D5 of business#195: an ask whose task waits to merge does not wake the lead; it is told with the next event.
    expect(leadsToWake(db)).toEqual([]);
    readyTask(db, other);
    doing(other);
    askDeveloper(db, other, "Tabs or spaces?");
    const [event, asked] = wake(lead);
    expect(asked!.slice.id).toBe(other);
    passToDeveloper(db, lead, other, "yours");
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
      `default#${slice} is ready and has no ask waiting: its ask ${slice}-1 was answered meanwhile, by the developer or by sameboard itself.`,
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

  it("before the lead was told of the ask does not wake it, and is told with the next ask: there is nothing to answer", () => {
    const { lead, slice } = leadWithSlice();
    readyTask(db, slice);
    doing(slice);
    askDeveloper(db, slice, "Tabs or spaces?");
    tellTask(db, slice, "Tabs.");
    doing(slice);
    askDeveloper(db, lead, "waiting", "waiting");
    // D5 of business#195: an ask answered meanwhile needs nothing from the lead.
    expect(leadsToWake(db)).toEqual([]);
    expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    askDeveloper(db, slice, "And the width?");
    const events = wake(lead);
    expect(events.map((e) => [e.kind, e.answer])).toEqual([["asked", "Tabs."], ["answered", "Tabs."], ["asked", null]]);
    expect(listAsksForTask(db, lead)[0]!.answer).toContain("It was answered meanwhile by the developer, so there is nothing to answer");
    // Only the new ask is left to answer: once passed on, the lead may wait again.
    passToDeveloper(db, lead, slice, "yours");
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
  it("answers it whoever it waits for; the lead, not woken by it, is told it was answered meanwhile at its next wake, and its tool is refused", () => {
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
    // D5 of business#195: answered by sameboard, it needs nothing from the lead and does not wake it.
    expect(leadsToWake(db)).toEqual([]);
    expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    handsBack(slice);
    askDeveloper(db, slice, "fixed", "handback");
    expect(wake(lead).map((e) => [e.kind, e.ask!.question])).toEqual([["asked", "done"], ["asked", "fixed"]]);
    expect(listAsksForTask(db, lead)[0]!.answer).toContain("It was answered meanwhile by sameboard itself, so there is nothing to answer");
    tellTask(db, slice, "Fine.");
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
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 56 });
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

  // Task 481: a slice the lead released and the developer put back to the Backlog is the developer's move, not one left undone.
  it("may wait once the slice it released after a merge was put back to the Backlog by the developer", () => {
    const { lead, first, second } = leadWithTwo();
    askDeveloper(db, lead, "waiting for #2", "waiting");
    merges(lead, first);
    wake(lead);
    readyTaskForAgent(db, lead, second);
    backlogTask(db, second);
    expect(getTask(db, second).state).toBe("backlog");
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
  });

  it("is still refused for a slice put back to the Backlog before it was told of the merge", () => {
    const { lead, first, second } = leadWithTwo();
    askDeveloper(db, lead, "waiting for #2", "waiting");
    readyTaskForAgent(db, lead, second);
    backlogTask(db, second);
    merges(lead, first);
    wake(lead);
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow(SlicesLeftWaitingError);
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
    expect(text).toContain("It was answered meanwhile by sameboard itself, so there is nothing to answer");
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

// D5 of business#195 (task 220): only events a lead must act on wake it, judged on each poll.
describe("what wakes a lead", () => {
  /** A waiting lead with three slices in the Backlog: A, B, and C depending on A. */
  function leadWithThree(): { lead: number; a: number; b: number; c: number } {
    const lead = createTask(db, "lead the tags", work, "lead").id;
    doing(lead);
    const a = createTaskForAgent(db, lead, { title: "A", description: "contract A", type: "builder" }).id;
    const b = createTaskForAgent(db, lead, { title: "B", description: "contract B", type: "builder" }).id;
    const c = createTaskForAgent(db, lead, { title: "C", description: "contract C", type: "investigator", dependsOn: [a] }).id;
    askDeveloper(db, lead, "waiting", "waiting");
    return { lead, a, b, c };
  }
  /** Task `id`, still in the Backlog or Ready, is made Ready and claimed: the one Ready task there is. */
  function start(id: number): void {
    if (getTask(db, id).state === "backlog") readyTask(db, id);
    doing(id);
  }
  /** Task `id` is claimed, opens a pull request, and it is approved and merged: the daemon closes it Done. */
  function merged(id: number, n: number): void {
    start(id);
    const pr = registerPullRequest(db, id, `https://github.com/o/r/pull/${n}`).pullRequest;
    recordPullRequestStatus(db, pr.id, { state: "open", head: "a".repeat(40), base: "main" });
    askDeveloper(db, id, "done", "handback");
    approvePullRequest(db, id);
    recordPullRequestStatus(db, pr.id, { state: "merged", head: "a".repeat(40), base: "main" });
    for (const { taskId } of tasksClosableByMerge(db)) closeTask(db, taskId, "done", { merged: true });
    expect(getTask(db, id).state).toBe("done");
  }
  const kinds = (events: LeadEvent[]) => events.map((e) => [e.kind, e.slice.id]);

  describe("wakes it", () => {
    it("for a slice's ask open and with it", () => {
      const { lead, b } = leadWithThree();
      start(b);
      askDeveloper(db, b, "Tabs or spaces?");
      expect(leadsToWake(db)).toEqual([lead]);
      expect(kinds(wake(lead))).toEqual([["asked", b]]);
    });

    it("for a merge that leaves a Backlog slice with every dependency Done", () => {
      const { lead, a, c } = leadWithThree();
      merged(a, 1);
      expect(getTask(db, c).state).toBe("backlog");
      expect(leadsToWake(db)).toEqual([lead]);
      // The hand-back, approved before the poll, did not wake it: it is told first.
      expect(kinds(wake(lead))).toEqual([["asked", a], ["merged", a]]);
    });

    it("for a close as Done that leaves a Backlog slice with every dependency Done", () => {
      const { lead, a } = leadWithThree();
      closeTask(db, a, "done");
      expect(leadsToWake(db)).toEqual([lead]);
      expect(kinds(wake(lead))).toEqual([["closed", a]]);
    });

    it("for a merge, a close or a drop of its last open slice", () => {
      for (const end of ["merged", "closed", "dropped"] as const) {
        const lead = createTask(db, `lead ${end}`, work, "lead").id;
        doing(lead);
        const only = createTaskForAgent(db, lead, { title: "Only", description: "contract", type: "builder" }).id;
        askDeveloper(db, lead, "waiting", "waiting");
        if (end === "merged") merged(only, 9);
        else closeTask(db, only, end === "closed" ? "done" : "dropped");
        expect(leadsToWake(db)).toEqual([lead]);
        expect(kinds(wake(lead))).toEqual(end === "merged" ? [["asked", only], [end, only]] : [[end, only]]);
        askDeveloper(db, lead, "waiting", "waiting");
        closeTask(db, lead, "done");
      }
    });

    it("for a failure still Failed", () => {
      const { lead, b } = leadWithThree();
      start(b);
      failTask(db, b, "crashed");
      expect(leadsToWake(db)).toEqual([lead]);
      expect(kinds(wake(lead))).toEqual([["failed", b]]);
    });

    it("for a drop a Backlog slice depends on", () => {
      const { lead, a } = leadWithThree();
      closeTask(db, a, "dropped");
      expect(leadsToWake(db)).toEqual([lead]);
      expect(kinds(wake(lead))).toEqual([["dropped", a]]);
    });
  });

  describe("does not wake it", () => {
    it("for an ask the developer answered before the poll", () => {
      const { lead, b } = leadWithThree();
      start(b);
      askDeveloper(db, b, "Tabs or spaces?");
      tellTask(db, b, "Tabs.");
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    });

    it("for an ask sameboard answered itself (the CI nudge)", () => {
      const { lead, a } = leadWithThree();
      start(a);
      const pr = registerPullRequest(db, a, "https://github.com/o/r/pull/1").pullRequest;
      askDeveloper(db, a, "done", "handback");
      nudgeForFailedChecks(db, pr.id, "a".repeat(40), () => `${AUTOMATIC_ANSWER_START} CI failed.`);
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    });

    it("for an ask whose task waits to merge", () => {
      const { lead, a } = leadWithThree();
      start(a);
      const pr = registerPullRequest(db, a, "https://github.com/o/r/pull/1").pullRequest;
      recordPullRequestStatus(db, pr.id, { state: "open", head: "a".repeat(40), base: "main" });
      askDeveloper(db, a, "done", "handback");
      approvePullRequest(db, a);
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    });

    it("for a failure retried before the poll", () => {
      const { lead, b } = leadWithThree();
      start(b);
      failTask(db, b, "crashed");
      retryTask(db, b);
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    });

    it("for a merge or a close that unblocks nothing while other slices are open", () => {
      const { lead, b } = leadWithThree();
      merged(b, 2);
      expect(leadsToWake(db)).toEqual([]);
      const { lead: other, b: otherB } = leadWithThree();
      closeTask(db, otherB, "done");
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
      expect(wakeLead(db, other, leadWakeAnswer)).toBeUndefined();
    });

    it("for a drop nothing depends on while other slices are open", () => {
      const { lead, b } = leadWithThree();
      closeTask(db, b, "dropped");
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    });
  });

  it("judges on each poll: a merge that unblocked nothing wakes it once a Backlog slice is made to depend on it", () => {
    const { lead, b, c } = leadWithThree();
    merged(b, 2);
    expect(leadsToWake(db)).toEqual([]);
    editTask(db, c, { dependsOn: [b] });
    expect(leadsToWake(db)).toEqual([lead]);
    expect(kinds(wake(lead))).toEqual([["asked", b], ["merged", b]]);
  });

  it("tells what did not wake it with the next event that does, in the order it happened, and once", () => {
    const { lead, a, b, c } = leadWithThree();
    const d = createTaskForAgent(db, lead, { title: "D", description: "contract D", type: "investigator" }).id;
    start(b);
    failTask(db, b, "crashed");
    retryTask(db, b);
    closeTask(db, d, "dropped");
    start(b);
    askDeveloper(db, b, "Tabs or spaces?");
    tellTask(db, b, "Tabs.");
    doing(b);
    expect(leadsToWake(db)).toEqual([]);
    // A's merge leaves C releasable: the lead is woken with everything, in order.
    merged(a, 1);
    expect(leadsToWake(db)).toEqual([lead]);
    const events = wake(lead);
    expect(kinds(events)).toEqual([["failed", b], ["dropped", d], ["asked", b], ["answered", b], ["asked", a], ["merged", a]]);
    const text = listAsksForTask(db, lead).at(-1)!.answer!;
    expect(text).toContain("Event 1 of 6.");
    expect(text.indexOf(`default#${b} (B) failed`)).toBeLessThan(text.indexOf(`default#${a} (A) was merged`));
    // Told once: nothing is left untold, and the lead (at work) is not woken again.
    expect(db.prepare("SELECT count(*) AS n FROM lead_events WHERE lead_id = ? AND told_at IS NULL").get(lead)).toEqual({ n: 0 });
    readyTaskForAgent(db, lead, c);
    askDeveloper(db, lead, "waiting", "waiting");
    expect(leadsToWake(db)).toEqual([]);
  });

  it("leaves the refusal of a waiting ask, and the developer's answer to it, as before", () => {
    const { lead, b } = leadWithThree();
    start(b);
    failTask(db, b, "crashed");
    wake(lead);
    expect(() => askDeveloper(db, lead, "waiting", "waiting")).toThrow("failed and is still Failed");
    askDeveloper(db, lead, "B failed: retry it?");
    tellTask(db, lead, "Leave it.");
    doing(lead);
    expect(askDeveloper(db, lead, "waiting", "waiting").kind).toBe("waiting");
    tellTask(db, lead, "Look at B again.");
    expect(getTask(db, lead).state).toBe("ready");
    expect(listAsksForTask(db, lead).at(-1)!.answer).toBe("Look at B again.");
  });
});

describe("a lead's conversation at its limit (task 223)", () => {
  const sizeOf = (id: number) =>
    db.prepare("SELECT conversation_tokens AS tokens, limit_told_at AS told FROM tasks WHERE id = ?").get(id) as { tokens: number | null; told: string | null };
  /** The lead's last automatic answer, and the system lines of its conversation. */
  const lastAnswer = (lead: number) => listAsksForTask(db, lead).at(-1)!.answer!;
  const systemLines = (lead: number) => listConversation(db, lead).filter((m) => m.kind === "system").map((m) => m.body);
  /** The lead waits and a slice asks; it is woken: what it was told. */
  function wokenWith(lead: number, slice: number, question = "Tabs or spaces?"): ReturnType<typeof wakeLead> {
    sliceAsks(lead, slice, "question", question);
    const woken = wakeLead(db, lead, leadWakeAnswer, conversationLimitLine);
    expect(woken).toBeDefined();
    doing(lead);
    answerTaskForLead(db, lead, slice, "Tabs.");
    return woken;
  }

  it("keeps the size of a lead only, the last one given", () => {
    const { lead, slice } = leadWithSlice();
    recordConversationSize(db, lead, 120_000);
    recordConversationSize(db, lead, 130_500);
    recordConversationSize(db, slice, 99_000);
    expect(sizeOf(lead)).toEqual({ tokens: 130_500, told: null });
    expect(sizeOf(slice)).toEqual({ tokens: null, told: null });
  });

  it("under the limit, or with no size, the answer is the same as before, and nothing is stamped", () => {
    const { lead, slice } = leadWithSlice();
    const first = wokenWith(lead, slice);
    expect(first!.limit).toBeUndefined();
    expect(lastAnswer(lead)).toBe(leadWakeAnswer(first!.events).trim());
    recordConversationSize(db, lead, 300_000); // the default limit, not over it
    const second = wokenWith(lead, slice, "Again?");
    expect(second!.limit).toBeUndefined();
    expect(lastAnswer(lead)).toBe(leadWakeAnswer(second!.events).trim());
    expect(sizeOf(lead).told).toBeNull();
    expect(systemLines(lead).some((l) => l.includes("lead.conversation-limit"))).toBe(false);
  });

  it("over the limit, the wake carries the paragraph after the events and a line says it, once", () => {
    const { lead, slice } = leadWithSlice();
    setSetting(db, "lead.conversation-limit", "50000", { level: "user" });
    recordConversationSize(db, lead, 60_000);
    const woken = wokenWith(lead, slice);
    const limit = { tokens: 60_000, limit: 50_000 };
    expect(woken!.limit).toEqual(limit);
    const text = lastAnswer(lead);
    expect(text).toBe(`${leadWakeAnswer(woken!.events)}\n\n${conversationLimitParagraph(limit)}`);
    expect(text.indexOf(conversationLimitParagraph(limit))).toBeGreaterThan(text.indexOf("Event 1 of 1."));
    expect(text).toContain("Your conversation has reached 60000 tokens, over the limit of 50000");
    expect(systemLines(lead)).toContain(conversationLimitLine(limit));
    expect(sizeOf(lead).told).not.toBeNull();
    // Told once: the next wake, still over the limit, is as before.
    recordConversationSize(db, lead, 70_000);
    const next = wokenWith(lead, slice, "Again?");
    expect(next!.limit).toBeUndefined();
    expect(lastAnswer(lead)).toBe(leadWakeAnswer(next!.events).trim());
    expect(systemLines(lead).filter((l) => l.includes("lead.conversation-limit"))).toHaveLength(1);
  });

  it("reads the limit of the lead's project before the user's", () => {
    const { lead, slice } = leadWithSlice();
    setSetting(db, "lead.conversation-limit", "50000", { level: "user" });
    setSetting(db, "lead.conversation-limit", "100000", { level: "project", project: "default" });
    recordConversationSize(db, lead, 60_000);
    expect(wokenWith(lead, slice)!.limit).toBeUndefined();
  });

  it("stamps the lead told only together with the answer that tells it", () => {
    const { lead, slice } = leadWithSlice();
    setSetting(db, "lead.conversation-limit", "50000", { level: "user" });
    recordConversationSize(db, lead, 60_000);
    sliceAsks(lead, slice);
    // An answer that cannot be stored: nothing is stamped, no line written, the events stay untold.
    expect(() => wakeLead(db, lead, () => "   ", conversationLimitLine)).toThrow();
    expect(sizeOf(lead).told).toBeNull();
    expect(systemLines(lead).some((l) => l.includes("lead.conversation-limit"))).toBe(false);
    expect(leadsToWake(db)).toEqual([lead]);
    expect(wakeLead(db, lead, leadWakeAnswer, conversationLimitLine)!.limit).toEqual({ tokens: 60_000, limit: 50_000 });
    expect(sizeOf(lead).told).not.toBeNull();
  });
});

describe("a lead's conversation renewed at its limit (task 224)", () => {
  const marks = (id: number) =>
    db.prepare("SELECT conversation_tokens AS tokens, limit_told_at AS told FROM tasks WHERE id = ?").get(id) as { tokens: number | null; told: string | null };
  const systemLines = (lead: number) => listConversation(db, lead).filter((m) => m.kind === "system").map((m) => m.body);
  /** The lead waits, a slice asks, sameboard wakes the lead: the claim that resumes it, and whether that run renews. */
  // The store's times are to the millisecond: the told stamp and a later ask must differ, as they do between runs.
  const tick = () => {
    const at = Date.now();
    while (Date.now() < at + 2);
  };
  function woken(lead: number, slice: number, question = "Tabs or spaces?") {
    tick();
    sliceAsks(lead, slice, "question", question);
    expect(wakeLead(db, lead, leadWakeAnswer, conversationLimitLine)).toBeDefined();
    const claimed = claimNextReadyTask(db)!;
    expect(claimed.id).toBe(lead);
    answerTaskForLead(db, lead, slice, "Tabs.");
    return { claimed, renewal: leadRenewal(db, lead, claimed.resume!.askId) };
  }
  function overTheLimit() {
    const { lead, slice } = leadWithSlice();
    setSetting(db, "lead.conversation-limit", "50000", { level: "user" });
    recordConversationSize(db, lead, 60_000);
    return { lead, slice };
  }

  it("renews at the first wake after the one that told it, not at that one, nor under the limit", () => {
    const { lead, slice } = overTheLimit();
    expect(woken(lead, slice).renewal).toBeUndefined(); // the told wake
    expect(marks(lead).told).not.toBeNull();
    expect(woken(lead, slice, "Again?").renewal).toEqual({ brief: null });
  });

  it("never renews a lead under its limit", () => {
    const { lead, slice } = leadWithSlice();
    recordConversationSize(db, lead, 60_000);
    expect(woken(lead, slice).renewal).toBeUndefined();
    expect(woken(lead, slice, "Again?").renewal).toBeUndefined();
  });

  it("names the lead's doc Brief by its number", () => {
    const { lead, slice } = overTheLimit();
    woken(lead, slice);
    const brief = writeAgentDoc(db, lead, "task", "Brief", "what was agreed");
    expect(woken(lead, slice, "Again?").renewal).toEqual({ brief: brief.doc.id });
  });

  it("does not renew at the developer's answer to its own question, nor at a waiting ask made before it was told", () => {
    const { lead, slice } = overTheLimit();
    woken(lead, slice);
    askDeveloper(db, lead, "Shall I split B?", "plan");
    tellTask(db, lead, "Yes.");
    const claimed = claimNextReadyTask(db)!;
    expect(leadRenewal(db, lead, claimed.resume!.askId)).toBeUndefined();
    // Not a lead: never.
    expect(leadRenewal(db, slice, claimed.resume!.askId)).toBeUndefined();
  });

  it("a renewal clears the mark and keeps the summary's size, so that the next passing of the limit tells it again", () => {
    const { lead, slice } = overTheLimit();
    woken(lead, slice);
    woken(lead, slice, "Again?");
    recordRenewal(db, lead, 9_000, renewedLine({ pre: 60_000, post: 9_000 }));
    expect(marks(lead)).toEqual({ tokens: 9_000, told: null });
    expect(systemLines(lead)).toContain("Its conversation was renewed at this wake-up, replaced by a summary of itself (`/compact`): from 60000 tokens to 9000.");
    recordConversationSize(db, lead, 30_000);
    expect(woken(lead, slice, "Under?").renewal).toBeUndefined();
    recordConversationSize(db, lead, 55_000);
    const told = woken(lead, slice, "Over again?");
    expect(told.renewal).toBeUndefined();
    expect(told.claimed.resume!.answer).toContain(conversationLimitParagraph({ tokens: 55_000, limit: 50_000 }));
    expect(woken(lead, slice, "And now?").renewal).toBeDefined();
  });

  it("a failed renewal keeps the mark, so that the next wake tries again", () => {
    const { lead, slice } = overTheLimit();
    woken(lead, slice);
    expect(woken(lead, slice, "Again?").renewal).toBeDefined();
    recordRenewalFailure(db, lead, renewalFailedLine("Error: No messages to compact"));
    expect(marks(lead).told).not.toBeNull();
    expect(systemLines(lead).at(-1)).toBe(
      "Its conversation could not be renewed at this wake-up (`/compact`: Error: No messages to compact): it was woken with its events as usual, and sameboard tries again at its next wake-up.",
    );
    expect(woken(lead, slice, "Third?").renewal).toBeDefined();
  });

  it("asks the summary to keep, word for word, the four things a renewed lead needs, and tells the lead to read its Brief first", () => {
    expect(RENEWAL_INSTRUCTIONS).toContain("Copy word for word");
    for (const kept of ["every ask the lead has open", "`In flight`", "everything the developer said to the lead that the Brief does not hold yet", "every task (as project#number), pull request (with its link) and doc (with its number)"])
      expect(RENEWAL_INSTRUCTIONS).toContain(kept);
    expect(renewedParagraph(198)).toMatch(/^Your conversation was renewed just before this message/);
    expect(renewedParagraph(198)).toContain("read your doc `Brief` (doc 198) with `doc_read`, its last section `In flight` above all");
    expect(renewedParagraph(null)).toContain("read your doc `Brief` (`doc_list` names it)");
  });
});

describe("the schema step of a lead's conversation size", () => {
  it("adds the two columns, empty, to every task kept", () => {
    const { lead, slice } = leadWithSlice();
    db.exec(BEFORE_CONVERSATION_SIZE);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 56 });
    expect(db.prepare("SELECT id, conversation_tokens, limit_told_at FROM tasks ORDER BY id").all()).toEqual([
      { id: lead, conversation_tokens: null, limit_told_at: null },
      { id: slice, conversation_tokens: null, limit_told_at: null },
    ]);
    expect(() => db.prepare("UPDATE tasks SET conversation_tokens = -1 WHERE id = ?").run(lead)).toThrow();
  });
});

describe("a lead's cold wake-up can start a fresh session (kaizen#466)", () => {
  const BRIEF = "# Brief\n\n## Decisions\n\nNone.\n\n## In flight\n\nThe slice is released.";
  const marks = (id: number) =>
    db.prepare("SELECT conversation_tokens AS tokens, limit_told_at AS told FROM tasks WHERE id = ?").get(id) as { tokens: number | null; told: string | null };
  const systemLines = (lead: number) => listConversation(db, lead).filter((m) => m.kind === "system").map((m) => m.body);
  const lastAnswer = (lead: number) => listAsksForTask(db, lead).at(-1)!.answer!;
  /** The lead's open `waiting` ask made `ms` old: what stands for the end of its last run. */
  function aged(lead: number, ms = COLD_WAKE_MS + 60_000): void {
    const at = new Date(Date.now() - ms).toISOString();
    const r = db
      .prepare("UPDATE messages SET created_at = ? WHERE task_id = ? AND ask_kind = 'waiting' AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = messages.id)")
      .run(at, lead);
    expect(Number(r.changes)).toBe(1);
  }
  const wakeNow = (lead: number) => wakeLead(db, lead, leadWakeAnswer, conversationLimitLine, freshSessionLine);
  /** A lead with the setting on and its Brief, woken once already (its first wake after scoping), waiting again while its slice asks a second time. */
  function secondWake(options: { brief?: string | null; setting?: boolean; first?: () => void } = {}): { lead: number; slice: number; brief: number | null } {
    const { lead, slice } = leadWithSlice();
    if (options.setting !== false) setSetting(db, "lead.wake-up", "fresh-when-cold", { level: "project", project: "default" });
    const body = options.brief === undefined ? BRIEF : options.brief;
    const brief = body === null ? null : writeAgentDoc(db, lead, "task", "Brief", body).doc.id;
    sliceAsks(lead, slice);
    wake(lead);
    (options.first ?? (() => answerTaskForLead(db, lead, slice, "Tabs.")))();
    askDeveloper(db, lead, "waiting for the slices", "waiting");
    if (getTask(db, slice).state === "ready") {
      doing(slice);
      askDeveloper(db, slice, "And the width?");
    }
    return { lead, slice, brief };
  }

  it("tells a Brief with a heading `In flight` from one without", () => {
    expect(hasInFlight(BRIEF)).toBe(true);
    expect(hasInFlight("# Brief\n\n### in Flight ###\n\nx")).toBe(true);
    expect(hasInFlight("# Brief\n\nNothing is In flight yet.")).toBe(false);
    expect(hasInFlight("# Brief\n\n## In flight, later\n\nx")).toBe(false);
  });

  it("starts fresh with the setting on, a waiting ask older than the cold limit, an earlier wake and a Brief with In flight: the paragraph, the events, the lead's last answer with its entry number", () => {
    const { lead, slice, brief } = secondWake();
    aged(lead);
    const woken = wakeNow(lead)!;
    const entry = listConversation(db, slice).find((m) => m.body === "Tabs.")!.id;
    expect(woken.fresh).toEqual({
      brief,
      lastAnswers: [{ slice: { id: slice, project: "default", title: "Add a tag" }, last: { how: "answered", ask: `${slice}-1`, entry, text: "Tabs.", verdict: null } }],
    });
    const answer = lastAnswer(lead);
    expect(answer).toBe(
      [
        `${AUTOMATIC_ANSWER_START} one event on the tasks you lead since your last turn, oldest first.`,
        freshSessionParagraph(brief!),
        `Event 1 of 1. default#${slice} (Add a tag) asked, kind \`question\` (ask ${slice}-2):\n\nAnd the width?\n\nIt waits for you: answer it with \`answer_task\` or pass it on with \`pass_to_developer\`, task ${slice}.`,
        "---",
        `Your last answer to each task named above, written by an earlier session of yours:\n\ndefault#${slice} (Add a tag): you answered its ask ${slice}-1 (entry #${entry}):\n> Tabs.`,
        "---",
        "Handle each in order, as your routine says, then end your turn on `ask`, kind `waiting`, again.",
      ].join("\n\n"),
    );
    expect(freshSessionParagraph(brief!)).toContain(`your doc \`Brief\` (doc ${brief})`);
    expect(freshSessionParagraph(brief!).startsWith(FRESH_SESSION_START)).toBe(true);
    // The new session's first text: the paragraph first, then the rest of the answer.
    expect(isFreshWake(answer)).toBe(true);
    const prompt = freshWakePrompt(answer);
    expect(prompt.startsWith(`${freshSessionParagraph(brief!)}\n\n${AUTOMATIC_ANSWER_START} one event`)).toBe(true);
    expect(prompt.length).toBe(answer.length);
  });

  it("is still sameboard's automatic answer, with a line in the lead's conversation saying the wake started a new session", () => {
    const { lead } = secondWake();
    aged(lead);
    wakeNow(lead);
    expect(isAutomaticAnswer(lastAnswer(lead))).toBe(true);
    expect(lastAnswer(lead).startsWith(AUTOMATIC_ANSWER_START)).toBe(true);
    expect(systemLines(lead).at(-1)).toBe(freshSessionLine());
    // The stats read it as they read every wake: a lead's `waiting` ask is in no count of the developer's.
    expect(flowStats(db, { isAutomatic: isAutomaticAnswer }).automatic).toBe(0);
    expect(() => leadStats(db, lead, { isAutomatic: isAutomaticAnswer })).not.toThrow();
  });

  it("gets no limit paragraph, stamps nothing, clears the stamp and the size, and is not renewed", () => {
    setSetting(db, "lead.conversation-limit", "50000", { level: "user" });
    const { lead } = secondWake();
    recordConversationSize(db, lead, 80_000);
    aged(lead);
    const woken = wakeNow(lead)!;
    expect(woken.fresh).toBeDefined();
    expect(woken.limit).toBeUndefined();
    expect(lastAnswer(lead)).not.toContain("lead.conversation-limit");
    expect(systemLines(lead).some((l) => l.includes("lead.conversation-limit"))).toBe(false);
    expect(marks(lead)).toEqual({ tokens: null, told: null });
    const claimed = claimNextReadyTask(db)!;
    expect(leadRenewal(db, lead, claimed.resume!.askId)).toBeUndefined();
  });

  it("clears a stamp set by an earlier resumed wake, so the fresh session is not renewed either", () => {
    setSetting(db, "lead.conversation-limit", "50000", { level: "user" });
    const { lead, slice } = leadWithSlice();
    setSetting(db, "lead.wake-up", "fresh-when-cold", { level: "project", project: "default" });
    writeAgentDoc(db, lead, "task", "Brief", BRIEF);
    recordConversationSize(db, lead, 80_000);
    sliceAsks(lead, slice);
    expect(wakeNow(lead)!.limit).toBeDefined(); // the first wake after scoping: resumed, and told
    doing(lead);
    answerTaskForLead(db, lead, slice, "Tabs.");
    askDeveloper(db, lead, "waiting for the slices", "waiting");
    doing(slice);
    askDeveloper(db, slice, "And the width?");
    expect(marks(lead).told).not.toBeNull();
    aged(lead);
    expect(wakeNow(lead)!.fresh).toBeDefined();
    expect(marks(lead)).toEqual({ tokens: null, told: null });
    expect(leadRenewal(db, lead, claimNextReadyTask(db)!.resume!.askId)).toBeUndefined();
  });

  it("resumes with the default setting, however cold", () => {
    const { lead } = secondWake({ setting: false });
    aged(lead, 5 * 60 * 60_000);
    const woken = wakeNow(lead)!;
    expect(woken.fresh).toBeUndefined();
    expect(isFreshWake(lastAnswer(lead))).toBe(false);
    expect(systemLines(lead)).not.toContain(freshSessionLine());
  });

  it("resumes a warm wake: its waiting ask is younger than the cold limit", () => {
    const { lead } = secondWake();
    aged(lead, COLD_WAKE_MS - 60_000);
    expect(wakeNow(lead)!.fresh).toBeUndefined();
    expect(isFreshWake(lastAnswer(lead))).toBe(false);
  });

  it("is never fresh at the lead's first wake after scoping, cold or not", () => {
    const { lead, slice } = leadWithSlice();
    setSetting(db, "lead.wake-up", "fresh-when-cold", { level: "project", project: "default" });
    writeAgentDoc(db, lead, "task", "Brief", BRIEF);
    sliceAsks(lead, slice);
    aged(lead);
    expect(wakeNow(lead)!.fresh).toBeUndefined();
    expect(isFreshWake(lastAnswer(lead))).toBe(false);
  });

  it("is never fresh when the lead has no Brief, or its Brief has no In flight section", () => {
    const none = secondWake({ brief: null });
    aged(none.lead);
    expect(wakeNow(none.lead)!.fresh).toBeUndefined();
    db.close();
    rmSync(join(home, "sameboard.db"), { force: true });
    for (const f of readdirSync(home)) if (f.startsWith("sameboard.db")) rmSync(join(home, f), { force: true });
    db = openDatabase();
    const without = secondWake({ brief: "# Brief\n\n## Decisions\n\nIn flight is to come." });
    aged(without.lead);
    expect(wakeNow(without.lead)!.fresh).toBeUndefined();
    expect(isFreshWake(lastAnswer(without.lead))).toBe(false);
  });

  it("is never fresh when the developer answers: the lead's waiting ask, or a question of its own", () => {
    const { lead } = secondWake();
    aged(lead);
    tellTask(db, lead, "Carry on.");
    expect(isFreshWake(lastAnswer(lead))).toBe(false);
    expect(systemLines(lead)).not.toContain(freshSessionLine());
    const claimed = claimNextReadyTask(db)!;
    expect(claimed.resume!.answer).toBe("Carry on.");
    // A question of its own, answered hours later.
    askDeveloper(db, lead, "Which way?", "question");
    db.prepare("UPDATE messages SET created_at = ? WHERE task_id = ? AND body = 'Which way?'").run(new Date(Date.now() - 3 * COLD_WAKE_MS).toISOString(), lead);
    tellTask(db, lead, "The first.");
    expect(isFreshWake(claimNextReadyTask(db)!.resume!.answer)).toBe(false);
    expect(systemLines(lead)).not.toContain(freshSessionLine());
  });

  it("names a pass-on as the last answer: the recommendation with the ask's entry, and the developer's answer with its own", () => {
    const { lead, slice } = secondWake({
      first: () => {
        const s = 2;
        passToDeveloper(db, lead0(), s, "Spaces, I think.");
        tellTask(db, s, "Spaces.");
      },
    });
    aged(lead);
    const woken = wakeNow(lead)!;
    const ask = listConversation(db, slice).find((m) => m.body === "Tabs or spaces?")!.id;
    const answer = listConversation(db, slice).find((m) => m.body === "Spaces.")!.id;
    // The developer's answer is an event of this wake too, so it is not quoted twice.
    expect(woken.fresh!.lastAnswers[0]!.last).toEqual({ how: "passed", ask: `${slice}-1`, entry: ask, text: "Spaces, I think.", developer: { entry: answer, text: "Spaces.", told: true } });
    expect(lastAnswer(lead)).toContain(
      `default#${slice} (Add a tag): you passed its ask ${slice}-1 on to the developer (entry #${ask}) with this recommendation:\n> Spaces, I think.\nThe developer answered (entry #${answer}): their answer is in the events above.`,
    );
  });

  it("quotes the developer's answer to a passed ask the lead was told of before, and cuts a long text naming its entry", () => {
    const long = "x".repeat(MAX_LAST_ANSWER + 50);
    const { lead, slice } = secondWake({ first: () => void passToDeveloper(db, lead0(), 2, long) });
    tellTask(db, slice, "Wider.");
    // Told of the developer's answer at an earlier wake: it is no event of this one.
    expect(Number(db.prepare("UPDATE lead_events SET told_at = created_at WHERE kind = 'answered' AND told_at IS NULL").run().changes)).toBe(1);
    doing(slice);
    askDeveloper(db, slice, "Bold?");
    aged(lead);
    wakeNow(lead);
    const answer = lastAnswer(lead);
    const ask = listConversation(db, slice).find((m) => m.body === "Tabs or spaces?")!.id;
    const answered = listConversation(db, slice).find((m) => m.body === "Wider.")!.id;
    expect(answer).toContain(
      `with this recommendation:\n> ${"x".repeat(MAX_LAST_ANSWER)}\n(cut at ${MAX_LAST_ANSWER} characters: read entry #${ask} whole with \`task_read\`)\nThe developer answered (entry #${answered}):\n> Wider.`,
    );
    expect(answer).not.toContain("x".repeat(MAX_LAST_ANSWER + 1));
  });

  it("says so for a task the lead never answered", () => {
    const { lead } = secondWake();
    const other = createTaskForAgentAndFail(lead);
    aged(lead);
    wakeNow(lead);
    expect(lastAnswer(lead)).toContain(`default#${other} (Another): you have not answered it yet.`);
  });

  /** The lead of the test, the first task of the store. */
  function lead0(): number {
    return 1;
  }
  /** A second slice of `lead`, which fails: an event that names a task the lead never answered. */
  function createTaskForAgentAndFail(lead: number): number {
    const id = db.prepare("INSERT INTO tasks (description, title, state, dir, project_id, created_by, type) SELECT 'x', 'Another', 'doing', dir, project_id, id, 'investigator' FROM tasks WHERE id = ? RETURNING id").get(lead) as { id: number };
    failTask(db, id.id, "it broke");
    return id.id;
  }
});
