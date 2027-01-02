// A lead waiting for the developer on a question of its own is woken for its slices, its ask
// left open (S1 of the doc `Decision` of kaizen#434; task 498): the daemon, the fake agent as the
// lead and as its slice, the side wake, its run and its end.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  COLD_WAKE_MS,
  LeadAnsweringSlicesError,
  SideRunAskError,
  createTask,
  getTask,
  listAsksForTask,
  listConversation,
  listOpenAsks,
  openDatabase,
  retryTask,
  setSetting,
  tellTask,
  waitsForLead,
} from "../src/core/index.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { RETRY_PROMPT, NO_ASK_PROMPT, FRESH_SESSION_START, leadAnswerPrompt, sideRetryPrompt, sideWakeLine, SIDE_WAKE_START } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { removeHome } from "./remove-home.js";
import { keyedFetch } from "./page-key.js";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const ENV_KEYS = ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_RUNS", "FAKE_AGENT_HOLD_FILE"];
const run = promisify(execFile);

let home: string;
let work: string;
let record: string;
let release: string;
let lines: string[];
let daemon: Daemon | undefined;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-side-wake-")));
  work = join(home, "work");
  mkdirSync(work);
  record = join(home, "record.jsonl");
  release = join(home, "release");
  lines = [];
  process.env.SAMEBOARD_HOME = home;
  process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = record;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  for (const k of ENV_KEYS) delete process.env[k];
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
const promptOf = (n: number) => records().find((r) => r.event === "prompt" && r.run === n)?.text;
const ended = (n: number) => () => records().some((r) => r.event === "end" && r.run === n);
const started = (n: number) => () => records().some((r) => r.event === "start" && r.run === n);
const argsOf = (n: number) => records().find((r) => r.event === "start" && r.run === n)!.args!;
const after = (n: number, flag: string) => (argsOf(n).includes(flag) ? argsOf(n)[argsOf(n).indexOf(flag) + 1] : undefined);
const said = (text: string) => () => lines.some((l) => l.includes(text));
const stateOf = (id: number) => inDb((db) => getTask(db, id).state);
const on = () => inDb((db) => setSetting(db, "lead.side-wake", "on", { level: "project", project: "default" }));
const openLabels = () => inDb((db) => listOpenAsks(db).map((a) => `${a.taskId}-${a.seq}`));
const leadEntries = () => inDb((db) => listConversation(db, 1));
const sideMessages = () => leadEntries().filter((m) => m.kind === "developer" && m.body.startsWith(SIDE_WAKE_START));

const boot = async (more: object = {}): Promise<void> => {
  const begun = await startDaemon({ pollMs: 20, pullRequestCheckMs: 60_000, print: (l) => lines.push(l), maxAgents: 1, noAskRetries: 0, ...more });
  if ("alreadyRunning" in begun) throw new Error("daemon already running");
  daemon = begun.daemon;
};
// Task 1 is the lead, task 2 its slice.
async function start(runs: object[], more: object = {}): Promise<void> {
  process.env.FAKE_AGENT_RUNS = JSON.stringify(runs);
  inDb((db) => createTask(db, "lead the tags", work, "lead"));
  await boot(more);
}
/** The lead's first run: it creates its slice, releases it, and asks the developer a question of its own. */
const ASKS_YOU = {
  calls: [
    { name: "create_task", arguments: { title: "Add a tag", description: "the contract", type: "investigator" } },
    { name: "ready_task", arguments: { task: 2 } },
  ],
  ask: "Which colour for the tags?",
};
const SLICE_ASKS = { ask: "Tabs or spaces?" };
const ANSWERS = { calls: [{ name: "answer_task", arguments: { task: 2, text: "Spaces: Brief, Decisions, line 2." } }] };
const AT_WORK = { sleepMs: 60_000 }; // the slice, resumed
const sliceAsked = () => until(said("Task 2: waiting for its lead, task 1 (ask 2-1)"), "the slice to ask", 2);

