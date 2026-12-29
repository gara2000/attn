import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitRepository, startSameboard, type Sameboard } from "./sameboard.js";

// Approving a pull request from the page (ADR 0009, first slice): the button with the commit's short hash, the
// task leaving the Attention screen, and coming back with the reason once the head has moved. The daemon asks
// GitHub (the fake gh) when it starts, when an agent registers a pull request, and then once a minute, so the flow
// restarts it to have a round now, which also shows that the approval and its dismissal are stored, not remembered.

const PR = "https://github.com/acme/widgets/pull/1";
const HEAD = "abc1234" + "0".repeat(33);
const NEXT = "def5678" + "1".repeat(33);

// A check still runs on the pull request, so the daemon merges nothing here (the merge is in test/daemon.test.ts).
const RUNNING = [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: "" }];

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);
const repo = () => gitRepository(daemon.home);
const github = (head: string) =>
  writeFileSync(
    join(daemon.home, "gh.json"),
    JSON.stringify({ [PR]: { state: "OPEN", headRefOid: head, baseRefName: "main", statusCheckRollup: RUNNING, mergeable: "MERGEABLE" } }),
  );

test.beforeAll(async () => {
  daemon = await startSameboard((home) => ({
    SAMEBOARD_GH_BIN: join(import.meta.dirname, "..", "test", "fixtures", "fake-gh.mjs"),
    FAKE_GH_STATES: join(home, "gh.json"),
    FAKE_AGENT_RUNS: JSON.stringify([{ pullRequests: [PR], ask: "Done, **check it**.", askKind: "handback" }]),
    // Absolute: each builder task runs in a worktree of its own, and the runs are counted from this one file.
    FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
  }));
});
test.afterAll(() => daemon.stop());

