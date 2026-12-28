import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProject,
  type AskKind,
  claimNextReadyTask,
  createTask,
  DISMISSED_LINE_START,
  FAILED_LINE_START,
  failTask,
  NO_ASK_HELD_LINE_START,
  flowStats,
  openDatabase,
  PAUSED_LINE,
  retriedLine,
  retryTask,
  UnknownProjectError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { heldLine } from "../src/daemon/messages.js";
import { BEFORE_URGENT } from "./asks.js";

let home: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-stats-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const NOW = new Date("2026-11-29T12:00:00.000Z");
const MIN = 60_000;
/** The time `minutes` after NOW (before it when negative), as the store writes times. */
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * MIN).toISOString();

/** A closed task with its times written directly, in minutes around NOW. `started: null` records no start. */
function closed(t: {
  created: number;
  started?: number | null;
  closed: number;
  state?: "done" | "dropped";
  project?: string;
  session?: string | null;
}): number {
  const task = createTask(db, `task created at ${t.created}`, home, "investigator", undefined, "ready", t.project);
  db.prepare(
    "UPDATE tasks SET state = ?, created_at = ?, state_since = ?, started_at = ?, session_id = ? WHERE id = ?",
  ).run(
    t.state ?? "done",
    at(t.created),
    at(t.closed),
    t.started === null ? null : at(t.started ?? t.created),
    t.session === undefined ? "a-session" : t.session,
    task.id,
  );
  return task.id;
}

/** A question asked at `asked`, answered at `answered` with `answer` (never, when left out). */
function ask(taskId: number, kind: AskKind | null, asked: number, answered?: number, answer = "Approved."): void {
  const q = db
    .prepare("INSERT INTO messages (task_id, kind, body, ask_kind, created_at) VALUES (?, 'question', 'q', ?, ?) RETURNING id")
    .get(taskId, kind, at(asked)) as { id: number };
  if (answered !== undefined) {
    db.prepare("INSERT INTO messages (task_id, kind, body, answers, created_at) VALUES (?, 'developer', ?, ?, ?)").run(
      taskId,
      answer,
      q.id,
      at(answered),
    );
  }
}

/** A line of sameboard's in the task's conversation at `minutes`, such as an approval's. */
function system(taskId: number, minutes: number, body: string): void {
  db.prepare("INSERT INTO messages (task_id, kind, body, created_at) VALUES (?, 'system', ?, ?)").run(taskId, body, at(minutes));
}

/** A message of the developer's at `minutes`; with `resumes`, the one that resumes a paused task. */
function developer(taskId: number, minutes: number, resumes = false): void {
  db.prepare("INSERT INTO messages (task_id, kind, body, resumes, created_at) VALUES (?, 'developer', 'go on', ?, ?)").run(
    taskId,
    resumes ? 1 : 0,
    at(minutes),
  );
}
const resume = (taskId: number, minutes: number): void => developer(taskId, minutes, true);

const stats = (options: Parameters<typeof flowStats>[1] = {}) => flowStats(db, { now: NOW, ...options });

