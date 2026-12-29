import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The page shows the daemon's notifications through the browser's Notifications API. The
// browser is given the permission, and the `Notification` constructor is replaced by one that
// records what it is given, so that a flow sees each notification and can click it, and fires
// `show` after it as a browser does (or `error`, when a flow sets `notificationOutcome`); the
// banner itself is the developer's to see.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);
const FAKE_NOTIFIER = join(import.meta.dirname, "..", "test", "fixtures", "fake-notifier.mjs");

test.beforeAll(async () => {
  daemon = await startSameboard((home) => ({
    FAKE_AGENT_ASK: "Tea or coffee?",
    // On, through a command, so that no flow runs the Mac's osascript.
    SAMEBOARD_NOTIFY: "on",
    SAMEBOARD_NOTIFY_CMD: FAKE_NOTIFIER,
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
    class Recorder extends EventTarget {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, options: Record<string, unknown>) {
        super();
        Object.assign(this, options, { title });
        seen.push(this);
        const outcome = (window as unknown as { notificationOutcome?: string }).notificationOutcome ?? "show";
        setTimeout(() => this.dispatchEvent(new Event(outcome)), 5);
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
  await expect(page.getByTestId("notify-listening")).toContainText("Listening: this tab is connected to sameboard");
  await page.getByRole("button", { name: "Send a test notification" }).click();
  await expect(page.getByTestId("notify-test").getByRole("status")).toContainText("Shown by an open tab of this page: the browser confirmed it.");
  // The notify.command ran too (decision 6).
  await expect(page.getByTestId("notify-test").getByRole("status")).toContainText("your notify.command");
  expect(await seen(page)).toEqual([
    { title: "sameboard — test notification", body: "This is a test: your notifications work.", tag: "test", icon: "/notification-icon.png", renotify: true },
  ]);
  expect(notified().at(-1)).toEqual(["sameboard — test notification", "This is a test: your notifications work."]);
  const icon = await page.request.get(`${daemon.url}/notification-icon.png`);
  expect([icon.status(), icon.headers()["content-type"]]).toEqual([200, "image/png"]);

  await page.getByRole("link", { name: "Board" }).click();
  await expect(page).toHaveURL(`${daemon.url}/`);
  await click(page, 0);
  await expect(page).toHaveURL(`${daemon.url}/settings`);
});

test("a notification the browser does not confirm is not said to be shown: the line says what to check", async ({ page }) => {
  await page.goto(`${daemon.url}/settings`);
  await expect(page.getByTestId("notify-listening")).toContainText("Listening: this tab is connected to sameboard");
  await page.evaluate(() => Object.assign(window, { notificationOutcome: "error" }));
  await page.getByRole("button", { name: "Send a test notification" }).click();
  const line = page.getByTestId("notify-test").getByRole("status");
  await expect(line).toContainText("the browser did not confirm showing it");
  await expect(line).toContainText("macOS System Settings › Notifications");
  await expect(line).not.toContainText("Shown by an open tab");
  expect(await seen(page)).toHaveLength(1);
});

let asking = 0;

test("an ask is shown once with two tabs open, named by its task, and a click opens the task's page; only the tab with the lock asks the daemon", async ({ context, page }) => {
  const other = await context.newPage();
  // The requests each tab sends for notifications: only the one holding the Web Lock sends any.
  const polls = new Map<Page, number>([[page, 0], [other, 0]]);
  for (const tab of [page, other]) tab.on("request", (r) => r.url().endsWith("/api/notify/next") && polls.set(tab, polls.get(tab)! + 1));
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
  const idle = holder === page ? other : page;
  expect(polls.get(holder)).toBeGreaterThan(0);
  expect(polls.get(idle)).toBe(0);
  await click(holder, 0);
  await expect(holder).toHaveURL(`${daemon.url}/tasks/${id}`);
  await expect.poll(() => notified().some(([title]) => title === `default#${id} Drinks`)).toBe(true);
  await other.close();
  asking = id;
});

test("the same task's next ask replaces its notification, a failure and all quiet show too, and a click on all quiet opens Attention", async ({ page }) => {
  sw("config", "set", "notify.events", "ask,failure,dismissal,merged,quiet");
  await page.goto(`${daemon.url}/docs`);
  await expect(page.getByRole("link", { name: "Docs" })).toBeVisible();
  const byTag = async (tag: string) => (await seen(page)).filter((n) => n.tag === tag);

  // The task of the flow above asks again once answered: the same tag, so it replaces the first.
  sw("task", "tell", String(asking), "tea");
  await expect.poll(async () => (await byTag(`default#${asking}`)).length, { timeout: 60_000 }).toBe(1);
  sw("task", "tell", String(asking), "coffee");
  await expect.poll(async () => (await byTag(`default#${asking}`)).length, { timeout: 60_000 }).toBe(2);
  // Two notifications of one task, the second created with the first's tag and renotify: the browser replaces the first and says it again.
  for (const n of await byTag(`default#${asking}`)) {
    expect(n).toMatchObject({ title: `default#${asking} Drinks`, body: "Question — Tea or coffee?", renotify: true });
  }

  // A task whose directory is gone when it is made Ready fails at once: another task, another tag.
  const gone = join(daemon.home, "gone");
  mkdirSync(gone);
  const failing = Number(/#(\d+)/.exec(sw("task", "create", "--backlog", "--dir", gone, "--type", "investigator", "--title", "Build", "Build it"))![1]);
  rmSync(gone, { recursive: true });
  sw("task", "ready", String(failing));
  await expect.poll(async () => (await byTag(`default#${failing}`)).length, { timeout: 60_000 }).toBe(1);
  expect((await byTag(`default#${failing}`))[0]!.body).toMatch(/^Failed — /);

  // Nothing is left running: all quiet, linked to the Attention screen.
  await expect.poll(async () => (await byTag("quiet")).length, { timeout: 60_000 }).toBeGreaterThan(0);
  expect((await byTag("quiet"))[0]!.title).toBe("sameboard — all quiet");
  const all = await seen(page);
  await click(page, all.findIndex((n) => n.tag === "quiet"));
  // Attention opens on the one ask still waiting, the third of the task told twice above, and names it in the address.
  await expect(page).toHaveURL(`${daemon.url}/attention?ask=${asking}-3`);
  const index = all.findIndex((n) => n.tag === `default#${failing}`);
  await click(page, index);
  await expect(page).toHaveURL(`${daemon.url}/tasks/${failing}`);
});
