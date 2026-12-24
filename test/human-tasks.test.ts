// Human tasks (ADR 0018, slice A of human-tasks#362): the built-in type `human`, a task the
// developer works themselves. Created, started, put back, closed and reopened from the CLI;
// never started by the daemon; depended on both ways. Slice H: agents create them with
// create_task, and a lead is told of its human slice's close as of any slice.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  addProject,
  askDeveloper,
  createTaskForAgent,
  leadsToWake,
  wakeLead,
  approvePullRequest,
  claimNextReadyTask,
  closeTask,
  createTask,
  editTask,
  getTask,
  HumanTaskHasModelError,
  HumanTaskModelError,
  HumanTaskNoAgentError,
  interruptDoingTasks,
  listConversation,
  listHeld,
  NotHumanTaskError,
  openDatabase,
  PUT_BACK_LINE,
  readyTask,
  reopenTask,
  REOPENED_LINE,
  requestPause,
  retryTask,
  startTask,
  STARTED_LINE,
  TaskDoingError,
  TaskHeldError,
  TaskNotInBacklogError,
  TaskNotReadyError,
  closedLine,
  EmptyMessageError,
  HumanTaskTellError,
  noteTask,
  NotHumanNoteError,
  TaskIsClosedError,
  tellTask,
  tellTaskWithin,
  flowStats,
  usageSummary,
  claudeUsage,
  addDoc,
  handedOverLine,
  heldBy,
  HANDED_OVER_LINE_START,
  listDocs,
  listPullRequests,
  madeYoursLine,
  TaskTypeFixedError,
  TypeNeedsRepositoryError,
} from "../src/core/index.js";
import { AGENT_TYPES, HUMAN_TYPE_LINE, HUMAN_TYPES, isHuman, SLICE_TYPES, TASK_TYPES, typeLabel } from "../src/core/task-types.js";
import { listTypes, typeRules } from "../src/core/custom-types.js";
import { SETTING_OPTIONS, setSetting } from "../src/core/settings.js";
import { contextMessage, leadWakeAnswer } from "../src/daemon/messages.js";
import { startToolEndpoint, type ToolEndpoint } from "../src/daemon/endpoint.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { agentInstructions, previewInstructions } from "../src/daemon/instructions.js";
import { RUN_HOME } from "./run-home.js";
import { removeHome } from "./remove-home.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");

let home: string;
let work: string;
let db: DatabaseSync;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "attn-human-")));
  work = join(home, "work");
  mkdirSync(work);
  process.env.ATTN_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.ATTN_HOME = RUN_HOME;
  removeHome(home);
});

const human = (description = "Rotate the deploy key", state: "ready" | "backlog" = "ready", dependsOn: number[] = []) =>
  createTask(db, description, work, "human", undefined, state, undefined, dependsOn).id;
const agent = (description = "Say hello", state: "ready" | "backlog" = "ready", dependsOn: number[] = []) =>
  createTask(db, description, work, "investigator", undefined, state, undefined, dependsOn).id;
const systemLines = (id: number) => listConversation(db, id).filter((m) => m.kind === "system").map((m) => m.body);

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env: { ...process.env, ATTN_HOME: home }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

describe("the type's entry", () => {
  it("is built in, last, with its icon, and says in one field that the developer works it", () => {
    expect(TASK_TYPES.map((t) => t.name)).toEqual(["builder", "fixer", "investigator", "designer", "lead", "human"]);
    expect(HUMAN_TYPES).toEqual(["human"]);
    expect(TASK_TYPES.find((t) => t.name === "human")).toEqual({ name: "human", icon: "🙋", developer: true });
    expect(typeLabel("human")).toBe("🙋 human");
    expect(isHuman("human")).toBe(true);
    expect(isHuman("builder")).toBe(false);
    expect(isHuman(null)).toBe(false);
  });

  it("is no agent's type: not a slice type, no model setting, no instructions, no worktree and no hand-back", () => {
    expect(AGENT_TYPES.map((t) => t.name)).toEqual(["builder", "fixer", "investigator", "designer", "lead"]);
    expect(SLICE_TYPES.map((t) => t.name)).toEqual(["builder", "fixer", "investigator", "designer"]);
    expect(SETTING_OPTIONS.map((o) => o.key)).not.toContain("model.human");
    expect(typeRules(db, "human")).toEqual({ name: "human", worktree: null, handsBack: null });
    expect(previewInstructions("human", undefined)).toBeUndefined();
    expect(() => agentInstructions("human", null)).toThrow("a human task has no agent");
    expect(listTypes(db).at(-1)).toEqual({ name: "human", icon: "🙋", handsBack: "nothing: you work it yourself", summary: null, custom: false });
  });
});

// Criterion 1.
describe("creating a human task from the CLI", () => {
  it("creates it in the state task.start says, and task show and task list name its type with its icon", () => {
    const created = cli("task", "create", "--type", "human", "--title", "Rotate the key", "Rotate the deploy key");
    expect(created.code).toBe(0);
    expect(created.out).toBe(`Created task default#1 (ready, human) in ${work}\n`);
    const shown = cli("task", "show", "1");
    expect(shown.out).toContain("Type: 🙋 human\n");
    expect(shown.out).toContain("Worked by: you (no agent starts it)\n");
    // No agent's lines: it has no model, permissions or usage.
    expect(shown.out).not.toMatch(/^Model:|^Permissions:|^Usage:/m);
    expect(cli("task", "list").out).toBe("default#1  ready  [🙋 human] Rotate the key\n");
    expect(cli("config", "set", "task.start", "backlog").code).toBe(0);
    expect(cli("task", "create", "--type", "human", "x").out).toContain("(backlog, human)");
  });
});

