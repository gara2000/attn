import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserNotices } from "../src/daemon/browser-notices.js";
import { createNotifier, plainNotification, sendTest, TAB_SHOWN, TAB_SHOWN_NO_SYSTEM, TAB_SILENT } from "../src/daemon/notify.js";

const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const test = plainNotification({ event: "test", title: "sameboard — test notification", message: "This is a test", pageUrl: "http://h:1", screen: "/settings" });

let dir: string;
let record: string;
let envRecord: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sameboard-notify-test-"));
  record = join(dir, "args.jsonl");
  envRecord = join(dir, "env.jsonl");
  process.env.FAKE_NOTIFIER_RECORD = record;
  process.env.FAKE_NOTIFIER_ENV_RECORD = envRecord;
});
afterEach(() => {
  delete process.env.FAKE_NOTIFIER_RECORD;
  delete process.env.FAKE_NOTIFIER_ENV_RECORD;
  delete process.env.FAKE_NOTIFIER_EXIT;
  rmSync(dir, { recursive: true, force: true });
});

describe("sendTest", () => {
  it("runs the notify.command with the test's texts and facts, whatever notify.events says, and names it", async () => {
    const result = await sendTest({ enabled: true, events: [], command: FAKE_NOTIFIER }, test);
    expect(result.sent).toBe(true);
    expect(result.message).toContain(FAKE_NOTIFIER);
    expect(JSON.parse(readFileSync(record, "utf8"))).toEqual(["sameboard — test notification", "This is a test"]);
    expect(JSON.parse(readFileSync(envRecord, "utf8"))).toEqual({
      SAMEBOARD_NOTIFY_EVENT: "test",
      SAMEBOARD_NOTIFY_TASK: "",
      SAMEBOARD_NOTIFY_TASK_NAME: "",
      SAMEBOARD_NOTIFY_KIND: "",
      SAMEBOARD_NOTIFY_URL: "http://h:1/settings",
    });
  });

  it("says notifications are off and how to turn them on, and sends nothing", async () => {
    const result = await sendTest({ enabled: false, events: ["ask"], command: FAKE_NOTIFIER }, test);
    expect(result.sent).toBe(false);
    expect(result.message).toContain("off");
    expect(result.message).toContain("notify.enabled on");
    expect(() => readFileSync(record)).toThrow();
  });

  it("says a missing program failed, with the reason", async () => {
    const result = await sendTest({ enabled: true, events: [], command: join(dir, "nonexistent") }, test);
    expect(result.sent).toBe(false);
    expect(result.message).toContain("failed");
    expect(result.message).toContain("ENOENT");
  });

  it("says a non-zero exit failed, with its code", async () => {
    process.env.FAKE_NOTIFIER_EXIT = "3";
    const result = await sendTest({ enabled: true, events: [], command: FAKE_NOTIFIER }, test);
    expect(result).toMatchObject({ sent: false });
    expect(result.message).toContain("exit code 3");
  });

  it("gives up waiting for a notifier that does not exit", async () => {
    const slow = join(dir, "slow.sh");
    writeFileSync(slow, "#!/bin/sh\nsleep 1\n");
    chmodSync(slow, 0o755);
    const result = await sendTest({ enabled: true, events: [], command: slow }, test, { waitMs: 100 });
    expect(result.sent).toBe(false);
    expect(result.message).toContain("did not exit");
  });

  it("hands the test to the system's notifier on macOS, saying it cannot tell whether the banner was shown", async () => {
    const result = await sendTest({ enabled: true, events: [], command: undefined }, test, { platform: "darwin", system: FAKE_NOTIFIER });
    expect(result.sent).toBe(true);
    expect(result.message).toContain("system's notifier (osascript)");
    expect(result.message).toContain("cannot tell");
    // osascript's own arguments come first, then the title and the message.
    expect(JSON.parse(readFileSync(record, "utf8")).slice(-2)).toEqual(["sameboard — test notification", "This is a test"]);
  });

  it("says nothing can be sent and why on a system with no notifier and no command", async () => {
    const result = await sendTest({ enabled: true, events: [], command: undefined }, test, { platform: "linux" });
    expect(result.sent).toBe(false);
    expect(result.message).toContain("Nothing can be sent");
    expect(result.message).toContain("notify.command");
    expect(() => readFileSync(record)).toThrow();
  });

  it("is shown by a connected tab that says it showed it, and osascript is not run", async () => {
    const browser = new BrowserNotices();
    const tab = showingTab(browser);
    const result = await sendTest({ enabled: true, events: [], command: undefined }, test, { platform: "darwin", system: FAKE_NOTIFIER, browser });
    tab.stop();
    expect(result).toEqual({ sent: true, tab: true, message: TAB_SHOWN_NO_SYSTEM });
    expect(() => readFileSync(record)).toThrow();
  });

  it("runs the notify.command beside a tab that shows it, and says both", async () => {
    const browser = new BrowserNotices();
    const tab = showingTab(browser);
    const result = await sendTest({ enabled: true, events: [], command: FAKE_NOTIFIER }, test, { platform: "darwin", browser });
    tab.stop();
    expect(result).toEqual({ sent: true, tab: true, message: `Sent through ${FAKE_NOTIFIER} (your notify.command), which exited with 0. ${TAB_SHOWN}` });
    expect(readFileSync(record, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("falls back to osascript when a connected tab does not say it showed it in time, and says so", async () => {
    const browser = new BrowserNotices({ ackMs: 50 });
    const held = browser.next("silent", [], AbortSignal.timeout(500));
    const result = await sendTest({ enabled: true, events: [], command: undefined }, test, { platform: "darwin", system: FAKE_NOTIFIER, browser });
    await held;
    expect(result.tab).toBe(false);
    expect(result.sent).toBe(true);
    expect(result.message).toContain(TAB_SILENT);
    // It says what to check: macOS's permission for the browser, and Focus.
    expect(result.message).toContain("macOS System Settings › Notifications");
    expect(result.message).toContain("Focus");
    expect(result.message).toContain("system's notifier (osascript)");
    expect(readFileSync(record, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("is sent, in green, when the notify.command worked but the open tab did not confirm, and says both", async () => {
    const browser = new BrowserNotices({ ackMs: 50 });
    const held = browser.next("silent", [], AbortSignal.timeout(500));
    const result = await sendTest({ enabled: true, events: [], command: FAKE_NOTIFIER }, test, { platform: "darwin", browser });
    await held;
    expect(result).toEqual({ sent: true, tab: false, message: `Sent through ${FAKE_NOTIFIER} (your notify.command), which exited with 0. ${TAB_SILENT}` });
  });

  it("can be shown by a tab on a system with no notifier", async () => {
    const browser = new BrowserNotices();
    const tab = showingTab(browser);
    const result = await sendTest({ enabled: true, events: [], command: undefined }, test, { platform: "linux", browser });
    tab.stop();
    expect(result).toEqual({ sent: true, tab: true, message: TAB_SHOWN });
  });
});

describe("createNotifier with an open tab", () => {
  const ask = plainNotification({ event: "ask", title: "demo#1 Fruit", message: "Question — x", pageUrl: "http://h:1", screen: "/tasks/1" });
  const settings = (command?: string) => () => ({ enabled: true, events: ["ask" as const], command });
  const lines = () => {
    try {
      return readFileSync(record, "utf8").trim().split("\n").length;
    } catch {
      return 0;
    }
  };

  it("does not run osascript for an event a tab showed, and returns at once", async () => {
    const browser = new BrowserNotices();
    const tab = showingTab(browser);
    const notify = createNotifier(() => {}, settings(), { browser, platform: "darwin", system: FAKE_NOTIFIER });
    expect(notify(ask)).toBeUndefined();
    await expect.poll(() => tab.shown.length).toBe(1);
    await new Promise((r) => setTimeout(r, 300));
    tab.stop();
    expect(lines()).toBe(0);
  });

  it("runs osascript when the connected tab does not show it within the limit", async () => {
    const browser = new BrowserNotices({ ackMs: 50 });
    const held = browser.next("frozen", [], AbortSignal.timeout(300));
    createNotifier(() => {}, settings(), { browser, platform: "darwin", system: FAKE_NOTIFIER })(ask);
    await expect.poll(lines).toBe(1);
    await held;
  });

  it("runs osascript at once with no tab connected", async () => {
    createNotifier(() => {}, settings(), { browser: new BrowserNotices(), platform: "darwin", system: FAKE_NOTIFIER })(ask);
    await expect.poll(lines).toBe(1);
  });

  it("runs the notify.command for every event, a tab showing it or not", async () => {
    const browser = new BrowserNotices();
    const tab = showingTab(browser);
    createNotifier(() => {}, settings(FAKE_NOTIFIER), { browser, platform: "darwin" })(ask);
    await expect.poll(lines).toBe(1);
    await expect.poll(() => tab.shown.length).toBe(1);
    tab.stop();
  });
});

// A tab that shows everything it is given and says so on its next request, as the page does.
function showingTab(browser: BrowserNotices) {
  const controller = new AbortController();
  const shown: number[] = [];
  void (async () => {
    let told: number[] = [];
    while (!controller.signal.aborted) {
      const got = await browser.next("tab", told, controller.signal);
      told = got.map((n) => n.id);
      shown.push(...told);
    }
  })();
  return { shown, stop: () => controller.abort() };
}
