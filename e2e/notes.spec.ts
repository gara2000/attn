import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The agent's notes (ADR 0006, decision 5): one sent while the task page is open shows there by
// itself, and the task goes on.

let daemon: Sameboard;

test.beforeAll(async () => {
  // The agent notes once the developer has told it something, so the page is open by then.
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([{ awaitLine: true, notes: ["Skipping the **second** file."], sleepMs: 60_000 }]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

test("a note shows on the open task page without reloading, and the task is still doing", async ({ page }) => {
  const id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "# Two files"))![1]);
  await expect.poll(() => daemon.sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  doing`);
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.getByRole("region", { name: "Conversation" }).getByText("No messages yet.")).toBeVisible();

  daemon.sw("task", "tell", String(id), "skip the second");
  const note = page.locator("[data-note]");
  await expect(note).toContainText("Skipping the second file.", { timeout: 30_000 });
  await expect(note.locator("strong")).toHaveText("second");
  await expect(page.locator("[data-field=state]")).toHaveText("Doing");
  await expect(page.locator("[data-ask]")).toHaveCount(0);
  expect(daemon.sw("task", "show", String(id))).toContain("── Note from the agent ─");
});
