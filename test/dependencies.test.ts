// Dependencies between tasks (ADR 0007): the store, the refusals, what "held"
// means, and the claim that passes over held tasks.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  addProject,
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  countTasksCreatedBy,
  createTask,
  createTaskForAgent,
  DependencyCircleError,
  editTask,
  failTask,
  getTask,
  heldBy,
  interruptTask,
  listDependencies,
  listDependents,
  listHeld,
  listTasks,
  moveTask,
  openDatabase,
  readyTask,
  retryTask,
  SelfDependencyError,
  TaskAlreadyClosedError,
  tellTask,
  UnknownTaskError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_URGENT } from "./asks.js";

let home: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-deps-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const ready = (description: string, dependsOn: number[] = []) =>
  createTask(db, description, home, "investigator", undefined, "ready", undefined, dependsOn).id;
const backlog = (description: string, dependsOn: number[] = []) =>
  createTask(db, description, home, "investigator", undefined, "backlog", undefined, dependsOn).id;
const ids = (refs: { id: number }[]) => refs.map((r) => r.id);
const rows = () => db.prepare("SELECT task_id, depends_on FROM task_dependencies ORDER BY 1, 2").all();

describe("the schema step", () => {
  it("upgrades an existing store with a backup, its tasks unchanged and without dependencies", () => {
    createTask(db, "an old task", home, "investigator");
    const before = db.prepare("SELECT * FROM tasks").all();
    // The store as it was before the step: everything but the new table.
    db.exec(BEFORE_URGENT + "DROP TABLE task_dependencies; PRAGMA user_version = 21");
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT * FROM tasks").all()).toEqual(before);
    expect(rows()).toEqual([]);
    expect(listDependencies(db, 1)).toEqual([]);
    const backups = readdirSync(join(home, "backups"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^sameboard-v21-\d{8}T\d{9}Z\.db$/);
    const copy = new DatabaseSync(join(home, "backups", backups[0]!), { readOnly: true });
    expect(copy.prepare("SELECT description FROM tasks").all()).toEqual([{ description: "an old task" }]);
    expect(copy.prepare("SELECT name FROM sqlite_master WHERE name = 'task_dependencies'").get()).toBeUndefined();
    copy.close();
  });

  it("makes no backup of a new store", () => {
    expect(existsSync(join(home, "backups"))).toBe(false);
  });

  it("refuses, in the database itself, a task depending on itself and a task that does not exist", () => {
    const a = backlog("a");
    expect(() => db.prepare("INSERT INTO task_dependencies VALUES (?, ?)").run(a, a)).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO task_dependencies VALUES (?, 99)").run(a)).toThrow(/FOREIGN KEY/);
  });

  it("removes a dependency with either of its tasks", () => {
    const a = backlog("a");
    const b = backlog("b", [a]);
    const c = backlog("c", [b]);
    db.prepare("DELETE FROM tasks WHERE id = ?").run(c);
    expect(rows()).toEqual([{ task_id: b, depends_on: a }]);
    db.prepare("DELETE FROM tasks WHERE id = ?").run(a);
    expect(rows()).toEqual([]);
  });
});

describe("setting and reading dependencies", () => {
  it("creates a task with its dependencies, read from both sides with each task's state and first line", () => {
    const a = backlog("# First\n\nmore");
    const b = ready("Second");
    const c = ready("Third", [a, b, a]);
    expect(listDependencies(db, c)).toEqual([
      { id: a, project: "default", state: "backlog", title: "First" },
      { id: b, project: "default", state: "ready", title: "Second" },
    ]);
    expect(listDependents(db, a)).toEqual([{ id: c, project: "default", state: "ready", title: "Third" }]);
    expect(listDependents(db, c)).toEqual([]);
    expect(listDependencies(db, a)).toEqual([]);
  });

  it("replaces the list with edit, and clears it with an empty one", () => {
    const a = backlog("a");
    const b = backlog("b");
    const c = backlog("c", [a]);
    editTask(db, c, { dependsOn: [b] });
    expect(ids(listDependencies(db, c))).toEqual([b]);
    expect(listDependents(db, a)).toEqual([]);
    editTask(db, c, { dependsOn: [] });
    expect(listDependencies(db, c)).toEqual([]);
    // An edit that says nothing about dependencies leaves them alone.
    editTask(db, c, { dependsOn: [a, b] });
    editTask(db, c, { description: "c, reworded" });
    expect(ids(listDependencies(db, c))).toEqual([a, b]);
  });

  it("sets dependencies on any open task, started or not, and refuses a closed one", () => {
    const a = backlog("a");
    const started = ready("started");
    claimNextReadyTask(db);
    editTask(db, started, { dependsOn: [a] });
    expect(ids(listDependencies(db, started))).toEqual([a]);
    const closed = backlog("closed");
    closeTask(db, closed, "done");
    expect(() => editTask(db, closed, { dependsOn: [a] })).toThrow(TaskAlreadyClosedError);
    expect(listDependencies(db, closed)).toEqual([]);
  });

  it("refuses a task that does not exist: nothing is created, nothing is changed", () => {
    const a = backlog("a");
    expect(() => ready("b", [a, 99])).toThrow(UnknownTaskError);
    expect(() => ready("b", [99])).toThrow("Task 99 does not exist.");
    expect(ids(listTasks(db))).toEqual([a]);
    const b = backlog("b", [a]);
    expect(() => editTask(db, b, { dependsOn: [99], description: "changed" })).toThrow(UnknownTaskError);
    expect(ids(listDependencies(db, b))).toEqual([a]);
    expect(getTask(db, b).description).toBe("b");
    expect(() => editTask(db, 99, { dependsOn: [a] })).toThrow(UnknownTaskError);
  });

  it("refuses a task depending on itself", () => {
    const a = backlog("a");
    const b = backlog("b", [a]);
    const call = () => editTask(db, b, { dependsOn: [a, b] });
    expect(call).toThrow(SelfDependencyError);
    expect(call).toThrow(`Task ${b} cannot depend on itself.`);
    expect(ids(listDependencies(db, b))).toEqual([a]);
  });

  it("refuses a dependency that closes a circle of two, naming the circle", () => {
    const a = backlog("a");
    const b = backlog("b", [a]);
    const call = () => editTask(db, a, { dependsOn: [b] });
    expect(call).toThrow(DependencyCircleError);
    expect(call).toThrow(
      `That would close a circle: default#${a} depends on default#${b}, which depends on default#${a}. Nothing was changed.`,
    );
    expect(listDependencies(db, a)).toEqual([]);
  });

  it("refuses a circle through several tasks and projects, naming each task in order", () => {
    addProject(db, "demo");
    const a = backlog("a");
    const b = createTask(db, "b", home, "investigator", undefined, "backlog", "demo", [a]).id;
    const c = backlog("c", [b]);
    const other = backlog("other");
    const call = () => editTask(db, a, { dependsOn: [other, c] });
    expect(call).toThrow(
      `default#${a} depends on default#${c}, which depends on demo#${b}, which depends on default#${a}.`,
    );
    expect(listDependencies(db, a)).toEqual([]);
    // Not a circle: two paths to the same task, and a list replaced by one that reverses an edge it drops.
    const d = backlog("d", [b, c]);
    expect(ids(listDependencies(db, d))).toEqual([b, c]);
    editTask(db, c, { dependsOn: [] });
    editTask(db, b, { dependsOn: [c] });
    expect(ids(listDependencies(db, b))).toEqual([c]);
  });

  it("accepts a Done task, already met, and a Dropped task, which holds", () => {
    const done = backlog("done");
    const dropped = backlog("dropped");
    closeTask(db, done, "done");
    closeTask(db, dropped, "dropped");
    const met = ready("met", [done]);
    const stuck = ready("stuck", [done, dropped]);
    expect(heldBy(db, met)).toEqual([]);
    expect(heldBy(db, stuck)).toEqual([{ id: dropped, project: "default", state: "dropped", title: "dropped" }]);
  });

  it("links tasks of different projects, and moving a task changes nothing", () => {
    addProject(db, "demo");
    const a = createTask(db, "a", home, "investigator", undefined, "backlog", "demo").id;
    const b = ready("b", [a]);
    expect(listDependencies(db, b)).toMatchObject([{ id: a, project: "demo" }]);
    moveTask(db, b, "demo");
    moveTask(db, a, "default");
    expect(listDependencies(db, b)).toMatchObject([{ id: a, project: "default" }]);
    expect(listDependents(db, a)).toMatchObject([{ id: b, project: "demo" }]);
    expect(ids(heldBy(db, b))).toEqual([a]);
    expect(claimNextReadyTask(db)).toBeUndefined();
  });
});

describe("held", () => {
  it("is a Ready task never started with a dependency not Done, whatever that task's open state", () => {
    const a = backlog("a");
    const b = ready("b", [a]);
    expect(ids(heldBy(db, b))).toEqual([a]);
    readyTask(db, a);
    expect(ids(heldBy(db, b))).toEqual([a]);
    expect(claimNextReadyTask(db)!.id).toBe(a); // doing
    expect(ids(heldBy(db, b))).toEqual([a]);
    askDeveloper(db, a, "check?"); // attention
    expect(ids(heldBy(db, b))).toEqual([a]);
    expect(claimNextReadyTask(db)).toBeUndefined();
    closeTask(db, a, "done");
    expect(heldBy(db, b)).toEqual([]);
    expect(listHeld(db).size).toBe(0);
    expect(claimNextReadyTask(db)!.id).toBe(b);
  });

  it("names only the dependencies not yet Done, for every held task at once", () => {
    const a = backlog("a");
    const b = backlog("b");
    closeTask(db, a, "done");
    const c = ready("c", [a, b]);
    const d = ready("d", [b, c]);
    const free = ready("free");
    const held = listHeld(db);
    expect([...held.keys()]).toEqual([c, d]);
    expect(ids(held.get(c)!)).toEqual([b]);
    expect(ids(held.get(d)!)).toEqual([b, c]);
    expect(heldBy(db, free)).toEqual([]);
  });

  it("is not a Backlog task: it stays in the Backlog, whatever its dependencies", () => {
    const a = backlog("a");
    const b = backlog("b", [a]);
    expect(heldBy(db, b)).toEqual([]);
    closeTask(db, a, "done");
    expect(getTask(db, b).state).toBe("backlog");
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(getTask(db, b).state).toBe("backlog");
  });

  it("is never a task that has started: answered, retried or interrupted, it runs again", () => {
    const base = backlog("base");
    const again = () => {
      const claimed = claimNextReadyTask(db);
      expect(heldBy(db, claimed!.id)).toEqual([]);
      return claimed?.id;
    };

    const answered = ready("answered");
    expect(again()).toBe(answered);
    editTask(db, answered, { dependsOn: [base] });
    askDeveloper(db, answered, "which?");
    tellTask(db, answered, "this one");
    expect(getTask(db, answered).state).toBe("ready");
    expect(listHeld(db).size).toBe(0);
    expect(again()).toBe(answered);

    failTask(db, answered, "crashed");
    retryTask(db, answered);
    expect(again()).toBe(answered);

    failTask(db, answered, "crashed");
    retryTask(db, answered, { fresh: true });
    expect(getTask(db, answered).sessionId).toBeNull();
    expect(again()).toBe(answered);

    interruptTask(db, answered);
    expect(getTask(db, answered).state).toBe("ready");
    expect(again()).toBe(answered);
  });
});

describe("the claim", () => {
  it("passes over a held task and takes the next one, then the held one once it is free", () => {
    const base = backlog("base");
    const held = ready("held", [base]);
    const next = ready("next");
    expect(claimNextReadyTask(db)!.id).toBe(next);
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(getTask(db, held)).toMatchObject({ state: "ready", sessionId: null });
    closeTask(db, base, "done");
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: held, state: "doing" });
    expect(claimed.sessionId).not.toBeNull();
  });

  it("waits for every dependency of a task that depends on two", () => {
    const a = backlog("a");
    const b = backlog("b");
    const c = ready("c", [a, b]);
    closeTask(db, a, "done");
    expect(claimNextReadyTask(db)).toBeUndefined();
    closeTask(db, b, "done");
    expect(claimNextReadyTask(db)!.id).toBe(c);
  });

  it("is held by a Failed task until a retry ends Done, and by a Dropped one until the dependency is removed", () => {
    const a = ready("a");
    const b = ready("b", [a]);
    expect(claimNextReadyTask(db)!.id).toBe(a);
    failTask(db, a, "crashed");
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(heldBy(db, b)).toMatchObject([{ id: a, state: "failed" }]);
    closeTask(db, a, "dropped");
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(heldBy(db, b)).toMatchObject([{ id: a, state: "dropped" }]);
    editTask(db, b, { dependsOn: [] });
    expect(claimNextReadyTask(db)!.id).toBe(b);
  });
});

