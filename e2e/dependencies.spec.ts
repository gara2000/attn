import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSwitch, type Switch } from "./switch.js";

// Dependencies in the page, in a real browser: set in the New task form and on the task page,
// seen on the held card, gone without a reload once the task depended on is Done.

let daemon: Switch;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSwitch({ FAKE_AGENT_ASK: "Which colour?" });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "switch-e2e-dir-")));
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function create(page: Page, description: string, state: "Backlog" | "Ready", dependsOn = "") {
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await form.getByLabel("Description (Markdown)").fill(description);
  await form.getByLabel("Directory").fill(dir);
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
  await expect(ready.locator("[data-task='2'] [data-field=held]")).toHaveText("depends on default#1 (backlog)");

  // From the held task to the one it depends on, and a circle refused there.
  await ready.getByRole("link", { name: "The next" }).click();
  await page.locator("[data-depends-on='1']").getByRole("link", { name: "default#1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "default#1" })).toBeVisible();
  await expect(page.locator("[data-needed-by='2']")).toHaveText("default#2 (ready)");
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
  await expect(page.locator("header [data-field=state]")).toHaveText("Attention", { timeout: 10_000 });

  // The base released, then Done: the line goes and task 2 starts, with no reload.
  await page.getByRole("link", { name: /Back to the board/ }).click();
  await page.getByRole("button", { name: "Menu of default#1" }).click();
  await page.getByRole("button", { name: "Make ready" }).click();
  await expect(attention.locator("[data-task='1']")).toBeVisible({ timeout: 10_000 });
  await expect(held(2)).toHaveText("depends on default#1 (attention)");
  await page.getByRole("button", { name: "Menu of default#1" }).click();
  await page.getByRole("button", { name: "Close as done" }).click();
  await page.getByRole("button", { name: "Yes, close as Done" }).click();
  await expect(held(2)).toHaveCount(0);
  await expect(attention.locator("[data-task='2']")).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});
