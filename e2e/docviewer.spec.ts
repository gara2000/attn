import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// A task's doc opens in a viewer over the task page, in a real browser: only there do the modal
// dialog, Escape, the backdrop, Back and the page's scroll position behave as they do for a person.

let daemon: Sameboard;
let id: number;
let plan: number;
let note: number;
let other: number;

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Is the plan right?" });
  const long = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of a long description.`).join("\n\n");
  id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", `# Viewer task\n\n${long}`))![1]);
  const dir = mkdtempSync(join(tmpdir(), "sameboard-e2e-viewer-"));
  try {
    const body = Array.from({ length: 150 }, (_, i) => `Step ${i + 1} of the plan.`).join("\n\n");
    writeFileSync(join(dir, "plan.md"), `# Plan\n\n${body}`);
    plan = Number(/(\d+)/.exec(daemon.sw("doc", "add", "--task", String(id), "--title", "Plan", "--file", join(dir, "plan.md")))![1]);
    // A doc of one line, on a task of its own: the viewer at its shortest.
    other = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "A task with a short doc"))![1]);
    writeFileSync(join(dir, "note.md"), "One line.");
    note = Number(/(\d+)/.exec(daemon.sw("doc", "add", "--task", String(other), "--title", "Note", "--file", join(dir, "note.md")))![1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test.afterAll(() => daemon.stop());

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

const viewer = (page: Page) => page.locator("dialog[data-viewer]");
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
/** The page's scroll offset may differ by a rounded pixel from the one set: layout under load shifts it. */
const SCROLL_SLACK = 1;
/** Waits for the page to be at `y`, within the slack, returning where it is. */
const expectScrollNear = async (page: Page, y: number, message?: string) =>
  expect.poll(() => scrollY(page).then((now) => (Math.abs(now - y) <= SCROLL_SLACK ? y : now)), { message }).toBe(y);

/** The task page, waiting on its ask, scrolled down part of the way. */
async function openTask(page: Page): Promise<number> {
  await page.setViewportSize({ width: 1280, height: 800 });
  // The view is settled when the page opens: opened once the agent has asked, it opens on the conversation.
  await expect.poll(() => daemon.sw("task", "show", String(id)), { timeout: 30_000 }).toMatch(/^Task default#\d+ · attention/);
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.locator("[data-box]")).toBeVisible({ timeout: 30_000 });
  // The long description, shown whole in the Description view, so that the page is tall.
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: /^Description/ }).click();
  // No scroll anchoring: a late layout change above (the description measured again, a refresh) must not move the offset set here.
  await page.evaluate(() => { document.documentElement.style.overflowAnchor = "none"; document.body.style.overflowAnchor = "none"; });
  await page.evaluate(() => document.fonts.ready);
  // The page is tall enough once the whole description is laid out; scroll only then, again if it moved.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(2500);
  await expect
    .poll(async () => {
      await page.evaluate(() => window.scrollTo(0, 900));
      return Math.abs((await scrollY(page)) - 900) <= SCROLL_SLACK;
    })
    .toBe(true);
  return 900;
}

test("a doc of the list opens over the page, its header in view at the end of a long doc", async ({ page }) => {
  const problems = watch(page);
  const y = await openTask(page);
  const link = page.getByRole("region", { name: "Docs" }).getByRole("link", { name: "Plan" });
  await link.click();
  await expect(viewer(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=description&doc=${plan}$`));
  // The page behind does not scroll while the viewer is open.
  await page.mouse.wheel(0, 2000);
  await viewer(page).locator("[data-field=doc-body]").evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(viewer(page).getByText("Step 150 of the plan.")).toBeInViewport();
  await expect(viewer(page).getByRole("button", { name: "Close" })).toBeInViewport();
  await expect(viewer(page).getByRole("heading", { level: 2, name: "Plan" })).toBeInViewport();
  await expect(viewer(page).getByRole("button", { name: "Delete" })).toBeInViewport();
  await viewer(page).getByRole("button", { name: "Close" }).click();
  await expect(viewer(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=description$`));
  await expectScrollNear(page, y);
  // Focus goes back to the link that opened it.
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Plan");
  expect(problems).toEqual([]);
});

test("Escape, a click outside and Back each close it, the page where it was", async ({ page }) => {
  const y = await openTask(page);
  const link = page.getByRole("region", { name: "Docs" }).getByRole("link", { name: "Plan" });
  const closers: [string, () => Promise<void>][] = [
    ["Escape", () => page.keyboard.press("Escape")],
    ["a click outside", () => page.mouse.click(10, 10)],
    ["Back", () => page.goBack().then(() => undefined)],
  ];
  for (const [how, close] of closers) {
    await link.click();
    await expect(viewer(page), how).toBeVisible();
    await close();
    await expect(viewer(page), how).toBeHidden();
    await expect(page, how).toHaveURL(new RegExp(`/tasks/${id}\\?view=description$`));
    await expectScrollNear(page, y, how);
  }
});

test("the address opens it, and a doc of no such task opens nothing", async ({ page }) => {
  await page.goto(`${daemon.url}/tasks/${id}?doc=${plan}`);
  await expect(viewer(page)).toBeVisible();
  await page.reload();
  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page).getByText("Step 1 of the plan.")).toBeVisible();
  await page.goto(`${daemon.url}/tasks/${id}?doc=${plan + 100}`);
  await expect(page.locator("header h1")).toHaveText(`default#${id}`);
  await expect(viewer(page)).toBeHidden();
});

