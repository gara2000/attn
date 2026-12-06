// A slice's ask goes to its lead first, end to end (ADR 0010; task 137): the daemon, the
// fake agent as the lead and as its slice, the wake, the two tools, the notifications.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createTask,
  getTask,
  listAsksForTask,
  listConversation,
  listOpenAsks,
  openDatabase,
  requestPause,
  waitsForLead,
} from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { AUTOMATIC_ANSWER_START, leadAnswerPrompt, resumePrompt } from "../src/daemon/messages.js";
import { askTitle } from "../src/daemon/notify.js";
import { RUN_HOME } from "./run-home.js";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const ENV_KEYS = ["SWITCH_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_RUNS", "SWITCH_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD"];

let home: string;
let work: string;
let record: string;
let notified: string;
let lines: string[];
let daemon: Daemon | undefined;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "switch-lead-daemon-")));
  work = join(home, "work");
  mkdirSync(work);
  record = join(home, "record.jsonl");
  notified = join(home, "notified.jsonl");
  lines = [];
  process.env.SWITCH_HOME = home;
  process.env.SWITCH_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = record;
  delete process.env.SWITCH_NOTIFY;
  process.env.SWITCH_NOTIFY_CMD = FAKE_NOTIFIER;
  process.env.FAKE_NOTIFIER_RECORD = notified;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SWITCH_NOTIFY = "off";
  process.env.SWITCH_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const inDb = <T>(use: (db: ReturnType<typeof openDatabase>) => T): T => {
  const db = openDatabase();
  try {
    return use(db);
  } finally {
    db.close();
  }
};
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}\n${lines.join("\n")}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
interface Recorded {
  event: string;
  run: number;
  pid: number;
  text?: string;
  name?: string;
  result?: { isError?: boolean; content: { text: string }[] };
}
const records = (): Recorded[] =>
  existsSync(record)
    ? readFileSync(record, "utf8").split("\n").filter(Boolean).flatMap((l) => {
        try {
          return [JSON.parse(l) as Recorded];
        } catch {
          return [];
        }
      })
    : [];
