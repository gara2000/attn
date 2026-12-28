// What sameboard needs on the machine: `sameboard doctor` prints every check, `sameboard start` and
// `sameboard daemon` run the same ones and refuse on a blocking failure (ADR 0011, decision 6).
// The checks run the programs of SAMEBOARD_CLAUDE_BIN and SAMEBOARD_GH_BIN, so tests use the fakes.
// `gh` is reached only through github.ts and `git` only through git.ts.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { sameboardHome, databasePath, openDatabase } from "../core/index.js";
import { settingValue } from "../core/settings.js";
import { sshRemote } from "./confinement.js";
import { CONFINEMENT_OK, PERMISSIONS_FULL_WARNING, SSH_NO_AGENT_WARNING, confinementBwrapFailed, confinementMissing, confinementUnsupported } from "./messages.js";
import { env } from "../core/env.js";
import { nodeProblem } from "../node-check.js";
import { CHECKED_CLAUDE_VERSION } from "./channel.js";
import { gitVersion, originUrl, repositoryOf } from "./git.js";
import { ghLogin } from "./github.js";

/** How long each check may take; a check that takes longer is a warning, never a block. */
export const CHECK_TIMEOUT_MS = 5_000;

export interface Check {
  name: string;
  /** A "block" stops `sameboard start`; a "warn" is only said. */
  level: "ok" | "warn" | "block";
  /** The line, without the name: what is the case, and what to run. */
  text: string;
}

const ok = (name: string, text = "OK"): Check => ({ name, level: "ok", text });
const warn = (name: string, text: string): Check => ({ name, level: "warn", text });
const block = (name: string, text: string): Check => ({ name, level: "block", text });

export function checkNode(version = process.versions.node): Check {
  const problem = nodeProblem(version);
  return problem === undefined ? ok("node", `OK (${version})`) : block("node", problem);
}

export async function checkGit(): Promise<Check> {
  try {
    const version = await gitVersion(CHECK_TIMEOUT_MS);
    return version === undefined ? block("git", "not found. On macOS: xcode-select --install") : ok("git", `OK (${version.replace(/^git version /, "")})`);
  } catch (err) {
    return warn("git", `could not be checked: ${(err as Error).message}`);
  }
}

interface Ran {
  code: "ENOENT" | "timeout" | "failed" | "ok";
  stdout: string;
}

function run(program: string, args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(program, args, { timeout: CHECK_TIMEOUT_MS, env: process.env }, (err, stdout) => {
      if (!err) return resolve({ code: "ok", stdout });
      const e = err as NodeJS.ErrnoException & { killed?: boolean; stdout?: string };
      if (e.code === "ENOENT") return resolve({ code: "ENOENT", stdout: "" });
      resolve({ code: e.killed ? "timeout" : "failed", stdout: stdout || e.stdout || "" });
    });
  });
}

