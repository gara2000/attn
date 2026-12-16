import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plainNotification, sendTest } from "../src/daemon/notify.js";

const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const test = plainNotification({ event: "test", title: "attn — test notification", message: "This is a test", pageUrl: "http://h:1", screen: "/settings" });

let dir: string;
let record: string;
let envRecord: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "attn-notify-test-"));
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
    expect(JSON.parse(readFileSync(record, "utf8"))).toEqual(["attn — test notification", "This is a test"]);
    expect(JSON.parse(readFileSync(envRecord, "utf8"))).toEqual({
      ATTN_NOTIFY_EVENT: "test",
      ATTN_NOTIFY_TASK: "",
      ATTN_NOTIFY_TASK_NAME: "",
      ATTN_NOTIFY_KIND: "",
      ATTN_NOTIFY_URL: "http://h:1/settings",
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
    expect(JSON.parse(readFileSync(record, "utf8")).slice(-2)).toEqual(["attn — test notification", "This is a test"]);
  });

  it("says nothing can be sent and why on a system with no notifier and no command", async () => {
    const result = await sendTest({ enabled: true, events: [], command: undefined }, test, { platform: "linux" });
    expect(result.sent).toBe(false);
    expect(result.message).toContain("Nothing can be sent");
    expect(result.message).toContain("notify.command");
    expect(() => readFileSync(record)).toThrow();
  });
});
