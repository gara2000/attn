import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSwitch, type Switch } from "./switch.js";

// A task's doc opens in a viewer over the task page, in a real browser: only there do the modal
// dialog, Escape, the backdrop, Back and the page's scroll position behave as they do for a person.

let daemon: Switch;
let id: number;
let plan: number;

test.beforeAll(async () => {
  daemon = await startSwitch({ FAKE_AGENT_ASK: "Is the plan right?" });
  const long = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of a long description.`).join("\n\n");
  id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigation", `# Viewer task\n\n${long}`))![1]);
  const dir = mkdtempSync(join(tmpdir(), "switch-e2e-viewer-"));
  try {
    const body = Array.from({ length: 150 }, (_, i) => `Step ${i + 1} of the plan.`).join("\n\n");
    writeFileSync(join(dir, "plan.md"), `# Plan\n\n${body}`);
    plan = Number(/(\d+)/.exec(daemon.sw("doc", "add", "--task", String(id), "--title", "Plan", "--file", join(dir, "plan.md")))![1]);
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

/** The task page, waiting on its ask, scrolled down part of the way. */
async function openTask(page: Page): Promise<number> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.locator("[data-box]")).toBeVisible({ timeout: 10_000 });
  // The long description, clipped once the task has asked, opened whole so that the page is tall.
  await page.getByRole("region", { name: "Description" }).getByRole("button", { name: "Show all" }).click();
  await page.evaluate(() => window.scrollTo(0, 900));
  await expect.poll(() => scrollY(page)).toBe(900);
  return 900;
}

test("a doc of the list opens over the page, its header in view at the end of a long doc", async ({ page }) => {
  const problems = watch(page);
  const y = await openTask(page);
  const link = page.getByRole("region", { name: "Docs" }).getByRole("link", { name: "Plan" });
  await link.click();
  await expect(viewer(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?doc=${plan}$`));
  // The page behind does not scroll while the viewer is open.
  await page.mouse.wheel(0, 2000);
  await viewer(page).locator("[data-field=doc-body]").evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(viewer(page).getByText("Step 150 of the plan.")).toBeInViewport();
  await expect(viewer(page).getByRole("button", { name: "Close" })).toBeInViewport();
  await expect(viewer(page).getByRole("heading", { level: 2, name: "Plan" })).toBeInViewport();
  await expect(viewer(page).getByRole("button", { name: "Delete" })).toBeInViewport();
  await viewer(page).getByRole("button", { name: "Close" }).click();
  await expect(viewer(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));
  expect(await scrollY(page)).toBe(y);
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
    await expect(page, how).toHaveURL(new RegExp(`/tasks/${id}$`));
    expect(await scrollY(page), how).toBe(y);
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
  await openTask(page);
  const waiting = page.locator("[data-box]");
  await expect(waiting.locator("[data-field=docs-to-read]")).toHaveText("Docs: Plan");
  await waiting.getByRole("textbox").fill("Looks right, go ahead.");
  await waiting.getByRole("link", { name: "Plan" }).click();
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(waiting.getByRole("textbox")).toHaveValue("Looks right, go ahead.");
});

test("on the Attention queue a doc opens in the same viewer over the queue, and Escape closes it", async ({ page }) => {
  const problems = watch(page);
  await page.goto(`${daemon.url}/attention`);
  const entry = page.locator(`[data-ask^="${id}-"]`);
  await expect(entry).toBeVisible({ timeout: 10_000 });
  await entry.getByRole("textbox").fill("half an answer");
  await entry.locator("[data-field=docs]").getByRole("link", { name: "Plan" }).click();
  await expect(viewer(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/attention\\?doc=${plan}$`));
  await viewer(page).locator("[data-field=doc-body]").evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect(viewer(page).getByText("Step 150 of the plan.")).toBeInViewport();
  await expect(viewer(page).getByRole("heading", { level: 2, name: "Plan" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/attention$`));
  await expect(entry.getByRole("textbox")).toHaveValue("half an answer");
  expect(problems).toEqual([]);
});
