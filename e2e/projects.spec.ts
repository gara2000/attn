import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Managing projects from the page, in a real browser: each step is checked through the CLI,
// which reads the same database.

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

test("a project is added, renamed, emptied by moving its task, archived, restored and deleted in the page", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const { url, sw } = daemon;
  const row = (name: string) => page.locator(`[data-project="${name}"]`);

  await page.goto(url);
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(row("default")).toBeVisible();

  // Add one, then give it another name.
  await page.getByRole("button", { name: "New project" }).click();
  const form = page.getByRole("form", { name: "New project" });
  await form.getByLabel("Name").fill("demo");
  await form.getByRole("button", { name: "Add project" }).click();
  await expect(row("demo")).toBeVisible();
  expect(sw("project", "list")).toMatch(/^demo\s/m);

  await row("demo").getByRole("button", { name: "Menu of demo" }).click();
  await row("demo").getByRole("button", { name: "Rename…" }).click();
  await row("demo").getByLabel("New name").fill("shop");
  await row("demo").getByRole("button", { name: "Rename", exact: true }).click();
  await expect(row("shop")).toBeVisible();
  await expect(row("demo")).toHaveCount(0);
  expect(sw("project", "list")).toMatch(/^shop\s/m);

  // A task in it: the project can be neither archived nor deleted, and says why.
  sw("task", "create", "--type", "investigator", "--backlog", "--project", "shop", "--dir", dir, "Paint the shop");
  await expect(row("shop").locator("[data-field=open]")).toHaveText("1", { timeout: 30_000 });
  await row("shop").getByRole("button", { name: "Menu of shop" }).click();
  await row("shop").getByRole("button", { name: "Archive…" }).click();
  await row("shop").getByRole("button", { name: "Yes, archive" }).click();
  await expect(row("shop").getByRole("alert")).toHaveText("Project shop has 1 open task; close them or move them to another project first.");
  await row("shop").getByRole("button", { name: "Cancel" }).click();
  // Closed, the refusal stays under the row.
  await page.keyboard.press("Escape");
  await expect(row("shop").getByRole("alert")).toBeVisible();

  // Move the task out, from its card on the project's board.
  await row("shop").getByRole("link", { name: "Board" }).click();
  await page.getByRole("button", { name: "Menu of shop#1" }).click();
  await page.getByRole("button", { name: "Move to project…" }).click();
  await page.getByLabel("Project to move to").selectOption("default");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText("No open tasks in shop.")).toBeVisible();
  expect(sw("task", "list")).toContain("default#1  backlog");

  // Empty now: archive it, restore it, delete it.
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await row("shop").getByRole("button", { name: "Menu of shop" }).click();
  await row("shop").getByRole("button", { name: "Archive…" }).click();
  await row("shop").getByRole("button", { name: "Yes, archive" }).click();
  await expect(page.getByRole("table", { name: "Archived projects" }).locator("[data-project=shop]")).toBeVisible();
  expect(sw("project", "list")).not.toMatch(/^shop\s/m);
  expect(sw("project", "list", "--all")).toMatch(/^shop\s/m);

  await row("shop").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("table", { name: "Active projects" }).locator("[data-project=shop]")).toBeVisible();
  expect(sw("project", "list")).toMatch(/^shop\s/m);

  await row("shop").getByRole("button", { name: "Menu of shop" }).click();
  await row("shop").getByRole("button", { name: "Delete…" }).click();
  await row("shop").getByRole("button", { name: "Yes, delete" }).click();
  await expect(row("shop")).toHaveCount(0);
  expect(sw("project", "list", "--all")).not.toMatch(/^shop\s/m);
  // The one refusal, archiving with an open task, is the browser's only complaint.
  expect(problems).toEqual(["Failed to load resource: the server responded with a status of 409 (Conflict)"]);
});
