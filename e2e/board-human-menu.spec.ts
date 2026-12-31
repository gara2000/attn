import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// A human task's card menu on the board (ADR 0018): the page's actions, not an agent's.

let daemon: Sameboard;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSameboard();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-e2e-dir-")));
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a human card's menu starts the task and puts it back to Ready", async ({ page }) => {
  daemon.sw("task", "create", "--type", "human", "--dir", dir, "--title", "Rotate the key", "x"); // 1, Ready
  await page.goto(daemon.url);
  const card = page.locator("li[data-task='1']");
  const menu = card.locator("[data-menu]");
  const shots = process.env.SAMEBOARD_MENU_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });

  await card.getByRole("button", { name: "Menu of default#1" }).click();
  await expect(menu.getByRole("button")).toHaveText(["Start", "Put back to Backlog", "Close as done", "Drop"]);
  await expect(menu.getByRole("button", { name: "Change model…" })).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, "human-menu-ready.png") });
  await menu.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("region", { name: "Doing" }).locator("li[data-task='1']")).toBeVisible();
  expect(daemon.sw("task", "show", "1")).toContain("doing");

  await card.getByRole("button", { name: "Menu of default#1" }).click();
  await expect(menu.getByRole("button")).toHaveText(["Put back to Ready", "Put back to Backlog", "Close as done", "Drop"]);
  if (shots) await page.screenshot({ path: join(shots, "human-menu-doing.png") });
  await menu.getByRole("button", { name: "Put back to Ready" }).click();
  await expect(page.getByRole("region", { name: "Ready" }).locator("li[data-task='1']")).toBeVisible();
  expect(daemon.sw("task", "show", "1")).toContain("ready");
});

test("a Backlog human card's menu hands the task to an agent with the hand-over form: type and model", async ({ page }) => {
  const id = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Write the script", "Write hello.sh"))![1]!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(daemon.url);
  const card = page.locator(`li[data-task='${id}']`);
  const menu = card.locator("[data-menu]");
  const shots = process.env.SAMEBOARD_MENU_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });

  await card.getByRole("button", { name: `Menu of default#${id}` }).click();
  await expect(menu.getByRole("button", { name: "Change type…" })).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "Hand to an agent…" })).toBeVisible();
  if (shots) await page.screenshot({ path: join(shots, "human-menu-backlog.png") });
  await menu.getByRole("button", { name: "Hand to an agent…" }).click();
  const form = menu.getByRole("form", { name: `Hand default#${id} to an agent` });
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByLabel("Model").fill("haiku");
  if (shots) await page.screenshot({ path: join(shots, "human-menu-hand-over.png") });
  await form.getByRole("button", { name: "Hand over" }).click();
  await expect(form).toHaveCount(0);
  const shown = daemon.sw("task", "show", id);
  expect(shown).toContain("Model: haiku");
  expect(shown).toContain("Handed by you to an investigator agent, on model haiku");
});
