import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAttn, type Attn } from "./attn.js";

// The priority from the page: chosen in the New task form, changed with the ✎ on the task's page.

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

test("a High task is created in the form and changed to Low on its page", async ({ page }) => {
  await page.goto(daemon.url);
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await expect(form.getByLabel("Priority")).toHaveValue("medium");
  await form.getByLabel("Description (Markdown)").fill("Prioritised");
  await form.getByLabel("Directory").fill(dir);
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByLabel("Priority").selectOption("high");
  await form.getByLabel("Backlog").check();
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form).toHaveCount(0);
  expect(daemon.sw("task", "show", "1")).toContain("Priority: High");

  await page.goto(`${daemon.url}/tasks/1`);
  const details = page.getByRole("region", { name: "Details" });
  await expect(details.locator("[data-field=priority]")).toHaveText("High");
  await details.getByRole("button", { name: "Change the priority" }).click();
  await details.getByRole("combobox", { name: "Priority" }).selectOption("low");
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details.locator("[data-field=priority]")).toHaveText("Low");
  expect(daemon.sw("task", "show", "1")).toContain("Priority: Low");
});
