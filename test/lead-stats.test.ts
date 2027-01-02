// A lead's figures (task 351): how long its slices' asks wait with it and with the developer, the rounds
// per slice and phase, and its cost beside its slices', made by `leadStats` and shown by `sameboard stats --lead`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import {
  askDeveloper,
  claimNextReadyTask,
  endSideRun,
  passLeftAsks,
  setSetting,
  sideWakeLead,
  createTask,
  createTaskForAgent,
  getTask,
  leadStats,
  NotALeadError,
  openDatabase,
  passToDeveloper,
  readyTask,
  answerTaskForLead,
  approvePullRequest,
  closeTask,
  registerPullRequest,
  tellTask,
  UnknownTaskError,
  wakeLead,
  writeAgentDoc,
  type AskKind,
} from "../src/core/index.js";
import { APPROVED } from "../src/core/approval.js";
import { isAutomaticAnswer, leadWakeAnswer, LEFT_ASK_WORDS, sideWakeLine, sideWakeMessage } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_SENT_BACK, BEFORE_VERDICT } from "./asks.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const MIN = 60_000;
const BASE = Date.parse("2026-12-06T12:00:00.000Z");
const at = (minutes: number) => new Date(BASE + minutes * MIN).toISOString();
/** The local day of a time, as the store's days are shown. */
const dayOf = (minutes: number) => {
  const d = new Date(BASE + minutes * MIN);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-lead-stats-"));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const doing = (id: number) => expect(claimNextReadyTask(db)).toMatchObject({ id });
const waits = (lead: number) => askDeveloper(db, lead, "waiting for the slices", "waiting");
/** The slice, Ready, starts and asks. */
function asks(slice: number, kind: AskKind, text: string): void {
  if (getTask(db, slice).state === "backlog") readyTask(db, slice);
  doing(slice);
  if (kind === "handback") writeAgentDoc(db, slice, "task", "Findings", "what was found");
  askDeveloper(db, slice, text, kind);
}
/** sameboard wakes the waiting lead, which is claimed. */
function wake(lead: number): void {
  expect(wakeLead(db, lead, leadWakeAnswer)).toBeDefined();
  doing(lead);
}
const stamp = (table: string, id: number, column: string, minutes: number) =>
  db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(at(minutes), id);
/** A slice's asks and their answers, in order. */
const asksOf = (slice: number) =>
  db
    .prepare(
      `SELECT q.id, d.id AS answer FROM messages q LEFT JOIN messages d ON d.answers = q.id
       WHERE q.task_id = ? AND q.kind = 'question' ORDER BY q.id`,
    )
    .all(slice) as { id: number; answer: number | null }[];
const run = (task: number, cost: number) =>
  db
    .prepare(
      `INSERT INTO runs (task_id, session_id, ended_at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
       VALUES (?, ?, ?, 'opus', 1000, 2000, 30000, 400, ?)`,
    )
    .run(task, `session-${task}`, at(0), cost);

/**
 * A lead and two slices, with the times written in minutes from BASE:
 * - slice A: a plan at 0 the lead sent back at 10; a plan at 20 passed on at 30, approved by you at 50;
 *   a hand-back at 100 the lead sent back at 160, a limit hold from 120 to 150 inside; a hand-back at 200
 *   passed on at 205, still open.
 * - slice B, the next day: a question at 1440 the lead answered at 1444; a plan at 1500 passed on at 1502,
 *   corrected by you at 1532.
 * Costs: the lead $3, A $1, B $0.50.
 */
function store(): { lead: number; a: number; b: number } {
  const lead = createTask(db, "lead the tags", work, "lead").id;
  doing(lead);
  const a = createTaskForAgent(db, lead, { title: "Slice A", description: "contract A", type: "investigator" }).id;
  const b = createTaskForAgent(db, lead, { title: "Slice B", description: "contract B", type: "investigator" }).id;
  waits(lead);
  asks(a, "plan", "plan 1");
  wake(lead);
  answerTaskForLead(db, lead, a, "Add the tests the contract names.", "sent_back");
  waits(lead);
  asks(a, "plan", "plan 2");
  wake(lead);
  passToDeveloper(db, lead, a, "It fits the contract.");
  waits(lead);
  tellTask(db, a, APPROVED);
  asks(a, "handback", "done");
  wake(lead);
  answerTaskForLead(db, lead, a, "Criterion 2 is unproved.", "sent_back");
  waits(lead);
  asks(a, "handback", "done again");
  wake(lead);
  passToDeveloper(db, lead, a, "Every criterion is met.");
  waits(lead);
  asks(b, "question", "Tabs or spaces?");
  wake(lead);
  answerTaskForLead(db, lead, b, "Spaces.");
  waits(lead);
  asks(b, "plan", "plan");
  wake(lead);
  passToDeveloper(db, lead, b, "It fits.");
  waits(lead);
  tellTask(db, b, "Name the option --tags.");

  db.exec("DROP TRIGGER messages_passed_once"); // the test moves the times it was passed on
  const [aPlan1, aPlan2, aBack1, aBack2] = asksOf(a);
  stamp("messages", aPlan1!.id, "created_at", 0);
  stamp("messages", aPlan1!.answer!, "created_at", 10);
  stamp("messages", aPlan2!.id, "created_at", 20);
  stamp("messages", aPlan2!.id, "passed_at", 30);
  stamp("messages", aPlan2!.answer!, "created_at", 50);
  stamp("messages", aBack1!.id, "created_at", 100);
  stamp("messages", aBack1!.answer!, "created_at", 160);
  stamp("messages", aBack2!.id, "created_at", 200);
  stamp("messages", aBack2!.id, "passed_at", 205);
  expect(aBack2!.answer).toBeNull();
  const [bQuestion, bPlan] = asksOf(b);
  stamp("messages", bQuestion!.id, "created_at", 1440);
  stamp("messages", bQuestion!.answer!, "created_at", 1444);
  stamp("messages", bPlan!.id, "created_at", 1500);
  stamp("messages", bPlan!.id, "passed_at", 1502);
  stamp("messages", bPlan!.answer!, "created_at", 1532);

  const hold = db.prepare("INSERT INTO holds (kind, limit_key, since, until, lifted_at) VALUES (?, 'five_hour', ?, ?, ?)");
  hold.run("limit", at(120), at(150), null);
  // Neither counts: a threshold holds only tasks never started, and this turns hold was lifted before any wait.
  hold.run("threshold", at(0), at(2000), null);
  hold.run("turns", at(1000), at(3000), at(1001));
  run(lead, 3);
  run(a, 1);
  run(b, 0.5);
  return { lead, a, b };
}

describe("leadStats", () => {
  it("measures the waits with the lead and with you, the rounds per slice and the cost, as set up", () => {
    const { lead, a, b } = store();
    const s = leadStats(db, lead, { isAutomatic: isAutomaticAnswer });
    expect(s.lead).toMatchObject({ id: lead, title: "lead the tags" });
    expect(s.slices).toBe(2);
    expect(s.asks).toBe(6);

    // With the lead: 10, 10, 60 (30 under the hold), 5 (to its passing at 205), 4 and 2 minutes.
    expect(s.withLead).toMatchObject({
      all: { asks: 6, medianMs: 7.5 * MIN, p90Ms: 60 * MIN, longestMs: 60 * MIN, totalMs: 91 * MIN },
      heldMs: 30 * MIN,
      withoutHolds: { asks: 6, medianMs: 7.5 * MIN, p90Ms: 30 * MIN, longestMs: 30 * MIN, totalMs: 61 * MIN },
      open: 0,
      answeredElsewhere: 0,
    });
    // Per local day of the ask, worked out from the times set up.
    const dealt = [
      { asked: 0, ms: 10, held: 0 },
      { asked: 20, ms: 10, held: 0 },
      { asked: 100, ms: 60, held: 30 },
      { asked: 200, ms: 5, held: 0 },
      { asked: 1440, ms: 4, held: 0 },
      { asked: 1500, ms: 2, held: 0 },
    ];
    const days = [...new Set(dealt.map((d) => dayOf(d.asked)))].sort();
    expect(s.withLead!.byDay.map((d) => [d.day, d.asks, d.totalMs, d.heldMs])).toEqual(
      days.map((day) => {
        const of = dealt.filter((d) => dayOf(d.asked) === day);
        return [day, of.length, of.reduce((x, d) => x + d.ms, 0) * MIN, of.reduce((x, d) => x + d.held, 0) * MIN];
      }),
    );

    // With you: 20 and 30 minutes; the second hand-back is still open.
    expect(s.withDeveloper).toEqual({
      passed: 3,
      answered: { asks: 2, medianMs: 25 * MIN, p90Ms: 30 * MIN, longestMs: 30 * MIN, totalMs: 50 * MIN },
      open: 1,
      closed: 0,
      automatic: 0,
      byKind: [{ kind: "plan", answered: 2, approved: 1 }],
      bySameboard: 0,
    });

    expect(s.bySlice).toEqual([
      {
        id: a,
        project: "default",
        title: "Slice A",
        state: "attention",
        plan: { rounds: 2, sentBack: 1, corrected: 0 },
        handback: { rounds: 2, sentBack: 1, corrected: 0 },
        questions: 0,
        costUsd: 1,
      },
      {
        id: b,
        project: "default",
        title: "Slice B",
        state: "ready",
        plan: { rounds: 1, sentBack: 0, corrected: 1 },
        handback: { rounds: 0, sentBack: 0, corrected: 0 },
        questions: 1,
        costUsd: 0.5,
      },
    ]);
    expect(s.cost).toEqual({
      lead: { input: 1000, output: 2000, cacheRead: 30000, cacheWrite: 400, costUsd: 3 },
      slices: { input: 2000, output: 4000, cacheRead: 60000, cacheWrite: 800, costUsd: 1.5 },
      leadShare: 2 / 3,
      perAskUsd: 0.5,
    });
    // It made no ask of its own: its waiting asks are not scoping.
    expect(s.scoping).toMatchObject({ asks: 0, open: 0, waitingMs: 0 });
    expect(s.recommendations).toBeNull();
  });

  it("empty parts: gives no figure for a lead with no slice, nor for slices that never asked, its scoping still made", () => {
    const lead = createTask(db, "lead alone", work, "lead").id;
    expect(leadStats(db, lead)).toMatchObject({
      scoping: { asks: 0, open: 0, toFirstSliceMs: null, waitingMs: 0 },
      recommendations: null,
      slices: 0,
      asks: 0,
      withLead: null,
      withDeveloper: null,
      bySlice: [],
      cost: null,
    });

    doing(lead);
    const slice = createTaskForAgent(db, lead, { title: "Quiet", description: "c", type: "investigator" }).id;
    const s = leadStats(db, lead);
    expect(s).toMatchObject({ slices: 1, asks: 0, withLead: null, withDeveloper: null, cost: null });
    expect(s.bySlice).toEqual([
      {
        id: slice,
        project: "default",
        title: "Quiet",
        state: "backlog",
        plan: { rounds: 0, sentBack: 0, corrected: 0 },
        handback: { rounds: 0, sentBack: 0, corrected: 0 },
        questions: 0,
        costUsd: null,
      },
    ]);
  });

  it("counts an ask still with the lead apart, and gives no wait figure before the lead dealt with one", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const slice = createTaskForAgent(db, lead, { title: "S", description: "c", type: "investigator" }).id;
    waits(lead);
    asks(slice, "plan", "plan");
    expect(leadStats(db, lead).withLead).toEqual({ all: null, heldMs: 0, withoutHolds: null, byDay: [], open: 1, closed: 0, answeredElsewhere: 0 });
    // You answered it before the lead did: not the lead's time.
    tellTask(db, slice, APPROVED);
    expect(leadStats(db, lead).withLead).toMatchObject({ all: null, open: 0, answeredElsewhere: 1 });
  });

  it("does not count as open a passed-on hand-back whose slice was approved and closed by the merge (task 484)", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const slice = createTaskForAgent(db, lead, { title: "S", description: "c", type: "builder" }).id;
    waits(lead);
    readyTask(db, slice);
    doing(slice);
    registerPullRequest(db, slice, "https://github.com/acme/tags/pull/7");
    askDeveloper(db, slice, "done, PR #7", "handback");
    wake(lead);
    passToDeveloper(db, lead, slice, "Every criterion is met.");
    db.prepare("UPDATE pull_requests SET head = ? WHERE task_id = ?").run("abc1234", slice); // as the check records it
    // Approve PR #7 sends no answer; the merge closes the slice Done.
    approvePullRequest(db, slice);
    closeTask(db, slice, "done", { merged: true });
    expect(getTask(db, slice).state).toBe("done");
    expect(leadStats(db, lead).withDeveloper).toMatchObject({ passed: 1, open: 0, closed: 1, answered: null });
  });

  it("does not count as with the lead an ask whose slice was closed before the lead acted (task 484)", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const slice = createTaskForAgent(db, lead, { title: "S", description: "c", type: "investigator" }).id;
    waits(lead);
    asks(slice, "plan", "plan");
    closeTask(db, slice, "dropped");
    expect(leadStats(db, lead).withLead).toEqual({ all: null, heldMs: 0, withoutHolds: null, byDay: [], open: 0, closed: 1, answeredElsewhere: 0 });
  });

  it("scoping: counts the lead's own asks before its first slice, the time to that slice and the part waiting for you", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const own = (text: string, minutes: number, answered: number, answer: string) => {
      const q = askDeveloper(db, lead, text);
      tellTask(db, lead, answer);
      stamp("messages", q.id, "created_at", minutes);
      stamp("messages", asksOf(lead).find((m) => m.id === q.id)!.answer!, "created_at", answered);
      doing(lead);
    };
    own("Outcome?", 5, 65, APPROVED);
    own("Boundaries?", 70, 130, APPROVED);
    own("Delegation?", 135, 200, "Keep plans for me.");
    const slice = createTaskForAgent(db, lead, { title: "S", description: "c", type: "investigator" }).id;
    stamp("tasks", lead, "started_at", 0);
    stamp("tasks", slice, "created_at", 210);
    own("Later, after the first slice", 300, 310, APPROVED);
    expect(leadStats(db, lead).scoping).toEqual({ asks: 3, open: 0, toFirstSliceMs: 210 * MIN, waitingMs: 185 * MIN });
  });

  it("scoping: a lead with no slice yet gives its asks so far and their wait up to now", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const first = askDeveloper(db, lead, "Outcome?");
    tellTask(db, lead, APPROVED);
    stamp("messages", first.id, "created_at", 10);
    stamp("messages", asksOf(lead)[0]!.answer!, "created_at", 40);
    doing(lead);
    const open = askDeveloper(db, lead, "Boundaries?");
    stamp("messages", open.id, "created_at", 50);
    stamp("tasks", lead, "started_at", 0);
    const s = leadStats(db, lead, { now: new Date(BASE + 80 * MIN) });
    expect(s.scoping).toEqual({ asks: 2, open: 1, toFirstSliceMs: null, waitingMs: 60 * MIN });
    expect(s).toMatchObject({ slices: 0, withLead: null, withDeveloper: null, cost: null });
  });

  it("recommendations: reads each decision you answered as the recommended option, another one, or your own words", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const options = [{ label: "One" }, { label: "Two" }, { label: "Three" }];
    askDeveloper(db, lead, "Two choices", "question", [
      { title: "Storage", options, recommended: 1 },
      { title: "Name", options, recommended: 2 },
    ]);
    tellTask(db, lead, { picks: [1, 3] });
    doing(lead);
    askDeveloper(db, lead, "All recommended", "question", [{ title: "Model", options, recommended: 3 }]);
    tellTask(db, lead, { picks: "recommended", comment: "and use opus for the last" });
    doing(lead);
    askDeveloper(db, lead, "In words", "question", [{ title: "Order", options, recommended: 1 }, { title: "Cut", options }]);
    tellTask(db, lead, "Neither: do it in one slice.");
    doing(lead);
    askDeveloper(db, lead, "One left out", "question", [{ title: "A", options, recommended: 1 }, { title: "B", options }]);
    tellTask(db, lead, { picks: [null, 2], comment: "A: my own way" });
    doing(lead);
    // A confirmation has no decision: not counted.
    askDeveloper(db, lead, "Read-back");
    tellTask(db, lead, APPROVED);
    doing(lead);
    // Still open: not counted.
    askDeveloper(db, lead, "Open", "question", [{ title: "X", options, recommended: 1 }]);
    // 1 and 3 of the first; the recommended of the second; two own words; B picked with no recommendation, A in words.
    expect(leadStats(db, lead).recommendations).toEqual({ decisions: 7, recommended: 2, another: 2, ownWords: 3 });
    const r = spawnSync(process.execPath, [CLI, "stats", "--lead", String(lead)], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    expect(r.stdout).toContain("Decisions: 7. The recommended option: 2. Another option: 2. Your own words: 3.\n");
    expect(r.stdout).toContain("Asks: 6 (1 still open). Waiting for your answers so far: ");
  });

  it("passes accepted: counts, per kind, the passed asks you answered with the approval text alone", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    // One slice per ask, each claimed again once answered, so that the next ask is the next slice's.
    const passes = (kind: AskKind, answer: string | null) => {
      const slice = createTaskForAgent(db, lead, { title: kind, description: "c", type: "investigator" }).id;
      waits(lead);
      asks(slice, kind, kind);
      wake(lead);
      passToDeveloper(db, lead, slice, "recommend");
      if (answer === null) return;
      tellTask(db, slice, answer);
      doing(slice);
    };
    passes("plan", ` ${APPROVED} `);
    passes("handback", APPROVED);
    passes("question", "Spaces.");
    passes("plan", "Approved, but rename it.");
    passes("handback", null);
    expect(leadStats(db, lead).withDeveloper!.byKind).toEqual([
      { kind: "plan", answered: 2, approved: 1 },
      { kind: "handback", answered: 1, approved: 1 },
      { kind: "question", answered: 1, approved: 0 },
    ]);
  });

  it("cost per ask: the lead's cost over its slices' asks, none without a lead's cost row or an ask", () => {
    const { lead } = store();
    expect(leadStats(db, lead).cost!.perAskUsd).toBe(0.5);
    db.prepare("DELETE FROM runs WHERE task_id = ?").run(lead);
    expect(leadStats(db, lead).cost).toMatchObject({ lead: null, leadShare: 0, perAskUsd: null });
    const r = spawnSync(process.execPath, [CLI, "stats", "--lead", String(lead)], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^The lead +- +none recorded$/m);
    expect(r.stdout).toContain("The lead's cost per slice ask: -.\n");
  });

  it("verdict recorded: the rounds sent back read the lead's verdict, not the round after it", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const slice = createTaskForAgent(db, lead, { title: "S", description: "c", type: "investigator" }).id;
    waits(lead);
    asks(slice, "plan", "plan 1");
    wake(lead);
    answerTaskForLead(db, lead, slice, "Approved; write it again with the table, as you offered.", "approved");
    waits(lead);
    asks(slice, "plan", "plan 2");
    wake(lead);
    answerTaskForLead(db, lead, slice, "Fits.", "approved");
    waits(lead);
    asks(slice, "handback", "done");
    wake(lead);
    answerTaskForLead(db, lead, slice, "Criterion 1 is unproved.", "sent_back");
    expect(db.prepare("SELECT verdict FROM messages WHERE answered_by = ? ORDER BY id").all(lead)).toEqual([
      { verdict: "approved" },
      { verdict: "approved" },
      { verdict: "sent_back" },
    ]);
    // Inferred, the first plan would be sent back (another followed) and the hand-back not (none followed yet).
    expect(leadStats(db, lead).bySlice[0]).toMatchObject({ plan: { rounds: 2, sentBack: 0 }, handback: { rounds: 1, sentBack: 1 } });
    // Fixed once written.
    expect(() => db.prepare("UPDATE messages SET verdict = 'sent_back' WHERE answered_by = ?").run(lead)).toThrow("a message keeps its task, kind and question");
    // Only on a lead's answer.
    expect(() => db.prepare("UPDATE messages SET verdict = NULL").run()).toThrow();
  });

  it("is schema step 56: a store from before it is upgraded, its lead's answers kept with no verdict", () => {
    const { lead, a } = store();
    db.exec(BEFORE_VERDICT);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT DISTINCT verdict FROM messages").all()).toEqual([{ verdict: null }]);
    expect(leadStats(db, lead).bySlice.find((b) => b.id === a)).toMatchObject({ plan: { sentBack: 1 }, handback: { sentBack: 1 } });
  });

  it("old answers inferred: a lead's answer recorded before the verdict keeps today's inference", () => {
    const { lead, a } = store();
    db.exec("DROP TRIGGER messages_fixed"); // the test makes the answers as old ones were stored
    db.prepare("UPDATE messages SET verdict = NULL").run();
    // Plan 1 and hand-back 1 were each followed by another round: sent back, as with their verdicts.
    expect(leadStats(db, lead).bySlice.find((b) => b.id === a)).toMatchObject({ plan: { sentBack: 1 }, handback: { sentBack: 1 } });
    // With its verdict back on the first plan only: approved there, the hand-back still inferred.
    const [plan1] = asksOf(a);
    db.prepare("UPDATE messages SET verdict = 'approved' WHERE id = ?").run(plan1!.answer);
    expect(leadStats(db, lead).bySlice.find((b) => b.id === a)).toMatchObject({ plan: { sentBack: 0 }, handback: { sentBack: 1 } });
  });

  it("counts apart an ask sameboard passed on, its lead having left it twice: not among the lead's passes nor its accepted ones (task 499)", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const mine = createTaskForAgent(db, lead, { title: "Passed by the lead", description: "c", type: "investigator" }).id;
    const left = createTaskForAgent(db, lead, { title: "Left by the lead", description: "c", type: "investigator" }).id;
    waits(lead);
    asks(mine, "plan", "plan");
    wake(lead);
    passToDeveloper(db, lead, mine, "recommend");
    askDeveloper(db, lead, "Which colour?");
    asks(left, "plan", "plan");
    setSetting(db, "lead.side-wake", "on", { level: "project", project: "default" });
    for (let i = 0; i < 3; i++) {
      expect(sideWakeLead(db, lead, sideWakeMessage, sideWakeLine)).toBeDefined();
      doing(lead);
      expect(endSideRun(db, lead)).toBe(true);
    }
    expect(passLeftAsks(db, lead, LEFT_ASK_WORDS).map((a) => a.taskId)).toEqual([left]);
    tellTask(db, mine, APPROVED);
    tellTask(db, left, APPROVED);
    const d = leadStats(db, lead).withDeveloper!;
    expect(d).toMatchObject({ passed: 1, open: 0, bySameboard: 1, byKind: [{ kind: "plan", answered: 1, approved: 1 }] });
    expect(d.answered!.asks).toBe(1);
    const r = spawnSync(process.execPath, [CLI, "stats", "--lead", String(lead)], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Passed on: 1.\n");
    expect(r.stdout).toContain('Answered "Approved." alone: 1 of 1 plan.\n');
    expect(r.stdout).toContain("Passed on by sameboard, its lead having left them after two send-backs (not counted above): 1.\n");
  });

  it("with only an ask sameboard passed on, says the lead passed none and gives sameboard's line (task 499)", () => {
    const lead = createTask(db, "lead", work, "lead").id;
    doing(lead);
    const left = createTaskForAgent(db, lead, { title: "Left by the lead", description: "c", type: "investigator" }).id;
    readyTask(db, left);
    askDeveloper(db, lead, "Which colour?");
    asks(left, "question", "Tabs or spaces?");
    setSetting(db, "lead.side-wake", "on", { level: "project", project: "default" });
    for (let i = 0; i < 3; i++) {
      sideWakeLead(db, lead, sideWakeMessage, sideWakeLine);
      doing(lead);
      endSideRun(db, lead);
    }
    passLeftAsks(db, lead, LEFT_ASK_WORDS);
    expect(leadStats(db, lead).withDeveloper).toMatchObject({ passed: 0, answered: null, bySameboard: 1, byKind: [] });
    const r = spawnSync(process.execPath, [CLI, "stats", "--lead", String(lead)], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    expect(r.stdout).toContain("The lead has passed no ask on to you.\nPassed on by sameboard, its lead having left them after two send-backs (not counted above): 1.\n");
  });

  it("is schema step 57: a store from before it is upgraded, every ask passed so far the lead's and none sent back", () => {
    const { lead } = store();
    const before = leadStats(db, lead).withDeveloper;
    db.exec(BEFORE_SENT_BACK);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT DISTINCT sent_back, passed_by_sameboard FROM messages").all()).toEqual([{ sent_back: 0, passed_by_sameboard: 0 }]);
    expect(leadStats(db, lead).withDeveloper).toEqual(before);
    // Only a question counts send-backs, and only a passed one is passed by sameboard.
    expect(() => db.prepare("UPDATE messages SET sent_back = 1 WHERE kind <> 'question'").run()).toThrow();
    expect(() => db.prepare("UPDATE messages SET passed_by_sameboard = 1 WHERE passed_at IS NULL").run()).toThrow();
  });

  it("refuses a task that is not a lead, and an unknown one", () => {
    const task = createTask(db, "build", work, "investigator").id;
    expect(() => leadStats(db, task)).toThrow(NotALeadError);
    expect(() => leadStats(db, 9999)).toThrow(UnknownTaskError);
  });
});

