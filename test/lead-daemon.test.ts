// A slice's ask goes to its lead first, end to end (ADR 0010; task 137): the daemon, the
// fake agent as the lead and as its slice, the wake, the two tools, the notifications.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProject,
  closeTask,
  createTask,
  getTask,
  liftHold,
  listAsksForTask,
  networkRetryLine,
  recordHold,
  listConversation,
  listOpenAsks,
  openDatabase,
  readyTask,
  requestPause,
  COLD_WAKE_MS,
  retryTask,
  tellTask,
  setSetting,
  waitsForLead,
} from "../src/core/index.js";
import { TRANSIENT_RETRIES, TRANSIENT_WAITS_MS, startDaemon, type Daemon } from "../src/daemon/index.js";
import { HELD_RESUME_PROMPT, NETWORK_RETRY_PROMPT, heldLine, CONFINED_LINE, freshSessionLine, freshSessionParagraph, freshWakePrompt, isFreshWake, AUTOMATIC_ANSWER_START, RENEWAL_INSTRUCTIONS, conversationLimitLine, conversationLimitParagraph, leadAnswerPrompt, renewalFailedLine, renewedLine, renewedParagraph, resumePrompt } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { agentInstructions } from "../src/daemon/instructions.js";
import { RULES_HEADING } from "../src/daemon/instructions/rules.js";
import { removeHome } from "./remove-home.js";
import { jsonLines } from "./json-lines.js";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const FAKE_GH = join(import.meta.dirname, "fixtures", "fake-gh.mjs");
const ENV_KEYS = ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_RUNS", "SAMEBOARD_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD", "SAMEBOARD_GH_BIN", "FAKE_GH_STATES"];

let home: string;
let work: string;
let record: string;
let notified: string;
let lines: string[];
let daemon: Daemon | undefined;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-lead-daemon-")));
  work = join(home, "work");
  mkdirSync(work);
  record = join(home, "record.jsonl");
  notified = join(home, "notified.jsonl");
  lines = [];
  process.env.SAMEBOARD_HOME = home;
  process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = record;
  delete process.env.SAMEBOARD_NOTIFY;
  process.env.SAMEBOARD_NOTIFY_CMD = FAKE_NOTIFIER;
  process.env.FAKE_NOTIFIER_RECORD = notified;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  // The daemon never waits for its notifier: a notification still on its way when the
  // test ends would write into the home while it is removed (ENOTEMPTY, task 170). Each
  // test waits for the notifications it causes, which this checks.
  const before = notifications();
  await new Promise((r) => setTimeout(r, 500));
  expect(notifications(), "a notification arrived after the test ended").toEqual(before);
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SAMEBOARD_NOTIFY = "off";
  process.env.SAMEBOARD_HOME = RUN_HOME;
  removeHome(home);
});