test("the docs are named beside the answer box, and what was typed there stays while one is read", async ({ page }) => {
  // On the Conversation view, where the page opens once the task has asked: the box is in the open ask's panel.
  await page.setViewportSize({ width: 1280, height: 800 });
  // The view is settled when the page opens: opened once the agent has asked, it opens on the conversation.
  await expect.poll(() => daemon.sw("task", "show", String(id)), { timeout: 30_000 }).toMatch(/^Task default#\d+ · attention/);
  await page.goto(`${daemon.url}/tasks/${id}`);
  const waiting = page.locator("[data-box]");
  await expect(waiting).toBeVisible({ timeout: 30_000 });
  await expect(waiting.locator("[data-field=docs-to-read]")).toHaveText("Docs: Plan");
  await typeInBox(waiting.getByRole("textbox"), "Looks right, go ahead.");
  await waiting.getByRole("link", { name: "Plan" }).click();
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(waiting.getByRole("textbox")).toHaveText("Looks right, go ahead.");
});

test("on the Attention queue a doc opens in the same viewer over the queue, and Escape closes it", async ({ page }) => {
  const problems = watch(page);
  await page.goto(`${daemon.url}/attention`);
  await page.locator(`[data-ask^="${id}-"]`).getByRole("button").click({ timeout: 30_000 });
  const entry = page.locator(`[data-pane][data-open-ask^="${id}-"]`);
  await expect(entry).toBeVisible();
  await typeInBox(entry.getByRole("textbox"), "half an answer");
  // The doc is read in the pane first, in the address as `?read=`; the viewer opens from "Open in the viewer".
  await entry.locator("[data-field=docs]").getByRole("button", { name: "Plan" }).click();
  await expect(page).toHaveURL(new RegExp(`/attention\\?ask=${id}-\\d+&read=${plan}$`));
  await expect(entry.locator(`[data-reading="${plan}"]`)).toBeVisible();
  await expect(viewer(page)).toBeHidden();
  await entry.getByRole("link", { name: "Open in the viewer" }).click();
  await expect(viewer(page)).toBeVisible();
  // The viewer joins the ask picked and the doc read in the address.
  await expect(page).toHaveURL(new RegExp(`/attention\\?ask=${id}-\\d+&read=${plan}&doc=${plan}$`));
  await viewer(page).locator("[data-field=doc-body]").evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(viewer(page).getByText("Step 150 of the plan.")).toBeInViewport();
  await expect(viewer(page).getByRole("heading", { level: 2, name: "Plan" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/attention\\?ask=${id}-\\d+&read=${plan}$`));
  await expect(entry.getByRole("textbox")).toHaveText("half an answer");
  expect(problems).toEqual([]);
});

test("the viewer opened from the pane keeps the focus in it, reaches every button at a low window, and gives the focus back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto(`${daemon.url}/attention`);
  await page.locator(`[data-ask^="${id}-"]`).getByRole("button").click({ timeout: 30_000 });
  const entry = page.locator(`[data-pane][data-open-ask^="${id}-"]`);
  await entry.locator("[data-field=docs]").getByRole("button", { name: "Plan" }).click();
  const open = entry.getByRole("link", { name: "Open in the viewer" });
  await open.click();
  await expect(viewer(page)).toBeVisible();
  // Edit, Delete and Close are inside the window, whatever its height, and the text scrolls inside the dialog.
  await expect(viewer(page).getByRole("link", { name: "Edit" })).toBeInViewport({ ratio: 1 });
  for (const name of ["Delete", "Close"]) await expect(viewer(page).getByRole("button", { name })).toBeInViewport({ ratio: 1 });
  const body = viewer(page).locator("[data-field=doc-body]");
  expect(await body.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  // Tab never reaches the page behind: the focus is in the dialog, or leaves the page for the browser (the body), as in every modal dialog.
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest("dialog[data-viewer]") != null)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(open).toBeFocused();
});

test("Delete in the viewer asks in a popover: Cancel focused, Escape closes the popover alone, the focus back on Delete", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${other}?doc=${note}`);
  await expect(viewer(page)).toBeVisible({ timeout: 30_000 });
  const trigger = viewer(page).getByRole("button", { name: "Delete", exact: true });
  await trigger.click();
  const confirm = viewer(page).getByRole("group", { name: "Delete Note" });
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  // Wholly inside the dialog, which clips what overflows it, even over a doc of one line.
  const inside = await confirm.evaluate((e) => {
    const box = e.getBoundingClientRect();
    const dialog = e.closest("dialog")!.getBoundingClientRect();
    return box.top >= dialog.top && box.bottom <= dialog.bottom && box.left >= dialog.left && box.right <= dialog.right;
  });
  expect(inside).toBe(true);
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(viewer(page)).toBeVisible();
  await expect(trigger).toBeFocused();
  // A click on the popover's question keeps the focus in it: Escape still closes the popover alone.
  await trigger.click();
  await confirm.getByText(/for good\?/).click();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(viewer(page)).toBeVisible();
  await expect(trigger).toBeFocused();
  // A click outside the popover, in the dialog, cancels too, the focus back on Delete; then Escape closes the viewer, nothing deleted.
  await trigger.click();
  await expect(confirm).toBeVisible();
  await viewer(page).locator("[data-field=doc-body]").click();
  await expect(confirm).toBeHidden();
  await expect(viewer(page)).toBeVisible();
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  expect(daemon.sw("doc", "show", String(note))).toContain("One line.");
});
