import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Pausing from the command line (ADR 0006, decision 4), and what the page shows of it: the
// paused task in the queue and on its own page, each with the box whose message resumes it.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([{ sleepMs: 60_000 }, { sleepMs: 60_000 }, { ask: "Resumed twice, all right?" }]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

test("a paused task waits in the queue and is resumed from there, then from its own page", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(`${daemon.url}/attention`);
  const id = Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", "# Long work"))![1]);
  const doing = () => expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  doing`);
  await doing();
  await page.waitForTimeout(500);

  expect(sw("task", "pause", String(id))).toBe(`Pausing default#${id}.\n`);
  const entry = page.locator(`[data-paused="${id}"]`);
  await expect(entry).toBeVisible({ timeout: 30_000 });
  await expect(entry).toContainText("Paused by you");
  await expect(entry).toContainText("Long work");
  await expect(page).toHaveTitle("(1) Sameboard");
  expect(sw("ask", "list")).toContain(`default#${id}: Paused by you`);

  // Picked, it fills the pane, its box at the foot.
  await entry.getByRole("button").click();
  const picked = page.locator(`[data-pane][data-open-paused="${id}"]`);
  await expect(picked.locator("[data-message]")).toContainText("Paused by you");
  await typeInBox(picked.getByRole("textbox"), "go on");
  await picked.getByRole("button", { name: "Send" }).click();
  await expect(entry).toHaveCount(0);
  await doing();
  await page.waitForTimeout(500);

  sw("task", "pause", String(id));
  await page.goto(`${daemon.url}/tasks/${id}`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await expect(page.locator("[data-message=system]").first()).toContainText("Paused by you", { timeout: 30_000 });
  await expect(box.locator("[data-field=hint]")).toHaveText("Resumes the paused agent");
  // The box is in the panel headed "Paused by you", under the switch; sameboard's line stays in the conversation too.
  await expect(page.locator("[data-callout=paused] header")).toContainText("Paused by you");
  await expect(page.locator("[data-callout=paused]").getByRole("form", { name: `Message to default#${id}` })).toHaveCount(1);
  await typeInBox(box.getByRole("textbox"), "and again");
  await box.getByRole("button", { name: "Send" }).click();
  await expect(box.locator("[data-field=hint]")).not.toHaveText("Resumes the paused agent");
  await expect(page.locator(`[data-ask="${id}-1"]`)).toContainText("Resumed twice", { timeout: 30_000 });
  expect(sw("task", "show", String(id)).match(/Paused by you/g)).toHaveLength(2);
  expect(problems).toEqual([]);
});
