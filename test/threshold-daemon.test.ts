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

// The daemon before a limit of the Claude subscription (S6 of cost-tracking#119, task 278): while a
// window is at or over its threshold, no task never started starts; answers and retries go on.
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const ENV_KEYS = ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_RUNS", "SAMEBOARD_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD"];

let home: string;
let work: string;
let record: string;
let notified: string;
let lines: string[];
let daemons: Daemon[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-threshold-")));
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
const thresholdNotes = () => notifications().filter((n) => n[0]?.startsWith("sameboard — 5-hour window"));

describe("a threshold before the limit", () => {
  it("holds a task never started until the window's reset, says it once, and lets an answer resume the task in hand", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    // The reset is far enough ahead that a slow start under load cannot pass it before the hold is recorded.
    runs({ ask: "go on?", ...at(0.6, 10) }, { ask: "done?" }, { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the first task to ask");
    await until(() => holds().length === 1, "the threshold hold");
    expect(holds()[0]).toMatchObject({ limit_key: "five_hour", lifted_at: null });
    expect(withDb((db) => db.prepare("SELECT kind FROM holds").get())).toEqual({ kind: "threshold" });
    addTask("two");
    await sleep(400);
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
    expect(starts()).toHaveLength(1);
    // The answer to the task in hand is not held (decision 6).
    withDb((db) => answerQuestion(db, 1, "yes"));
    await until(() => starts().length === 2, "the first task to resume");
    expect(starts()[1]!.args.includes("--resume")).toBe(true);
    await until(waitingFor(1), "the first task to ask again");
    expect(stateOf(2).state).toBe("ready");
    // After the reset, the second starts by itself.
    await until(waitingFor(2), "the second task to start after the reset", 20_000);
    expect(lines.filter((l) => l.includes("The 5-hour window is at 60%"))).toHaveLength(1);
    await sleep(200);
    expect(thresholdNotes()).toEqual([["sameboard — 5-hour window at 60%", expect.stringMatching(/^No new task starts until \d\d:\d\d; answers and retries go on\.$/)]]);
    expect(notifications().some((n) => n[0] === "sameboard — all quiet")).toBe(false);
  }, 45_000);

  it("never holds at the default thresholds below 90%, nor at 100 before a rejection", async () => {
    withDb((db) => setSetting(db, "usage.hold-at-weekly", "100", { level: "user" }, { part: 1 }));
    runs({ ask: "go on?", ...at(0.89, 3600) }, { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the first task to ask");
    addTask("two");
    await until(waitingFor(2), "the second task to start");
    expect(holds()).toEqual([]);
  });

  it("is lifted by the developer until the window's reset: the next poll starts the task, and holds nothing again", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    runs({ ask: "go on?", ...at(0.6, 3600) }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => holds().length === 1 && waitingFor(1)(), "the threshold hold");
    addTask("two");
    await sleep(300);
    expect(stateOf(2).state).toBe("ready");
    withDb((db) => liftHold(db));
    await until(waitingFor(2), "the second task to start");
    expect(holds()).toHaveLength(1);
    expect(holds()[0]!.lifted_at).not.toBeNull();
  });

  it("reads the setting live: raised over the share, the held task starts with no restart", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    runs({ ask: "go on?", ...at(0.6, 3600) }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => holds().length === 1 && waitingFor(1)(), "the threshold hold");
    addTask("two");
    await sleep(300);
    expect(stateOf(2).state).toBe("ready");
    withDb((db) => setSetting(db, "usage.hold-at", "70", { level: "user" }, { part: 1 }));
    await until(waitingFor(2), "the second task to start");
  });

  it("holds a window reported rejected by a run that did not end on it, said once, with no limit hold", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    runs(
      { ask: "go on?", limits: { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "rejected" } } },
      { ask: "done?" },
    );
    addTask("one");
    await start();
    await until(() => holds().length === 1 && waitingFor(1)(), "the threshold hold");
    addTask("two");
    await sleep(400);
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
    expect(withDb((db) => db.prepare("SELECT kind, limit_key FROM holds").all())).toEqual([{ kind: "threshold", limit_key: "five_hour" }]);
    expect(thresholdNotes()).toEqual([["sameboard — 5-hour window at 100%", expect.any(String)]]);
  });

  it("starts no new task while the run that reported a window rejected is still at work, then holds it once when the run ends", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    const rejected = { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "rejected" } };
    runs({ limits: rejected, limitsFirst: true, sleepMs: 1500, ask: "go on?" }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => withDb((db) => db.prepare("SELECT status FROM claude_usage WHERE key = 'five_hour'").get()) !== undefined, "the rejection to be read");
    addTask("two");
    await sleep(500);
    // The run is still at work: no row, nothing told, and the task never started waits.
    // Its process still runs (it sleeps after its ask).
    expect(() => process.kill(starts()[0]!.pid, 0)).not.toThrow();
    expect(holds()).toEqual([]);
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
    await until(() => holds().length === 1 && waitingFor(1)(), "the run's end and the threshold hold");
    await sleep(400);
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
    expect(starts()).toHaveLength(1);
    expect(thresholdNotes()).toHaveLength(1);
  });

  it("starts no new task while the run that reported a window rejected is still at work, then the limit's hold when it ends on it", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    const rejected = { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "rejected" } };
    runs({ limits: rejected, limitsFirst: true, sleepMs: 1500, limitReached: { rateLimitType: "five_hour", resetsInS: 3600 } });
    addTask("one");
    await start();
    await until(() => withDb((db) => db.prepare("SELECT status FROM claude_usage WHERE key = 'five_hour'").get()) !== undefined, "the rejection to be read");
    addTask("two");
    await sleep(500);
    expect(holds()).toEqual([]);
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
    await until(() => holds().length === 1 && stateOf(1).state === "ready", "the run's end on the limit");
    await sleep(400);
    expect(withDb((db) => db.prepare("SELECT kind FROM holds").all())).toEqual([{ kind: "limit" }]);
    expect(starts()).toHaveLength(1);
    expect(notifications().filter((n) => n[0]?.startsWith("sameboard — 5-hour"))).toEqual([["sameboard — 5-hour limit reached", expect.any(String)]]);
  });

  it("holds a window over its threshold when the run ended on another window's limit", async () => {
    withDb((db) => setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 }));
    runs({
      limits: { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "rejected" } },
      limitReached: { rateLimitType: "seven_day", resetsInS: 2 },
    }, { ask: "done?" }, { ask: "done?" });
    addTask("one");
    await start();
    await until(() => holds().length === 2, "the limit's hold and the threshold's");
    expect(withDb((db) => db.prepare("SELECT kind, limit_key FROM holds ORDER BY id").all())).toEqual([
      { kind: "limit", limit_key: "seven_day" },
      { kind: "threshold", limit_key: "five_hour" },
    ]);
    addTask("two");
    // After the weekly limit's reset the held task resumes; the one never started stays held.
    await until(waitingFor(1), "the first task to resume after the weekly reset", 10_000);
    await sleep(300);
    expect(stateOf(2)).toMatchObject({ state: "ready", sessionId: null });
  }, 20_000);

  it("still holds everything when the limit is reached while it stands", async () => {
    withDb((db) => {
      setSetting(db, "usage.hold-at", "50", { level: "user" }, { part: 1 });
      recordClaudeUsage(db, [{ key: "five_hour", used: 0.6, resetsAt: Date.now() / 1000 + 3600, status: "allowed" }]);
    });
    runs({ limitReached: { rateLimitType: "five_hour", resetsInS: 3600 } });
    addTask("one");
    withDb((db) => db.prepare("UPDATE tasks SET session_id = 'begun' WHERE id = 1").run());
    await start();
    await until(() => holds().length === 2, "the limit's hold beside the threshold's");
    expect(stateOf(1).state).toBe("ready");
    await sleep(300);
    // The task begun is not resumed: the limit holds every start.
    expect(starts()).toHaveLength(1);
    expect(withDb((db) => activeHold(db))?.kind).toBe("limit");
  });
});
