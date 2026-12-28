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
  listOpenAsks,
  openDatabase,
  recordHold,
  requestPause,
  setSetting,
  undeliveredContext,
  type Task,
} from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { HELD_RESUME_PROMPT, NO_ASK_PROMPT, heldLine, noAskHeldLine } from "../src/daemon/messages.js";
import { answerQuestion } from "./asks.js";
import { removeHome } from "./remove-home.js";

// The daemon at a limit of the Claude subscription (S5 of cost-tracking#119, task 277): a run that
// ends on it holds every start until its reset, says so once, and its task resumes by itself after.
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
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-hold-")));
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
// A limit the fake ends its turn on, resetting `s` seconds from now.
const limit = (s: number) => ({ limitReached: { rateLimitType: "five_hour", resetsInS: s } });

describe("a run that ends on the subscription's limit", () => {
  it("fails no task, holds every start until the reset, says it once, and resumes the held tasks by themselves after", async () => {
    // Every event on, `quiet` included: a hold is no quiet.
    withDb((db) => setSetting(db, "notify.events", "ask,failure,dismissal,merged,quiet,hold", { level: "user" }));
    runs({ ...limit(3), sleepMs: 200 }, { ...limit(3), sleepMs: 200 }, { ask: "done?" }, { ask: "done?" }, { ask: "done?" });
    addTask("one");
    addTask("two");
    await start({ maxAgents: 10 });
    await until(() => holds().length === 1 && stateOf(1).state === "ready" && stateOf(2).state === "ready", "both runs to end on the limit");
    addTask("three");
    // Held: nothing starts, the third task included, whatever agents.max says.
    await sleep(600);
    expect(starts()).toHaveLength(2);
    expect(stateOf(3)).toMatchObject({ state: "ready", sessionId: null });
    for (const id of [1, 2]) {
      expect(stateOf(id)).toMatchObject({ state: "ready", failureReason: null });
      expect(systemLines(id)).toHaveLength(1);
      expect(systemLines(id)[0]).toMatch(/^Held: 5-hour limit reached, resumes after \d\d:\d\d$/);
    }
    expect(holds()).toEqual([expect.objectContaining({ limit_key: "five_hour", lifted_at: null })]);
    expect(holds()[0]!.told_at).not.toBeNull();
    expect(lines.filter((l) => l.includes("Holding every start on the 5-hour limit"))).toHaveLength(1);
    await sleep(300);
    expect(notifications()).toEqual([["sameboard — 5-hour limit reached", expect.stringMatching(/^No task starts until \d\d:\d\d; held tasks resume by themselves then\.$/)]]);

    // After the reset: each resumed on its session with the prompt saying it was held, before the
    // third, never started (the pick's order), and the third started.
    await until(() => [1, 2, 3].every((id) => stateOf(id).state === "attention"), "every task to ask", 15_000);
    // The order of the launches is the daemon's lines': the fake agents started in one poll write their
    // records as their processes boot, in any order (task 418).
    const launched = lines.flatMap((l) => /Task (\d+): doing \(/.exec(l)?.[1] ?? []).map(Number);
    expect(launched.slice(2)).toEqual([expect.any(Number), expect.any(Number), 3]);
    expect(launched.slice(2, 4).sort()).toEqual([1, 2]);
    const [first, second, ...after] = starts();
    expect(after).toHaveLength(3);
    expect(after.filter((s) => !s.args.includes("--resume"))).toHaveLength(1);
    const resumed = after.filter((s) => s.args.includes("--resume"));
    expect(resumed.map((s) => arg(s, "--resume")).sort()).toEqual([arg(first!, "--session-id"), arg(second!, "--session-id")].sort());
    for (const s of resumed) expect(promptOf(s)).toBe(HELD_RESUME_PROMPT);
    expect(lines.filter((l) => l.includes("The hold has ended"))).toHaveLength(1);
    // One notification for the hold, none when it ended, no failure, no quiet: then the asks.
    expect(notifications().filter((n) => n[0] === "sameboard — 5-hour limit reached")).toHaveLength(1);
    expect(notifications().some((n) => n[1]?.startsWith("Failed"))).toBe(false);
    expect(notifications().some((n) => n[0] === "sameboard — all quiet")).toBe(false);
  }, 30_000);

  it("holds again a task that hits the limit again, as a new hold told again", async () => {
    runs(limit(1), limit(1), { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the task to ask", 15_000);
    expect(starts()).toHaveLength(3);
    expect(holds()).toHaveLength(2);
    expect(systemLines(1)).toHaveLength(2);
    await sleep(300);
    expect(notifications().filter((n) => n[0] === "sameboard — 5-hour limit reached")).toHaveLength(2);
  }, 30_000);

  it("keeps the hold across a restart, and the developer's lift starts tasks at the next poll", async () => {
    withDb((db) => recordHold(db, { key: "five_hour", resetsAt: Date.now() / 1000 + 3600 }));
    runs({ ask: "done?" });
    addTask("one");
    let daemon = await start();
    await sleep(300);
    await daemon.stop();
    daemon = await start();
    await sleep(300);
    expect(starts()).toHaveLength(0);
    expect(stateOf(1).state).toBe("ready");
    withDb((db) => liftHold(db));
    await until(waitingFor(1), "the task to start and ask");
    expect(withDb((db) => activeHold(db))).toBeUndefined();
  });

  it("records the hold when the agent asked in that run, its task staying in Attention", async () => {
    runs({ ask: "which?", ...limit(3600) });
    addTask("one");
    addTask("two");
    await start({ maxAgents: 1 });
    await until(() => holds().length === 1 && waitingFor(1)(), "the hold and the ask");
    await sleep(300);
    expect(stateOf(1).state).toBe("attention");
    expect(systemLines(1)).toEqual([]);
    expect(starts()).toHaveLength(1);
    expect(stateOf(2).state).toBe("ready");
  });

  it("lets a pause asked for win: the task is paused, and the hold still stops every other start", async () => {
    // It ignores the interrupt, so its run goes on to end on the limit with the pause asked for.
    runs({ ...limit(3600), sleepMs: 800, noAck: true });
    addTask("one");
    addTask("two");
    await start({ maxAgents: 1, interruptMs: 20_000 });
    await until(() => stateOf(1).state === "doing" && starts().length === 1, "the run to start");
    withDb((db) => requestPause(db, 1));
    await until(() => holds().length === 1 && stateOf(1).state === "attention", "the pause and the hold");
    expect(systemLines(1)).toEqual(["Paused by you"]);
    await sleep(300);
    expect(starts()).toHaveLength(1);
    expect(stateOf(2).state).toBe("ready");
  });

  it("resumes an agent that stopped without asking during a hold after it, with the prompt saying so, not in place", async () => {
    runs(limit(4), { sleepMs: 500 }, { ask: "done?" }, { ask: "done?" });
    addTask("one");
    addTask("two");
    await start({ maxAgents: 2, noAskRetries: 2 });
    // The task that ended on the limit is resumed at once, so the two are never waited for ready together.
    const stoppedLine = (id: number) => systemLines(id).some((l) => l.startsWith("The agent stopped without asking"));
    await until(() => holds().length === 1 && [1, 2].some((id) => stoppedLine(id) && stateOf(id).state === "ready"), "the run to end during the hold");
    // Which of the two took the run that stopped without asking depends on which process started first.
    const stopped = [1, 2].find(stoppedLine)!;
    expect(stopped).toBeDefined();
    expect(systemLines(stopped)).toEqual([expect.stringMatching(/^The agent stopped without asking while sameboard holds every start \(5-hour limit reached\); sameboard resumes it after \d\d:\d\d\.$/)]);
    expect(stateOf(stopped).failureReason).toBeNull();
    await until(() => waitingFor(1)() && waitingFor(2)(), "both to ask after the hold", 15_000);
    const second = starts().filter((s) => s.args.includes("--resume")).find((s) => arg(s, "--resume") === stateOf(stopped).sessionId)!;
    expect(promptOf(second)).toBe(NO_ASK_PROMPT);
  }, 30_000);

  it("delivers the answer the run took before it ended on the limit, and resumes it with the held prompt", async () => {
    runs({ ask: "which?" }, limit(2), { ask: "done?" });
    addTask("one");
    await start();
    await until(waitingFor(1), "the ask");
    withDb((db) => answerQuestion(db, listOpenAsks(db)[0]!.id, "That one."));
    await until(() => holds().length === 1 && stateOf(1).state === "ready", "the hold");
    // The answer is in the session: not given again.
    expect(withDb((db) => db.prepare("SELECT count(*) AS n FROM messages WHERE answers IS NOT NULL AND delivered_at IS NULL").get())).toEqual({ n: 0 });
    expect(withDb((db) => undeliveredContext(db, 1))).toEqual([]);
    await until(() => starts().length === 3 && waitingFor(1)(), "the resume", 15_000);
    expect(promptOf(starts()[2]!)).toBe(HELD_RESUME_PROMPT);
  }, 30_000);

  it("fails every other error ending at once, as before, with no hold", async () => {
    runs({ errorResult: "API Error: 529 Overloaded" });
    addTask("one");
    await start();
    await until(() => stateOf(1).state === "failed", "the failure");
    expect(stateOf(1).failureReason).toBe("API Error: 529 Overloaded");
    expect(holds()).toEqual([]);
  });
});

describe("the hold's words", () => {
  it("names the limit and the reset time, the same everywhere", () => {
    const now = new Date(2026, 11, 16, 2, 0);
    expect(heldLine({ name: "5-hour", until: new Date(2026, 11, 16, 6, 0).toISOString() }, now)).toBe("Held: 5-hour limit reached, resumes after 06:00");
    expect(heldLine({ name: "Weekly", until: new Date(2026, 11, 18, 9, 5).toISOString() }, now)).toBe("Held: Weekly limit reached, resumes after Fri 18 Dec 09:05");
    expect(noAskHeldLine({ name: "5-hour", until: new Date(2026, 11, 16, 6, 0).toISOString() }, now)).toBe(
      "The agent stopped without asking while sameboard holds every start (5-hour limit reached); sameboard resumes it after 06:00.",
    );
  });
});
