import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  claimNextReadyTask,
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
  it("creates the table and sets user_version 2 on a new database", () => {
    const db = openDatabase();
    expect(version(db)).toBe(2);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks'").get()).toBeTruthy();
    db.close();
  });

  it("does not re-apply steps when opened twice", () => {
    openDatabase().close();
    const db = openDatabase();
    expect(version(db)).toBe(2);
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
    expect(version(db)).toBe(2);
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
