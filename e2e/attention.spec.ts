import { expect, test, type Page } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Answering from the page, in a real browser: only there does the browser itself say where a
// request comes from (Sec-Fetch-Site), which is the proof the daemon asks of every write.
// The fake agent asks the same question on every run, so each answer brings the task's next ask.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Tea or **coffee**?" });
});
test.afterAll(() => daemon.stop());

// One task after the other: the header's count is of the whole queue.
test.describe.configure({ mode: "serial" });

/** Creates a task and returns its number; its agent asks at once. */
function create(description: string): number {
  const said = /#(\d+)/.exec(sw("task", "create", "--type", "investigator", description));
  expect(said, "task create prints the task's name").not.toBeNull();
  return Number(said![1]);
}

/** Console errors and script errors: a request refused by the daemon or the content security policy shows here. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

/** An ask's entry in the list at the left. */
const ask = (page: Page, label: string) => page.locator(`[data-ask="${label}"]`);
/** The pane at the right while it shows the ask: its task, its question, and its box (the other asks' boxes hidden). */
const pane = (page: Page, label: string) => page.locator(`[data-pane][data-open-ask="${label}"]`);
/** Picks the ask with a click on its entry, and gives the pane showing it. */
async function open(page: Page, label: string) {
  await ask(page, label).getByRole("button").click();
  return pane(page, label);
}
const mark = (page: Page) => page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
const kept = (page: Page) => page.evaluate(() => (window as unknown as { kept?: boolean }).kept);

test("an answer typed in the page resumes the agent, and its next ask arrives", async ({ page }) => {
  const problems = watch(page);
  await page.goto(`${daemon.url}/attention`);
  await expect(page.getByText("Nothing is waiting for you.")).toBeVisible();
  await expect(page).toHaveTitle("Sameboard");
  await mark(page);

  const id = create("# Drinks\n\nAsk me tea or coffee");
  const first = ask(page, `${id}-1`);
  await expect(first).toBeVisible({ timeout: 30_000 });
  await expect(first).toContainText("Drinks");
  // The fake agent asks without a kind: a question.
  await expect(first.locator("[data-field=ask-kind]")).toHaveText("Question");
  // The only ask is picked by itself, and the address names it.
  const picked = pane(page, `${id}-1`);
  await expect(picked.getByRole("link", { name: `default#${id}` })).toHaveAttribute("href", `/tasks/${id}`);
  await expect(picked.locator("strong")).toHaveText("coffee");
  await expect(page).toHaveURL(new RegExp(`/attention\\?ask=${id}-1$`));
  // The queue narrowed to one kind, the choice in the address, and back to all.
  await page.getByRole("button", { name: "Plan (0)" }).click();
  await expect(page.getByText("No plan is waiting for you.")).toBeVisible();
  await expect(page).toHaveURL(/\/attention\?kind=plan$/);
  await expect(first).toHaveCount(0);
  await page.getByRole("button", { name: "Question (1)" }).click();
  await expect(first).toBeVisible();
  await page.getByRole("button", { name: "All (1)" }).click();
  await expect(page).toHaveURL(new RegExp(`/attention\\?ask=${id}-1$`));
  await expect(page).toHaveTitle("(1) Sameboard");
  await expect(page.getByRole("link", { name: /^Attention/ }).locator("[data-field=waiting]")).toHaveText("1");

  await typeInBox(picked.getByRole("textbox"), "tea");
  await picked.getByRole("button", { name: "Send" }).click();
  await expect(first).toHaveCount(0);
  // The agent was resumed with the answer and asks again; the new ask takes the pane, at the place of the one answered.
  await expect(ask(page, `${id}-2`)).toBeVisible({ timeout: 30_000 });
  await expect(pane(page, `${id}-2`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/attention\\?ask=${id}-2$`));
  await expect(page).toHaveTitle("(1) Sameboard");
  expect(sw("ask", "show", `${id}-1`)).toContain("tea");
  expect(await kept(page)).toBe(true);
  expect(problems).toEqual([]);
  sw("task", "close", String(id));
  await expect(page).toHaveTitle("Sameboard");
});

test("Approve sends the answer Approved., and Close task closes the task as Done once confirmed", async ({ page }) => {
  const problems = watch(page);
  const id = create("Report when done");
  await page.goto(`${daemon.url}/attention`);
  const first = ask(page, `${id}-1`);
  await (await open(page, `${id}-1`)).getByRole("button", { name: "Approve" }).click();
  await expect(first).toHaveCount(0);
  expect(sw("ask", "show", `${id}-1`)).toContain("Approved.");

  // The same box on the task page, in the callout under the ask that came next.
  await page.goto(`${daemon.url}/tasks/${id}`);
  const next = ask(page, `${id}-2`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await expect(next.getByText("Waiting for you")).toBeVisible({ timeout: 30_000 });
  await box.getByRole("button", { name: "Close task" }).click();
  await expect(box.getByText(`Close default#${id} as Done?`)).toBeVisible();
  expect(sw("task", "list")).toContain(`default#${id}  attention`);
  await box.getByRole("button", { name: "Close as Done" }).click();
  await expect(page.locator("[data-field=state]")).toHaveText("Done");
  await expect(next.getByText("Never answered")).toBeVisible();
  await expect(page.getByRole("form")).toHaveCount(0);
  expect(sw("task", "list", "--all")).toContain(`default#${id}  done`);
  await expect(page).toHaveTitle(`default#${id} Report when done · Sameboard`);
  expect(problems).toEqual([]);
});

test("an ask answered from the CLI disappears from the page by itself", async ({ page }) => {
  const id = create("Cats or dogs");
  await page.goto(`${daemon.url}/attention`);
  const first = ask(page, `${id}-1`);
  await expect(first).toBeVisible();
  await mark(page);
  await typeInBox((await open(page, `${id}-1`)).getByRole("textbox"), "about to answer here");

  sw("task", "tell", String(id), "dogs");
  await expect(first).toHaveCount(0, { timeout: 30_000 });
  await expect(ask(page, `${id}-2`)).toBeVisible({ timeout: 30_000 });
  // The ask that came next is picked in its place, its box empty.
  await expect(pane(page, `${id}-2`).getByRole("textbox")).toHaveText("");
  expect(await kept(page)).toBe(true);
  sw("task", "close", String(id));
  await expect(page.getByText("Nothing is waiting for you.")).toBeVisible({ timeout: 30_000 });
});

test("opening Close task's confirmation in a low window puts the focus on Cancel without moving the page", async ({ page }) => {
  const id = create("Ask me once");
  // Opened once it waits: a task nothing was said on opens on its description.
  await expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  attention`);
  // Low enough for this short page to scroll, Close task at the window's foot.
  await page.setViewportSize({ width: 1440, height: 300 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  const close = box.getByRole("button", { name: "Close task" });
  await expect(close).toBeVisible({ timeout: 30_000 });
  // The button at the window's foot, where the taller confirmation would be scrolled to.
  await close.evaluate((el) => el.scrollIntoView({ block: "end" }));
  const before = await page.evaluate(() => window.scrollY);
  await close.click();
  await page.waitForTimeout(300);
  await expect(box.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
  await page.keyboard.press("Escape");
  await expect(close).toBeFocused();
});
