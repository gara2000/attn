import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTask, listTasks, openDatabase, type Task } from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const ENV_KEYS = [
  "SWITCH_HOME",
  "SWITCH_MODEL",
  "SWITCH_CLAUDE_BIN",
  "FAKE_AGENT_RECORD",
  "FAKE_AGENT_SLEEP_MS",
  "FAKE_AGENT_EXIT",
];

let home: string;
let record: string;
let lines: string[];
let daemons: Daemon[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-daemon-"));
  record = join(home, "record.jsonl");
  lines = [];
  daemons = [];
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SWITCH_HOME = home;
  process.env.SWITCH_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = record;
});
afterEach(async () => {
  for (const d of daemons) await d.stop();
  for (const k of ENV_KEYS) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

function start(): Daemon {
  const started = startDaemon({ pollMs: 20, print: (l) => lines.push(l) });
  if ("alreadyRunning" in started) throw new Error("daemon already running");
  daemons.push(started.daemon);
  return started.daemon;
}

function addTask(description: string): void {
  const db = openDatabase();
  createTask(db, description);
  db.close();
}

function tasks(): Task[] {
  const db = openDatabase();
  const all = listTasks(db);
  db.close();
  return all;
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const records = (): { event: string; time: number; args: string[]; cwd: string }[] =>
  existsSync(record)
    ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];

const stateOf = (id: number) => tasks().find((t) => t.id === id)!;
const settled = (id: number) => () => stateOf(id).state === "failed";

describe("daemon", () => {
  it("runs a ready task and ends it failed with 'exited without asking'", async () => {
    addTask("fix the login bug");
    start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "exited without asking" });
    expect(lines.some((l) => /Task 1: doing \(session [0-9a-f-]{36}\)/.test(l))).toBe(true);
    expect(lines.some((l) => l.includes("Task 1: failed — exited without asking"))).toBe(true);
  });

  it("reports a non-zero exit code", async () => {
    process.env.FAKE_AGENT_EXIT = "3";
    addTask("x");
    start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe("exit code 3");
  });

  it("reports a program that cannot be started", async () => {
    process.env.SWITCH_CLAUDE_BIN = join(home, "no-such-program");
    addTask("x");
    start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toMatch(/^could not start: /);
  });

  it("gives the agent the description, the stored session id and the daemon's directory", async () => {
    addTask("fix the login bug");
    start();
    await until(settled(1), "task 1 to fail");
    const [first] = records();
    const task = stateOf(1);
    expect(first!.args.slice(0, 2)).toEqual(["-p", "fix the login bug"]);
    expect(first!.args[first!.args.indexOf("--session-id") + 1]).toBe(task.sessionId);
    expect(first!.args).toEqual(
      expect.arrayContaining([
        "--output-format",
        "stream-json",
        "--verbose",
        "--dangerously-skip-permissions",
      ]),
    );
    expect(first!.cwd).toBe(process.cwd());
  });

  it("passes --model only when SWITCH_MODEL is set", async () => {
    addTask("one");
    start();
    await until(settled(1), "task 1 to fail");
    await daemons.pop()!.stop();
    process.env.SWITCH_MODEL = "haiku";
    addTask("two");
    start();
    await until(settled(2), "task 2 to fail");
    const started = records().filter((r) => r.event === "start");
    expect(started[0]!.args).not.toContain("--model");
    expect(started[1]!.args[started[1]!.args.indexOf("--model") + 1]).toBe("haiku");
  });

  it("runs two ready tasks one after the other, never together", async () => {
    process.env.FAKE_AGENT_SLEEP_MS = "150";
    addTask("one");
    addTask("two");
    start();
    await until(settled(2), "task 2 to fail");
    expect(records().map((r) => r.event)).toEqual(["start", "end", "start", "end"]);
  });

  it("writes the agent's output to logs/task-<id>.log", async () => {
    addTask("x");
    start();
    await until(settled(1), "task 1 to fail");
    expect(readFileSync(join(home, "logs", "task-1.log"), "utf8")).toContain("fake agent output");
  });

  it("fails a task left in doing at start with 'daemon restarted'", async () => {
    addTask("stuck");
    const db = openDatabase();
    db.exec("UPDATE tasks SET state = 'doing'");
    db.close();
    start();
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "daemon restarted" });
    expect(records()).toEqual([]);
  });

  it("kills a running agent when stopped, and fails its task with 'daemon stopped'", async () => {
    process.env.FAKE_AGENT_SLEEP_MS = "30000";
    addTask("long");
    const daemon = start();
    await until(() => records().length > 0, "the agent to start");
    await daemon.stop();
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "daemon stopped" });
    expect(existsSync(join(home, "daemon.pid"))).toBe(false);
  });

  it("refuses to start a second daemon on the same data directory", () => {
    start();
    const second = startDaemon({ pollMs: 20, print: () => {} });
    expect(second).toEqual({ alreadyRunning: process.pid });
  });

  it("replaces a stale daemon.pid", async () => {
    writeFileSync(join(home, "daemon.pid"), "2147483646\n");
    start();
    expect(readFileSync(join(home, "daemon.pid"), "utf8").trim()).toBe(String(process.pid));
  });
});
