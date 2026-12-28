import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDaemons, runProcesses } from "./daemons.js";

// Each test here runs a suite of its own, of one file that leaves a daemon behind (fixtures/leaks), and checks that
// the daemon does not outlive that run.
const ROOT = join(import.meta.dirname, "..");
const VITEST = [join(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", "test/fixtures/leaks/vitest.config.ts"];
const PLAYWRIGHT = [join(ROOT, "node_modules/@playwright/test/cli.js"), "test", "-c", "test/fixtures/leaks/playwright.config.ts"];

let dir: string;
let report: string;
let runner: ChildProcess | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sameboard-leaks-"));
  report = join(dir, "report.json");
});
afterEach(() => {
  if (runner?.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL"); // its guard cleans up after it
  rmSync(dir, { recursive: true, force: true });
});

/** The run as a developer starts it: without what this run put in the environment. */
function run(command: string[], leak: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, LEAK: leak, LEAK_REPORT: report, LEAK_OUTPUT: join(dir, "output"), NO_COLOR: "1" };
  for (const k of Object.keys(env)) if (/^(VITEST|SAMEBOARD_RUN_HOME|SAMEBOARD_TEST_DAEMONS|SAMEBOARD_HOME|NODE_OPTIONS|FORCE_COLOR|GITHUB_)/.test(k)) delete env[k];
  const child = spawn(process.execPath, command, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  runner = child;
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const ended = new Promise<{ code: number | null; out: string }>((resolve) => child.on("exit", (code) => setTimeout(() => resolve({ code, out }), 50)));
  return { child, ended };
}

const reported = () => JSON.parse(readFileSync(report, "utf8")) as { runDir: string; pid?: number };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function expectNothingLeft(): void {
  const { runDir, pid } = reported();
  if (pid !== undefined) expect(isAlive(pid)).toBe(false);
  expect(runDaemons(runDir)).toEqual([]);
  expect(existsSync(runDir)).toBe(false);
}

async function interrupt(command: string[], signal: NodeJS.Signals): Promise<void> {
  const { child, ended } = run(command, "interrupt");
  await until(() => existsSync(report) && /"pid":\d+\}$/.test(readFileSync(report, "utf8")), "the daemon to start");
  expect(runDaemons(reported().runDir)).toEqual([reported().pid]); // its traces show it
  child.kill(signal);
  await ended;
  await until(() => !existsSync(reported().runDir), "the guard to clean up");
  expectNothingLeft();
  expect(runProcesses(reported().runDir)).toEqual([]);
}

describe("the daemons tests start", { timeout: 60_000 }, () => {
  // The fixture's second test fails if the daemon outlived the first one.
  it.each(["throw", "throw in the foreground", "throw in process", "timeout"])("are stopped when the test ends: %s", async (leak) => {
    const { code, out } = await run(VITEST, leak).ended;
    expect(out).toContain("1 failed | 1 passed");
    expect(code).toBe(1);
    if (leak !== "throw in process") expectNothingLeft();
  });

  it("are stopped when the test passes without stopping them", async () => {
    const { code, out } = await run(VITEST, "pass").ended;
    expect(out).toContain("2 passed");
    expect(code).toBe(0);
    expectNothingLeft();
  });

  it("are stopped at the end of the run when the test file crashes", async () => {
    const { code } = await run(VITEST, "crash").ended;
    expect(code).not.toBe(0);
    expectNothingLeft();
  });

  it("fail the run when one is left at its end, although every test passed", async () => {
    const { code, out } = await run(VITEST, "pass unrecorded").ended;
    expect(out).toContain("2 passed");
    expect(out).toContain(`The tests left 1 daemon(s) running (pid ${reported().pid})`);
    expect(code).toBe(1);
    expectNothingLeft();
  });

  // As the daemon of 29 Nov 2026 escaped: one in the background, and the whole run killed, so no hook ever ran.
  it.each(["SIGINT", "SIGTERM", "SIGKILL"] as const)("are stopped when the run is ended by %s", (signal) => interrupt(VITEST, signal));
});

describe("the daemons end-to-end tests start", { timeout: 120_000 }, () => {
  it("are stopped when they do not come up", async () => {
    const { code, out } = await run(PLAYWRIGHT, "never up").ended;
    expect(code).toBe(1);
    expect(out).not.toContain("The tests left"); // stopped by startSameboard, not found at the run's end
    expectNothingLeft();
  });

  it("are stopped when the spec fails", async () => {
    const { code, out } = await run(PLAYWRIGHT, "throw").ended;
    expect(out).toContain("1 failed");
    expect(code).toBe(1);
    expectNothingLeft();
  });

  it("fail the run when one is left at its end, although every test passed", async () => {
    const { code, out } = await run(PLAYWRIGHT, "pass").ended;
    expect(out).toContain("1 passed");
    expect(out).toContain(`The tests left 1 daemon(s) running (pid ${reported().pid})`);
    expect(code).toBe(1);
    expectNothingLeft();
  });

  it.each(["SIGINT", "SIGKILL"] as const)("are stopped when the run is ended by %s", (signal) => interrupt(PLAYWRIGHT, signal));
});

describe("the traces of a run's daemons", () => {
  it("count only for a live daemon that started before its trace was written", () => {
    const runDir = mkdtempSync(join(tmpdir(), "sameboard-traces-"));
    try {
      // This process is no daemon; 2147483646 is no process.
      for (const [name, pid] of [["a", process.pid], ["b", 2147483646]] as const) {
        mkdirSync(join(runDir, "tmp", name), { recursive: true });
        writeFileSync(join(runDir, "tmp", name, "daemon.pid"), `${pid}\n`);
      }
      mkdirSync(join(runDir, "daemons", "2147483646"), { recursive: true });
      expect(runProcesses(runDir)).toEqual([]);
      // A worker's directory written before this process started: its pid has since gone to another.
      mkdirSync(join(runDir, "daemons", String(process.pid)));
      utimesSync(join(runDir, "daemons", String(process.pid)), new Date(0), new Date(0));
      expect(runProcesses(runDir)).toEqual([]);
      utimesSync(join(runDir, "daemons", String(process.pid)), new Date(), new Date());
      expect(runProcesses(runDir)).toEqual([{ pid: process.pid, daemon: false }]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});
