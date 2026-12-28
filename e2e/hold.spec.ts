import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The hold at a limit of the Claude subscription (task 277): a run that ends on it fails no task,
// the board, the Status screen and the task's page say so, and the Status screen's button lifts it.
let daemon: Sameboard;

test.beforeAll(async () => {
  daemon = await startSameboard((home) => ({
    FAKE_AGENT_RECORD: join(home, "record.jsonl"),
    FAKE_AGENT_RUNS: JSON.stringify([{ limitReached: { rateLimitType: "five_hour", resetsInS: 3600 } }, { ask: "Done?" }]),
  }));
});

test.afterAll(() => daemon.stop());

test("a run on the limit holds every start, said on the board, the Status screen and the task; the button lifts it", async ({ page }) => {
  daemon.sw("task", "create", "--type", "investigator", "Look at something");
  await page.goto(`${daemon.url}/`);
  const banner = page.locator("[data-hold=five_hour]");
  await expect(banner).toContainText("Held: 5-hour limit reached, resumes after", { timeout: 30_000 });
  expect(daemon.sw("status")).toMatch(/^Held: 5-hour limit reached, resumes after .+ To lift it: sameboard usage --lift$/m);
  expect(daemon.sw("task", "show", "1")).toMatch(/^Task default#1 · ready/);

  await page.goto(`${daemon.url}/tasks/1`);
  await expect(page.locator("[data-callout=limit-hold]")).toContainText("Held: 5-hour limit reached, resumes after");

  await page.goto(`${daemon.url}/status`);
  const line = page.locator("[data-hold=five_hour]");
  await expect(line).toContainText("No task starts or resumes until then");
  await line.getByRole("button", { name: "Lift the hold" }).click();
  await expect(line).toHaveCount(0);
  // The next poll resumes the task, which asks.
  await expect.poll(() => daemon.sw("task", "show", "1"), { timeout: 30_000 }).toMatch(/^Task default#1 · attention/);
  expect(daemon.sw("usage")).not.toContain("Held");
});
