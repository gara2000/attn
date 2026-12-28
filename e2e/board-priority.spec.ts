import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The board in priority order, with a toggle per level.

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

test("a column lists Highest, Medium, Low, and the chips pick levels, kept over a reload", async ({ page }) => {
  for (const [title, level] of [["Low one", "low"], ["Medium one", "medium"], ["Highest one", "highest"]]) {
    daemon.sw("task", "create", "--backlog", "--type", "investigator", "--dir", dir, "--priority", level, "--title", title, "x");
  }
  await page.goto(daemon.url);
  const backlog = page.getByRole("region", { name: "Backlog" });
  const titles = backlog.locator("li a");
  await expect(titles).toHaveText(["Highest one", "Medium one", "Low one"]);
  await expect(backlog.locator("li", { hasText: "Highest one" }).locator("[data-field=priority]")).toHaveText("Highest");
  await expect(backlog.locator("li", { hasText: "Medium one" }).locator("[data-field=priority]")).toHaveCount(0);

  const group = page.getByRole("group", { name: "Priority" });
  // A level's name keeps it alone; its check adds it or takes it out, leaving the others (task 410).
  await group.getByRole("button", { name: "Medium", exact: true }).click();
  await expect(titles).toHaveText(["Medium one"]);
  await expect(page).toHaveURL(/priority=medium$/);
  await group.getByRole("checkbox", { name: "Show Highest" }).click();
  await expect(titles).toHaveText(["Highest one", "Medium one"]);
  await group.getByRole("checkbox", { name: "Show Medium" }).click();
  await expect(titles).toHaveText(["Highest one"]);
  await expect(page).toHaveURL(/priority=highest$/);
  await page.reload();
  await expect(titles).toHaveText(["Highest one"]);
  await expect(group.getByRole("checkbox", { name: "Show Highest" })).toHaveAttribute("aria-checked", "true");
  await expect(group.getByRole("button", { name: "Medium", exact: true })).toHaveAttribute("aria-pressed", "false");
  await group.getByRole("button", { name: "All", exact: true }).click();
  await expect(titles).toHaveText(["Highest one", "Medium one", "Low one"]);
});
