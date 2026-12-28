import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { addProject, createTask, openDatabase, recordTurnUsage, taskUsage, taskUsageByModel, tokenCount, usageSummary, usageText, type ModelUsageSeen } from "../src/core/index.js";
import { BEFORE_RUNS } from "./asks.js";
import { RUN_HOME } from "./run-home.js";

// What each turn of an agent consumed (S1 of cost-tracking#119, task 272): the table `runs`,
// one row per result line and per model that grew, and the one wording of a total.
let home: string;
let db: DatabaseSync;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-runs-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
  createTask(db, "spend some tokens", home, "investigator");
  createTask(db, "another", home, "investigator");
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const at = (iso: string) => new Date(iso);
const model = (name: string, input: number, output: number, cacheRead: number, cacheWrite: number, costUsd: number): ModelUsageSeen => ({
  model: name,
  input,
  output,
  cacheRead,
  cacheWrite,
  costUsd,
});
const rows = () =>
  db
    .prepare(
      `SELECT task_id, session_id, ended_at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, num_turns, duration_ms
       FROM runs ORDER BY id`,
    )
    .all();

describe("recording a turn", () => {
  it("writes one row per model, the turn's count of turns and duration on the first only", () => {
    const written = recordTurnUsage(
      db,
      1,
      "s-1",
      { models: [model("fable", 3, 5_000, 1_100_000, 60_000, 4.5), model("haiku", 12, 800, 40_000, 9_000, 0.02)], turns: 7, durationMs: 61_000 },
      at("2026-12-16T10:00:00Z"),
    );
    expect(written).toBe(2);
    expect(rows()).toEqual([
      { task_id: 1, session_id: "s-1", ended_at: "2026-12-16T10:00:00.000Z", model: "fable", input_tokens: 3, output_tokens: 5_000, cache_read_tokens: 1_100_000, cache_write_tokens: 60_000, cost_usd: 4.5, num_turns: 7, duration_ms: 61_000 },
      { task_id: 1, session_id: "s-1", ended_at: "2026-12-16T10:00:00.000Z", model: "haiku", input_tokens: 12, output_tokens: 800, cache_read_tokens: 40_000, cache_write_tokens: 9_000, cost_usd: 0.02, num_turns: null, duration_ms: null },
    ]);
  });

  it("records a resumed session's later turn as its growth only, per model, a model that did not grow writing nothing", () => {
    recordTurnUsage(db, 1, "s-1", { models: [model("fable", 3, 5_000, 1_100_000, 60_000, 4.5), model("haiku", 12, 800, 40_000, 9_000, 0.02)], turns: 7 });
    // The next turn, in a resumed process: the figures are the session's so far.
    const written = recordTurnUsage(db, 1, "s-1", { models: [model("fable", 5, 6_000, 1_300_000, 70_000, 5.25), model("haiku", 12, 800, 40_000, 9_000, 0.02)], turns: 2, durationMs: 9_000 });
    expect(written).toBe(1);
    expect(rows()).toHaveLength(3);
    expect(rows()[2]).toMatchObject({ model: "fable", input_tokens: 2, output_tokens: 1_000, cache_read_tokens: 200_000, cache_write_tokens: 10_000, cost_usd: 0.75, num_turns: 2, duration_ms: 9_000 });
    expect(taskUsage(db, 1)).toEqual({ input: 17, output: 6_800, cacheRead: 1_340_000, cacheWrite: 79_000, costUsd: 5.27 });
  });

  it("adds nothing when the same line is recorded twice, whatever the float sums of its cost", () => {
    const line = { models: [model("m", 1, 10, 100, 1_000, 0.1 + 0.2)], turns: 1 };
    recordTurnUsage(db, 1, "s-1", { models: [model("m", 0, 5, 50, 500, 0.1)] });
    expect(recordTurnUsage(db, 1, "s-1", line)).toBe(1);
    expect(recordTurnUsage(db, 1, "s-1", line)).toBe(0);
    expect(rows()).toHaveLength(2);
    expect(rows().map((r) => (r as { cost_usd: number }).cost_usd)).toEqual([0.1, 0.2]);
    expect(taskUsage(db, 1)?.costUsd).toBe(0.3);
  });

  it("writes no row for a figure that went down, nor for a line that grew nothing", () => {
    recordTurnUsage(db, 1, "s-1", { models: [model("m", 10, 100, 1_000, 500, 1)] });
    expect(recordTurnUsage(db, 1, "s-1", { models: [model("m", 10, 50, 2_000, 600, 1.5)] })).toBe(0);
    expect(recordTurnUsage(db, 1, "s-1", { models: [model("m", 10, 100, 1_000, 500, 1)] })).toBe(0);
    expect(recordTurnUsage(db, 1, "s-1", { models: [] })).toBe(0);
    expect(recordTurnUsage(db, 1, "", { models: [model("m", 10, 200, 1_000, 500, 1)] })).toBe(0);
    expect(rows()).toHaveLength(1);
  });

  it("keeps sessions apart, and a task's total is the sum over all its sessions", () => {
    recordTurnUsage(db, 1, "s-1", { models: [model("m", 1, 100, 1_000, 10, 0.5)] });
    recordTurnUsage(db, 1, "s-2", { models: [model("m", 2, 200, 2_000, 20, 1)] });
    recordTurnUsage(db, 2, "s-3", { models: [model("m", 9, 900, 9_000, 90, 9)] });
    expect(taskUsage(db, 1)).toEqual({ input: 3, output: 300, cacheRead: 3_000, cacheWrite: 30, costUsd: 1.5 });
    expect(rows()).toHaveLength(3);
  });

  it("knows nothing of a task with no row", () => {
    expect(taskUsage(db, 1)).toBeUndefined();
  });

  it("is a schema step that upgrades a store from before it, its data kept", () => {
    db.exec(BEFORE_RUNS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 55 });
    expect(db.prepare("SELECT id, description FROM tasks ORDER BY id").all()).toEqual([
      { id: 1, description: "spend some tokens" },
      { id: 2, description: "another" },
    ]);
    expect(rows()).toEqual([]);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("the wording of a total", () => {
  it("gives the estimate, out, in (input and cache write) and cached (cache read)", () => {
    expect(usageText({ input: 2_000, output: 38_000, cacheRead: 11_000_000, cacheWrite: 1_198_000, costUsd: 4.689 })).toBe(
      "≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached",
    );
    // "in" is input plus cache write; "cached" is the cache read alone.
    expect(usageText({ input: 300, output: 5, cacheRead: 700, cacheWrite: 400, costUsd: 0 })).toBe("≈ $0.00 at API prices · 5 out · 700 in · 700 cached");
  });

  it("shortens counts, never saying a thousand of a unit", () => {
    expect([0, 999, 1_000, 1_049, 1_250, 9_949, 9_950, 38_400, 999_499, 999_950, 1_000_000, 1_234_567, 11_000_000, 999_999_999, 2_500_000_000].map(tokenCount)).toEqual([
      "0", "999", "1k", "1k", "1.3k", "9.9k", "10k", "38k", "999k", "1M", "1M", "1.2M", "11M", "1B", "2.5B",
    ]);
  });
});

describe("usage summary", () => {
  const record = (task: number, session: string, when: Date, ...models: ModelUsageSeen[]) => recordTurnUsage(db, task, session, { models }, when);

  it("says it is empty with no row", () => {
    const u = usageSummary(db);
    expect(u.empty).toBe(true);
    expect(u.byDay).toEqual([]);
    expect(u.today.totals.costUsd).toBe(0);
  });

  it("sums per project, local day (last 14), model and type; the median and total of a task's estimate", () => {
    const now = new Date(2026, 11, 17, 15, 0);
    const day = (back: number) => new Date(2026, 11, 17 - back, 10, 0);
    record(1, "s1", day(0), model("opus", 10, 1000, 5000, 100, 2));
    record(1, "s1", day(1), model("opus", 20, 2000, 6000, 100, 3), model("haiku", 1, 10, 0, 0, 0.5));
    record(2, "s2", day(13), model("haiku", 1, 10, 0, 0, 1));
    record(2, "s2b", day(14), model("haiku", 1, 10, 0, 0, 7));
    const u = usageSummary(db, { now });
    expect(u.empty).toBe(false);
    expect(u.total.costUsd).toBe(11.5);
    expect(u.today).toEqual({ day: "2026-12-17", totals: expect.objectContaining({ costUsd: 2, output: 1000 }), text: expect.stringMatching(/^≈ \$2\.00 at API prices · 1k out/) });
    expect(u.byDay.map((d) => [d.day, d.costUsd])).toEqual([["2026-12-17", 2], ["2026-12-16", 1.5], ["2026-12-04", 1]]);
    expect(u.byModel.map((m) => [m.model, m.costUsd])).toEqual([["haiku", 8.5], ["opus", 3]]);
    expect(u.byProject.map((p) => [p.project, p.costUsd])).toEqual([["default", 11.5]]);
    expect(u.byType).toEqual([{ type: "investigator", tasks: 2, medianUsd: 5.75, totalUsd: 11.5 }]);
  });

  it("puts a row near midnight UTC on the machine's local day, in the list and in today", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      record(1, "s1", at("2026-12-16T23:30:00Z"), model("opus", 1, 10, 0, 0, 2));
      const u = usageSummary(db, { now: at("2026-12-17T01:00:00Z") });
      expect(u.byDay.map((d) => [d.day, d.costUsd])).toEqual([["2026-12-17", 2]]);
      expect(u.today.day).toBe("2026-12-17");
      expect(u.today.totals.costUsd).toBe(2);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("limits every sum to one project's tasks when given one, and refuses an unknown project", () => {
    addProject(db, "demo");
    createTask(db, "in demo", home, "investigator", undefined, "ready", "demo");
    record(1, "s1", new Date(), model("opus", 1, 10, 0, 0, 2));
    record(3, "s3", new Date(), model("haiku", 1, 10, 0, 0, 5));
    const u = usageSummary(db, { project: "demo" });
    expect(u.total.costUsd).toBe(5);
    expect(u.byProject.map((p) => p.project)).toEqual(["demo"]);
    expect(u.byModel.map((m) => m.model)).toEqual(["haiku"]);
    expect(u.byType).toEqual([{ type: "investigator", tasks: 1, medianUsd: 5, totalUsd: 5 }]);
    expect(usageSummary(db).total.costUsd).toBe(7);
    expect(() => usageSummary(db, { project: "nope" })).toThrow();
  });
});

describe("taskUsageByModel", () => {
  it("gives each model's estimate, the costliest first, summed over sessions, and nothing without a row", () => {
    expect(taskUsageByModel(db, 1)).toEqual([]);
    recordTurnUsage(db, 1, "s1", { models: [model("haiku", 1, 1, 1, 1, 0.02), model("opus", 1, 1, 1, 1, 0.5)] });
    recordTurnUsage(db, 1, "s2", { models: [model("haiku", 1, 1, 1, 1, 0.02)] });
    expect(taskUsageByModel(db, 1)).toEqual([
      { model: "opus", estimate: "≈ $0.50" },
      { model: "haiku", estimate: "≈ $0.04" },
    ]);
    expect(taskUsageByModel(db, 2)).toEqual([]);
  });
});
