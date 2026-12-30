import { expect, type Locator } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { stopProcesses } from "../test/daemons.js";

const ROOT = join(import.meta.dirname, "..");
export const CLI = join(ROOT, "dist", "cli.js");

/**
 * The page's key of every daemon started here, written into its home before it starts (a
 * daemon keeps the key it finds). The configuration sends it with every request, as a browser
 * that was given the key does; `key.spec.ts` goes without, the way a browser gets it.
 */
export const E2E_PAGE_KEY = "e2e-page-key-0123456789abcdefghijklmnopqrstuv";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A daemon of its own for one spec file, run from dist/ with the fake agent, in a throwaway data directory. */
export interface Sameboard {
  /** The page's address. */
  url: string;
  /** Its data directory, where a spec can put the files its fakes read. */
  home: string;
  /** Runs a `sameboard` command against this daemon's data and returns what it printed. */
  sw(...args: string[]): string;
  /** Stops the daemon and starts it again on the same data and port: what is shown afterwards was stored. */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

/** Start one. `agent` sets the fake agent's variables (FAKE_AGENT_ASK, …), or any other of the daemon's (SAMEBOARD_GH_BIN, a function of its home). */
export async function startSameboard(
  agent: Record<string, string> | ((home: string) => Record<string, string>) = {},
): Promise<Sameboard> {
  expect(existsSync(join(ROOT, "dist", "web", "index.html")), "run npm run build first").toBe(true);
  const home = realpathSync(mkdtempSync(join(process.env.SAMEBOARD_RUN_HOME!, "sameboard-e2e-")));
  const work = join(home, "work");
  mkdirSync(work);
  writeFileSync(join(home, "page.key"), E2E_PAGE_KEY + "\n", { mode: 0o600 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SAMEBOARD_HOME: home,
    SAMEBOARD_DAEMONS_DIR: join(home, "daemons"), // never the developer's list of daemons
    SAMEBOARD_PORT: String(await freePort()),
    SAMEBOARD_CLAUDE_BIN: join(ROOT, "test", "fixtures", "fake-agent.mjs"),
    SAMEBOARD_TELEGRAM_API: "http://127.0.0.1:0", // never the real Telegram (no flow sets up a phone)
    SAMEBOARD_NOTIFY: "off",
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
      await expect.poll(() => existsSync(info), { timeout: 60_000 }).toBe(true);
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

/** A git repository with one commit in `home`, made on first use: a builder task, which opens pull requests, needs one. */
export function gitRepository(home: string): string {
  const repo = join(home, "repo");
  if (!existsSync(repo)) {
    const git = (...args: string[]) => expect(spawnSync("git", args, { encoding: "utf8" }).status).toBe(0);
    git("init", "-q", "-b", "main", repo);
    git("-C", repo, "-c", "user.name=Sameboard", "-c", "user.email=sameboard@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
  }
  return repo;
}

/**
 * The flows' one way to type into a Markdown box (`web/src/MarkdownField.tsx`, CLAUDE.md): what it holds replaced
 * by `text`, typed key by key as a developer would, each `\n` the Enter key, so that Milkdown formats it as it does
 * for the developer (`# ` makes a heading, `**bold**` bold). Playwright's `fill` puts plain text in, but as one
 * insertion that Milkdown's input rules never see: `# Title` filled stays the text `# Title`.
 */
export async function typeInBox(box: Locator, text: string): Promise<void> {
  await box.click();
  await box.press("ControlOrMeta+a");
  await box.press("Delete");
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    if (i > 0) await box.press("Enter");
    if (line !== "") await box.pressSequentially(line);
  }
}
