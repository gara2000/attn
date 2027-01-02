// A lead waiting for the developer on a question or a plan of its own is woken for its slices,
// its ask left open (S1 of the doc `Decision` of kaizen#434; task 498): the core's rules.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  addProject,
  answerTaskForLead,
  AskPassedOnError,
  askDeveloper,
  AskAlreadyOpenError,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  endSideRun,
  failTask,
  getTask,
  interruptDoingTasks,
  LeadAnsweringSlicesError,
  leadsToSideWake,
  leadsToWake,
  listAsksForTask,
  listConversation,
  listOpenAsks,
  listPaused,
  markHandedOver,
  openDatabase,
  passLeftAsks,
  passToDeveloper,
  readyTask,
  readyTaskForAgent,
  retryTask,
  setSetting,
  SideRunAskError,
  sideRunAsk,
  sideWakeLead,
  TaskDoingError,
  tellTask,
  undeliveredContext,
  waitsForLead,
  wakeLead,
  writeAgentDoc,
  type AskKind,
} from "../src/core/index.js";
import { SETTING_OPTIONS } from "../src/core/settings.js";
import { isAutomaticAnswer, isSideWake, leadWakeAnswer, LEFT_ASK_WORDS, sideWakeLine, sideWakeMessage } from "../src/daemon/messages.js";
import { taskText } from "../src/daemon/endpoint.js";
import { RUN_HOME } from "./run-home.js";

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-side-wake-core-"));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const on = (level: "user" | "project" = "project") =>
  setSetting(db, "lead.side-wake", "on", level === "user" ? { level } : { level, project: "default" });
const labels = () => listOpenAsks(db).map((a) => `${a.taskId}-${a.seq}`);
const state = (id: number) => getTask(db, id).state;
/** A lead in Attention on an ask of its own of `kind`, and its slice in Attention on a question that is with it. */
function leadAsksThenSlice(kind: AskKind = "question"): { lead: number; slice: number } {
  const lead = createTask(db, "lead the tags", work, "lead").id;
  expect(claimNextReadyTask(db)).toMatchObject({ id: lead });
  const slice = createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type: "investigator" }).id;
  readyTaskForAgent(db, lead, slice);
  if (kind === "handback") writeAgentDoc(db, lead, "task", "Brief", "what was agreed");
  askDeveloper(db, lead, "Which colour for the tags?", kind);
  expect(claimNextReadyTask(db)).toMatchObject({ id: slice });
  askDeveloper(db, slice, "Tabs or spaces?");
  return { lead, slice };
}
const wake = (lead: number) => sideWakeLead(db, lead, sideWakeMessage, sideWakeLine);

describe("the setting lead.side-wake", () => {
  it("is an on/off option, off by default, of the group Agents, at the user and project levels", () => {
    expect(SETTING_OPTIONS.find((o) => o.key === "lead.side-wake")).toMatchObject({ kind: "onoff", default: false, levels: ["user", "project"], group: "Agents" });
  });
});

describe("which leads a side wake wakes", () => {
  it("none with the setting off, whatever its slices ask", () => {
    const { lead, slice } = leadAsksThenSlice();
    expect(leadsToSideWake(db)).toEqual([]);
    expect(wake(lead)).toBeUndefined();
    expect(state(lead)).toBe("attention");
    expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    expect(listConversation(db, lead).map((m) => m.kind)).toEqual(["question"]);
  });

  it("a lead on its own question or plan, with the setting on at the project or the user level", () => {
    for (const [kind, level] of [["question", "project"], ["plan", "user"]] as const) {
      db.close();
      rmSync(join(home, "sameboard.db"), { force: true });
      rmSync(home, { recursive: true, force: true });
      mkdirSync(work, { recursive: true });
      db = openDatabase();
      const { lead } = leadAsksThenSlice(kind);
      on(level);
      expect(leadsToSideWake(db), kind).toEqual([lead]);
      // It does not wait for its slices: the ordinary wake has nothing to answer.
      expect(leadsToWake(db)).toEqual([]);
      expect(wakeLead(db, lead, leadWakeAnswer)).toBeUndefined();
    }
  });

  it("not a lead of another project when only one project has it on", () => {
    addProject(db, "other");
    const { lead } = leadAsksThenSlice();
    setSetting(db, "lead.side-wake", "on", { level: "project", project: "other" });
    expect(leadsToSideWake(db)).toEqual([]);
    expect(wake(lead)).toBeUndefined();
  });

  it("not a lead on a hand-back: its slices' asks are the developer's", () => {
    const { lead, slice } = leadAsksThenSlice("handback");
    on();
    expect(leadsToSideWake(db)).toEqual([]);
    expect(wake(lead)).toBeUndefined();
    expect(waitsForLead(db, slice)).toBeUndefined();
    expect(labels()).toEqual([`${lead}-1`, `${slice}-1`]);
  });

  it("not a lead with nothing untold that wakes", () => {
    const lead = createTask(db, "lead the tags", work, "lead").id;
    claimNextReadyTask(db);
    askDeveloper(db, lead, "Which colour?");
    on();
    expect(leadsToSideWake(db)).toEqual([]);
    expect(wake(lead)).toBeUndefined();
  });
});

