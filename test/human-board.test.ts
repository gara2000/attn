// Human tasks on the board (ADR 0018, slice D of human-tasks#362): the rule that puts a human task under Needs you
// (`waitedForBy`), what the page's routes say of a human task, and "doing N of max" counting only agents' tasks.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  countOpenTasks,
  createTask,
  openDatabase,
  readyTask,
  startTask,
  waitedForBy,
} from "../src/core/index.js";
import { startPageListener, type StatusResponse, type TaskCard, type TaskDetail, type TaskTypeSummary } from "../src/daemon/page.js";
import { keyedFetch, pageKey } from "./page-key.js";
import { RUN_HOME } from "./run-home.js";
import { removeHome } from "./remove-home.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");

let home: string;
let work: string;
let db: DatabaseSync;
const closers: (() => unknown)[] = [];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-human-board-")));
  work = join(home, "work");
  mkdirSync(work);
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  removeHome(home);
});

type State = "ready" | "backlog";
const human = (state: State = "ready", dependsOn: number[] = []) =>
  createTask(db, "Rotate the key", work, "human", undefined, state, undefined, dependsOn).id;
const agent = (state: State = "ready", dependsOn: number[] = [], type = "investigator") =>
  createTask(db, "Say hello", work, type, undefined, state, undefined, dependsOn).id;
const waiting = () => Object.fromEntries([...waitedForBy(db)].map(([id, refs]) => [id, refs.map((r) => r.id)]));

describe("waitedForBy, the rule of Needs you for a human task (m6)", () => {
  it("lists a Ready human task a Ready, held agent's task depends on directly, with what waits", () => {
    const h = human();
    const a = agent("ready", [h]);
    const b = agent("ready", [h], "designer");
    expect(waiting()).toEqual({ [h]: [a, b] });
  });

  it("lists a Doing human task too", () => {
    const h = human();
    const a = agent("ready", [h]);
    startTask(db, h);
    expect(waiting()).toEqual({ [h]: [a] });
  });

  it("leaves out a Backlog dependent, a human dependent, a dependent that already started, and a human task not Ready or Doing", () => {
    const h1 = human();
    agent("backlog", [h1]);
    human("ready", [h1]);
    const h2 = human("backlog");
    agent("ready", [h2]);
    const h3 = human();
    const started = agent("ready", []);
    claimNextReadyTask(db);
    db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ?").run(started);
    db.prepare("INSERT INTO task_dependencies (task_id, depends_on) VALUES (?, ?)").run(started, h3);
    expect(waiting()).toEqual({});
  });

  it("leaves out an indirect dependent, and lets go once the human task is Done", () => {
    const h = human();
    const a = agent("ready", [h]);
    agent("ready", [a]);
    expect(waiting()).toEqual({ [h]: [a] });
    closeTask(db, h, "done");
    expect(waiting()).toEqual({});
  });
});

describe("countOpenTasks", () => {
  it("counts a Doing human task as doing by you, not in doing", () => {
    const h = human();
    agent();
    claimNextReadyTask(db);
    startTask(db, h);
    expect(countOpenTasks(db)).toEqual([
      { state: "doing", count: 1 },
      { state: "doing by you", count: 1 },
    ]);
  });
});

describe("sameboard status", () => {
  it("says doing 0 of max with a Doing human task, and counts it as doing by you", () => {
    const h = human();
    agent("ready", [h]);
    startTask(db, h);
    const r = spawnSync(process.execPath, [CLI, "status"], { cwd: work, env: { ...process.env, SAMEBOARD_HOME: home, SAMEBOARD_MAX_AGENTS: "10" }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("ready 1, doing by you 1\n");
    expect(r.stdout).not.toMatch(/\bdoing \d/);
  });
});

describe("the page's routes", () => {
  async function serve(): Promise<string> {
    const pageDb = openDatabase();
    const page = await startPageListener(pageDb, {
      key: pageKey(),
      port: 0,
      home,
      build: "test",
      startedAt: new Date().toISOString(),
      maxAgents: () => 10,
      awake: () => ({ holding: false, agents: 0 }),
      watch: openDatabase(),
      watchMs: 20,
    });
    closers.push(() => pageDb.close(), () => page.close());
    return page.url;
  }
  const get = async <T>(url: string): Promise<T> => (await keyedFetch(url)).json() as Promise<T>;

  it("GET /api/tasks says which tasks are human and what waits for them, and a human card has no model", async () => {
    const h = human();
    const a = agent("ready", [h]);
    const url = await serve();
    const cards = await get<TaskCard[]>(`${url}/api/tasks`);
    const of = (id: number) => cards.find((c) => c.id === id)!;
    expect(of(h)).toMatchObject({ developer: true, modelUsed: null, modelFrom: null, waitedForBy: [{ id: a, state: "ready" }] });
    expect(of(a)).toMatchObject({ developer: false, waitedForBy: [] });
  });

  it("GET /api/tasks/:id and GET /api/types carry the developer flag", async () => {
    const h = human();
    const a = agent();
    const url = await serve();
    expect((await get<TaskDetail>(`${url}/api/tasks/${h}`)).developer).toBe(true);
    expect((await get<TaskDetail>(`${url}/api/tasks/${a}`)).developer).toBe(false);
    const types = await get<TaskTypeSummary[]>(`${url}/api/types`);
    expect(types.filter((t) => t.developer).map((t) => t.name)).toEqual(["human"]);
  });

  it("GET /api/status counts a Doing human task apart from doing", async () => {
    const h = human();
    startTask(db, h);
    const url = await serve();
    const status = await get<StatusResponse>(`${url}/api/status`);
    expect(status.counts).toEqual([{ state: "doing by you", count: 1 }]);
    expect(status.maxAgents).toBe(10);
  });

  it("GET /api/asks is the same with and without a human task an agent's task waits for", async () => {
    const asking = agent();
    claimNextReadyTask(db);
    askDeveloper(db, asking, "Which?");
    const url = await serve();
    const before = await get<unknown[]>(`${url}/api/asks`);
    const h = human();
    agent("ready", [h]);
    startTask(db, h);
    readyTask(db, h);
    expect(waitedForBy(db).size).toBe(1);
    expect(await get<unknown[]>(`${url}/api/asks`)).toEqual(before);
    expect(before).toHaveLength(1);
  });
});
