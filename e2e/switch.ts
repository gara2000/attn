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
  /** Its data directory, where a spec can put the files its fakes read. */
  home: string;
  /** Runs a `switch` command against this daemon's data and returns what it printed. */
  sw(...args: string[]): string;
  /** Stops the daemon and starts it again on the same data and port: what is shown afterwards was stored. */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

/** Start one. `agent` sets the fake agent's variables (FAKE_AGENT_ASK, …), or any other of the daemon's (SWITCH_GH_BIN, a function of its home). */
export async function startSwitch(
  agent: Record<string, string> | ((home: string) => Record<string, string>) = {},
): Promise<Switch> {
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
    ...(typeof agent === "function" ? agent(home) : agent),
  };
  let daemon: ChildProcess;
  const info = join(home, "daemon.json");
  const halt = async () => {
    if (daemon.pid !== undefined) await stopProcesses([daemon.pid]);
  };
  const stop = async () => {
    await halt();
    rmSync(home, { recursive: true, force: true });
  };
  const launch = async () => {
    daemon = spawn(process.execPath, [CLI, "daemon"], { cwd: work, env, stdio: "ignore" });
    try {
      await expect.poll(() => existsSync(info), { timeout: 10_000 }).toBe(true);
    } catch (err) {
      await stop(); // the spec has nothing to stop it by
      throw err;
    }
  };
  await launch();
  return {
    url: (JSON.parse(readFileSync(info, "utf8")) as { pageUrl: string }).pageUrl,
    home,
    sw(...args) {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    },
    async restart() {
      await halt();
      rmSync(info, { force: true }); // a daemon stopped by a signal may leave it; the new one writes its own
      await launch();
    },
    stop,
  };
}

/** A git repository with one commit in `home`, made on first use: a feature task, which opens pull requests, needs one. */
export function gitRepository(home: string): string {
  const repo = join(home, "repo");
  if (!existsSync(repo)) {
    const git = (...args: string[]) => expect(spawnSync("git", args, { encoding: "utf8" }).status).toBe(0);
    git("init", "-q", "-b", "main", repo);
    git("-C", repo, "-c", "user.name=Switch", "-c", "user.email=switch@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
  }
  return repo;
}
