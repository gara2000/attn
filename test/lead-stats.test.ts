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
  createTask,
  createTaskForAgent,
  getTask,
  leadStats,
  NotALeadError,
  openDatabase,
  passToDeveloper,
  readyTask,
  answerTaskForLead,
  tellTask,
  UnknownTaskError,
  wakeLead,
  writeAgentDoc,
  type AskKind,
} from "../src/core/index.js";
import { APPROVED } from "../src/core/approval.js";
import { isAutomaticAnswer, leadWakeAnswer } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";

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
  answerTaskForLead(db, lead, a, "Add the tests the contract names.");
  waits(lead);
  asks(a, "plan", "plan 2");
  wake(lead);
  passToDeveloper(db, lead, a, "It fits the contract.");
  waits(lead);
  tellTask(db, a, APPROVED);
  asks(a, "handback", "done");
  wake(lead);
  answerTaskForLead(db, lead, a, "Criterion 2 is unproved.");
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
      automatic: 0,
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
    });
  });

  it("gives no figure for a lead with no slice, nor for slices that never asked", () => {
    const lead = createTask(db, "lead alone", work, "lead").id;
    expect(leadStats(db, lead)).toMatchObject({ slices: 0, asks: 0, withLead: null, withDeveloper: null, bySlice: [], cost: null });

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
    expect(leadStats(db, lead).withLead).toEqual({ all: null, heldMs: 0, withoutHolds: null, byDay: [], open: 1, answeredElsewhere: 0 });
    // You answered it before the lead did: not the lead's time.
    tellTask(db, slice, APPROVED);
    expect(leadStats(db, lead).withLead).toMatchObject({ all: null, open: 0, answeredElsewhere: 1 });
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
    expect(r.out).toContain(`Lead default#${lead}: lead the tags\n2 slices, 6 asks.\n`);
    expect(r.out).toMatch(/^All +6 +7 min 30 s +1 h +1 h +1 h 31 min +30 min$/m);
    expect(r.out).toMatch(/^All, holds left out +6 +7 min 30 s +30 min +30 min +1 h 1 min$/m);
    expect(r.out).toMatch(/^2 +25 min +30 min +30 min +50 min$/m);
    expect(r.out).toContain("Passed on: 3. Still open: 1.\n");
    expect(r.out).toMatch(new RegExp(`^default#${a} +attention +2 \\(1/0\\) +2 \\(1/0\\) +0 +≈ \\$1\\.00 +Slice A$`, "m"));
    expect(r.out).toMatch(new RegExp(`^default#${b} +ready +1 \\(0/1\\) +- +1 +≈ \\$0\\.50 +Slice B$`, "m"));
    expect(r.out).toMatch(/^The lead +≈ \$3\.00 +2k out · 1\.4k in · 30k cached$/m);
    expect(r.out).toContain("The lead's share: 67%.\n");
  });

  it("says there is nothing to measure rather than printing zeros", () => {
    const lead = createTask(db, "lead alone", work, "lead").id;
    let r = cli("stats", "--lead", String(lead));
    expect(r).toEqual({ out: `Lead default#${lead}: lead alone\nIt has created no slice yet: nothing to measure.\n`, err: "", code: 0 });

    doing(lead);
    createTaskForAgent(db, lead, { title: "Quiet", description: "c", type: "investigator" });
    r = cli("stats", "--lead", String(lead));
    expect(r.code).toBe(0);
    expect(r.out).toContain("No slice has asked yet.\n");
    expect(r.out).toContain("The lead has passed no ask on to you.\n");
    expect(r.out).toContain("No usage recorded yet for the lead or its slices.\n");
    expect(r.out).not.toMatch(/0 s/);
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
