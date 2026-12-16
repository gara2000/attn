import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startAttn, type Attn } from "./attn.js";

// The page shows the daemon's notifications through the browser's Notifications API. The
// browser is given the permission, and the `Notification` constructor is replaced by one that
// records what it is given, so that a flow sees each notification and can click it; the banner
// itself is the developer's to see.

let daemon: Attn;
const sw = (...args: string[]) => daemon.sw(...args);
const FAKE_NOTIFIER = join(import.meta.dirname, "..", "test", "fixtures", "fake-notifier.mjs");

test.beforeAll(async () => {
  daemon = await startAttn((home) => ({
    FAKE_AGENT_ASK: "Tea or coffee?",
    // On, through a command, so that no flow runs the Mac's osascript.
    ATTN_NOTIFY: "on",
    ATTN_NOTIFY_CMD: FAKE_NOTIFIER,
    FAKE_NOTIFIER_RECORD: join(home, "notified.jsonl"),
  }));
});
test.afterAll(() => daemon.stop());
test.describe.configure({ mode: "serial" });
test.use({ permissions: ["notifications"] });

interface Seen {
  title: string;
  body: string;
  tag: string;
  icon: string;
  renotify: boolean;
}

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const seen: unknown[] = [];
    class Recorder {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, options: Record<string, unknown>) {
        Object.assign(this, options, { title });
        seen.push(this);
      }
      close() {}
    }
    Object.assign(window, { Notification: Recorder, seen });
  });
});

const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: Seen[] }).seen.map(({ title, body, tag, icon, renotify }) => ({ title, body, tag, icon, renotify })));
const click = (page: Page, index: number) => page.evaluate((i) => (window as unknown as { seen: { onclick(): void }[] }).seen[i]!.onclick(), index);
const notified = () => readFileSync(join(daemon.home, "notified.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);

test("the Settings screen shows the browser's state, and a test notification is shown by the tab, a click landing on Settings", async ({ page }) => {
  await page.goto(`${daemon.url}/settings`);
  await expect(page.getByTestId("notify-browser")).toContainText("allowed");
  await page.getByRole("button", { name: "Send a test notification" }).click();
  await expect(page.getByTestId("notify-test").getByRole("status")).toContainText("Shown by an open tab of this page.");
  // The notify.command ran too (decision 6).
  await expect(page.getByTestId("notify-test").getByRole("status")).toContainText("your notify.command");
  expect(await seen(page)).toEqual([
    { title: "attn — test notification", body: "This is a test: your notifications work.", tag: "test", icon: "/notification-icon.png", renotify: true },
  ]);
  expect(notified().at(-1)).toEqual(["attn — test notification", "This is a test: your notifications work."]);
  const icon = await page.request.get(`${daemon.url}/notification-icon.png`);
  expect([icon.status(), icon.headers()["content-type"]]).toEqual([200, "image/png"]);

  await page.getByRole("link", { name: "Board" }).click();
  await expect(page).toHaveURL(`${daemon.url}/`);
  await click(page, 0);
  await expect(page).toHaveURL(`${daemon.url}/settings`);
});

test("an ask is shown once with two tabs open, named by its task, and a click opens the task's page", async ({ context, page }) => {
  const other = await context.newPage();
  await page.goto(`${daemon.url}/`);
  await other.goto(`${daemon.url}/docs`);
  // Both tabs have loaded, so both could show it; one holds the lock.
  await expect(page.getByRole("link", { name: "Board" })).toBeVisible();
  await expect(other.getByRole("link", { name: "Docs" })).toBeVisible();
  const said = /#(\d+)/.exec(sw("task", "create", "--type", "investigator", "--title", "Drinks", "Ask me tea or coffee"));
  const id = Number(said![1]);
  const all = async () => [...(await seen(page)), ...(await seen(other))];
  await expect.poll(async () => (await all()).length, { timeout: 60_000 }).toBe(1);
  // Still one a moment later: no second tab shows it.
  await page.waitForTimeout(1000);
  const shown = await all();
  expect(shown).toEqual([
    { title: `default#${id} Drinks`, body: "Question — Tea or coffee?", tag: `default#${id}`, icon: "/notification-icon.png", renotify: true },
  ]);
  const holder = (await seen(page)).length === 1 ? page : other;
  await click(holder, 0);
  await expect(holder).toHaveURL(`${daemon.url}/tasks/${id}`);
  await expect.poll(() => notified().some(([title]) => title === `default#${id} Drinks`)).toBe(true);
  await other.close();
});
