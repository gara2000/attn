import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type TaskState = "ready" | "doing" | "attention" | "done" | "failed";

export interface Task {
  id: number;
  description: string;
  state: TaskState;
  createdAt: string;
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
];

export function switchHome(): string {
  return process.env.SWITCH_HOME || join(homedir(), ".switch");
}

export function openDatabase(): DatabaseSync {
  const home = switchHome();
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(join(home, "switch.db"));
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
}

function toTask(r: TaskRow): Task {
  return { id: r.id, description: r.description, state: r.state, createdAt: r.created_at };
}

export function createTask(db: DatabaseSync, description: string): Task {
  const trimmed = description.trim();
  if (trimmed === "") throw new Error("A task description is required");
  const row = db
    .prepare("INSERT INTO tasks (description) VALUES (?) RETURNING id, description, state, created_at")
    .get(trimmed) as unknown as TaskRow;
  return toTask(row);
}

export function listTasks(db: DatabaseSync): Task[] {
  const rows = db
    .prepare("SELECT id, description, state, created_at FROM tasks ORDER BY id ASC")
    .all() as unknown as TaskRow[];
  return rows.map(toTask);
}
