import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Reopening a closed task from its page: the confirm, then the task back in its state with
// sameboard's line in its conversation.

let daemon: Sameboard;
test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Which colour?" });
});
test.afterAll(() => daemon.stop());

test("a closed task is reopened from its page", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Work to reopen"))![1]);
  daemon.sw("task", "close", String(id));

  await page.goto(`${daemon.url}/tasks/${id}`);
  await page.getByRole("button", { name: "Reopen" }).click();
  const confirm = page.getByRole("group", { name: "Confirm reopen" });
  await expect(confirm).toContainText(`Reopen default#${id}?`);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(daemon.sw("task", "show", String(id))).not.toContain("Reopened by you");

  await page.getByRole("button", { name: "Reopen" }).click();
  await page.getByRole("button", { name: "Yes, reopen" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reopened" })).toHaveText(`Reopened default#${id}.`);
  await expect(page.locator("[data-message=system]").filter({ hasText: "Reopened by you" })).toContainText("Reopened by you");
  await expect(page.getByRole("button", { name: "Reopen" })).toHaveCount(0);
  expect(daemon.sw("task", "list")).toContain(`default#${id}  backlog`);
  expect(problems).toEqual([]);
});

test("a task closed on its open question comes back to Attention on it, with its message box", async ({ page }) => {
  const id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "Ask me a colour"))![1]);
  await expect.poll(() => daemon.sw("ask", "list"), { timeout: 30_000 }).toContain("Which colour?");
  daemon.sw("task", "close", String(id));
  await page.goto(`${daemon.url}/tasks/${id}`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await expect(box).toHaveCount(0);
  await page.getByRole("button", { name: "Reopen" }).click();
  await page.getByRole("button", { name: "Yes, reopen" }).click();
  await expect(page.locator(`[data-ask="${id}-1"]`)).toContainText("Which colour?");
  await expect(box).toBeVisible();
  expect(daemon.sw("ask", "list")).toContain("Which colour?");
});
