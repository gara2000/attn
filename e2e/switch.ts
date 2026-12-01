import { expect } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { stopProcesses } from "../test/daemons.js";

const ROOT = join(import.meta.dirname, "..");
export const CLI = join(ROOT, "dist", "cli.js");

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A daemon of its own for one spec file, run from dist/ with the fake agent, in a throwaway data directory. */
export interface Switch {
  /** The page's address. */
  url: string;
  /** Runs a `switch` command against this daemon's data and returns what it printed. */
  sw(...args: string[]): string;
  stop(): Promise<void>;
}

/** Start one. `agent` sets the fake agent's variables (FAKE_AGENT_ASK, …). */
export async function startSwitch(agent: Record<string, string> = {}): Promise<Switch> {
  expect(existsSync(join(ROOT, "dist", "web", "index.html")), "run npm run build first").toBe(true);
  const home = realpathSync(mkdtempSync(join(process.env.SWITCH_RUN_HOME!, "switch-e2e-")));
  const work = join(home, "work");
  mkdirSync(work);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SWITCH_HOME: home,
    SWITCH_DAEMONS_DIR: join(home, "daemons"), // never the developer's list of daemons
    SWITCH_PORT: String(await freePort()),
    SWITCH_CLAUDE_BIN: join(ROOT, "test", "fixtures", "fake-agent.mjs"),
    SWITCH_NOTIFY: "off",
    ...agent,
  };
  const daemon: ChildProcess = spawn(process.execPath, [CLI, "daemon"], { cwd: work, env, stdio: "ignore" });
  const stop = async () => {
    if (daemon.pid !== undefined) await stopProcesses([daemon.pid]);
    rmSync(home, { recursive: true, force: true });
  };
  const info = join(home, "daemon.json");
  try {
    await expect.poll(() => existsSync(info), { timeout: 10_000 }).toBe(true);
  } catch (err) {
    await stop(); // the spec has nothing to stop it by
    throw err;
  }
  return {
    url: (JSON.parse(readFileSync(info, "utf8")) as { pageUrl: string }).pageUrl,
    sw(...args) {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    },
    stop,
  };
}
