// The list of this user's running daemons, whatever store each one serves: one file
// per daemon in a directory common to the user, written by the daemon and removed
// when it stops. A file left by a daemon that died is recognised and removed by
// whoever reads the list.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isAlive } from "./control.js";
import { env, newOrOld } from "../core/env.js";

/** What a running daemon says about itself to every store's `attn`. */
export interface DaemonEntry {
  pid: number;
  /** When its process started, as the system says (ISO, to the second): with the pid, what tells it from a later process given the same pid. */
  processStartedAt: string;
  /** Its data directory, absolute. */
  store: string;
  version: string;
  /** When the daemon started, as an ISO timestamp (UTC). */
  startedAt: string;
  /** The web page's address, when it is served. */
  pageUrl?: string;
  /** Why the page is not served. */
  pageError?: string;
  /** How many agents it is running. */
  agents: number;
}

/**
 * Where the files are: `ATTN_DAEMONS_DIR` (else `SWITCH_DAEMONS_DIR`), else
 * `.local/state/attn/daemons` in the user's home as the system records it (not `$HOME`),
 * so that every shell agrees, or the existing `.local/state/switch/daemons` of a build
 * from before the rename, used in place when there is no `attn` one.
 */
export function daemonsDir(dir = env("DAEMONS_DIR"), home = userInfo().homedir): string {
  if (dir) return resolve(dir);
  return join(newOrOld(join(home, ".local", "state"), "attn", "switch"), "daemons");
}

/** A process's owner and start time, from `ps`; undefined when there is no such process. Throws when `ps` cannot run. */
export function processIdentity(pid: number): { uid: number; startedAt: string } | undefined {
  let out: string;
  try {
    out = execFileSync("ps", ["-p", String(pid), "-o", "uid=,lstart="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (err) {
    if (typeof (err as { status?: unknown }).status === "number") return undefined;
    throw new Error(`cannot look at running processes: ${(err as Error).message}`);
  }
  const match = /^\s*(\d+)\s+(\S.*\S)\s*$/.exec(out);
  const started = match === null ? NaN : Date.parse(`${match[2]} UTC`);
  return Number.isNaN(started) ? undefined : { uid: Number(match![1]), startedAt: new Date(started).toISOString() };
}

function entryPath(pid: number): string {
  return join(daemonsDir(), `${pid}.json`);
}

/** Write this process's entry, or replace it. A reader never sees half of one. */
export function writeEntry(entry: DaemonEntry): void {
  const dir = daemonsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = entryPath(entry.pid);
  writeFileSync(`${path}.tmp`, JSON.stringify(entry) + "\n", { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export function removeEntry(pid: number): void {
  rmSync(entryPath(pid), { force: true });
}

function parseEntry(pid: number): DaemonEntry | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(entryPath(pid), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const e = parsed as Record<string, unknown>;
  if (e.pid !== pid || typeof e.agents !== "number") return undefined;
  for (const key of ["processStartedAt", "store", "version", "startedAt"]) {
    if (typeof e[key] !== "string") return undefined;
  }
  return parsed as DaemonEntry;
}

// The two readings of one start time can differ by a second on Linux, where `ps`
// computes it from the clock.
const START_TOLERANCE_MS = 2000;

/** Whether the process of an entry is still the one that wrote it, and this user's. */
function isRunning(entry: DaemonEntry): boolean {
  if (!isAlive(entry.pid)) return false;
  const found = processIdentity(entry.pid);
  if (found === undefined || found.uid !== process.getuid?.()) return false;
  return Math.abs(Date.parse(found.startedAt) - Date.parse(entry.processStartedAt)) <= START_TOLERANCE_MS;
}

/** The entry of a running daemon of this user, read and checked now. */
export function readEntry(pid: number): DaemonEntry | undefined {
  const entry = parseEntry(pid);
  return entry !== undefined && isRunning(entry) ? entry : undefined;
}

/** Every running daemon of this user that wrote an entry, oldest first. Removes the files of those that are gone. */
export function listEntries(): DaemonEntry[] {
  const dir = daemonsDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  // A `ps` that cannot see this very process would make every daemon look dead.
  if (processIdentity(process.pid) === undefined) throw new Error("cannot look at running processes: ps does not show them");
  const running: DaemonEntry[] = [];
  for (const name of names) {
    const match = /^([1-9]\d*)\.json(\.tmp)?$/.exec(name);
    if (match === null) continue;
    const pid = Number(match[1]);
    const entry = match[2] === undefined ? parseEntry(pid) : undefined;
    if (entry !== undefined && isRunning(entry)) running.push(entry);
    // A file that says nothing readable is left alone while its process lives.
    else if (entry !== undefined || !isAlive(pid)) rmSync(join(dir, name), { force: true });
  }
  return running.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

// A path with its symbolic links followed, as far as it exists: a deleted store is
// still compared by the place it had.
function realPath(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync(full);
  const parent = dirname(full);
  return parent === full ? full : join(realPath(parent), basename(full));
}

export function sameStore(a: string, b: string): boolean {
  return realPath(a) === realPath(b);
}