describe("a lead waiting on its own question, its slice asking (task 498)", () => {
  it("with lead.side-wake off, a lead on its own question is never woken", async () => {
    await start([ASKS_YOU, SLICE_ASKS, ANSWERS]);
    await sliceAsked();
    await until(ended(2), "the slice's run to end");
    // Many polls later, nothing started and nothing was written on the lead.
    await new Promise((r) => setTimeout(r, 600));
    expect(records().some((r) => r.run === 3)).toBe(false);
    expect(stateOf(1)).toBe("attention");
    expect(stateOf(2)).toBe("attention");
    expect(inDb((db) => waitsForLead(db, 2))).toEqual({ id: 1, project: "default" });
    expect(sideMessages()).toEqual([]);
    expect(leadEntries().filter((m) => m.kind === "system")).toEqual([]);
    expect(openLabels()).toEqual(["1-1"]);
  });

  it("with it on, a slice that asks while its lead waits on a question is answered by the lead, which is back in Attention on the same ask, no answer stored on it", async () => {
    on();
    await start([ASKS_YOU, SLICE_ASKS, ANSWERS, AT_WORK]);
    await sliceAsked();
    await until(ended(3), "the lead's side run to end", 2);
    expect(lines.some((l) => l.includes("Task 1: woken with 1 event(s) and 0 ask(s) sent back, of its slices, beside its own ask 1-1, which stays open"))).toBe(true);
    // The lead read the side wake's message, with the slice's ask, and answered it.
    const woken = promptOf(3)!;
    expect(woken.startsWith(`${SIDE_WAKE_START} 1-1 is still open. The developer has not answered it, and this is not its answer.`)).toBe(true);
    expect(woken).toContain("One event on the tasks you lead since your last turn, oldest first.");
    expect(woken).toContain("default#2 (Add a tag) asked, kind `question` (ask 2-1):\n\nTabs or spaces?");
    expect(woken).toContain("Then end your turn without calling `ask`: your ask 1-1 stays open");
    expect(records().filter((r) => r.event === "call" && r.run === 3).map((r) => [r.name, r.result?.isError ?? false])).toEqual([["answer_task", false]]);
    // The slice is resumed with its lead's answer.
    await until(started(4), "the slice to resume", 2);
    await until(() => promptOf(4) !== undefined, "the slice's prompt");
    expect(promptOf(4)).toBe(leadAnswerPrompt("Tabs or spaces?", "Spaces: Brief, Decisions, line 2.", { id: 1, project: "default" }));
    expect(inDb((db) => listAsksForTask(db, 2)[0])).toMatchObject({ answer: "Spaces: Brief, Decisions, line 2.", answeredBy: { id: 1, project: "default" } });
    // The lead is back in Attention on the same ask, which nobody answered.
    await until(() => stateOf(1) === "attention", "the lead back in Attention");
    expect(inDb((db) => listAsksForTask(db, 1))).toMatchObject([{ seq: 1, kind: "question", question: "Which colour for the tags?", answer: null }]);
    expect(openLabels()).toEqual(["1-1"]);
    // Its conversation: the message, handed over, and the line; no resume for having stopped without asking.
    expect(sideMessages()).toHaveLength(1);
    expect(sideMessages()[0]!.deliveredAt).not.toBeNull();
    expect(sideMessages()[0]!.answers).toBeNull();
    const events = leadEntries().filter((m) => m.kind === "system").map((m) => m.body);
    expect(events).toEqual(["Woken by sameboard for its slices (1 event); its ask 1-1 still waits for you"]);
    expect(lines.some((l) => l.includes("Task 1: its side run ended, back in attention on its own ask"))).toBe(true);
    expect(lines.some((l) => l.includes("retried automatically"))).toBe(false);
    expect(records().some((r) => r.event === "prompt" && r.text === NO_ASK_PROMPT)).toBe(false);
    // Each event is told once: no second side wake for the same ask.
    await new Promise((r) => setTimeout(r, 400));
    expect(sideMessages()).toHaveLength(1);
    // The developer's answer is then an answer as any: the ask is closed and the lead Ready.
    expect(inDb((db) => tellTask(db, 1, "Blue.")).outcome).toBe("answered");
    expect(stateOf(1)).toBe("ready");
    expect(openLabels()).toEqual([]);
  });

  it("the side run has --resume and the task's session id, also with lead.wake-up set to fresh-when-cold and the lead cold", async () => {
    on();
    inDb((db) => setSetting(db, "lead.wake-up", "fresh-when-cold", { level: "project", project: "default" }));
    // A Brief with In flight, and an earlier wake from a `waiting` ask: everything a fresh wake asks for.
    await start([
      {
        calls: [{ name: "doc_write", arguments: { title: "Brief", body: "# Brief\n\n## In flight\n\nThe slice is released." } }, ...ASKS_YOU.calls],
        ask: "waiting for #2",
        askKind: "waiting",
      },
      SLICE_ASKS,
      { calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Spaces, I think." } }], ask: "Which colour for the tags?" },
      { ask: "And the width?" },
      { calls: [{ name: "answer_task", arguments: { task: 2, text: "80 columns." } }] },
      AT_WORK,
    ]);
    await until(() => ended(3)() && stateOf(1) === "attention", "the lead to ask its own question", 3);
    // The lead's own question is made old: its last run ended long ago.
    inDb((db) => {
      const r = db
        .prepare("UPDATE messages SET created_at = ? WHERE task_id = 1 AND kind = 'question' AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = messages.id)")
        .run(new Date(Date.now() - COLD_WAKE_MS - 60_000).toISOString());
      expect(Number(r.changes)).toBe(1);
    });
    // The developer answers the slice, which asks again: its ask is with its lead, which waits on its question.
    inDb((db) => tellTask(db, 2, "Spaces."));
    await until(ended(5), "the side run", 3);
    const session = after(1, "--session-id")!;
    expect(argsOf(5)).toContain("--resume");
    expect(after(5, "--resume")).toBe(session);
    expect(argsOf(5)).not.toContain("--session-id");
    expect(inDb((db) => getTask(db, 1).sessionId)).toBe(session);
    expect(promptOf(5)!.startsWith(SIDE_WAKE_START)).toBe(true);
    expect(promptOf(5)).not.toContain(FRESH_SESSION_START);
    await until(() => stateOf(1) === "attention", "the lead back in Attention");
    expect(openLabels()).toContain("1-2");
  });

  it("ask list and GET /api/asks hold the lead's ask before, during and after the side run", async () => {
    // Every action of the fake agent lasts until the file exists: it does from the start, is
    // removed before the side run begins, and is written again to end it.
    writeFileSync(release, "");
    process.env.FAKE_AGENT_HOLD_FILE = release;
    await start([ASKS_YOU, SLICE_ASKS, ANSWERS, AT_WORK]);
    await sliceAsked();
    await until(ended(2), "the slice's run to end");
    const askList = async () => (await run(process.execPath, [CLI, "ask", "list"], { env: process.env })).stdout;
    const api = async () => ((await (await keyedFetch(`${daemon!.pageUrl}/api/asks`)).json()) as { label: string; taskId: number }[]).map((a) => a.label);
    // Before: the lead waits in Attention.
    expect(stateOf(1)).toBe("attention");
    expect(await askList()).toContain("1-1");
    expect(await api()).toEqual(["1-1"]);
    rmSync(release);
    on();
    // During: the lead answered its slice and its action goes on.
    await until(() => records().some((r) => r.event === "call" && r.run === 3), "the lead to answer in its side run", 2);
    expect(stateOf(1)).toBe("doing");
    expect(await askList()).toContain("1-1");
    expect(await api()).toEqual(["1-1"]);
    expect(openLabels()).toEqual(["1-1"]);
    expect(stateOf(1)).toBe("doing");
    // `task show` says the ask waits for an answer, and heads the side wake's message as sameboard's;
    // the page's route marks it automatic, which the page draws under the name Sameboard.
    const shown = (await run(process.execPath, [CLI, "task", "show", "1"], { env: process.env })).stdout;
    expect(shown).toContain("Ask 1-1 · question (waiting for your answer)");
    expect(shown).toContain("Sameboard's automatic message:");
    expect(shown).not.toContain("Your message");
    const task = (await (await keyedFetch(`${daemon!.pageUrl}/api/tasks/1`)).json()) as { state: string; conversation: { kind: string; automatic?: boolean; body: string }[] };
    expect(task.state).toBe("doing");
    expect(task.conversation.filter((m) => m.kind === "developer").map((m) => m.automatic)).toEqual([true]);
    // After.
    writeFileSync(release, "");
    await until(() => ended(3)() && stateOf(1) === "attention", "the side run to end");
    expect(await askList()).toContain("1-1");
    expect(await api()).toEqual(["1-1"]);
  });

  it("task tell on the lead during the side run is refused with the message and stores nothing; the lead's own ask is refused too, its ask named", async () => {
    writeFileSync(release, "");
    process.env.FAKE_AGENT_HOLD_FILE = release;
    // In its side run the lead also tries to ask.
    await start([ASKS_YOU, SLICE_ASKS, { ...ANSWERS, ask: "May I also rename it?" }, AT_WORK]);
    await sliceAsked();
    await until(ended(2), "the slice's run to end");
    rmSync(release);
    on();
    await until(() => records().some((r) => r.event === "ask" && r.run === 3), "the lead to try to ask in its side run", 2);
    // The lead's `ask` is refused, its own ask named, and nothing is recorded.
    const asked = records().find((r) => r.event === "ask" && r.run === 3)!;
    expect(asked.result?.isError).toBe(true);
    expect(asked.result?.content[0]?.text).toBe(new SideRunAskError("1-1").message);
    expect(asked.result?.content[0]?.text).toContain("your ask 1-1 is still open");
    expect(inDb((db) => listAsksForTask(db, 1))).toHaveLength(1);
    expect(stateOf(1)).toBe("doing");
    // The developer's message, by the CLI and by the core, with text or with `--now`.
    const before = leadEntries().length;
    const refusal = "default#1 is answering its slices: sameboard woke it while its ask 1-1 waits for you. Nothing was sent. Send it again in a moment.";
    const told = await run(process.execPath, [CLI, "task", "tell", "1", "Blue."], { env: process.env }).then(
      () => undefined,
      (err: { code: number; stderr: string }) => err,
    );
    expect(told?.code).toBe(1);
    expect(told?.stderr).toBe(`${refusal}\n`);
    expect(() => inDb((db) => tellTask(db, 1, "Blue.", { now: true }))).toThrow(LeadAnsweringSlicesError);
    const page = await keyedFetch(`${daemon!.pageUrl}/api/tasks/1/messages`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ text: "Blue." }) });
    expect(page.status).toBe(409);
    expect(await page.json()).toEqual({ error: refusal });
    expect(leadEntries()).toHaveLength(before);
    expect(inDb((db) => listAsksForTask(db, 1)[0]!.answer)).toBeNull();
    // Once the run has ended, the same message is the answer.
    writeFileSync(release, "");
    await until(() => ended(3)() && stateOf(1) === "attention", "the side run to end");
    expect(inDb((db) => tellTask(db, 1, "Blue.")).outcome).toBe("answered");
  });

  it("a side run stopped before it took its message is started again with it", async () => {
    on();
    await start([ASKS_YOU, SLICE_ASKS, { noPrompt: true }, ANSWERS, AT_WORK]);
    await sliceAsked();
    await until(started(3), "the side run to start", 2);
    expect(argsOf(3)).toContain("--resume");
    await daemon!.stop();
    daemon = undefined;
    expect(records().some((r) => r.event === "prompt" && r.run === 3)).toBe(false);
    // Ready with its ask open and listed, the message not handed over.
    expect(stateOf(1)).toBe("ready");
    expect(openLabels()).toEqual(["1-1"]);
    expect(sideMessages().map((m) => m.deliveredAt)).toEqual([null]);
    await boot();
    await until(ended(4), "the side run started again", 2);
    expect(after(4, "--resume")).toBe(after(1, "--session-id"));
    expect(promptOf(4)).toBe(sideMessages()[0]!.body);
    expect(sideMessages()).toHaveLength(1);
    expect(sideMessages()[0]!.deliveredAt).not.toBeNull();
    await until(() => stateOf(1) === "attention", "the lead back in Attention");
    expect(openLabels()).toEqual(["1-1"]);
  });

  it("a daemon stopped during a side run and started again claims the lead, Ready with its ask open, as a side run", async () => {
    on();
    // Run 3 took its message and is at work when the daemon stops; run 4 is the side run again.
    await start([ASKS_YOU, SLICE_ASKS, { sleepMs: 60_000 }, ANSWERS, AT_WORK]);
    await sliceAsked();
    await until(() => promptOf(3) !== undefined && sideMessages()[0]?.deliveredAt != null, "the side run to take its message", 2);
    expect(openLabels()).toEqual(["1-1"]);
    await daemon!.stop();
    daemon = undefined;
    expect(stateOf(1)).toBe("ready");
    expect(openLabels()).toEqual(["1-1"]);
    await boot();
    await until(started(4), "the lead claimed again", 2);
    expect(lines.some((l) => l.includes("Task 1: doing (side run for its slices, session resumed, its ask 1-1 still open)"))).toBe(true);
    expect(openLabels()).toEqual(["1-1"]);
    await until(ended(4), "the side run to end again", 2);
    expect(after(4, "--resume")).toBe(after(1, "--session-id"));
    // Its message was handed over before the stop: the side run's own retry prompt, which ends without asking.
    expect(promptOf(4)).toBe(sideRetryPrompt("1-1"));
    expect(promptOf(4)).not.toContain(RETRY_PROMPT);
    expect(records().filter((r) => r.event === "call" && r.run === 4).map((r) => [r.name, r.result?.isError ?? false])).toEqual([["answer_task", false]]);
    await until(() => stateOf(1) === "attention", "the lead back in Attention");
    expect(openLabels()).toEqual(["1-1"]);
    expect(inDb((db) => listAsksForTask(db, 1)[0]!.answer)).toBeNull();
    expect(sideMessages()).toHaveLength(1);
  });

  it("a side run that fails leaves the lead Failed, its ask open and not listed; a retry resumes the side run, and the ask is listed again", async () => {
    on();
    await start([ASKS_YOU, SLICE_ASKS, { exit: 1 }, ANSWERS, AT_WORK]);
    await sliceAsked();
    await until(() => stateOf(1) === "failed", "the side run to fail", 2);
    expect(inDb((db) => listAsksForTask(db, 1)[0]!.answer)).toBeNull();
    // The slice's ask is the developer's while its lead is Failed; the lead's own is not listed.
    expect(openLabels()).toEqual(["2-1"]);
    inDb((db) => retryTask(db, 1));
    expect(openLabels()).toContain("1-1");
    await until(ended(4), "the side run after the retry", 2);
    expect(after(4, "--resume")).toBe(after(1, "--session-id"));
    expect(promptOf(4)).toBe(sideRetryPrompt("1-1"));
    await until(() => stateOf(1) === "attention", "the lead back in Attention");
    expect(openLabels()).toEqual(["1-1"]);
  });

  it("words the line with its count of events", () => {
    const event = {} as never;
    expect(sideWakeLine("12-3", [event, event])).toBe("Woken by sameboard for its slices (2 events); its ask 12-3 still waits for you");
  });
});

