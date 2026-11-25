import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createTask,
  listOpenAsks,
  listTasks,
  openDatabase,
  type Task,
} from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { ASK_RECORDED } from "../src/daemon/endpoint.js";
import { AGENT_INSTRUCTIONS } from "../src/daemon/instructions.js";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const ENV_KEYS = [
  "SWITCH_HOME",
  "SWITCH_MODEL",
  "SWITCH_CLAUDE_BIN",
  "FAKE_AGENT_RECORD",
  "FAKE_AGENT_SLEEP_MS",
  "FAKE_AGENT_EXIT",
  "FAKE_AGENT_ASK",
  "FAKE_AGENT_ASK_TIMES",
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

async function start(): Promise<Daemon> {
  const started = await startDaemon({ pollMs: 20, print: (l) => lines.push(l) });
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

interface AgentRecord {
  event: string;
  time: number;
  args: string[];
  cwd: string;
  mcpConfig?: string;
  result?: { isError?: boolean; content: { text: string }[] };
}
const records = (): AgentRecord[] =>
  existsSync(record)
    ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];

const stateOf = (id: number) => tasks().find((t) => t.id === id)!;
const settled = (id: number) => () => stateOf(id).state === "failed";
const waiting = (id: number) => () =>
  lines.some((l) => l.includes(`Task ${id}: waiting for the developer`));
const openAsks = () => {
  const db = openDatabase();
  const asks = listOpenAsks(db);
  db.close();
  return asks;
};

describe("daemon", () => {
  it("runs a ready task and ends it failed with 'exited without asking'", async () => {
    addTask("fix the login bug");
    await start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "exited without asking" });
    expect(lines.some((l) => /Task 1: doing \(session [0-9a-f-]{36}\)/.test(l))).toBe(true);
    expect(lines.some((l) => l.includes("Task 1: failed — exited without asking"))).toBe(true);
  });

  it("reports a non-zero exit code", async () => {
    process.env.FAKE_AGENT_EXIT = "3";
    addTask("x");
    await start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe("exit code 3");
  });

  it("reports a program that cannot be started", async () => {
    process.env.SWITCH_CLAUDE_BIN = join(home, "no-such-program");
    addTask("x");
    await start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toMatch(/^could not start: /);
  });

  it("gives the agent the description, the stored session id and the daemon's directory", async () => {
    addTask("fix the login bug");
    await start();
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
    await start();
    await until(settled(1), "task 1 to fail");
    await daemons.pop()!.stop();
    process.env.SWITCH_MODEL = "haiku";
    addTask("two");
    await start();
    await until(settled(2), "task 2 to fail");
    const started = records().filter((r) => r.event === "start");
    expect(started[0]!.args).not.toContain("--model");
    expect(started[1]!.args[started[1]!.args.indexOf("--model") + 1]).toBe("haiku");
  });

  it("runs two ready tasks one after the other, never together", async () => {
    process.env.FAKE_AGENT_SLEEP_MS = "150";
    addTask("one");
    addTask("two");
    await start();
    await until(settled(2), "task 2 to fail");
    expect(records().map((r) => r.event)).toEqual(["start", "end", "start", "end"]);
  });

  it("writes the agent's output to logs/task-<id>.log", async () => {
    addTask("x");
    await start();
    await until(settled(1), "task 1 to fail");
    expect(readFileSync(join(home, "logs", "task-1.log"), "utf8")).toContain("fake agent output");
  });

  it("fails a task left in doing at start with 'daemon restarted'", async () => {
    addTask("stuck");
    const db = openDatabase();
    db.exec("UPDATE tasks SET state = 'doing'");
    db.close();
    await start();
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "daemon restarted" });
    expect(records()).toEqual([]);
  });

  it("kills a running agent when stopped, and fails its task with 'daemon stopped'", async () => {
    process.env.FAKE_AGENT_SLEEP_MS = "30000";
    addTask("long");
    const daemon = await start();
    await until(() => records().length > 0, "the agent to start");
    await daemon.stop();
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "daemon stopped" });
    expect(existsSync(join(home, "daemon.pid"))).toBe(false);
  });

  it("refuses to start a second daemon on the same data directory", async () => {
    await start();
    const second = await startDaemon({ pollMs: 20, print: () => {} });
    expect(second).toEqual({ alreadyRunning: process.pid });
  });

  it("replaces a stale daemon.pid", async () => {
    writeFileSync(join(home, "daemon.pid"), "2147483646\n");
    await start();
    expect(readFileSync(join(home, "daemon.pid"), "utf8").trim()).toBe(String(process.pid));
  });

  it("prints the tool endpoint's port in the start line", async () => {
    const daemon = await start();
    expect(lines[0]).toMatch(new RegExp(`Started \\(tool endpoint on port ${daemon.port}\\)`));
  });

  it("leaves a task that asked and exited in attention, with one open ask and no failure", async () => {
    process.env.FAKE_AGENT_ASK = "apples or pears?";
    addTask("ask about fruit");
    await start();
    await until(waiting(1), "task 1 to wait");
    expect(stateOf(1)).toMatchObject({ state: "attention", failureReason: null });
    expect(openAsks()).toMatchObject([{ id: 1, taskId: 1, question: "apples or pears?" }]);
    expect(lines.some((l) => l.includes("Task 1: waiting for the developer (ask 1)"))).toBe(true);
    expect(lines.some((l) => l.includes("Task 1: failed"))).toBe(false);
    const asked = records().filter((r) => r.event === "ask");
    expect(asked.map((r) => r.result!.content[0]!.text)).toEqual([ASK_RECORDED]);
  });

  it("refuses a second ask from the same run with a tool error, keeping one ask", async () => {
    process.env.FAKE_AGENT_ASK = "q";
    process.env.FAKE_AGENT_ASK_TIMES = "2";
    addTask("x");
    await start();
    await until(waiting(1), "task 1 to wait");
    const [first, second] = records().filter((r) => r.event === "ask");
    expect(first!.result!.isError).toBeFalsy();
    expect(second!.result!.isError).toBe(true);
    expect(second!.result!.content[0]!.text).toMatch(/already has a question waiting/);
    expect(openAsks()).toHaveLength(1);
    expect(stateOf(1).state).toBe("attention");
  });

  it("launches with the MCP config, the instruction and the description as the prompt", async () => {
    addTask("fix the login bug");
    const daemon = await start();
    await until(settled(1), "task 1 to fail");
    const [first] = records();
    const args = first!.args;
    expect(args.slice(0, 2)).toEqual(["-p", "fix the login bug"]);
    expect(args[args.indexOf("--append-system-prompt") + 1]).toBe(AGENT_INSTRUCTIONS);
    expect(args).not.toContain("--strict-mcp-config");
    const configPath = args[args.indexOf("--mcp-config") + 1]!;
    expect(configPath).toBe(join(home, "runs", "task-1.mcp.json"));
    const config = JSON.parse(first!.mcpConfig!);
    expect(config.mcpServers.switch).toMatchObject({
      type: "http",
      url: `http://127.0.0.1:${daemon.port}/mcp`,
      headers: { Authorization: expect.stringMatching(/^Bearer \S+$/) },
    });
    expect(existsSync(configPath)).toBe(false);
  });

  it("refuses the run's token once its process has exited", async () => {
    addTask("x");
    await start();
    await until(settled(1), "task 1 to fail");
    const { url, headers } = JSON.parse(records()[0]!.mcpConfig!).mcpServers.switch;
    const r = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(r.status).toBe(401);
  });

  it("goes on to the next ready task while one waits in attention", async () => {
    process.env.FAKE_AGENT_ASK = "q";
    addTask("one");
    addTask("two");
    await start();
    await until(waiting(2), "task 2 to wait");
    expect(tasks().map((t) => t.state)).toEqual(["attention", "attention"]);
    expect(records().map((r) => r.event)).toEqual(["start", "ask", "end", "start", "ask", "end"]);
  });

  it("leaves an attention task and its ask untouched across a restart", async () => {
    process.env.FAKE_AGENT_ASK = "q";
    addTask("x");
    await start();
    await until(waiting(1), "task 1 to wait");
    await daemons.pop()!.stop();
    lines = [];
    await start();
    expect(lines[0]).not.toMatch(/marked failed/);
    expect(stateOf(1)).toMatchObject({ state: "attention", failureReason: null });
    expect(openAsks()).toMatchObject([{ id: 1, taskId: 1, question: "q" }]);
    expect(records().filter((r) => r.event === "start")).toHaveLength(1);
  });
});
