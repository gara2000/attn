// The worktree set-up command (`worktree.setup`, decision 10 of the settings design,
// task 160): a command the developer stored for a repository, run by the daemon with
// `sh` at the top of each new worktree, before the agent starts. It runs with the
// daemon's own environment and permissions, outside any confinement: it is the
// developer's text, never an agent's.
import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";

/** How long a set-up command may run before it is killed and its task fails. */
export const SETUP_TIME_LIMIT_MS = 10 * 60_000;

/** How many of its last lines a failure's reason carries, and at most how many characters. */
const LAST_LINES = 5;
const LAST_CHARS = 500;

export type SetupResult =
  | { ok: true }
  | { ok: false; stopped: true }
  | { ok: false; stopped?: false; exit: number | null; signal: string | null; timedOut: boolean; lastLines: string };

export interface SetupOptions {
  /** The top of the worktree: the command's working directory. */
  cwd: string;
  /** The checkout's top directory, given to the command as `SAMEBOARD_CHECKOUT`. */
  checkout: string;
  /** The task's log, which the command's output is appended to. */
  logPath: string;
  timeLimitMs?: number;
  /** Aborted when the daemon stops: the command is killed, and nothing is failed. */
  signal?: AbortSignal;
}

/**
 * Run `command` with `sh -c` in its own process group, its standard output and error
 * appended to the task's log between two lines of sameboard's, and its last lines kept for
 * a failure's reason. A command still running at the time limit, or when `signal`
 * aborts, is killed with its whole group.
 */
export function runSetup(command: string, options: SetupOptions): Promise<SetupResult> {
  const { cwd, checkout, logPath, timeLimitMs = SETUP_TIME_LIMIT_MS, signal } = options;
  const log = openSync(logPath, "a");
  const write = (text: string) => {
    try {
      writeSync(log, text);
    } catch {
      // A log that cannot be written stops nothing.
    }
  };
  write(`sameboard: set-up command: ${command}\n`);
  let tail = "";
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env: { ...process.env, SAMEBOARD_CHECKOUT: checkout },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let timedOut = false;
    let stopped = false;
    const kill = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeLimitMs);
    const onAbort = () => {
      stopped = true;
      kill();
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const take = (chunk: Buffer) => {
      write(chunk.toString());
      tail = (tail + chunk.toString()).slice(-LAST_CHARS * 4);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const done = (result: SetupResult, line: string) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      write(`sameboard: set-up command ${line}\n`);
      closeSync(log);
      resolve(result);
    };
    child.on("error", (err) => {
      done({ ok: false, exit: null, signal: null, timedOut: false, lastLines: err.message }, `could not start: ${err.message}`);
    });
    // A command that leaves a process behind holding its output (`… &`) is not waited
    // for: once sh has exited, its output is read for one more second.
    child.on("exit", () => {
      clearTimeout(timer);
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 1000).unref();
    });
    child.on("close", (exit, sig) => {
      if (stopped) return done({ ok: false, stopped: true }, "stopped with the daemon");
      if (exit === 0 && !timedOut) return done({ ok: true }, "succeeded");
      const how = timedOut ? `ran over ${Math.round(timeLimitMs / 1000)} s and was killed` : exit !== null ? `failed (exit ${exit})` : `killed by ${sig}`;
      done({ ok: false, exit, signal: sig, timedOut, lastLines: lastLines(tail) }, how);
    });
  });
}

/** The last lines of a command's output, at most LAST_LINES and LAST_CHARS, without blank ones at the end. */
export function lastLines(output: string): string {
  const lines = output.replace(/\s+$/, "").split("\n").slice(-LAST_LINES);
  const text = lines.join("\n");
  return text.length > LAST_CHARS ? `…${text.slice(-LAST_CHARS)}` : text;
}
