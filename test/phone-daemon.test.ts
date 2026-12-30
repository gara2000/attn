import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDoc, createTask, openDatabase, setSetting, tellTask } from "../src/core/index.js";
import { composeAnswer, type Decision } from "../src/core/decisions.js";
import { handleUpdate, recordBot, startPairing } from "../src/core/phone.js";
import { DOCS_NOT_SHOWN, phoneAskRows } from "../src/core/phone-asks.js";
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
const ENV_KEYS = ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_ASK", "SAMEBOARD_NOTIFY", "SAMEBOARD_NOTIFY_CMD", "FAKE_NOTIFIER_RECORD", "SAMEBOARD_TELEGRAM_API", "FAKE_AGENT_ASK_KIND", "FAKE_AGENT_ASK_DECISIONS"];

type Fake = Awaited<ReturnType<typeof startFakeTelegram>>;
let home: string;
let work: string;
let fake: Fake;
let daemon: Daemon | undefined;
let lines: string[];

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-daemon-")));
  work = join(home, "work");
  mkdirSync(work);
  lines = [];
  process.env.SAMEBOARD_HOME = home;
  process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
  process.env.SAMEBOARD_NOTIFY = "off";
  fake = await startFakeTelegram({ tokens: { [TOKEN]: "sameboard_test_bot" } });
  process.env.SAMEBOARD_TELEGRAM_API = fake.url;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  await fake.close();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SAMEBOARD_NOTIFY = "off";
  process.env.SAMEBOARD_HOME = RUN_HOME;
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
async function startPhoneDaemon(fresh = true, withTask?: (db: ReturnType<typeof openDatabase>) => void): Promise<Daemon> {
  if (fresh) inDb((db) => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, "sameboard_test_bot");
    const { code } = startPairing(db);
    handleUpdate(db, { update_id: 1, message: { chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code } });
    createTask(db, "Ask me one question", work, "investigator", undefined, "ready", undefined, [], "Phone");
    if (withTask !== undefined) withTask(db);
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
    process.env.SAMEBOARD_NOTIFY = "on";
    process.env.SAMEBOARD_NOTIFY_CMD = FAKE_NOTIFIER;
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

describe("sameboard phone remove", () => {
  it("removes the buttons of the asks sent, deletes the command list, and forgets everything, within 5 seconds", async () => {
    process.env.FAKE_AGENT_ASK = "Remove me?";
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1 && fake.commands.has(PHONE), "the ask and the commands");
    await daemon!.stop();
    daemon = undefined;
    const started = Date.now();
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [CLI, "phone", "remove"], { env: { ...process.env, SAMEBOARD_HOME: home }, stdio: "ignore" });
      child.on("exit", resolve);
    });
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fake.sent.map((m: { text: string }) => m.text).pop()).toBe("sameboard is no longer connected to this chat.");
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

// Picking an ask's choices from the phone (ADR 0017, decision 7, task 323).
const DECISIONS: Decision[] = [
  { title: "Button text", options: [{ label: "The option's label" }, { label: "Its number only" }], recommended: 1 },
  { title: "Where Send goes", options: [{ label: "Last row" }, { label: "First row" }] },
];
type Button = { text: string; callback_data: string };
const keyboardOf = (messageId: number): Button[][] => fake.current(messageId).keyboard;
const button = (messageId: number, text: string): string => {
  const found = keyboardOf(messageId).flat().find((b) => b.text === text || b.text.endsWith(text));
  if (found === undefined) throw new Error(`no button ${text} in ${JSON.stringify(keyboardOf(messageId))}`);
  return found.callback_data;
};
const editMethods = () => fake.requests.filter((r: { method: string }) => r.method === "editMessageText").length;

