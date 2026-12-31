// "Your tasks" in `sameboard stats` (ADR 0018, decision 13, slice I of human-tasks#362): the times of the
// human tasks closed as Done, made by `flowStats` (`yours`) and shown by `sameboard stats`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import {
  addProject,
  backlogTask,
  closeTask,
  closedLine,
  createTask,
  flowStats,
  leadStats,
  openDatabase,
  PUT_BACK_LINE,
  PUT_BACK_TO_BACKLOG_LINE,
  readyTask,
  REOPENED_LINE,
  startTask,
  STARTED_LINE,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const NOW = new Date("2026-12-24T12:00:00.000Z");
const MIN = 60_000;
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * MIN).toISOString();

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-your-tasks-"));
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

/** A Done human task with its times written directly, in minutes around NOW; `lines` are its system lines. */
function done(created: number, closed: number, lines: [number, string][] = [], project?: string, type = "human"): number {
  const task = createTask(db, `task ${created}`, work, type, undefined, "ready", project);
  db.prepare("UPDATE tasks SET state = 'done', created_at = ?, state_since = ? WHERE id = ?").run(at(created), at(closed), task.id);
  for (const [minute, body] of lines) {
    db.prepare("INSERT INTO messages (task_id, kind, body, created_at) VALUES (?, 'system', ?, ?)").run(task.id, body, at(minute));
  }
  return task.id;
}
const stats = (options: { project?: string; days?: number } = {}) => flowStats(db, { now: NOW, ...options });
const CLOSED = closedLine("done", "you");

describe("Your tasks, in flowStats", () => {
  // Criterion 1
  it("gives each human task's time not started, in Doing and in total, and their sums", () => {
    const a = done(-300, -100, [[-250, STARTED_LINE], [-100, CLOSED]]);
    const b = done(-200, -20, [[-150, STARTED_LINE], [-50, CLOSED]]);
    const { yours } = stats();
    expect(yours.tasks.map((t) => [t.id, t.totalMs, t.notStartedMs, t.doingMs])).toEqual([
      [a, 200 * MIN, 50 * MIN, 150 * MIN],
      [b, 180 * MIN, 50 * MIN, 100 * MIN],
    ]);
    expect(yours.total).toEqual({ totalMs: 380 * MIN, notStartedMs: 100 * MIN, doingMs: 250 * MIN });
  });

  // Criterion 2
  it("adds the two times in Doing of a task started, put back and started again", () => {
    done(-300, -10, [[-250, STARTED_LINE], [-200, PUT_BACK_LINE], [-100, STARTED_LINE], [-10, CLOSED]]);
    const [t] = stats().yours.tasks;
    expect(t).toMatchObject({ totalMs: 290 * MIN, notStartedMs: 50 * MIN, doingMs: 140 * MIN });
  });

  it("counts a task closed without a start as all not started, and a task never put back as in Doing to its close", () => {
    done(-100, -40, [[-40, CLOSED]]);
    done(-100, -40, [[-70, STARTED_LINE], [-40, CLOSED]]);
    const [never, started] = stats().yours.tasks;
    expect(never).toMatchObject({ totalMs: 60 * MIN, notStartedMs: 60 * MIN, doingMs: 0 });
    expect(started).toMatchObject({ notStartedMs: 30 * MIN, doingMs: 30 * MIN });
  });

  it("reads a reopened task by its last close, its first start and every time in Doing", () => {
    done(-300, -10, [[-250, STARTED_LINE], [-200, CLOSED], [-150, REOPENED_LINE], [-100, STARTED_LINE], [-10, CLOSED]]);
    const [t] = stats().yours.tasks;
    expect(t).toMatchObject({ totalMs: 290 * MIN, notStartedMs: 50 * MIN, doingMs: 140 * MIN });
  });

  it("counts only tasks closed Done inside the period", () => {
    done(-20000, -15000); // closed long ago
    const dropped = createTask(db, "dropped", work, "human", undefined, "backlog");
    closeTask(db, dropped.id, "dropped");
    expect(stats().yours.tasks).toEqual([]);
  });

  // Criterion 3
  it("leaves human tasks out of the agents' table and totals, and leaves those unchanged", () => {
    const agent = done(-120, -60, [], undefined, "investigator");
    db.prepare("UPDATE tasks SET started_at = ?, session_id = 'x' WHERE id = ?").run(at(-100), agent);
    const before = stats();
    done(-300, -100, [[-250, STARTED_LINE], [-100, CLOSED]]);
    const droppedHuman = createTask(db, "d", work, "human", undefined, "backlog");
    closeTask(db, droppedHuman.id, "dropped");
    const after = stats();
    expect(after.tasks.map((t) => t.id)).toEqual([agent]);
    expect(after.total).toEqual(before.total);
    expect(after.dropped).toBe(0);
    expect(after.tasks).toEqual(before.tasks);
  });

  it("applies --project to both", () => {
    addProject(db, "other");
    done(-100, -10, [[-50, STARTED_LINE], [-10, CLOSED]], "other");
    done(-100, -10, [[-50, STARTED_LINE], [-10, CLOSED]]);
    expect(stats({ project: "other" }).yours.tasks.map((t) => t.project)).toEqual(["other"]);
    expect(stats().yours.tasks).toHaveLength(2);
  });
});

