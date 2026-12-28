import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The hand-over (ADR 0018, slice G): a human task handed to an agent from its page, type and model in one form,
// and an agent's task never started made the developer's. With SAMEBOARD_HANDOVER_SHOTS set to a directory, each step's
// picture is taken there, in light and in dark.

let daemon: Sameboard;
test.beforeAll(async () => {
  daemon = await startSameboard();
});
test.afterAll(() => daemon.stop());

async function shoot(page: Page, name: string): Promise<void> {
  const shots = process.env.SAMEBOARD_HANDOVER_SHOTS;
  if (!shots) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The theme's colours change through CSS transitions: wait for them to end.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("a Doing human task is handed to an investigator on haiku from its page: Ready, held, with the line", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  // A Backlog task it depends on keeps it held once handed over, so that no agent starts on it meanwhile.
  const base = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Base work"))![1]!;
  const id = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "human", "--title", "Write the script", "Write hello.sh"))![1]!;
  daemon.sw("task", "start", id);
  daemon.sw("task", "note", id, "Use bash, not zsh");
  daemon.sw("task", "edit", id, "--depends-on", base);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const details = page.getByRole("region", { name: "Details" });
  await details.getByRole("button", { name: "Hand to an agent…" }).click();
  const form = page.getByRole("form", { name: `Hand default#${id} to an agent` });
  await expect(form.getByLabel("Type").locator("option", { hasText: "human" })).toHaveCount(0);
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByLabel("Model").fill("haiku");
  await shoot(page, "hand-over-form");
  await form.getByRole("button", { name: "Hand over" }).click();

  await expect(details.locator("dt", { hasText: "Model" })).toBeVisible();
  await expect(details).toContainText("investigator");
  await expect(details).toContainText("haiku");
  await page.getByRole("button", { name: /^Conversation/ }).click();
  await expect(page.locator("[data-message=system]").filter({ hasText: "Handed by you to an investigator agent, on model haiku" })).toBeVisible();
  await shoot(page, "hand-over-done");
  const shown = daemon.sw("task", "show", id);
  expect(shown).toContain(`#${id} · ready · `);
  expect(shown).toContain("Model: haiku");
  // Held as a never-started task by the Backlog task it depends on.
  await expect(page.locator("[data-field=held]")).toContainText(`waits for default#${base}`);
  expect(problems).toEqual([]);
});

test("an agent's Ready task never started is made the developer's with Make it mine, its model cleared", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const base = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Other base"))![1]!;
  // Held by a Backlog task, so that the daemon never starts it: Ready and never started.
  const id = /#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--model", "opus", "--depends-on", base, "Read the logs"))![1]!;

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const rail = page.getByRole("complementary", { name: "Task rail" });
  await expect(rail.getByRole("button", { name: "Make it mine" })).toBeEnabled();
  await shoot(page, "make-it-mine");
  await rail.getByRole("button", { name: "Make it mine" }).click();

  await expect(rail.getByRole("button", { name: "Make it mine" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Details" }).locator("dt", { hasText: "Model" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Details" }).getByRole("button", { name: "Hand to an agent…" })).toBeVisible();
  await page.getByRole("button", { name: /^Conversation/ }).click();
  await expect(page.locator("[data-message=system]").filter({ hasText: "Made your own task by you (was investigator)" })).toBeVisible();
  await shoot(page, "make-it-mine-done");
  expect(daemon.sw("task", "list", "--mine")).toContain(`#${id}`);
  expect(daemon.sw("task", "show", id)).not.toContain("Model:");
  expect(problems).toEqual([]);
});