// Criterion 7.
describe("a model", () => {
  it("is refused for a human task at task create and task edit", () => {
    expect(() => createTask(db, "x", work, "human", "haiku")).toThrow(HumanTaskModelError);
    const r = cli("task", "create", "--type", "human", "--model", "haiku", "x");
    expect(r.code).toBe(1);
    expect(r.err).toBe("A human task has no model: you work it yourself, no agent runs it. Give it no model.\n");
    const id = human();
    expect(() => editTask(db, id, { model: "haiku" })).toThrow(HumanTaskModelError);
    const edited = cli("task", "edit", String(id), "--model", "haiku");
    expect(edited.code).toBe(1);
    expect(edited.err).toBe("A human task has no model: you work it yourself, no agent runs it. Give it no model.\n");
    expect(getTask(db, id).model).toBeNull();
  });

  it("of an agent's task is refused when it becomes a human task, unless removed in the same change", () => {
    const id = createTask(db, "x", work, "investigator", "opus").id;
    expect(() => editTask(db, id, { type: "human" })).toThrow(HumanTaskHasModelError);
    const r = cli("task", "edit", String(id), "--type", "human");
    expect(r.err).toBe(
      `Task ${id} runs on the model opus, and a human task has none: remove its model in the same change (--default-model) to make it a human task.\n`,
    );
    expect(cli("task", "edit", String(id), "--type", "human", "--default-model").code).toBe(0);
    expect(getTask(db, id)).toMatchObject({ type: "human", model: null });
  });
});

// Criterion 10.
describe("task edit --type", () => {
  it("changes a task never started to or from human, and a human task started by the developer is still never started", () => {
    const a = agent();
    expect(cli("task", "edit", String(a), "--type", "human").out).toBe(`Task ${a} is a human task now.\n`);
    expect(systemLines(a)).toEqual([madeYoursLine("investigator")]);
    expect(getTask(db, a).type).toBe("human");
    const h = human("mine");
    startTask(db, h);
    readyTask(db, h);
    expect(cli("task", "edit", String(h), "--type", "investigator").out).toBe(
      `Task ${h} is an investigator task now. Its agent starts afresh from its description and your notes once it is claimed (Ready).\n`,
    );
    expect(getTask(db, h)).toMatchObject({ type: "investigator", started: false, sessionId: null });
  });
});

