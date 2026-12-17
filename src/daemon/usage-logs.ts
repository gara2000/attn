import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { recordTurnUsage } from "../core/index.js";
import { readLog } from "./channel.js";

/** What filling `runs` from the logs did. */
export interface LogFill {
  /** Tasks that got at least one row. */
  tasks: number;
  /** Sessions that got at least one row. */
  sessions: number;
  rows: number;
  /** Logs passed over: of a task not in the store, or with no result line carrying usage. */
  skipped: number;
  /** Lines of the logs that are not JSON. */
  unreadable: number;
  /** Sessions that already had rows, left as they are. */
  alreadyDone: number;
}

/**
 * Give past tasks their usage from `logs/task-<id>.log` (m9 of the Brief of cost-tracking#119):
 * the turns of every session with no row yet are recorded with `recordTurnUsage`, each at the
 * last timestamp read before its result line, else the log file's time. Only reads the logs.
 */
export function fillUsageFromLogs(db: DatabaseSync, logsDir: string): LogFill {
  const fill: LogFill = { tasks: 0, sessions: 0, rows: 0, skipped: 0, unreadable: 0, alreadyDone: 0 };
  if (!existsSync(logsDir)) return fill;
  const known = db.prepare("SELECT 1 FROM tasks WHERE id = ?");
  const hasRows = db.prepare("SELECT 1 FROM runs WHERE session_id = ? LIMIT 1");
  for (const name of readdirSync(logsDir).sort()) {
    const match = /^task-(\d+)\.log$/.exec(name);
    if (match === null) continue;
    const taskId = Number(match[1]);
    const path = join(logsDir, name);
    let text: string;
    let mtime: Date;
    try {
      text = readFileSync(path, "utf8");
      mtime = statSync(path).mtime;
    } catch {
      fill.skipped++;
      continue;
    }
    const { turns, unreadable } = readLog(text);
    fill.unreadable += unreadable;
    if (known.get(taskId) === undefined || turns.length === 0) {
      fill.skipped++;
      continue;
    }
    const done = new Set<string>();
    const filled = new Set<string>();
    let rows = 0;
    for (const turn of turns) {
      if (done.has(turn.sessionId)) continue;
      if (!filled.has(turn.sessionId) && hasRows.get(turn.sessionId) !== undefined) {
        done.add(turn.sessionId);
        fill.alreadyDone++;
        continue;
      }
      const written = recordTurnUsage(db, taskId, turn.sessionId, turn.usage, turn.at ?? mtime);
      if (written > 0) {
        filled.add(turn.sessionId);
        rows += written;
      }
    }
    fill.sessions += filled.size;
    fill.rows += rows;
    if (rows > 0) fill.tasks++;
  }
  return fill;
}
