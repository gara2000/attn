import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addNote,
  addProject,
  addSighting,
  archiveProject,
  claimNextReadyTask,
  closeTask,
  createTask,
  fileTriageTask,
  findCloseTriage,
  getTask,
  listConversation,
  listOpenTriage,
  listTasks,
  MAX_NOTE,
  MAX_NOTES_PER_TASK,
  NoteTextError,
  NotOpenTriageError,
  openDatabase,
  OwnSightingError,
  readTriage,
  readyTask,
  significantWords,
  TRIAGE_CLOSE_MIN_RATIO,
  triageCloseness,
  triageSeenCount,
  triageSeenCounts,
  UnknownTaskError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";

let home: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-triage-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

// Task 1 (demo) filed task 2, a triage task; tasks 3 (other) and 4 (demo) are other agents' tasks.
function setUp(): void {
  addProject(db, "demo");
  addProject(db, "other");
  createTask(db, "filer", home, "investigator", undefined, "backlog", "demo");
  fileTriageTask(db, 1, "facts.txt says the sky is green", "investigator");
  createTask(db, "second", home, "investigator", undefined, "backlog", "other");
  createTask(db, "third", home, "investigator", undefined, "backlog", "demo");
}

describe("the open triage tasks", () => {
  it("lists the open triage tasks of every project, oldest first, with their first line and count", () => {
    setUp();
    fileTriageTask(db, 3, "# Wrong port\n\nREADME says 8080", "investigator");
    expect(listOpenTriage(db)).toEqual([
      { id: 2, project: "demo", title: "facts.txt says the sky is green", createdAt: getTask(db, 2).createdAt, seen: 1 },
      { id: 5, project: "other", title: "Wrong port", createdAt: getTask(db, 5).createdAt, seen: 1 },
    ]);
  });

  it("leaves out closed triage tasks, tasks that are not triage, and archived projects", () => {
    setUp();
    fileTriageTask(db, 3, "in other", "investigator");
    closeTask(db, 2, "dropped");
    expect(listOpenTriage(db).map((t) => t.id)).toEqual([5]);
    closeTask(db, 3, "dropped");
    closeTask(db, 5, "dropped");
    archiveProject(db, "other");
    expect(listOpenTriage(db)).toEqual([]);
  });

  it("keeps a triage task made ready, or being worked on, in the list", () => {
    setUp();
    readyTask(db, 2);
    claimNextReadyTask(db);
    expect(getTask(db, 2).state).toBe("doing");
    expect(listOpenTriage(db).map((t) => t.id)).toEqual([2]);
  });
});

