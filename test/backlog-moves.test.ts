// The three moves S1 of dragging-tasks#476 adds (task 477): a Ready task never started back to the
// Backlog, a human task in Doing back to the Backlog (`backlogTask`, `sameboard task backlog`), and a
// human task started from the Backlog in one move (`startTask`, `sameboard task start`).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  askDeveloper,
  backlogTask,
  claimNextReadyTask,
  closeTask,
  createTask,
  failTask,
  getTask,
  holdTask,
  listConversation,
  listDependencies,
  NotHumanTaskError,
  openDatabase,
  PUT_BACK_TO_BACKLOG_LINE,
  retryTask,
  startTask,
  STARTED_LINE,
  TaskHeldError,
  TaskNotBackloggableError,
  tellTask,
  UnknownTaskError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { removeHome } from "./remove-home.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");

let home: string;
let work: string;
let db: DatabaseSync;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-backlog-")));
  work = join(home, "work");
  mkdirSync(work);
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  removeHome(home);
});

const human = (state: "ready" | "backlog" = "ready", dependsOn: number[] = []) =>
  createTask(db, "Rotate the deploy key", work, "human", undefined, state, undefined, dependsOn).id;
const agent = (state: "ready" | "backlog" = "ready", dependsOn: number[] = []) =>
  createTask(db, "Say hello", work, "investigator", undefined, state, undefined, dependsOn).id;
const systemLines = (id: number) => listConversation(db, id).filter((m) => m.kind === "system").map((m) => m.body);

/** Claims tasks until `id` is Doing: its agent has started. */
function claim(id: number): void {
  while (getTask(db, id).state !== "doing") expect(claimNextReadyTask(db)).toBeDefined();
}

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

describe("back to the Backlog", () => {
  // Criterion 1
  it("takes a Ready agent's task never started back, with its line, keeping its dependencies, priority, model and directory", () => {
    const first = agent("backlog");
    const id = createTask(db, "Say hello", work, "investigator", "sonnet", "ready", undefined, [first], "Hello", "high").id;
    const task = backlogTask(db, id);
    expect(task.state).toBe("backlog");
    expect(getTask(db, id)).toMatchObject({ state: "backlog", model: "sonnet", priority: "high", dir: work, title: "Hello" });
    expect(listDependencies(db, id).map((d) => d.id)).toEqual([first]);
    expect(systemLines(id)).toEqual([PUT_BACK_TO_BACKLOG_LINE]);
  });

  it("takes a Ready task held by a dependency back, and a human task Ready", () => {
    const first = agent("backlog");
    const held = agent("ready", [first]);
    expect(backlogTask(db, held).state).toBe("backlog");
    const mine = human();
    expect(backlogTask(db, mine).state).toBe("backlog");
    expect(systemLines(mine)).toEqual([PUT_BACK_TO_BACKLOG_LINE]);
  });

  // Criterion 3
  it("takes a human task in Doing back, with its line after the start's", () => {
    const id = human();
    startTask(db, id);
    expect(backlogTask(db, id).state).toBe("backlog");
    expect(systemLines(id)).toEqual([STARTED_LINE, PUT_BACK_TO_BACKLOG_LINE]);
  });

  // Criterion 2: a Ready agent's task that has started before, one case each.
  const startedBefore = "has started before: its agent has a session and work behind it, so it cannot go back to the Backlog. Close it, or let it resume.";

  it("refuses a Ready agent's task answered after its agent asked", () => {
    const id = agent();
    claim(id);
    askDeveloper(db, id, "Which colour?");
    tellTask(db, id, "Blue");
    expect(getTask(db, id).state).toBe("ready");
    expect(() => backlogTask(db, id)).toThrow(`default#${id} ${startedBefore}`);
    expect(getTask(db, id).state).toBe("ready");
  });

  it("refuses a Ready agent's task retried after a failure, from scratch too", () => {
    const id = agent();
    claim(id);
    failTask(db, id, "it broke");
    retryTask(db, id, { fresh: true });
    expect(getTask(db, id).state).toBe("ready");
    expect(() => backlogTask(db, id)).toThrow(TaskNotBackloggableError);
  });

  it("refuses a Ready agent's task put back by a hold", () => {
    const id = agent();
    claim(id);
    expect(holdTask(db, id, "Held: usage limit")).toBe(true);
    expect(getTask(db, id).state).toBe("ready");
    expect(() => backlogTask(db, id)).toThrow(`default#${id} ${startedBefore}`);
  });

  // Criterion 2: every other state but a human task's Doing.
  const otherState = (id: number, state: string) =>
    `default#${id} is ${state}: only a Ready task never started, or your own task in Doing, can go back to the Backlog.`;

  it("refuses a task already in the Backlog, an agent's or a human one", () => {
    const a = agent("backlog");
    expect(() => backlogTask(db, a)).toThrow(otherState(a, "in backlog"));
    const h = human("backlog");
    expect(() => backlogTask(db, h)).toThrow(otherState(h, "in backlog"));
  });

  it("refuses an agent's task in Doing", () => {
    const id = agent();
    claim(id);
    expect(() => backlogTask(db, id)).toThrow(otherState(id, "doing"));
    expect(getTask(db, id).state).toBe("doing");
  });

  it("refuses a task in Attention", () => {
    const id = agent();
    claim(id);
    askDeveloper(db, id, "Which colour?");
    expect(() => backlogTask(db, id)).toThrow(otherState(id, "in attention"));
  });

  it("refuses a Failed task", () => {
    const id = agent();
    claim(id);
    failTask(db, id, "it broke");
    expect(() => backlogTask(db, id)).toThrow(otherState(id, "failed"));
  });

  it("refuses a Done and a Dropped task", () => {
    const done = human();
    closeTask(db, done, "done");
    expect(() => backlogTask(db, done)).toThrow(otherState(done, "done"));
    const dropped = agent();
    closeTask(db, dropped, "dropped");
    expect(() => backlogTask(db, dropped)).toThrow(otherState(dropped, "dropped"));
    expect(systemLines(dropped).includes(PUT_BACK_TO_BACKLOG_LINE)).toBe(false);
  });

  it("refuses a task that does not exist", () => {
    expect(() => backlogTask(db, 99)).toThrow(UnknownTaskError);
  });
});

