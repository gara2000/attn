import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAttn, type Attn } from "./attn.js";

// A human task's card menu on the board (ADR 0018): the page's actions, not an agent's.

let daemon: Attn;
let dir: string;

test.beforeAll(async () => {
  daemon = await startAttn();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "attn-e2e-dir-")));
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
  const shots = process.env.ATTN_MENU_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });

  await card.getByRole("button", { name: "Menu of default#1" }).click();
  await expect(menu.getByRole("button")).toHaveText(["Start", "Close as done", "Drop"]);
  await expect(menu.getByRole("button", { name: "Change model…" })).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, "human-menu-ready.png") });
  await menu.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("region", { name: "Doing" }).locator("li[data-task='1']")).toBeVisible();
  expect(daemon.sw("task", "show", "1")).toContain("doing");

  await card.getByRole("button", { name: "Menu of default#1" }).click();
  await expect(menu.getByRole("button")).toHaveText(["Put back to Ready", "Close as done", "Drop"]);
  if (shots) await page.screenshot({ path: join(shots, "human-menu-doing.png") });
  await menu.getByRole("button", { name: "Put back to Ready" }).click();
  await expect(page.getByRole("region", { name: "Ready" }).locator("li[data-task='1']")).toBeVisible();
  expect(daemon.sw("task", "show", "1")).toContain("ready");
});
