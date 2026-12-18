import { expect, test } from "@playwright/test";
import { startAttn, type Attn } from "./attn.js";

// Reopening a closed task from its page: the confirm, then the task back in its state with
// attn's line in its conversation.

let daemon: Attn;
test.beforeAll(async () => {
  daemon = await startAttn();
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
