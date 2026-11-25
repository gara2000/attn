import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AskAlreadyOpenError,
  askDeveloper,
  claimNextReadyTask,
  EmptyQuestionError,
  listOpenAsks,
  openAskFor,
  TaskNotDoingError,
  createTask,
  failDoingTasks,
  failTask,
  listTasks,
  openDatabase,
} from "../src/core/index.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-test-"));
  process.env.SWITCH_HOME = home;
});
afterEach(() => {
  delete process.env.SWITCH_HOME;
  rmSync(home, { recursive: true, force: true });
});

const version = (db: ReturnType<typeof openDatabase>) =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

describe("core", () => {
  it("creates the tables and sets user_version 3 on a new database", () => {
    const db = openDatabase();
    expect(version(db)).toBe(3);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks'").get()).toBeTruthy();
    db.close();
  });

  it("does not re-apply steps when opened twice", () => {
    openDatabase().close();
    const db = openDatabase();
    expect(version(db)).toBe(3);
    db.close();
  });

  it("stores a ready task and returns it, trimmed", () => {
    const db = openDatabase();
    const task = createTask(db, "  fix the login bug  ");
    expect(task).toMatchObject({ id: 1, description: "fix the login bug", state: "ready" });
    expect(task.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    db.close();
  });

  it.each(["", "   ", "\n\t"])("refuses a blank description %j and stores nothing", (d) => {
    const db = openDatabase();
    expect(() => createTask(db, d)).toThrow(/description is required/);
    expect(listTasks(db)).toEqual([]);
    db.close();
  });

  it("lists tasks oldest first", () => {
    const db = openDatabase();
    createTask(db, "first");
    createTask(db, "second");
    expect(listTasks(db).map((t) => t.description)).toEqual(["first", "second"]);
    db.close();
  });

  it("lets a second connection see the first one's task", () => {
    const a = openDatabase();
    const b = openDatabase();
    createTask(a, "shared");
    expect(listTasks(b).map((t) => t.description)).toEqual(["shared"]);
    a.close();
    b.close();
  });

  it("applies step 2 to a step-1 database and keeps its rows", () => {
    const old = new DatabaseSync(join(home, "switch.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("INSERT INTO tasks (description) VALUES ('old task')");
    old.exec("PRAGMA user_version = 1");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(3);
    expect(listTasks(db)).toMatchObject([
      { id: 1, description: "old task", state: "ready", sessionId: null, failureReason: null },
    ]);
    db.close();
  });

  it("claims the oldest ready task, sets doing and a session id", () => {
    const db = openDatabase();
    createTask(db, "first");
    createTask(db, "second");
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: 1, state: "doing" });
    expect(claimed.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(listTasks(db)[0]).toMatchObject({ state: "doing", sessionId: claimed.sessionId });
    expect(claimNextReadyTask(db)).toMatchObject({ id: 2 });
    db.close();
  });

  it("returns undefined when nothing is ready", () => {
    const db = openDatabase();
    expect(claimNextReadyTask(db)).toBeUndefined();
    createTask(db, "x");
    claimNextReadyTask(db);
    expect(claimNextReadyTask(db)).toBeUndefined();
    db.close();
  });

  it("fails a doing task with a reason, and refuses one that is not doing", () => {
    const db = openDatabase();
    createTask(db, "x");
    expect(failTask(db, 1, "nope")).toBe(false);
    claimNextReadyTask(db);
    expect(failTask(db, 1, "boom")).toBe(true);
    expect(listTasks(db)[0]).toMatchObject({ state: "failed", failureReason: "boom" });
    expect(failTask(db, 1, "again")).toBe(false);
    expect(listTasks(db)[0]!.failureReason).toBe("boom");
    db.close();
  });

  it("fails only doing tasks in failDoingTasks", () => {
    const db = openDatabase();
    createTask(db, "a");
    createTask(db, "b");
    claimNextReadyTask(db);
    expect(failDoingTasks(db, "restart")).toBe(1);
    expect(listTasks(db).map((t) => t.state)).toEqual(["failed", "ready"]);
    expect(failDoingTasks(db, "restart")).toBe(0);
    db.close();
  });
});

describe("asks", () => {
  const asksRows = (db: DatabaseSync) => db.prepare("SELECT * FROM asks").all();
  const doingTask = (db: DatabaseSync, description = "x") => {
    createTask(db, description);
    return claimNextReadyTask(db)!.id;
  };

  it("applies step 3 to a step-2 database and keeps its rows", () => {
    const old = new DatabaseSync(join(home, "switch.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("ALTER TABLE tasks ADD COLUMN session_id TEXT");
    old.exec("ALTER TABLE tasks ADD COLUMN failure_reason TEXT");
    old.exec("INSERT INTO tasks (description, state, failure_reason) VALUES ('old', 'failed', 'boom')");
    old.exec("PRAGMA user_version = 2");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(3);
    expect(listTasks(db)).toMatchObject([{ id: 1, description: "old", failureReason: "boom" }]);
    expect(asksRows(db)).toEqual([]);
    db.close();
  });

  it("stores the ask and sets the task to attention together", () => {
    const db = openDatabase();
    const id = doingTask(db);
    const ask = askDeveloper(db, id, "  apples or pears?\n  ");
    expect(ask).toMatchObject({ id: 1, taskId: id, question: "apples or pears?" });
    expect(ask.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(listTasks(db)[0]!.state).toBe("attention");
    expect(openAskFor(db, id)).toEqual(ask);
    db.close();
  });

  it.each(["", "   ", "\n"])("refuses an empty question %j, stores nothing, keeps doing", (q) => {
    const db = openDatabase();
    const id = doingTask(db);
    expect(() => askDeveloper(db, id, q)).toThrow(EmptyQuestionError);
    expect(asksRows(db)).toEqual([]);
    expect(listTasks(db)[0]!.state).toBe("doing");
    db.close();
  });

  it("refuses a task that is not doing, stores nothing, changes nothing", () => {
    const db = openDatabase();
    createTask(db, "ready one");
    expect(() => askDeveloper(db, 1, "q")).toThrow(TaskNotDoingError);
    expect(() => askDeveloper(db, 99, "q")).toThrow(TaskNotDoingError);
    expect(asksRows(db)).toEqual([]);
    expect(listTasks(db)[0]!.state).toBe("ready");
    db.close();
  });

  it("refuses a second ask while one is open, storing nothing more", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "first");
    expect(() => askDeveloper(db, id, "second")).toThrow(AskAlreadyOpenError);
    // Even with the task put back in doing, the open ask still stands in the way.
    db.exec("UPDATE tasks SET state = 'doing'");
    expect(() => askDeveloper(db, id, "second")).toThrow(AskAlreadyOpenError);
    expect(asksRows(db)).toHaveLength(1);
    expect(listTasks(db)[0]!.state).toBe("doing");
    db.close();
  });

  it("has a unique index that rejects a second open ask inserted directly", () => {
    const db = openDatabase();
    const id = doingTask(db);
    db.prepare("INSERT INTO asks (task_id, question) VALUES (?, 'a')").run(id);
    expect(() => db.prepare("INSERT INTO asks (task_id, question) VALUES (?, 'b')").run(id)).toThrow(
      /UNIQUE/,
    );
    db.exec("UPDATE asks SET answer = 'done', answered_at = 'now'");
    db.prepare("INSERT INTO asks (task_id, question) VALUES (?, 'c')").run(id);
    expect(asksRows(db)).toHaveLength(2);
    db.close();
  });

  it("lists only open asks, oldest first, with their task", () => {
    const db = openDatabase();
    const a = doingTask(db, "task a");
    askDeveloper(db, a, "qa");
    const b = doingTask(db, "task b");
    askDeveloper(db, b, "qb");
    const c = doingTask(db, "task c");
    askDeveloper(db, c, "qc");
    db.prepare("UPDATE asks SET answer = 'x' WHERE task_id = ?").run(b);
    expect(listOpenAsks(db)).toMatchObject([
      { id: 1, taskId: a, question: "qa", taskDescription: "task a" },
      { id: 3, taskId: c, question: "qc", taskDescription: "task c" },
    ]);
    db.close();
  });

  it("leaves a task in attention when its process exits: failTask refuses it", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "q");
    expect(failTask(db, id, "exited without asking")).toBe(false);
    expect(listTasks(db)[0]).toMatchObject({ state: "attention", failureReason: null });
    expect(failDoingTasks(db, "daemon restarted")).toBe(0);
    db.close();
  });
});
