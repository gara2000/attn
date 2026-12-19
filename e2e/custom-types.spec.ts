import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAttn, type Attn } from "./attn.js";

// A type of the developer's own (ADR 0016) wherever a type is listed: the New task form, the
// badge on the card and the task page, and the board's Type filter.

let daemon: Attn;
let dir: string;

test.beforeAll(async () => {
  daemon = await startAttn();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "attn-e2e-dir-")));
  writeFileSync(join(dir, "phase.txt"), "Write the review in a doc titled Review.\n");
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

const addReviewer = () =>
  daemon.sw(
    "type", "add", "reviewer", "--phase", "Write the review", join(dir, "phase.txt"),
    "--hands-back", "doc", "--doc-title", "Review", "--summary", "Reviews a pull request", "--icon", "\u{1F50E}",
  );

test("a type added while the daemon runs is offered by the form after a reload, shown as a badge and filtered by", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(daemon.url);
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await expect(form.getByLabel("Type").locator("option", { hasText: "reviewer" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  addReviewer();
  await page.reload();
  await page.getByRole("button", { name: "New task" }).click();
  await expect(form.getByLabel("Type").locator("option", { hasText: "reviewer" })).toHaveText(
    "\u{1F50E} reviewer: Reviews a pull request (hands back a doc titled Review)",
  );
  await form.getByLabel("Description (Markdown)").fill("Review the last commit");
  await form.getByLabel("Directory").fill(dir);
  await form.getByLabel("Type").selectOption("reviewer");
  await form.getByLabel("Backlog").check();
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form).toHaveCount(0);
  daemon.sw("task", "create", "--backlog", "--type", "investigator", "--dir", dir, "--title", "Other one", "x");

  const card = page.locator("li", { hasText: "Review the last commit" });
  await expect(card).toContainText("\u{1F50E}");
  await expect(card).toContainText("reviewer");
  await expect(page.locator("li", { hasText: "Other one" })).toBeVisible();

  await page.locator("select", { has: page.locator("option", { hasText: "All types" }) }).selectOption("reviewer");
  await expect(card).toBeVisible();
  await expect(page.locator("li", { hasText: "Other one" })).toHaveCount(0);

  await card.getByRole("link").first().click();
  await expect(page.locator("main")).toContainText("\u{1F50E}");
  await expect(page.locator("main")).toContainText("reviewer");
  expect(daemon.sw("task", "list")).toContain("[\u{1F50E} reviewer]");
  expect(problems).toEqual([]);
});
