import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// A type of the developer's own (ADR 0016) wherever a type is listed: the New task form, the
// badge on the card and the task page, and the board's Type filter.

let daemon: Sameboard;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSameboard();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-e2e-dir-")));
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
  await typeInBox(form.getByRole("textbox", { name: "Description (Markdown)" }), "Review the last commit");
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

  await page.locator("select", { has: page.locator("option", { hasText: "Type: all" }) }).selectOption("reviewer");
  await expect(card).toBeVisible();
  await expect(page.locator("li", { hasText: "Other one" })).toHaveCount(0);

  await card.getByRole("link").first().click();
  await expect(page.locator("main")).toContainText("\u{1F50E}");
  await expect(page.locator("main")).toContainText("reviewer");
  expect(daemon.sw("task", "list")).toContain("[\u{1F50E} reviewer]");
  expect(problems).toEqual([]);
});

test("a type added on the Types screen is offered at once by the New task form, and its removal is refused while a task has it", async ({ page }) => {
  const problems: string[] = [];
  // The two refusals below are answered 400 and 409, which the browser logs; nothing else may be.
  page.on("console", (m) => m.type() === "error" && !/status of (400|409)/.test(m.text()) && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(daemon.url);
  await page.getByRole("link", { name: "Types" }).click();
  await expect(page.getByRole("table", { name: "Built-in types" }).locator("tbody tr")).toHaveCount(6);
  await page.getByRole("link", { name: "Add a type" }).click();

  const form = page.getByRole("form", { name: "Add a type" });
  await form.getByLabel(/^Name/).fill("writer");
  await form.getByLabel("Icon").fill("✍️");
  await form.getByLabel(/^Summary/).fill("Writes a draft");
  await form.getByLabel("A doc").check();
  await form.getByLabel("Doc title").fill("Draft");
  await form.getByLabel("Title of phase 1").fill("Write");
  await form.getByLabel("Text of phase 1").fill("Write the draft.");
  await form.getByRole("button", { name: "Add a phase" }).click();
  await form.getByLabel("Title of phase 2").fill("Outline");
  await form.getByLabel("Text of phase 2").fill("Outline it first.");
  await form.getByRole("button", { name: "Move phase 2 up" }).click();
  // A refusal of the core is shown as it was said, and nothing is saved.
  await form.getByLabel(/^Name/).fill("builder");
  await form.getByRole("button", { name: "Add the type" }).click();
  await expect(form.getByRole("alert")).toHaveText('"builder" is built into sameboard: choose another name.');
  expect(daemon.sw("type", "list")).not.toContain("writer");
  await form.getByLabel(/^Name/).fill("writer");
  await form.getByRole("button", { name: "Add the type" }).click();

  await expect(page).toHaveURL(/\/types\/writer$/);
  // The instructions are folded under their summary: one click shows them.
  await page.getByText("Instructions its agent gets", { exact: true }).click();
  await expect(page.locator("[data-field=instructions]")).toContainText("2. **Outline.** Outline it first.");
  const shown = await page.locator("[data-field=instructions]").innerText();
  expect(shown.trim()).toBe(daemon.sw("type", "show", "writer", "--instructions").trim());
  expect(daemon.sw("type", "show", "writer")).toContain("Phase 1: Outline");

  // The cached list shows it without a reload.
  await page.getByRole("link", { name: "Types", exact: true }).first().click();
  await expect(page.getByRole("table", { name: "Your own types" })).toContainText("writer");
  await page.getByRole("link", { name: "Board" }).click();
  await page.getByRole("button", { name: "New task" }).click();
  const task = page.getByRole("form", { name: "New task" });
  await typeInBox(task.getByRole("textbox", { name: "Description (Markdown)" }), "Draft the notes");
  await task.getByLabel("Directory").fill(dir);
  await task.getByLabel("Type").selectOption("writer");
  await task.getByLabel("Backlog").check();
  await task.getByRole("button", { name: "Create task" }).click();
  await expect(task).toHaveCount(0);
  await expect(page.locator("li", { hasText: "Draft the notes" })).toContainText("writer");

  // Removal is refused while the task is open, naming it.
  await page.getByRole("link", { name: "Types", exact: true }).first().click();
  await page.locator("[data-type=writer]").getByRole("link", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Yes, remove" }).click();
  await expect(page.getByRole("alert")).toContainText("open tasks have it");
  expect(daemon.sw("type", "list")).toContain("writer");
  expect(problems).toEqual([]);
});
