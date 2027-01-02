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
  AnswerOwedError,
  AskNotWaitingError,
  endAnsweredSideRun,
  owedAnswer,
  PicksError,
  leadsToSideWake,
  leadsToWake,
  listAsksForTask,
  listConversation,
  listOpenAsks,
  listPaused,
  markHandedOver,
  openDatabase,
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
import { isAutomaticAnswer, isSideWake, leadWakeAnswer, sideWakeLine, sideWakeMessage } from "../src/daemon/messages.js";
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

  it("a message to the lead Doing in its side run answers its ask at once, closing it, the lead left Doing (task 500)", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    expect(state(lead)).toBe("doing");
    expect(labels()).toEqual([`${lead}-1`]);
    const told = tellTask(db, lead, "Blue.");
    expect(told).toMatchObject({ outcome: "answered", label: `${lead}-1`, answer: "Blue.", sideRun: true });
    expect(state(lead)).toBe("doing");
    expect(listAsksForTask(db, lead)).toMatchObject([{ answer: "Blue." }]);
    // Gone from the developer's asks; the slice's stays with its lead, which can act.
    expect(labels()).toEqual([]);
    expect(sideRunAsk(db, lead)).toBeUndefined();
    expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    expect(owedAnswer(db, lead)).toBe(`${lead}-1`);
    // A second message has no ask to answer: kept, handed to the running agent as any; picks and the ask's label are refused.
    expect(tellTask(db, lead, "And make it dark.")).toMatchObject({ outcome: "kept", running: true });
    expect(() => tellTask(db, lead, { picks: [1] })).toThrow(PicksError);
    expect(() => tellTask(db, lead, "Blue again.", { ask: `${lead}-1` })).toThrow(AskNotWaitingError);
    expect(listAsksForTask(db, lead)).toHaveLength(1);
  });

  it("a message to the lead Ready before its side run starts answers its ask, the lead left Ready and resumed with the answer (task 500)", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    expect(state(lead)).toBe("ready");
    expect(tellTask(db, lead, "Blue.")).toMatchObject({ outcome: "answered", label: `${lead}-1`, sideRun: false });
    expect(state(lead)).toBe("ready");
    expect(labels()).toEqual([]);
    // Not in the gap: it is not running.
    expect(owedAnswer(db, lead)).toBeUndefined();
    // Claimed among the answers, the side wake's message still owed beside it.
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: lead, resume: { label: `${lead}-1`, answer: "Blue." } });
    expect(claimed.side).toBeUndefined();
    expect(claimed.kept.map((m) => isSideWake(m.body))).toEqual([true]);
    // The run that carries the answer may ask.
    expect(owedAnswer(db, lead)).toBeUndefined();
    askDeveloper(db, lead, "Next?");
    expect(state(lead)).toBe("attention");
  });

  it("the gap is read from the run's start: an answer recorded before it is the run's own, one recorded since is owed", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    tellTask(db, lead, "Blue.");
    const since = (at: string) => db.prepare("UPDATE tasks SET state_since = ? WHERE id = ?").run(at, lead);
    db.prepare("UPDATE messages SET created_at = '2027-01-02T10:00:00.000Z' WHERE answers IS NOT NULL AND task_id = ?").run(lead);
    since("2027-01-02T09:59:59.999Z");
    expect(owedAnswer(db, lead)).toBe(`${lead}-1`);
    since("2027-01-02T10:00:00.000Z");
    expect(owedAnswer(db, lead)).toBe(`${lead}-1`);
    since("2027-01-02T10:00:00.001Z");
    expect(owedAnswer(db, lead)).toBeUndefined();
  });

  it("refuses the lead's ask of any kind while the answer is owed, naming the answered ask; its run's end makes it Ready for the answer", () => {
    const { lead } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    tellTask(db, lead, "Blue.");
    for (const kind of ["question", "plan", "waiting", "handback"] as const) {
      expect(() => askDeveloper(db, lead, "One more thing?", kind)).toThrow(new AnswerOwedError(`${lead}-1`));
    }
    expect(new AnswerOwedError("12-3").message).toBe(
      "Not recorded: the developer answered your ask 12-3 while you were answering your slices. Their answer comes when this turn ends: do not ask now. Answer or pass on each ask you were told of, then end your turn without calling `ask`.",
    );
    expect(listAsksForTask(db, lead)).toHaveLength(1);
    expect(listAsksForTask(db, lead)[0]!.answer).toBe("Blue.");
    // Its side run ends: not back to Attention (no ask is open), but Ready, claimed with the answer.
    expect(endSideRun(db, lead)).toBe(false);
    expect(endAnsweredSideRun(db, lead)).toBe(true);
    expect(state(lead)).toBe("ready");
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead, resume: { label: `${lead}-1`, answer: "Blue." } });
    expect(endAnsweredSideRun(db, lead)).toBe(false);
  });

  it("a side run answered meanwhile that fails leaves the lead Failed with the answer owed; a retry resumes it with the answer", () => {
    const { lead, slice } = leadAsksThenSlice();
    on();
    wake(lead);
    claimNextReadyTask(db);
    tellTask(db, lead, "Blue.");
    expect(failTask(db, lead, "exit code 1")).toBe(true);
    // Its own ask answered; its slice's is the developer's while it is Failed, as today.
    expect(labels()).toEqual([`${slice}-1`]);
    retryTask(db, lead);
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead, resume: { label: `${lead}-1`, answer: "Blue." } });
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
