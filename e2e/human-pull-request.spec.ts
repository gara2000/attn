import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// A pull request linked to a human task (slice F of human-tasks#362): the field on its page links it, the
// row shows it as an agent's task's page does, it is approved while the developer is in Doing, and its merge
// closes the task. The daemon asks GitHub (the fake gh) when it starts, when a pull request is linked and then
// once a minute, so the flow restarts it to have a round now.

const PR = "https://github.com/acme/widgets/pull/1";
const HEAD = "abc1234" + "0".repeat(33);
const RUNNING = [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: "" }];
const PASSED = [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);
const github = (rollup: object[]) =>
  writeFileSync(
    join(daemon.home, "gh.json"),
    JSON.stringify({ [PR]: { state: "OPEN", headRefOid: HEAD, baseRefName: "main", statusCheckRollup: rollup, mergeable: "MERGEABLE" } }),
  );

test.beforeAll(async () => {
  daemon = await startSameboard((home) => ({
    SAMEBOARD_GH_BIN: join(import.meta.dirname, "..", "test", "fixtures", "fake-gh.mjs"),
    FAKE_GH_STATES: join(home, "gh.json"),
    FAKE_GH_RECORD: join(home, "gh-calls.jsonl"),
  }));
});
test.afterAll(() => daemon.stop());

test("a pull request is linked on a human task's page, approved in Doing, and its merge closes the task", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  // GitHub has no answer for the pull request yet: the check the link starts at once learns no head.
  writeFileSync(join(daemon.home, "gh.json"), "{}");
  const id = /#(\d+)/.exec(sw("task", "create", "--type", "human", "--title", "Ship the release", "Ship it"))![1]!;
  sw("task", "start", id);
  await page.goto(`${daemon.url}/tasks/${id}`);
  const prs = page.getByRole("region", { name: "Pull requests" });
  const link = prs.getByRole("form", { name: "Link a pull request" });
  const address = link.getByLabel("Pull request address");
  await expect(link.getByRole("button", { name: "Link" })).toBeDisabled();

  // An address that is not a pull request's: the core's refusal under the field, nothing linked.
  await address.fill("https://github.com/acme/widgets/issues/1");
  await link.getByRole("button", { name: "Link" }).click();
  await expect(link.getByRole("alert")).toContainText("is not a pull request link");
  await expect(prs.getByRole("link", { name: "acme/widgets#1" })).toHaveCount(0);

  await address.fill(PR);
  await link.getByRole("button", { name: "Link" }).click();
  await expect(prs.getByRole("link", { name: "acme/widgets#1" })).toBeVisible();
  await expect(address).toHaveValue("");
  await expect(prs.locator("[data-field=pr-state]")).toHaveText("Open");
  // Linking tells the daemon to ask GitHub at once (task 397): wait for that call, so the line below does not race it.
  const asked = () => existsSync(join(daemon.home, "gh-calls.jsonl")) && readFileSync(join(daemon.home, "gh-calls.jsonl"), "utf8").split("\n").some((l) => l.includes('"view"') && l.includes(PR));
  await expect.poll(asked, { timeout: 30_000 }).toBe(true);
  await page.reload();
  // GitHub did not answer, so no head is known: nothing to approve yet.
  await expect(prs.getByRole("button", { name: /^Approve / })).toHaveCount(0);
  expect(sw("task", "show", id)).toContain(PR);

  github(RUNNING);
  await daemon.restart();
  await page.goto(`${daemon.url}/tasks/${id}`);
  const approve = prs.getByRole("button", { name: "Approve acme/widgets#1 at abc1234" });
  await expect(approve).toBeVisible({ timeout: 30_000 });
  await approve.click();
  await expect(prs.locator("[data-field=pr-approved]")).toHaveText("approved at abc1234");
  await expect(prs.locator("li p")).toHaveText(/^Open, approved at abc1234, /);
  expect(sw("task", "list", "--mine")).toMatch(new RegExp(`#${id}\\s+doing`));

  // The check passes: the next round merges it at the approved commit, and the task is Done.
  github(PASSED);
  await daemon.restart();
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(prs.locator("[data-field=pr-state]")).toHaveText("Merged", { timeout: 30_000 });
  await expect(page.locator("[data-message=system]").filter({ hasText: "Closed as Done: pull request merged" }).first()).toBeAttached({ timeout: 30_000 });
  await expect(link).toHaveCount(0);
  expect(sw("task", "list", "--all")).toMatch(new RegExp(`#${id}\\s+done`));
  expect(problems).toEqual([]);
});
