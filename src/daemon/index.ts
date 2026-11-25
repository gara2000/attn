import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  claimNextReadyTask,
  failDoingTasks,
  failTask,
  openDatabase,
  switchHome,
  type Task,
} from "../core/index.js";

export interface DaemonOptions {
  /** Milliseconds between polls. Default 2000. */
  pollMs?: number;
  /** Where event lines go. Default: standard output. */
  print?: (line: string) => void;
}

export interface Daemon {
  /** Stop polling, kill a running agent (its task fails), remove daemon.pid. */
  stop(): Promise<void>;
}

export type StartResult = { daemon: Daemon } | { alreadyRunning: number };

const KILL_GRACE_MS = 5000;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Write daemon.pid; return the pid of a live daemon instead if there is one.
function claimPidFile(path: string): number | undefined {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
      return undefined;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const pid = Number.parseInt(readFileSync(path, "utf8"), 10);
    if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) return pid;
    rmSync(path, { force: true }); // stale: the process is gone
  }
  throw new Error(`Could not take ${path}`);
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  if (code === 0) return "exited without asking";
  if (code !== null) return `exit code ${code}`;
  return `killed by ${signal}`;
}

export function startDaemon(options: DaemonOptions = {}): StartResult {
  const pollMs = options.pollMs ?? 2000;
  const print = options.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const say = (message: string) => print(`${new Date().toISOString()}  ${message}`);

  const home = switchHome();
  mkdirSync(join(home, "logs"), { recursive: true });
  const pidFile = join(home, "daemon.pid");
  const other = claimPidFile(pidFile);
  if (other !== undefined) return { alreadyRunning: other };

  const db = openDatabase();
  const restarted = failDoingTasks(db, "daemon restarted");
  say(restarted > 0 ? `Started (${restarted} task(s) left in doing marked failed)` : "Started");

  let stopping = false;
  let agent: { task: Task; child: ChildProcess; finished: Promise<void> } | undefined;

  function launch(task: Task): void {
    say(`Task ${task.id}: doing (session ${task.sessionId})`);
    const logFd = openSync(join(home, "logs", `task-${task.id}.log`), "a");
    const args = [
      "-p",
      task.description,
      "--session-id",
      task.sessionId!,
      "--output-format",
      "stream-json",
      "--verbose",
      "--dangerously-skip-permissions",
    ];
    if (process.env.SWITCH_MODEL) args.push("--model", process.env.SWITCH_MODEL);

    const child = spawn(process.env.SWITCH_CLAUDE_BIN || "claude", args, {
      cwd: process.cwd(),
      stdio: ["ignore", logFd, logFd],
    });
    const finished = new Promise<void>((resolve) => {
      let settled = false;
      const end = (reason: string) => {
        if (settled) return;
        settled = true;
        closeSync(logFd);
        if (failTask(db, task.id, stopping ? "daemon stopped" : reason)) {
          say(`Task ${task.id}: failed — ${stopping ? "daemon stopped" : reason}`);
        }
        agent = undefined;
        resolve();
      };
      child.on("error", (err) => end(`could not start: ${err.message}`));
      child.on("exit", (code, signal) => end(describeExit(code, signal)));
    });
    agent = { task, child, finished };
  }

  function tick(): void {
    if (stopping || agent !== undefined) return;
    const task = claimNextReadyTask(db);
    if (task !== undefined) launch(task);
  }

  tick();
  const timer = setInterval(tick, pollMs);

  let stopped: Promise<void> | undefined;
  const daemon: Daemon = {
    stop() {
      stopped ??= (async () => {
        stopping = true;
        clearInterval(timer);
        if (agent !== undefined) {
          const { child, finished } = agent;
          child.kill("SIGTERM");
          const force = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
          await finished;
          clearTimeout(force);
        }
        rmSync(pidFile, { force: true });
        db.close();
        say("Stopped");
      })();
      return stopped;
    },
  };
  return { daemon };
}
