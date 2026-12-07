import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AwakeState } from "./awake.js";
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
  /** How many agents it runs at the same time. Absent in a file written by an older build. */
  maxAgents?: number;
  /** The web page's address, when it is served. */
  pageUrl?: string;
  /** Why the page is not served, e.g. "port 4747 is in use". */
  pageError?: string;
  /** Whether it keeps the Mac awake right now; rewritten when that changes. Absent in a file written by an older build. */
  awake?: AwakeState;
  /** The settings' variables it was started with (`settingVariables`), which replace the user's stored values. Absent in a file written by an older build. */
  variables?: Record<string, string>;
}

export class MaxAgentsError extends Error {
  constructor(source: string, value: string) {
    super(`${source} must be a whole number of 1 or more, not "${value}".`);
    this.name = "MaxAgentsError";
  }
}

/**
 * The limit given with `--max-agents`, or undefined when none is (the variable, the stored
 * `agents.max` and the default then say, as `settingValue` works out). Throws MaxAgentsError
 * for that option, or for `SWITCH_MAX_AGENTS`, when it is not a whole number of 1 or more.
 */
export function maxAgentsFrom(option: string | undefined, env = process.env.SWITCH_MAX_AGENTS): number | undefined {
  const check = (source: string, value: string): number => {
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new MaxAgentsError(source, value);
    return Number(value);
  };
  if (option !== undefined) return check("--max-agents", option);
  if (env !== undefined) check("SWITCH_MAX_AGENTS", env);
  return undefined;
}

/** The port of the web page when nothing says otherwise. */
export const DEFAULT_PAGE_PORT = 4747;

export class PagePortError extends Error {
  constructor(value: string) {
    super(`SWITCH_PORT must be a port number from 0 to 65535 (0: any free port), not "${value}".`);
    this.name = "PagePortError";
  }
}

/**
 * The web page's port: `SWITCH_PORT`, else 4747. 0 takes any free port (the tests
 * use it so they never take the developer's). Throws PagePortError for anything else.
 */
export function pagePortFrom(env = process.env.SWITCH_PORT): number {
  if (env === undefined || env === "") return DEFAULT_PAGE_PORT;
  if (!/^\d{1,5}$/.test(env) || Number(env) > 65535) throw new PagePortError(env);
  return Number(env);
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
  const { pid, version, startedAt, port, maxAgents, pageUrl, pageError, awake, variables } = parsed as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined;
  if (typeof version !== "string" || typeof startedAt !== "string" || typeof port !== "number") {
    return undefined;
  }
  if (!isAlive(pid)) return undefined;
  return {
    pid,
    version,
    startedAt,
    port,
    maxAgents: typeof maxAgents === "number" ? maxAgents : undefined,
    pageUrl: typeof pageUrl === "string" ? pageUrl : undefined,
    pageError: typeof pageError === "string" ? pageError : undefined,
    awake: typeof awake === "object" && awake !== null ? (awake as AwakeState) : undefined,
    variables: stringRecord(variables),
  };
}

/** An object of strings as written in `daemon.json`, or undefined for anything else. */
function stringRecord(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string");
  return Object.fromEntries(entries);
}

/** The settings' variables of the daemon running on this store: none when no daemon runs (or an older one). */
export function daemonVariables(home = switchHome()): Record<string, string> {
  return readDaemonInfo(home)?.variables ?? {};
}
