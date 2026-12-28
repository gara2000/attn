// The pick takes the priority into account inside each of its three passes, which keep
// their order (Brief of prioritization#114, decision 4; slice B).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  askDeveloper,
  claimNextReadyTask,
  createTask,
  interruptTask,
  openDatabase,
  type Priority,
} from "../src/core/index.js";
import { answerQuestion } from "./asks.js";
import { RUN_HOME } from "./run-home.js";

let home: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-priority-pick-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

// A Ready task never started, of that priority, in `dir`.
const ready = (title: string, priority?: Priority, dependsOn: number[] = [], dir = home) =>
  createTask(db, `${title}.`, dir, "investigator", undefined, "ready", undefined, dependsOn, title, priority).id;
const backlog = (title: string) =>
  createTask(db, `${title}.`, home, "investigator", undefined, "backlog", undefined, [], title).id;
const claimAll = () => {
  const order: (string | null)[] = [];
  for (let t = claimNextReadyTask(db); t !== undefined; t = claimNextReadyTask(db)) order.push(t.title);
  return order;
};
// Claims every Ready task once, then puts them back to Ready with their session: retried or interrupted.
const startAndInterrupt = () => {
  const ids: number[] = [];
  for (let t = claimNextReadyTask(db); t !== undefined; t = claimNextReadyTask(db)) ids.push(t.id);
  for (const id of ids) interruptTask(db, id);
};
// Claims every Ready task, has each ask, and returns the ask ids by title.
const startAndAsk = () => {
  const asks = new Map<string, number>();
  for (let t = claimNextReadyTask(db); t !== undefined; t = claimNextReadyTask(db)) {
    asks.set(t.title!, askDeveloper(db, t.id, "q?").id);
  }
  return asks;
};
const answerAt = (askId: number, at: string) => {
  answerQuestion(db, askId, "a");
  db.prepare("UPDATE messages SET created_at = ? WHERE answers = ?").run(at, askId);
};

describe("the pick and the priority", () => {
  it("starts never-started tasks highest priority first, equal priorities lowest id first", () => {
    ready("Low", "low");
    ready("Medium");
    ready("Highest", "highest");
    ready("Highest too", "highest");
    ready("Lowest", "lowest");
    expect(claimAll()).toEqual(["Highest", "Highest too", "Medium", "Low", "Lowest"]);
  });

  it("resumes retried or interrupted tasks highest priority first, then lowest id", () => {
    ready("Low", "low");
    ready("Medium");
    ready("High", "high");
    ready("Medium too");
    startAndInterrupt();
    const order: { title: string | null; retry?: boolean }[] = [];
    for (let t = claimNextReadyTask(db); t !== undefined; t = claimNextReadyTask(db)) order.push({ title: t.title, retry: t.retry });
    expect(order).toEqual([
      { title: "High", retry: true },
      { title: "Medium", retry: true },
      { title: "Medium too", retry: true },
      { title: "Low", retry: true },
    ]);
  });

  it("resumes answered tasks with a resolution first, then highest priority, then the oldest answer", () => {
    const resolving = ready("Resolving Lowest", "lowest");
    ready("Low", "low");
    ready("Highest", "highest");
    ready("High old", "high");
    ready("High new", "high");
    const asks = startAndAsk();
    answerAt(asks.get("Low")!, "2026-01-01T00:00:00.000Z");
    answerAt(asks.get("High new")!, "2026-01-03T00:00:00.000Z");
    answerAt(asks.get("High old")!, "2026-01-02T00:00:00.000Z");
    answerAt(asks.get("Highest")!, "2026-01-04T00:00:00.000Z");
    answerAt(asks.get("Resolving Lowest")!, "2026-01-05T00:00:00.000Z");
    // Its pull request's conflicts are being resolved (RESOLVING): it holds a merge queue.
    db.prepare(
      `INSERT INTO pull_requests (task_id, url, approved_head, resolution_from)
       VALUES (?, 'https://github.com/acme/widgets/pull/1', 'abc', 'abc')`,
    ).run(resolving);
    const order: { title: string | null; resumed: boolean }[] = [];
    for (let t = claimNextReadyTask(db); t !== undefined; t = claimNextReadyTask(db)) order.push({ title: t.title, resumed: t.resume !== undefined });
    expect(order).toEqual([
      { title: "Resolving Lowest", resumed: true },
      { title: "Highest", resumed: true },
      { title: "High old", resumed: true },
      { title: "High new", resumed: true },
      { title: "Low", resumed: true },
    ]);
  });

  it("keeps the passes in their order: a Lowest answer, then a Lowest retry, before Highest tasks of later passes", () => {
    ready("Answered Lowest", "lowest");
    const asks = startAndAsk();
    ready("Retried Lowest", "lowest");
    ready("Retried Highest", "highest");
    startAndInterrupt();
    answerQuestion(db, asks.get("Answered Lowest")!, "a");
    ready("New Highest", "highest");
    // The Highest retried task goes before the Lowest one, inside its pass only.
    expect(claimAll()).toEqual(["Answered Lowest", "Retried Highest", "Retried Lowest", "New Highest"]);
  });

  it("claims a Lowest retried task before a Highest task never started", () => {
    ready("Retried Lowest", "lowest");
    startAndInterrupt();
    ready("New Highest", "highest");
    expect(claimAll()).toEqual(["Retried Lowest", "New Highest"]);
  });

  it("never starts a held task, whatever its priority", () => {
    const first = backlog("Needed first");
    ready("Held Highest", "highest", [first]);
    ready("Lowest", "lowest");
    expect(claimAll()).toEqual(["Lowest"]);
  });

  it("passes over a Highest task whose directory is busy, for a lower one elsewhere", () => {
    const busyDir = join(home, "busy");
    const freeDir = join(home, "free");
    mkdirSync(busyDir);
    mkdirSync(freeDir);
    ready("Highest", "highest", [], busyDir);
    ready("Low", "low", [], freeDir);
    expect(claimNextReadyTask(db, { dirs: [busyDir] })?.title).toBe("Low");
    expect(claimNextReadyTask(db, { dirs: [busyDir] })).toBeUndefined();
    // Once the directory is free, the Highest is taken.
    expect(claimNextReadyTask(db, { dirs: [] })?.title).toBe("Highest");
  });
});
