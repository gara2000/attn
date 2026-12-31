import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Creating a task from the page, in a real browser: the write carries the browser's own proof
// of where it comes from, and the board shows the new task without a reload.

let daemon: Sameboard;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Which colour?" });
  daemon.sw("project", "add", "demo");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-e2e-dir-")));
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a task created in the page appears on the board, and its menu makes it ready", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(`${daemon.url}/?project=demo`);
  await expect(page.getByText("No open tasks in demo.")).toBeVisible();
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));

  // A directory that does not exist is refused, and nothing is created.
  // The form opens in a modal dialog over the board: the board does not move.
  const controls = page.getByLabel("Show closed");
  const before = await controls.boundingBox();
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await expect(page.locator("dialog[data-new-task]")).toBeVisible();
  expect(await page.locator("dialog[data-new-task]").evaluate((d) => d.matches(":modal"))).toBe(true);
  expect(await controls.boundingBox()).toEqual(before);
  await expect(form.getByLabel("Project")).toHaveValue("demo");
  await typeInBox(form.getByRole("textbox", { name: "Description (Markdown)" }), "Ask me a colour, then tell me which I chose");
  await form.getByLabel("Directory").fill(join(dir, "missing"));
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form.getByRole("alert")).toHaveText(`${join(dir, "missing")} does not exist; a task's directory must be an existing directory.`);
  expect(daemon.sw("task", "list", "--all")).not.toContain("demo#");

  await form.getByLabel("Directory").fill(dir);
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByLabel("Backlog").check();
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form).toHaveCount(0);
  const backlog = page.getByRole("region", { name: "Backlog" });
  await expect(backlog.getByText("demo#1")).toBeVisible();
  expect(daemon.sw("task", "list")).toContain("demo#1  backlog");

  // The next form suggests the directory just used.
  await page.getByRole("button", { name: "New task" }).click();
  await expect(form.locator("datalist option")).toHaveAttribute("value", dir);
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);

  await page.getByRole("button", { name: "Menu of demo#1" }).click();
  await page.getByRole("button", { name: "Make ready" }).click();
  await expect(backlog.getByText("demo#1")).toHaveCount(0);
  // The agent starts and asks: the task ends in Attention.
  await expect(page.getByRole("region", { name: "Attention" }).getByText("demo#1")).toBeVisible({ timeout: 30_000 });
  expect(daemon.sw("task", "list")).toContain("demo#1  attention");
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  // The one refusal, the missing directory, is the browser's only complaint.
  expect(problems).toEqual(["Failed to load resource: the server responded with a status of 400 (Bad Request)"]);
});
