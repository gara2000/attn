import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Dragging a card between the Board's lanes with the mouse (S3 of dragging-tasks#476, task 479, ADR 0021): hand-written
// pointer events, driven here by Playwright's mouse (down, moves, up), the lanes that take the card read from the daemon.

let daemon: Sameboard;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSameboard();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-e2e-dir-")));
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

const created = (out: string): string => /#(\d+)/.exec(out)![1]!;
const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const cardOf = (page: Page, id: string) => page.locator(`li[data-task='${id}']`);
const notice = (page: Page) => page.getByRole("alert", { name: "Move refused" });

/** Presses the card, moves past the threshold, then over the target's heading (in view whatever the lane's height). */
async function pickUp(page: Page, card: Locator, target: Locator) {
  const from = (await card.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 14);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + 24, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + 16, { steps: 8 });
}
async function dragTo(page: Page, card: Locator, target: Locator) {
  await pickUp(page, card, target);
  await page.mouse.up();
}

test("a click on a card still opens its task", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Opened by a click", "x"));
  await page.goto(daemon.url);
  await cardOf(page, id).getByRole("link", { name: "Opened by a click" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}`));
  daemon.sw("task", "close", id);
});

test("a card's ⋯ still opens its menu, and a press on it starts no drag", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Its menu", "x"));
  await page.goto(daemon.url);
  await cardOf(page, id).getByRole("button", { name: `Menu of default#${id}` }).click();
  await expect(page.getByText(`Actions for default#${id}`)).toBeVisible();
  await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
  daemon.sw("task", "close", id);
});

test("moves an agent's Backlog card to Ready and back to the Backlog, never started", async ({ page }) => {
  // Held by a Backlog task, so that the daemon never starts it once Ready.
  const base = created(daemon.sw("task", "create", "--type", "investigator", "--backlog", "--dir", dir, "--title", "The base", "x"));
  const id = created(daemon.sw("task", "create", "--type", "investigator", "--backlog", "--dir", dir, "--depends-on", base, "--title", "Agent's to move", "y"));
  await page.goto(daemon.url);
  const card = cardOf(page, id);
  await dragTo(page, card, lane(page, "Ready"));
  await expect(lane(page, "Ready").locator(`li[data-task='${id}']`)).toBeVisible();
  await dragTo(page, card, lane(page, "Backlog"));
  await expect(lane(page, "Backlog").locator(`li[data-task='${id}']`)).toBeVisible();
  expect(daemon.sw("task", "show", id)).toContain("Put back to Backlog by you");
  daemon.sw("task", "close", id);
  daemon.sw("task", "close", base);
});

test("moves a human card Backlog → Doing, Doing → Ready, Ready → Doing, Doing → Backlog", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Mine to move", "y"));
  await page.goto(daemon.url);
  const card = cardOf(page, id);
  for (const to of ["Doing", "Ready", "Doing", "Backlog"]) {
    await dragTo(page, card, lane(page, to));
    await expect(lane(page, to).locator(`li[data-task='${id}']`), to).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
  }
  const shown = daemon.sw("task", "show", id);
  expect(shown).toContain("Started by you");
  expect(shown).toContain("Put back to Backlog by you");
  daemon.sw("task", "close", id);
});

