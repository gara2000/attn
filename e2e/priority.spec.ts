import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// The priority from the page: chosen in the New task form, changed in two clicks on the task's page.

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

test("a High task is created in the form and changed to Low on its page, with the mouse, then with the keyboard", async ({ page }) => {
  await page.goto(daemon.url);
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  const levels = form.getByRole("radiogroup", { name: "Priority" });
  await expect(levels.getByRole("radio", { name: "Medium" })).toHaveAttribute("aria-checked", "true");
  await typeInBox(form.getByRole("textbox", { name: "Description (Markdown)" }), "Prioritised");
  await form.getByLabel("Directory").fill(dir);
  await form.getByLabel("Type").selectOption("investigator");
  await levels.getByRole("radio", { name: "High", exact: true }).click();
  await expect(levels.getByRole("radio", { name: "High", exact: true })).toHaveAttribute("aria-checked", "true");
  await form.getByLabel("Backlog").check();
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form).toHaveCount(0);
  expect(daemon.sw("task", "show", "1")).toContain("Priority: High");

  await page.goto(`${daemon.url}/tasks/1`);
  const details = page.getByRole("region", { name: "Details" });
  await expect(details.locator("[data-field=priority]")).toHaveText("High");
  // With the mouse: the value, then the level, saved at once.
  await details.getByRole("button", { name: "Change the priority" }).click();
  await details.getByRole("listbox", { name: "Priority" }).getByRole("option", { name: "Low", exact: true }).click();
  await expect(details.locator("[data-field=priority]")).toHaveText("Low");
  expect(daemon.sw("task", "show", "1")).toContain("Priority: Low");

  // With the keyboard only: Enter opens on the current level, ↑ moves, Enter picks, the focus back on the value.
  const value = details.getByRole("button", { name: "Change the priority" });
  await value.focus();
  await page.keyboard.press("Enter");
  await expect(details.getByRole("option", { name: "Low", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(details.getByRole("option", { name: "Medium", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(value).toBeFocused();
  await expect(details.locator("[data-field=priority]")).toHaveText("Medium");
  expect(daemon.sw("task", "show", "1")).toContain("Priority: Medium");
  // Escape closes it unsaved.
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(details.getByRole("listbox")).toHaveCount(0);
  await expect(value).toBeFocused();
  expect(daemon.sw("task", "show", "1")).toContain("Priority: Medium");
});