describe("a task created by an agent", () => {
  it("depends on the tasks named, in any project, the caller included, and stays in the Backlog", () => {
    addProject(db, "demo");
    const caller = ready("caller");
    claimNextReadyTask(db);
    const other = createTask(db, "other", home, "investigator", undefined, "backlog", "demo").id;
    const task = createTaskForAgent(db, caller, { type: "investigator", description: "after both", dependsOn: [other, caller, other] });
    expect(task.state).toBe("backlog");
    expect(ids(listDependencies(db, task.id))).toEqual([caller, other]);
    expect(ids(listDependents(db, caller))).toEqual([task.id]);
  });

  it("is not created when a dependency is refused, and does not count towards the limit", () => {
    const caller = ready("caller");
    const refused = (dependsOn: number[]) => () => createTaskForAgent(db, caller, { type: "investigator", description: "x", dependsOn });
    expect(refused([caller, 99])).toThrow(UnknownTaskError);
    expect(refused([caller + 1])).toThrow(SelfDependencyError);
    expect(listTasks(db, { all: true })).toHaveLength(1);
    expect(rows()).toEqual([]);
    expect(countTasksCreatedBy(db, caller)).toBe(0);
  });

  it("runs in its place in a chain released together, after the caller when it names it", () => {
    const caller = ready("caller");
    claimNextReadyTask(db);
    const a = createTaskForAgent(db, caller, { type: "investigator", description: "a", dependsOn: [caller] }).id;
    const b = createTaskForAgent(db, caller, { type: "investigator", description: "b", dependsOn: [a] }).id;
    const c = createTaskForAgent(db, caller, { type: "investigator", description: "c", dependsOn: [b] }).id;
    for (const id of [c, b, a]) readyTask(db, id);
    expect([...listHeld(db).keys()]).toEqual([a, b, c]);
    expect(claimNextReadyTask(db)).toBeUndefined();
    askDeveloper(db, caller, "check");
    closeTask(db, caller, "done");
    for (const id of [a, b, c]) {
      expect(claimNextReadyTask(db)!.id).toBe(id);
      expect(claimNextReadyTask(db)).toBeUndefined();
      askDeveloper(db, id, "check");
      closeTask(db, id, "done");
    }
  });
});