describe("sameboard stats --lead", () => {
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };

  it("prints the lead's figures", () => {
    const { lead, a, b } = store();
    const r = cli("stats", "--lead", String(lead));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Lead default#${lead}: lead the tags\n`);
    expect(r.out).toContain("\n2 slices, 6 asks.\n");
    expect(r.out).toMatch(/^All +6 +7 min 30 s +1 h +1 h +1 h 31 min +30 min$/m);
    expect(r.out).toMatch(/^All, holds left out +6 +7 min 30 s +30 min +30 min +1 h 1 min$/m);
    expect(r.out).toMatch(/^2 +25 min +30 min +30 min +50 min$/m);
    expect(r.out).toContain("Passed on: 3. Still open: 1.\n");
    expect(r.out).toMatch(new RegExp(`^default#${a} +attention +2 \\(1/0\\) +2 \\(1/0\\) +0 +≈ \\$1\\.00 +Slice A$`, "m"));
    expect(r.out).toMatch(new RegExp(`^default#${b} +ready +1 \\(0/1\\) +- +1 +≈ \\$0\\.50 +Slice B$`, "m"));
    expect(r.out).toMatch(/^The lead +≈ \$3\.00 +2k out · 1\.4k in · 30k cached$/m);
    expect(r.out).toContain("The lead's share: 67%.\n");
    expect(r.out).toContain("The lead's cost per slice ask: ≈ $0.50.\n");
    expect(r.out).toContain('Answered "Approved." alone: 1 of 2 plans.\n');
  });

  it("says apart a passed-on ask whose slice closed without an answer, not as still open (task 484)", () => {
    const { lead, a } = store();
    closeTask(db, a, "dropped");
    const r = cli("stats", "--lead", String(lead));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Passed on: 3. Left without an answer, the slice closed: 1.\n");
    expect(r.out).not.toContain("Still open");
  });

  it("empty parts: prints the scoping of a lead with no slice yet, and says there is nothing else to measure rather than printing zeros", () => {
    const lead = createTask(db, "lead alone", work, "lead").id;
    let r = cli("stats", "--lead", String(lead));
    expect(r).toEqual({
      out:
        `Lead default#${lead}: lead alone\n\nScoping (its own asks so far, no slice yet)\n\nIt made no ask of its own.\n` +
        "\nRecommendations (the decisions of its own asks you answered)\n\nYou have answered no decision of its asks yet.\n" +
        "\nIt has created no slice yet: nothing else to measure.\n",
      err: "",
      code: 0,
    });

    doing(lead);
    createTaskForAgent(db, lead, { title: "Quiet", description: "c", type: "investigator" });
    r = cli("stats", "--lead", String(lead));
    expect(r.code).toBe(0);
    expect(r.out).toContain("No slice has asked yet.\n");
    expect(r.out).toContain("The lead has passed no ask on to you.\n");
    expect(r.out).toContain("No usage recorded yet for the lead or its slices.\n");
    expect(r.out).toMatch(/^It made no ask of its own\. Start to first slice: [^,]+\.$/m);
  });

  it("refuses a task that is not a lead, an unknown task, a word, and --days or --project beside it", () => {
    const task = createTask(db, "build", work, "investigator").id;
    expect(cli("stats", "--lead", String(task))).toEqual({
      out: "",
      err: `default#${task} is not a lead task: only a lead has slices to measure.\n`,
      code: 1,
    });
    expect(cli("stats", "--lead", "9999")).toEqual({ out: "", err: "Task 9999 does not exist.\n", code: 1 });
    expect(cli("stats", "--lead", "two")).toEqual({ out: "", err: '--lead takes a task number, not "two".\n', code: 1 });
    expect(cli("stats", "--lead", String(task), "--days", "3").code).toBe(1);
    expect(cli("stats", "--lead", String(task), "--project", "default").err).toContain("takes no --days or --project");
  });
});
