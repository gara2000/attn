import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  activeHold,
  createTask,
  getTask,
  liftHold,
  listConversation,
  openDatabase,
  recordClaudeUsage,
  setSetting,
  type Task,
} from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { answerQuestion } from "./asks.js";
import { removeHome } from "./remove-home.js";

// The hold of every start at `usage.hold-all-at` (task 345): while the 5-hour window is at or over
// it, no task starts or resumes, answers and retries included; agents at work finish their turn.
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const ENV_KEYS = ["ATTN_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_RUNS", "ATTN_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD"];

let home: string;
let work: string;
let record: string;
let notified: string;
let lines: string[];
let daemons: Daemon[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "attn-hold-all-")));
  record = join(home, "record.jsonl");
  notified = join(home, "notified.jsonl");
  work = join(home, "work");
  mkdirSync(work);
  lines = [];
  daemons = [];
  process.env.ATTN_HOME = home;
  process.env.ATTN_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = record;
  delete process.env.ATTN_NOTIFY;
  process.env.ATTN_NOTIFY_CMD = FAKE_NOTIFIER;
  process.env.FAKE_NOTIFIER_RECORD = notified;
});
afterEach(async () => {
  for (const d of daemons) await d.stop();
  process.env.ATTN_NOTIFY = "off";
  for (const k of ENV_KEYS) delete process.env[k];
  removeHome(home);
});

async function start(options: { maxAgents?: number; noAskRetries?: number; interruptMs?: number } = {}): Promise<Daemon> {
  const started = await startDaemon({ pollMs: 20, pullRequestCheckMs: 60_000, print: (l) => lines.push(l), maxAgents: options.maxAgents ?? 2, noAskRetries: options.noAskRetries ?? 0, interruptMs: options.interruptMs });
  if ("alreadyRunning" in started) throw new Error("daemon already running");
  daemons.push(started.daemon);
  return started.daemon;
}

const withDb = <T,>(f: (db: DatabaseSync) => T): T => {
  const db = openDatabase();
  try {
    return f(db);
  } finally {
    db.close();
  }
};
// Each in a directory of its own: two tasks with no worktree never share one, so they run side by side.
const addTask = (description: string) => {
  const dir = join(work, description);
  mkdirSync(dir);
  return withDb((db) => createTask(db, description, dir, "investigator"));
};
const stateOf = (id: number): Task => withDb((db) => getTask(db, id));
const runs = (...plans: object[]) => {
  process.env.FAKE_AGENT_RUNS = JSON.stringify(plans);
};
const readJsonLines = <T,>(path: string): T[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as T];
          } catch {
            return [];
          }
        })
    : [];
type AgentRecord = { event: string; pid: number; args: string[]; text?: string };
const records = () => readJsonLines<AgentRecord>(record);
const starts = () => records().filter((r) => r.event === "start");
const promptOf = (s: AgentRecord) => records().find((r) => r.event === "prompt" && r.pid === s.pid)?.text;
const arg = (r: AgentRecord, flag: string) => r.args[r.args.indexOf(flag) + 1];
const notifications = () => readJsonLines<string[]>(notified);
const systemLines = (id: number) =>
  withDb((db) => listConversation(db, id))
    .filter((m) => m.kind === "system")
    .map((m) => m.body);
const holds = () => withDb((db) => db.prepare("SELECT limit_key, until, told_at, lifted_at FROM holds ORDER BY id").all()) as { limit_key: string; until: string; told_at: string | null; lifted_at: string | null }[];
const waitingFor = (id: number) => () => stateOf(id).state === "attention";

async function until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (used: number, resetsInS: number) => ({
  limits: { five_hour: { utilization: used, resetsAt: Math.floor(Date.now() / 1000) + resetsInS, status: "allowed" } },
});
const windowNotes = () => notifications().filter((n) => n[0]?.startsWith("attn — 5-hour window"));
const kinds = () => withDb((db) => db.prepare("SELECT kind FROM holds ORDER BY id").all().map((r) => (r as { kind: string }).kind));

