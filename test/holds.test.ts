import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
  recordHoldAllHolds,
  recordThresholdHolds,
  waitingOverThreshold,
  setSetting,
  tellTask,
  thresholdHold,
  holdShare,
  shownHold,
} from "../src/core/index.js";
import { heldLine, holdAllLine, holdAllNotification, holdText, noAskHeldLine, thresholdLine, thresholdNotification } from "../src/daemon/messages.js";
import { BEFORE_HOLDS, BEFORE_HOLD_ALL, BEFORE_HOLD_KIND } from "./asks.js";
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
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 52 });
    expect(getTask(db, 1).description).toBe("kept");
    expect(rows()).toEqual([]);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("the kind of a hold", () => {
  it("is a schema step that keeps the holds before it as a limit's", () => {
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    db.exec(BEFORE_HOLD_KIND);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 52 });
    expect(db.prepare("SELECT kind, limit_key FROM holds").all()).toEqual([{ kind: "limit", limit_key: "five_hour" }]);
    expect(activeHold(db, NOW)).toMatchObject({ kind: "limit", key: "five_hour" });
  });

  it("refuses a kind it does not know", () => {
    expect(() => db.prepare("INSERT INTO holds (kind, limit_key, since, until) VALUES ('other', 'five_hour', ?, ?)").run(NOW.toISOString(), NOW.toISOString())).toThrow(/CHECK/);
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

// Thresholds that hold tasks never started before the limit (S6 of cost-tracking#119, task 278).
describe("a threshold hold", () => {
  const usage = (key: string, used: number, resetsIn: number, status = "allowed") =>
    recordClaudeUsage(db, [{ key, used, resetsAt: seconds(later(resetsIn)), status }], NOW);
  const setAt = (key: string, value: number) => setSetting(db, key, String(value), { level: "user" });

  it("holds the 5-hour window at or over usage.hold-at (default 90) until its reset, as a hold of its own kind", () => {
    usage("five_hour", 0.89, HOUR);
    expect(recordThresholdHolds(db, NOW)).toEqual([]);
    usage("five_hour", 0.9, HOUR);
    const [made] = recordThresholdHolds(db, NOW);
    expect(made).toMatchObject({ created: true, hold: { kind: "threshold", key: "five_hour", name: "5-hour", until: later(HOUR).toISOString() } });
    expect(thresholdHold(db, NOW)?.id).toBe(made!.hold.id);
    // It holds no start of a begun task: the gate of everything stays the limit's.
    expect(activeHold(db, NOW)).toBeUndefined();
    expect(shownHold(db, NOW)?.kind).toBe("threshold");
    expect(holdShare(db, made!.hold, NOW)).toBe(90);
  });

  it("is told once: later polls join it, and a reset seen later extends it", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 0.6, HOUR);
    const first = recordThresholdHolds(db, NOW)[0]!.hold;
    expect(recordThresholdHolds(db, later(1000))).toEqual([{ created: false, hold: first }]);
    usage("five_hour", 0.7, 2 * HOUR);
    expect(recordThresholdHolds(db, later(2000))).toEqual([{ created: false, hold: { ...first, until: later(2 * HOUR).toISOString() } }]);
    expect(rows()).toHaveLength(1);
  });

  it("never holds at a threshold of 100, the default of the weekly windows, before a rejection", () => {
    usage("five_hour", 1, HOUR);
    usage("seven_day", 1, 50 * HOUR);
    setAt("usage.hold-at", 100);
    expect(recordThresholdHolds(db, NOW)).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("holds the weekly windows, weekly and Fable weekly, by usage.hold-at-weekly", () => {
    setAt("usage.hold-at-weekly", 80);
    usage("seven_day", 0.8, 50 * HOUR);
    usage("seven_day_overage_included", 0.85, 60 * HOUR);
    usage("five_hour", 0.85, HOUR);
    expect(recordThresholdHolds(db, NOW).map((h) => [h.hold.key, h.hold.name])).toEqual([
      ["seven_day", "Weekly"],
      ["seven_day_overage_included", "Fable weekly"],
    ]);
    expect(thresholdHold(db, NOW)?.key).toBe("seven_day_overage_included");
  });

  it("ends by itself at the window's reset, and holds nothing on a window whose reset has passed", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 0.6, HOUR);
    recordThresholdHolds(db, NOW);
    expect(thresholdHold(db, later(HOUR - 1))).toBeDefined();
    expect(thresholdHold(db, later(HOUR))).toBeUndefined();
    expect(recordThresholdHolds(db, later(HOUR))).toEqual([]);
    expect(rows()).toHaveLength(1);
  });

  it("reads the setting live: raised over the share, it ends the hold at once; lowered again, a new one is told", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 0.6, HOUR);
    recordThresholdHolds(db, NOW);
    setAt("usage.hold-at", 70);
    expect(recordThresholdHolds(db, later(1000))).toEqual([]);
    expect(thresholdHold(db, later(1000))).toBeUndefined();
    setAt("usage.hold-at", 60);
    expect(recordThresholdHolds(db, later(2000))).toMatchObject([{ created: true }]);
  });

  it("is lifted with every hold, and that window is not held again before its reset (m7)", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 0.6, HOUR);
    recordThresholdHolds(db, NOW);
    expect(liftHold(db, later(1000)).map((h) => h.kind)).toEqual(["threshold"]);
    usage("five_hour", 0.8, HOUR);
    expect(recordThresholdHolds(db, later(2000))).toEqual([]);
    expect(thresholdHold(db, later(2000))).toBeUndefined();
    // The next window holds again.
    recordClaudeUsage(db, [{ key: "five_hour", used: 0.7, resetsAt: seconds(later(6 * HOUR)), status: "allowed" }], later(HOUR + 1000));
    expect(recordThresholdHolds(db, later(HOUR + 2000))).toMatchObject([{ created: true }]);
  });

  it("is not made while a limit hold acts on that window, nor after a lift of that limit's hold before its reset (m7)", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 1, HOUR, "rejected");
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    expect(recordThresholdHolds(db, NOW)).toEqual([]);
    liftHold(db, later(1000));
    expect(recordThresholdHolds(db, later(2000))).toEqual([]);
  });

  it("holds a window rejected with no limit hold on it, unless an agent at work reported it, whose run's end decides", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 1, HOUR, "rejected");
    expect(recordThresholdHolds(db, NOW, new Set(["five_hour"]))).toEqual([]);
    expect(recordThresholdHolds(db, later(1000))).toMatchObject([{ created: true, hold: { kind: "threshold", key: "five_hour" } }]);
  });

  it("says a waiting window over its threshold holds new tasks, with no row, unless lifted or under its threshold", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 1, HOUR, "rejected");
    const waiting = new Set(["five_hour"]);
    expect(waitingOverThreshold(db, waiting, NOW)).toBe(true);
    expect(waitingOverThreshold(db, new Set(), NOW)).toBe(false);
    expect(rows()).toEqual([]);
    setAt("usage.hold-at", 100);
    expect(waitingOverThreshold(db, waiting, NOW)).toBe(false);
    setAt("usage.hold-at", 50);
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    liftHold(db, later(1000));
    expect(waitingOverThreshold(db, waiting, later(2000))).toBe(false);
  });

  it("holds a window over its threshold while a limit hold acts on another window", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 1, HOUR, "rejected");
    recordHold(db, { key: "seven_day", resetsAt: seconds(later(50 * HOUR)) }, NOW);
    expect(recordThresholdHolds(db, NOW)).toMatchObject([{ created: true, hold: { key: "five_hour" } }]);
  });

  it("takes a lift of a limit hold under `unknown` as a lift of every window, until that hold's end (m7)", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 0.6, 2 * HOUR);
    recordHold(db, {}, NOW);
    expect(recordThresholdHolds(db, NOW)).toEqual([]);
    liftHold(db, later(1000));
    expect(recordThresholdHolds(db, later(2000))).toEqual([]);
    // That hold's end (an hour, m6) passed, the window is held again before its own reset.
    expect(recordThresholdHolds(db, later(HOUR + 1000))).toMatchObject([{ created: true }]);
  });

  it("lets a limit reached while it stands hold everything, apart from it", () => {
    setAt("usage.hold-at", 50);
    usage("five_hour", 0.6, HOUR);
    const threshold = recordThresholdHolds(db, NOW)[0]!.hold;
    const { hold, created } = recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, later(1000));
    expect(created).toBe(true);
    expect(hold.id).not.toBe(threshold.id);
    expect(activeHold(db, later(2000))?.kind).toBe("limit");
    expect(shownHold(db, later(2000))?.kind).toBe("limit");
  });

  it("stops the third pass of the pick only: answered, retried and interrupted tasks start, a task never started does not", () => {
    const fresh = createTask(db, "never started", home, "investigator");
    const busy = { dirs: [] };
    mkdirSync(join(home, "b"));
    const begun = createTask(db, "begun", join(home, "b"), "investigator");
    claimNextReadyTask(db, { dirs: [home] });
    interruptTask(db, begun.id);
    expect(claimNextReadyTask(db, busy, { neverStarted: false })?.id).toBe(begun.id);
    expect(claimNextReadyTask(db, busy, { neverStarted: false })).toBeUndefined();
    expect(getTask(db, fresh.id).state).toBe("ready");
    expect(claimNextReadyTask(db, busy)?.id).toBe(fresh.id);
  });

  it("is said `Held: <limit> at <n>%, starts after <time>`, with the share now rounded down", () => {
    const until = new Date(2026, 11, 16, 14, 2).toISOString();
    const now = new Date(2026, 11, 16, 12, 0);
    expect(thresholdLine({ name: "5-hour", until }, 92, now)).toBe("Held: 5-hour at 92%, starts after 14:02");
    expect(holdText({ kind: "threshold", name: "5-hour", until }, 92, now)).toBe("Held: 5-hour at 92%, starts after 14:02");
    expect(holdText({ kind: "limit", name: "5-hour", until }, 92, now)).toBe(heldLine({ name: "5-hour", until }, now));
    expect(thresholdNotification({ name: "5-hour", until }, 92, now)).toEqual({
      title: "attn — 5-hour window at 92%",
      message: "No new task starts until 14:02; answers and retries go on.",
    });
    usage("five_hour", 0.929, HOUR);
    expect(holdShare(db, { key: "five_hour" } as never, NOW)).toBe(92);
  });
});