// S2 of the doc `Decision` of kaizen#434 (task 499): sent back for every ask still with it, and
// the ask it left after two send-backs passed on by sameboard.
describe("a lead sent back for the asks still with it (task 499)", () => {
  const LEAVES = {}; // a side run that ends its turn without touching its slice's ask
  const sentBack = (n: number) => `Ask 2-1 of default#2 (Add a tag), kind \`question\`: sent back ${n} of 2.`;

  it("a lead that ends a side run leaving a slice's ask is woken again at the next poll, the message naming that ask", async () => {
    on();
    await start([ASKS_YOU, SLICE_ASKS, LEAVES, ANSWERS, AT_WORK]);
    await sliceAsked();
    await until(ended(4), "the lead's second side run", 3);
    // The first side run told the ask as an event; the second names it as sent back.
    expect(promptOf(3)).toContain("default#2 (Add a tag) asked, kind `question` (ask 2-1)");
    const again = promptOf(4)!;
    expect(again.startsWith(`${SIDE_WAKE_START} 1-1 is still open.`)).toBe(true);
    expect(again).toContain(sentBack(1));
    expect(again).not.toContain("since your last turn");
    expect(argsOf(4)).toContain("--resume");
    expect(lines.some((l) => l.includes("Task 1: woken with 0 event(s) and 1 ask(s) sent back, of its slices, beside its own ask 1-1, which stays open"))).toBe(true);
    expect(records().filter((r) => r.event === "call" && r.run === 4).map((r) => [r.name, r.result?.isError ?? false])).toEqual([["answer_task", false]]);
    await until(() => stateOf(1) === "attention" && started(5)(), "the lead back in Attention and its slice resumed", 2);
    expect(leadEntries().filter((m) => m.kind === "system").map((m) => m.body)).toEqual([
      "Woken by sameboard for its slices (1 event); its ask 1-1 still waits for you",
      "Woken by sameboard for its slices (1 ask sent back); its ask 1-1 still waits for you",
    ]);
    // Answered: nothing wakes it again.
    await new Promise((r) => setTimeout(r, 400));
    expect(sideMessages()).toHaveLength(2);
  });

  it("a lead that asks its own question while a slice's ask is with it is woken for it at the next poll", async () => {
    on();
    await start([
      { calls: ASKS_YOU.calls, ask: "waiting for #2", askKind: "waiting" },
      SLICE_ASKS,
      { ask: "Which colour for the tags?" }, // woken for the ask, it asks you instead of answering it
      ANSWERS,
      AT_WORK,
    ]);
    await until(ended(4), "the side run after the lead's own question", 3);
    expect(inDb((db) => listAsksForTask(db, 1)).map((a) => a.kind)).toEqual(["waiting", "question"]);
    const woken = promptOf(4)!;
    expect(woken.startsWith(`${SIDE_WAKE_START} 1-2 is still open.`)).toBe(true);
    expect(woken).toContain(sentBack(1));
    expect(records().filter((r) => r.event === "call" && r.run === 4).map((r) => r.name)).toEqual(["answer_task"]);
    await until(() => stateOf(1) === "attention", "the lead back in Attention");
    expect(openLabels()).toEqual(["1-2"]);
  });

  it("after two send-backs in a row for the same ask, sameboard passes it to the developer and the lead is not woken for it again", async () => {
    on();
    await start([ASKS_YOU, SLICE_ASKS, LEAVES, LEAVES, LEAVES]);
    await sliceAsked();
    await until(() => said("Task 1: left ask 2-1 after two send-backs, so sameboard passed it on to the developer")(), "sameboard's pass", 5);
    expect(promptOf(4)).toContain(sentBack(1));
    expect(promptOf(5)).toContain(`${sentBack(2).slice(0, -1)}: if you leave it again, sameboard passes it to the developer without your recommendation.`);
    // Passed: listed for you with sameboard's reason, the lead in Attention on its own ask, untouched.
    const passed = inDb((db) => listOpenAsks(db).find((a) => a.taskId === 2))!;
    expect(passed).toMatchObject({ passedBySameboard: true, passedBy: null });
    expect(passed.recommendation).toContain("Passed on by sameboard, not by its lead: lead default#1");
    expect(openLabels()).toEqual(["1-1", "2-1"]);
    expect(stateOf(1)).toBe("attention");
    expect(inDb((db) => listAsksForTask(db, 1))).toMatchObject([{ answer: null }]);
    expect(inDb((db) => listConversation(db, 2)).at(-1)!.body).toBe("Ask 2-1 passed on to you by sameboard: its lead default#1 left it after 2 send-backs");
    // `ask show` says sameboard passed it.
    const shown = (await run(process.execPath, [CLI, "ask", "show", "2-1"], { env: process.env })).stdout;
    expect(shown).toContain("\n\nPassed on by sameboard, not by its lead: lead default#1 was woken for this ask while it waited for your answer to its own ask 1-1, sent back for it twice, and left it each time. Its lead has not judged it.\n\nTabs or spaces?\n");
    expect(shown).not.toContain("who recommends");
    // No fourth side run.
    await new Promise((r) => setTimeout(r, 500));
    expect(started(6)()).toBe(false);
    expect(sideMessages()).toHaveLength(3);
  });

  it("words the line with its counts of events and asks sent back", () => {
    const event = {} as never;
    const ask = {} as never;
    expect(sideWakeLine("12-3", [event], [ask, ask])).toBe("Woken by sameboard for its slices (1 event, 2 asks sent back); its ask 12-3 still waits for you");
  });
});