test("an agent's Ready card dropped on Doing stays, and the notice says why until it is dismissed", async ({ page }) => {
  const base = created(daemon.sw("task", "create", "--type", "investigator", "--backlog", "--dir", dir, "--title", "Its base", "x"));
  const id = created(daemon.sw("task", "create", "--type", "investigator", "--ready", "--dir", dir, "--depends-on", base, "--title", "Not started by you", "y"));
  await page.goto(daemon.url);
  await dragTo(page, cardOf(page, id), lane(page, "Doing"));
  await expect(notice(page)).toContainText("Not moved to Doing");
  await expect(notice(page)).toContainText(`default#${id} Not started by you`);
  await expect(notice(page).locator("[data-field=reason]")).toHaveText("The daemon starts an agent's task when it is Ready: no drop starts it.");
  await expect(lane(page, "Ready").locator(`li[data-task='${id}']`)).toBeVisible();
  await notice(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(notice(page)).toHaveCount(0);
  daemon.sw("task", "close", id);
  daemon.sw("task", "close", base);
});

test("Escape ends a drag and changes nothing", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Escaped", "y"));
  await page.goto(daemon.url);
  const drops: string[] = [];
  page.on("request", (r) => r.url().includes("/drop") && drops.push(r.url()));
  await pickUp(page, cardOf(page, id), lane(page, "Ready"));
  await expect(page.locator("[data-drag-ghost]")).toHaveCount(1);
  await expect(lane(page, "Ready")).toHaveClass(/drop-open/);
  await expect(lane(page, "Merging")).toHaveClass(/drop-closed/);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
  await page.mouse.up();
  await expect(lane(page, "Backlog").locator(`li[data-task='${id}']`)).toBeVisible();
  // Still on the Board: the release after Escape opened nothing.
  await expect(page).not.toHaveURL(/\/tasks\//);
  expect(drops).toEqual([]);
  daemon.sw("task", "close", id);
});

test("a drop on the card's own lane sends nothing and says nothing", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Stays put", "y"));
  await page.goto(daemon.url);
  const drops: string[] = [];
  page.on("request", (r) => r.url().includes("/drop") && drops.push(r.url()));
  await dragTo(page, cardOf(page, id), lane(page, "Backlog"));
  await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
  await expect(lane(page, "Backlog").locator(`li[data-task='${id}']`)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/tasks\//);
  expect(drops).toEqual([]);
  daemon.sw("task", "close", id);
});

const bar = (page: Page) => page.getByRole("group", { name: "Close by dropping" });
const target = (page: Page, name: "Done" | "Dropped") => bar(page).getByRole("group", { name, exact: true });
const confirm = (page: Page, name: "Confirm close" | "Confirm drop") => page.getByRole("dialog", { name });

test("the close bar shows during a drag, whether Closed shows or not, and is gone after", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Barred", "y"));
  await page.goto(daemon.url);
  await expect(bar(page)).toHaveCount(0);
  await pickUp(page, cardOf(page, id), lane(page, "Ready"));
  await expect(bar(page)).toBeVisible();
  await expect(target(page, "Done")).toHaveClass(/drop-open/);
  await expect(target(page, "Dropped")).toHaveClass(/drop-open/);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(bar(page)).toHaveCount(0);
  daemon.sw("task", "close", id);
});

test("an agent's Backlog card dropped on Done is closed once confirmed", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "investigator", "--backlog", "--dir", dir, "--title", "To close", "x"));
  await page.goto(daemon.url);
  await pickUp(page, cardOf(page, id), lane(page, "Ready"));
  const done = (await target(page, "Done").boundingBox())!;
  await page.mouse.move(done.x + done.width / 2, done.y + done.height / 2, { steps: 6 });
  await expect(target(page, "Done")).toHaveClass(/drop-over/);
  await page.mouse.up();
  const dialog = confirm(page, "Confirm close");
  await expect(dialog).toContainText(`Close default#${id} as Done?`);
  await expect(dialog).toContainText("To close");
  expect(daemon.sw("task", "show", id)).toMatch(/^Task default#\d+ · backlog/);
  await dialog.getByRole("button", { name: "Yes, close as Done" }).click();
  await expect(cardOf(page, id)).toHaveCount(0);
  expect(daemon.sw("task", "show", id)).toMatch(/^Task default#\d+ · done/);
});

test("a human Doing card dropped on Dropped is dropped once confirmed", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "To drop", "y"));
  daemon.sw("task", "start", id);
  await page.goto(daemon.url);
  await pickUp(page, cardOf(page, id), lane(page, "Ready"));
  const dropped = (await target(page, "Dropped").boundingBox())!;
  await page.mouse.move(dropped.x + dropped.width / 2, dropped.y + dropped.height / 2, { steps: 6 });
  await page.mouse.up();
  const dialog = confirm(page, "Confirm drop");
  await expect(dialog).toContainText(`Drop default#${id}? It closes as Dropped.`);
  await dialog.getByRole("button", { name: "Yes, drop" }).click();
  await expect(cardOf(page, id)).toHaveCount(0);
  expect(daemon.sw("task", "show", id)).toMatch(/^Task default#\d+ · dropped/);
});

test("cancelling the confirmation, by its button or Escape, changes nothing", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Kept", "y"));
  await page.goto(daemon.url);
  const drops: string[] = [];
  page.on("request", (r) => r.url().includes("/drop") && drops.push(r.url()));
  for (const how of ["button", "Escape"]) {
    await pickUp(page, cardOf(page, id), lane(page, "Ready"));
    const done = (await target(page, "Done").boundingBox())!;
    await page.mouse.move(done.x + done.width / 2, done.y + done.height / 2, { steps: 6 });
    await page.mouse.up();
    const dialog = confirm(page, "Confirm close");
    await expect(dialog).toBeVisible();
    if (how === "button") await dialog.getByRole("button", { name: "Cancel" }).click();
    else await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(lane(page, "Backlog").locator(`li[data-task='${id}']`)).toBeVisible();
  }
  expect(drops).toEqual([]);
  daemon.sw("task", "close", id);
});