/** True when dotted version `a` is older than `b`. */
export function olderThan(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

/** claude: found, logged in (as `claude auth status` says), and not older than the version sameboard was checked against. */
export async function checkClaude(): Promise<Check[]> {
  const program = env("CLAUDE_BIN") || "claude";
  const found = await run(program, ["--version"]);
  if (found.code === "ENOENT") {
    return [block("claude", `not found (${program}). Install Claude Code: https://docs.claude.com/en/docs/claude-code, then run: claude auth login`)];
  }
  if (found.code === "timeout") return [warn("claude", "did not answer in time, so it was not checked")];
  const version = /\d+\.\d+\.\d+/.exec(found.stdout)?.[0];
  const checks: Check[] = [];
  const status = await run(program, ["auth", "status"]);
  let loggedIn: boolean | undefined;
  try {
    const said = JSON.parse(status.stdout) as { loggedIn?: unknown };
    if (typeof said.loggedIn === "boolean") loggedIn = said.loggedIn;
  } catch {
    // not JSON: unknown below
  }
  const label = version === undefined ? "" : ` (${version})`;
  if (loggedIn === false) {
    checks.push(block("claude", `not logged in. Run: claude auth login`));
  } else if (loggedIn === undefined) {
    checks.push(warn("claude", status.code === "timeout" ? "did not answer in time, so its login was not checked" : "its login could not be read from `claude auth status`"));
  } else {
    checks.push(ok("claude", `OK${label}, logged in`));
  }
  if (version !== undefined && olderThan(version, CHECKED_CLAUDE_VERSION)) {
    checks.push(warn("claude", `${version} is older than ${CHECKED_CLAUDE_VERSION}, the version sameboard was checked against. Run: claude update`));
  }
  return checks;
}

export async function checkGh(): Promise<Check> {
  const off = "Pull request features are off";
  try {
    const login = await ghLogin(CHECK_TIMEOUT_MS);
    if (login === "missing") return warn("gh", `not found. ${off}: install it (https://cli.github.com), then run: gh auth login`);
    if (login === "logged-out") return warn("gh", `not logged in. ${off}: run: gh auth login`);
    return ok("gh");
  } catch {
    return warn("gh", "did not answer in time, so it was not checked");
  }
}

/** The trivial run that shows whether bwrap can create the namespaces Claude Code's sandbox uses (task 368). */
export const BWRAP_TRIAL = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-all", "true"];

/** Whether Claude Code's sandbox can start: macOS has it built in; Linux needs `bwrap` and `socat` on the PATH, and bwrap able to start its namespaces. A warning, never a block: a confined task fails closed by itself. */
export async function checkConfinement(platform: string = process.platform, path: string = process.env.PATH ?? ""): Promise<Check> {
  if (platform === "darwin") return ok("confinement", CONFINEMENT_OK);
  if (platform !== "linux") return warn("confinement", confinementUnsupported(platform));
  const where = (program: string): string | undefined =>
    path
      .split(delimiter)
      .filter((dir) => dir !== "")
      .map((dir) => join(dir, program))
      .find((file) => existsSync(file));
  const missing = ["bwrap", "socat"].filter((p) => where(p) === undefined);
  if (missing.length > 0) return warn("confinement", confinementMissing(missing.map((m) => (m === "bwrap" ? "bubblewrap (bwrap)" : m))));
  const tried = await tryBwrap(where("bwrap")!);
  if (tried === "ok") return ok("confinement", CONFINEMENT_OK);
  if (tried === "timeout") return warn("confinement", "bwrap did not answer in time, so whether it can start was not checked");
  return warn("confinement", confinementBwrapFailed(tried.message));
}

function tryBwrap(bwrap: string): Promise<"ok" | "timeout" | { message: string }> {
  return new Promise((resolve) => {
    execFile(bwrap, BWRAP_TRIAL, { timeout: CHECK_TIMEOUT_MS, env: process.env }, (err, _stdout, stderr) => {
      if (!err) return resolve("ok");
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.killed) return resolve("timeout");
      const lines = String(stderr).trim().split("\n").filter((l) => l.trim() !== "");
      resolve({ message: lines.slice(-3).join(" ") || e.message });
    });
  });
}

/** A warning when the user level is full permissions; reads a store only when one exists, and opens nothing otherwise. */
export function checkPermissions(): Check | undefined {
  if (!existsSync(databasePath(sameboardHome()))) return undefined;
  try {
    const db = openDatabase();
    try {
      return settingValue(db, "permissions", { level: "user" }).value === "full" ? warn("permissions", PERMISSIONS_FULL_WARNING) : undefined;
    } finally {
      db.close();
    }
  } catch {
    return undefined; // a store this build cannot open is said by the commands that use it
  }
}

/** A warning when the repository at `dir` has an SSH remote and no SSH agent runs (ADR 0013, decision 19). */
export async function checkSsh(dir: string, sshAuthSock: string | undefined): Promise<Check | undefined> {
  if (sshAuthSock) return undefined;
  const repository = await repositoryOf(dir);
  if (repository === undefined) return undefined;
  const url = await originUrl(repository.root);
  return url !== undefined && sshRemote(url) !== undefined ? warn("ssh", SSH_NO_AGENT_WARNING) : undefined;
}

/** Every check, in the order doctor prints them. */
export async function checkPrerequisites(dir: string = process.cwd()): Promise<Check[]> {
  const [git, claude, gh, ssh, confinement] = await Promise.all([checkGit(), checkClaude(), checkGh(), checkSsh(dir, process.env.SSH_AUTH_SOCK), checkConfinement()]);
  return [checkNode(), git, ...claude, gh, confinement, ...[checkPermissions(), ssh].filter((c): c is Check => c !== undefined)];
}

export const line = (c: Check): string => `${c.name}: ${c.text}`;
