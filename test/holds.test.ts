import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  activeHold,
  askDeveloper,
  claimNextReadyTask,
  createTask,
  getTask,
  heldResumes,
  HOLD_FALLBACK_MS,
  holdTask,
  interruptTask,
  liftHold,
  listConversation,
  markHoldTold,
  openDatabase,
  recordClaudeUsage,
  recordHold,
  tellTask,
} from "../src/core/index.js";
import { heldLine, noAskHeldLine } from "../src/daemon/messages.js";
import { BEFORE_HOLDS } from "./asks.js";
import { RUN_HOME } from "./run-home.js";

// The holds of every start on a limit of the Claude subscription (S5 of cost-tracking#119, task 277).
let home: string;
let db: DatabaseSync;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "attn-holds-"));
  process.env.ATTN_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.ATTN_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const NOW = new Date("2026-12-16T01:45:10.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const seconds = (d: Date) => d.getTime() / 1000;
const HOUR = 3_600_000;
const rows = () => db.prepare("SELECT limit_key, since, until, told_at, lifted_at FROM holds ORDER BY id").all();

describe("the table holds", () => {
  it("is a schema step that upgrades a store from before it, its data kept", () => {
    createTask(db, "kept", home, "investigator");
    db.exec(BEFORE_HOLDS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 47 });
    expect(getTask(db, 1).description).toBe("kept");
    expect(rows()).toEqual([]);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("recording a hold", () => {
  it("holds until the reset time the run's lines gave, named by its limit", () => {
    const { hold, created } = recordHold(db, { key: "five_hour", resetsAt: seconds(later(4 * HOUR)) }, NOW);
    expect(created).toBe(true);
    expect(hold).toMatchObject({ key: "five_hour", name: "5-hour", since: NOW.toISOString(), until: later(4 * HOUR).toISOString(), toldAt: null, liftedAt: null });
    expect(activeHold(db, NOW)).toEqual(hold);
  });

  it("keeps one hold per limit: a later run on the same limit joins it, and extends it to a later reset without a new row", () => {
    const first = recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW).hold;
    markHoldTold(db, first.id, NOW);
    expect(recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, later(1000))).toMatchObject({ created: false, hold: { id: first.id } });
    expect(recordHold(db, { key: "five_hour" }, later(2000))).toMatchObject({ created: false, hold: { id: first.id, until: later(HOUR).toISOString() } });
    expect(recordHold(db, { key: "five_hour", resetsAt: seconds(later(2 * HOUR)) }, later(3000))).toMatchObject({ created: false, hold: { until: later(2 * HOUR).toISOString() } });
    expect(rows()).toEqual([{ limit_key: "five_hour", since: NOW.toISOString(), until: later(2 * HOUR).toISOString(), told_at: NOW.toISOString(), lifted_at: null }]);
  });

  it("holds another limit apart, as a hold of its own", () => {
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    expect(recordHold(db, { key: "seven_day", resetsAt: seconds(later(50 * HOUR)) }, NOW)).toMatchObject({ created: true, hold: { name: "Weekly" } });
    expect(activeHold(db, NOW)?.key).toBe("seven_day");
    expect(activeHold(db, later(2 * HOUR))?.key).toBe("seven_day");
  });

  it("with no reset time read, holds until the latest rejected limit's reset in claude_usage (m6)", () => {
    recordClaudeUsage(db, [
      { key: "five_hour", used: 1, resetsAt: seconds(later(3 * HOUR)), status: "rejected" },
      { key: "seven_day", used: 0.5, resetsAt: seconds(later(90 * HOUR)), status: "allowed" },
    ], NOW);
    expect(recordHold(db, {}, NOW).hold).toMatchObject({ key: "five_hour", until: later(3 * HOUR).toISOString() });
  });

  it("else for an hour, and a later run with no reset time joins that hold rather than adding an hour of its own (m6)", () => {
    const { hold } = recordHold(db, {}, NOW);
    expect(hold).toMatchObject({ key: "unknown", name: "Claude usage", until: later(HOUR_FALLBACK()).toISOString() });
    expect(recordHold(db, {}, later(30 * 60_000))).toMatchObject({ created: false, hold: { id: hold.id, until: later(HOUR).toISOString() } });
    expect(rows()).toHaveLength(1);
  });

  it("takes a reset time that is not ahead as unreadable, so the hold holds something", () => {
    recordClaudeUsage(db, [{ key: "five_hour", used: 1, resetsAt: seconds(later(-60_000)), status: "rejected" }], NOW);
    expect(recordHold(db, { key: "five_hour", resetsAt: seconds(later(-1000)) }, NOW).hold.until).toBe(later(HOUR).toISOString());
    expect(activeHold(db, later(1000))).toBeDefined();
  });

  it("ends by itself at its reset time, whatever claude_usage still says", () => {
    recordClaudeUsage(db, [{ key: "five_hour", used: 1, resetsAt: seconds(later(5 * HOUR)), status: "rejected" }], NOW);
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    expect(activeHold(db, later(HOUR - 1))).toBeDefined();
    expect(activeHold(db, later(HOUR))).toBeUndefined();
  });
});

describe("lifting a hold (m7)", () => {
  it("ends every acting hold; a new rejection then holds again", () => {
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    recordHold(db, { key: "seven_day", resetsAt: seconds(later(50 * HOUR)) }, NOW);
    expect(liftHold(db, later(1000)).map((h) => h.key)).toEqual(["seven_day", "five_hour"]);
    expect(activeHold(db, later(2000))).toBeUndefined();
    expect(liftHold(db, later(3000))).toEqual([]);
    expect(recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, later(4000))).toMatchObject({ created: true });
    expect(activeHold(db, later(5000))?.key).toBe("five_hour");
    expect(rows()).toHaveLength(3);
  });
});

describe("holding a task", () => {
  const hold = { name: "5-hour", until: later(HOUR).toISOString() };
  const start = () => {
    const t = createTask(db, "work", home, "investigator");
    const claimed = claimNextReadyTask(db)!;
    expect(claimed.id).toBe(t.id);
    return claimed;
  };

  it("puts a Doing task back to Ready on its session, with attn's line, not Failed", () => {
    const t = start();
    expect(holdTask(db, t.id, heldLine(hold, NOW))).toBe(true);
    const after = getTask(db, t.id);
    expect(after).toMatchObject({ state: "ready", sessionId: t.sessionId, failureReason: null });
    expect(listConversation(db, t.id).at(-1)).toMatchObject({ kind: "system", body: "Held: 5-hour limit reached, resumes after " + heldLine(hold, NOW).split("after ")[1] });
    expect(holdTask(db, t.id, heldLine(hold, NOW))).toBe(false);
  });

  it("forgets the session of a first start whose prompt was never taken", () => {
    const t = start();
    holdTask(db, t.id, heldLine(hold, NOW), { forgetSession: true });
    expect(getTask(db, t.id).sessionId).toBeNull();
  });

  it("leaves a task that asked as it is", () => {
    const t = start();
    askDeveloper(db, t.id, "Which?");
    expect(holdTask(db, t.id, heldLine(hold, NOW))).toBe(false);
    expect(getTask(db, t.id).state).toBe("attention");
  });

  it("marks the next claim as held, on the limit or for an agent that stopped without asking", () => {
    const a = start();
    const b = createTask(db, "more work", home, "investigator");
    expect(claimNextReadyTask(db)?.id).toBe(b.id);
    holdTask(db, a.id, heldLine(hold, NOW));
    holdTask(db, b.id, noAskHeldLine(hold, NOW));
    expect(heldResumes(db)).toEqual(new Map([[a.id, "limit"], [b.id, "no-ask"]]));
    expect(claimNextReadyTask(db)).toMatchObject({ id: a.id, retry: true, held: "limit" });
    expect(claimNextReadyTask(db)).toMatchObject({ id: b.id, retry: true, held: "no-ask" });
  });

  it("still marks it after another line of attn's or a message written meanwhile", () => {
    const t = start();
    holdTask(db, t.id, heldLine(hold, NOW));
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', 'Approval dismissed: moved')").run(t.id);
    tellTask(db, t.id, "and also this");
    expect(claimNextReadyTask(db)).toMatchObject({ id: t.id, held: "limit" });
  });

  it("no longer marks it once it was started since: an interruption later resumes it as any other", async () => {
    const t = start();
    holdTask(db, t.id, heldLine(hold, NOW));
    // Times are stored to the millisecond: the claim comes after the hold, as a poll after the reset does.
    await new Promise((r) => setTimeout(r, 5));
    expect(claimNextReadyTask(db)).toMatchObject({ id: t.id, held: "limit" });
    expect(interruptTask(db, t.id)).toBe(true);
    const again = claimNextReadyTask(db)!;
    expect(again).toMatchObject({ id: t.id, retry: true });
    expect(again.held).toBeUndefined();
  });

  it("carries the mark to a held task resumed with an answer it never took", () => {
    const t = start();
    const ask = askDeveloper(db, t.id, "Which?");
    db.prepare("INSERT INTO messages (task_id, kind, body, answers) VALUES (?, 'developer', 'That one.', ?)").run(t.id, ask.id);
    db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ?").run(t.id);
    const resumed = claimNextReadyTask(db)!;
    expect(resumed.resume?.answer).toBe("That one.");
    holdTask(db, t.id, heldLine(hold, NOW));
    expect(claimNextReadyTask(db)).toMatchObject({ id: t.id, held: "limit", resume: { answer: "That one." } });
  });
});

function HOUR_FALLBACK(): number {
  return HOLD_FALLBACK_MS;
}