// Slice G: a human task handed to an agent, with a model (decisions 6, 7, 18 and m4, m8 of ADR 0018).
describe("the hand-over", () => {
  // Criterion 1.
  it("keeps a Backlog task in the Backlog, and puts a Ready or Doing one to Ready, on the model given or the default", () => {
    const b = human("in the backlog", "backlog");
    const r = human("ready");
    const d = human("doing");
    startTask(db, d);
    editTask(db, b, { type: "investigator" });
    editTask(db, r, { type: "designer", model: "haiku" });
    editTask(db, d, { type: "investigator", model: "sonnet" });
    expect(getTask(db, b)).toMatchObject({ type: "investigator", state: "backlog", model: null, started: false, sessionId: null });
    expect(getTask(db, r)).toMatchObject({ type: "designer", state: "ready", model: "haiku", started: false, sessionId: null });
    expect(getTask(db, d)).toMatchObject({ type: "investigator", state: "ready", model: "sonnet", started: false, sessionId: null });
  });

  // Criterion 6.
  it("writes a line naming the type and the model", () => {
    const r = human("ready");
    const d = human("doing");
    startTask(db, d);
    editTask(db, r, { type: "investigator" });
    editTask(db, d, { type: "investigator", model: "haiku" });
    expect(systemLines(r)).toEqual(["Handed by you to an investigator agent, on the default model"]);
    expect(systemLines(d)).toEqual([STARTED_LINE, "Handed by you to an investigator agent, on model haiku"]);
    expect(handedOverLine("designer", null).startsWith(HANDED_OVER_LINE_START)).toBe(true);
    // Any other edit of a human task, or a change between agents' types, writes nothing.
    const h = human("another");
    editTask(db, h, { title: "Renamed", priority: "high" });
    const a = agent("an agent's", "backlog");
    editTask(db, a, { type: "designer" });
    expect([...systemLines(h), ...systemLines(a)]).toEqual([]);
  });

  // Criterion 3, and U3: claimed as a new task once free.
  it("holds a handed-over task behind an open dependency as a never-started task, and the claim takes it once that is Done", () => {
    const first = agent("first", "backlog");
    const d = human("doing", "ready", [first]);
    closeTask(db, first, "done");
    startTask(db, d);
    reopenTask(db, first);
    editTask(db, d, { type: "investigator" });
    expect(heldBy(db, d).map((t) => t.id)).toEqual([first]);
    expect([...listHeld(db).keys()]).toContain(d);
    expect(claimNextReadyTask(db)).toBeUndefined();
    closeTask(db, first, "done");
    expect(claimNextReadyTask(db)).toMatchObject({ id: d, state: "doing" });
  });

  // Criterion 2's core side: the notes are what the claim keeps for the first run, oldest first.
  it("gives the claim the developer's notes, oldest first, as kept messages", () => {
    const d = human("Write hello.sh");
    noteTask(db, d, "Use bash, not zsh");
    noteTask(db, d, "Print hello");
    editTask(db, d, { type: "investigator" });
    const claimed = claimNextReadyTask(db);
    expect(claimed?.id).toBe(d);
    expect(claimed?.kept.map((m) => m.body)).toEqual(["Use bash, not zsh", "Print hello"]);
  });

  // Criterion 5.
  it("refuses an agent's started task the change to human, saying why, and so once a handed-over task's agent has started", () => {
    const a = agent("started");
    claimNextReadyTask(db);
    expect(() => editTask(db, a, { type: "human", model: null })).toThrow(TaskTypeFixedError);
    expect(() => editTask(db, a, { type: "human", model: null })).toThrow(
      `Task ${a} has started, so it can no longer be made yours: only a task whose agent never started can change hands.`,
    );
    // Another change of a started task's type keeps its own text.
    expect(() => editTask(db, a, { type: "designer" })).toThrow(`Task ${a} has started, so its type can no longer change: its agent follows the routine the type chose.`);
    const h = human("handed over");
    editTask(db, h, { type: "investigator" });
    claimNextReadyTask(db);
    expect(() => editTask(db, h, { type: "human" })).toThrow(
      `Task ${h} has started, so it can no longer be made yours: only a task whose agent never started can change hands.`,
    );
    expect(cli("task", "edit", String(h), "--type", "human").err).toBe(
      `Task ${h} has started, so it can no longer be made yours: only a task whose agent never started can change hands.\n`,
    );
  });

  // Criterion 7.
  it("keeps the task's docs and pull requests", () => {
    const d = human("doing");
    addDoc(db, { task: d }, "Notes", "what I found");
    // The developer's link (slice F) is a row of pull_requests as an agent's is.
    db.prepare("INSERT INTO pull_requests (task_id, url) VALUES (?, ?)").run(d, "https://github.com/o/r/pull/7");
    startTask(db, d);
    editTask(db, d, { type: "investigator" });
    expect(listDocs(db, { task: d }).map((x) => x.title)).toEqual(["Notes"]);
    expect(listPullRequests(db, d).map((p) => p.url)).toEqual(["https://github.com/o/r/pull/7"]);
  });

  // Criterion 7: as at creation, a type on a branch needs a repository; the refusal changes nothing.
  it("refuses a type that works on a branch outside a git repository, changing nothing", () => {
    const d = human("doing");
    startTask(db, d);
    expect(() => editTask(db, d, { type: "builder", model: "haiku" })).toThrow(TypeNeedsRepositoryError);
    expect(getTask(db, d)).toMatchObject({ type: "human", state: "doing", model: null });
    expect(systemLines(d)).toEqual([STARTED_LINE]);
    expect(cli("task", "edit", String(d), "--type", "builder").code).toBe(1);
  });

  // Criterion 1, from the CLI (the "Test it yourself" of the contract).
  it("from the CLI: task edit --type --model on a Doing task prints the change, and task show says Ready, the model and the line", () => {
    const d = human("Write hello.sh");
    startTask(db, d);
    noteTask(db, d, "Use bash, not zsh");
    const r = cli("task", "edit", String(d), "--type", "investigator", "--model", "haiku");
    expect(r.err).toBe("");
    expect(r.out).toBe(
      `Task ${d} runs on model haiku (was the default).\n` +
        `Task ${d} is an investigator task now. Its agent starts afresh from its description and your notes once it is claimed (Ready).\n`,
    );
    const shown = cli("task", "show", String(d)).out;
    expect(shown).toContain(`#${d} · ready · `);
    expect(shown).toContain("Model: haiku");
    expect(shown).toContain("haiku");
    expect(shown).toContain("Handed by you to an investigator agent, on model haiku");
    const b = human("later", "backlog");
    expect(cli("task", "edit", String(b), "--type", "investigator").out).toBe(
      `Task ${b} is an investigator task now. It stays in the Backlog until you make it Ready.\n`,
    );
  });

  // The stats: the agent's wait after a hand-over from Doing is not the developer's Doing.
  it("ends a Doing period in Your tasks at the hand-over", () => {
    const d = human("doing");
    startTask(db, d);
    editTask(db, d, { type: "investigator" });
    editTask(db, d, { type: "human" });
    closeTask(db, d, "done");
    // Push the lines apart: started at +0, handed over at +10 min, closed at +60 min.
    const base = Date.parse("2026-12-01T10:00:00.000Z");
    const at = (ms: number) => new Date(base + ms).toISOString();
    db.prepare("UPDATE tasks SET created_at = ?, state_since = ? WHERE id = ?").run(at(0), at(3_600_000), d);
    for (const m of listConversation(db, d).filter((x) => x.kind === "system")) {
      const when = m.body === STARTED_LINE ? 0 : m.body.startsWith(HANDED_OVER_LINE_START) ? 600_000 : 3_600_000;
      db.prepare("UPDATE messages SET created_at = ? WHERE id = ?").run(at(when), m.id);
    }
    const yours = flowStats(db, { days: 30, now: new Date("2026-12-10T00:00:00.000Z") }).yours;
    expect(yours.tasks.find((t) => t.id === d)).toMatchObject({ doingMs: 600_000, totalMs: 3_600_000 });
  });
});

