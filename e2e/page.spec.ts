import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "dist", "cli.js");

let home: string;
let work: string;
let env: NodeJS.ProcessEnv;
let daemon: ChildProcess;
let url: string;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function sw(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

test.beforeAll(async () => {
  expect(existsSync(join(ROOT, "dist", "web", "index.html")), "run npm run build first").toBe(true);
  home = realpathSync(mkdtempSync(join(tmpdir(), "switch-e2e-")));
  work = join(home, "work");
  mkdirSync(work);
  env = {
    ...process.env,
    SWITCH_HOME: home,
    SWITCH_PORT: String(await freePort()),
    SWITCH_CLAUDE_BIN: join(ROOT, "test", "fixtures", "fake-agent.mjs"),
    SWITCH_NOTIFY: "off",
  };
  daemon = spawn(process.execPath, [CLI, "daemon"], { cwd: work, env, stdio: "ignore" });
  const info = join(home, "daemon.json");
  await expect.poll(() => existsSync(info), { timeout: 10_000 }).toBe(true);
  url = (JSON.parse(readFileSync(info, "utf8")) as { pageUrl: string }).pageUrl;
});

test.afterAll(async () => {
  if (daemon.exitCode === null) {
    daemon.kill("SIGTERM");
    await new Promise((resolve) => daemon.once("exit", resolve));
  }
  rmSync(home, { recursive: true, force: true });
});

test("the page shows the board and the status, and follows changes made from the CLI without a reload", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));

  // The board is the first screen.
  await page.goto(url);
  await expect(page.getByText("Switch", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Board" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Connected");
  await expect(page.getByText("No open tasks.")).toBeVisible();

  // Marked so a reload would show: it would lose the mark.
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  const kept = () => page.evaluate(() => (window as unknown as { kept?: boolean }).kept);

  // A task created from the CLI appears as a card in its column.
  sw("project", "add", "demo");
  sw("task", "create", "--backlog", "--project", "demo", "Waiting in the backlog");
  const backlog = page.getByRole("region", { name: "Backlog" });
  await expect(backlog.getByRole("listitem")).toHaveCount(1, { timeout: 5_000 });
  await expect(backlog.getByRole("listitem")).toContainText("demo#1");
  await expect(backlog.getByRole("listitem")).toContainText("Waiting in the backlog");
  expect(await kept()).toBe(true);

  // The project chosen is part of the address.
  await page.getByRole("combobox", { name: "Project" }).selectOption("default");
  await expect(page).toHaveURL(`${url}/?project=default`);
  await expect(page.getByText("No open tasks in default.")).toBeVisible();
  await page.getByRole("combobox", { name: "Project" }).selectOption("demo");
  await expect(backlog.getByRole("listitem")).toHaveCount(1);

  // A closed task leaves the board; "Show closed" brings it back under Done.
  sw("task", "close", "1");
  await expect(page.getByText("No open tasks in demo.")).toBeVisible({ timeout: 5_000 });
  // click, not check: the box follows the address, which React Router changes a moment after the click.
  await page.getByRole("checkbox", { name: "Show closed" }).click();
  await expect(page.getByRole("checkbox", { name: "Show closed" })).toBeChecked();
  await expect(page.getByRole("region", { name: "Done" }).getByRole("listitem")).toContainText("demo#1");
  await expect(page).toHaveURL(`${url}/?project=demo&closed=1`);

  // The Status screen is reached from the header, and follows changes too.
  await page.getByRole("link", { name: "Status" }).click();
  await expect(page).toHaveURL(`${url}/status`);
  const version = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf8" }).stdout.trim();
  await expect(page.getByText(version)).toBeVisible();
  await expect(page.getByText("No open tasks.")).toBeVisible();
  sw("task", "create", "--backlog", "Another one");
  await expect(page.getByRole("listitem")).toHaveText("backlog 1", { timeout: 5_000 });
  expect(await kept()).toBe(true);

  // A screen's address can be opened directly.
  await page.goto(`${url}/?project=demo&closed=1`);
  await expect(page.getByRole("region", { name: "Done" }).getByRole("listitem")).toHaveCount(1);
  await page.goto(`${url}/no/such/screen`);
  await expect(page.getByText("No such page.")).toBeVisible();

  // Nothing refused by the content security policy, no script error.
  expect(problems).toEqual([]);
});
