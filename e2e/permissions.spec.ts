import { expect, test } from "@playwright/test";
import { FULL_PERMISSIONS_WARNING } from "../src/core/settings.js";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Full permissions for a project, given through the Settings screen's confirmation (ADR 0013,
// decisions 8, 14 and 15): a task of that project then carries the mark on its page and its card,
// a task of another project says it is confined and carries none.

let daemon: Sameboard;

test.beforeAll(async () => {
  // Each started task's agent asks, so it waits in Attention.
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Ready to go?" });
});
test.afterAll(async () => {
  await daemon.stop();
});

test("full permissions set for a project after its warning mark that project's tasks, and no other", async ({ page }) => {
  const { url, sw } = daemon;
  const row = page.locator(`[data-setting="permissions"]`);
  sw("project", "add", "demo");

  await page.goto(`${url}/settings?project=demo`);
  await expect(page.getByRole("heading", { name: "Project demo" })).toBeVisible();
  await row.getByRole("button", { name: "Change" }).click();
  await row.getByLabel("New value of permissions").getByRole("button", { name: "full" }).click();
  await row.getByRole("button", { name: "Save" }).click();
  // The warning, word for word the CLI's; cancelled, nothing is set.
  await expect(row.locator("[data-field=warning]")).toHaveText(FULL_PERMISSIONS_WARNING);
  await row.getByRole("group", { name: "Confirm permissions full" }).getByRole("button", { name: "Cancel" }).click();
  await expect(row.locator("[data-field=warning]")).toHaveCount(0);
  expect(sw("config", "get", "permissions", "--project", "demo")).toBe("confined (default)\n");
  // Confirmed, it is.
  await row.getByRole("button", { name: "Save" }).click();
  await row.getByRole("button", { name: "Yes, set permissions to full" }).click();
  await expect(row.locator("[data-field=value]")).toHaveText("full");
  expect(sw("config", "get", "permissions", "--project", "demo")).toBe("full (project demo)\n");

  // A new task of that project starts at full; one of the default project, confined.
  const full = Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", "--project", "demo", "Look around"))![1]);
  const confined = Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", "Look elsewhere"))![1]);

  await page.goto(`${url}/tasks/${full}`);
  await expect(page.getByRole("heading", { name: `demo#${full}` })).toBeVisible();
  await expect(page.locator("header [data-field=full-permissions]")).toHaveText("full permissions");
  await expect(page.getByRole("region", { name: "Details" }).locator("[data-field=permissions]")).toHaveText("full");

  await page.goto(`${url}/tasks/${confined}`);
  await expect(page.getByRole("heading", { name: `default#${confined}` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Details" }).locator("[data-field=permissions]")).toHaveText("confined");
  await expect(page.locator("[data-field=full-permissions]")).toHaveCount(0);

  await page.goto(url);
  await expect(page.locator(`[data-task="${full}"] [data-field=full-permissions]`)).toHaveText("full permissions");
  await expect(page.locator(`[data-task="${confined}"]`)).toBeVisible();
  await expect(page.locator(`[data-task="${confined}"] [data-field=full-permissions]`)).toHaveCount(0);
  // As the CLI says it.
  expect(sw("task", "show", String(full))).toContain("Permissions: full");
  expect(sw("task", "show", String(confined))).toContain("Permissions: confined");
});
