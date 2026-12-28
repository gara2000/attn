// The paths sameboard had while it was called attn, still used in place where they exist
// (`newOrOld` in env.ts), and `sameboard move-store`, which moves them to the new names.
import { DatabaseSync } from "node:sqlite";
import { existsSync, renameSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { env } from "./env.js";
import { sameboardHome, databasePath, runningDaemon } from "./index.js";

/** An old path in use, and the new one `sameboard move-store` moves it to. */
export interface OldPath {
  from: string;
  to: string;
}

export interface OldPaths {
  home?: OldPath;
  database?: OldPath;
  daemons?: OldPath;
}

export interface Places {
  vars?: NodeJS.ProcessEnv;
  /** Where `~/.sameboard` (else `~/.attn`) is looked for. */
  userHome?: string;
  /** Where `.local/state/sameboard` (else `attn`) is looked for: the user's home as the system records it, as `daemonsDir` does. */
  stateHome?: string;
}

/** Which of the old names this shell's sameboard uses: none on a new machine or once moved. Decided from the paths alone. */
export function oldPaths({ vars = process.env, userHome = homedir(), stateHome = userInfo().homedir }: Places = {}): OldPaths {
  const found: OldPaths = {};
  const home = sameboardHome(vars, userHome);
  const newHome = env("HOME", vars) ? home : join(userHome, ".sameboard");
  if (home !== newHome) found.home = { from: home, to: newHome };
  if (databasePath(home) === join(home, "attn.db")) found.database = { from: join(home, "attn.db"), to: join(newHome, "sameboard.db") };
  if (!env("DAEMONS_DIR", vars)) {
    const state = join(stateHome, ".local", "state");
    if (!existsSync(join(state, "sameboard")) && existsSync(join(state, "attn"))) found.daemons = { from: join(state, "attn"), to: join(state, "sameboard") };
  }
  return found;
}

/** The lines `sameboard status` adds while an old path is in use; none otherwise. */
export function oldPathsWarning(paths: OldPaths): string {
  const used = [paths.home, paths.database, paths.daemons].filter((p): p is OldPath => p !== undefined);
  if (used.length === 0) return "";
  return (
    `Warning: sameboard still uses paths from when it was called attn: ${used.map((p) => p.from).join(", ")}.\n` +
    "Move them: sameboard stop, then sameboard move-store.\n"
  );
}

/** `sameboard move-store` refused: nothing was moved. */
export class MoveStoreRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoveStoreRefusedError";
  }
}

const inside = (dir: string, path: string): boolean => {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** The tasks whose worktree, recorded in the store, is inside `dir`. Read only: nothing is written or upgraded. */
function worktreesInside(database: string, dir: string): { id: number; state: string; worktree: string }[] {
  if (!existsSync(database)) return [];
  const db = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
  try {
    const rows = db.prepare("SELECT id, state, worktree FROM tasks WHERE worktree IS NOT NULL ORDER BY id").all() as {
      id: number;
      state: string;
      worktree: string;
    }[];
    return rows.filter((r) => inside(dir, r.worktree));
  } catch (err) {
    if (/no such table/.test((err as Error).message)) return [];
    throw err;
  } finally {
    db.close();
  }
}

/**
 * Moves the old paths in use to their new names: the home, the database (with its
 * `-wal` and `-shm`), the list of daemons. Refused, with nothing moved, while a daemon
 * runs on the store or while a task has a worktree in the home being moved (git and
 * Claude Code's sessions record its absolute path). The moved home keeps no
 * `daemon.json` or `daemon.pid`: they were a stopped daemon's. Returns what was moved.
 */
export function moveStore(places: Places = {}): OldPath[] {
  const paths = oldPaths(places);
  if (paths.home === undefined && paths.database === undefined && paths.daemons === undefined) return [];
  const home = sameboardHome(places.vars ?? process.env, places.userHome ?? homedir());
  const running = runningDaemon(home);
  if (running !== undefined) {
    throw new MoveStoreRefusedError(`A daemon runs on ${home} (pid ${running.pid}): nothing was moved. Stop it first: sameboard stop`);
  }
  if (paths.home !== undefined) {
    const open = worktreesInside(databasePath(home), home);
    if (open.length > 0) {
      const closed = (t: { state: string }) => t.state === "done" || t.state === "dropped";
      throw new MoveStoreRefusedError(
        `Nothing was moved: ${open.length === 1 ? "a task has a worktree" : `${open.length} tasks have worktrees`} in ${home}, which git and their agents' sessions know by that path.\n` +
          open.map((t) => `  task ${t.id} (${t.state}): ${t.worktree}\n`).join("") +
          (open.some((t) => !closed(t)) ? "An open task: finish or close it (sameboard task close <task-id>).\n" : "") +
          (open.some(closed)
            ? "A closed task: start the daemon once (sameboard start, then sameboard stop), which removes the worktrees of closed tasks.\n" +
              "  One it keeps has uncommitted changes: remove it in its repository with git worktree remove --force <path>, then start the daemon once more.\n"
            : "") +
          "Then run sameboard move-store again.",
      );
    }
  }
  const moved: OldPath[] = [];
  let current = home;
  if (paths.home !== undefined) {
    renameSync(paths.home.from, paths.home.to);
    current = paths.home.to;
    moved.push(paths.home);
  }
  for (const stale of ["daemon.json", "daemon.pid"]) rmSync(join(current, stale), { force: true });
  if (paths.database !== undefined) {
    for (const suffix of ["", "-wal", "-shm"]) {
      const from = join(current, `attn.db${suffix}`);
      if (existsSync(from)) renameSync(from, join(current, `sameboard.db${suffix}`));
    }
    moved.push(paths.database);
  }
  if (paths.daemons !== undefined) {
    renameSync(paths.daemons.from, paths.daemons.to);
    moved.push(paths.daemons);
  }
  return moved;
}
