import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  claimNextReadyTask,
  failDoingTasks,
  failTask,
  isDirectory,
  openDatabase,
  switchHome,
  type ClaimedTask,
} from "../core/index.js";
import { startToolEndpoint, type ToolEndpoint } from "./endpoint.js";
import { AGENT_INSTRUCTIONS, RETRY_PROMPT, resumePrompt } from "./instructions.js";

export interface DaemonOptions {
  /** Milliseconds between polls. Default 2000. */
  pollMs?: number;
  /** Where event lines go. Default: standard output. */
  print?: (line: string) => void;
  /** The version line to print when starting, e.g. "switch 0.1.0 (0d2c00e)". Default "switch". */
  version?: string;
}

export interface Daemon {
  /** The port of the agent tool endpoint on 127.0.0.1. */
  port: number;
  /** Stop polling, kill a running agent (its task fails unless it asked), remove daemon.pid. */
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

export async function startDaemon(options: DaemonOptions = {}): Promise<StartResult> {
  const pollMs = options.pollMs ?? 2000;
  const print = options.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const say = (message: string) => print(`${new Date().toISOString()}  ${message}`);

  const home = switchHome();
  mkdirSync(join(home, "logs"), { recursive: true });
  mkdirSync(join(home, "runs"), { recursive: true });
  const pidFile = join(home, "daemon.pid");
  const other = claimPidFile(pidFile);
  if (other !== undefined) return { alreadyRunning: other };

  let db: ReturnType<typeof openDatabase>;
  try {
    db = openDatabase();
  } catch (err) {
    rmSync(pidFile, { force: true });
    throw err;
  }
  let endpoint: ToolEndpoint;
  try {
    // Said when the ask is recorded, not when the run ends: the developer may
    // answer before the agent exits, and the ask is no longer open by then.
    endpoint = await startToolEndpoint(db, {
      onAsk: (ask) => say(`Task ${ask.taskId}: waiting for the developer (ask ${ask.id})`),
    });
  } catch (err) {
    db.close();
    rmSync(pidFile, { force: true });
    throw err;
  }
  const restarted = failDoingTasks(db, "daemon restarted");
  const left = restarted > 0 ? `, ${restarted} task(s) left in doing marked failed` : "";
  say(`${options.version ?? "switch"} started (tool endpoint on port ${endpoint.port}${left})`);

  let stopping = false;
  let agent: { task: ClaimedTask; child: ChildProcess; finished: Promise<void> } | undefined;

  function launch(task: ClaimedTask): void {
    const { resume, retry } = task;
    // Tasks created before directories were recorded run where the daemon runs.
    const cwd = task.dir ?? process.cwd();
    const how =
      resume !== undefined
        ? `resumed with the answer to ask ${resume.askId}`
        : retry
          ? "retry, session resumed"
          : `session ${task.sessionId}`;
    say(`Task ${task.id}: doing (${how}) in ${cwd}`);
    if (!isDirectory(cwd)) {
      const reason = `working directory not found: ${cwd}`;
      if (failTask(db, task.id, reason)) say(`Task ${task.id}: failed — ${reason}`);
      return;
    }
    const logFd = openSync(join(home, "logs", `task-${task.id}.log`), "a");
    const token = endpoint.issueToken(task.id);
    const mcpConfig = join(home, "runs", `task-${task.id}.mcp.json`);
    const url = `http://127.0.0.1:${endpoint.port}/mcp`;
    writeFileSync(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          switch: { type: "http", url, headers: { Authorization: `Bearer ${token}` } },
        },
      }),
      { mode: 0o600 },
    );
    // The prompt stays right after -p: --mcp-config takes a list and would swallow it.
    // A resumed or retried run continues the existing session: Claude Code refuses
    // --session-id for it.
    const args =
      resume !== undefined
        ? ["-p", resumePrompt(resume.question, resume.answer), "--resume", task.sessionId!]
        : retry
          ? ["-p", RETRY_PROMPT, "--resume", task.sessionId!]
          : ["-p", task.description, "--session-id", task.sessionId!];
    args.push(
      "--output-format",
      "stream-json",
      "--verbose",
      "--dangerously-skip-permissions",
    );
    if (process.env.SWITCH_MODEL) args.push("--model", process.env.SWITCH_MODEL);
    args.push("--append-system-prompt", AGENT_INSTRUCTIONS, "--mcp-config", mcpConfig);

    const child = spawn(process.env.SWITCH_CLAUDE_BIN || "claude", args, {
      cwd,
      stdio: ["ignore", logFd, logFd],
    });
    const finished = new Promise<void>((resolve) => {
      let settled = false;
      const end = (reason: string) => {
        if (settled) return;
        settled = true;
        endpoint.revokeToken(token);
        rmSync(mcpConfig, { force: true });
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
    port: endpoint.port,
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
        await endpoint.close();
        rmSync(pidFile, { force: true });
        db.close();
        say("Stopped");
      })();
      return stopped;
    },
  };
  return { daemon };
}
