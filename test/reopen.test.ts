// Reopening a closed task (slice S2 of task-reopen#295, task 297): the state it comes
// back in, its line, its `reopened_at`, the refusals, the dependents held again, the
// merge rule after a reopen, and a reopened slice of an open lead.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import {
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  getTask,
  leadsToWake,
  listConversation,
  listOpenAsks,
  listPaused,
  openDatabase,
  readyTask,
  recordPullRequestStatus,
  registerPullRequest,
  reopenTask,
  reopenPreview,
  REOPENED_LINE,
  REOPENED_RECOMMENDATION,
  TaskNotClosedError,
  tasksClosableByMerge,
  tellTask,
  UnknownTaskError,
  wakeLead,
  waitsForLead,
} from "../src/core/index.js";
import { leadWakeAnswer } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_REOPENED } from "./asks.js";

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-reopen-"));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const doing = (id: number) => expect(claimNextReadyTask(db)).toMatchObject({ id });
const reopenedAt = (id: number) => (db.prepare("SELECT reopened_at FROM tasks WHERE id = ?").get(id) as { reopened_at: string | null }).reopened_at;
const lines = (id: number) => listConversation(db, id).filter((e) => e.kind === "system").map((e) => e.body);
const row = (id: number) => db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
/** A builder task that ran and asked `question`, of `kind`. */
function asked(question = "Tabs or spaces?", kind: "question" | "handback" = "question"): number {
  const id = createTask(db, "build it", work, "builder").id;
  doing(id);
  askDeveloper(db, id, question, kind);
  return id;
}