const inDb = <T>(use: (db: ReturnType<typeof openDatabase>) => T): T => {
  const db = openDatabase();
  try {
    return use(db);
  } finally {
    db.close();
  }
};
/** Waits for `check`, 15 s for each of the `runs` agent runs it waits for: each run is a process whose time follows the machine's load. */
async function until(check: () => boolean, what: string, runs = 1): Promise<void> {
  const deadline = Date.now() + 15_000 * runs;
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
  args?: string[];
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
const notifications = (): string[][] => jsonLines<string[]>(notified);
const said = (text: string) => () => lines.some((l) => l.includes(text));

// One agent at a time, so the runs come in a known order. Task 1 is the lead, task 2 its slice.
async function start(runs: object[], pullRequestCheckMs = 60_000, maxAgents = 1, more: object = {}): Promise<void> {
  process.env.FAKE_AGENT_RUNS = JSON.stringify(runs);
  inDb((db) => createTask(db, "lead the tags", work, "lead"));
  const started = await startDaemon({ pollMs: 20, pullRequestCheckMs, print: (l) => lines.push(l), maxAgents, noAskRetries: 0, ...more });
  if ("alreadyRunning" in started) throw new Error("daemon already running");
  daemon = started.daemon;
}
/** The lead's first run: it creates its slice, releases it, and waits. */
const SCOPED = {
  calls: [
    { name: "create_task", arguments: { title: "Add a tag", description: "the contract", type: "investigator" } },
    { name: "ready_task", arguments: { task: 2 } },
  ],
  ask: "waiting for #2",
  askKind: "waiting",
};

describe("a lead and its slice, with the daemon", () => {
  it("tells a lead and its slice each the rules of its own task's scope", async () => {
    inDb((db) => {
      addProject(db, "other");
      setSetting(db, "rules", "Never mention sameboard outside it", { level: "user" });
      setSetting(db, "rules", "Rule of the default project", { level: "project", project: "default" });
      setSetting(db, "rules", "Rule of the other project", { level: "project", project: "other" });
    });
    await start([
      {
        calls: [
          { name: "create_task", arguments: { title: "Add a tag", description: "the contract", type: "investigator", project: "other" } },
        ],
        ask: "waiting for #2",
        askKind: "waiting",
      },
      { ask: "Tabs or spaces?" },
    ]);
    // ready_task reaches the lead's own project only: the slice, in another, is made Ready here.
    await until(ended(1), "the lead's first run");
    inDb((db) => readyTask(db, 2));
    await until(ended(2), "the slice's run");
    const prompt = (n: number) => {
      const args = records().find((r) => r.event === "start" && r.run === n)!.args!;
      return args[args.indexOf("--append-system-prompt") + 1]!;
    };
    const rules = (...r: string[]) => `\n\n${RULES_HEADING}\n\n${r.map((x) => `- ${x}`).join("\n")}`;
    expect(prompt(1)).toBe(`${agentInstructions("lead", null, false)}${rules("Never mention sameboard outside it", "Rule of the default project")}`);
    expect(inDb((db) => getTask(db, 2).project)).toBe("other");
    expect(prompt(2)).toBe(`${agentInstructions("investigator", null, false)}${rules("Never mention sameboard outside it", "Rule of the other project")}`);
  });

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
      { ask: "And the width?" },
      // The lead, woken by the slice's second ask, answers it too: a lead cannot wait with it open.
      {
        calls: [{ name: "answer_task", arguments: { task: 2, text: "80 columns." } }],
        ask: "waiting for #2",
        askKind: "waiting",
      },
      { sleepMs: 60_000 }, // the slice, resumed, at work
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
    // The slice's next ask is with its lead again; the developer was never asked nor notified.
    await until(said("Task 2: waiting for its lead, task 1 (ask 2-2)"), "the slice to ask again");
    expect(inDb((db) => listOpenAsks(db))).toEqual([]);
    expect(lines.some((l) => l.includes("waiting for the developer"))).toBe(false);
    // The slice's second ask wakes the lead again (run 5): wait for that run to end, so that
    // a notification it causes is seen whatever the machine's speed.
    await until(ended(5), "the lead to be woken again");
    expect(records().filter((r) => r.event === "call" && r.run === 5).map((r) => [r.name, r.result?.isError ?? false])).toEqual([["answer_task", false]]);
    expect(records().find((r) => r.event === "ask" && r.run === 5)?.result?.isError ?? false).toBe(false);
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
    expect(notifications()).toEqual([["default#2 Add a tag", "Passed on by its lead: plan to approve — The plan adds a table."]]);
    expect(inDb((db) => listOpenAsks(db))).toMatchObject([
      { taskId: 2, kind: "plan", recommendation: "Approve; the contract did not foresee a schema step.", passedBy: { id: 1, project: "default" } },
    ]);
    // The lead waits again, and is not woken for an ask it passed on.
    await until(ended(3), "the lead to wait again");
    await new Promise((r) => setTimeout(r, 200));
    expect(records().filter((r) => r.event === "start").length).toBe(3);
    expect(inDb((db) => getTask(db, 1).state)).toBe("attention");
  });

  it("gives a slice's hand-back to its lead, which checks it and passes it on: then it is the developer's, and notified", async () => {
    await start([
      SCOPED,
      {
        calls: [{ name: "doc_write", arguments: { title: "Findings", body: "Tags are stored in one column." } }],
        ask: "Findings written: criteria 1 and 2 met.",
        askKind: "handback",
      },
      {
        calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Accept: criterion 1 (Findings, line 1) and 2 are met." } }],
        notes: ["Passed default#2's hand-back on: criteria 1 and 2 checked."],
        ask: "waiting for #2",
        askKind: "waiting",
      },
    ]);
    await until(said("Task 2: waiting for its lead, task 1 (ask 2-1)"), "the slice to hand back");
    expect(records().filter((r) => r.event === "call" && r.run === 2).map((r) => [r.name, r.result?.isError ?? false])).toEqual([["doc_write", false]]);
    expect(inDb((db) => listOpenAsks(db))).toEqual([]);
    await until(ended(3), "the lead to check it");
    expect(promptOf(3)).toContain("default#2 (Add a tag) asked, kind `handback` (ask 2-1):\n\nFindings written: criteria 1 and 2 met.");
    await until(() => notifications().length === 1, "the notification");
    expect(inDb((db) => listOpenAsks(db))).toMatchObject([
      { taskId: 2, kind: "handback", recommendation: "Accept: criterion 1 (Findings, line 1) and 2 are met.", passedBy: { id: 1, project: "default" } },
    ]);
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

// M3 (task 138): the lead follows a merge, releases the next slice, and hands back at the end.
describe("a lead at its conversation's limit, with the daemon (task 223)", () => {
  it("keeps the lead's size from its stream, tells it once at a wake over the limit, and resumes the same session", async () => {
    inDb((db) => setSetting(db, "lead.conversation-limit", "50000", { level: "user" }));
    const answers = (text: string) => ({
      calls: [{ name: "answer_task", arguments: { task: 2, text } }],
      ask: "waiting for #2",
      askKind: "waiting",
    });
    await start([
      { ...SCOPED, size: 60_000 },
      { ask: "Tabs or spaces?", size: 90_000 },
      { ...answers("Spaces."), size: 65_000 },
      { ask: "And the width?" },
      { ...answers("80 columns."), size: 66_000 },
      { sleepMs: 60_000 }, // the slice, resumed, at work
    ]);
    const kept = () => inDb((db) => db.prepare("SELECT id, conversation_tokens AS tokens FROM tasks ORDER BY id").all());
    await until(ended(3), "the lead to be woken");
    const limit = { tokens: 60_000, limit: 50_000 };
    // The paragraph comes last, after the events; the conversation says the same.
    const woken = promptOf(3)!;
    expect(woken).toContain("default#2 (Add a tag) asked, kind `question` (ask 2-1):\n\nTabs or spaces?");
    expect(woken).toContain(`\n\n${conversationLimitParagraph(limit)}\n\nContinue the task with this answer.`);
    expect(inDb((db) => listAsksForTask(db, 1)[0]!.answer!.endsWith(`again.\n\n${conversationLimitParagraph(limit)}`))).toBe(true);
    expect(inDb((db) => listConversation(db, 1).filter((m) => m.kind === "system").map((m) => m.body))).toContain(conversationLimitLine(limit));
    expect(lines.some((l) => l.includes("Task 1: its conversation, 60000 tokens, is over its limit of 50000: told so"))).toBe(true);
    // The slice's size is not kept; the lead's is its last run's.
    await until(() => JSON.stringify(kept()) === JSON.stringify([{ id: 1, tokens: 65_000 }, { id: 2, tokens: null }]), "the lead's size after run 3");
    // Told once: the next wake, still over the limit, does not repeat it, and resumes the same session.
    await until(ended(5), "the lead to be woken again");
    const again = promptOf(5)!;
    expect(again).toContain("And the width?");
    expect(again).not.toContain("lead.conversation-limit");
    expect(inDb((db) => listConversation(db, 1).filter((m) => m.body.includes("lead.conversation-limit")).length)).toBe(2); // the line, and the answer of run 3
    const session = (run: number) => {
      const args = records().find((r) => r.event === "start" && r.run === run)!.args!;
      const at = args.indexOf("--resume");
      return at < 0 ? undefined : args[at + 1];
    };
    expect(session(3)).toBeDefined();
    expect(session(5)).toBe(session(3));
    await until(() => JSON.stringify(kept()) === JSON.stringify([{ id: 1, tokens: 66_000 }, { id: 2, tokens: null }]), "the lead's size after run 5");
  });
});

describe("a lead woken while its last run has not ended (task 238)", () => {
  it("is woken only once that run has ended, so it is told the size that run reached", async () => {
    inDb((db) => setSetting(db, "lead.conversation-limit", "50000", { level: "user" }));
    // The lead closes its first slice, which frees the second: an event that wakes it,
    // there before its `waiting` ask, made while its process has not exited yet.
    await start([
      {
        calls: [
          { name: "create_task", arguments: { title: "First", description: "one", type: "investigator" } },
          { name: "create_task", arguments: { title: "Second", description: "two", type: "investigator", depends_on: [2] } },
          { name: "close_task", arguments: { task: 2 } },
        ],
        ask: "waiting for #2",
        askKind: "waiting",
        sleepMs: 1000,
        size: 60_000,
      },
      { calls: [{ name: "ready_task", arguments: { task: 3 } }], ask: "waiting for #3", askKind: "waiting" },
      { sleepMs: 60_000 }, // the second slice, at work
    ]);
    await until(ended(2), "the lead to be woken", 2);
    expect(promptOf(2)).toContain(conversationLimitParagraph({ tokens: 60_000, limit: 50_000 }));
    expect(lines.some((l) => l.includes("Task 1: its conversation, 60000 tokens, is over its limit of 50000: told so"))).toBe(true);
  });
});

describe("a lead renewed at its conversation's limit, with the daemon (task 224)", () => {
  const answers = (text: string) => ({
    calls: [{ name: "answer_task", arguments: { task: 2, text } }],
    ask: "waiting for #2",
    askKind: "waiting",
  });
  // The lead scopes (its doc Brief written), its slice asks, the lead is woken and told it is over
  // the limit, the slice asks again, the lead is woken again: run 5 is the one that renews.
  const runs = (fifth: object, more: object[] = []) => [
    { ...SCOPED, calls: [{ name: "doc_write", arguments: { title: "Brief", body: "what was agreed" } }, ...SCOPED.calls], size: 60_000 },
    { ask: "Tabs or spaces?" },
    { ...answers("Spaces."), size: 65_000 },
    { ask: "And the width?" },
    { ...answers("80 columns."), size: 30_000, ...fifth },
    ...more,
  ];
  const marks = () => inDb((db) => db.prepare("SELECT conversation_tokens AS tokens, limit_told_at AS told FROM tasks WHERE id = 1").get()) as { tokens: number | null; told: string | null };
  const systemLines = () => inDb((db) => listConversation(db, 1).filter((m) => m.kind === "system").map((m) => m.body));
  const eventsOf = (run: number) => records().filter((r) => r.run === run && ["compact", "prompt", "message"].includes(r.event));
  const argsOf = (run: number) => records().find((r) => r.event === "start" && r.run === run)!.args!;
  const briefNumber = () => inDb((db) => (db.prepare("SELECT id FROM docs WHERE task_id = 1 AND title = 'Brief'").get() as { id: number }).id);
  const waitingAnswer = (n: number) => inDb((db) => listAsksForTask(db, 1).filter((a) => a.kind === "waiting")[n]!.answer!);
  beforeEach(() => inDb((db) => setSetting(db, "lead.conversation-limit", "50000", { level: "user" })));

  it("writes /compact first at the wake after the told run, then the wake text saying so, on the same session", async () => {
    await start(runs({ compact: { pre: 65_000, post: 9_000 } }, [{ sleepMs: 60_000 }]));
    await until(ended(5), "the renewed run");
    // Run 3 was told, and did not compact.
    expect(eventsOf(3).map((e) => e.event)).toEqual(["prompt"]);
    const [compact, prompt, ...rest] = eventsOf(5);
    expect(compact).toMatchObject({ event: "compact", text: `/compact ${RENEWAL_INSTRUCTIONS}` });
    expect(prompt!.event).toBe("prompt");
    expect(rest).toEqual([]);
    // The wake text: renewed first, naming the Brief, then the events as usual, told once.
    const woken = resumePrompt("waiting for #2", waitingAnswer(1));
    expect(prompt!.text).toBe(`${renewedParagraph(briefNumber())}\n\n${woken}`);
    expect(prompt!.text).toContain(`read your doc \`Brief\` (doc ${briefNumber()})`);
    expect(prompt!.text).toContain("Event 1 of 1. default#2 (Add a tag) asked, kind `question` (ask 2-2):\n\nAnd the width?");
    expect(prompt!.text).not.toContain("Tabs or spaces?");
    // The same session, resumed; no --autocompact.
    const resumed = (run: number) => argsOf(run)[argsOf(run).indexOf("--resume") + 1];
    expect(resumed(5)).toBe(resumed(3));
    expect(argsOf(5)).not.toContain("--autocompact");
    // The line in its conversation; the mark cleared; the size its run's last.
    expect(systemLines()).toContain(renewedLine({ pre: 65_000, post: 9_000 }));
    await until(() => marks().tokens === 30_000, "the size of the renewed run");
    expect(marks().told).toBeNull();
    expect(lines.some((l) => l.includes("Task 1: its conversation was renewed, from 65000 tokens to 9000"))).toBe(true);
    // The log holds the compaction's lines, before the turn's.
    const log = readFileSync(join(home, "logs", "task-1.log"), "utf8");
    expect(log.indexOf('"subtype":"compact_boundary"')).toBeGreaterThan(-1);
    expect(log.indexOf('"local_command":"compact"')).toBeLessThan(log.lastIndexOf("fake agent output (run 5)"));
  });

  it("a failed compaction wakes the lead with its events all the same, says so, and the next wake tries again", async () => {
    await start(
      runs({ compactFails: "Error: No messages to compact" }, [{ ask: "And the font?" }, { ...answers("Mono."), compact: { pre: 40_000, post: 8_000 } }, { sleepMs: 60_000 }]),
    );
    await until(ended(5), "the run whose renewal failed");
    const [compact, prompt] = eventsOf(5);
    expect(compact!.event).toBe("compact");
    expect(prompt!.text).toBe(resumePrompt("waiting for #2", waitingAnswer(1)));
    expect(prompt!.text).toContain("And the width?");
    expect(systemLines()).toContain(renewalFailedLine("Error: No messages to compact"));
    expect(marks().told).not.toBeNull();
    await until(ended(7), "the next wake");
    expect(eventsOf(7).map((e) => e.event)).toEqual(["compact", "prompt"]);
    expect(eventsOf(7)[1]!.text).toContain("And the font?");
    expect(systemLines()).toContain(renewedLine({ pre: 40_000, post: 8_000 }));
    await until(() => marks().told === null, "the mark cleared");
  });

  it("a run that ends in its compaction fails as any run that ends without asking; its retry carries the events", async () => {
    await start(runs({ compactExit: 1 }, [{ ...answers("80 columns."), compact: { pre: 65_000, post: 9_000 } }, { sleepMs: 60_000 }]));
    await until(() => inDb((db) => getTask(db, 1).state) === "failed", "the lead to fail");
    expect(eventsOf(5).map((e) => e.event)).toEqual(["compact"]);
    expect(marks().told).not.toBeNull();
    inDb((db) => retryTask(db, 1));
    await until(ended(6), "the retry");
    const events = eventsOf(6);
    expect(events.map((e) => e.event)).toEqual(["compact", "prompt"]);
    expect(events[1]!.text).toContain("And the width?");
    expect(systemLines()).toContain(renewedLine({ pre: 65_000, post: 9_000 }));
  });

  it("is not renewed when the developer answers its waiting ask themselves", async () => {
    // Told at its first wake, the lead passes the slice's ask on and waits: nothing wakes it but the developer.
    await start([
      ...runs({}).slice(0, 2),
      { calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Spaces." } }], ask: "waiting for #2", askKind: "waiting", size: 65_000 },
      { ask: "waiting for #2", askKind: "waiting" },
    ]);
    await until(() => inDb((db) => getTask(db, 1).state === "attention" && listAsksForTask(db, 1).filter((a) => a.kind === "waiting").length === 2), "the told lead to wait");
    expect(marks().told).not.toBeNull();
    inDb((db) => tellTask(db, 1, "Carry on."));
    await until(ended(4), "the lead's run on the developer's answer");
    expect(eventsOf(4).map((e) => e.event)).toEqual(["prompt"]);
    expect(eventsOf(4)[0]!.text).toContain("Carry on.");
    expect(records().some((r) => r.event === "compact")).toBe(false);
    expect(marks().told).not.toBeNull();
  });
});

describe("a lead's cold wake-up can start a fresh session, with the daemon (kaizen#466)", () => {
  const BRIEF = "# Brief\n\nWhat was agreed.\n\n## In flight\n\nThe slice is released.";
  const WAITS = { ask: "waiting for #2", askKind: "waiting" };
  // The lead scopes (its Brief written, with In flight), its slice asks, the lead is woken (its
  // first wake after scoping) and passes the ask on, then waits: nothing wakes it until the
  // developer has answered the slice and the slice asks again, which the test decides. Run 5 is that wake.
  const ANSWERS = { calls: [{ name: "answer_task", arguments: { task: 2, text: "80 columns." } }], ...WAITS };
  const AT_WORK = { sleepMs: 60_000 }; // the slice, resumed
  const passedOn = () => until(() => notifications().length === 1, "the notification of the ask passed on");
  const runs = (fifth: object = ANSWERS, more: object[] = [AT_WORK], brief = BRIEF) => [
    { ...SCOPED, calls: [{ name: "doc_write", arguments: { title: "Brief", body: brief } }, ...SCOPED.calls] },
    { ask: "Tabs or spaces?" },
    { calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Spaces, I think." } }], ...WAITS },
    { ask: "And the width?" },
    fifth,
    ...more,
  ];
  const argsOf = (run: number) => records().find((r) => r.event === "start" && r.run === run)!.args!;
  const after = (run: number, flag: string) => (argsOf(run).includes(flag) ? argsOf(run)[argsOf(run).indexOf(flag) + 1] : undefined);
  const started = (n: number) => () => records().some((r) => r.event === "start" && r.run === n);
  const waitingAsks = () => inDb((db) => listAsksForTask(db, 1).filter((a) => a.kind === "waiting"));
  const systemLines = () => inDb((db) => listConversation(db, 1).filter((m) => m.kind === "system").map((m) => m.body));
  const briefNumber = () => inDb((db) => (db.prepare("SELECT id FROM docs WHERE task_id = 1 AND title = 'Brief'").get() as { id: number }).id);
  const on = () => inDb((db) => setSetting(db, "lead.wake-up", "fresh-when-cold", { level: "project", project: "default" }));
  /** The lead's open ask made `ms` old: what stands for the end of its last run. */
  const aged = (ms = COLD_WAKE_MS + 60_000) =>
    inDb((db) => {
      const r = db
        .prepare("UPDATE messages SET created_at = ? WHERE task_id = 1 AND kind = 'question' AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = messages.id)")
        .run(new Date(Date.now() - ms).toISOString());
      expect(Number(r.changes)).toBe(1);
    });
  /** The lead waits on its second `waiting` ask, its first wake behind it, the slice's ask with the developer. */
  async function waitsAgain(): Promise<void> {
    await until(() => waitingAsks().length === 2 && inDb((db) => getTask(db, 1).state) === "attention" && ended(3)(), "the lead to wait again", 3);
  }
  /** The developer answers the slice, which asks again: what wakes the lead. */
  const sliceAsksAgain = () => inDb((db) => tellTask(db, 2, "Spaces."));

  it("a cold wake with the default setting runs with --resume, as today", async () => {
    await start(runs());
    await waitsAgain();
    aged(5 * 60 * 60_000);
    sliceAsksAgain();
    await until(ended(5), "the lead's second wake", 2);
    expect(after(5, "--resume")).toBe(after(3, "--resume"));
    expect(argsOf(5)).not.toContain("--session-id");
    expect(promptOf(5)).toBe(resumePrompt("waiting for #2", waitingAsks()[1]!.answer!));
    expect(isFreshWake(waitingAsks()[1]!.answer!)).toBe(false);
    expect(systemLines()).not.toContain(freshSessionLine());
    await passedOn();
  });

  it("with fresh-when-cold, a cold wake starts a new session: --session-id with a new id, no --resume, and its first text is the fresh paragraph, the events and the lead's last answer", async () => {
    on();
    await start(runs());
    await waitsAgain();
    aged();
    sliceAsksAgain();
    await until(ended(5), "the lead's second wake", 2);
    const first = after(1, "--session-id")!;
    expect(after(3, "--resume")).toBe(first);
    const fresh = after(5, "--session-id")!;
    expect(fresh).toBeDefined();
    expect(fresh).not.toBe(first);
    expect(argsOf(5)).not.toContain("--resume");
    expect(inDb((db) => getTask(db, 1).sessionId)).toBe(fresh);
    // Its first text, whole.
    const answer = waitingAsks()[1]!.answer!;
    const ask = inDb((db) => listConversation(db, 2).find((m) => m.body === "Tabs or spaces?")!.id);
    const answered = inDb((db) => listConversation(db, 2).find((m) => m.body === "Spaces.")!.id);
    expect(promptOf(5)).toBe(`${freshWakePrompt(answer)}\n\n${CONFINED_LINE}`);
    expect(promptOf(5)).toBe(
      [
        freshSessionParagraph(briefNumber()),
        `${AUTOMATIC_ANSWER_START} 2 events on the tasks you lead since your last turn, oldest first.`,
        "Event 1 of 2. The developer answered ask 2-1 (question) of default#2 (Add a tag) themselves, which you had passed on. Nothing to answer: take it into account, and correct the Brief if it changes what was agreed.\n\nThe ask:\nTabs or spaces?\n\nThe developer's answer:\nSpaces.",
        "---",
        "Event 2 of 2. default#2 (Add a tag) asked, kind `question` (ask 2-2):\n\nAnd the width?\n\nIt waits for you: answer it with `answer_task` or pass it on with `pass_to_developer`, task 2.",
        "---",
        `Your last answer to each task named above, written by an earlier session of yours:\n\ndefault#2 (Add a tag): you passed its ask 2-1 on to the developer (entry #${ask}) with this recommendation:\n> Spaces, I think.\nThe developer answered (entry #${answered}): their answer is in the events above.`,
        "---",
        "Handle each in order, as your routine says, then end your turn on `ask`, kind `waiting`, again.",
        CONFINED_LINE,
      ].join("\n\n"),
    );
    // Still sameboard's automatic answer, with its line in the conversation.
    expect(answer.startsWith(AUTOMATIC_ANSWER_START)).toBe(true);
    expect(systemLines()).toContain(freshSessionLine());
    expect(said("Task 1: its wake-up is cold, so it starts a new session")()).toBe(true);
    expect(records().some((r) => r.event === "compact")).toBe(false);
    await passedOn();
  });

  it("with fresh-when-cold, a warm wake resumes", async () => {
    on();
    await start(runs());
    await waitsAgain();
    aged(COLD_WAKE_MS - 5 * 60_000);
    sliceAsksAgain();
    await until(ended(5), "the lead's second wake", 2);
    expect(after(5, "--resume")).toBe(after(1, "--session-id"));
    expect(argsOf(5)).not.toContain("--session-id");
    expect(systemLines()).not.toContain(freshSessionLine());
    await passedOn();
  });

  it("the first wake after scoping resumes, even cold", async () => {
    on();
    // The lead creates its slice and waits; the slice is released hours later.
    await start([{ calls: [{ name: "doc_write", arguments: { title: "Brief", body: BRIEF } }, SCOPED.calls[0]], ...WAITS }, { ask: "Tabs or spaces?" }, ANSWERS, AT_WORK]);
    await until(() => waitingAsks().length === 1 && inDb((db) => getTask(db, 1).state) === "attention" && ended(1)(), "the lead to wait");
    aged();
    inDb((db) => readyTask(db, 2));
    await until(ended(3), "the lead's first wake", 2);
    expect(after(3, "--resume")).toBe(after(1, "--session-id"));
    expect(argsOf(3)).not.toContain("--session-id");
    expect(systemLines()).not.toContain(freshSessionLine());
  });

  it("a Brief with no In flight section resumes, even cold", async () => {
    on();
    await start(runs(ANSWERS, [AT_WORK], "# Brief\n\nWhat was agreed."));
    await waitsAgain();
    aged();
    sliceAsksAgain();
    await until(ended(5), "the lead's second wake", 2);
    expect(after(5, "--resume")).toBe(after(1, "--session-id"));
    expect(systemLines()).not.toContain(freshSessionLine());
    await passedOn();
  });

  it("the developer's own answer resumes, even cold: to the waiting ask, to a question of the lead's own, and a message to the paused lead", async () => {
    on();
    await start([...runs().slice(0, 3), { ask: "Which way?" }, AT_WORK, AT_WORK]);
    await waitsAgain();
    const first = after(1, "--session-id");
    // The waiting ask, answered by the developer hours later.
    aged();
    inDb((db) => tellTask(db, 1, "Carry on."));
    await until(ended(4), "the lead's run on the developer's answer");
    expect(after(4, "--resume")).toBe(first);
    expect(promptOf(4)).toContain("Carry on.");
    // A question of its own, answered hours later.
    await until(() => inDb((db) => getTask(db, 1).state) === "attention", "the lead to ask");
    aged();
    inDb((db) => tellTask(db, 1, "The first."));
    await until(started(5), "the lead's run on the answer to its question");
    expect(after(5, "--resume")).toBe(first);
    // Paused at work, then told something hours later: a message, which resumes its session.
    await until(() => records().some((r) => r.event === "prompt" && r.run === 5), "the lead to take its prompt");
    inDb((db) => requestPause(db, 1));
    await until(() => inDb((db) => getTask(db, 1).state) === "attention", "the lead to be paused");
    inDb((db) => tellTask(db, 1, "Go on."));
    await until(started(6), "the lead's run on the message");
    expect(after(6, "--resume")).toBe(first);
    for (const run of [4, 5, 6]) expect(argsOf(run)).not.toContain("--session-id");
    expect(systemLines()).not.toContain(freshSessionLine());
    await until(() => notifications().length === 2, "the notifications of the ask passed on and of the lead's question");
  });

  it("a fresh run stopped before its first prompt is started again without --resume, on an id Claude Code never took", async () => {
    on();
    await start(runs({ noPrompt: true }, [ANSWERS, AT_WORK]));
    await waitsAgain();
    aged();
    sliceAsksAgain();
    await until(started(5), "the fresh run to start", 2);
    const never = after(5, "--session-id")!;
    expect(argsOf(5)).not.toContain("--resume");
    // The daemon stops: the run never took its prompt.
    await daemon!.stop();
    daemon = undefined;
    expect(records().some((r) => r.event === "prompt" && r.run === 5)).toBe(false);
    expect(inDb((db) => getTask(db, 1).state)).toBe("ready");
    const again = await startDaemon({ pollMs: 20, pullRequestCheckMs: 60_000, print: (l) => lines.push(l), maxAgents: 1, noAskRetries: 0 });
    if ("alreadyRunning" in again) throw new Error("daemon already running");
    daemon = again.daemon;
    await until(ended(6), "the fresh run started again");
    const third = after(6, "--session-id")!;
    expect(third).toBeDefined();
    expect(third).not.toBe(never);
    expect(third).not.toBe(after(1, "--session-id"));
    expect(argsOf(6)).not.toContain("--resume");
    expect(promptOf(6)).toBe(`${freshWakePrompt(waitingAsks()[1]!.answer!)}\n\n${CONFINED_LINE}`);
    expect(inDb((db) => getTask(db, 1).sessionId)).toBe(third);
    await passedOn();
  });

  it("a fresh run that ends on a network error before taking its first prompt is started again fresh, on a new id, with the same wake (task 435)", async () => {
    on();
    const network = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    await start(runs({ noEcho: true, errorResult: network }, [ANSWERS, AT_WORK]), 60_000, 1, { transientRetries: 3, transientWaitsMs: [20, 20, 20] });
    await waitsAgain();
    aged();
    sliceAsksAgain();
    await until(ended(6), "the fresh run started again", 2);
    const never = after(5, "--session-id")!;
    const again = after(6, "--session-id")!;
    expect(again).toBeDefined();
    expect(again).not.toBe(never);
    expect(argsOf(6)).not.toContain("--resume");
    expect(promptOf(6)).toBe(`${freshWakePrompt(waitingAsks()[1]!.answer!)}\n\n${CONFINED_LINE}`);
    expect(systemLines()).toContain(networkRetryLine(1, 3, 20));
    await passedOn();
  });

  it("a fresh run that took its prompt and failed is retried on its new session, resumed", async () => {
    on();
    await start(runs({ exit: 1 }, [ANSWERS, AT_WORK]));
    await waitsAgain();
    aged();
    sliceAsksAgain();
    await until(() => inDb((db) => getTask(db, 1).state) === "failed", "the fresh run to fail", 2);
    const fresh = after(5, "--session-id")!;
    expect(records().some((r) => r.event === "prompt" && r.run === 5)).toBe(true);
    inDb((db) => retryTask(db, 1));
    await until(ended(6), "the retry");
    expect(after(6, "--resume")).toBe(fresh);
    expect(argsOf(6)).not.toContain("--session-id");
    await until(() => notifications().length === 2, "the notifications of the ask passed on and of the failure");
  });
});

describe("a lead through a merge, with the daemon", () => {
  const ONE = "https://github.com/acme/widgets/pull/1";
  let states: string;
  beforeEach(() => {
    // The first slice opens a pull request, so the work is a git repository of one commit.
    execFileSync("git", ["init", "-q", "-b", "main", work]);
    execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    states = join(home, "gh-states.json");
    process.env.SAMEBOARD_GH_BIN = FAKE_GH;
    process.env.FAKE_GH_STATES = states;
  });
  const github = (answers: Record<string, unknown>) => writeFileSync(states, JSON.stringify(answers));
  const stateOf = (id: number) => inDb((db) => getTask(db, id).state);
  const calls = (run: number) => records().filter((r) => r.event === "call" && r.run === run).map((r) => [r.name, r.result?.isError ?? false]);

  it("is woken by the merge, releases the slice it unblocked, and hands back once every slice is Done", async () => {
    github({ [ONE]: "OPEN" });
    await start(
      [
        // 1. The lead: two slices, the second depending on the first, and only the first released.
        {
          calls: [
            { name: "create_task", arguments: { title: "First", description: "contract 1", type: "builder" } },
            { name: "create_task", arguments: { title: "Second", description: "contract 2", type: "investigator", depends_on: [2] } },
            { name: "ready_task", arguments: { task: 2 } },
          ],
          ask: "waiting for #2",
          askKind: "waiting",
        },
        // 2. The first slice hands back its pull request.
        { pullRequests: [ONE], ask: "Pull request open, checks green.", askKind: "handback" },
        // 3. The lead passes it on.
        { calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Approve: every criterion is met." } }], ask: "waiting", askKind: "waiting" },
        // 4. The lead, woken by the merge: it reads it and releases the second slice.
        {
          notes: ["Merge read: default#2 (acme/widgets#1); the contract of default#3 needs no change.", "Released default#3."],
          calls: [{ name: "ready_task", arguments: { task: 3 } }],
          ask: "waiting for #3",
          askKind: "waiting",
        },
        // 5. The second slice hands back its findings.
        { calls: [{ name: "doc_write", arguments: { title: "Findings", body: "found" } }], ask: "Findings written.", askKind: "handback" },
        // 6. The lead passes it on.
        { calls: [{ name: "pass_to_developer", arguments: { task: 3, recommendation: "Accept." } }], ask: "waiting", askKind: "waiting" },
        // 7. The lead, woken by the developer's close of the last slice: it hands back.
        {
          calls: [{ name: "doc_write", arguments: { title: "Brief", body: "the brief" } }],
          ask: "Built: First and Second, both Done. Reached when: met.",
          askKind: "handback",
        },
      ],
      50,
    );
    await until(ended(3), "the lead to pass the first hand-back on", 3);
    expect(inDb((db) => listOpenAsks(db).map((a) => a.taskId))).toEqual([2]);
    expect(stateOf(3)).toBe("backlog");
    // The developer merges it on GitHub: the daemon closes the slice, which wakes the lead.
    github({ [ONE]: "MERGED" });
    await until(said(`Task 2: done — pull request merged (${ONE})`), "the merge to close the slice");
    await until(ended(4), "the lead to follow the merge");
    const woken = promptOf(4)!;
    expect(woken).toContain(`${AUTOMATIC_ANSWER_START} one event on the tasks you lead`);
    expect(woken).toContain(`default#2 (First) was merged (${ONE}) and is Done.`);
    // The slice it unblocked was released by the lead's run, not by the dependency alone.
    expect(calls(4)).toEqual([["ready_task", false]]);
    expect(inDb((db) => listConversation(db, 1).filter((m) => m.kind === "note").map((m) => m.body))).toEqual([
      "Merge read: default#2 (acme/widgets#1); the contract of default#3 needs no change.",
      "Released default#3.",
    ]);
    await until(ended(6), "the lead to pass the second hand-back on", 2);
    expect(inDb((db) => listOpenAsks(db).map((a) => a.taskId))).toEqual([3]);
    // The developer accepts it and closes it: the lead is woken, and hands back.
    inDb((db) => closeTask(db, 3, "done"));
    await until(ended(7), "the lead to hand back");
    expect(promptOf(7)).toContain("The developer closed default#3 (Second) as Done, with no pull request merged.");
    await until(() => stateOf(1) === "attention", "the lead's hand-back");
    expect(inDb((db) => listOpenAsks(db))).toMatchObject([{ taskId: 1, kind: "handback" }]);
    expect(records().find((r) => r.event === "ask" && r.run === 7)?.result?.isError ?? false).toBe(false);
    // The hand-back is the developer's, so notified: waited for, or the notifier would
    // still be writing into the home as it is removed.
    const handBack = ["default#1 lead the tags", "Hand-back to check — Built: First and Second, both Done. Reached when: met."];
    await until(() => notifications().some((n) => n[0] === handBack[0]), "the hand-back's notification");
    expect(notifications().at(-1)).toEqual(handBack);
    // Seven agent runs, each a process: under load (task 208, about 5 s a run at a load average of 450)
    // they outlast the 30 s that suits the other tests.
  }, 120_000);
});

describe("a lead whose run ends on an error result (task 435)", () => {
  const NETWORK = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
  const LOGIN = "OAuth token has expired. Please run /login";
  const stateOf = (id = 1) => inDb((db) => getTask(db, id).state);
  const systemLines = () => inDb((db) => listConversation(db, 1).filter((m) => m.kind === "system").map((m) => m.body));
  const starts = () => records().filter((r) => r.event === "start").length;
  const argsOf = (run: number) => records().find((r) => r.event === "start" && r.run === run)!.args!;
  const after = (run: number, flag: string) => (argsOf(run).includes(flag) ? argsOf(run)[argsOf(run).indexOf(flag) + 1] : undefined);
  const waits = (ms: number) => ({ transientRetries: 3, transientWaitsMs: [ms, ms, ms] });
  const quick = waits(20);
  const settled = () => ["attention", "failed"].includes(stateOf());
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("a lead whose run ends on a network error is started again, and says so", async () => {
    await start([{ errorResult: NETWORK }, { ask: "waiting for nothing", askKind: "waiting" }], 60_000, 1, quick);
    await until(settled, "the lead to settle");
    expect(stateOf()).toBe("attention");
    expect(starts()).toBe(2);
    expect(systemLines()).toEqual([networkRetryLine(1, 3, 20)]);
  });

  it("the retry resumes the same session, with the network prompt", async () => {
    await start([{ errorResult: NETWORK }, { ask: "waiting for nothing", askKind: "waiting" }], 60_000, 1, quick);
    await until(settled, "the lead to settle");
    expect(after(2, "--resume")).toBe(after(1, "--session-id"));
    expect(argsOf(2)).not.toContain("--session-id");
    expect(promptOf(2)).toBe(NETWORK_RETRY_PROMPT);
  });

  it("says the wait in its line: 30 seconds, 2 minutes, 5 minutes", () => {
    expect(TRANSIENT_WAITS_MS.map((ms, i) => networkRetryLine(i + 1, TRANSIENT_RETRIES, ms))).toEqual([
      "The agent's request failed on a network error; sameboard will start it again in 30 seconds (1 of 3).",
      "The agent's request failed on a network error; sameboard will start it again in 2 minutes (2 of 3).",
      "The agent's request failed on a network error; sameboard will start it again in 5 minutes (3 of 3).",
    ]);
  });

  it("fails the lead, as before, when the retries run out", async () => {
    await start([{ errorResult: NETWORK }, { errorResult: NETWORK }, { errorResult: NETWORK }, { errorResult: NETWORK }], 60_000, 1, quick);
    await until(() => stateOf() === "failed", "the lead to fail");
    expect(starts()).toBe(4);
    expect(systemLines()).toEqual([networkRetryLine(1, 3, 20), networkRetryLine(2, 3, 20), networkRetryLine(3, 3, 20), `Failed: ${NETWORK}`]);
    // The developer is told as before: once, at the end.
    await until(() => notifications().length > 0, "the failure's notification");
    expect(notifications()).toHaveLength(1);
  });

  it.each([
    ["an expired login", LOGIN],
    ["an error that names a network code but is not the API request's", "Bash failed: connect ECONNREFUSED 127.0.0.1:5432"],
  ])("retries nothing that is not a network error of the API request: %s fails at once", async (_what, error) => {
    await start([{ errorResult: error }, { ask: "never", askKind: "waiting" }], 60_000, 1, quick);
    await until(settled, "the lead to settle");
    expect(stateOf()).toBe("failed");
    expect(starts()).toBe(1);
    expect(systemLines()).toEqual([`Failed: ${error}`]);
    await until(() => notifications().length > 0, "the failure's notification");
  });

  it("a pause asked during the wait acts at once: the timer is cleared, and the lead is paused", async () => {
    await start([{ errorResult: NETWORK }, { ask: "never", askKind: "waiting" }], 60_000, 1, waits(60_000));
    await until(() => systemLines().length === 1, "the retry to be announced");
    inDb((db) => requestPause(db, 1));
    await until(() => stateOf() === "attention", "the pause", 1);
    expect(said("Task 1: paused by the developer")()).toBe(true);
    await sleep(300);
    expect(starts()).toBe(1);
  });

  it("a close during the wait is refused as for any agent at work; paused (at once) then closed, it is never started again", async () => {
    await start([{ errorResult: NETWORK }, { ask: "never", askKind: "waiting" }], 60_000, 1, waits(60_000));
    await until(() => systemLines().length === 1, "the retry to be announced");
    expect(() => inDb((db) => closeTask(db, 1, "dropped"))).toThrow(/An agent is working on task 1/);
    inDb((db) => requestPause(db, 1));
    await until(() => stateOf() === "attention", "the pause");
    inDb((db) => closeTask(db, 1, "dropped"));
    expect(stateOf()).toBe("dropped");
    await sleep(300);
    expect(starts()).toBe(1);
  });

  it("a hold that begins during the wait holds the retry with the hold's line; no start while it lasts, and it resumes once lifted", async () => {
    await start([{ errorResult: NETWORK }, { ask: "waiting for nothing", askKind: "waiting" }], 60_000, 1, waits(500));
    await until(() => systemLines().length === 1, "the retry to be announced");
    const hold = inDb((db) => recordHold(db, { key: "five_hour", resetsAt: Date.now() / 1000 + 3600 }).hold);
    await until(said("Task 1: its retry after a network error is held, resumes after the hold"), "the retry to be held");
    expect(stateOf()).toBe("ready");
    expect(systemLines()).toEqual([networkRetryLine(1, 3, 500), heldLine(hold)]);
    await sleep(500);
    expect(starts()).toBe(1);
    inDb((db) => liftHold(db));
    await until(settled, "the lead to resume after the hold");
    expect(starts()).toBe(2);
    expect(after(2, "--resume")).toBe(after(1, "--session-id"));
    expect(promptOf(2)).toBe(HELD_RESUME_PROMPT);
  });

  it("keeps its place among agents.max during the wait: no other task starts, and the retry runs before it", async () => {
    const other = join(home, "other");
    mkdirSync(other);
    await start([{ errorResult: NETWORK }, { ask: "waiting for nothing", askKind: "waiting" }, { ask: "q" }], 60_000, 1, waits(800));
    await until(() => systemLines().length === 1, "the retry to be announced");
    inDb((db) => createTask(db, "something else", other, "investigator"));
    await sleep(500);
    expect(starts()).toBe(1);
    await until(() => stateOf(2) === "attention", "the other task to ask", 2);
    // Run 2 is the lead's retry, on its session; the other task only started after it.
    expect(after(2, "--resume")).toBe(after(1, "--session-id"));
    expect(argsOf(3)).not.toContain("--resume");
    await until(() => notifications().length > 0, "the other task's ask to be notified");
  });
});