describe("a sighting", () => {
  it("is a note in the triage task's conversation recording who saw it, and counts once more", () => {
    setUp();
    const detail = addSighting(db, 3, 2, "  Seen in facts.txt line 1 on commit abc123.  ");
    expect(detail).toMatchObject({ id: 2, seen: 2, filedBy: 1, state: "backlog" });
    expect(detail.sightings).toMatchObject([{ by: { id: 3, project: "other" }, body: "Seen in facts.txt line 1 on commit abc123." }]);
    expect(listConversation(db, 2)).toMatchObject([{ kind: "note", seenBy: { id: 3, project: "other" } }]);
    addSighting(db, 4, 2, "again");
    expect(triageSeenCount(db, 2)).toBe(3);
    expect(triageSeenCounts(db)).toEqual(new Map([[2, 3]]));
    expect(listOpenTriage(db)[0]!.seen).toBe(3);
    expect(readTriage(db, 2).sightings.map((s) => s.by.id)).toEqual([3, 4]);
  });

  it("changes nothing else: no state, no task created, nothing counted against the caller", () => {
    setUp();
    const before = getTask(db, 2);
    addSighting(db, 3, 2, "seen");
    expect(getTask(db, 2)).toEqual(before);
    expect(listTasks(db, { all: true })).toHaveLength(4);
  });

  it("is refused for a task that is not triage, a closed one, an unknown one, the caller's own, the one it filed, and twice", () => {
    setUp();
    expect(() => addSighting(db, 3, 4, "x")).toThrow(NotOpenTriageError);
    expect(() => addSighting(db, 3, 99, "x")).toThrow(UnknownTaskError);
    expect(() => addSighting(db, 2, 2, "x")).toThrow(OwnSightingError);
    expect(() => addSighting(db, 1, 2, "x")).toThrow(/filed by this task/);
    addSighting(db, 3, 2, "once");
    expect(() => addSighting(db, 3, 2, "twice")).toThrow(/already added a sighting/);
    closeTask(db, 2, "done");
    expect(() => addSighting(db, 4, 2, "x")).toThrow(/is closed/);
    expect(() => readTriage(db, 2)).toThrow(NotOpenTriageError);
    expect(triageSeenCount(db, 2)).toBe(2);
    expect(triageSeenCount(db, 4)).toBe(0);
  });

  it("is refused empty or too long, as a note is", () => {
    setUp();
    expect(() => addSighting(db, 3, 2, "  ")).toThrow(NoteTextError);
    expect(() => addSighting(db, 3, 2, "x".repeat(MAX_NOTE + 1))).toThrow(NoteTextError);
    expect(listConversation(db, 2)).toEqual([]);
  });

  it("does not count against the triage task's own notes", () => {
    setUp();
    addSighting(db, 3, 2, "seen");
    readyTask(db, 2);
    claimNextReadyTask(db);
    for (let i = 0; i < MAX_NOTES_PER_TASK; i++) addNote(db, 2, `n${i}`);
    expect(listConversation(db, 2)).toHaveLength(MAX_NOTES_PER_TASK + 1);
  });

  it("cannot be turned into another message afterwards", () => {
    setUp();
    addSighting(db, 3, 2, "seen");
    expect(() => db.exec("UPDATE messages SET seen_by = NULL")).toThrow(/keeps its task/);
    expect(() => db.prepare("INSERT INTO messages (task_id, kind, body, seen_by) VALUES (2, 'system', 'x', 3)").run()).toThrow(/CHECK/);
  });
});

describe("close descriptions", () => {
  // Real triage tasks of 2 Dec 2026: three agents filed the same flaky test (87, 88,
  // 89), two another (59, 64), two the same README sentence (79, 86), and one
  // reproduced what another had read in the code (57, 77).
  const text = (id: number) => readFileSync(join(import.meta.dirname, "fixtures", "triage", `${id}.txt`), "utf8");
  const SAME = [[87, 88], [87, 89], [88, 89], [59, 64], [79, 86], [57, 77]];
  const IDS = [87, 88, 89, 59, 64, 79, 86, 57, 77];
  const same = (a: number, b: number) => SAME.some(([x, y]) => (x === a && y === b) || (x === b && y === a));

  it("finds each duplicate of the day close to its original, and no two different problems", () => {
    for (const a of IDS) {
      for (const b of IDS) {
        if (a >= b) continue;
        const score = triageCloseness(text(a), text(b));
        expect([a, b, score >= TRIAGE_CLOSE_MIN_RATIO]).toEqual([a, b, same(a, b)]);
      }
    }
  });

  it("counts a path or a test file as one word, ignores case and common words, and needs three shared words", () => {
    expect(significantWords("The test in test/cli.test.ts FAILED, and it is wrong.")).toEqual(
      new Set(["test", "test/cli.test.ts", "failed"]),
    );
    expect(triageCloseness("sky green", "the sky is green")).toBe(0);
    expect(triageCloseness("facts.txt: sky green", "facts.txt says the sky is green")).toBe(1);
  });

  it("names the open triage tasks close to a description, closest first, and no closed one", () => {
    setUp();
    fileTriageTask(db, 3, "README.md says the port is 8080", "investigator");
    expect(findCloseTriage(db, "In facts.txt the sky is said to be green")).toMatchObject([{ id: 2 }]);
    expect(findCloseTriage(db, "The daemon crashes on stop")).toEqual([]);
    closeTask(db, 2, "dropped");
    expect(findCloseTriage(db, "In facts.txt the sky is said to be green")).toEqual([]);
  });
});
