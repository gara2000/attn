// The one place that knows which daemons a run of the tests started, and stops them. Used by vitest
// (global-setup.ts, setup.ts) and by Playwright (e2e/global-setup.ts). daemon-guard.mjs, started by plain node,
// imports this file too: only syntax node can strip, and no import of another file of the repository.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GRACE_MS = 5000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RunProcess {
  pid: number;
  /** Whether it is `cli.js daemon`. */
  daemon: boolean;
}

/** A directory for one run: its daemons are recognised by it. */
export function makeRunDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "switch-run-"))); // macOS: tmpdir is behind a symlink
}

/**
 * The processes of a run, from the process table: those whose environment names the run
 * (SWITCH_RUN_HOME, which everything a run starts inherits) or a store inside its directory.
 */
export function runProcesses(runDir: string): RunProcess[] {
  // "e" adds each process's environment after its command; macOS and Linux agree on this form.
  const ps = spawnSync("ps", ["axeww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (ps.status !== 0) throw new Error(`Could not list the processes: ${ps.error?.message ?? ps.stderr}`);
  const escaped = runDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ours = new RegExp(` SWITCH_(RUN_)?HOME=${escaped}(?=[/ ]|$)`);
  return ps.stdout
    .split("\n")
    .filter((line) => ours.test(line))
    .map((line) => ({ pid: Number.parseInt(line, 10), daemon: /\/cli\.js daemon( |$)/.test(line) }));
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
  delete env.SWITCH_RUN_HOME; // the guard is not one of the run's processes
  delete env.SWITCH_HOME;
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
