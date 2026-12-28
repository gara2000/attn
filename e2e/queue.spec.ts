import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitRepository, startSameboard, type Sameboard } from "./sameboard.js";

// The merge queue on the page (ADR 0009): three approved pull requests of one repository, the first with a check
// still running. The task pages, the cards and `task show` say "waiting for CI", "2nd to merge", "3rd to merge";
// the places move up on the open page, without a reload, as the queue changes: when an approval is withdrawn from
// the command line, and when the first merges. The daemon asks GitHub (the fake gh) when it starts and then once a
// minute, so the flow restarts it to have a round now.

const PRS = [1, 2, 3].map((n) => `https://github.com/acme/widgets/pull/${n}`);
const HEAD = "abc1234" + "0".repeat(33);
const RUNNING = [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: "" }];
const PASSED = [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);
const repo = () => gitRepository(daemon.home);
/** What GitHub says of each pull request: open at HEAD, its check running unless it is in `green`. */
const github = (...green: string[]) =>
  writeFileSync(
    join(daemon.home, "gh.json"),
    JSON.stringify(
      Object.fromEntries(
        PRS.map((url) => [
          url,
          {
            state: "OPEN",
            headRefOid: HEAD,
            baseRefName: "main",
            statusCheckRollup: green.includes(url) ? PASSED : RUNNING,
            mergeable: "MERGEABLE",
          },
        ]),
      ),
    ),
  );

test.beforeAll(async () => {
  daemon = await startSameboard((home) => ({
    SAMEBOARD_GH_BIN: join(import.meta.dirname, "..", "test", "fixtures", "fake-gh.mjs"),
    FAKE_GH_STATES: join(home, "gh.json"),
    FAKE_AGENT_RUNS: JSON.stringify(PRS.map((url) => ({ pullRequests: [url], ask: "Done, check it.", askKind: "handback" }))),
    // Absolute: each builder task runs in a worktree of its own, and the runs are counted from this one file.
    FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
  }));
});
test.afterAll(() => daemon.stop());

test("each approved pull request's place in its queue, on the page, the card and task show, moving up live", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  github();
  // One task at a time, so the fake agent's runs are taken in order: task n registers pull request n.
  const ids: number[] = [];
  for (const n of [1, 2, 3]) {
    ids.push(Number(/#(\d+)/.exec(sw("task", "create", "--type", "builder", "--dir", repo(), `# Widgets ${n}`))![1]));
    await expect.poll(() => sw("ask", "list"), { timeout: 30_000 }).toContain(`Ask ${ids.at(-1)}-1 · handback`);
  }
  await daemon.restart(); // Its first round records each head: approval needs one.
  await page.goto(`${daemon.url}/tasks/${ids[2]}`);
  await expect(page.getByRole("region", { name: "Pull requests" }).getByRole("button", { name: "Approve acme/widgets#3 at abc1234" })).toBeVisible({ timeout: 30_000 });
  for (const id of ids) {
    expect(sw("task", "approve", String(id))).toBe(`Approved acme/widgets#${ids.indexOf(id) + 1} at abc1234.\n`);
  }
  await daemon.restart(); // A round: the head of the queue waits for its check.

  const place = page.locator("[data-field=pr-queue]");
  await page.goto(`${daemon.url}/tasks/${ids[0]}`);
  await expect(place).toHaveText("waiting for CI", { timeout: 30_000 });
  await page.goto(`${daemon.url}/tasks/${ids[2]}`);
  await expect(place).toHaveText("3rd to merge");
  await page.goto(daemon.url);
  const card = (id: number) => page.locator(`[data-task="${id}"] [data-field=queue]`);
  await expect(card(ids[0]!)).toHaveText("waiting for CI");
  await expect(card(ids[1]!)).toHaveText("2nd to merge");
  await expect(card(ids[2]!)).toHaveText("3rd to merge");
  await expect(page.locator(`[data-task="${ids[1]}"]`)).toContainText("✓ Approved · 2nd to merge");
  expect(sw("task", "show", String(ids[0]))).toContain(`${PRS[0]}  open  approved at abc1234, waiting for CI\n`);
  expect(sw("task", "show", String(ids[1]))).toContain(`${PRS[1]}  open  approved at abc1234, 2nd to merge\n`);
  expect(sw("task", "show", String(ids[2]))).toContain(`${PRS[2]}  open  approved at abc1234, 3rd to merge\n`);

  // Withdrawn from the command line: the one behind it moves up on the open board, and the withdrawn one has no place.
  sw("task", "unapprove", String(ids[1]));
  await expect(card(ids[2]!)).toHaveText("2nd to merge");
  await expect(card(ids[1]!)).toHaveCount(0);
  sw("task", "approve", String(ids[1])); // Approved again: to the back.
  await expect(card(ids[1]!)).toHaveText("3rd to merge");

  // The first's check passes and it merges: on its task page left open, the third is next.
  await page.goto(`${daemon.url}/tasks/${ids[2]}`);
  await expect(place).toHaveText("2nd to merge");
  github(PRS[0]!);
  await daemon.restart();
  await expect(place).toHaveText("next to merge", { timeout: 30_000 });
  await expect.poll(() => sw("task", "show", String(ids[0])), { timeout: 30_000 }).toContain("done");
  expect(sw("task", "show", String(ids[1]))).toContain("approved at abc1234, 2nd to merge\n");
  await daemon.restart(); // Another round: the new head waits for its check.
  await expect(place).toHaveText("waiting for CI", { timeout: 30_000 });
  expect(problems).toEqual([]);
});