/** The prompt run `n` took. */
const promptOf = (n: number) => records().find((r) => r.event === "prompt" && r.run === n)?.text;
const ended = (n: number) => () => records().some((r) => r.event === "end" && r.run === n);
const notifications = (): string[][] =>
  existsSync(notified) ? readFileSync(notified, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const said = (text: string) => () => lines.some((l) => l.includes(text));

// One agent at a time, so the runs come in a known order. Task 1 is the lead, task 2 its slice.
async function start(runs: object[]): Promise<void> {
  process.env.FAKE_AGENT_RUNS = JSON.stringify(runs);
  inDb((db) => createTask(db, "lead the tags", work, undefined, "ready", undefined, [], "lead"));
  const started = await startDaemon({ pollMs: 20, pullRequestCheckMs: 60_000, print: (l) => lines.push(l), maxAgents: 1, noAskRetries: 0 });
  if ("alreadyRunning" in started) throw new Error("daemon already running");
  daemon = started.daemon;
}
/** The lead's first run: it creates its slice, releases it, and waits. */
const SCOPED = {
  calls: [
    { name: "create_task", arguments: { title: "Add a tag", description: "the contract" } },
    { name: "ready_task", arguments: { task: 2 } },
  ],
  ask: "waiting for #2",
  askKind: "waiting",
};

describe("a lead and its slice, with the daemon", () => {
  it("wakes the lead with the slice's ask, which is not the developer's; the lead's answer resumes the slice, marked as its lead's; nothing is notified", async () => {
    await start([
      SCOPED,
      { ask: "Tabs or spaces?" },
      {
        calls: [{ name: "answer_task", arguments: { task: 2, text: "Spaces: Brief, Decisions, line 2." } }],
        notes: ["Answered default#2: spaces (Brief, Decisions, line 2)."],
        ask: "waiting for #2",
        askKind: "waiting",
      },
      { ask: "done", askKind: "handback" },
    ]);
    await until(said("Task 2: waiting for its lead, task 1 (ask 2-1)"), "the slice to ask");
    await until(ended(3), "the lead to answer");
    // Run 3 is the lead's, woken by Switch with the event.
    expect(lines.some((l) => l.includes("Task 1: waiting for its slices (ask 1-1)"))).toBe(true);
    expect(lines.some((l) => l.includes("Task 1: woken with 1 event(s) of its slices (ask 1-1)"))).toBe(true);
    const woken = promptOf(3)!;
    expect(woken).toContain(`${AUTOMATIC_ANSWER_START} one event on the tasks you lead`);
    expect(woken).toContain("default#2 (Add a tag) asked, kind `question` (ask 2-1):\n\nTabs or spaces?");
    expect(records().filter((r) => r.event === "call" && r.run === 3).map((r) => [r.name, r.result?.isError ?? false])).toEqual([["answer_task", false]]);
    expect(lines.some((l) => l.includes("Task 2: answered by its lead, task 1 (ask 2-1)"))).toBe(true);
    // Run 4 is the slice's, resumed with the lead's answer under the line that says whose it is.
    await until(ended(4), "the slice to resume");
    expect(promptOf(4)).toBe(leadAnswerPrompt("Tabs or spaces?", "Spaces: Brief, Decisions, line 2.", { id: 1, project: "default" }));
    expect(promptOf(4)).not.toBe(resumePrompt("Tabs or spaces?", "Spaces: Brief, Decisions, line 2."));
    expect(inDb((db) => listAsksForTask(db, 2)[0])).toMatchObject({ answer: "Spaces: Brief, Decisions, line 2.", answeredBy: { id: 1, project: "default" } });
    expect(inDb((db) => listConversation(db, 1).filter((m) => m.kind === "note").map((m) => m.body))).toEqual([
      "Answered default#2: spaces (Brief, Decisions, line 2).",
    ]);
    // The slice's hand-back is with its lead again; the developer was never asked nor notified.
    await until(said("Task 2: waiting for its lead, task 1 (ask 2-2)"), "the slice to hand back");
    expect(inDb((db) => listOpenAsks(db))).toEqual([]);
    expect(lines.some((l) => l.includes("waiting for the developer"))).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(notifications()).toEqual([]);
  });

  it("notifies the developer when the lead passes the ask on, and not before", async () => {
    await start([
      SCOPED,
      { ask: "The plan adds a table.", askKind: "plan" },
      {
        calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Approve; the contract did not foresee a schema step." } }],
        ask: "waiting for #2",
        askKind: "waiting",
      },
    ]);
    await until(said("Task 2: waiting for its lead, task 1 (ask 2-1)"), "the slice to ask");
    expect(inDb((db) => listOpenAsks(db))).toEqual([]);
    expect(notifications()).toEqual([]);
    await until(said("Task 2: passed on to the developer by its lead (ask 2-1)"), "the lead to pass it on");
    await until(() => notifications().length === 1, "the notification");
    expect(notifications()).toEqual([[askTitle(2, "2-1"), "The plan adds a table."]]);
    expect(inDb((db) => listOpenAsks(db))).toMatchObject([
      { taskId: 2, kind: "plan", recommendation: "Approve; the contract did not foresee a schema step.", passedBy: { id: 1, project: "default" } },
    ]);
    // The lead waits again, and is not woken for an ask it passed on.
    await until(ended(3), "the lead to wait again");
    await new Promise((r) => setTimeout(r, 200));
    expect(records().filter((r) => r.event === "start").length).toBe(3);
    expect(inDb((db) => getTask(db, 1).state)).toBe("attention");
  });

  it("lets the slice's ask through at once when the lead is paused while it asks", async () => {
    await start([
      SCOPED,
      { ask: "Tabs or spaces?" },
      { sleepMs: 60_000 }, // the lead, woken, at work on the event
    ]);
    await until(said("Task 1: woken with 1 event(s)"), "the lead to be woken");
    await until(() => inDb((db) => getTask(db, 1).state) === "doing", "the lead to work");
    expect(inDb((db) => waitsForLead(db, 2))).toEqual({ id: 1, project: "default" });
    expect(inDb((db) => listOpenAsks(db))).toEqual([]);
    inDb((db) => requestPause(db, 1));
    await until(() => inDb((db) => getTask(db, 1).state) === "attention", "the lead to be paused");
    expect(inDb((db) => listOpenAsks(db).map((a) => a.taskId))).toEqual([2]);
    expect(inDb((db) => waitsForLead(db, 2))).toBeUndefined();
  });
});