describe("picking an ask's choices from the phone, through a daemon", () => {
  beforeEach(() => {
    process.env.FAKE_AGENT_ASK = "Which layout?";
    process.env.FAKE_AGENT_ASK_DECISIONS = JSON.stringify(DECISIONS);
  });

  async function staged(): Promise<void> {
    await startPhoneDaemon();
    await until(() => fake.sent.length === 1, "the ask");
    expect(fake.sent[0].text).toContain("Picked: none yet\nTap an option per decision, then Send; or reply to this message to answer in words.");
    expect(keyboardOf(1).map((row) => row.map((b) => b.text))).toEqual([
      ["1.1 The option's label", "1.2 Its number only"],
      ["2.1 Last row", "2.2 First row"],
      ["💬 Add a comment"],
      ["📨 Send"],
    ]);
    fake.tap(1, button(1, "1.2 Its number only"));
    await until(() => fake.current(1).text.includes("Picked: 1 → Its number only · 2 → none yet"), "the first pick shown");
    expect(fake.callbackAnswers[0].text).toBe("Picked 1.2.");
    fake.tap(1, button(1, "2.1 Last row"));
    await until(() => fake.current(1).text.includes("Picked: 1 → Its number only · 2 → Last row"), "the second pick shown");
    expect(keyboardOf(1)[1]![0]!.text).toBe("● 2.1 Last row");
    expect(answers()).toEqual([]);
  }

  it("stages picks, takes a comment through its prompt, and sends them with Send as the page would", async () => {
    await staged();
    fake.tap(1, button(1, "💬 Add a comment"));
    await until(() => texts().some((t) => t.startsWith("Your comment for default#1 ")), "the prompt");
    const prompt = fake.messages[fake.messages.length - 1];
    expect(prompt.text).toBe("Your comment for default#1 (sent with the picks when you tap Send):");
    expect(prompt.reply_markup).toEqual({ force_reply: true });
    await until(() => inDb((db) => phoneAskRows(db)[0]!.commentPromptId) === prompt.message_id, "the prompt's id recorded");
    fake.push(phoneMessage("Keep the labels short", prompt.message_id));
    await until(() => fake.current(1).text.includes("Comment: Keep the labels short"), "the comment shown");
    expect(texts()).toContain("Comment kept for default#1: tap 📨 Send to send it with the picks.");
    expect(answers()).toEqual([]);
    fake.tap(1, button(1, "📨 Send"));
    await until(() => answers().length === 1, "the answer");
    expect(answers()).toEqual([composeAnswer(DECISIONS, [2, 1], "Keep the labels short")]);
    await until(() => fake.current(1).text.includes("✔️ Answered from this phone."), "the mark");
    expect(keyboardOf(1)).toEqual([]);
    expect(fake.current(1).text).toContain("Picked: 1 → Its number only · 2 → Last row");
    expect(lines.join("\n")).not.toContain("Keep the labels short");
  });

  it("keeps the picks across a restart: a tap on the original message sends exactly what was staged", async () => {
    await staged();
    await daemon!.stop();
    daemon = undefined;
    await startPhoneDaemon(false);
    fake.tap(1, button(1, "📨 Send"));
    await until(() => answers().length === 1, "the answer");
    expect(answers()).toEqual([composeAnswer(DECISIONS, [2, 1])]);
  });

  it("shows the picks kept across a restart on the copy a tap on the /asks list sends", async () => {
    await staged();
    await daemon!.stop();
    daemon = undefined;
    await startPhoneDaemon(false);
    const before = fake.sent.length;
    fake.push(phoneMessage("/asks"));
    await until(() => fake.sent.length === before + 1, "the list");
    const list = fake.messages[fake.messages.length - 1];
    fake.tap(list.message_id, list.reply_markup.inline_keyboard[0][0].callback_data);
    await until(() => fake.sent.length === before + 2, "the copy");
    const copy = fake.messages[fake.messages.length - 1];
    expect(copy.text).toContain("Picked: 1 → Its number only · 2 → Last row");
    expect(keyboardOf(copy.message_id)[0]![1]!.text).toBe("● 1.2 Its number only");
    fake.tap(copy.message_id, button(copy.message_id, "📨 Send"));
    await until(() => answers().length === 1, "the answer");
    expect(answers()).toEqual([composeAnswer(DECISIONS, [2, 1])]);
  });

  it("never brings buttons back with a refresh that failed, once the ask is answered at the desk", async () => {
    await staged();
    fake.refuseMethod("editMessageText", 500);
    const edits = editMethods();
    fake.tap(1, button(1, "1.1 The option's label"));
    // The refresh is refused and waits to be tried again; meanwhile the ask is answered at the desk.
    await until(() => editMethods() > edits, "the refused refresh");
    inDb((db) => void tellTask(db, 1, "Answered at the desk"));
    fake.allowMethod("editMessageText");
    await until(() => fake.current(1).text.includes("✔️ Answered on the Mac."), "the mark");
    await new Promise((r) => setTimeout(r, 600));
    expect(keyboardOf(1)).toEqual([]);
    expect(fake.current(1).text).toContain("✔️ Answered on the Mac.");
    // What was staged and not sent is not shown above the mark.
    expect(fake.current(1).text).not.toContain("Picked:");
  });

  it("shows at the start a pick committed whose edit was lost by a stop, before any tap", async () => {
    await staged();
    fake.refuseMethod("editMessageText", 500);
    fake.tap(1, button(1, "2.2 First row"));
    await until(() => fake.callbackAnswers.length === 3, "the tap's toast");
    await until(() => inDb((db) => JSON.stringify(phoneAskRows(db)[0]!.picks)) === "[2,2]", "the pick committed");
    await daemon!.stop();
    daemon = undefined;
    expect(fake.current(1).text).toContain("2 → Last row");
    fake.allowMethod("editMessageText");
    await startPhoneDaemon(false);
    await until(() => fake.current(1).text.includes("Picked: 1 → Its number only · 2 → First row"), "the message refreshed at start");
    expect(keyboardOf(1)[1]![1]!.text).toBe("● 2.2 First row");
    expect(fake.callbackAnswers).toHaveLength(3);
  });

  it("keeps a staged comment across a restart and sends it with Send", async () => {
    await staged();
    fake.tap(1, button(1, "💬 Add a comment"));
    await until(() => texts().some((t) => t.startsWith("Your comment for")), "the prompt");
    const prompt = fake.messages[fake.messages.length - 1];
    await until(() => inDb((db) => phoneAskRows(db)[0]!.commentPromptId) === prompt.message_id, "the prompt's id recorded");
    fake.push(phoneMessage("Across the restart", prompt.message_id));
    await until(() => fake.current(1).text.includes("Comment: Across the restart"), "the comment shown");
    await daemon!.stop();
    daemon = undefined;
    await startPhoneDaemon(false);
    fake.tap(1, button(1, "📨 Send"));
    await until(() => answers().length === 1, "the answer");
    expect(answers()).toEqual([composeAnswer(DECISIONS, [2, 1], "Across the restart")]);
  });

  it("lets a newer refresh of a message replace one waiting to be tried again", async () => {
    await staged();
    const shown = fake.edits.length;
    const shownRequests = editMethods();
    fake.refuseMethod("editMessageText", 500);
    fake.tap(1, button(1, "1.1 The option's label"));
    fake.tap(1, button(1, "2.2 First row"));
    await until(() => fake.callbackAnswers.length === 4, "both toasts");
    await until(() => editMethods() >= 2 + shownRequests, "both refused");
    const refused = editMethods();
    fake.allowMethod("editMessageText");
    await until(() => fake.current(1).text.includes("Picked: 1 → The option's label · 2 → First row"), "the last state shown");
    await new Promise((r) => setTimeout(r, 400));
    expect(fake.edits.length).toBe(shown + 1);
    // One edit tried after Telegram answered again: the older refresh was replaced, not tried too.
    expect(editMethods()).toBe(refused + 1);
  });

  it("tells the chat when the comment prompt could not be sent, and leaves no placeholder", async () => {
    await staged();
    fake.refuseMethod("sendMessage");
    fake.tap(1, button(1, "💬 Add a comment"));
    await until(() => fake.callbackAnswers.length === 3, "the toast");
    await until(() => inDb((db) => phoneAskRows(db)[0]!.commentPromptId) === null && fake.requests.filter((r: { method: string }) => r.method === "sendMessage").length >= 2, "the placeholder gone");
    fake.allowMethod("sendMessage");
    const sentTexts = (): (string | undefined)[] => fake.requests.filter((r: { method: string; params: { text?: string } }) => r.method === "sendMessage").map((r: { params: { text?: string } }) => r.params.text);
    await until(() => sentTexts().includes("The comment prompt could not be sent: tap 💬 Add a comment again."), "the notice");
  });

  it("takes Telegram's 'message is not modified' as done, never tried again", async () => {
    await staged();
    fake.tap(1, button(1, "💬 Add a comment"));
    await until(() => texts().some((t) => t.startsWith("Your comment for")), "the prompt");
    const prompt = fake.messages[fake.messages.length - 1];
    await until(() => inDb((db) => phoneAskRows(db)[0]!.commentPromptId) === prompt.message_id, "the prompt's id recorded");
    fake.push(phoneMessage("Same words", prompt.message_id));
    await until(() => fake.current(1).text.includes("Comment: Same words"), "the comment shown");
    const edits = editMethods();
    fake.push(phoneMessage("Same words", prompt.message_id));
    await until(() => texts().filter((t) => t.startsWith("Comment kept")).length === 2, "the second confirmation");
    await until(() => editMethods() === edits + 1, "the refused edit");
    await new Promise((r) => setTimeout(r, 400));
    expect(editMethods()).toBe(edits + 1);
    expect(lines.join("\n")).not.toContain("could not be edited");
  });
});