// Criteria 3, 4 and 8.
describe("moving a human task", () => {
  it("starts a Ready one, puts it back to Ready, starts it again and closes it from Doing, each with its line", () => {
    const id = human();
    expect(startTask(db, id)).toMatchObject({ state: "doing", started: false, sessionId: null });
    expect(readyTask(db, id).state).toBe("ready");
    startTask(db, id);
    expect(closeTask(db, id, "done").state).toBe("done");
    expect(systemLines(id)).toEqual([STARTED_LINE, PUT_BACK_LINE, STARTED_LINE, closedLine("done", "you")]);
    expect(reopenTask(db, id).task.state).toBe("backlog");
    expect(systemLines(id).at(-1)).toBe(REOPENED_LINE);
    expect([STARTED_LINE, PUT_BACK_LINE, REOPENED_LINE]).toEqual(["Started by you", "Put back to Ready by you", "Reopened by you"]);
  });

  it("closes as Done or Dropped from the Backlog, Ready or Doing", () => {
    expect(closeTask(db, human("a", "backlog"), "done").state).toBe("done");
    expect(closeTask(db, human("b", "backlog"), "dropped").state).toBe("dropped");
    expect(closeTask(db, human("c"), "dropped").state).toBe("dropped");
    const d = human("d");
    startTask(db, d);
    expect(closeTask(db, d, "dropped").state).toBe("dropped");
    expect(systemLines(d)).toEqual([STARTED_LINE, closedLine("dropped", "you")]);
  });

  it("from the CLI: start, ready, close and reopen, each line in task show", () => {
    human();
    expect(cli("task", "start", "1").out).toBe("Started default#1: it is Doing. Close it with attn task close 1, or put it back with attn task ready 1.\n");
    expect(cli("task", "ready", "1").out).toBe("Task 1 is ready.\n");
    cli("task", "start", "1");
    expect(cli("task", "close", "1").out).toBe("Closed task 1 (done).\n");
    expect(cli("task", "reopen", "1").out).toBe("Task 1 is reopened, in the Backlog. Release it with attn task ready 1.\n");
    const shown = cli("task", "show", "1").out;
    const order = ["Started by you", "Put back to Ready by you", "Started by you", "Closed as Done by you", "Reopened by you"];
    let at = 0;
    for (const line of order) {
      at = shown.indexOf(line, at);
      expect(at).toBeGreaterThan(-1);
      at += line.length;
    }
  });

  it("refuses to start a task of another type, naming that the daemon starts it", () => {
    const a = agent();
    expect(() => startTask(db, a)).toThrow(NotHumanTaskError);
    const r = cli("task", "start", String(a));
    expect(r.code).toBe(1);
    expect(r.err).toBe(`default#${a} is an investigator task: the daemon starts it when it is Ready. attn task start is for a task you work yourself.\n`);
    expect(getTask(db, a).state).toBe("ready");
  });

  it("refuses to start a held one, naming what it waits for, and one not Ready", () => {
    const a = agent("first", "backlog");
    const h = human("after", "ready", [a]);
    expect(() => startTask(db, h)).toThrow(TaskHeldError);
    const r = cli("task", "start", String(h));
    expect(r.err).toBe(`default#${h} is held: it waits for default#${a} to be Done.\n`);
    const b = human("in the backlog", "backlog");
    expect(() => startTask(db, b)).toThrow(TaskNotReadyError);
    expect(cli("task", "start", String(b)).err).toBe(`default#${b} is in backlog, not Ready: only a Ready task can be started.\n`);
    expect(systemLines(h)).toEqual([]);
  });

  it("says a human task already Ready is so when task ready is asked again", () => {
    const id = human();
    expect(() => readyTask(db, id)).toThrow(TaskNotInBacklogError);
    const r = cli("task", "ready", String(id));
    expect(r.code).toBe(1);
    expect(r.err).toBe(`Task ${id} is already Ready: a human task is made Ready from the Backlog, or put back to Ready from Doing.\n`);
    // An agent's Ready task keeps today's refusal.
    const a = agent();
    expect(cli("task", "ready", String(a)).err).toBe(`Task ${a} is ready, not in the backlog; only a backlog task can be made ready.\n`);
  });

  it("keeps an agent's Doing task refused by task close and by task ready", () => {
    const a = agent();
    claimNextReadyTask(db);
    expect(() => closeTask(db, a, "done")).toThrow(TaskDoingError);
    expect(cli("task", "close", String(a)).err).toBe(`An agent is working on task ${a}; it can be closed once the agent hands it back.\n`);
    expect(() => readyTask(db, a)).toThrow(TaskNotInBacklogError);
  });

  it("refuses pause, retry, watch and approve: it has no agent", () => {
    const id = human();
    startTask(db, id);
    expect(() => requestPause(db, id)).toThrow(HumanTaskNoAgentError);
    expect(() => retryTask(db, id)).toThrow(HumanTaskNoAgentError);
    expect(() => approvePullRequest(db, id)).toThrow(HumanTaskNoAgentError);
    expect(cli("task", "pause", "1").err).toBe("default#1 is a human task: it has no agent to pause; you work it yourself.\n");
    expect(cli("task", "retry", "1").err).toBe("default#1 is a human task: it has no agent to retry; you work it yourself.\n");
    expect(cli("task", "watch", "1").err).toBe("default#1 is a human task: it has no agent to watch; you work it yourself.\n");
    expect(cli("task", "approve", "1").err).toBe("default#1 is a human task: it has no agent whose pull request to approve; you work it yourself.\n");
    expect(getTask(db, id).state).toBe("doing");
  });
});