describe("a side wake", () => {
  it("stores its message, tells the events once, writes its line and makes the lead Ready, its ask still open and listed", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    const woken = wake(lead)!;
    expect(woken.label).toBe(`${lead}-1`);
    expect(woken.events.map((e) => [e.kind, e.slice.id])).toEqual([["asked", slice]]);
    expect(state(lead)).toBe("ready");
    expect(listAsksForTask(db, lead)).toMatchObject([{ answer: null }]);
    expect(labels()).toEqual([`${lead}-1`]);
    expect(sideRunAsk(db, lead)).toMatchObject({ seq: 1, question: "Which colour for the tags?" });
    // The slice's ask is still with its lead, not the developer's.
    expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    const [ask, message, line] = listConversation(db, lead);
    expect(ask!.kind).toBe("question");
    expect(message).toMatchObject({ kind: "developer", answers: null, deliveredAt: null, body: sideWakeMessage(`${lead}-1`, woken.events) });
    expect(isSideWake(message!.body)).toBe(true);
    expect(isAutomaticAnswer(message!.body)).toBe(true);
    expect(line).toMatchObject({ kind: "system", body: `Woken by sameboard for its slices (1 event); its ask ${lead}-1 still waits for you` });
    // Told once: nothing wakes it again, now or back in Attention.
    expect(leadsToSideWake(db)).toEqual([]);
    expect(wake(lead)).toBeUndefined();
    expect(listPaused(db)).toEqual([]);
  });

  it("is claimed as a side run, with its message kept for it, and ends back in Attention on its ask", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    wake(lead);
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: lead, retry: true, side: { label: `${lead}-1` } });
    expect(claimed.resume).toBeUndefined();
    expect(claimed.kept.map((m) => isSideWake(m.body))).toEqual([true]);
    expect(labels()).toEqual([`${lead}-1`]);
    // The lead answers its slice in the run.
    answerTaskForLead(db, lead, slice, "Spaces.");
    markHandedOver(db, claimed.kept.map((m) => m.id));
    expect(undeliveredContext(db, lead)).toEqual([]);
    expect(endSideRun(db, lead)).toBe(true);
    expect(state(lead)).toBe("attention");
    expect(labels()).toEqual([`${lead}-1`]);
    expect(listAsksForTask(db, lead)).toMatchObject([{ answer: null }]);
    expect(leadsToSideWake(db)).toEqual([]);
    // The developer's answer is then an answer as any.
    expect(tellTask(db, lead, "Blue.").outcome).toBe("answered");
    expect(claimNextReadyTask(db)).toMatchObject({ id: slice, resume: { answer: "Spaces." } });
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead, resume: { answer: "Blue." } });
  });

  it("endSideRun changes nothing for a task in no side run", () => {
    const id = createTask(db, "plain", work, "investigator").id;
    claimNextReadyTask(db);
    expect(endSideRun(db, id)).toBe(false);
    expect(state(id)).toBe("doing");
    const { lead } = leadAsksThenSlice();
    expect(endSideRun(db, lead)).toBe(false);
    expect(state(lead)).toBe("attention");
  });

  it("is a side run again after a daemon's restart, and with the setting turned off meanwhile", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    setSetting(db, "lead.side-wake", "off", { level: "project", project: "default" });
    expect(interruptDoingTasks(db)).toBe(1);
    expect(state(lead)).toBe("ready");
    expect(labels()).toEqual([`${lead}-1`]);
    const again = claimNextReadyTask(db)!;
    expect(again).toMatchObject({ id: lead, retry: true, side: { label: `${lead}-1` } });
    expect(again.kept).toHaveLength(1);
    expect(endSideRun(db, lead)).toBe(true);
  });

  it("refuses the developer's message while the lead is Ready or Doing, storing nothing", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    const refusal = `default#${lead} is answering its slices: sameboard woke it while its ask ${lead}-1 waits for you. Nothing was sent. Send it again in a moment.`;
    for (const when of ["ready", "doing"] as const) {
      if (when === "doing") claimNextReadyTask(db);
      expect(state(lead)).toBe(when);
      const before = listConversation(db, lead).length;
      expect(() => tellTask(db, lead, "Blue.")).toThrow(new LeadAnsweringSlicesError({ id: lead, project: "default" }, `${lead}-1`));
      expect(() => tellTask(db, lead, "Blue.")).toThrow(refusal);
      expect(() => tellTask(db, lead, "Blue.", { now: true })).toThrow(LeadAnsweringSlicesError);
      expect(() => tellTask(db, lead, "Blue.", { ask: `${lead}-1` })).toThrow(LeadAnsweringSlicesError);
      expect(listConversation(db, lead)).toHaveLength(before);
      expect(listAsksForTask(db, lead)).toMatchObject([{ answer: null }]);
    }
  });

  it("refuses the lead's own ask in the run, of any kind, naming its open ask", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    for (const kind of ["question", "plan", "waiting"] as const) {
      expect(() => askDeveloper(db, lead, "One more thing?", kind)).toThrow(new SideRunAskError(`${lead}-1`));
    }
    expect(new SideRunAskError("12-3").message).toBe(
      "Not recorded: sameboard woke you for your slices while your ask 12-3 is still open and waits for the developer. Do not ask: answer or pass on each ask you were told of, then end your turn.",
    );
    expect(listAsksForTask(db, lead)).toHaveLength(1);
    expect(state(lead)).toBe("doing");
    // Any other task that asks twice hears what it heard before.
    expect(() => askDeveloper(db, lead + 1, "Again?")).toThrow(AskAlreadyOpenError);
  });

  it("that fails leaves the lead Failed with its ask open and not listed; retried, it is a side run and listed again", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    expect(failTask(db, lead, "exit code 1")).toBe(true);
    expect(sideRunAsk(db, lead)).toBeUndefined();
    expect(listAsksForTask(db, lead)).toMatchObject([{ answer: null }]);
    // The slice's ask is the developer's while its lead is Failed.
    expect(labels()).toEqual([`${slice}-1`]);
    // A message to a Failed task is kept, as for any.
    expect(tellTask(db, lead, "A note for later.").outcome).toBe("kept");
    retryTask(db, lead);
    expect(labels()).toEqual([`${lead}-1`]);
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead, side: { label: `${lead}-1` } });
    expect(endSideRun(db, lead)).toBe(true);
    expect(labels()).toEqual([`${lead}-1`]);
  });

  it("a lead closed while Ready with its ask open closes as any Ready task, its ask no longer listed and nothing claimed; Doing, the close is refused", () => {
    for (const outcome of ["done", "dropped"] as const) {
      const { lead, slice } = leadAsksThenSlice();
      on();
      wake(lead);
      closeTask(db, slice, "dropped");
      if (outcome === "done") {
        const claimed = claimNextReadyTask(db)!;
        expect(claimed.id).toBe(lead);
        expect(() => closeTask(db, lead, outcome)).toThrow(TaskDoingError);
        expect(interruptDoingTasks(db)).toBe(1);
      }
      closeTask(db, lead, outcome);
      expect(state(lead)).toBe(outcome);
      expect(labels()).toEqual([]);
      expect(sideRunAsk(db, lead)).toBeUndefined();
      expect(claimNextReadyTask(db)).toBeUndefined();
    }
  });

  it("task_read says its ask waits for an answer and heads its message as sameboard's", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    const text = taskText(db, getTask(db, lead));
    expect(text).toContain(`Ask ${lead}-1 (question, waiting for an answer), `);
    expect(text).toContain("Sameboard's automatic message, ");
    expect(text).not.toContain("The developer's message");
    expect(taskText(db, getTask(db, lead), { part: "ask" })).toContain(`Open ask #`);
    expect(taskText(db, getTask(db, lead), { part: "ask" })).not.toContain("Open ask: none.");
  });
});