// Reading an ask's docs from the phone (ADR 0017, decision 9, task 324).
const LONG_DOC = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: ${"plan words ".repeat(30)}`.trim()).join("\n\n");
const withDoc = (db: ReturnType<typeof openDatabase>) => {
  addDoc(db, { task: 1 }, "Plan", LONG_DOC);
};
const conversationSize = (): number => inDb((db) => (db.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = 1").get() as { n: number }).n);

describe("reading a doc from the phone, through a daemon", () => {
  it("sends a doc's parts by its button and More, changes nothing, and then Approve answers as ever", async () => {
    process.env.FAKE_AGENT_ASK = "The plan is in the doc.";
    process.env.FAKE_AGENT_ASK_KIND = "plan";
    await startPhoneDaemon(true, withDoc);
    await until(() => fake.sent.length === 1, "the ask");
    expect(keyboardOf(1).map((row) => row.map((b) => b.text))).toEqual([["✅ Approve"], ["📄 Plan"]]);
    const before = conversationSize();
    fake.tap(1, button(1, "📄 Plan"));
    await until(() => fake.sent.length === 2, "the first part");
    expect(fake.callbackAnswers[0].text).toMatch(/^Sending part 1\/\d+\.$/);
    const first = fake.messages[1];
    expect(first.parse_mode).toBe("HTML");
    expect(first.text).toMatch(/^📄 <b>Plan<\/b> \(1\/\d+\)\n\nParagraph 1: /);
    const total = Number(/\(1\/(\d+)\)/.exec(first.text)![1]);
    expect(total).toBeGreaterThan(1);
    for (let n = 2; n <= total; n++) {
      fake.tap(first.message_id + n - 2, button(first.message_id + n - 2, `More ▸ ${n}/${total}`));
      await until(() => fake.sent.length === n + 1, `part ${n}`);
      expect(fake.messages[n].text).toContain(`(${n}/${total})`);
    }
    expect(fake.messages[total].reply_markup).toBeUndefined();
    expect(conversationSize()).toBe(before);
    expect(inDb((db) => phoneAskRows(db)[0]!.ended)).toBeNull();
    expect(lines.join("\n")).not.toContain("plan words");
    fake.tap(1, button(1, "✅ Approve"));
    await until(() => answers().length === 1, "the approval");
    expect(answers()).toEqual(["Approved."]);
    // The reading left nothing in the conversation but the approval's entry.
    expect(conversationSize()).toBe(before + 1);
  });

  it("keeps the doc button on a refresh that changes nothing (a restart with a pick staged): not modified is not a refused keyboard", async () => {
    process.env.FAKE_AGENT_ASK = "Which layout?";
    process.env.FAKE_AGENT_ASK_DECISIONS = JSON.stringify(DECISIONS);
    await startPhoneDaemon(true, withDoc);
    await until(() => fake.sent.length === 1, "the ask");
    fake.tap(1, button(1, "1.2 Its number only"));
    await until(() => fake.current(1).text.includes("Picked: 1 → Its number only"), "the pick shown");
    await daemon!.stop();
    daemon = undefined;
    const edits = editMethods();
    await startPhoneDaemon(false);
    await until(() => editMethods() > edits, "the refresh at start");
    await new Promise((r) => setTimeout(r, 300));
    expect(editMethods()).toBe(edits + 1);
    expect(keyboardOf(1).flat().map((b) => b.text)).toContain("📄 Plan");
    expect(fake.current(1).text).not.toContain(DOCS_NOT_SHOWN);
  });

  describe("when Telegram refuses the keyboard with the doc buttons", () => {
    beforeEach(() => {
      process.env.FAKE_AGENT_ASK = "Which layout?";
      process.env.FAKE_AGENT_ASK_DECISIONS = JSON.stringify(DECISIONS);
      // The ask's own keyboard has 6 buttons: the seventh, the doc's, is refused.
      fake.maxButtons = 6;
    });

    it("sends the ask without them, saying so; a refresh with picks staged and a tap on the /asks list do the same, each time", async () => {
      // The fallback's answer comes late, as under load: the fake records the send before it answers, the daemon says so after.
      fake.delayNextAnswer(300);
      await startPhoneDaemon(true, withDoc);
      await until(() => fake.sent.length === 1, "the ask, without the doc button");
      expect(fake.sent[0].text).toContain(DOCS_NOT_SHOWN);
      expect(keyboardOf(1).flat().map((b) => b.text)).not.toContain("📄 Plan");
      expect(keyboardOf(1).flat()).toHaveLength(6);
      // Said once Telegram answers, which comes after the fake records the send.
      await until(() => lines.some((l) => l.includes("sent without its doc buttons")), "the fallback said");
      // A pick: the refresh is refused with the docs, then shown without them, with the pick.
      fake.tap(1, button(1, "1.2 Its number only"));
      await until(() => fake.current(1).text.includes("Picked: 1 → Its number only"), "the pick shown");
      expect(fake.current(1).text).toContain(DOCS_NOT_SHOWN);
      expect(keyboardOf(1)[0]![1]!.text).toBe("● 1.2 Its number only");
      // /asks, then a tap on the ask's button: the copy is sent again, falls back again, and shows the pick.
      fake.push(phoneMessage("/asks"));
      await until(() => texts().at(-1)!.startsWith("Asks waiting for you"), "the list");
      const list = fake.messages.at(-1);
      fake.tap(list.message_id, list.reply_markup.inline_keyboard[0][0].callback_data);
      await until(() => texts().filter((t) => t.includes(DOCS_NOT_SHOWN)).length === 2, "the copy");
      expect(texts().at(-1)).toContain("Picked: 1 → Its number only");
      expect(fake.messages.at(-1).reply_markup.inline_keyboard.flat()).toHaveLength(6);
    });

    it("keeps the ask's other buttons out of it: refused without them too, it is handled as any refusal", async () => {
      fake.maxButtons = 2;
      await startPhoneDaemon(true, withDoc);
      await until(() => lines.some((l) => l.includes("was refused")), "the refusal said");
      expect(fake.sent).toEqual([]);
    });
  });
});
