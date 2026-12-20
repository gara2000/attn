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
const ENV_KEYS = ["ATTN_CLAUDE_BIN", "FAKE_AGENT_ASK", "ATTN_NOTIFY", "ATTN_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD", "ATTN_TELEGRAM_API", "FAKE_AGENT_ASK_KIND"];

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
async function startPhoneDaemon(fresh = true): Promise<Daemon> {
  if (fresh) inDb((db) => {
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
    expect(fake.sent[0].text).toBe("<b>❓ Question · default#1 Phone</b>\nTabs or spaces?\n\nReply to this message to answer.");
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

// Answering from the phone (ADR 0017, task 322).
const answers = (): string[] => inDb((db) => (db.prepare("SELECT body FROM messages WHERE answers IS NOT NULL ORDER BY id").all() as { body: string }[]).map((r) => r.body));
const phoneMessage = (body: string, to?: number, chat = PHONE) => ({ chat: { id: chat, type: "private", first_name: "Firas" }, text: body, ...(to === undefined ? {} : { reply_to_message: { message_id: to } }) });
const texts = (): string[] => fake.sent.map((m: { text: string }) => m.text);

describe("answering from the phone, through a daemon", () => {
  it("answers an ask by a reply: the entry, the agent's task back to work, the confirmation, the mark; a second reply is refused", async () => {
    process.env.FAKE_AGENT_ASK = "Tabs or spaces?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    fake.push(phoneMessage("Spaces, please", 1));
    await until(() => answers().length === 1, "the answer");
    expect(answers()).toEqual(["Spaces, please"]);
    await until(() => texts().includes("Sent to default#1. Its agent resumes."), "the confirmation");
    await until(() => fake.edits.some((e: { text?: string }) => e.text?.includes("✔️ Answered from this phone.")), "the mark");
    expect(inDb((db) => phoneAskRows(db)[0])).toMatchObject({ ended: "phone" });
    expect(lines.some((l) => l.includes("Telegram: answer to 1-1 from the phone"))).toBe(true);
    expect(lines.join("\n")).not.toContain("Spaces, please");
    // The agent resumed: the task left Attention for work.
    await until(() => inDb((db) => db.prepare("SELECT state FROM tasks WHERE id = 1").get() as { state: string }).state !== "attention", "the task to resume");
    fake.push(phoneMessage("Tabs", 1));
    await until(() => texts().includes("default#1: this ask was already answered. Nothing was sent."), "the refusal");
    expect(answers()).toEqual(["Spaces, please"]);
  });

  it("approves a plan by its button: the toast first, then the page's own text, then the confirmation", async () => {
    process.env.FAKE_AGENT_ASK = "The plan is in the doc.";
    process.env.FAKE_AGENT_ASK_KIND = "plan";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the plan");
    const markup = fake.messages[0].reply_markup;
    expect(markup).toEqual({ inline_keyboard: [[{ text: "✅ Approve", callback_data: expect.stringMatching(/^ok:\d+$/) }]] });
    expect(fake.sent[0].text).toContain("Approve, or reply to this message to answer.");
    // A stranger's tap with the valid data: nothing, not even a toast.
    fake.tap(1, markup.inline_keyboard[0][0].callback_data, 999);
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.callbackAnswers).toEqual([]);
    expect(answers()).toEqual([]);
    fake.tap(1, markup.inline_keyboard[0][0].callback_data);
    await until(() => answers().length === 1, "the approval");
    expect(answers()).toEqual(["Approved."]);
    await until(() => texts().includes("Sent to default#1. Its agent resumes."), "the confirmation");
    expect(fake.callbackAnswers).toHaveLength(1);
    expect(fake.callbackAnswers[0].text).toBe("Sent to default#1.");
    const methods = fake.requests.map((r: { method: string }) => r.method);
    expect(methods.indexOf("answerCallbackQuery")).toBeLessThan(methods.lastIndexOf("sendMessage"));
  });

  it("takes an answer sent while the daemon was stopped, when the ask is still open", async () => {
    process.env.FAKE_AGENT_ASK = "Wait for me?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    await daemon!.stop();
    daemon = undefined;
    fake.push(phoneMessage("Sent while you slept", 1));
    await startPhoneDaemon(false);
    await until(() => answers().length === 1, "the answer");
    expect(answers()).toEqual(["Sent while you slept"]);
    await until(() => texts().includes("Sent to default#1. Its agent resumes."), "the confirmation");
  });

  it("refuses an answer sent while the daemon was stopped when the ask was answered at the desk meanwhile", async () => {
    process.env.FAKE_AGENT_ASK = "Wait for me?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    await daemon!.stop();
    daemon = undefined;
    inDb((db) => void tellTask(db, 1, "Answered at the desk"));
    fake.push(phoneMessage("Too late", 1));
    await startPhoneDaemon(false);
    await until(() => texts().includes("default#1: this ask was already answered. Nothing was sent."), "the refusal");
    expect(answers()).toEqual(["Answered at the desk"]);
  });

  it("tries the mark of an answer again when Telegram refuses the edit", async () => {
    process.env.FAKE_AGENT_ASK = "Retry the mark?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    fake.refuseMethod("editMessageText");
    fake.push(phoneMessage("Yes", 1));
    await until(() => answers().length === 1, "the answer");
    await until(() => fake.requests.filter((r: { method: string }) => r.method === "editMessageText").length >= 2, "a second try");
    expect(fake.edits).toEqual([]);
    fake.allowMethod("editMessageText");
    await until(() => fake.edits.length === 1, "the mark");
    expect(fake.edits[0].text).toContain("✔️ Answered from this phone.");
  });

  it("waits out Telegram's 429 for the mark without using up its tries", async () => {
    process.env.FAKE_AGENT_ASK = "Rate limited mark?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    fake.refuseMethod("editMessageText", 429);
    fake.push(phoneMessage("Yes", 1));
    await until(() => answers().length === 1, "the answer");
    // More refusals than the 4 tries of an edit that is refused for another reason.
    await until(() => fake.requests.filter((r: { method: string }) => r.method === "editMessageText").length >= 6, "six tries", 15_000);
    fake.allowMethod("editMessageText");
    await until(() => fake.edits.length === 1, "the mark");
  });
});