describe("flowStats", () => {
  it("splits a task's lead time into not started, the agent and waiting on the developer", () => {
    // Created 200 min ago, started 20 min later, closed 100 min ago: lead 100.
    const id = closed({ created: -200, started: -180, closed: -100 });
    ask(id, "plan", -170, -140); // 30 min until the answer
    ask(id, "handback", -120); // never answered: 20 min until the close
    const s = stats();
    expect(s.tasks).toEqual([
      {
        id,
        project: "default",
        title: "task created at -200",
        leadMs: 100 * MIN,
        notStartedMs: 20 * MIN,
        agentMs: 30 * MIN,
        waitingMs: 50 * MIN,
        asks: 2,
      },
    ]);
    const t = s.tasks[0]!;
    expect(t.notStartedMs + t.agentMs + t.waitingMs).toBe(t.leadMs);
    expect(s.total).toEqual({ leadMs: 100 * MIN, notStartedMs: 20 * MIN, agentMs: 30 * MIN, waitingMs: 50 * MIN, asks: 2 });
  });

  it("counts no time held on a limit of the subscription as waiting: the held task is Ready (m8 of cost-tracking#119)", () => {
    const id = closed({ created: -200, started: -180, closed: -100 });
    system(id, -170, heldLine({ name: "5-hour", until: at(-130) }));
    system(id, -150, `${NO_ASK_HELD_LINE_START} (5-hour limit reached); sameboard resumes it after 10:00.`);
    expect(stats().tasks[0]).toMatchObject({ leadMs: 100 * MIN, notStartedMs: 20 * MIN, agentMs: 80 * MIN, waitingMs: 0, asks: 0 });
  });

  it("measures each wait to the millisecond from the stored times", () => {
    const id = closed({ created: -60, closed: -10 });
    db.prepare("INSERT INTO messages (id, task_id, kind, body, ask_kind, created_at) VALUES (100, ?, 'question', 'q', 'question', '2026-11-29T11:20:00.250Z')").run(id);
    db.prepare("INSERT INTO messages (task_id, kind, body, answers, created_at) VALUES (?, 'developer', 'yes', 100, '2026-11-29T11:20:42.750Z')").run(id);
    expect(stats().tasks[0]!.waitingMs).toBe(42_500);
  });

  it("gives the waiting by ask kind as stored, asks without a kind apart, with medians", () => {
    const a = closed({ created: -300, closed: -10 });
    ask(a, "plan", -290, -280); // 10
    ask(a, "question", -270, -265); // 5
    ask(a, null, -260, -240); // 20
    ask(a, "handback", -200, -150); // 50
    ask(a, "handback", -100); // 90, until the close
    const b = closed({ created: -300, closed: -20 });
    ask(b, "plan", -290, -260); // 30
    ask(b, "handback", -100, -90); // 10
    ask(b, "plan", -80, -30); // 50
    const s = stats();
    expect(s.byKind).toEqual([
      { kind: "plan", asks: 3, waitMs: 90 * MIN, medianMs: 30 * MIN },
      { kind: "handback", asks: 3, waitMs: 150 * MIN, medianMs: 50 * MIN },
      { kind: "question", asks: 1, waitMs: 5 * MIN, medianMs: 5 * MIN },
      { kind: null, asks: 1, waitMs: 20 * MIN, medianMs: 20 * MIN },
    ]);
    // Eight waits: 5 10 10 20 | 30 50 50 90, so the median is between 20 and 30.
    expect(s.medianWaitMs).toBe(25 * MIN);
    expect(s.total.asks).toBe(8);
    expect(s.total.waitingMs).toBe(265 * MIN);
  });

  it("does not count the time a hand-back spends approved as waiting: it goes to the agent", () => {
    // Handed back at -100, approved at -90, merged and closed at -70: 10 min waiting, not 30.
    const id = closed({ created: -200, closed: -70 });
    ask(id, "handback", -100);
    system(id, -90, "Approved acme/widgets#12 at 1a2b3c4");
    const s = stats();
    expect(s.tasks[0]).toMatchObject({ waitingMs: 10 * MIN, agentMs: 120 * MIN, asks: 1 });
    expect(s.byKind).toEqual([{ kind: "handback", asks: 1, waitMs: 10 * MIN, medianMs: 10 * MIN }]);
    expect(s.medianWaitMs).toBe(10 * MIN);
  });

  it("counts the wait again once an approval is dismissed or withdrawn", () => {
    const id = closed({ created: -200, closed: -10 });
    ask(id, "handback", -100, -20); // 80 min in all
    system(id, -90, "Approved acme/widgets#12 at 1a2b3c4");
    system(id, -80, "Approved acme/widgets#13 at 5d6e7f8"); // a second one: still one approved time
    system(id, -70, DISMISSED_LINE_START + "a check failed on 1a2b3c4"); // 20 min approved
    system(id, -60, "Approved acme/widgets#12 at 9a8b7c6");
    system(id, -50, "Approval of acme/widgets#12 withdrawn by you"); // 10 min approved
    // An approval before the question, after the answer, or on another task changes nothing.
    system(id, -15, "Approved acme/widgets#12 at 0f0f0f0");
    const other = closed({ created: -200, closed: -10 });
    system(other, -95, "Approved acme/widgets#14 at 1111111");
    expect(stats().tasks.find((t) => t.id === id)).toMatchObject({ waitingMs: 50 * MIN });
  });

  it("still counts a question or a plan as waiting, whatever is approved", () => {
    const id = closed({ created: -200, closed: -10 });
    system(id, -150, "Approved acme/widgets#12 at 1a2b3c4");
    ask(id, "question", -100, -60);
    ask(id, "plan", -50, -40);
    expect(stats().tasks[0]).toMatchObject({ waitingMs: 50 * MIN });
  });

  it("does not count an ask sameboard answered: not in the asks, the waits or the medians", () => {
    const id = closed({ created: -100, closed: -10 });
    ask(id, "handback", -90, -60, "Automatic: CI failed"); // 30 min, Switch's
    ask(id, "handback", -50, -40); // 10 min, the developer's
    const s = stats({ isAutomatic: (answer) => answer.startsWith("Automatic:") });
    expect(s.automatic).toBe(1);
    expect(s.tasks[0]).toMatchObject({ asks: 1, waitingMs: 10 * MIN, agentMs: 80 * MIN });
    expect(s.byKind).toEqual([{ kind: "handback", asks: 1, waitMs: 10 * MIN, medianMs: 10 * MIN }]);
    expect(s.medianWaitMs).toBe(10 * MIN);
    // Without a recogniser every answer is the developer's.
    expect(stats()).toMatchObject({ automatic: 0, total: { asks: 2, waitingMs: 40 * MIN } });
  });

  it("counts a task with no start recorded as started at creation, and one never claimed as not started", () => {
    const old = closed({ created: -100, started: null, closed: -10 });
    const never = closed({ created: -100, started: null, session: null, closed: -40 });
    const s = stats();
    expect(s.tasks.find((t) => t.id === old)).toMatchObject({ notStartedMs: 0, agentMs: 90 * MIN });
    expect(s.tasks.find((t) => t.id === never)).toMatchObject({ notStartedMs: 60 * MIN, agentMs: 0 });
  });

  it("counts only tasks closed as Done inside the period, and says how many were dropped", () => {
    const DAY = 24 * 60;
    const inside = closed({ created: -8 * DAY, closed: -7 * DAY + 1 });
    closed({ created: -8 * DAY, closed: -7 * DAY - 1 }); // closed just before the period
    closed({ created: -60, closed: -30, state: "dropped" });
    closed({ created: -9 * DAY, closed: -8 * DAY, state: "dropped" }); // dropped before the period
    createTask(db, "still open", home, "investigator");
    const s = stats();
    expect(s.days).toBe(7);
    expect(s.tasks.map((t) => t.id)).toEqual([inside]);
    expect(s.dropped).toBe(1);
    expect(stats({ days: 1 })).toMatchObject({ days: 1, tasks: [], dropped: 1, medianWaitMs: null, byKind: [] });
    expect(stats({ days: 30 }).tasks).toHaveLength(2);
  });

  it("limits the numbers to one project, and refuses a project that does not exist", () => {
    addProject(db, "demo");
    const mine = closed({ created: -100, closed: -10, project: "demo" });
    ask(mine, "plan", -90, -80);
    const other = closed({ created: -50, closed: -5 });
    ask(other, "plan", -40, -20);
    closed({ created: -50, closed: -5, state: "dropped" });
    expect(stats().tasks.map((t) => t.id)).toEqual([mine, other]);
    const s = stats({ project: "demo" });
    expect(s).toMatchObject({ project: "demo", dropped: 0, total: { asks: 1, waitingMs: 10 * MIN } });
    expect(s.tasks.map((t) => `${t.project}#${t.id}`)).toEqual([`demo#${mine}`]);
    expect(() => stats({ project: "nope" })).toThrow(UnknownProjectError);
  });

  it("counts the time a task stood paused as waiting, until the message that resumes it or the close", () => {
    const id = closed({ created: -200, closed: -10 });
    system(id, -150, PAUSED_LINE);
    resume(id, -120); // 30 min paused
    developer(id, -110); // context, not a resume: ends nothing
    system(id, -100, PAUSED_LINE);
    system(id, -95, PAUSED_LINE); // already paused: changes nothing
    resume(id, -90); // 10 min
    system(id, -40, PAUSED_LINE); // never resumed: 30 min, until the close
    const s = stats();
    expect(s.tasks[0]).toMatchObject({ waitingMs: 70 * MIN, agentMs: 120 * MIN, asks: 0 });
    // Pauses are no asks: the asks, kinds and medians do not change.
    expect(s).toMatchObject({ byKind: [], medianWaitMs: null, total: { asks: 0, waitingMs: 70 * MIN } });
  });

  it("does not count a pause while every pull request is approved: it waits to merge", () => {
    const id = closed({ created: -200, closed: -10 });
    system(id, -100, PAUSED_LINE);
    system(id, -80, "Approved acme/widgets#12 at 1a2b3c4");
    system(id, -60, "Approval of acme/widgets#12 withdrawn by you"); // 20 min approved
    resume(id, -50); // 50 min paused, 30 of them waiting
    expect(stats().tasks[0]).toMatchObject({ waitingMs: 30 * MIN });
  });

  it("counts the time a task stood Failed as waiting, until its retry or the close", () => {
    const id = closed({ created: -200, closed: -10 });
    system(id, -150, FAILED_LINE_START + "boom");
    system(id, -130, retriedLine(false)); // 20 min
    system(id, -125, retriedLine(true)); // no failure open: changes nothing
    system(id, -100, FAILED_LINE_START + "boom again");
    system(id, -90, retriedLine(true)); // 10 min
    system(id, -30, FAILED_LINE_START + "and again"); // closed while Failed: 20 min
    expect(stats().tasks[0]).toMatchObject({ waitingMs: 50 * MIN, agentMs: 140 * MIN, asks: 0 });
  });

  it("counts every moment once when asks, pauses and failures overlap", () => {
    const id = closed({ created: -200, closed: -10 });
    ask(id, "question", -150, -100); // 50 min
    system(id, -120, PAUSED_LINE);
    resume(id, -80); // overlaps the question by 20: 20 min more
    system(id, -60, FAILED_LINE_START + "boom");
    system(id, -40, retriedLine(false)); // 20 min
    const s = stats();
    expect(s.tasks[0]).toMatchObject({ waitingMs: 90 * MIN, agentMs: 100 * MIN, asks: 1 });
    const t = s.tasks[0]!;
    expect(t.notStartedMs + t.agentMs + t.waitingMs).toBe(t.leadMs);
    expect(s.byKind).toEqual([{ kind: "question", asks: 1, waitMs: 50 * MIN, medianMs: 50 * MIN }]);
  });

  it("leaves a failure from before the lines were written to the agent", () => {
    const id = closed({ created: -100, closed: -10 });
    system(id, -50, retriedLine(false)); // a retry with no failure line before it
    expect(stats().tasks[0]).toMatchObject({ waitingMs: 0, agentMs: 90 * MIN });
  });

  it("changes nothing in the store", () => {
    const id = closed({ created: -100, closed: -10 });
    ask(id, "plan", -90, -80);
    const before = (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
    const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const written = changes();
    stats();
    expect(changes()).toBe(written);
    expect((db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version).toBe(before);
  });
});

describe("a failure and its retry", () => {
  const lines = (id: number) =>
    db.prepare("SELECT body FROM messages WHERE task_id = ? AND kind = 'system' ORDER BY id").all(id).map((r) => r.body);

  it("each write Switch's line in the task's conversation, a failure that changes nothing none", () => {
    const task = createTask(db, "x", home, "investigator");
    expect(failTask(db, task.id, "not doing")).toBe(false);
    claimNextReadyTask(db);
    expect(failTask(db, task.id, "boom")).toBe(true);
    retryTask(db, task.id);
    claimNextReadyTask(db);
    failTask(db, task.id, "boom again");
    retryTask(db, task.id, { fresh: true });
    expect(lines(task.id)).toEqual([
      `${FAILED_LINE_START}boom`,
      retriedLine(false),
      `${FAILED_LINE_START}boom again`,
      retriedLine(true),
    ]);
    expect(retriedLine(false)).toBe("Retried by you");
    expect(() => retryTask(db, task.id)).toThrow();
    expect(lines(task.id)).toHaveLength(4);
  });
});

describe("when a task first started", () => {
  const startedAt = (id: number) =>
    (db.prepare("SELECT started_at FROM tasks WHERE id = ?").get(id) as { started_at: string | null }).started_at;

  it("is empty until the first claim, set by it, and kept by a retry and a fresh retry", () => {
    const task = createTask(db, "x", home, "investigator");
    expect(startedAt(task.id)).toBeNull();
    const claimed = claimNextReadyTask(db)!;
    expect(startedAt(task.id)).toBe(claimed.stateSince);
    db.prepare("UPDATE tasks SET started_at = '2026-11-01T00:00:00.000Z' WHERE id = ?").run(task.id);
    failTask(db, task.id, "boom");
    retryTask(db, task.id);
    expect(claimNextReadyTask(db)!.retry).toBe(true);
    failTask(db, task.id, "boom");
    retryTask(db, task.id, { fresh: true });
    expect(claimNextReadyTask(db)!.id).toBe(task.id);
    expect(startedAt(task.id)).toBe("2026-11-01T00:00:00.000Z");
  });

  it("is added empty to the tasks of a database from before it (step 20)", () => {
    createTask(db, "old task", home, "investigator");
    claimNextReadyTask(db);
    // Step 21's column is in a trigger: the trigger goes first, and the upgrade drops and creates it again.
    db.exec(`${BEFORE_URGENT} DROP TRIGGER messages_fixed;
      ALTER TABLE messages DROP COLUMN decisions;
      CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind ON messages
      BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END;
      ALTER TABLE tasks DROP COLUMN started_at; DROP TABLE task_dependencies; PRAGMA user_version = 19`);
    db.close();
    db = openDatabase();
    expect((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(56);
    expect(startedAt(1)).toBeNull();
    expect(db.prepare("SELECT state FROM tasks WHERE id = 1").get()).toEqual({ state: "doing" });
  });
});
