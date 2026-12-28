// The priority of a task (Brief of prioritization#114, slice A): the store's CHECK, and
// the edit of a task in each open state.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  claimNextReadyTask,
  closeTask,
  createTask,
  editTask,
  getTask,
  openDatabase,
  TaskAlreadyClosedError,
  UnknownPriorityError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";

let home: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-priority-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const make = (state: "ready" | "backlog" = "backlog") => createTask(db, "a task", home, "investigator", undefined, state).id;

describe("the store", () => {
  it("refuses a rank outside 1 to 5, and keeps 1 and 5", () => {
    const id = make();
    for (const rank of [0, 6, -1]) {
      expect(() => db.prepare("UPDATE tasks SET priority = ? WHERE id = ?").run(rank, id)).toThrow(/CHECK/);
    }
    expect(() => db.prepare("UPDATE tasks SET priority = NULL WHERE id = ?").run(id)).toThrow();
    for (const rank of [1, 5]) db.prepare("UPDATE tasks SET priority = ? WHERE id = ?").run(rank, id);
    expect(getTask(db, id).priority).toBe("highest");
  });
});

describe("editing a priority", () => {
  it("works in every open state, and the task stays as it was otherwise", () => {
    const backlog = make();
    const ready = make("ready");
    const doingId = make("ready");
    // The oldest Ready task is claimed first: `ready`, then `doingId`.
    expect(claimNextReadyTask(db)?.id).toBe(ready);
    expect(claimNextReadyTask(db)?.id).toBe(doingId);
    const readyAgain = make("ready");
    for (const [id, state] of [[backlog, "backlog"], [readyAgain, "ready"], [doingId, "doing"]] as const) {
      const edited = editTask(db, id, { priority: "high" }).task;
      expect(edited).toMatchObject({ state, priority: "high" });
      expect(getTask(db, id).priority).toBe("high");
    }
  });

  it("is refused on a Done or a Dropped task", () => {
    const done = make();
    const dropped = make();
    closeTask(db, done, "done");
    closeTask(db, dropped, "dropped");
    for (const id of [done, dropped]) {
      expect(() => editTask(db, id, { priority: "low" })).toThrow(TaskAlreadyClosedError);
      expect(getTask(db, id).priority).toBe("medium");
    }
  });

  it("refuses a level that is not one of the five", () => {
    const id = make();
    expect(() => editTask(db, id, { priority: "urgent" as never })).toThrow(UnknownPriorityError);
    expect(() => createTask(db, "x", home, "investigator", undefined, "backlog", undefined, [], undefined, "urgent" as never)).toThrow(UnknownPriorityError);
  });
});
