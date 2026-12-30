import { expect, test, type Page } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// The task page's callout (where the task stands, under the heading) and the folded conversation.

let daemon: Sameboard;

test.beforeAll(async () => {
  // Four runs that ask, then one that exits without asking: the task fails with four answered asks.
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([{ ask: "First?" }, { ask: "Second?" }, { ask: "Third?" }, { ask: "Fourth?" }, {}]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

const state = (page: Page) => page.locator("[data-field=state]");

test("the open ask is under the heading, once; a failure says why there; older asks are one line each", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const long = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of a long description.`).join("\n\n");
  const id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", `# Four asks\n\n${long}`))![1]);
  // The view is settled when the page opens: opened once the agent has asked, it opens on the conversation.
  await expect.poll(() => daemon.sw("task", "show", String(id)), { timeout: 30_000 }).toMatch(/^Task default#\d+ · attention/);
  await page.goto(`${daemon.url}/tasks/${id}`);

  for (const [n, question] of ["First?", "Second?", "Third?", "Fourth?"].entries()) {
    const callout = page.locator("[data-callout=attention]");
    await expect(callout).toContainText(question, { timeout: 30_000 });
    await expect(callout).toBeInViewport();
    await expect(page.locator(`[data-ask="${id}-${n + 1}"]`)).toHaveCount(1);
    await typeInBox(callout.getByRole("textbox"), `Answer ${n + 1}`);
    await callout.getByRole("button", { name: "Send", exact: true }).click();
    await expect(callout).toHaveCount(0);
  }

  await expect(state(page)).toHaveText("Failed", { timeout: 30_000 });
  const failed = page.locator("[data-callout=failed]");
  // A panel headed "Failed" over the reason.
  await expect(failed.locator("header")).toContainText("Failed");
  await expect(failed.locator("[data-field=failed]")).toHaveText(/^exited without asking/);
  await expect(failed).toBeInViewport();
  await expect(page.getByRole("complementary", { name: "Task rail" })).not.toContainText("exited without asking");

  const conversation = page.getByRole("region", { name: "Conversation" });
  // The conversation's Expand all and order sit in the switch's row, at its right, inside the conversation's region.
  const views = (await page.getByRole("group", { name: "View" }).boundingBox())!;
  for (const name of ["Expand all", "Newest first ↓"]) {
    const b = (await conversation.getByRole("button", { name }).boundingBox())!;
    expect(Math.abs(b.y + b.height / 2 - (views.y + views.height / 2)), name).toBeLessThan(4);
    expect(b.x, name).toBeGreaterThan(views.x + views.width);
  }
  await expect(conversation.locator(`[data-answer="${id}-4"]`)).toContainText("Answer 4");
  const folded = conversation.locator("[data-folded]");
  await expect(folded).toHaveCount(3);
  await expect(conversation.locator("[data-answer]")).toHaveCount(1);
  await folded.filter({ hasText: "Second?" }).getByRole("button").click();
  await expect(conversation.locator(`[data-answer="${id}-2"]`)).toContainText("Answer 2");
  await expect(folded).toHaveCount(2);
  await conversation.getByRole("button", { name: "Expand all" }).click();
  await expect(folded).toHaveCount(0);
  await expect(conversation.locator("[data-answer]")).toHaveCount(4);
  await conversation.getByRole("button", { name: "Collapse" }).click();
  await expect(folded).toHaveCount(3);
});

test("a held task says what it waits for under its heading, until that is done", async ({ page }) => {
  const first = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "# Before"))![1]);
  const held = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--depends-on", String(first), "# After"))![1]);
  await page.goto(`${daemon.url}/tasks/${held}`);
  const callout = page.locator("[data-callout=held]");
  await expect(callout).toHaveText(`Held: waits for default#${first} Backlog`);
  await expect(callout.getByRole("link", { name: `default#${first}` })).toHaveAttribute("href", `/tasks/${first}`);

  // Closed as done, the task it waited for holds it no more: it starts, and the line goes.
  daemon.sw("task", "close", String(first));
  await expect(callout).toHaveCount(0, { timeout: 30_000 });
});