describe("the column reopened_at", () => {
  it("is a schema step that upgrades a store from before it, its data kept and every task never reopened", () => {
    createTask(db, "kept", work, "investigator");
    db.exec(BEFORE_REOPENED);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 55 });
    expect(getTask(db, 1).description).toBe("kept");
    expect(reopenedAt(1)).toBeNull();
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("reopening a closed task", () => {
  it("closed on an open ask: back in Attention on that same ask, in the queue, with its line and reopened_at", () => {
    const id = asked();
    const askId = listOpenAsks(db)[0]!.id;
    closeTask(db, id, "dropped");
    expect(listOpenAsks(db)).toEqual([]);
    const before = getTask(db, id).stateSince;
    const { task, heldAgain } = reopenTask(db, id);
    expect(task.state).toBe("attention");
    expect(task.stateSince >= before).toBe(true);
    expect(heldAgain).toEqual([]);
    expect(listOpenAsks(db).map((a) => [a.taskId, a.id])).toEqual([[id, askId]]);
    expect(listPaused(db)).toEqual([]);
    expect(lines(id)).toEqual(["Closed as Dropped by you", REOPENED_LINE]);
    expect(REOPENED_LINE).toBe("Reopened by you");
    expect(reopenedAt(id)).toBe(task.stateSince);
  });

  it("closed with no open ask and a session: Attention paused, its last ask only in the conversation; a message resumes the session", () => {
    const id = asked();
    tellTask(db, id, "spaces");
    const claimed = claimNextReadyTask(db)!;
    expect(claimed.id).toBe(id);
    const session = getTask(db, id).sessionId;
    expect(session).not.toBeNull();
    askDeveloper(db, id, "anything else?");
    tellTask(db, id, "no");
    doing(id);
    // Back from its run with nothing asked, as after a merge: closed with no open ask.
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(id);
    closeTask(db, id, "done");
    const { task } = reopenTask(db, id);
    expect(task.state).toBe("attention");
    expect(listOpenAsks(db)).toEqual([]);
    expect(listPaused(db).map((p) => p.taskId)).toEqual([id]);
    expect(tellTask(db, id, "one more thing")).toMatchObject({ outcome: "resumed" });
    expect(claimNextReadyTask(db)).toMatchObject({ id, sessionId: session });
  });

  it("never started (no session): back in the Backlog", () => {
    const id = createTask(db, "x", work, "builder", undefined, "backlog").id;
    closeTask(db, id, "done");
    expect(reopenTask(db, id).task.state).toBe("backlog");
    expect(lines(id)).toEqual(["Closed as Done by you", REOPENED_LINE]);
  });

  it("is refused for a task that is not closed, and for an unknown id, nothing changed", () => {
    const id = createTask(db, "x", work, "builder", undefined, "backlog").id;
    const before = row(id);
    expect(() => reopenTask(db, id)).toThrow(TaskNotClosedError);
    expect(() => reopenTask(db, id)).toThrow(`Task ${id} is in backlog, not closed; only a Done or Dropped task can be reopened.`);
    expect(row(id)).toEqual(before);
    expect(lines(id)).toEqual([]);
    expect(() => reopenTask(db, 99)).toThrow(UnknownTaskError);
  });

  it("names the Ready never-started tasks that depend on it and are held again; started ones and ones already held are not named", () => {
    const base = createTask(db, "base", work, "builder", undefined, "backlog").id;
    const other = createTask(db, "other", work, "builder", undefined, "backlog").id;
    closeTask(db, base, "done");
    const waiting = createTask(db, "waits", work, "builder", undefined, "ready", undefined, [base]).id;
    const started = createTask(db, "started", work, "builder", undefined, "ready", undefined, [base]).id;
    const alreadyHeld = createTask(db, "held by other", work, "builder", undefined, "ready", undefined, [base, other]).id;
    // `waiting` is not claimable while `started` runs in the same directory: claim `started` first.
    db.prepare("UPDATE tasks SET state = 'backlog' WHERE id = ?").run(waiting);
    doing(started);
    db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ?").run(waiting);
    const { heldAgain } = reopenTask(db, base);
    expect(heldAgain).toEqual([{ id: waiting, project: "default", state: "ready", title: "waits" }]);
    expect(getTask(db, started).state).toBe("doing");
    expect(alreadyHeld).toBeGreaterThan(0);
  });

  it("previews what reopening holds again without changing anything, and is refused for an open task", () => {
    const base = createTask(db, "base", work, "builder", undefined, "backlog").id;
    closeTask(db, base, "done");
    const waiting = createTask(db, "waits", work, "builder", undefined, "ready", undefined, [base]).id;
    expect(reopenPreview(db, base)).toEqual([{ id: waiting, project: "default", state: "ready", title: "waits" }]);
    expect(getTask(db, base).state).toBe("done");
    expect(reopenTask(db, base).heldAgain.map((t) => t.id)).toEqual([waiting]);
    expect(() => reopenPreview(db, base)).toThrow(TaskNotClosedError);
  });

  it("a Dropped task holds nobody again", () => {
    const base = createTask(db, "base", work, "builder", undefined, "backlog").id;
    closeTask(db, base, "dropped");
    createTask(db, "waits", work, "builder", undefined, "ready", undefined, [base]);
    expect(reopenTask(db, base).heldAgain).toEqual([]);
  });
});

describe("the merge rule after a reopen", () => {
  function mergedAndClosed(): { id: number; old: number } {
    const id = asked("done");
    const pr = registerPullRequest(db, id, "https://github.com/o/r/pull/1").pullRequest;
    // Registered well before the reopen, not in its millisecond.
    db.prepare("UPDATE pull_requests SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(pr.id);
    recordPullRequestStatus(db, pr.id, { state: "merged", head: "a".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: id, url: "https://github.com/o/r/pull/1" }]);
    closeTask(db, id, "done", { merged: true });
    return { id, old: pr.id };
  }

  it("does not close a reopened task again for its old merged pull request", () => {
    const { id } = mergedAndClosed();
    reopenTask(db, id);
    expect(tasksClosableByMerge(db)).toEqual([]);
  });

  it("closes it once a pull request registered after the reopen is merged and none of those is open", () => {
    const { id, old } = mergedAndClosed();
    reopenTask(db, id);
    db.prepare("UPDATE pull_requests SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(old);
    db.prepare("UPDATE tasks SET reopened_at = '2001-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const second = registerPullRequest(db, id, "https://github.com/o/r/pull/2").pullRequest;
    const third = registerPullRequest(db, id, "https://github.com/o/r/pull/3").pullRequest;
    recordPullRequestStatus(db, second.id, { state: "merged", head: "b".repeat(40), base: "main" });
    recordPullRequestStatus(db, third.id, { state: "open", head: "c".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([]);
    recordPullRequestStatus(db, third.id, { state: "closed", head: "c".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: id, url: "https://github.com/o/r/pull/2" }]);
  });

  it("carries a pull request still open at the reopen over: re-dated to it, it counts; one merged or closed by then does not", () => {
    const id = asked("done");
    const merged = registerPullRequest(db, id, "https://github.com/o/r/pull/1").pullRequest;
    const closed = registerPullRequest(db, id, "https://github.com/o/r/pull/2").pullRequest;
    const open = registerPullRequest(db, id, "https://github.com/o/r/pull/3").pullRequest;
    db.prepare("UPDATE pull_requests SET created_at = '2000-01-01T00:00:00.000Z' WHERE task_id = ?").run(id);
    recordPullRequestStatus(db, merged.id, { state: "merged", head: "a".repeat(40), base: "main" });
    recordPullRequestStatus(db, closed.id, { state: "closed", head: "b".repeat(40), base: "main" });
    recordPullRequestStatus(db, open.id, { state: "open", head: "c".repeat(40), base: "main" });
    closeTask(db, id, "dropped");
    reopenTask(db, id);
    const dates = db.prepare("SELECT id, created_at FROM pull_requests WHERE task_id = ? ORDER BY id").all(id);
    expect(dates).toEqual([
      { id: merged.id, created_at: "2000-01-01T00:00:00.000Z" },
      { id: closed.id, created_at: "2000-01-01T00:00:00.000Z" },
      { id: open.id, created_at: reopenedAt(id) },
    ]);
    // The carried-over one still open keeps the task open, though one before the reopen is merged.
    expect(tasksClosableByMerge(db)).toEqual([]);
    recordPullRequestStatus(db, open.id, { state: "merged", head: "c".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: id, url: "https://github.com/o/r/pull/3" }]);
  });

  it("with reopened_at NULL is today's rule: an open pull request keeps a task with a merged one open", () => {
    const id = asked("done");
    const a = registerPullRequest(db, id, "https://github.com/o/r/pull/1").pullRequest;
    const b = registerPullRequest(db, id, "https://github.com/o/r/pull/2").pullRequest;
    recordPullRequestStatus(db, a.id, { state: "merged", head: "a".repeat(40), base: "main" });
    recordPullRequestStatus(db, b.id, { state: "open", head: "b".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([]);
    recordPullRequestStatus(db, b.id, { state: "closed", head: "b".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: id, url: "https://github.com/o/r/pull/1" }]);
  });
});

describe("a reopened slice of an open lead", () => {
  function leadWithSlice(): { lead: number; slice: number } {
    const lead = createTask(db, "lead it", work, "lead").id;
    doing(lead);
    const slice = createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type: "investigator" }).id;
    readyTask(db, slice);
    askDeveloper(db, lead, "waiting for the slices", "waiting");
    doing(slice);
    return { lead, slice };
  }

  it("has its open ask passed on to the developer, and its lead told at its next wake without being woken", () => {
    const { lead, slice } = leadWithSlice();
    askDeveloper(db, slice, "Tabs or spaces?");
    expect(waitsForLead(db, slice)).toBeDefined();
    closeTask(db, slice, "dropped");
    // The drop wakes the lead; it is told and waits again.
    const told = wakeLead(db, lead, leadWakeAnswer)!;
    expect(told.events.map((e) => e.kind)).toEqual(["asked", "dropped"]);
    doing(lead);
    askDeveloper(db, lead, "waiting again", "waiting");

    reopenTask(db, slice);
    expect(waitsForLead(db, slice)).toBeUndefined();
    const [ask] = listOpenAsks(db);
    expect(ask).toMatchObject({ taskId: slice, question: "Tabs or spaces?", recommendation: REOPENED_RECOMMENDATION });
    expect(ask!.passedAt).not.toBeNull();
    expect(REOPENED_RECOMMENDATION).toBe("Reopened by the developer");
    expect(db.prepare("SELECT kind FROM lead_events WHERE slice_id = ? AND told_at IS NULL").all(slice)).toEqual([{ kind: "reopened" }]);
    expect(leadsToWake(db)).toEqual([]);

    // The next event that wakes the lead brings it, in one line.
    tellTask(db, slice, "spaces");
    doing(slice);
    askDeveloper(db, slice, "Done", "question");
    const woken = wakeLead(db, lead, leadWakeAnswer)!;
    expect(woken.events.map((e) => e.kind)).toEqual(["reopened", "answered", "asked"]);
    const text = leadWakeAnswer(woken.events);
    expect(text).toContain(`The developer reopened default#${slice} (Add a tag). It is attention now. Its ask, if it has one, is with the developer: nothing to do but take it into account.`);
  });

  it("with no open ask is the developer's, paused, and the lead is told", () => {
    const { lead, slice } = leadWithSlice();
    askDeveloper(db, slice, "Tabs or spaces?");
    tellTask(db, slice, "spaces"); // the developer answers it themselves
    doing(slice);
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(slice);
    closeTask(db, slice, "done");
    reopenTask(db, slice);
    expect(listPaused(db).map((p) => p.taskId)).toEqual([slice]);
    expect(db.prepare("SELECT kind FROM lead_events WHERE slice_id = ? ORDER BY id DESC LIMIT 1").get(slice)).toEqual({ kind: "reopened" });
    expect(lead).toBeGreaterThan(0);
  });

  it("of a closed lead: nothing passed on, no event", () => {
    const { lead, slice } = leadWithSlice();
    askDeveloper(db, slice, "Tabs or spaces?");
    closeTask(db, slice, "dropped");
    closeTask(db, lead, "done");
    reopenTask(db, slice);
    expect(listOpenAsks(db)[0]).toMatchObject({ taskId: slice, passedAt: null });
    expect(db.prepare("SELECT count(*) AS n FROM lead_events WHERE kind = 'reopened'").get()).toEqual({ n: 0 });
  });
});