// Slice E: the developer's notes on a human task, stored as the existing `developer` entry (decision 19).
describe("notes on a human task", () => {
  const developerRows = (id: number) =>
    db.prepare("SELECT kind, body, delivered_at, urgent, answers FROM messages WHERE task_id = ? AND kind = 'developer'").all(id) as {
      kind: string;
      body: string;
      delivered_at: string | null;
      urgent: number;
      answers: number | null;
    }[];
  const version = () => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

  it("are kept as a developer entry never handed over, in the Backlog, Ready and Doing, with no schema step", () => {
    const before = version();
    const backlog = human("a", "backlog");
    const ready = human("b");
    const doing = human("c");
    startTask(db, doing);
    for (const id of [backlog, ready, doing]) {
      const state = getTask(db, id).state;
      expect(noteTask(db, id, `  Called the bank about ${id}  `).task.state).toBe(state);
      expect(getTask(db, id).state).toBe(state);
      expect(developerRows(id)).toEqual([{ kind: "developer", body: `Called the bank about ${id}`, delivered_at: null, urgent: 0, answers: null }]);
    }
    // No new kind of entry, no new column: the store's version is what it was (decision 19).
    expect(version()).toBe(before);
  });

  it("change no state and withdraw no approval", () => {
    const id = human();
    startTask(db, id);
    db.prepare("INSERT INTO pull_requests (task_id, url, approved_head, approved_at) VALUES (?, 'https://github.com/o/r/pull/1', 'abc', '2026-12-24T10:00:00.000Z')").run(id);
    const lines = systemLines(id);
    noteTask(db, id, "Waiting for the review");
    expect(getTask(db, id).state).toBe("doing");
    expect(db.prepare("SELECT approved_head, approved_at FROM pull_requests WHERE task_id = ?").get(id)).toEqual({
      approved_head: "abc",
      approved_at: "2026-12-24T10:00:00.000Z",
    });
    expect(systemLines(id)).toEqual(lines);
  });

  it("are refused on an agent's task naming task tell, on a closed human task, and when empty", () => {
    const a = agent();
    expect(() => noteTask(db, a, "hi")).toThrow(NotHumanNoteError);
    expect(() => noteTask(db, a, "hi")).toThrow(`default#${a} is an investigator task: notes are for a task you work yourself. Write to its agent with attn task tell ${a}.`);
    const closed = human();
    closeTask(db, closed, "done");
    expect(() => noteTask(db, closed, "late")).toThrow(TaskIsClosedError);
    const open = human();
    expect(() => noteTask(db, open, "  ")).toThrow(EmptyMessageError);
    expect(() => noteTask(db, open, "  ")).toThrow("The note is empty. Write what you want to keep on the task.");
    for (const id of [a, closed, open]) expect(developerRows(id)).toEqual([]);
  });

  it("are what the developer writes on a human task: task tell, the page's message and the phone's answer refuse it, naming task note", () => {
    const id = human();
    expect(() => tellTask(db, id, "hi")).toThrow(HumanTaskTellError);
    expect(() => tellTask(db, id, "hi")).toThrow(`default#${id} is a human task: no agent reads messages on it. Write a note with attn task note ${id}.`);
    // The phone answers inside its own transaction, through tellTaskWithin.
    db.exec("BEGIN IMMEDIATE");
    try {
      expect(() => tellTaskWithin(db, id, "hi", {})).toThrow(HumanTaskTellError);
    } finally {
      db.exec("ROLLBACK");
    }
    expect(developerRows(id)).toEqual([]);
  });

  it("from the CLI: task note, then task show heads it as a note; task note and task tell refuse the other's tasks", () => {
    human();
    const added = cli("task", "note", "1", "Called", "the", "bank");
    expect(added).toMatchObject({ code: 0, out: "Noted on default#1.\n", err: "" });
    const shown = cli("task", "show", "1").out;
    expect(shown).toMatch(/── Your note \(\d{4}-\d\d-\d\d \d\d:\d\d\) ─+\nCalled the bank\n/);
    expect(shown).not.toContain("not handed over");
    expect(shown).not.toContain("Your message");
    const told = cli("task", "tell", "1", "hi");
    expect(told).toMatchObject({ code: 1, out: "", err: "default#1 is a human task: no agent reads messages on it. Write a note with attn task note 1.\n" });
    const a = agent();
    const noted = cli("task", "note", String(a), "hi");
    expect(noted).toMatchObject({ code: 1, out: "", err: `default#${a} is an investigator task: notes are for a task you work yourself. Write to its agent with attn task tell ${a}.\n` });
    closeTask(db, 1, "done");
    expect(cli("task", "note", "1", "late")).toMatchObject({ code: 1, err: "default#1 is closed.\n" });
    expect(cli("task", "note", "1").err).toBe('Usage: attn task note <task-id> "<text>"\n');
  });
});

// Criterion 2, in the core: the claim and a daemon start leave it alone.
describe("the claim", () => {
  it("never takes a Ready human task, and takes the agent's task behind it", () => {
    const h = human();
    const a = agent();
    expect(claimNextReadyTask(db)?.id).toBe(a);
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(getTask(db, h)).toMatchObject({ state: "ready", sessionId: null, started: false });
  });

  it("leaves a Doing human task Doing, with no line, when the daemon starts", () => {
    const h = human();
    startTask(db, h);
    agent();
    claimNextReadyTask(db);
    expect(interruptDoingTasks(db)).toBe(1);
    expect(getTask(db, h).state).toBe("doing");
    expect(systemLines(h)).toEqual([STARTED_LINE]);
  });
});

// Criterion 6.
describe("task list --mine and --agents", () => {
  it("lists only human tasks, or only the others, refuses both, and combines with the other options", () => {
    addProject(db, "other");
    human("Rotate the key");
    agent("Say hello", "ready", [1]);
    createTask(db, "Publish", work, "human", undefined, "backlog", "other", [], undefined, "high");
    createTask(db, "Review", work, "investigator", undefined, "backlog", "other", [], undefined, "high");
    closeTask(db, human("Done one"), "done");
    expect(cli("task", "list", "--mine").out).toBe(
      "default#1  ready    [🙋 human] Rotate the key\nother#3    backlog  High  [🙋 human] Publish\n",
    );
    expect(cli("task", "list", "--agents").out).toBe(
      "default#2  ready    [🕵️ investigator] Say hello  (depends on default#1)\nother#4    backlog  High  [🕵️ investigator] Review\n",
    );
    const both = cli("task", "list", "--mine", "--agents");
    expect(both.code).toBe(1);
    expect(both.err).toBe("Give --mine or --agents, not both: without either, every task is listed.\n");
    expect(cli("task", "list", "--mine", "--project", "other").out).toBe("other#3  backlog  High  [🙋 human] Publish\n");
    expect(cli("task", "list", "--mine", "--min-priority", "high").out).toBe("other#3  backlog  High  [🙋 human] Publish\n");
    expect(cli("task", "list", "--agents", "--sort", "priority").out.split("\n")[0]).toContain("other#4");
    expect(cli("task", "list", "--mine", "--all").out).toContain("default#5  done");
    expect(cli("task", "list", "--agents", "--project", "default", "--min-priority", "highest").out).toBe("No task matches.\n");
  });
});

// Criterion 5, in the lists: a Ready human task that depends on an open task is held.
describe("a held human task", () => {
  it("is shown held in task list and task show", () => {
    const a = agent("first", "backlog");
    const h = human("mine after", "ready", [a]);
    expect([...listHeld(db).keys()]).toEqual([h]);
    expect(cli("task", "list").out).toBe(`default#1  backlog  [🕵️ investigator] first\ndefault#2  ready    [🙋 human] mine after  (depends on default#1)\n`);
    expect(cli("task", "show", String(h)).out).toContain("Held: waiting for default#1 to be Done.\n");
  });
});

