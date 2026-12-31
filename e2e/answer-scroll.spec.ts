import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Task 453: an answer sent from far down a long question is shown at once, the window brought to its top,
// with the agent's message under it (newest first), not left on whatever the box's place now holds.

let daemon: Sameboard;

const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long question.`).join("\n\n");

test.beforeAll(async () => {
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([{ ask: "First?" }, { ask: long }, { sleepMs: 60_000 }]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

test("the window goes to the answer just sent, the agent's last message right under it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "# A long question"))![1]);
  // Opened once the agent has asked, the page opens on the conversation.
  await expect.poll(() => daemon.sw("task", "show", String(id)), { timeout: 30_000 }).toMatch(/^Task default#\d+ · attention/);
  await page.goto(`${daemon.url}/tasks/${id}`);
  const callout = page.locator("[data-callout=attention]");
  await expect(callout).toContainText("First?", { timeout: 30_000 });
  await typeInBox(callout.getByRole("textbox"), "Go on");
  await callout.getByRole("button", { name: "Send", exact: true }).click();

  await expect(callout).toContainText("Line 60 of a long question.", { timeout: 30_000 });
  // Far down the long question, to reach its box.
  await callout.getByRole("textbox").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(800);
  await typeInBox(callout.getByRole("textbox"), "Rename the file");
  await callout.getByRole("button", { name: "Send", exact: true }).click();

  const answer = page.locator(`[data-answer="${id}-2"]`);
  await expect(answer).toContainText("Rename the file", { timeout: 30_000 });
  await expect(callout).toHaveCount(0);
  // Its top is at the top of the window, and the question it answers is right under it.
  await expect.poll(async () => (await answer.boundingBox())!.y).toBeGreaterThanOrEqual(0);
  await expect.poll(async () => (await answer.boundingBox())!.y).toBeLessThan(100);
  await expect(page.locator(`[data-ask="${id}-2"]`)).toBeInViewport();
});
