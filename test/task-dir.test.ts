import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claimNextReadyTask,
  closeTask,
  createTask,
  dirChangeable,
  editTask,
  failTask,
  getTask,
  openDatabase,
  retryTask,
  TaskAlreadyClosedError,
  TaskDirFixedError,
  TypeNeedsRepositoryError,
  WorkingDirectoryError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";

let home: string;
let repo: string;
let other: string;
let plain: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-dir-"));
  process.env.SAMEBOARD_HOME = home;
  repo = join(home, "repo");
  other = join(home, "other");
  plain = join(home, "plain");
  mkdirSync(repo);
  mkdirSync(other);
  mkdirSync(plain);
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["init", "-q", other]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("changing a task's directory", () => {
  it("changes it in the Backlog and while Ready and never started, leaving the rest of the task as it was", () => {
    const backlog = createTask(db, "x", repo, "builder", undefined, "backlog");
    expect(dirChangeable(backlog)).toBe(true);
    expect(editTask(db, backlog.id, { dir: other }).task).toMatchObject({ dir: other, type: "builder", state: "backlog", description: "x" });
    const ready = createTask(db, "y", repo, "investigator", undefined, "ready");
    expect(dirChangeable(ready)).toBe(true);
    expect(editTask(db, ready.id, { dir: plain }).task).toMatchObject({ dir: plain, state: "ready" });
    expect(getTask(db, ready.id).dir).toBe(plain);
  });

  it("refuses it once the task has started, even back in Ready after a retry, and once it is closed", () => {
    const id = createTask(db, "x", repo, "builder", undefined, "ready").id;
    expect(claimNextReadyTask(db)).toMatchObject({ id });
    expect(dirChangeable(getTask(db, id))).toBe(false);
    expect(() => editTask(db, id, { dir: other })).toThrow(TaskDirFixedError);
    expect(() => editTask(db, id, { dir: other })).toThrow(`Task ${id} has started or left the Backlog and Ready, so its directory can no longer change`);
    failTask(db, id, "boom");
    retryTask(db, id, { fresh: true });
    expect(getTask(db, id).state).toBe("ready");
    expect(() => editTask(db, id, { dir: other })).toThrow(TaskDirFixedError);
    expect(getTask(db, id).dir).toBe(repo);
    const closed = createTask(db, "z", repo, "builder", undefined, "backlog").id;
    closeTask(db, closed, "dropped");
    expect(() => editTask(db, closed, { dir: other })).toThrow(TaskAlreadyClosedError);
  });

  it("refuses a directory whose name is too long as one that does not exist", () => {
    const long = "/" + "a".repeat(5000);
    expect(() => createTask(db, "x", long, "investigator", undefined, "backlog")).toThrow(WorkingDirectoryError);
    const id = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    expect(() => editTask(db, id, { dir: long })).toThrow(WorkingDirectoryError);
  });

  it("refuses a directory that does not exist or is not one, and one outside a repository for a type that works on a branch", () => {
    const id = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    expect(() => editTask(db, id, { dir: join(home, "missing") })).toThrow(WorkingDirectoryError);
    const file = join(home, "file");
    writeFileSync(file, "");
    expect(() => editTask(db, id, { dir: file })).toThrow(`${file} is not a directory`);
    expect(() => editTask(db, id, { dir: plain })).toThrow(TypeNeedsRepositoryError);
    expect(getTask(db, id).dir).toBe(repo);
    // With a type that works without a branch given in the same edit, it is taken.
    expect(editTask(db, id, { dir: plain, type: "investigator" }).task).toMatchObject({ dir: plain, type: "investigator" });
  });
});
