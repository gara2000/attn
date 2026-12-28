import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Human tasks on the board (ADR 0018, slice D): the mark, Needs you for one an agent waits for, Mine / Agents / All.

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

const ids = (region: import("@playwright/test").Locator) => region.locator("li[data-task]");

test("a human task an agent waits for is under Needs you; Mine / Agents / All filter the board with the other filters", async ({ page }) => {
  daemon.sw("task", "create", "--type", "human", "--dir", dir, "--title", "Rotate the key", "x"); // 1, Ready
  daemon.sw("task", "create", "--type", "investigator", "--dir", dir, "--depends-on", "1", "--title", "After", "y"); // 2, Ready and held
  daemon.sw("task", "create", "--type", "human", "--dir", dir, "--title", "Write the story", "z"); // 3
  daemon.sw("task", "start", "3");
  daemon.sw("task", "create", "--backlog", "--type", "investigator", "--dir", dir, "--title", "Later", "w"); // 4
  daemon.sw("task", "create", "--backlog", "--type", "human", "--dir", dir, "--priority", "high", "--title", "Old chore", "v"); // 5
  daemon.sw("task", "close", "5");

  await page.goto(daemon.url);
  const needs = page.getByRole("region", { name: "Needs you" });
  const waited = needs.getByRole("region", { name: "Agents wait for you" });
  await expect(ids(waited)).toHaveCount(1);
  await expect(waited.locator("li[data-task='1'] [data-field=waited-for-by]")).toHaveText("waited for by default#2");
  await expect(needs.getByRole("heading", { level: 2 })).toContainText("Needs you1");
  // Not in its lane, and the agent's task stays Ready, held.
  await expect(page.getByRole("region", { name: "Ready" }).locator("li[data-task='1']")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Ready" }).locator("li[data-task='2'] [data-field=held]")).toBeVisible();
  // The mark on the human cards, none on the agents'.
  await expect(page.locator("li[data-task='3'] [data-field=human]")).toBeVisible();
  await expect(page.locator("li[data-task='4'] [data-field=human]")).toHaveCount(0);
  await expect(page.locator("li[data-task='3'] [data-field=model]")).toHaveCount(0);

  const who = page.getByRole("group", { name: "Whose tasks" });
  await expect(who.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  await who.getByRole("button", { name: "Mine" }).click();
  await expect(page).toHaveURL(/who=mine/);
  await expect(page.locator("li[data-task]")).toHaveCount(2);
  await expect(page.locator("li[data-task='1']")).toBeVisible();
  await expect(page.locator("li[data-task='3']")).toBeVisible();

  await page.getByRole("checkbox", { name: "Show closed" }).click();
  await expect(page.getByRole("region", { name: "Done" }).locator("li[data-task='5'] [data-field=human]")).toBeVisible();
  await page.getByRole("group", { name: "Priority" }).getByRole("button", { name: "High", exact: true }).click();
  await expect(page.locator("li[data-task]")).toHaveCount(1);
  await expect(page.locator("li[data-task='5']")).toBeVisible();

  await who.getByRole("button", { name: "Agents" }).click();
  await expect(page).toHaveURL(/who=agents/);
  await page.getByRole("group", { name: "Priority" }).getByRole("button", { name: "High", exact: true }).click();
  await expect(page.locator("li[data-task]")).toHaveCount(2);
  await expect(page.locator("li[data-task='2']")).toBeVisible();
  await expect(page.locator("li[data-task='4']")).toBeVisible();
  await expect(needs.getByRole("region", { name: "Agents wait for you" })).toHaveCount(0);

  await page.getByRole("combobox", { name: "Type" }).selectOption("human");
  await expect(page.getByText("No agents' human tasks.")).toBeVisible();

  // Kept over a reload, as the other filters.
  await page.reload();
  await expect(who.getByRole("button", { name: "Agents" })).toHaveAttribute("aria-pressed", "true");
  await who.getByRole("button", { name: "All" }).click();
  await expect(page.locator("li[data-task]")).toHaveCount(3);
  await page.getByRole("combobox", { name: "Type" }).selectOption("");
  await expect(page).toHaveURL(/closed=1$/);
  await expect(page.locator("li[data-task]")).toHaveCount(5);
});