// The hold of every start at `usage.hold-all-at` (task 345): the 5-hour window alone, answers and retries included.
describe("a hold of every start (usage.hold-all-at)", () => {
  const usage = (key: string, used: number, resetsIn: number, status = "allowed") =>
    recordClaudeUsage(db, [{ key, used, resetsAt: seconds(later(resetsIn)), status }], NOW);
  const setAt = (key: string, value: number) => setSetting(db, key, String(value), { level: "user" });

  it("is a schema step that keeps the holds before it, and widens the kinds to `all`", () => {
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    db.exec(BEFORE_HOLD_ALL);
    expect(() => db.prepare("INSERT INTO holds (kind, limit_key, since, until) VALUES ('all', 'five_hour', ?, ?)").run(NOW.toISOString(), NOW.toISOString())).toThrow(/CHECK/);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 52 });
    expect(db.prepare("SELECT kind, limit_key FROM holds").all()).toEqual([{ kind: "limit", limit_key: "five_hour" }]);
    db.prepare("INSERT INTO holds (kind, limit_key, since, until) VALUES ('all', 'five_hour', ?, ?)").run(NOW.toISOString(), NOW.toISOString());
  });

  it("holds nothing at its default of 100, whatever the share", () => {
    setAt("usage.hold-at", 100);
    usage("five_hour", 0.99, HOUR);
    expect(recordHoldAllHolds(db, NOW)).toEqual([]);
    expect(activeHold(db, NOW)).toBeUndefined();
  });

  it("holds every start while the 5-hour window is at or over it, until the reset, told once", () => {
    setAt("usage.hold-all-at", 80);
    usage("five_hour", 0.79, HOUR);
    expect(recordHoldAllHolds(db, NOW)).toEqual([]);
    usage("five_hour", 0.8, HOUR);
    const [made] = recordHoldAllHolds(db, NOW);
    expect(made).toMatchObject({ created: true, hold: { kind: "all", key: "five_hour", until: later(HOUR).toISOString() } });
    expect(recordHoldAllHolds(db, later(1000))).toEqual([{ created: false, hold: made!.hold }]);
    // The gate of everything: begun tasks are held too, and it is the hold shown.
    expect(activeHold(db, NOW)?.id).toBe(made!.hold.id);
    expect(shownHold(db, NOW)?.kind).toBe("all");
    expect(activeHold(db, later(HOUR))).toBeUndefined();
  });

  it("watches the 5-hour window alone", () => {
    setAt("usage.hold-all-at", 50);
    usage("seven_day", 0.9, 50 * HOUR);
    usage("seven_day_overage_included", 0.9, 50 * HOUR);
    expect(recordHoldAllHolds(db, NOW)).toEqual([]);
  });

  it("leaves a limit's hold first, and makes no threshold hold on the window it holds", () => {
    setAt("usage.hold-all-at", 80);
    usage("five_hour", 0.9, HOUR);
    recordHoldAllHolds(db, NOW);
    expect(recordThresholdHolds(db, NOW)).toEqual([]);
    recordHold(db, { key: "five_hour", resetsAt: seconds(later(HOUR)) }, NOW);
    expect(activeHold(db, NOW)?.kind).toBe("limit");
  });

  it("reads the setting live, and is lifted until the window's reset (m7)", () => {
    setAt("usage.hold-all-at", 80);
    usage("five_hour", 0.85, HOUR);
    recordHoldAllHolds(db, NOW);
    setAt("usage.hold-all-at", 90);
    expect(recordHoldAllHolds(db, later(1000))).toEqual([]);
    expect(activeHold(db, later(1000))).toBeUndefined();
    setAt("usage.hold-all-at", 80);
    expect(recordHoldAllHolds(db, later(2000))).toMatchObject([{ created: true }]);
    expect(liftHold(db, later(3000)).map((h) => h.kind)).toEqual(["all"]);
    expect(recordHoldAllHolds(db, later(4000))).toEqual([]);
    expect(activeHold(db, later(4000))).toBeUndefined();
  });

  it("is said `Held: 5-hour at <n>%, resumes after <time>`, and so is the line of an agent that stopped without asking", () => {
    const until = new Date(2026, 11, 16, 14, 2).toISOString();
    const now = new Date(2026, 11, 16, 12, 0);
    expect(holdAllLine({ name: "5-hour", until }, 95, now)).toBe("Held: 5-hour at 95%, resumes after 14:02");
    expect(holdText({ kind: "all", name: "5-hour", until }, 95, now)).toBe("Held: 5-hour at 95%, resumes after 14:02");
    expect(noAskHeldLine({ kind: "all", name: "5-hour", until }, now)).toBe(
      "The agent stopped without asking while attn holds every start (5-hour window at usage.hold-all-at); attn resumes it after 14:02.",
    );
    expect(holdAllNotification({ name: "5-hour", until }, 95, now)).toEqual({
      title: "attn — 5-hour window at 95%",
      message: "No task starts or resumes until 14:02; agents at work finish their turn, and held tasks resume by themselves then.",
    });
  });
});
