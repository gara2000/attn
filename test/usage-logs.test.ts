import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createTask, openDatabase, taskUsage } from "../src/core/index.js";
import { readLog } from "../src/daemon/channel.js";
import { fillUsageFromLogs } from "../src/daemon/usage-logs.js";
import { RUN_HOME } from "./run-home.js";

// Filling `runs` from the logs (task 276): `sameboard usage --from-logs`.
let home: string;
let db: DatabaseSync;
let logs: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-usage-logs-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
  logs = join(home, "logs");
  mkdirSync(logs);
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const model = (out: number, cost: number) => ({ "claude-opus-5-5": { inputTokens: 10, outputTokens: out, cacheReadInputTokens: 100, cacheCreationInputTokens: 50, costUSD: cost } });
const result = (session: string, out: number, cost: number) => JSON.stringify({ type: "result", subtype: "success", session_id: session, num_turns: 1, duration_ms: 5, total_cost_usd: cost, modelUsage: model(out, cost) });
const assistant = (timestamp: string) => JSON.stringify({ type: "assistant", timestamp, parent_tool_use_id: null, message: { model: "x", usage: {} } });

function newTask(): number {
  return createTask(db, "past", home, "investigator", undefined, "backlog").id;
}

describe("readLog", () => {
  it("gives each result with the last timestamp before it, and counts unreadable lines", () => {
    const text = [result("s", 1, 0.1), assistant("2026-12-01T10:00:00.000Z"), "garbage", result("s", 5, 0.5)].join("\n");
    const { turns, unreadable } = readLog(text);
    expect(unreadable).toBe(1);
    expect(turns.map((t) => t.at?.toISOString())).toEqual([undefined, "2026-12-01T10:00:00.000Z"]);
    expect(turns[1]!.sessionId).toBe("s");
  });
});

describe("fillUsageFromLogs", () => {
  it("gives a task the last cumulative usage of its sessions, times from the log, and adds nothing the second time", () => {
    const id = newTask();
    const file = join(logs, `task-${id}.log`);
    writeFileSync(file, [assistant("2026-12-01T10:00:00.000Z"), result("s1", 10, 0.1), assistant("2026-12-02T10:00:00.000Z"), result("s1", 30, 0.4), result("s2", 7, 0.07)].join("\n") + "\n");
    const before = readFileSync(file, "utf8");
    const first = fillUsageFromLogs(db, logs);
    expect(first).toMatchObject({ tasks: 1, sessions: 2, rows: 3, skipped: 0, unreadable: 0 });
    expect(taskUsage(db, id)).toMatchObject({ output: 37, costUsd: 0.47 });
    const times = db.prepare("SELECT ended_at FROM runs WHERE session_id = 's1' ORDER BY id").all() as { ended_at: string }[];
    expect(times.map((r) => r.ended_at)).toEqual(["2026-12-01T10:00:00.000Z", "2026-12-02T10:00:00.000Z"]);
    const second = fillUsageFromLogs(db, logs);
    expect(second).toMatchObject({ tasks: 0, sessions: 0, rows: 0, alreadyDone: 2 });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("uses the log file's time when no timestamp came before the result", () => {
    const id = newTask();
    const file = join(logs, `task-${id}.log`);
    writeFileSync(file, result("s", 1, 0.1) + "\n");
    const when = new Date("2026-11-30T08:00:00.000Z");
    utimesSync(file, when, when);
    fillUsageFromLogs(db, logs);
    expect((db.prepare("SELECT ended_at FROM runs").get() as { ended_at: string }).ended_at).toBe(when.toISOString());
  });

  it("passes over a log of an unknown task, one with no result line, and counts unreadable lines", () => {
    const id = newTask();
    writeFileSync(join(logs, "task-999.log"), result("x", 1, 0.1) + "\n");
    writeFileSync(join(logs, `task-${id}.log`), "not json\n" + assistant("2026-12-01T10:00:00.000Z") + "\n");
    expect(fillUsageFromLogs(db, logs)).toMatchObject({ rows: 0, skipped: 2, unreadable: 1 });
  });

  it("leaves a session that already has rows alone", () => {
    const id = newTask();
    writeFileSync(join(logs, `task-${id}.log`), result("s", 10, 0.1) + "\n");
    fillUsageFromLogs(db, logs);
    writeFileSync(join(logs, `task-${id}.log`), result("s", 10, 0.1) + "\n" + result("s", 20, 0.2) + "\n");
    expect(fillUsageFromLogs(db, logs)).toMatchObject({ rows: 0, alreadyDone: 1 });
    expect(taskUsage(db, id)?.output).toBe(10);
  });
});
