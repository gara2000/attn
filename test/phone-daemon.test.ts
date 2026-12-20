import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTask, openDatabase, setSetting, tellTask } from "../src/core/index.js";
import { handleUpdate, recordBot, startPairing } from "../src/core/phone.js";
import { phoneAskRows } from "../src/core/phone-asks.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { writeTelegramToken } from "../src/daemon/telegram.js";
import { removeHome } from "./remove-home.js";
import { RUN_HOME } from "./run-home.js";
// @ts-expect-error: a plain JavaScript fixture
import { startFakeTelegram } from "./fixtures/fake-telegram.mjs";

// The phone through a whole daemon: the fake agent asks, the fake Telegram receives (ADR 0017, task 321).
const TOKEN = "123456:FAKE-test-token_not-real";
const PHONE = 111;
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const ENV_KEYS = ["ATTN_CLAUDE_BIN", "FAKE_AGENT_ASK", "ATTN_NOTIFY", "ATTN_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD", "ATTN_TELEGRAM_API"];

type Fake = Awaited<ReturnType<typeof startFakeTelegram>>;
let home: string;
let work: string;
let fake: Fake;
let daemon: Daemon | undefined;
let lines: string[];

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "attn-phone-daemon-")));
  work = join(home, "work");
  mkdirSync(work);
  lines = [];
  process.env.ATTN_HOME = home;
  process.env.ATTN_CLAUDE_BIN = FAKE_AGENT;
  process.env.ATTN_NOTIFY = "off";
  fake = await startFakeTelegram({ tokens: { [TOKEN]: "attn_test_bot" } });
  process.env.ATTN_TELEGRAM_API = fake.url;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  await fake.close();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.ATTN_NOTIFY = "off";
  process.env.ATTN_HOME = RUN_HOME;
  removeHome(home);
});

const until = async (check: () => boolean, what: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const inDb = <T>(use: (db: ReturnType<typeof openDatabase>) => T): T => {
  const db = openDatabase();
  try {
    return use(db);
  } finally {
    db.close();
  }
};
async function startPhoneDaemon(): Promise<Daemon> {
  inDb((db) => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, "attn_test_bot");
    const { code } = startPairing(db);
    handleUpdate(db, { update_id: 1, message: { chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code } });
    createTask(db, "Ask me one question", work, "investigator", undefined, "ready", undefined, [], "Phone");
  });
  const started = await startDaemon({
    pollMs: 20,
    print: (l) => lines.push(l),
    maxAgents: 1,
    noAskRetries: 0,
    telegram: { watchMs: 20, retryMs: 40, pollTimeoutS: 1, sendGapMs: 5 },
  });
  if ("alreadyRunning" in started) throw new Error("daemon already running");
  daemon = started.daemon;
  return started.daemon;
}

describe("the phone, through a daemon", () => {
  it("receives the ask a task raised with notifications off, and marks it when it is answered at the desk", async () => {
    process.env.FAKE_AGENT_ASK = "Tabs or spaces?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask on the phone");
    expect(fake.sent[0]).toMatchObject({ chat_id: PHONE });
    expect(fake.sent[0].text).toBe("<b>❓ Question · default#1 Phone</b>\nTabs or spaces?");
    expect(lines.some((l) => l.includes("waiting for the developer"))).toBe(true);
    inDb((db) => void tellTask(db, 1, "Answered at the desk"));
    await until(() => fake.edits.length === 1, "the mark");
    expect(fake.edits[0].text).toContain("✔️ Answered on the Mac.");
    expect(fake.edits[0].text).not.toContain("Answered at the desk");
  });

  it("sends nothing with phone.asks off, and notify.command still runs for the ask", async () => {
    const record = join(home, "notified.jsonl");
    process.env.ATTN_NOTIFY = "on";
    process.env.ATTN_NOTIFY_CMD = FAKE_NOTIFIER;
    process.env.FAKE_NOTIFIER_RECORD = record;
    process.env.FAKE_AGENT_ASK = "Quiet phone?";
    inDb((db) => void setSetting(db, "phone.asks", "off", { level: "user" }));
    await startPhoneDaemon();
    await until(() => existsSync(record) && readFileSync(record, "utf8").includes("Quiet phone"), "the notification");
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.sent).toEqual([]);
    expect(inDb((db) => phoneAskRows(db))).toEqual([]);
  });

  it("stops within its time with a send in flight, sending nothing twice", async () => {
    process.env.FAKE_AGENT_ASK = "Stop me?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    await daemon!.stop();
    daemon = undefined;
    expect(fake.sent).toHaveLength(1);
    expect(inDb((db) => phoneAskRows(db))[0]!.telegramIds).toHaveLength(1);
  });
});

describe("attn phone remove", () => {
  it("removes the buttons of the asks sent, deletes the command list, and forgets everything, within 5 seconds", async () => {
    process.env.FAKE_AGENT_ASK = "Remove me?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1 && fake.commands.has(PHONE), "the ask and the commands");
    await daemon!.stop();
    daemon = undefined;
    const started = Date.now();
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [CLI, "phone", "remove"], { env: { ...process.env, ATTN_HOME: home }, stdio: "ignore" });
      child.on("exit", resolve);
    });
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fake.sent.map((m: { text: string }) => m.text).pop()).toBe("attn is no longer connected to this chat.");
    expect(fake.requests.some((r: { method: string; params: { message_id?: number } }) => r.method === "editMessageReplyMarkup" && r.params.message_id === 1)).toBe(true);
    expect(fake.commands.has(PHONE)).toBe(false);
    expect(inDb((db) => phoneAskRows(db))).toEqual([]);
  });
});
