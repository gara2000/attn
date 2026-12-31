import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// A human task on the page (ADR 0018, slice C): created in the New task form with no model, moved from
// its page (Start, Put back to Ready, Close), and held while a dependency is open.

let daemon: Sameboard;
test.beforeAll(async () => {
  daemon = await startSameboard();
});
test.afterAll(() => daemon.stop());

test("a human task is created in the form and moved Ready, Doing, Ready, Doing, Done from its page", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(daemon.url);
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  await expect(form.getByLabel("Model (optional)")).toBeVisible();
  await form.getByLabel("Type").selectOption("human");
  await expect(form.getByLabel("Model (optional)")).toHaveCount(0);
  await form.getByLabel("Title (optional)").fill("Rotate the key");
  await typeInBox(form.getByRole("textbox", { name: /^Description/ }), "Rotate the deploy key");
  await form.getByLabel("Directory").fill(daemon.home);
  await form.getByRole("button", { name: "Create task" }).click();
  await page.waitForURL(/\/tasks\/\d+|\/$/);
  await expect.poll(() => daemon.sw("task", "list", "--mine")).toContain("Rotate the key");
  const id = /#(\d+)/.exec(daemon.sw("task", "list", "--mine"))![1]!;
  // Created in the state `task.start` says (Ready, its default), with no model.
  expect(daemon.sw("config", "get", "task.start")).toContain("ready");
  expect(daemon.sw("task", "list", "--mine")).toMatch(new RegExp(`#${id}\\s+ready`));

  await page.goto(`${daemon.url}/tasks/${id}`);
  const rail = page.getByRole("complementary", { name: "Task rail" });
  await expect(rail).toContainText("human");
  await expect(rail.getByText("Ready", { exact: true }).first()).toBeVisible();
  const details = page.getByRole("region", { name: "Details" });
  for (const row of ["Model", "Permissions", "Usage"]) await expect(details.locator("dt", { hasText: row })).toHaveCount(0);
  await expect(page.getByRole("form", { name: new RegExp(`^Message to`) })).toHaveCount(0);
  await expect(rail.getByRole("button", { name: "Pause" })).toHaveCount(0);

  await rail.getByRole("button", { name: "Start" }).click();
  await expect(rail.getByRole("button", { name: "Put back to Ready" })).toBeVisible();
  await page.getByRole("button", { name: /^Conversation/ }).click();
  await expect(page.locator("[data-message=system]").filter({ hasText: "Started by you" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Send now|Pause/ })).toHaveCount(0);

  await rail.getByRole("button", { name: "Put back to Ready" }).click();
  await expect(rail.getByRole("button", { name: "Start" })).toBeVisible();
  await rail.getByRole("button", { name: "Start" }).click();
  await rail.getByRole("button", { name: "Close as done" }).click();
  await rail.getByRole("button", { name: "Yes, close as Done" }).click();
  await expect(page.locator("[data-message=system]").filter({ hasText: "Closed as Done by you" }).first()).toBeVisible();
  expect(daemon.sw("task", "list", "--all")).toMatch(new RegExp(`#${id}\\s+done`));
  expect(problems).toEqual([]);
});

test("a held human task says what it waits for and cannot be started; a Doing one is dropped", async ({ page }) => {
  const base = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Base work"))![1]!;
  const id = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "human", "--depends-on", base, "Wait for the base"))![1]!;
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.locator("[data-field=held]")).toContainText(`waits for default#${base}`);
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();

  daemon.sw("task", "close", base);
  await expect(page.getByRole("button", { name: "Start" })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Drop" }).click();
  await page.getByRole("button", { name: "Yes, drop" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  expect(daemon.sw("task", "list", "--all")).toMatch(new RegExp(`#${id}\\s+dropped`));
});

// Slice E: the developer's notes on a human task, written in its box and shown at once as theirs.
test("a note written in a human task's box appears in its conversation as the developer's note, changing nothing else", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const id = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "human", "--title", "Call the bank", "Ask about the transfer"))![1]!;
  daemon.sw("task", "start", id);
  await page.goto(`${daemon.url}/tasks/${id}`);
  await page.getByRole("button", { name: /^Conversation/ }).click();
  await expect(page.getByRole("form", { name: new RegExp(`^Message to`) })).toHaveCount(0);
  const box = page.getByRole("form", { name: `Note on default#${id}` });
  await expect(box).toContainText("Kept on this task, for you");
  await typeInBox(box.getByRole("textbox", { name: `Your note on default#${id}` }), "Called the bank: they call back Monday");
  await box.getByRole("button", { name: /Add note/ }).click();
  const card = page.locator("[data-message=developer]").filter({ hasText: "Called the bank: they call back Monday" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("You");
  await expect(card).toContainText("noted");
  await expect(card.locator("[data-field=handed-over]")).toHaveCount(0);
  await expect(box.getByRole("textbox", { name: `Your note on default#${id}` })).toHaveText("");
  const shown = daemon.sw("task", "show", id);
  expect(shown).toContain("Your note (");
  expect(shown).toContain(`Task default#${id} · doing`);
  expect(problems).toEqual([]);
});
