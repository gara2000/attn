import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Docs on any task from the page (task 374): New doc on a task's page, New doc on the Docs screen with a choice of
// place, and Move on a doc's page.

let daemon: Sameboard;
test.beforeAll(async () => {
  daemon = await startSameboard();
});
test.afterAll(() => daemon.stop());

/** A task created from the CLI in the Backlog (never started by the fake agent), its number. */
function task(project: string, title: string, type = "investigator"): number {
  const out = daemon.sw("task", "create", "--type", type, "--backlog", "--project", project, "--title", title, title);
  return Number(/#(\d+)/.exec(out)![1]);
}

/** A doc added from the CLI, its number. */
function doc(title: string, place: string[]): number {
  const dir = mkdtempSync(join(tmpdir(), "sameboard-e2e-task-doc-"));
  try {
    writeFileSync(join(dir, "d.md"), `# ${title}\n\nSome text.`);
    const out = daemon.sw("doc", "add", ...place, "--title", title, "--file", join(dir, "d.md"));
    return Number(/doc (\d+)/.exec(out)![1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes a doc in the editor and saves it. */
async function write(page: Page, title: string, text: string) {
  await page.getByRole("textbox", { name: "Title" }).fill(title);
  await typeInBox(page.getByRole("textbox", { name: "Text (Markdown)" }), text);
  await page.getByRole("button", { name: "Save" }).click();
}

function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

test("New doc on a task's page saves a doc on that task, open or closed, of any type", async ({ page }) => {
  const problems = watchProblems(page);
  daemon.sw("project", "add", "pages");
  const open = task("pages", "An open task");
  const designer = task("pages", "A designer's task", "designer");
  const closed = task("pages", "A closed task");
  daemon.sw("task", "close", String(closed));

  for (const [id, title] of [
    [open, "Notes on the open task"],
    [designer, "Sketch"],
    [closed, "Afterword"],
  ] as const) {
    await page.goto(`${daemon.url}/tasks/${id}`);
    const docs = page.getByRole("region", { name: "Docs" });
    await expect(docs.getByText("No docs yet.")).toBeVisible();
    await docs.getByRole("link", { name: "New doc" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `New doc on pages#${id}` })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Place" })).toHaveValue(String(id));
    await write(page, title, "Written on the **task**.");
    // Back on the task's page, the doc in its Docs.
    await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));
    await expect(docs.locator("[data-doc]")).toHaveCount(1);
    await expect(docs.getByRole("link", { name: title })).toBeVisible();
    expect(daemon.sw("doc", "list", "--task", String(id))).toMatch(new RegExp(`^\\d+\\s+${title}\\s+pages#${id}\\s`, "m"));
    // Typed, not filled: the Markdown is read as Markdown and saved as it was written (task 468).
    const saved = Number(/^(\d+)/m.exec(daemon.sw("doc", "list", "--task", String(id)))![1]);
    expect(daemon.sw("doc", "show", String(saved))).toContain("Written on the **task**.");
  }
  expect(problems).toEqual([]);
});

test("New doc on the Docs screen offers the project or one of its tasks; a task's doc appears under Task docs", async ({ page }) => {
  const problems = watchProblems(page);
  daemon.sw("project", "add", "places");
  const first = task("places", "First task");
  const second = task("places", "Second task");
  daemon.sw("task", "close", String(first));

  await page.goto(`${daemon.url}/docs?project=places`);
  await page.getByRole("link", { name: "New doc" }).click();
  const place = page.getByRole("combobox", { name: "Place" });
  await expect(place).toHaveValue("");
  // The project first, then its tasks, the closed one included, newest first.
  await expect(place.locator("option")).toHaveText(["Project places", `places#${second} Second task`, `places#${first} First task`]);
  await place.selectOption(String(second));
  await expect(page.getByRole("heading", { level: 1, name: `New doc on places#${second}` })).toBeVisible();
  await write(page, "Task notes", "For the second task.");
  await expect(page.getByRole("heading", { level: 1, name: "Task notes" })).toBeVisible();
  await expect(page.locator("[data-field=doc-line]")).toContainText(`Task doc of places#${second}`);
  const taskDocs = page.getByRole("region", { name: "Task docs" });
  await expect(taskDocs.locator(`[data-task-group="${second}"] [data-field=title]`)).toHaveText(["Task notes"]);

  // The project's own, as before.
  await page.getByRole("link", { name: "New doc" }).click();
  await write(page, "Project notes", "For the project.");
  await expect(page.locator("[data-field=doc-line]")).toContainText("Project doc of places");
  await expect(page.getByRole("region", { name: "Project docs" }).locator("[data-field=title]")).toHaveText(["Project notes"]);
  expect(problems).toEqual([]);
});

test("Move puts a project doc onto a task, onto another task and back; a taken title and a hand-back's doc are refused", async ({ page }) => {
  const problems = watchProblems(page);
  daemon.sw("project", "add", "moves");
  const a = task("moves", "Task A");
  const b = task("moves", "Task B");
  const rules = doc("Rules", ["--project", "moves"]);
  const lineOf = page.locator("[data-field=doc-line]");
  const move = async (to: string) => {
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await page.getByRole("combobox", { name: "Move to" }).selectOption({ label: to });
    await page.getByRole("button", { name: "Move doc" }).click();
  };

  await page.goto(`${daemon.url}/docs/${rules}`);
  await expect(lineOf).toContainText("Project doc of moves");
  await move(`moves#${a} Task A`);
  await expect(lineOf).toContainText(`Task doc of moves#${a}`);
  await expect(page.getByRole("region", { name: "Task docs" }).locator(`[data-task-group="${a}"] [data-field=title]`)).toHaveText(["Rules"]);
  await move(`moves#${b} Task B`);
  await expect(lineOf).toContainText(`Task doc of moves#${b}`);
  await move("Project moves");
  await expect(lineOf).toContainText("Project doc of moves");
  await expect(page.getByRole("region", { name: "Project docs" }).locator("[data-field=title]")).toHaveText(["Rules"]);

  // Task A has a doc titled Rules: the core's refusal, shown as it says it, and the doc stays.
  const taken = doc("Rules", ["--task", String(a)]);
  await move(`moves#${a} Task A`);
  await expect(page.getByRole("alert")).toHaveText(`Task ${a} already has a doc titled "Rules" (doc ${taken}).`);
  await expect(lineOf).toContainText("Project doc of moves");

  // The Findings of an open investigator stays on it.
  const findings = doc("Findings", ["--task", String(b)]);
  await page.goto(`${daemon.url}/docs/${findings}`);
  await move("Project moves");
  await expect(page.getByRole("alert")).toHaveText(
    `Doc ${findings}, "Findings", is what task ${b} hands back; it stays on the task until the task is closed (Done or Dropped).`,
  );
  await expect(lineOf).toContainText(`Task doc of moves#${b}`);
  expect(problems.filter((p) => !/409/.test(p))).toEqual([]);
});
