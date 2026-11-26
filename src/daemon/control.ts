import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { switchHome } from "../core/index.js";

/** What a running daemon says about itself in `daemon.json`, beside `daemon.pid`. */
export interface DaemonInfo {
  pid: number;
  /** The version line, e.g. "switch 0.1.0 (0d2c00e)". */
  version: string;
  /** When it started, as an ISO timestamp (UTC). */
  startedAt: string;
  /** The port of the agent tool endpoint on 127.0.0.1. */
  port: number;
}

export function daemonInfoPath(home = switchHome()): string {
  return join(home, "daemon.json");
}

export function daemonLogPath(home = switchHome()): string {
  return join(home, "daemon.log");
}

/** Whether a process with this pid exists (one owned by another user counts). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function writeDaemonInfo(info: DaemonInfo, home = switchHome()): void {
  writeFileSync(daemonInfoPath(home), JSON.stringify(info) + "\n");
}

export function removeDaemonInfo(home = switchHome()): void {
  rmSync(daemonInfoPath(home), { force: true });
}

/**
 * The running daemon's description, or undefined when there is none: no file,
 * a file that cannot be read, or one whose process is gone.
 */
export function readDaemonInfo(home = switchHome()): DaemonInfo | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(daemonInfoPath(home), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { pid, version, startedAt, port } = parsed as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined;
  if (typeof version !== "string" || typeof startedAt !== "string" || typeof port !== "number") {
    return undefined;
  }
  if (!isAlive(pid)) return undefined;
  return { pid, version, startedAt, port };
}