// Criterion 12.
describe("stats and usage", () => {
  it("still run with human tasks in the store, open and Done", () => {
    human("open one");
    const d = human("done one");
    startTask(db, d);
    closeTask(db, d, "done");
    const b = human("dropped one", "backlog");
    closeTask(db, b, "dropped");
    expect(() => flowStats(db, { days: 7 })).not.toThrow();
    expect(() => usageSummary(db)).not.toThrow();
    expect(() => claudeUsage(db)).not.toThrow();
    const stats = cli("stats");
    expect(stats.code).toBe(0);
    expect(stats.err).toBe("");
    const usage = cli("usage");
    expect(usage.code).toBe(0);
    expect(usage.err).toBe("");
  });
});

// Criterion 9: the agents' tools.
describe("the agents' tools", () => {
  let endpoint: ToolEndpoint;
  let client: Client;
  const text = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { text: string }[])[0]!.text;

  beforeEach(async () => {
    endpoint = await startToolEndpoint(db, { onAsk: () => {}, onPassed: () => {}, onAnswered: () => {}, onPullRequest: () => {}, replyTimeLimitMs: 1000 });
    mkdirSync(join(home, "repo"));
    addProject(db, "demo");
    createTask(db, "caller", join(home, "repo"), "investigator", undefined, "ready", "demo");
    const token = endpoint.issueToken(claimNextReadyTask(db)!.id);
    client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${endpoint.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  });
  afterEach(async () => {
    await client.close();
    await endpoint.close();
  });

  // Slice H, criterion 2: the tools' descriptions as buildServer serves them.
  it("describe human in create_task and edit_task with its line, and file_triage does not offer it", async () => {
    const { tools } = await client.listTools();
    const tool = (name: string) => tools.find((t) => t.name === name)!;
    const typeArgument = (name: string) => (tool(name).inputSchema.properties as Record<string, { description?: string }>).type!.description!;
    const guide = `human: ${HUMAN_TYPE_LINE}, created with no model`;
    expect(tool("create_task").description).toContain("type (required) is one of builder, fixer, investigator, designer, lead, human;");
    expect(tool("create_task").description).toContain(`designer: a decision in a doc; ${guide})`);
    expect(typeArgument("create_task")).toBe(
      `The new task's type, required: one of builder, fixer, investigator, designer, lead, human (builder: plan, build with tests, pull request, in a git repository; fixer: the same for a bug, found and fixed; investigator: findings in a doc; designer: a decision in a doc; ${guide}).`,
    );
    expect(tool("edit_task").description).toContain(
      `and can change only until the task first starts, and never to or from human (${HUMAN_TYPE_LINE}): that change is the developer's.`,
    );
    expect(tool("file_triage").description).not.toContain("human");
    expect(typeArgument("file_triage")).not.toContain("human");
    expect(typeArgument("file_triage")).toBe(
      "The new task's type, required: one of builder, fixer, investigator, designer, lead (builder: plan, build with tests, pull request, in a git repository; fixer: the same for a bug, found and fixed; investigator: findings in a doc; designer: a decision in a doc).",
    );
  });

  // Slice H, criterion 1.
  it("create_task creates a Backlog human task recording its creator, with no model", async () => {
    const created = await client.callTool({ name: "create_task", arguments: { type: "human", title: "Rotate the key", description: "Rotate the deploy key", priority: "high" } });
    expect(created.isError).toBeFalsy();
    expect(text(created)).toContain("demo#2");
    expect(getTask(db, 2)).toMatchObject({ type: "human", state: "backlog", model: null, title: "Rotate the key", project: "demo", priority: "high" });
    expect((db.prepare("SELECT created_by, triage FROM tasks WHERE id = 2").get() as { created_by: number; triage: number })).toEqual({ created_by: 1, triage: 0 });
    expect(cli("task", "list", "--mine").out).toContain("demo#2");
  });

  it("create_task refuses a model for a human task, worded for an agent, creating nothing", async () => {
    const refused = await client.callTool({ name: "create_task", arguments: { type: "human", title: "T", description: "d", model: "haiku" } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toBe("A human task has no model: the developer works it, no agent runs it. Give it no model.");
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 1 });
  });

  it("create_task counts a human task in agents.tasks-per-task", async () => {
    setSetting(db, "agents.tasks-per-task", "2", { level: "user" });
    expect((await client.callTool({ name: "create_task", arguments: { type: "human", title: "One", description: "d" } })).isError).toBeFalsy();
    expect((await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "Two", description: "d" } })).isError).toBeFalsy();
    const third = await client.callTool({ name: "create_task", arguments: { type: "human", title: "Three", description: "d" } });
    expect(third.isError).toBe(true);
    expect(text(third)).toContain("agents.tasks-per-task");
    const filed = await client.callTool({ name: "file_triage", arguments: { type: "fixer", title: "Four", description: "d", confirm: true } });
    expect(filed.isError).toBe(true);
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 3 });
  });

  // Slice H, criterion 5: an agent's human task is edited, readied and closed as any task.
  it("edit_task, ready_task and close_task work on a human task an agent created", async () => {
    await client.callTool({ name: "create_task", arguments: { type: "human", title: "Mine", description: "d" } });
    expect((await client.callTool({ name: "edit_task", arguments: { task: 2, title: "Yours", priority: "low" } })).isError).toBeFalsy();
    expect(getTask(db, 2)).toMatchObject({ title: "Yours", priority: "low", type: "human" });
    expect(text(await client.callTool({ name: "edit_task", arguments: { task: 2, type: "builder" } }))).toBe(
      'A change of type to or from "human" is the developer\'s to make: an agent cannot make it.',
    );
    expect((await client.callTool({ name: "ready_task", arguments: { task: 2 } })).isError).toBeFalsy();
    expect(getTask(db, 2).state).toBe("ready");
    expect((await client.callTool({ name: "close_task", arguments: { task: 2, drop: true } })).isError).toBeFalsy();
    expect(getTask(db, 2).state).toBe("dropped");
  });

  it("file_triage still refuses the type human, filing nothing", async () => {
    const filed = await client.callTool({ name: "file_triage", arguments: { type: "human", title: "T", description: "d" } });
    expect(filed.isError).toBe(true);
    expect(text(filed)).toBe('"human" is the developer\'s own type of task: an agent cannot create one.');
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 1 });
  });

  it("refusals that list the types offer human in create_task only", async () => {
    const unknown = await client.callTool({ name: "create_task", arguments: { type: "reviewer", title: "T", description: "d" } });
    expect(text(unknown)).toBe('"reviewer" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.');
    const renamed = await client.callTool({ name: "file_triage", arguments: { type: "feature", title: "T", description: "d" } });
    expect(text(renamed)).toBe('"feature" is no longer a type of task: it was renamed "builder". The types are: builder, fixer, investigator, designer, lead.');
    const blank = await client.callTool({ name: "create_task", arguments: { type: " ", title: "T", description: "d" } });
    expect(text(blank)).toBe("A task needs a type. The types are: builder, fixer, investigator, designer, lead, human.");
    createTask(db, "x", join(home, "repo"), "investigator", undefined, "backlog", "demo");
    const edited = await client.callTool({ name: "edit_task", arguments: { task: 2, type: "nope" } });
    expect(text(edited)).toBe('"nope" is not a type of task. The types are: builder, fixer, investigator, designer, lead.');
    // The developer's CLI names it.
    expect(cli("task", "create", "--type", "nope", "x").err).toBe('"nope" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.\n');
  });

  it("ready_task refuses a human task the developer is working on, and makes a Backlog one Ready as any task", async () => {
    createTask(db, "in the backlog", join(home, "repo"), "human", undefined, "backlog", "demo");
    createTask(db, "at work", join(home, "repo"), "human", undefined, "ready", "demo");
    startTask(db, 3);
    const doing = await client.callTool({ name: "ready_task", arguments: { task: 3 } });
    expect(doing.isError).toBe(true);
    expect(text(doing)).toBe("demo#3 is the developer's own task and they are working on it (Doing): only the developer can put it back to Ready.");
    expect(getTask(db, 3).state).toBe("doing");
    expect(systemLines(3)).toEqual([STARTED_LINE]);
    const backlog = await client.callTool({ name: "ready_task", arguments: { task: 2 } });
    expect(backlog.isError).toBeFalsy();
    expect(getTask(db, 2).state).toBe("ready");
  });

  it("close_task refuses a human task the developer is working on, and closes one in the Backlog or Ready as any task", async () => {
    createTask(db, "in the backlog", join(home, "repo"), "human", undefined, "backlog", "demo");
    createTask(db, "at work", join(home, "repo"), "human", undefined, "ready", "demo");
    startTask(db, 3);
    const doing = await client.callTool({ name: "close_task", arguments: { task: 3 } });
    expect(doing.isError).toBe(true);
    expect(text(doing)).toBe("demo#3 is the developer's own task and they are working on it (Doing): only the developer can close it.");
    const dropped = await client.callTool({ name: "close_task", arguments: { task: 3, drop: true } });
    expect(text(dropped)).toBe("demo#3 is the developer's own task and they are working on it (Doing): only the developer can close it.");
    expect(getTask(db, 3).state).toBe("doing");
    const backlog = await client.callTool({ name: "close_task", arguments: { task: 2 } });
    expect(backlog.isError).toBeFalsy();
    expect(getTask(db, 2).state).toBe("done");
  });

  it("edit_task refuses a change of type to or from human, and edits a human task otherwise", async () => {
    createTask(db, "an agent's", join(home, "repo"), "investigator", undefined, "backlog", "demo");
    createTask(db, "the developer's", join(home, "repo"), "human", undefined, "backlog", "demo");
    const to = await client.callTool({ name: "edit_task", arguments: { task: 2, type: "human" } });
    expect(to.isError).toBe(true);
    expect(text(to)).toBe('A change of type to or from "human" is the developer\'s to make: an agent cannot make it.');
    const from = await client.callTool({ name: "edit_task", arguments: { task: 3, type: "investigator" } });
    expect(from.isError).toBe(true);
    expect(text(from)).toBe('A change of type to or from "human" is the developer\'s to make: an agent cannot make it.');
    expect([getTask(db, 2).type, getTask(db, 3).type]).toEqual(["investigator", "human"]);
    const model = await client.callTool({ name: "edit_task", arguments: { task: 3, model: "haiku" } });
    expect(text(model)).toBe("A human task has no model: the developer works it, no agent runs it. Give it no model.");
    const titled = await client.callTool({ name: "edit_task", arguments: { task: 3, title: "Mine" } });
    expect(titled.isError).toBeFalsy();
    expect(getTask(db, 3).title).toBe("Mine");
  });
});