describe("sameboard stats, Your tasks", () => {
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };

  // Criterion 4 and 1, in the output
  it("says so in a line when no human task is Done in the period", () => {
    const r = cli("stats");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Your tasks (tasks of the type human, done in the same period)\n\nNo task of yours closed as done in the last 7 days.\n");
  });

  it("prints the table with its sums", () => {
    const id = createTask(db, "Rotate the key", work, "human", undefined, "ready").id;
    db.prepare("UPDATE tasks SET state = 'done', created_at = ?, state_since = ? WHERE id = ?").run(new Date(Date.now() - 100 * MIN).toISOString(), new Date().toISOString(), id);
    db.prepare("INSERT INTO messages (task_id, kind, body, created_at) VALUES (?, 'system', ?, ?)").run(id, STARTED_LINE, new Date(Date.now() - 40 * MIN).toISOString());
    const r = cli("stats");
    expect(r.out).toMatch(/^Task +Total +Not started +In Doing *$/m);
    expect(r.out).toMatch(new RegExp(`^default#${id} +1 h 40 min +1 h +40 min +Rotate the key$`, "m"));
    expect(r.out).toMatch(/^Total +1 h 40 min +1 h +40 min *$/m);
    expect(r.out).toContain("No task closed as done in the last 7 days, all projects.\n");
  });
});

describe("sameboard stats --lead with a human slice", () => {
  // Criterion 5
  it("shows it with its cost as -", () => {
    const lead = createTask(db, "the lead", work, "lead").id;
    const slice = createTask(db, "Publish to npm", work, "human", undefined, "ready").id;
    db.prepare("UPDATE tasks SET created_by = ? WHERE id = ?").run(lead, slice);
    expect(leadStats(db, lead).bySlice).toMatchObject([{ id: slice, costUsd: null }]);
    const r = spawnSync(process.execPath, [CLI, "stats", "--lead", String(lead)], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    const lines = r.stdout.split("\n");
    const head = lines.find((l) => l.startsWith("Slice "))!;
    const row = lines.find((l) => l.startsWith(`default#${slice} `))!;
    const column = (line: string, name: string) => head.indexOf(name) === -1 ? "" : line.slice(head.indexOf(name), head.indexOf(name) + name.length).trim();
    expect(head).toMatch(/^Slice +State +Plan +Hand-back +Questions +Cost/);
    expect(column(row, "Cost")).toBe("-");
    expect(row).toMatch(/^default#\d+ +ready +- +- +0 +- +Publish to npm$/);
  });
});

describe("Your tasks, for a human task put back to the Backlog (S1 of dragging-tasks#476)", () => {
  // Criterion 6 of task 477: the time in the Backlog between two starts is not counted as Doing.
  it("reads a task gone Ready → Doing → Backlog → Ready → Doing → Done by the moves' own lines", () => {
    const id = createTask(db, "Write the launch story", work, "human", undefined, "ready").id;
    startTask(db, id);
    backlogTask(db, id);
    readyTask(db, id);
    startTask(db, id);
    closeTask(db, id, "done");
    // The moves' real lines, in order, dated in minutes around NOW.
    const lines = db.prepare("SELECT id, body FROM messages WHERE task_id = ? AND kind = 'system' ORDER BY id").all(id) as { id: number; body: string }[];
    expect(lines.map((l) => l.body)).toEqual([STARTED_LINE, PUT_BACK_TO_BACKLOG_LINE, STARTED_LINE, CLOSED]);
    const minutes = [-250, -200, -100, -10];
    lines.forEach((l, i) => db.prepare("UPDATE messages SET created_at = ? WHERE id = ?").run(at(minutes[i]!), l.id));
    db.prepare("UPDATE tasks SET created_at = ?, state_since = ? WHERE id = ?").run(at(-300), at(-10), id);
    const [t] = stats().yours.tasks;
    expect(t).toMatchObject({ id, totalMs: 290 * MIN, notStartedMs: 50 * MIN, doingMs: 140 * MIN });
  });
});
