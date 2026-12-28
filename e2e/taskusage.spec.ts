import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// What a task consumed (task 274): its page shows it, and it grows when an answer starts the next turn.
let daemon: Sameboard;
let id: number;

test.beforeAll(async () => {
  daemon = await startSameboard({
    FAKE_AGENT_ASK: "Done?",
    FAKE_AGENT_USAGE: JSON.stringify({
      "claude-haiku-4-5": { inputTokens: 12, outputTokens: 800, cacheReadInputTokens: 40000, cacheCreationInputTokens: 9000, costUSD: 0.02 },
      "claude-opus-4-7": { inputTokens: 5, outputTokens: 100, cacheReadInputTokens: 1000, cacheCreationInputTokens: 100, costUSD: 0.5 },
    }),
  });
  id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "Look at something"))![1]);
});
test.afterAll(() => daemon.stop());

test("the task page shows what the task consumed, per model, and it grows without a reload", async ({ page }) => {
  await page.goto(`${daemon.url}/tasks/${id}`);
  const usage = page.locator("[data-field=usage]");
  await expect(usage).toContainText("≈ $0.52 at API prices", { timeout: 30_000 });
  const models = page.getByRole("list", { name: "Usage per model" }).getByRole("listitem");
  await expect(models).toHaveText(["claude-opus-4-7 ≈ $0.50", "claude-haiku-4-5 ≈ $0.02"]);
  expect(daemon.sw("task", "show", String(id))).toContain("Usage: ≈ $0.52 at API prices");

  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  daemon.sw("task", "tell", String(id), "Go on");
  await expect(usage).toContainText("≈ $1.04 at API prices", { timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});
