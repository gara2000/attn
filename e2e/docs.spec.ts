import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

let daemon: Sameboard;
test.beforeAll(async () => {
  daemon = await startSameboard();
});
test.afterAll(() => daemon.stop());

test("a doc written in the page is a doc for the CLI, and the page follows a doc written from the CLI", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const { url, sw } = daemon;
  sw("project", "add", "demo");

  await page.goto(`${url}/docs?project=demo`);
  await expect(page.getByText("No project docs yet.")).toBeVisible();

  // Write one in the page, through New doc, with a look at the preview beside it, then alone.
  await page.getByRole("link", { name: "New doc" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Notes");
  await page.getByRole("textbox", { name: "Text (Markdown)" }).fill("Some **notes**.\n\n```\nA ──▶ B\n      │\n      ▼\n      C\n```");
  // Side by side: the preview follows the text; Preview shows it alone.
  await expect(page.locator("[data-preview] strong")).toHaveText("notes");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("textbox", { name: "Text (Markdown)" })).toHaveCount(0);
  await expect(page.locator("[data-preview] strong")).toHaveText("notes");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Notes" })).toBeVisible();
  await expect(page.locator(".markdown pre")).toHaveText("A ──▶ B\n      │\n      ▼\n      C");

  // The CLI sees it, as the developer wrote it.
  expect(sw("doc", "list", "--project", "demo")).toMatch(/^1\s+Notes\s+demo\s/m);
  expect(sw("doc", "show", "1")).toContain("last written by developer");

  // A doc written from the CLI appears in the list by itself.
  await page.getByRole("link", { name: "Docs of demo" }).click();
  await expect(page.locator("[data-doc]")).toHaveCount(1);
  const dir = mkdtempSync(join(tmpdir(), "sameboard-e2e-doc-"));
  try {
    writeFileSync(join(dir, "roadmap.md"), "# Roadmap\n\nFirst A, then B.");
    sw("doc", "add", "--project", "demo", "--title", "Roadmap", "--file", join(dir, "roadmap.md"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await expect(page.locator("[data-doc] [data-field=title]")).toHaveText(["Roadmap", "Notes"], { timeout: 30_000 });
  expect(problems).toEqual([]);
});

test("a doc picked in the tree opens at its top, the tree staying where it was", async ({ page }) => {
  const { url, sw } = daemon;
  sw("project", "add", "reading");
  const dir = mkdtempSync(join(tmpdir(), "sameboard-e2e-doc-"));
  try {
    writeFileSync(join(dir, "long.md"), Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n"));
    // Enough docs that the tree scrolls in its own box at this height.
    for (let i = 1; i <= 30; i++) sw("doc", "add", "--project", "reading", "--title", `Note ${String(i).padStart(2, "0")}`, "--file", join(dir, "long.md"));
    sw("doc", "add", "--project", "reading", "--title", "Long", "--file", join(dir, "long.md"));
    sw("doc", "add", "--project", "reading", "--title", "Other", "--file", join(dir, "long.md"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(`${url}/docs?project=reading`);
  const tree = page.getByRole("region", { name: "Project docs" });
  const pane = page.locator('aside[aria-label="Docs of the project"] > div').nth(1);
  const paneTop = () => pane.evaluate((e) => e.scrollTop);
  // The tree is longer than the window, and the page no taller than the window: nothing of the tree stretches it.
  await expect(tree.getByRole("link", { name: "Note 01" })).toBeAttached();
  expect(await pane.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(600);
  // Other is read once first, so that it is in the page's cache and opens without a "Loading…" in between.
  await tree.getByRole("link", { name: "Other" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Other" })).toBeVisible();
  await tree.getByRole("link", { name: "Long" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Long" })).toBeVisible();
  // The tree scrolled in its own box, down to an old note, and the doc down a long way in the window.
  await pane.evaluate((e) => e.scrollTo(0, e.scrollHeight));
  await expect.poll(paneTop).toBeGreaterThan(100);
  const treeAt = await paneTop();
  await page.evaluate(() => window.scrollTo(0, 3000));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  // The tree is pinned: a note's link is still at hand; the next doc starts at its top, and the tree stays where it was.
  const note = tree.getByRole("link", { name: "Note 01" });
  await expect(note).toBeInViewport();
  await note.click();
  await expect(page.getByRole("heading", { level: 1, name: "Note 01" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(note).toHaveAttribute("aria-current", "page");
  expect(Math.abs((await paneTop()) - treeAt)).toBeLessThanOrEqual(1);
  // The keyboard in the tree does nothing to the doc: a Tab onto a row leaves the window where it is.
  await page.evaluate(() => window.scrollTo(0, 1500));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  const before = await page.evaluate(() => window.scrollY);
  await page.getByRole("combobox", { name: "Project" }).focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.closest("[data-doc]") !== null)).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});

test("each row the keyboard reaches in the tree shows its whole ring, the tree scrolling by itself", async ({ page }) => {
  const { url, sw } = daemon;
  sw("project", "add", "keys");
  const dir = mkdtempSync(join(tmpdir(), "sameboard-e2e-doc-"));
  try {
    writeFileSync(join(dir, "d.md"), "Text.");
    for (let i = 1; i <= 40; i++) sw("doc", "add", "--project", "keys", "--title", `Key ${String(i).padStart(2, "0")}`, ...(i % 4 === 0 ? ["--folder", "f"] : []), "--file", join(dir, "d.md"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(`${url}/docs?project=keys`);
  const rows = page.locator("[data-doc] a, [data-folder] summary");
  await expect(rows).toHaveCount(41);
  // The ring is 2 px wide, 2 px off the row: it must lie wholly inside the tree's scrolling box.
  const ringInside = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const box = el.closest<HTMLElement>('aside[aria-label="Docs of the project"] > div:nth-of-type(2)');
      if (box === null) return "outside the tree";
      const b = box.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const top = b.top + box.clientTop;
      const bottom = top + box.clientHeight;
      return r.top - 4 >= top - 0.5 && r.bottom + 4 <= bottom + 0.5 ? "whole" : `cut: ring ${r.top - 4}..${r.bottom + 4}, box ${top}..${bottom}`;
    });
  await page.getByRole("link", { name: "New doc" }).focus();
  for (let i = 0; i < 41; i++) {
    await page.keyboard.press("Tab");
    expect(await ringInside(), `forward, row ${i + 1}`).toBe("whole");
  }
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await ringInside(), `backward, row ${40 - i}`).toBe("whole");
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  // The row just above the doc open: its ring's bottom side is drawn over the marked row, not under its ground.
  await page.locator("[data-doc] a").nth(5).click();
  await expect(page.locator("[data-doc] a[aria-current=page]")).toHaveCount(1);
  const above = page.locator("[data-doc] a").nth(4);
  await above.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(above).toBeFocused();
  const row = (await above.boundingBox())!;
  // The strip where the ring's bottom side lies (2 px under the row, 2 px wide), with the ring and without it.
  const strip = { x: row.x + 8, y: row.y + row.height + 2, width: row.width - 16, height: 2 };
  const ringed = await page.screenshot({ clip: strip });
  await above.evaluate((e) => (e as HTMLElement).blur());
  const bare = await page.screenshot({ clip: strip });
  expect(ringed.equals(bare)).toBe(false);
});

test("a doc opened by its address while another project's tree shows names no other project, and shows no other tree", async ({ page }) => {
  const { url, sw } = daemon;
  sw("project", "add", "first");
  sw("project", "add", "second");
  const dir = mkdtempSync(join(tmpdir(), "sameboard-e2e-doc-"));
  let other = 0;
  try {
    writeFileSync(join(dir, "d.md"), "Text.");
    sw("doc", "add", "--project", "first", "--title", "First's doc", "--file", join(dir, "d.md"));
    other = Number(/(\d+)/.exec(sw("doc", "add", "--project", "second", "--title", "Second's doc", "--file", join(dir, "d.md")))![1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await page.goto(`${url}/docs?project=first`);
  await page.getByRole("region", { name: "Project docs" }).getByRole("link", { name: "First's doc" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "First's doc" })).toBeVisible();
  // The other project's doc is slow to come; it is opened inside the page (not by a reload), as a link elsewhere would.
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(`**/api/docs/${other}`, async (route) => {
    await held;
    await route.continue();
  });
  await page.evaluate((path) => {
    history.pushState({}, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, `/docs/${other}`);
  await expect(page.getByText("Loading…").first()).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveCount(0);
  await expect(page.locator("[data-doc]")).toHaveCount(0);
  release();
  await expect(page.getByRole("heading", { level: 1, name: "Second's doc" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveValue("second");
});

test("the editor puts the preview beside the text from a 40 rem form, and under it below", async ({ page }) => {
  const { url, sw } = daemon;
  sw("project", "add", "wide");
  // The form is the page's content less 80 px of padding; the content is the window less the sidebar (240 px) and, from
  // 1024 px, the tree (288 px): 1248 px of window is a form of 640 px = 40 rem, and 960 px (the tree above) is 640 px too.
  const columns = async () =>
    page.evaluate(() => {
      const box = document.querySelector("textarea")!.getBoundingClientRect();
      const preview = document.querySelector("[data-preview]")!.getBoundingClientRect();
      const form = document.querySelector("form")!.getBoundingClientRect();
      return { beside: Math.abs(box.top - preview.top) < 2, form: Math.round(form.width), box: Math.round(box.width), sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth };
    });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${url}/docs/new?project=wide`);
  await page.getByRole("textbox", { name: "Title" }).fill("Long");
  const lines = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of a long text, with **bold** words.`).join("\n\n");
  const text = page.getByRole("textbox", { name: "Text (Markdown)" });
  await text.fill(lines);
  expect(await columns()).toMatchObject({ beside: true, form: 832, box: 408, sideways: false });
  // Typing at the end of a long text keeps the caret in the box.
  await text.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = el.scrollHeight;
  });
  await page.keyboard.type("\n\nThe last words.");
  await expect(page.locator("[data-preview]")).toContainText("The last words.");
  // The switch is at a form of 40 rem: 639 px stacked, 640 px beside, whatever width gives it.
  for (const [width, form, beside] of [[1247, 639, false], [1248, 640, true], [1100, 492, false], [1023, 703, true], [960, 640, true]] as const) {
    await page.setViewportSize({ width, height: 900 });
    expect(await columns(), `at ${width} px`).toMatchObject({ beside, form, sideways: false });
  }
  // Save and Cancel stay reachable at 400 high, stacked.
  await page.setViewportSize({ width: 1100, height: 400 });
  await page.getByRole("button", { name: "Save" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Save" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "Cancel" })).toBeInViewport();
});

test("switching between Write and Side by side keeps the caret and the box's scroll", async ({ page }) => {
  const { url, sw } = daemon;
  sw("project", "add", "carets");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${url}/docs/new?project=carets`);
  const text = page.getByRole("textbox", { name: "Text (Markdown)" });
  await text.fill(Array.from({ length: 200 }, (_, i) => `Line ${i + 1} of a long text.`).join("\n"));
  const place = () => text.evaluate((el: HTMLTextAreaElement) => ({ caret: el.selectionStart, scroll: el.scrollTop }));
  await text.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(2000, 2000);
    el.scrollTop = 600;
  });
  const start = await place();
  expect(start.scroll).toBeGreaterThan(300);
  for (const view of ["Write", "Side by side", "Write", "Side by side"]) {
    await page.getByRole("button", { name: view, exact: true }).click();
    expect(await place(), `after ${view}`).toEqual(start);
  }
  // Through Preview alone and back, the caret and the scroll too.
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(text).toHaveCount(0);
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  expect(await place(), "after Preview").toEqual(start);
});

test("the editor's preview is a named region, and the segments' ring is whole on every side", async ({ page }) => {
  const { url, sw } = daemon;
  sw("project", "add", "rings");
  await page.goto(`${url}/docs/new?project=rings`);
  await expect(page.getByRole("region", { name: "Preview of the text" })).toBeVisible();
  // Each segment focused by the keyboard with each other pressed: its ring is drawn over its neighbours (z-index above them).
  for (const pressed of ["Write", "Side by side", "Preview"]) {
    await page.getByRole("button", { name: pressed, exact: true }).click();
    for (const focused of ["Write", "Side by side", "Preview"]) {
      await page.getByRole("button", { name: focused, exact: true }).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const z = await page.evaluate(() => {
        const el = document.activeElement!;
        return { z: getComputedStyle(el).zIndex, outline: getComputedStyle(el).outlineStyle };
      });
      expect(z, `${focused} focused, ${pressed} pressed`).toEqual({ z: "10", outline: "solid" });
    }
  }
});
