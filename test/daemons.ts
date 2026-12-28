// The one place that knows which daemons a run of the tests started, and stops them. Used by vitest
// (global-setup.ts, setup.ts) and by Playwright (e2e/global-setup.ts). daemon-guard.mjs, started by plain node,
// imports this file too: only syntax node can strip, and no import of another file of the repository but
// src/core/processes.ts, which keeps to the same rule.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processInfo } from "../src/core/processes.ts";

const GRACE_MS = 5000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RunProcess {
  pid: number;
  /** Whether it is `cli.js daemon`. */
  daemon: boolean;
}

/** A directory for one run: its daemons are recognised by it. */
export function makeRunDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "sameboard-run-"))); // macOS: tmpdir is behind a symlink
}

// What a run's process left of itself, and when: a vitest worker's directory of records (setup.ts), each daemon's
// record in it (record-daemon.cjs), and the daemon.pid of every store in the run's directory, which a daemon writes
// even when nothing recorded it. A process counts while it lives and started before its trace was written, so a pid
// the system has given to a later process does not.
const START_TOLERANCE_MS = 2000;
const isDaemon = (command: string) => /\/cli\.js daemon( |$)/.test(command);

function traces(runDir: string): { pid: number; written: number; worker: boolean }[] {
  const found: { pid: number; written: number; worker: boolean }[] = [];
  const add = (pid: number, path: string, worker: boolean) => {
    try {
      if (Number.isSafeInteger(pid) && pid > 0) found.push({ pid, written: statSync(path).mtimeMs, worker });
    } catch {
      // Removed meanwhile.
    }
  };
  const list = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return []; // not there, or removed meanwhile
    }
  };
  for (const worker of list(join(runDir, "daemons"))) {
    add(Number(worker.name), join(runDir, "daemons", worker.name), true);
    for (const record of list(join(runDir, "daemons", worker.name))) add(Number(record.name), join(runDir, "daemons", worker.name, record.name), false);
  }
  // The stores are a few levels down at most (home, tmp/<test>/…, sameboard-e2e-…); a repository's insides are not looked at.
  const walk = (dir: string, depth: number) => {
    for (const e of list(dir)) {
      const path = join(dir, e.name);
      if (e.isFile() && e.name === "daemon.pid") {
        try {
          add(Number.parseInt(readFileSync(path, "utf8"), 10), path, false);
        } catch {
          // Removed meanwhile.
        }
      } else if (e.isDirectory() && depth > 0 && !["daemons", ".git", "node_modules"].includes(e.name)) walk(path, depth - 1);
    }
  };
  walk(runDir, 5);
  return found;
}

/** The processes of a run that are still running: its vitest workers and its daemons, each once. */
export function runProcesses(runDir: string): RunProcess[] {
  const seen = new Map<number, RunProcess>();
  for (const { pid, written, worker } of traces(runDir)) {
    if (seen.has(pid) || !signal(pid, 0)) continue;
    const info = processInfo(pid);
    if (info === undefined || Date.parse(info.startedAt) > written + START_TOLERANCE_MS) continue;
    const daemon = isDaemon(info.command);
    if (worker || daemon) seen.set(pid, { pid, daemon });
  }
  return [...seen.values()];
}

export function runDaemons(runDir: string): number[] {
  return runProcesses(runDir)
    .filter((p) => p.daemon)
    .map((p) => p.pid);
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false; // gone
  }
}

/** Stop these processes: SIGTERM, so a daemon stops its agents, then SIGKILL for one that does not go. */
export async function stopProcesses(pids: number[]): Promise<void> {
  for (const name of ["SIGTERM", "SIGKILL"] as const) {
    pids = pids.filter((pid) => signal(pid, name));
    const deadline = Date.now() + GRACE_MS;
    while ((pids = pids.filter((pid) => signal(pid, 0))).length > 0 && Date.now() < deadline) await sleep(20);
  }
}

/** The pids of the daemons recorded in this directory by record-daemon.cjs. */
export function recordedDaemons(records: string): number[] {
  return readdirSync(records).map(Number);
}

/** Stop the recorded daemons, except `keep`, and forget them. A pid that is no longer a daemon of the run is left alone. */
export async function stopRecordedDaemons(runDir: string, records: string, keep: number[] = []): Promise<void> {
  const pids = recordedDaemons(records).filter((pid) => !keep.includes(pid));
  if (pids.some((pid) => signal(pid, 0))) {
    const daemons = runDaemons(runDir);
    await stopProcesses(pids.filter((pid) => daemons.includes(pid)));
  }
  for (const pid of pids) rmSync(join(records, String(pid)), { force: true });
}

/**
 * Begin a run: starts the guard, a process of its own that stops the run's daemons and removes its directory when
 * this process ends, however it ends. Returns the end of the run: it stops any daemon left, removes the directory,
 * and throws if there was one, which fails the run.
 */
export function beginRun(runDir: string): () => Promise<void> {
  mkdirSync(runDir, { recursive: true }); // watch mode begins again after an end
  const env = { ...process.env };
  delete env.SAMEBOARD_RUN_HOME; // the guard is not one of the run's processes
  delete env.SAMEBOARD_HOME;
  // It holds the other end of a pipe from this process, which the system closes when this process ends: no signal,
  // SIGKILL included, prevents that. Detached, so that Ctrl-C does not reach the guard itself.
  const guard = spawn(process.execPath, [join(import.meta.dirname, "daemon-guard.mjs"), runDir], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
    env,
  });
  guard.unref();
  (guard.stdin as unknown as { unref(): void }).unref();
  return async () => {
    const left = runDaemons(runDir);
    await stopProcesses(left);
    rmSync(runDir, { recursive: true, force: true });
    if (left.length > 0) {
      throw new Error(`The tests left ${left.length} daemon(s) running (pid ${left.join(", ")}); stopped now.`);
    }
  };
}
