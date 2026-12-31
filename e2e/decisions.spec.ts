import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";
import { jsonLines } from "../test/json-lines.js";

// An ask with decisions, answered with clicks in a real browser: the page sends the
// choices, the daemon composes the answer, and the fake agent is resumed with its sentences.

const DECISIONS = [
  {
    title: "How the agent is nudged",
    options: [{ label: "Switch answers the open ask itself", detail: "No schema change." }, { label: "A new nudge concept" }],
    recommended: 1,
  },
  {
    title: "When CI counts as failed",
    options: [{ label: "As soon as any one check fails" }, { label: "When all are done" }],
    recommended: 2,
  },
];

let daemon: Sameboard;
let scratch: string;
let record: string;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "sameboard-e2e-record-"));
  record = join(scratch, "record.jsonl");
  // Every run asks the same two decisions, so each answer brings the task's next ask.
  daemon = await startSameboard({
    FAKE_AGENT_ASK: "Two choices before the plan.",
    FAKE_AGENT_ASK_DECISIONS: JSON.stringify(DECISIONS),
    FAKE_AGENT_RECORD: record,
  });
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(scratch, { recursive: true, force: true });
});

test.describe.configure({ mode: "serial" });

function create(description: string): number {
  const said = /#(\d+)/.exec(sw("task", "create", "--type", "investigator", description));
  expect(said, "task create prints the task's name").not.toBeNull();
  return Number(said![1]);
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

const ask = (page: Page, label: string) => page.locator(`[data-ask="${label}"]`);
/** Picks the ask with a click on its entry in the list, and gives the pane showing it, with its box. */
async function open(page: Page, label: string) {
  await ask(page, label).getByRole("button").click({ timeout: 30_000 });
  return page.locator(`[data-pane][data-open-ask="${label}"]`);
}
/** The prompts the fake agent was given, in order: the first line each run took from its input. */
const prompts = () =>
  jsonLines<{ event: string; text?: string }>(record)
    .filter((l) => l.event === "prompt")
    .map((l) => l.text!);

test("an ask with two decisions is answered with clicks, and the agent resumes with the composed sentences", async ({ page }) => {
  const problems = watch(page);
  const id = create("# Nudges\n\nAsk me two things");
  await page.goto(`${daemon.url}/attention`);
  const entry = ask(page, `${id}-1`);
  await expect(entry).toBeVisible({ timeout: 30_000 });
  const first = await open(page, `${id}-1`);

  // The groups: titles, options with their detail, the recommended ones marked, nothing chosen.
  await expect(first.getByRole("group", { name: "1. How the agent is nudged" })).toBeVisible();
  await expect(first.getByRole("group", { name: "2. When CI counts as failed" })).toBeVisible();
  await expect(first.locator("[data-field=detail]")).toHaveText("No schema change.");
  await expect(first.locator("label:has([data-recommended]) [data-field=label]")).toHaveText([
    "Switch answers the open ask itself",
    "When all are done",
  ]);
  await expect(first.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(first.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // Nothing chosen: no Send, which could send nothing; Accept all recommended is the primary.
  const send = first.getByRole("button", { name: "Send" });
  await expect(send).toHaveCount(0);
  await expect(first.getByRole("button", { name: "Accept all recommended" })).toHaveClass(/\bbtn-primary\b/);
  await first.getByRole("radio", { name: /^A new nudge concept/ }).check();
  await expect(send).toBeDisabled();
  await first.getByRole("radio", { name: /^As soon as any one check fails/ }).check();
  await expect(send).toBeEnabled();
  await typeInBox(first.getByRole("textbox"), "and log each nudge");
  await send.click();
  await expect(entry).toHaveCount(0);

  const answer = "1. How the agent is nudged: A new nudge concept\n2. When CI counts as failed: As soon as any one check fails\n\nComment: and log each nudge";
  // The agent was resumed with the sentences, and asks again.
  await expect(ask(page, `${id}-2`)).toBeVisible({ timeout: 30_000 });
  expect(prompts()).toHaveLength(2);
  expect(prompts()[1]).toContain(answer);
  expect(sw("ask", "show", `${id}-1`)).toContain(answer);

  // On the task page the answered ask shows the composed text, and the next one its groups.
  await page.goto(`${daemon.url}/tasks/${id}`);
  const answered = page.locator(`[data-answer="${id}-1"]`);
  await expect(answered).toContainText("How the agent is nudged: A new nudge concept");
  await expect(answered).toContainText("Comment: and log each nudge");
  await expect(ask(page, `${id}-2`)).toContainText("Waiting for you");
  await page.getByRole("form", { name: `Message to default#${id}` }).getByRole("button", { name: "Accept all recommended" }).click();
  await expect(page.locator(`[data-answer="${id}-2"]`)).toContainText("When CI counts as failed: When all are done", { timeout: 30_000 });
  await expect.poll(() => prompts().length, { timeout: 30_000 }).toBe(3);
  expect(prompts()[2]).toContain(
    "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: When all are done",
  );
  // Its next ask is in: while the agent works, the close would be refused.
  await expect(ask(page, `${id}-3`)).toBeVisible({ timeout: 30_000 });
  expect(problems).toEqual([]);
  sw("task", "close", String(id));
});

test("free text alone answers an ask with decisions", async ({ page }) => {
  const id = create("Ask me again");
  await page.goto(`${daemon.url}/attention`);
  const first = await open(page, `${id}-1`);
  await typeInBox(first.getByRole("textbox"), "neither: wait for me");
  await first.getByRole("textbox").press("ControlOrMeta+Enter");
  await expect(ask(page, `${id}-1`)).toHaveCount(0);
  expect(sw("ask", "show", `${id}-1`)).toContain("neither: wait for me");
  // Its next ask is in: while the agent works, the close would be refused.
  await expect(ask(page, `${id}-2`)).toBeVisible({ timeout: 30_000 });
  sw("task", "close", String(id));
});