// Slice H, criterion 4: a lead is told of its human slice's close as of any slice (U2 of the Brief).
describe("a lead's human slice", () => {
  function leadWithHumanSlice(): { lead: number; slice: number } {
    const lead = createTask(db, "lead the keys", work, "lead").id;
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead });
    const slice = createTaskForAgent(db, lead, { title: "Rotate the key", description: "the contract", type: "human" }).id;
    return { lead, slice };
  }

  it("closed Done, wakes its lead when that unblocks a Backlog slice, telling it the close", () => {
    const { lead, slice } = leadWithHumanSlice();
    const next = createTaskForAgent(db, lead, { title: "After the key", description: "the next", type: "investigator", dependsOn: [slice] }).id;
    askDeveloper(db, lead, "waiting for the slices", "waiting");
    readyTask(db, slice);
    startTask(db, slice);
    expect(leadsToWake(db)).toEqual([]);
    closeTask(db, slice, "done", { by: "you" });
    expect(leadsToWake(db)).toEqual([lead]);
    const woken = wakeLead(db, lead, leadWakeAnswer)!;
    expect(woken.events.map((e) => [e.kind, e.slice.id, e.slice.state])).toEqual([["closed", slice, "done"]]);
    expect(getTask(db, next).state).toBe("backlog");
  });

  it("closed Dropped, is told to its lead, which it wakes when it was its last open slice", () => {
    const { lead, slice } = leadWithHumanSlice();
    askDeveloper(db, lead, "waiting for the slices", "waiting");
    closeTask(db, slice, "dropped", { by: "you" });
    expect(leadsToWake(db)).toEqual([lead]);
    const woken = wakeLead(db, lead, leadWakeAnswer)!;
    expect(woken.events.map((e) => [e.kind, e.slice.id, e.slice.state])).toEqual([["dropped", slice, "dropped"]]);
  });
});

