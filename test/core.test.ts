import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTask, listTasks, openDatabase } from "../src/core/index.js";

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
  it("creates the table and sets user_version 1 on a new database", () => {
    const db = openDatabase();
    expect(version(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks'").get()).toBeTruthy();
    db.close();
  });

  it("does not re-apply steps when opened twice", () => {
    openDatabase().close();
    const db = openDatabase();
    expect(version(db)).toBe(1);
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
});
