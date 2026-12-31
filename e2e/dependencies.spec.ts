import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Dependencies in the page, in a real browser: set in the New task form and on the task page,
// seen on the held card, gone without a reload once the task depended on is Done.

let daemon: Sameboard;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Which colour?" });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-e2e-dir-")));
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function create(page: Page, description: string, state: "Backlog" | "Ready", dependsOn = "") {
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await typeInBox(form.getByRole("textbox", { name: "Description (Markdown)" }), description);
  await form.getByLabel("Directory").fill(dir);
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByLabel("Depends on (optional)").fill(dependsOn);
  await form.getByLabel(state === "Ready" ? /^Ready/ : "Backlog").check();
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form).toHaveCount(0);
}

test("a task created with a dependency is held until it is Done, and a dependency removed in the page lets it start", async ({ page }) => {
  await page.goto(daemon.url);
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  await create(page, "The base", "Backlog");
  await create(page, "The next", "Ready", "1");
  await create(page, "Another", "Ready", "default#1");
  const ready = page.getByRole("region", { name: "Ready" });
  const attention = page.getByRole("region", { name: "Attention" });
  const held = (id: number) => page.locator(`[data-task="${id}"] [data-field=held]`);
  await expect(ready.locator("[data-task='2'] [data-field=held]")).toHaveText("depends on default#1 Backlog");

  // From the held task to the one it depends on, and a circle refused there.
  await ready.getByRole("link", { name: "The next" }).click();
  await page.locator("[data-depends-on='1']").getByRole("link", { name: "default#1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "default#1" })).toBeVisible();
  await expect(page.locator("[data-needed-by='2']")).toHaveText("default#2The nextReady");
  await page.getByRole("button", { name: "Add dependency" }).click();
  await page.getByLabel("Depends on").fill("2");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "That would close a circle: default#1 depends on default#2, which depends on default#1. Nothing was changed.",
  );

  // Its only dependency removed, task 3 starts; task 2 still waits.
  await page.locator("[data-needed-by='3']").getByRole("link").click();
  await page.getByRole("button", { name: "Remove the dependency on default#1" }).click();
  await expect(page.locator("[data-depends-on]")).toHaveCount(0);
  await expect(page.locator("header [data-field=state]")).toHaveText("Attention", { timeout: 30_000 });

  // The base released, then Done: the line goes and task 2 starts, with no reload.
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Board" }).click();
  await page.getByRole("button", { name: "Menu of default#1" }).click();
  await page.getByRole("button", { name: "Make ready" }).click();
  await expect(attention.locator("[data-task='1']")).toBeVisible({ timeout: 30_000 });
  await expect(held(2)).toHaveText("depends on default#1 Attention");
  await page.getByRole("button", { name: "Menu of default#1" }).click();
  await page.getByRole("button", { name: "Close as done" }).click();
  await page.getByRole("button", { name: "Yes, close as Done" }).click();
  await expect(held(2)).toHaveCount(0);
  await expect(attention.locator("[data-task='2']")).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test("a dependency is picked from the suggestions, by number or by project#number", async ({ page }) => {
  await page.goto(daemon.url);
  await create(page, "To be suggested", "Backlog");
  await create(page, "The other one", "Backlog");
  const link = page.getByRole("link", { name: "To be suggested" });
  const id = (await link.locator("xpath=ancestor-or-self::*[@data-task]").getAttribute("data-task"))!;
  await link.click();
  await expect(page.getByRole("heading", { level: 1, name: `default#${id}` })).toBeVisible();
  const other = String(Number(id) + 1);
  const field = page.getByRole("combobox", { name: "Depends on" });
  const option = page.getByRole("option", { name: `default#${other}` });

  // With the mouse, from a number.
  await page.getByRole("button", { name: "Add dependency" }).click();
  await field.pressSequentially(other);
  await expect(option).toHaveText(`default#${other}(backlog)The other one`);
  await option.click();
  await expect(field).toHaveValue(`${other}, `);
  await expect(field).toBeFocused();

  // With the keyboard, from project#number; a second Enter, nothing highlighted, adds it.
  await field.fill("");
  await field.pressSequentially("default#" + other);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue(`default#${other}, `);
  await page.keyboard.press("Enter");
  await expect(page.locator(`[data-depends-on='${other}']`)).toContainText("Backlog");
});
