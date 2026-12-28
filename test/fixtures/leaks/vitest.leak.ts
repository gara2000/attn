import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { startDaemon } from "../../../src/daemon/index.js";
import { runDaemons } from "../../daemons.js";

const CLI = join(import.meta.dirname, "..", "..", "..", "dist", "cli.js");
const LEAK = process.env.LEAK!;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Says to test/daemons.test.ts which run this is and which daemon it must stop. */
const report = (pid: number) => writeFileSync(process.env.LEAK_REPORT!, JSON.stringify({ runDir: process.env.SAMEBOARD_RUN_HOME, pid }));

/** A daemon of `sameboard start`: in the background, in no process group of the run. */
function startInBackground(env: NodeJS.ProcessEnv = {}): void {
  const home = mkdtempSync(join(tmpdir(), "leak-"));
  const r = spawnSync(process.execPath, [CLI, "start"], { env: { ...process.env, SAMEBOARD_HOME: home, ...env }, encoding: "utf8" });
  report(Number(/pid (\d+)/.exec(r.stdout)![1]));
}

async function startInForeground(): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "leak-"));
  const child = spawn(process.execPath, [CLI, "daemon"], { env: { ...process.env, SAMEBOARD_HOME: home }, stdio: "ignore" });
  while (!existsSync(join(home, "daemon.json"))) await sleep(20);
  report(child.pid!);
}

let page = "";
const leaks: Record<string, () => unknown> = {
  throw() {
    startInBackground();
    throw new Error("x");
  },
  async "throw in the foreground"() {
    await startInForeground();
    throw new Error("x");
  },
  async "throw in process"() {
    process.env.SAMEBOARD_HOME = mkdtempSync(join(tmpdir(), "leak-"));
    const started = await startDaemon({ print: () => {} });
    page = (started as { daemon: { pageUrl: string } }).daemon.pageUrl;
    throw new Error("x");
  },
  async timeout() {
    startInBackground();
    await sleep(60_000);
  },
  pass: () => startInBackground(),
  "pass unrecorded": () => startInBackground({ NODE_OPTIONS: "" }),
  crash() {
    startInBackground();
    process.kill(process.pid, "SIGKILL");
  },
  async interrupt() {
    startInBackground();
    await sleep(60_000);
  },
};

it("leaks", () => leaks[LEAK]!(), LEAK === "timeout" ? 5000 : 60_000);

it("finds nothing left by the test before it", async () => {
  if (LEAK === "pass unrecorded") return;
  const left = runDaemons(process.env.SAMEBOARD_RUN_HOME!);
  if (left.length > 0) throw new Error(`left: ${left.join(", ")}`);
  if (page !== "" && (await fetch(page).then(() => true, () => false))) throw new Error("left in process");
  if (existsSync(process.env.LEAK_REPORT!)) {
    const { pid } = JSON.parse(readFileSync(process.env.LEAK_REPORT!, "utf8")) as { pid: number };
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    throw new Error(`left: ${pid}`);
  }
});
