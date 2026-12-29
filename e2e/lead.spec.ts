import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Led work on the page (ADR 0010, task 139): a slice whose ask is with its lead is in the board's `With lead`
// column, not in Attention; the lead's answer is headed as the lead's; an ask the lead passes on moves to
// Attention with the lead's recommendation above it; a lead that waits for its slices is in Doing with its count.
// One agent at a time, so the fake agent's runs come in a known order: task 1 is the lead, task 2 its slice.
// The lead's woken runs and the slice's resumed one wait for a line (`awaitLine`), so the page can be looked at in between.

const RECOMMENDATION = "Approve: the contract did not foresee a schema step, but it is small.";

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);
/** Tells run `run` of the fake agent, once it has taken its prompt, to go on: a line sent earlier would be part of its prompt. */
async function goOn(task: number, run: number): Promise<void> {
  const record = join(daemon.home, "agent.jsonl");
  const took = () =>
    existsSync(record) &&
    readFileSync(record, "utf8").split("\n").some((l) => l.includes('"event":"prompt"') && l.includes(`"run":${run},`));
  await expect.poll(took, { timeout: 30_000 }).toBe(true);
  sw("task", "tell", String(task), "go on");
}

test.beforeAll(async () => {
  daemon = await startSameboard((home) => ({
    SAMEBOARD_MAX_AGENTS: "1",
    FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
    FAKE_AGENT_RUNS: JSON.stringify([
      // 1, the lead: it creates its slice, releases it, and waits.
      {
        calls: [
          { name: "create_task", arguments: { title: "Add a tag", description: "the contract", type: "investigator" } },
          { name: "ready_task", arguments: { task: 2 } },
        ],
        ask: "waiting for #2",
        askKind: "waiting",
      },
      // 2, the slice: a question, with its lead.
      { ask: "Tabs or spaces?" },
      // 3, the lead, woken: once told to go on, it answers and waits again.
      { awaitLine: true, calls: [{ name: "answer_task", arguments: { task: 2, text: "Spaces, as the Brief says." } }], ask: "waiting for #2", askKind: "waiting" },
      // 4, the slice, resumed: once told to go on, a plan, with its lead.
      { awaitLine: true, ask: "The plan adds a table.", askKind: "plan" },
      // 5, the lead, woken: once told to go on, it passes the plan on and waits again.
      { awaitLine: true, calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: RECOMMENDATION } }], ask: "waiting for #2", askKind: "waiting" },
    ]),
  }));
});
test.afterAll(() => daemon.stop());

test("a slice's ask is with its lead in its own column, the lead's answer is the lead's, and a passed-on ask carries its recommendation", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  sw("task", "create", "--type", "lead", "--title", "Lead the tags", "lead the tags");

  // The slice asks; its lead is woken and works on it: the slice is With lead, not in Attention, and nothing waits for you.
  await page.goto(daemon.url);
  const slice = page.locator('[data-state=withLead] [data-task="2"]');
  await expect(slice).toBeVisible({ timeout: 30_000 });
  await expect(slice.locator("[data-field=with-lead]")).toHaveText("with its lead default#1");
  await expect(page.locator('[data-state=attention] [data-task="2"]')).toHaveCount(0);
  await expect(page.locator('[data-state=doing] [data-task="1"] [data-field=leading]')).toHaveText("leading: 0 of 1 slices done");
  await expect(page).toHaveTitle("Sameboard");

  // The lead answers: the slice leaves With lead for Doing without a reload, and the column goes with it.
  await goOn(1, 3);
  await expect(page.locator('[data-state=doing] [data-task="2"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-state=withLead]")).toHaveCount(0);

  // The slice's next ask is with its lead again; its page says so, and the earlier answer is the lead's.
  await goOn(2, 4);
  await expect(page.locator('[data-state=withLead] [data-task="2"]')).toBeVisible({ timeout: 30_000 });
  await page.goto(`${daemon.url}/tasks/2`);
  await expect(page.locator("header [data-field=lead]")).toHaveText("slice of default#1");
  await expect(page.locator("[data-callout=attention] [data-waiting]")).toHaveText("With its lead default#1, not with you");
  await expect(page.locator("[data-callout=attention] [data-field=hint]")).toHaveText("Answers the slice in its lead's place");
  const answer = page.locator("[data-answered-by='1']");
  await expect(answer.locator("[data-field=answered-by]")).toHaveText("Answered by lead default#1");
  await expect(answer).toContainText("Spaces, as the Brief says.");
  await expect(answer).not.toContainText("You");

  // The lead passes the plan on: it is the developer's, the recommendation above it, here and on the Attention screen.
  await goOn(1, 5);
  await expect(page.locator("[data-callout=attention] [data-waiting]")).toHaveText("Waiting for you", { timeout: 30_000 });
  await expect(page.locator("[data-callout=attention] [data-field=recommendation]")).toContainText(RECOMMENDATION);
  await expect(page).toHaveTitle(/^\(1\) /);
  await page.goto(`${daemon.url}/attention`);
  await page.locator('[data-ask="2-2"]').getByRole("button").click();
  const entry = page.locator('[data-pane][data-open-ask="2-2"]');
  await expect(entry.locator("[data-field=recommendation]")).toHaveText(`Recommendation of lead default#1${RECOMMENDATION}`);
  await expect(entry).toContainText("The plan adds a table.");

  // On the board: the slice in Attention, the waiting lead in Doing, not in Attention.
  await page.goto(daemon.url);
  await expect(page.locator('[data-state=attention] [data-task="2"]')).toBeVisible();
  await expect(page.locator('[data-state=doing] [data-task="1"] [data-field=leading]')).toHaveText("leading: 0 of 1 slices done", { timeout: 30_000 });
  await expect(page.locator("[data-state=withLead]")).toHaveCount(0);

  // The lead's page: its slice listed live, and its waiting ask not drawn as a question to answer.
  await page.goto(`${daemon.url}/tasks/1`);
  const slices = page.getByRole("region", { name: "Slices" });
  await expect(slices.locator('[data-slice="2"]')).toContainText("default#2");
  await expect(slices.locator("[data-field=slices-done]")).toHaveText("0 of 1 done");
  await expect(page.locator("[data-callout=leading]")).toContainText("Waits for its slices: nothing is asked of you");
  await expect(page.locator("[data-callout=leading] [data-field=hint]")).toHaveText("Resumes the lead with your message");
  expect(problems).toEqual([]);
});
