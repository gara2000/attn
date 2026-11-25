import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answerAsk,
  closeTask,
  createTask,
  listOpenAsks,
  listTasks,
  openDatabase,
  retryTask,
  type Task,
} from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { ASK_RECORDED } from "../src/daemon/endpoint.js";
import { AGENT_INSTRUCTIONS, RETRY_PROMPT, resumePrompt } from "../src/daemon/instructions.js";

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
  "FAKE_AGENT_RUNS",
];

let home: string;
let work: string;
let record: string;
let lines: string[];
let daemons: Daemon[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "switch-daemon-"))); // macOS: tmpdir is behind a symlink
  record = join(home, "record.jsonl");
  work = join(home, "work");
  mkdirSync(work);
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

function addTask(description: string, dir = work): void {
  const db = openDatabase();
  createTask(db, description, dir);
  db.close();
}

function tasks(): Task[] {
  const db = openDatabase();
  const all = listTasks(db, { all: true });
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
  run?: number;
  result?: { isError?: boolean; content: { text: string }[] };
}
const records = (): AgentRecord[] =>
  existsSync(record)
    ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];

const stateOf = (id: number) => tasks().find((t) => t.id === id)!;
const settled = (id: number) => () => stateOf(id).state === "failed";
// Every agent run so far has finished. The waiting line is printed when the ask is
// recorded, before the agent exits, so tests that need the run over check this too.
const runsOver = () => {
  const events = records().map((r) => r.event);
  return events.filter((e) => e === "start").length === events.filter((e) => e === "end").length;
};
const waiting = (id: number) => () =>
  lines.some((l) => l.includes(`Task ${id}: waiting for the developer`)) && runsOver();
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

  it("gives the agent the description, the stored session id and the task's directory", async () => {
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
    expect(first!.cwd).toBe(work);
    expect(lines.some((l) => l.endsWith(`Task 1: doing (session ${task.sessionId}) in ${work}`))).toBe(true);
  });

  it("starts each task's agent in that task's own directory", async () => {
    const other = join(home, "other");
    mkdirSync(other);
    addTask("one");
    addTask("two", other);
    await start();
    await until(settled(2), "task 2 to fail");
    expect(records().filter((r) => r.event === "start").map((r) => r.cwd)).toEqual([work, other]);
  });

  it("fails a task whose directory is gone, without starting an agent", async () => {
    addTask("x");
    rmSync(work, { recursive: true });
    await start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe(`working directory not found: ${work}`);
    expect(records()).toEqual([]);
    expect(lines.some((l) => l.includes(`Task 1: failed — working directory not found: ${work}`))).toBe(true);
  });

  it("runs a task created before directories were recorded in the daemon's directory", async () => {
    addTask("old");
    const db = openDatabase();
    db.exec("UPDATE tasks SET dir = NULL");
    db.close();
    await start();
    await until(settled(1), "task 1 to fail");
    expect(records()[0]!.cwd).toBe(process.cwd());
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
    expect(lines[0]).toMatch(new RegExp(`switch started \\(tool endpoint on port ${daemon.port}\\)`));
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

describe("daemon resume", () => {
  const runs = (...plans: object[]) => {
    process.env.FAKE_AGENT_RUNS = JSON.stringify(plans);
  };
  const answer = (askId: number, text: string) => {
    const db = openDatabase();
    answerAsk(db, askId, text);
    db.close();
  };
  const starts = () => records().filter((r) => r.event === "start");
  const arg = (r: AgentRecord, flag: string) => r.args[r.args.indexOf(flag) + 1];
  const waitingOn = (id: number, askId: number) => () =>
    lines.some((l) => l.includes(`Task ${id}: waiting for the developer (ask ${askId})`)) &&
    runsOver();
  const tokenOf = (r: AgentRecord) => JSON.parse(r.mcpConfig!).mcpServers.switch;
  const listTools = async (r: AgentRecord) => {
    const { url, headers } = tokenOf(r);
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    return res.status;
  };

  it("resumes the same session with the question and answer as the prompt", async () => {
    runs({ ask: "apples or pears?" }, { ask: "done, check fruit.txt" });
    addTask("ask about fruit");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait on ask 1");
    const session = stateOf(1).sessionId!;
    answer(1, "pears");
    await until(waitingOn(1, 2), "task 1 to wait on ask 2");
    const [first, second] = starts();
    expect(arg(first!, "--session-id")).toBe(session);
    expect(first!.args).not.toContain("--resume");
    expect(arg(second!, "--resume")).toBe(session);
    expect(second!.args).not.toContain("--session-id");
    expect(second!.args.slice(0, 2)).toEqual(["-p", resumePrompt("apples or pears?", "pears")]);
    expect(second!.args[1]).toContain("apples or pears?");
    expect(second!.args[1]).toContain("pears");
    expect(arg(second!, "--append-system-prompt")).toBe(AGENT_INSTRUCTIONS);
    expect(stateOf(1)).toMatchObject({ state: "attention", sessionId: session, failureReason: null });
    expect(openAsks()).toMatchObject([{ id: 2, taskId: 1, question: "done, check fruit.txt" }]);
    expect(lines.some((l) => l.includes(`Task 1: doing (resumed with the answer to ask 1) in ${work}`))).toBe(true);
    expect(starts().map((r) => r.cwd)).toEqual([work, work]);
  });

  it("fails a resume whose directory has gone, without starting an agent", async () => {
    runs({ ask: "q" }, {});
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait on ask 1");
    rmSync(work, { recursive: true });
    answer(1, "a");
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe(`working directory not found: ${work}`);
    expect(starts()).toHaveLength(1);
  });

  it("says the task is waiting even when the answer comes before the agent exits", async () => {
    runs({ ask: "apples or pears?", sleepMs: 1000 }, {});
    addTask("ask about fruit");
    await start();
    await until(() => records().some((r) => r.event === "ask"), "the agent to ask");
    answer(1, "pears");
    await until(() => starts().length === 2, "the resumed run to start");
    const waiting = lines.findIndex((l) => l.includes("Task 1: waiting for the developer (ask 1)"));
    const resumed = lines.findIndex((l) => l.includes("Task 1: doing (resumed with the answer to ask 1)"));
    expect(waiting).toBeGreaterThanOrEqual(0);
    expect(resumed).toBeGreaterThan(waiting);
    expect(lines.filter((l) => l.includes("waiting for the developer (ask 1)"))).toHaveLength(1);
  });

  it("gives the resumed run a new token and refuses the first run's", async () => {
    runs({ ask: "q" }, { sleepMs: 1000 });
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    answer(1, "a");
    await until(() => starts().length === 2, "the resumed run to start");
    const [first, second] = starts();
    expect(tokenOf(second!).headers.Authorization).not.toBe(tokenOf(first!).headers.Authorization);
    expect(await listTools(first!)).toBe(401);
    expect(await listTools(second!)).toBe(200);
  });

  it("fails a resumed task whose agent exits without asking", async () => {
    runs({ ask: "q" }, {});
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    answer(1, "a");
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe("exited without asking");
  });

  it("fails a resume that exits with code 1", async () => {
    runs({ ask: "q" }, { exit: 1 });
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    answer(1, "a");
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe("exit code 1");
  });

  it("resumes a task answered while the daemon was stopped", async () => {
    runs({ ask: "q" }, { ask: "again" });
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    await daemons.pop()!.stop();
    answer(1, "a");
    expect(stateOf(1).state).toBe("ready");
    lines = [];
    await start();
    await until(waitingOn(1, 2), "task 1 to wait on ask 2");
    expect(lines[0]).not.toMatch(/marked failed/);
    expect(arg(starts()[1]!, "--resume")).toBe(stateOf(1).sessionId);
  });

  it("runs an answered task before a task never started, one at a time", async () => {
    runs({ ask: "q" }, { sleepMs: 100 }, {});
    addTask("one");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    await daemons.pop()!.stop();
    answer(1, "a");
    addTask("two");
    await start();
    await until(() => settled(1)() && settled(2)(), "both tasks to fail");
    const [, resumed, fresh] = starts();
    expect(resumed!.args).toContain("--resume");
    expect(fresh!.args.slice(0, 2)).toEqual(["-p", "two"]);
    expect(records().map((r) => r.event)).toEqual(["start", "ask", "end", "start", "end", "start", "end"]);
  });

  it("appends both runs to the task's log file", async () => {
    runs({ ask: "q" }, {});
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    answer(1, "a");
    await until(settled(1), "task 1 to fail");
    const log = readFileSync(join(home, "logs", "task-1.log"), "utf8");
    expect(log).toContain("fake agent output (run 1)");
    expect(log).toContain("fake agent output (run 2)");
  });
});

describe("daemon and closed tasks", () => {
  const runs = (...plans: object[]) => {
    process.env.FAKE_AGENT_RUNS = JSON.stringify(plans);
  };
  const withDb = <T>(f: (db: ReturnType<typeof openDatabase>) => T): T => {
    const db = openDatabase();
    try {
      return f(db);
    } finally {
      db.close();
    }
  };
  const starts = () => records().filter((r) => r.event === "start");
  const waitingOn = (id: number, askId: number) => () =>
    lines.some((l) => l.includes(`Task ${id}: waiting for the developer (ask ${askId})`)) &&
    runsOver();
  const polls = (n: number) => new Promise((r) => setTimeout(r, 20 * n));

  it("leaves a task closed while in attention alone", async () => {
    runs({ ask: "q" });
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    withDb((db) => closeTask(db, 1, "done"));
    await polls(10);
    expect(stateOf(1)).toMatchObject({ state: "done", failureReason: null });
    expect(starts()).toHaveLength(1);
    expect(withDb((db) => db.prepare("SELECT answer FROM asks").all())).toEqual([{ answer: null }]);
    expect(lines.filter((l) => l.includes("Task 1:"))).toHaveLength(2);
  });

  it("does not start or resume a Ready task closed before the next poll", async () => {
    // Task 1 asks; task 2 keeps the daemon busy while task 1 is answered and closed,
    // and task 3 (never started) is closed too. Neither is run once the daemon is free.
    runs({ ask: "q" }, { sleepMs: 400 });
    addTask("one");
    await start();
    await until(waitingOn(1, 1), "task 1 to wait");
    addTask("two");
    await until(() => starts().length === 2, "task 2 to start");
    addTask("three");
    withDb((db) => {
      answerAsk(db, 1, "pears");
      closeTask(db, 1, "done");
      closeTask(db, 3, "dropped");
    });
    await until(settled(2), "task 2 to fail");
    await polls(10);
    expect(starts()).toHaveLength(2);
    expect(tasks().map((t) => t.state)).toEqual(["done", "failed", "dropped"]);
    expect(withDb((db) => db.prepare("SELECT delivered_at FROM asks").all())).toEqual([
      { delivered_at: null },
    ]);
  });
});

describe("daemon retry", () => {
  const runs = (...plans: object[]) => {
    process.env.FAKE_AGENT_RUNS = JSON.stringify(plans);
  };
  const retry = (id: number, fresh = false) => {
    const db = openDatabase();
    retryTask(db, id, { fresh });
    db.close();
  };
  const starts = () => records().filter((r) => r.event === "start");
  const arg = (r: AgentRecord, flag: string) => r.args[r.args.indexOf(flag) + 1];
  const waitingOn = (id: number, askId: number) => () =>
    lines.some((l) => l.includes(`Task ${id}: waiting for the developer (ask ${askId})`));
  const startedTwice = () => starts().length === 2;

  // Each failure reason, then a retry: the second run resumes the first one's session.
  it.each([
    ["exited without asking", {}],
    ["exit code 1", { exit: 1 }],
  ])("resumes the session of a task failed with '%s'", async (reason, plan) => {
    runs(plan, { ask: "done" });
    addTask("x");
    await start();
    await until(settled(1), "task 1 to fail");
    expect(stateOf(1).failureReason).toBe(reason);
    const session = stateOf(1).sessionId!;
    retry(1);
    await until(waitingOn(1, 1), "the retried run to ask");
    const [, second] = starts();
    expect(second!.args.slice(0, 2)).toEqual(["-p", RETRY_PROMPT]);
    expect(arg(second!, "--resume")).toBe(session);
    expect(second!.args).not.toContain("--session-id");
    expect(arg(second!, "--append-system-prompt")).toBe(AGENT_INSTRUCTIONS);
    expect(lines.some((l) => l.includes(`Task 1: doing (retry, session resumed) in ${work}`))).toBe(true);
    expect(stateOf(1)).toMatchObject({ state: "attention", sessionId: session, failureReason: null });
  });

  it("resumes the session of a task failed with 'daemon stopped', once restarted", async () => {
    runs({ sleepMs: 30000 }, { ask: "done" });
    addTask("x");
    await start();
    await until(() => starts().length === 1, "the agent to start");
    await daemons.pop()!.stop();
    expect(stateOf(1)).toMatchObject({ state: "failed", failureReason: "daemon stopped" });
    const session = stateOf(1).sessionId!;
    lines = [];
    await start();
    retry(1);
    await until(waitingOn(1, 1), "the retried run to ask");
    expect(arg(starts()[1]!, "--resume")).toBe(session);
    expect(starts()[1]!.args[1]).toBe(RETRY_PROMPT);
  });

  it("starts a new session from the description with --fresh", async () => {
    runs({}, {});
    addTask("fix the login bug");
    await start();
    await until(settled(1), "task 1 to fail");
    const old = stateOf(1).sessionId!;
    retry(1, true);
    await until(startedTwice, "the fresh run to start");
    await until(settled(1), "task 1 to fail again");
    const second = starts()[1]!;
    const session = stateOf(1).sessionId!;
    expect(session).not.toBe(old);
    expect(second.args.slice(0, 2)).toEqual(["-p", "fix the login bug"]);
    expect(arg(second, "--session-id")).toBe(session);
    expect(second.args).not.toContain("--resume");
    expect(lines.some((l) => l.includes(`Task 1: doing (session ${session})`))).toBe(true);
  });

  it("fails a retried task again with the new reason", async () => {
    runs({}, { exit: 2 });
    addTask("x");
    await start();
    await until(settled(1), "task 1 to fail");
    retry(1);
    await until(startedTwice, "the retry to start");
    await until(settled(1), "task 1 to fail again");
    expect(stateOf(1).failureReason).toBe("exit code 2");
  });

  it("keeps the ask history of a retried task and records its next ask", async () => {
    runs({ ask: "q1" }, {}, { ask: "q2" });
    addTask("x");
    await start();
    await until(waitingOn(1, 1), "task 1 to ask");
    const db = openDatabase();
    answerAsk(db, 1, "a1");
    db.close();
    await until(settled(1), "the resumed run to fail");
    retry(1);
    await until(waitingOn(1, 2), "the retried run to ask");
    const third = starts()[2]!;
    expect(third.args[1]).toBe(RETRY_PROMPT);
    expect(arg(third, "--resume")).toBe(arg(starts()[1]!, "--resume"));
    const db2 = openDatabase();
    const asks = db2.prepare("SELECT question, answer FROM asks ORDER BY id").all();
    db2.close();
    expect(asks).toEqual([
      { question: "q1", answer: "a1" },
      { question: "q2", answer: null },
    ]);
  });

  it("runs an answered task, then a retried one, then one never started", async () => {
    runs({ ask: "q" }, {}, {}, {}, {});
    addTask("asks"); // 1
    addTask("fails"); // 2
    await start();
    await until(() => settled(2)(), "task 2 to fail");
    await daemons.pop()!.stop();
    addTask("new"); // 3
    retry(2);
    const db = openDatabase();
    answerAsk(db, 1, "a");
    db.close();
    await start();
    await until(() => starts().length === 5, "all three to run");
    const [, , answered, retried, fresh] = starts();
    expect(answered!.args[1]).toContain("You asked the developer");
    expect(retried!.args[1]).toBe(RETRY_PROMPT);
    expect(fresh!.args.slice(0, 2)).toEqual(["-p", "new"]);
  });
});
