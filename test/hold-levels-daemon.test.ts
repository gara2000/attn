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
import { STOPPED_RESUME_PROMPT } from "../src/daemon/messages.js";
import { answerQuestion } from "./asks.js";
import { removeHome } from "./remove-home.js";

// The levels 2 and 3 of a window's thresholds (task 345): from `usage.hold-at.turns` no task starts
// or resumes, answers and retries included, and agents at work finish their turn; from
// `usage.hold-at.stop` every agent at work is also stopped at once, resumed after the reset.
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const ENV_KEYS = ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_RUNS", "FAKE_AGENT_RESUME_DELAY_MS", "SAMEBOARD_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD"];

let home: string;
let work: string;
let record: string;
let notified: string;
let lines: string[];
let daemons: Daemon[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-hold-levels-")));
  record = join(home, "record.jsonl");
  notified = join(home, "notified.jsonl");
  work = join(home, "work");
  mkdirSync(work);
  lines = [];
  daemons = [];
  process.env.SAMEBOARD_HOME = home;
  process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = record;
  delete process.env.SAMEBOARD_NOTIFY;
  process.env.SAMEBOARD_NOTIFY_CMD = FAKE_NOTIFIER;
  process.env.FAKE_NOTIFIER_RECORD = notified;
});
afterEach(async () => {
  for (const d of daemons) await d.stop();
  process.env.SAMEBOARD_NOTIFY = "off";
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
type AgentRecord = { event: string; pid: number; args: string[]; cwd: string; text?: string };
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
const windowNotes = () => notifications().filter((n) => n[0]?.startsWith("sameboard — 5-hour window"));
const kinds = () => withDb((db) => db.prepare("SELECT kind FROM holds ORDER BY id").all().map((r) => (r as { kind: string }).kind));

describe("level 2, usage.hold-at.turns", () => {
  it("holds every start, the answer to a task in hand included, until the window's reset, told once", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "70", { level: "user" }, { part: 2 }));
    runs({ ask: "go on?", ...at(0.8, 4) }, { ask: "done?" }, { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the first task to ask");
    await until(() => kinds().includes("turns"), "the hold of every start");
    expect(withDb((db) => activeHold(db))).toMatchObject({ kind: "turns", key: "five_hour" });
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
      ["sameboard — 5-hour window at 80%", expect.stringMatching(/^No task starts or resumes until \d\d:\d\d; agents at work finish their turn, and held tasks resume by themselves then\.$/)],
    ]);
  }, 30_000);

  it("lets an agent at work finish its turn: it is not stopped while the hold acts", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "70", { level: "user" }, { part: 2 }));
    runs({ ...at(0.8, 3600), limitsFirst: true, sleepMs: 1500 });
    addTask("one");
    await start();
    await until(() => kinds().includes("turns"), "the hold of every start while the agent is at work");
    await sleep(300);
    // Its turn goes on: the task is Doing and its process runs.
    expect(stateOf(1).state).toBe("doing");
    expect(() => process.kill(starts()[0]!.pid, 0)).not.toThrow();
    await until(() => stateOf(1).state === "ready", "the end of its turn");
    expect(starts()).toHaveLength(1);
  });

  it("puts back to Ready a task whose agent ended its turn without asking, resumed after the hold", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "70", { level: "user" }, { part: 2 }));
    runs({ ...at(0.8, 3), limitsFirst: true, sleepMs: 600 }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => stateOf(1).state === "ready" && kinds().includes("turns"), "the task back to Ready");
    expect(systemLines(1).at(-1)).toMatch(/^The agent stopped without asking while sameboard holds every start \(5-hour window at its threshold\); sameboard resumes it after \d\d:\d\d\.$/);
    expect(starts()).toHaveLength(1);
    await until(waitingFor(1), "the task to resume after the reset", 10_000);
    expect(starts()[1]!.args.includes("--resume")).toBe(true);
  }, 20_000);

  it("is lifted by the developer: the held answer goes through at the next poll", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "70", { level: "user" }, { part: 2 }));
    runs({ ask: "go on?", ...at(0.8, 3600) }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => waitingFor(1)() && kinds().includes("turns"), "the hold of every start");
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
    expect(kinds()).toEqual(["threshold"]);
  });
});

describe("level 3, usage.hold-at.stop", () => {
  it("stops an agent at work at once, puts its task back to Ready, and resumes it after the reset saying why", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "90", { level: "user" }, { part: 3 }));
    // Either task may take either later plan: they start in the same poll.
    runs({ ...at(0.96, 4), limitsFirst: true, sleepMs: 30_000 }, { ask: "done?" }, { ask: "done?" });
    // After the reset the stopped task and the one never started start in the same poll; its resumed process
    // boots late here, as on a loaded runner, so the other records its start first (task 464).
    process.env.FAKE_AGENT_RESUME_DELAY_MS = "300";
    addTask("one");
    await start({ interruptMs: 2000 });
    await until(() => stateOf(1).state === "ready" && kinds().includes("stop"), "the agent to be stopped");
    expect(systemLines(1).at(-1)).toMatch(/^Held: stopped at 96% of the 5-hour window, resumes after \d\d:\d\d$/);
    expect(stateOf(1).sessionId).not.toBeNull();
    // Nothing starts meanwhile, the task never started included.
    addTask("two");
    await sleep(400);
    expect(starts()).toHaveLength(1);
    expect(lines.filter((l) => l.includes("The 5-hour window is at 96%: every agent at work is stopped"))).toHaveLength(1);
    // After the reset, it resumes on its session with the prompt saying sameboard stopped it.
    await until(waitingFor(1), "the stopped task to resume after the reset", 10_000);
    // Its start, found by its directory: the record keeps the order the processes reach it, not the launch order.
    const ofOne = starts().filter((s) => s.cwd === join(work, "one"));
    expect(ofOne).toHaveLength(2);
    const resumed = ofOne[1]!;
    expect(resumed.args.includes("--resume")).toBe(true);
    expect(promptOf(resumed)).toBe(STOPPED_RESUME_PROMPT);
    await sleep(200);
    expect(windowNotes()).toEqual([
      ["sameboard — 5-hour window at 96%", expect.stringMatching(/^Every agent at work is stopped, and no task starts or resumes until \d\d:\d\d; stopped and held tasks resume by themselves then\.$/)],
    ]);
  }, 30_000);

  it("stops nothing at its default of 100, the agent finishing its turn at 99%", async () => {
    runs({ ...at(0.99, 3600), limitsFirst: true, sleepMs: 600, ask: "done?" });
    withDb((db) => setSetting(db, "usage.hold-at", "100", { level: "user" }, { part: 1 }));
    addTask("one");
    await start();
    await until(waitingFor(1), "the agent to ask");
    expect(kinds()).toEqual([]);
    expect(systemLines(1).some((l) => l.startsWith("Held"))).toBe(false);
  });

  it("leaves an agent that already asked as it is", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "90", { level: "user" }, { part: 3 }));
    runs({ ask: "go on?", ...at(0.96, 3600) });
    addTask("one");
    await start();
    await until(() => waitingFor(1)() && kinds().includes("stop"), "the ask and the hold");
    await sleep(300);
    expect(stateOf(1).state).toBe("attention");
    expect(systemLines(1).some((l) => l.startsWith("Held"))).toBe(false);
  });
});