describe("usage.hold-all-at", () => {
  it("holds every start, the answer to a task in hand included, until the window's reset, told once", async () => {
    withDb((db) => setSetting(db, "usage.hold-all-at", "70", { level: "user" }));
    runs({ ask: "go on?", ...at(0.8, 4) }, { ask: "done?" }, { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the first task to ask");
    await until(() => kinds().includes("all"), "the hold of every start");
    expect(withDb((db) => activeHold(db))).toMatchObject({ kind: "all", key: "five_hour" });
    addTask("two");
    withDb((db) => answerQuestion(db, 1, "yes"));
    await sleep(400);
    // Neither the answered task nor the one never started starts.
    expect(starts()).toHaveLength(1);
    expect(stateOf(1).state).toBe("ready");
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
    // After the reset both go on by themselves, the answered one on its session.
    await until(() => waitingFor(1)() && waitingFor(2)(), "both tasks to run after the reset", 10_000);
    expect(starts().some((s) => s.args.includes("--resume"))).toBe(true);
    expect(lines.filter((l) => l.includes("The 5-hour window is at 80%: no task starts or resumes"))).toHaveLength(1);
    await sleep(200);
    expect(windowNotes()).toEqual([
      ["attn — 5-hour window at 80%", expect.stringMatching(/^No task starts or resumes until \d\d:\d\d; agents at work finish their turn, and held tasks resume by themselves then\.$/)],
    ]);
  }, 30_000);

  it("lets an agent at work finish its turn: it is not stopped while the hold acts", async () => {
    withDb((db) => setSetting(db, "usage.hold-all-at", "70", { level: "user" }));
    runs({ ...at(0.8, 3600), limitsFirst: true, sleepMs: 1500 });
    addTask("one");
    await start();
    await until(() => kinds().includes("all"), "the hold of every start while the agent is at work");
    await sleep(300);
    // Its turn goes on: the task is Doing and its process runs.
    expect(stateOf(1).state).toBe("doing");
    expect(() => process.kill(starts()[0]!.pid, 0)).not.toThrow();
    await until(() => stateOf(1).state === "ready", "the end of its turn");
    expect(starts()).toHaveLength(1);
  });

  it("puts back to Ready a task whose agent ended its turn without asking, resumed after the hold", async () => {
    withDb((db) => setSetting(db, "usage.hold-all-at", "70", { level: "user" }));
    runs({ ...at(0.8, 3), limitsFirst: true, sleepMs: 600 }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => stateOf(1).state === "ready" && kinds().includes("all"), "the task back to Ready");
    expect(systemLines(1).at(-1)).toMatch(/^The agent stopped without asking while attn holds every start \(5-hour window at usage\.hold-all-at\); attn resumes it after \d\d:\d\d\.$/);
    expect(starts()).toHaveLength(1);
    await until(waitingFor(1), "the task to resume after the reset", 10_000);
    expect(starts()[1]!.args.includes("--resume")).toBe(true);
  }, 20_000);

  it("is lifted by the developer: the held answer goes through at the next poll", async () => {
    withDb((db) => setSetting(db, "usage.hold-all-at", "70", { level: "user" }));
    runs({ ask: "go on?", ...at(0.8, 3600) }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => waitingFor(1)() && kinds().includes("all"), "the hold of every start");
    withDb((db) => answerQuestion(db, 1, "yes"));
    await sleep(300);
    expect(starts()).toHaveLength(1);
    withDb((db) => liftHold(db));
    await until(() => starts().length === 2 && waitingFor(1)(), "the answer to go through");
  });

  it("holds nothing at its default of 100: an answer goes through at 99%", async () => {
    runs({ ask: "go on?", ...at(0.99, 3600) }, { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the first task to ask");
    withDb((db) => answerQuestion(db, 1, "yes"));
    await until(() => starts().length === 2 && waitingFor(1)(), "the answer to go through");
    expect(kinds()).not.toContain("all");
  });
});