test("with Closed shown, its Done and Dropped lanes take a drop with the same confirmation, and a Done card is refused on Dropped", async ({ page }) => {
  const id = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Closed lane", "y"));
  const old = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Already done", "y"));
  daemon.sw("task", "close", old);
  // Tall enough to see Closed's lanes beside the card, so that the pointer can reach them.
  await page.setViewportSize({ width: 1280, height: 1800 });
  await page.goto(`${daemon.url}/?closed=1`);
  await expect(cardOf(page, old)).toBeVisible();
  await dragTo(page, cardOf(page, id), lane(page, "Dropped"));
  const dialog = confirm(page, "Confirm drop");
  await expect(dialog).toContainText(`Drop default#${id}`);
  await dialog.getByRole("button", { name: "Yes, drop" }).click();
  await expect(lane(page, "Dropped").locator(`li[data-task='${id}']`)).toBeVisible();
  // A Done card on Dropped: the daemon's sentence in the notice, no confirmation.
  // Earlier flows' closed cards lengthen Closed: the card is brought into view, and held over itself until the bar's Dropped is reached.
  await cardOf(page, old).scrollIntoViewIfNeeded();
  await pickUp(page, cardOf(page, old), cardOf(page, old));
  const dropped = (await target(page, "Dropped").boundingBox())!;
  await page.mouse.move(dropped.x + dropped.width / 2, dropped.y + dropped.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(notice(page)).toContainText("Not moved to Dropped");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(lane(page, "Done").locator(`li[data-task='${old}']`)).toBeVisible();
});

test("dragging near the window's bottom edge scrolls the Board", async ({ page }) => {
  const ids = Array.from({ length: 12 }, (_, i) => created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", `Tall ${i}`, "y")));
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(daemon.url);
  const card = cardOf(page, ids[0]!);
  await pickUp(page, card, lane(page, "Ready"));
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  // Away from the close bar, which sits at the window's centre and holds the scroll still.
  await page.mouse.move(100, 595, { steps: 4 });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  for (const id of ids) daemon.sw("task", "close", id);
});

test.describe("with an agent at work", () => {
  let busy: Sameboard;
  test.beforeAll(async () => {
    // One agent at a time: the first task's runs end without asking (resumed twice, then Failed), the second's works on (Doing),
    // so a retried task waits in Ready.
    busy = await startSameboard((home) => ({
      SAMEBOARD_MAX_AGENTS: "1",
      FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
      FAKE_AGENT_RUNS: JSON.stringify([{}, {}, {}, { sleepMs: 600_000 }]),
    }));
  });
  test.afterAll(async () => {
    await busy.stop();
  });

  test("an agent's Doing card dropped on Merging stays, the notice saying why; a Failed card dropped on Ready is retried; the Doing card dropped on Done is refused with no confirmation", async ({ page }) => {
    const failed = created(busy.sw("task", "create", "--type", "investigator", "--dir", dir, "--title", "It failed", "x"));
    await expect.poll(() => busy.sw("task", "show", failed), { timeout: 30_000 }).toMatch(/^Task default#\d+ · failed/);
    const doing = created(busy.sw("task", "create", "--type", "investigator", "--dir", dir, "--title", "At work", "y"));
    await expect.poll(() => busy.sw("task", "show", doing), { timeout: 30_000 }).toMatch(/^Task default#\d+ · doing/);
    await page.goto(busy.url);

    await dragTo(page, cardOf(page, doing), lane(page, "Merging"));
    await expect(notice(page)).toContainText("Not moved to Merging");
    await expect(notice(page)).toContainText(`default#${doing} At work`);
    await expect(notice(page).locator("[data-field=reason]")).toHaveText("No drop puts a task in Merging: a task is there because its pull request is approved; approve it on its page.");
    await expect(lane(page, "Doing").locator(`li[data-task='${doing}']`)).toBeVisible();

    // Another drag takes the notice away; Failed → Ready is Retry.
    await dragTo(page, cardOf(page, failed), lane(page, "Ready"));
    await expect(notice(page)).toHaveCount(0);
    await expect(lane(page, "Ready").locator(`li[data-task='${failed}']`)).toBeVisible();
    await expect(page.getByRole("region", { name: "Failed" })).toHaveCount(0);
    // The same card dropped on the close bar's Done: the daemon's sentence in the notice, no confirmation (task 480).
    await pickUp(page, cardOf(page, doing), lane(page, "Ready"));
    await expect(target(page, "Done")).toHaveClass(/drop-closed/);
    const done = (await target(page, "Done").boundingBox())!;
    await page.mouse.move(done.x + done.width / 2, done.y + done.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(notice(page)).toContainText("Not moved to Done");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(lane(page, "Doing").locator(`li[data-task='${doing}']`)).toBeVisible();
  });

});