test("a pull request is approved on the task page, leaves the Attention screen, and comes back dismissed with the reason", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  github(HEAD);
  const id = Number(/#(\d+)/.exec(sw("task", "create", "--type", "builder", "--dir", repo(), "# Widgets"))![1]);
  await page.goto(`${daemon.url}/attention`);
  const entry = page.locator(`[data-ask="${id}-1"]`);
  // The ask in the list, and whole in the pane once picked.
  const picked = page.locator(`[data-pane][data-open-ask="${id}-1"]`);
  await expect(entry).toContainText("check it", { timeout: 30_000 });
  // A hand-back with an open pull request is a kind of its own (task 440): a pull request, under Pull requests, not Hand-backs.
  await expect(entry.locator("[data-field=ask-kind]")).toHaveText("Pull request");
  await page.getByRole("button", { name: "Handback (0)" }).click();
  await expect(page).toHaveURL(/\/attention\?kind=handback$/);
  await expect(entry).toHaveCount(0);
  await page.getByRole("button", { name: "Pull request (1)" }).click();
  await expect(page).toHaveURL(new RegExp(`/attention\\?kind=pull-request&ask=${id}-1$`));
  await expect(entry).toBeVisible();

  // The daemon asks GitHub as soon as the agent registers its pull request (task 396), not at its next
  // timed round: the head is known, and Approve offered, with no restart.
  await page.goto(`${daemon.url}/tasks/${id}`);
  const prs = page.getByRole("region", { name: "Pull requests" });
  await expect(prs.getByRole("link", { name: "acme/widgets#1" })).toBeVisible();
  const approve = prs.getByRole("button", { name: "Approve acme/widgets#1 at abc1234" });
  await expect(approve).toBeVisible({ timeout: 30_000 });
  await approve.click();
  await expect(prs.locator("[data-field=pr-approved]")).toHaveText("approved at abc1234");
  await expect(prs.locator("li p")).toHaveText(/^Open, approved at abc1234(, .+)?$/);
  await expect(prs.getByRole("button", { name: "Approved, withdraw approval of acme/widgets#1" })).toContainText("Approved");
  await expect(page.locator("header [data-field=approved]")).toHaveText("✓ Approved");
  await expect(page.locator("[data-waiting]")).toHaveText("Approved: waits to merge, not for you");
  await expect(page.locator("[data-message=system]").first()).toContainText("Approved acme/widgets#1 at abc1234");
  expect(sw("ask", "list")).toBe("No open asks.\n");
  expect(sw("task", "show", String(id))).toContain("approved at abc1234");

  await page.goto(`${daemon.url}/attention`);
  await expect(page.getByText("Nothing is waiting for you.")).toBeVisible();
  await expect(page).toHaveTitle("Sameboard");
  await page.goto(daemon.url);
  await expect(page.locator(`[data-state=merging] [data-task="${id}"] [data-field=approved]`)).toHaveText("✓ Approved");
  await expect(page.locator(`[data-state=attention] [data-task="${id}"]`)).toHaveCount(0);

  // The branch gets another commit: on its next round the daemon dismisses the approval. After a restart, too.
  github(NEXT);
  await daemon.restart();
  const reason = "Approval dismissed: the head of acme/widgets#1 moved from abc1234, the commit approved, to def5678";
  await page.goto(`${daemon.url}/attention`);
  await entry.getByRole("button").click({ timeout: 30_000 });
  await expect(picked.locator("[data-field=dismissal]")).toHaveText(reason, { timeout: 30_000 });
  await expect(picked.locator("[data-message]")).toContainText("check it");
  await expect(page).toHaveTitle("(1) Sameboard");
  expect(sw("ask", "list")).toContain(reason);
  await page.goto(daemon.url);
  await expect(page.locator(`[data-task="${id}"]`)).toBeVisible();
  await expect(page.locator(`[data-state=attention] [data-task="${id}"]`)).toBeVisible();
  await expect(page.locator(`[data-state=merging] [data-task="${id}"]`)).toHaveCount(0);

  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.locator("[data-callout=attention] [data-field=dismissal]")).toHaveText(reason);
  await expect(page.locator("[data-message=system]").first()).toContainText(reason);

  // Approved again at the new head, then withdrawn.
  await prs.getByRole("button", { name: "Approve acme/widgets#1 at def5678" }).click();
  await expect(prs.locator("[data-field=pr-approved]")).toHaveText("approved at def5678");
  await expect(page.locator("[data-callout=attention] [data-field=dismissal]")).toHaveCount(0);
  // Withdrawing asks first: Keep it (focused) and Escape withdraw nothing, with the keyboard as with the pointer.
  const pill = prs.getByRole("button", { name: "Approved, withdraw approval of acme/widgets#1" });
  const confirm = prs.getByRole("group", { name: "Confirm withdraw approval of acme/widgets#1" });
  await pill.click();
  await expect(confirm).toContainText("Withdraw your approval of acme/widgets#1? The task comes back to you, and its agent may push again.");
  await expect(confirm.getByRole("button", { name: "Keep it" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveCount(0);
  await expect(pill).toBeFocused();
  await page.keyboard.press("Space");
  await expect(confirm.getByRole("button", { name: "Keep it" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(pill).toBeFocused();
  expect(sw("task", "show", String(id))).not.toContain("withdrawn by you");
  await expect(page.locator("header [data-field=approved]")).toHaveText("✓ Approved");
  await pill.click();
  await confirm.getByRole("button", { name: "Yes, withdraw" }).click();
  await expect(prs.getByRole("button", { name: "Approve acme/widgets#1 at def5678" })).toBeVisible();
  await expect(page.locator("header [data-field=approved]")).toHaveCount(0);
  expect(sw("task", "show", String(id))).toContain("Approval of acme/widgets#1 withdrawn by you");
  expect(sw("ask", "list")).toContain(`Ask ${id}-1 · handback`);
  await page.goto(daemon.url);
  await expect(page.locator(`[data-state=attention] [data-task="${id}"]`)).toBeVisible();
  await expect(page.locator(`[data-state=merging] [data-task="${id}"]`)).toHaveCount(0);
  expect(problems).toEqual([]);
});
