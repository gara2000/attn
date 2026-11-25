import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type TaskState = "ready" | "doing" | "attention" | "done" | "failed";

export interface Task {
  id: number;
  description: string;
  state: TaskState;
  createdAt: string;
  sessionId: string | null;
  failureReason: string | null;
}

// Ordered schema steps. PRAGMA user_version records how many have been applied.
const MIGRATIONS: string[] = [
  `CREATE TABLE tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL CHECK (length(trim(description)) > 0),
    state       TEXT NOT NULL DEFAULT 'ready'
                CHECK (state IN ('ready','doing','attention','done','failed')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `ALTER TABLE tasks ADD COLUMN session_id TEXT;
   ALTER TABLE tasks ADD COLUMN failure_reason TEXT`,
  `CREATE TABLE asks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id),
    question    TEXT NOT NULL CHECK (length(trim(question)) > 0),
    answer      TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    answered_at TEXT
  );
  CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL`,
];

export function switchHome(): string {
  return process.env.SWITCH_HOME || join(homedir(), ".switch");
}

export function openDatabase(): DatabaseSync {
  const home = switchHome();
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(join(home, "switch.db"), { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (row.user_version >= MIGRATIONS.length) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Re-read inside the write lock: another process may have migrated meanwhile.
    const current = (db.prepare("PRAGMA user_version").get() as { user_version: number })
      .user_version;
    for (let i = current; i < MIGRATIONS.length; i++) {
      db.exec(MIGRATIONS[i]!);
    }
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

interface TaskRow {
  id: number;
  description: string;
  state: TaskState;
  created_at: string;
  session_id: string | null;
  failure_reason: string | null;
}

const COLUMNS = "id, description, state, created_at, session_id, failure_reason";

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    description: r.description,
    state: r.state,
    createdAt: r.created_at,
    sessionId: r.session_id,
    failureReason: r.failure_reason,
  };
}

export function createTask(db: DatabaseSync, description: string): Task {
  const trimmed = description.trim();
  if (trimmed === "") throw new Error("A task description is required");
  const row = db
    .prepare(`INSERT INTO tasks (description) VALUES (?) RETURNING ${COLUMNS}`)
    .get(trimmed) as unknown as TaskRow;
  return toTask(row);
}

export function listTasks(db: DatabaseSync): Task[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM tasks ORDER BY id ASC`)
    .all() as unknown as TaskRow[];
  return rows.map(toTask);
}

// Take the oldest Ready task, set it Doing with a new session id, and return it.
export function claimNextReadyTask(db: DatabaseSync): Task | undefined {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        `UPDATE tasks SET state = 'doing', session_id = ?
         WHERE id = (SELECT id FROM tasks WHERE state = 'ready' ORDER BY id ASC LIMIT 1)
         RETURNING ${COLUMNS}`,
      )
      .get(randomUUID()) as unknown as TaskRow | undefined;
    db.exec("COMMIT");
    return row === undefined ? undefined : toTask(row);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Fail a task only if it is Doing. Returns whether anything changed.
export function failTask(db: DatabaseSync, id: number, reason: string): boolean {
  const r = db
    .prepare("UPDATE tasks SET state = 'failed', failure_reason = ? WHERE id = ? AND state = 'doing'")
    .run(reason, id);
  return Number(r.changes) > 0;
}

// Fail every Doing task. Returns how many were changed.
export function failDoingTasks(db: DatabaseSync, reason: string): number {
  const r = db
    .prepare("UPDATE tasks SET state = 'failed', failure_reason = ? WHERE state = 'doing'")
    .run(reason);
  return Number(r.changes);
}

export interface Ask {
  id: number;
  taskId: number;
  question: string;
  createdAt: string;
}

export interface OpenAsk extends Ask {
  taskDescription: string;
}

export class EmptyQuestionError extends Error {
  constructor() {
    super("The question is empty. Write what you need from the developer.");
    this.name = "EmptyQuestionError";
  }
}

export class TaskNotDoingError extends Error {
  constructor(taskId: number, state: string | undefined) {
    super(
      state === undefined
        ? `Task ${taskId} does not exist.`
        : `Task ${taskId} is ${state}, not doing, so it cannot ask the developer.`,
    );
    this.name = "TaskNotDoingError";
  }
}

export class AskAlreadyOpenError extends Error {
  constructor(taskId: number) {
    super(
      `Task ${taskId} already has a question waiting for the developer. Only one can be open at a time. End your turn now.`,
    );
    this.name = "AskAlreadyOpenError";
  }
}

interface AskRow {
  id: number;
  task_id: number;
  question: string;
  created_at: string;
}

function toAsk(r: AskRow): Ask {
  return { id: r.id, taskId: r.task_id, question: r.question, createdAt: r.created_at };
}

// Record a question for the developer and set the task to Attention, together or not at all.
export function askDeveloper(db: DatabaseSync, taskId: number, question: string): Ask {
  if (question.trim() === "") throw new EmptyQuestionError();
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state FROM tasks WHERE id = ?").get(taskId) as
      | { state: TaskState }
      | undefined;
    // The open ask first: a task that has just asked is in attention, and the
    // agent should hear that it already asked rather than that its task moved.
    if (openAskFor(db, taskId) !== undefined) throw new AskAlreadyOpenError(taskId);
    if (task?.state !== "doing") throw new TaskNotDoingError(taskId, task?.state);
    let row: AskRow;
    try {
      row = db
        .prepare(
          "INSERT INTO asks (task_id, question) VALUES (?, ?) RETURNING id, task_id, question, created_at",
        )
        .get(taskId, question.trim()) as unknown as AskRow;
    } catch (err) {
      if (/UNIQUE constraint failed/.test((err as Error).message)) {
        throw new AskAlreadyOpenError(taskId);
      }
      throw err;
    }
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(taskId);
    db.exec("COMMIT");
    return toAsk(row);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// The task's open ask, if it has one.
export function openAskFor(db: DatabaseSync, taskId: number): Ask | undefined {
  const row = db
    .prepare(
      "SELECT id, task_id, question, created_at FROM asks WHERE task_id = ? AND answer IS NULL",
    )
    .get(taskId) as unknown as AskRow | undefined;
  return row === undefined ? undefined : toAsk(row);
}

// Every open ask, oldest first, with its task's description.
export function listOpenAsks(db: DatabaseSync): OpenAsk[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.task_id, a.question, a.created_at, t.description
       FROM asks a JOIN tasks t ON t.id = a.task_id
       WHERE a.answer IS NULL ORDER BY a.id ASC`,
    )
    .all() as unknown as (AskRow & { description: string })[];
  return rows.map((r) => ({ ...toAsk(r), taskDescription: r.description }));
}