describe("a human task started from the Backlog", () => {
  // Criterion 4
  it("goes to Doing in one move, with the start's line alone", () => {
    const id = human("backlog");
    expect(startTask(db, id).state).toBe("doing");
    expect(systemLines(id)).toEqual([STARTED_LINE]);
    // No start time is stamped: a human task never starts in the core's sense.
    expect(getTask(db, id).started).toBe(false);
  });

  it("is refused whole while a dependency holds it, staying in the Backlog", () => {
    const first = agent("backlog");
    const id = human("backlog", [first]);
    expect(() => startTask(db, id)).toThrow(TaskHeldError);
    expect(() => startTask(db, id)).toThrow(`default#${id} is held: it waits for default#${first} to be Done.`);
    expect(getTask(db, id).state).toBe("backlog");
    expect(systemLines(id)).toEqual([]);
  });

  it("leaves an agent's Backlog task refused as task start refuses it", () => {
    const id = agent("backlog");
    expect(() => startTask(db, id)).toThrow(NotHumanTaskError);
    expect(getTask(db, id).state).toBe("backlog");
  });
});

describe("the CLI", () => {
  it("puts a task back with task backlog, and says why it refuses one", () => {
    const id = agent();
    const r = cli("task", "backlog", String(id));
    expect(r).toMatchObject({ code: 0, out: `Task ${id} is back in the Backlog.\n`, err: "" });
    expect(cli("task", "show", String(id)).out).toContain("Backlog");
    const again = cli("task", "backlog", String(id));
    expect(again).toMatchObject({ code: 1, out: "" });
    expect(again.err).toBe(`${otherStateText(id, "in backlog")}\n`);
    expect(cli("task", "backlog").err).toBe("Usage: sameboard task backlog <task-id>\n");
  });

  it("starts a human task from the Backlog with task start, and refuses a held one", () => {
    const id = human("backlog");
    expect(cli("task", "start", String(id)).out).toBe(
      `Started default#${id}: it is Doing. Close it with sameboard task close ${id}, or put it back with sameboard task ready ${id}.\n`,
    );
    const first = agent("backlog");
    const held = human("backlog", [first]);
    expect(cli("task", "start", String(held))).toMatchObject({ code: 1, err: `default#${held} is held: it waits for default#${first} to be Done.\n` });
  });
});

const otherStateText = (id: number, state: string) =>
  `default#${id} is ${state}: only a Ready task never started, or your own task in Doing, can go back to the Backlog.`;