// S2 of the doc `Decision` of kaizen#434 (task 499): a lead is sent back for every ask still with it,
// and sameboard passes on one it left after two send-backs.
describe("a lead sent back for the asks still with it (task 499)", () => {
  /** The side run of a woken lead: claimed, then ended with its own ask still open, having done `act` if given. */
  function sideRun(lead: number, act?: () => void): void {
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: lead, side: { label: `${lead}-1` } });
    markHandedOver(db, claimed.kept.map((m) => m.id));
    act?.();
    expect(endSideRun(db, lead)).toBe(true);
  }
  const sentBackOf = (ask: string) => {
    const [task, seq] = ask.split("-").map(Number);
    return (db.prepare("SELECT sent_back FROM messages WHERE task_id = ? AND kind = 'question' ORDER BY id LIMIT 1 OFFSET ?").get(task!, seq! - 1) as { sent_back: number }).sent_back;
  };
  const pass = (lead: number) => passLeftAsks(db, lead, LEFT_ASK_WORDS).map((a) => `${a.taskId}-${a.seq}`);

  it("a lead that ends a side run leaving a slice's ask is side-wakeable again, the ask named as sent back, once then twice", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    const first = wake(lead)!;
    expect(first.events.map((e) => e.kind)).toEqual(["asked"]);
    expect(first.sentBack).toEqual([]);
    expect(sentBackOf(`${slice}-1`)).toBe(0);
    sideRun(lead);
    // Told before, still with it: it wakes the lead again.
    expect(leadsToSideWake(db)).toEqual([lead]);
    const second = wake(lead)!;
    expect(second.events).toEqual([]);
    expect(second.sentBack).toEqual([{ label: `${slice}-1`, kind: "question", slice: { id: slice, project: "default", title: "Add a tag" }, sentBack: 1 }]);
    expect(sentBackOf(`${slice}-1`)).toBe(1);
    const message = listConversation(db, lead).filter((m) => isSideWake(m.body)).at(-1)!.body;
    expect(message).toBe(sideWakeMessage(`${lead}-1`, [], second.sentBack));
    expect(message).toContain(`1 ask you were told of is still with you, and you ended your turn without answering it:\n\nAsk ${slice}-1 of default#${slice} (Add a tag), kind \`question\`: sent back 1 of 2. Read it with \`task_read\` (part \`ask\`), task ${slice}.`);
    expect(message).toContain("Address every ask with you before you come back, whether or not you were told of it before");
    expect(message).not.toContain("since your last turn");
    expect(listConversation(db, lead).at(-1)).toMatchObject({ kind: "system", body: `Woken by sameboard for its slices (1 ask sent back); its ask ${lead}-1 still waits for you` });
    // Nothing to pass yet.
    expect(pass(lead)).toEqual([]);
    sideRun(lead);
    const third = wake(lead)!;
    expect(third.sentBack.map((a) => a.sentBack)).toEqual([2]);
    expect(sideWakeMessage(`${lead}-1`, [], third.sentBack)).toContain(
      "sent back 2 of 2: if you leave it again, sameboard passes it to the developer without your recommendation.",
    );
  });

  it("after two send-backs in a row the ask is passed by sameboard: passed_at, the recommendation, listed, refused to the lead's tools, and the lead not woken for it again", () => {
    const lead = createTask(db, "lead the tags", work, "lead").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type: "investigator" }).id;
    const other = createTaskForAgent(db, lead, { title: "Add a colour", description: "the contract", type: "investigator" }).id;
    readyTaskForAgent(db, lead, slice);
    askDeveloper(db, lead, "Which colour for the tags?");
    claimNextReadyTask(db);
    askDeveloper(db, slice, "Tabs or spaces?");
    on();
    wake(lead);
    sideRun(lead);
    wake(lead);
    sideRun(lead);
    wake(lead);
    sideRun(lead);
    expect(sentBackOf(`${slice}-1`)).toBe(2);
    // The poll passes it first; then nothing is left to wake the lead for.
    expect(pass(lead)).toEqual([`${slice}-1`]);
    expect(wake(lead)).toBeUndefined();
    expect(leadsToSideWake(db)).toEqual([]);
    expect(pass(lead)).toEqual([]);
    expect(state(lead)).toBe("attention");
    expect(listAsksForTask(db, lead)).toMatchObject([{ answer: null }]);
    const passed = listOpenAsks(db).find((a) => a.taskId === slice)!;
    expect(labels()).toEqual([`${lead}-1`, `${slice}-1`]);
    expect(passed.passedAt).not.toBeNull();
    expect(passed).toMatchObject({ passedBySameboard: true, passedBy: null });
    expect(passed.recommendation).toBe(
      `Passed on by sameboard, not by its lead: lead default#${lead} was woken for this ask while it waited for your answer to its own ask ${lead}-1, sent back for it twice, and left it each time. Its lead has not judged it.`,
    );
    expect(waitsForLead(db, slice)).toBeUndefined();
    // The slice's line says sameboard passed it, not its lead; the lead's says so too.
    expect(listConversation(db, slice).at(-1)).toMatchObject({
      kind: "system",
      body: `Ask ${slice}-1 passed on to you by sameboard: its lead default#${lead} left it after 2 send-backs`,
    });
    expect(listConversation(db, slice).find((m) => m.kind === "question")).toMatchObject({ passedBySameboard: true });
    expect(listConversation(db, lead).at(-1)).toMatchObject({
      kind: "system",
      body: `Sameboard passed ask ${slice}-1 of default#${slice} on to you: left after 2 send-backs`,
    });
    // Passed once: it cannot be passed again, nor its flag changed.
    expect(() => db.prepare("UPDATE messages SET passed_by_sameboard = 0 WHERE task_id = ?").run(slice)).toThrow("a question is passed on once");
    // The lead is told of the pass at its next wake, which the pass alone does not make.
    readyTask(db, other);
    claimNextReadyTask(db);
    askDeveloper(db, other, "Red or blue?");
    const next = wake(lead)!;
    expect(next.events.map((e) => [e.kind, e.slice.id])).toEqual([["passed", slice], ["asked", other]]);
    expect(next.sentBack).toEqual([]);
    expect(sideWakeMessage(`${lead}-1`, next.events)).toContain(
      `Sameboard passed ask ${slice}-1 (question) of default#${slice} (Add a tag) on to the developer, since you left it after 2 send-backs. It is no longer yours: nothing to do but take it into account.`,
    );
    // Its tools refuse the passed ask, saying sameboard passed it.
    claimNextReadyTask(db);
    const refusal = new AskPassedOnError({ id: slice, project: "default" }, `${slice}-1`, true);
    expect(refusal.message).toBe(
      `Refused: sameboard passed ask ${slice}-1 of default#${slice} on to the developer, since you left it after two send-backs, and it is theirs to answer. Nothing was changed.`,
    );
    expect(() => answerTaskForLead(db, lead, slice, "Spaces.")).toThrow(refusal);
    expect(() => passToDeveloper(db, lead, slice, "Spaces, I think.")).toThrow(refusal);
    // The developer answers it as any passed ask.
    expect(tellTask(db, slice, "Spaces.").outcome).toBe("answered");
  });

  it("an ask answered or passed on by the lead between two wakes is not counted", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    wake(lead);
    // Answered in the side run: nothing wakes the lead again.
    sideRun(lead, () => answerTaskForLead(db, lead, slice, "Spaces."));
    expect(leadsToSideWake(db)).toEqual([]);
    expect(sentBackOf(`${slice}-1`)).toBe(0);
    // The slice asks again: a new ask, told as an event, with no send-back.
    claimNextReadyTask(db);
    askDeveloper(db, slice, "And the width?");
    const woken = wake(lead)!;
    expect(woken.events.map((e) => e.ask?.label)).toEqual([`${slice}-2`]);
    expect(woken.sentBack).toEqual([]);
    sideRun(lead);
    expect(wake(lead)!.sentBack.map((a) => [a.label, a.sentBack])).toEqual([[`${slice}-2`, 1]]);
    // Passed on by the lead in the next side run: not counted again, never passed by sameboard.
    sideRun(lead, () => passToDeveloper(db, lead, slice, "80 columns, I think."));
    expect(leadsToSideWake(db)).toEqual([]);
    expect(pass(lead)).toEqual([]);
    expect(sentBackOf(`${slice}-2`)).toBe(1);
    expect(listOpenAsks(db).find((a) => a.taskId === slice)).toMatchObject({ passedBySameboard: false, passedBy: { id: lead, project: "default" } });
  });

  it("a lead that asks its own question while a slice's ask it was told of is with it is side-wakeable, the ask sent back", () => {
    const lead = createTask(db, "lead the tags", work, "lead").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type: "investigator" }).id;
    readyTaskForAgent(db, lead, slice);
    askDeveloper(db, lead, "waiting for the slice", "waiting");
    claimNextReadyTask(db);
    askDeveloper(db, slice, "Tabs or spaces?");
    // The ordinary wake tells it of the ask; the lead asks the developer instead of answering.
    expect(wakeLead(db, lead, leadWakeAnswer)).toBeDefined();
    claimNextReadyTask(db);
    askDeveloper(db, lead, "Which colour for the tags?");
    expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    expect(leadsToSideWake(db)).toEqual([]);
    on();
    expect(leadsToSideWake(db)).toEqual([lead]);
    const woken = wake(lead)!;
    expect(woken.events).toEqual([]);
    expect(woken.sentBack.map((a) => [a.label, a.sentBack])).toEqual([[`${slice}-1`, 1]]);
  });
});
