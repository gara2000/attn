import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAttn, type Attn } from "./attn.js";

// The board in priority order, with a toggle per level.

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

test("a column lists Highest, Medium, Low, and the toggles hide levels, kept over a reload", async ({ page }) => {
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
  for (const level of ["Medium", "Low", "Lowest"]) await group.getByRole("button", { name: level, exact: true }).click();
  await expect(titles).toHaveText(["Highest one"]);
  await expect(page).toHaveURL(/priority=high%2Chighest/);
  await page.reload();
  await expect(titles).toHaveText(["Highest one"]);
  await expect(group.getByRole("button", { name: "Medium" })).toHaveAttribute("aria-pressed", "false");
});
