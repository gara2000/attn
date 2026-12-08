// What attn needs on the machine: `attn doctor` prints every check, `attn start` and
// `attn daemon` run the same ones and refuse on a blocking failure (ADR 0011, decision 6).
// The checks run the programs of ATTN_CLAUDE_BIN and ATTN_GH_BIN, so tests use the fakes.
// `gh` is reached only through github.ts and `git` only through git.ts.
import { execFile } from "node:child_process";
import { env } from "../core/env.js";
import { nodeProblem } from "../node-check.js";
import { CHECKED_CLAUDE_VERSION } from "./channel.js";
import { gitVersion } from "./git.js";
import { ghLogin } from "./github.js";

/** How long each check may take; a check that takes longer is a warning, never a block. */
export const CHECK_TIMEOUT_MS = 5_000;

export interface Check {
  name: string;
  /** A "block" stops `attn start`; a "warn" is only said. */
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

/** claude: found, logged in (as `claude auth status` says), and not older than the version attn was checked against. */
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
    checks.push(warn("claude", `${version} is older than ${CHECKED_CLAUDE_VERSION}, the version attn was checked against. Run: claude update`));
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

/** Every check, in the order doctor prints them. */
export async function checkPrerequisites(): Promise<Check[]> {
  const [git, claude, gh] = await Promise.all([checkGit(), checkClaude(), checkGh()]);
  return [checkNode(), git, ...claude, gh];
}

export const line = (c: Check): string => `${c.name}: ${c.text}`;