// Criteria 2 and 5, with a daemon and the fake agent.
describe("the daemon", () => {
  let daemon: Daemon | undefined;
  const saved = { bin: process.env.ATTN_CLAUDE_BIN, record: process.env.FAKE_AGENT_RECORD, ask: process.env.FAKE_AGENT_ASK };
  let record: string;
  beforeEach(() => {
    record = join(home, "record.jsonl");
    process.env.ATTN_CLAUDE_BIN = FAKE_AGENT;
    process.env.FAKE_AGENT_RECORD = record;
    process.env.FAKE_AGENT_ASK = "q";
  });
  afterEach(async () => {
    await daemon?.stop();
    daemon = undefined;
    for (const [k, v] of [["ATTN_CLAUDE_BIN", saved.bin], ["FAKE_AGENT_RECORD", saved.record], ["FAKE_AGENT_ASK", saved.ask]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  async function start(): Promise<void> {
    const started = await startDaemon({ pollMs: 20, pullRequestCheckMs: 20, print: () => {}, maxAgents: 1, noAskRetries: 0 });
    if ("alreadyRunning" in started) throw new Error("daemon already running");
    daemon = started.daemon;
  }
  async function until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  const starts = () => (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter((l) => l.includes('"event":"start"')).length : 0);
  const fresh = () => {
    const d = openDatabase();
    return { state: (id: number) => getTask(d, id), close: () => d.close() };
  };
  const stateOf = (id: number) => {
    const d = fresh();
    try {
      return d.state(id);
    } finally {
      d.close();
    }
  };

  it("never starts a Ready human task: no worktree, session or log, while it runs the agent's task beside it", async () => {
    const h = human();
    const a = agent();
    await start();
    await until(() => stateOf(a).state === "attention", "the agent's task to ask");
    await new Promise((r) => setTimeout(r, 200));
    expect(stateOf(h)).toMatchObject({ state: "ready", sessionId: null, worktree: null, started: false });
    expect(starts()).toBe(1);
    expect(existsSync(join(home, "logs", `task-${h}.log`))).toBe(false);
    expect(existsSync(join(home, "worktrees")) ? readdirSync(join(home, "worktrees")) : []).not.toContain(`task-${h}`);
    expect(existsSync(join(home, "runs", `task-${h}.home`))).toBe(false);
  });

  it("holds a Ready agent's task that depends on a human task, and starts it once the human task is Done", async () => {
    const h = human();
    const a = agent("after the key", "ready", [h]);
    await start();
    await new Promise((r) => setTimeout(r, 200));
    expect(stateOf(a)).toMatchObject({ state: "ready", sessionId: null });
    expect(starts()).toBe(0);
    startTask(db, h);
    await new Promise((r) => setTimeout(r, 100));
    expect(starts()).toBe(0);
    closeTask(db, h, "done");
    await until(() => stateOf(a).state === "attention", "the agent's task to start and ask");
    expect(starts()).toBe(1);
  });

  // Slice G, criteria 1 and 2: handed over from Doing with a model, the fake agent starts on that model, from the
  // description, then the developer's notes in order, each under the heading of a kept message.
  it("starts a handed-over task on the model given, giving its agent the description and then the notes, in order", async () => {
    const h = human("Write hello.sh");
    startTask(db, h);
    noteTask(db, h, "Use bash, not zsh");
    noteTask(db, h, "Print hello, world");
    editTask(db, h, { type: "investigator", model: "haiku" });
    await start();
    await until(() => stateOf(h).state === "attention", "the handed-over task to start and ask");
    await until(() => readFileSync(record, "utf8").includes('"event":"end"'), "the agent's turn to end");
    const lines = readFileSync(record, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { event: string; args: string[]; text?: string });
    const launch = lines.find((l) => l.event === "start")!;
    expect(launch.args[launch.args.indexOf("--model") + 1]).toBe("haiku");
    expect(lines.find((l) => l.event === "prompt")!.text!.startsWith("Write hello.sh")).toBe(true);
    expect(lines.filter((l) => l.event === "message").map((l) => l.text)).toEqual([
      contextMessage("Use bash, not zsh"),
      contextMessage("Print hello, world"),
    ]);
    expect(listConversation(db, h).filter((m) => m.kind === "developer").every((m) => m.deliveredAt !== null)).toBe(true);
  });

  it("leaves a Doing human task Doing across a stop and a start, with no line written", async () => {
    const h = human();
    startTask(db, h);
    await start();
    await daemon!.stop();
    daemon = undefined;
    await start();
    expect(stateOf(h).state).toBe("doing");
    expect(systemLines(h)).toEqual([STARTED_LINE]);
  });
});
