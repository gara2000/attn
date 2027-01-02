import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  addDoc,
  askById,
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  listOpenAsks,
  openDatabase,
  passToDeveloper,
  readyTask,
  registerPullRequest,
  setSetting,
  tellTask,
  type OpenAsk,
} from "../src/core/index.js";
import { addProject } from "../src/core/index.js";
import { NOT_TEXT } from "../src/core/phone-answers.js";
import { handleUpdate, HELP_TEXT, PAIRED_TEXT, phonePairing, phoneStatusLines, recordBot, startPairing, forgetPhone, type TelegramUpdate } from "../src/core/phone.js";
import {
  askMessages,
  phoneAskRows,
  pendingMarks,
  queueAskForPhone,
  splitText,
  nextToSend,
  PART_LIMIT,
  NO_ASK_WAITS,
  LIST_BUTTONS,
  LIST_NOT_WHOLE,
  listData,
  listStamp,
  type AskFacts,
} from "../src/core/phone-asks.js";
import { askNotice, createNotifier } from "../src/daemon/notify.js";
import { removeTelegramToken, startTelegram, writeTelegramToken, type TelegramLoop } from "../src/daemon/telegram.js";
import { BEFORE_PHONE_ASKS } from "./asks.js";
import { RUN_HOME } from "./run-home.js";
// @ts-expect-error: a plain JavaScript fixture
import { startFakeTelegram } from "./fixtures/fake-telegram.mjs";

// Asks on the phone (ADR 0017, task 321), against the fake Telegram only. An obviously fake token.
const TOKEN = "123456:FAKE-test-token_not-real";
const BOT = "sameboard_test_bot";
const PHONE = 111;
const NEW_PHONE = 333;
const FAKE_NOTIFIER = join(import.meta.dirname, "fixtures", "fake-notifier.mjs");
process.env.TZ = "UTC";

type Fake = Awaited<ReturnType<typeof startFakeTelegram>>;

let home: string;
let work: string;
let db: DatabaseSync;
let watch: DatabaseSync;
let fake: Fake;
let loop: TelegramLoop | undefined;
let lines: string[];
const savedApi = process.env.SAMEBOARD_TELEGRAM_API;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-asks-")));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
  watch = openDatabase();
  fake = await startFakeTelegram({ tokens: { [TOKEN]: BOT } });
  process.env.SAMEBOARD_TELEGRAM_API = fake.url;
  lines = [];
});
afterEach(async () => {
  await loop?.close();
  loop = undefined;
  watch.close();
  db.close();
  await fake.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  process.env.SAMEBOARD_TELEGRAM_API = savedApi;
  rmSync(home, { recursive: true, force: true });
});

let nextUpdate = 1;
const text = (chatId: number, body: string): TelegramUpdate => ({ update_id: nextUpdate++, message: { chat: { id: chatId, type: "private", first_name: "Firas" }, text: body } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(15);
  }
};
const startLoop = (extra: Partial<Parameters<typeof startTelegram>[0]> = {}) => {
  writeTelegramToken(home, TOKEN);
  loop = startTelegram({ db, watch, home, say: (l) => lines.push(l), watchMs: 20, retryMs: 40, pollTimeoutS: 1, sendGapMs: 5, ...extra });
  return loop;
};
const chatOf = () => phonePairing(db)?.chatId;
function pair(chatId = PHONE): void {
  recordBot(db, BOT);
  const { code } = startPairing(db);
  handleUpdate(db, text(chatId, code));
}
/** A task at work in `work`, of a type; returns its id. */
function working(type = "investigator", title = "Phone"): number {
  const id = createTask(db, "Ask me things", work, type, undefined, "ready", undefined, [], title).id;
  expect(claimNextReadyTask(db)).toMatchObject({ id });
  return id;
}
/** The notifier's side of an ask: chosen for the phone, the sender woken. */
function choose(ask: { id: number }): boolean {
  const queued = queueAskForPhone(db, ask.id, chatOf());
  if (queued) loop?.kick();
  return queued;
}
/** A tap on an ask's button of a `/asks` list, as the paired chat's list carries it. */
const listTap = (askId: number, chatId = PHONE, stamp = listStamp(phonePairing(db)!.pairedAt)!, messageId = 9000): TelegramUpdate => ({
  update_id: nextUpdate++,
  callback_query: { id: `cb${nextUpdate}`, data: listData(askId, stamp), message: { message_id: messageId, chat: { id: chatId, type: "private" } } },
});
const bodies = () => fake.sent.map((m: { text: string }) => m.text);

describe("the store", () => {
  it("adds the table phone_asks as schema step 51 with every column of the design, and upgrades a store of step 50", () => {
    const columns = (db.prepare("PRAGMA table_info(phone_asks)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual([
      "id",
      "message_id",
      "chat_id",
      "chosen_at",
      "sent_at",
      "telegram_message_ids",
      "ended",
      "ended_at",
      "picks",
      "comment",
      "comment_prompt_message_id",
    ]);
    db.exec(BEFORE_PHONE_ASKS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(phoneAskRows(db)).toEqual([]);
  });

  it("cascades with the ask's entry and holds one row per ask", () => {
    pair();
    const id = working();
    const ask = askDeveloper(db, id, "Question?");
    expect(choose(ask)).toBe(true);
    expect(choose(ask)).toBe(false); // chosen once
    expect(phoneAskRows(db)).toHaveLength(1);
    expect(() => db.prepare("INSERT INTO phone_asks (message_id, chat_id, chosen_at) VALUES (?, 1, 'x')").run(ask.id)).toThrow();
  });
});

describe("the texts", () => {
  const facts: AskFacts = { attachments: 0, docs: [], pullRequests: [] };
  const make = (over: Partial<OpenAsk> = {}): OpenAsk => ({
    id: 1,
    taskId: 312,
    seq: 1,
    question: "Should `phone pair` wait?",
    kind: "question",
    decisions: [],
    createdAt: "",
    passedAt: null,
    recommendation: null,
    passedBy: null,
    passedBySameboard: false,
    taskName: "Pairing code",
    taskDescription: "",
    taskProject: "sameboard",
    dismissal: null,
    priority: "medium",
    ...over,
  });

  it("names the task, the kind and the whole question; escapes what is not sameboard's own", () => {
    expect(askMessages(make({ question: "a < b & c > d" }), facts)).toEqual(["<b>❓ Question · sameboard#312 Pairing code</b>\na &lt; b &amp; c &gt; d\n\nReply to this message to answer."]);
    expect(askMessages(make({ kind: "plan", taskName: "<x> & y" }), facts)[0]).toBe("<b>📋 Plan to approve · sameboard#312 &lt;x&gt; &amp; y</b>\nShould `phone pair` wait?\n\nApprove, or reply to this message to answer.");
  });

  it("lists the decisions with their options and the recommended one marked, details indented", () => {
    const [message] = askMessages(
      make({
        decisions: [
          { title: "Button text", options: [{ label: "The label", detail: "Cut at 40.\nTwo lines." }, { label: "Its number" }], recommended: 1 },
          { title: "Where Send goes", options: [{ label: "Last row" }, { label: "First row" }] },
        ],
      }),
      facts,
    );
    expect(message).toBe(
      [
        "<b>❓ Question · sameboard#312 Pairing code</b>",
        "Should `phone pair` wait?",
        "",
        "1. Button text",
        "   1.1 The label ★",
        "       Cut at 40.",
        "       Two lines.",
        "   1.2 Its number",
        "2. Where Send goes",
        "   2.1 Last row",
        "   2.2 First row",
        "",
        "Picked: none yet",
        "Tap an option per decision, then Send; or reply to this message to answer in words.",
      ].join("\n"),
    );
  });

  it("says how many files are attached, names the docs, and gives a hand-back's pull requests", () => {
    expect(askMessages(make({ kind: "handback" }), { attachments: 2, docs: ["Plan", "Findings"], pullRequests: ["https://github.com/o/r/pull/1"] })[0]).toBe(
      [
        "<b>📦 Hand-back to check · sameboard#312 Pairing code</b>",
        "Should `phone pair` wait?",
        "",
        "📎 2 files attached (pictures and PDFs are not sent here): open them on the Mac.",
        "Pull requests: https://github.com/o/r/pull/1",
        "Docs: Plan, Findings",
        "Approve, or reply to this message to answer.",
      ].join("\n"),
    );
    expect(askMessages(make(), { ...facts, attachments: 1 })[0]).toContain("📎 1 file attached");
  });

  it("says an ask was passed on by its lead, with the lead's recommendation", () => {
    const [message] = askMessages(make({ passedBy: { id: 311, project: "sameboard" }, recommendation: "Keep the first line" }), facts);
    expect(message).toBe("<b>❓ Question, passed on by its lead sameboard#311 · sameboard#312 Pairing code</b>\nIts lead recommends: Keep the first line\n\nShould `phone pair` wait?\n\nReply to this message to answer.");
  });

  it("says an ask was passed on by sameboard, with sameboard's reason and no lead's recommendation (task 499)", () => {
    const [message] = askMessages(make({ passedBySameboard: true, recommendation: "Passed on by sameboard, not by its lead: it left it twice." }), facts);
    expect(message).toBe("<b>❓ Question, passed on by sameboard · sameboard#312 Pairing code</b>\nPassed on by sameboard, not by its lead: it left it twice.\n\nShould `phone pair` wait?\n\nReply to this message to answer.");
  });

  it("splits a long ask at the last blank line before 3 800 characters, marked (i/N), the heading first and the facts last", () => {
    const paragraph = "word ".repeat(150).trim(); // 749 characters
    const question = Array.from({ length: 12 }, (_, i) => `${i}: ${paragraph}`).join("\n\n");
    const parts = askMessages(make({ question }), { ...facts, docs: ["Plan"] });
    expect(parts.length).toBeGreaterThan(2);
    parts.forEach((p, i) => {
      expect(p.startsWith(`(${i + 1}/${parts.length}) `)).toBe(true);
      expect(p.length).toBeLessThanOrEqual(PART_LIMIT);
    });
    expect(parts[0]).toContain("<b>❓ Question · sameboard#312 Pairing code</b>");
    expect(parts[1]).not.toContain("<b>");
    expect(parts[parts.length - 1]).toContain("Docs: Plan\nReply to any part to answer.");
    expect(parts.join("")).not.toContain("this message");
    // Nothing lost, nothing repeated.
    const joined = parts.map((p) => p.replace(/^\(\d+\/\d+\) /, "")).join("\n\n");
    for (let i = 0; i < 12; i++) expect(joined).toContain(`${i}: ${paragraph}`);
  });

  it("splits at a line break, then a space, then anywhere, never inside a surrogate pair", () => {
    expect(splitText("a\nb\nc", 3)).toEqual(["a\nb", "c"]);
    expect(splitText("aaa bbb", 5)).toEqual(["aaa", "bbb"]);
    const emoji = "😀".repeat(5); // 10 UTF-16 units
    for (const part of splitText(emoji, 3)) expect(part).toBe(part.normalize()), expect(part.length % 2).toBe(0);
  });
});

describe("what is sent, and when", () => {
  it("sends an ask that waits for the developer, whole, once, with the facts", async () => {
    pair();
    startLoop();
    const id = working();
    addDoc(db, { task: id }, "Plan", "the plan");
    const ask = askDeveloper(db, id, "Pick one?\nWith a second line.", "question", [{ title: "Which", options: [{ label: "A" }, { label: "B" }], recommended: 2 }]);
    choose(ask);
    await until(() => fake.sent.length === 1);
    await sleep(150);
    expect(bodies()).toEqual([
      "<b>❓ Question · default#" + id + " Phone</b>\nPick one?\nWith a second line.\n\n1. Which\n   1.1 A\n   1.2 B ★\n\nDocs: Plan\nTap an option to answer; or reply to this message to answer in words.",
    ]);
    expect(fake.messages[0].parse_mode).toBe("HTML");
    expect(phoneAskRows(db)[0]).toMatchObject({ telegramIds: [1], ended: null });
    expect(phoneAskRows(db)[0]!.sentAt).not.toBeNull();
    expect(lines).toContain(`Telegram: sent ask ${id}-1`);
    expect(lines.join("\n")).not.toContain("Pick one");
  });

  it("sends a hand-back with its pull request links", async () => {
    pair();
    startLoop();
    const id = working("builder");
    registerPullRequest(db, id, "https://github.com/o/r/pull/7");
    choose(askDeveloper(db, id, "Done.", "handback"));
    await until(() => fake.sent.length === 1);
    expect(bodies()[0]).toContain("📦 Hand-back to check");
    expect(bodies()[0]).toContain("Pull requests: https://github.com/o/r/pull/7");
  });

  it("sends a long ask whole, in several numbered messages in order, each under Telegram's limit", async () => {
    pair();
    startLoop();
    const id = working();
    const question = Array.from({ length: 30 }, (_, i) => `Line ${i}: ${"<&>".repeat(100)}`).join("\n\n");
    choose(askDeveloper(db, id, question));
    await until(() => fake.sent.length >= 3 && phoneAskRows(db)[0]?.sentAt != null);
    const total = fake.sent.length;
    expect(bodies().map((b: string) => b.match(/^\((\d+)\/(\d+)\)/)!.slice(1).map(Number))).toEqual(Array.from({ length: total }, (_, i) => [i + 1, total]));
    expect(phoneAskRows(db)[0]!.telegramIds).toHaveLength(total);
    expect(bodies().join("\n")).toContain("Line 29");
  });

  it("puts Approve under a plan's last part alone, with data within Telegram's 64 bytes, and none under a question", async () => {
    pair();
    startLoop();
    const id = working();
    choose(askDeveloper(db, id, Array.from({ length: 30 }, (_, i) => `Line ${i}: ${"x".repeat(300)}`).join("\n\n"), "plan"));
    await until(() => phoneAskRows(db)[0]?.sentAt != null);
    const marks = fake.messages.map((m: { reply_markup?: unknown }) => m.reply_markup);
    expect(marks.slice(0, -1).every((m: unknown) => m === undefined)).toBe(true);
    expect(marks[marks.length - 1]).toEqual({ inline_keyboard: [[{ text: "✅ Approve", callback_data: expect.stringMatching(/^ok:\d+$/) }]] });
    expect(fake.messages[fake.messages.length - 1].text).toContain("Approve, or reply to any part to answer.");
    choose(askDeveloper(db, working("builder", "Q"), "Plain question?"));
    await until(() => phoneAskRows(db).length === 2 && phoneAskRows(db)[1]!.sentAt != null);
    expect(fake.messages[fake.messages.length - 1].reply_markup).toBeUndefined();
  });

  it("never sends an ask with its lead nor a lead's waiting ask; sends one its lead passed on, saying so", async () => {
    pair();
    startLoop();
    const lead = createTask(db, "lead it", work, "lead").id;
    expect(claimNextReadyTask(db)).toMatchObject({ id: lead });
    const slice = createTaskForAgent(db, lead, { title: "The slice", description: "do it", type: "investigator" }).id;
    const waiting = askDeveloper(db, lead, "waiting for the slices", "waiting");
    readyTask(db, slice);
    expect(claimNextReadyTask(db)).toMatchObject({ id: slice });
    const ask = askDeveloper(db, slice, "Tabs or spaces?");
    expect(choose(waiting)).toBe(false);
    expect(choose(ask)).toBe(false);
    await sleep(150);
    expect(fake.sent).toEqual([]);
    // The lead passes it on: it is the developer's, and chosen at that event.
    expect(claimNextReadyTask(db)).toBeUndefined();
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    passToDeveloper(db, lead, slice, "Spaces.");
    expect(choose(ask)).toBe(true);
    await until(() => fake.sent.length === 1);
    expect(bodies()[0]).toContain(`passed on by its lead default#${lead}`);
    expect(bodies()[0]).toContain("Its lead recommends: Spaces.");
  });

  it("does not send asks already open when the phone was paired", async () => {
    const id = working();
    const ask = askDeveloper(db, id, "Before the pairing?");
    pair();
    startLoop();
    await sleep(200);
    expect(fake.sent).toEqual([]);
    expect(queueAskForPhone(db, ask.id, chatOf())).toBe(true); // /asks or a new event could choose it, nothing else does
  });

  it("sends nothing with no phone paired, and nothing with phone.asks off, at the user level or for the project", async () => {
    const id = working();
    const first = askDeveloper(db, id, "No phone?");
    expect(queueAskForPhone(db, first.id, chatOf())).toBe(false);
    pair();
    startLoop();
    setSetting(db, "phone.asks", "off", { level: "user" });
    expect(queueAskForPhone(db, first.id, chatOf())).toBe(false);
    setSetting(db, "phone.asks", "on", { level: "user" });
    addProject(db, "quiet");
    setSetting(db, "phone.asks", "off", { level: "project", project: "quiet" });
    const other = createTask(db, "Other project", work, "investigator", undefined, "ready", "quiet").id;
    expect(claimNextReadyTask(db)).toMatchObject({ id: other });
    const quiet = askDeveloper(db, other, "In quiet?");
    expect(queueAskForPhone(db, quiet.id, chatOf())).toBe(false);
    expect(queueAskForPhone(db, first.id, chatOf())).toBe(true); // the default project still sends
    await until(() => fake.sent.length === 1);
    await sleep(100);
    expect(fake.sent).toHaveLength(1);
  });

  it("drops a row whose ask stopped waiting before it was sent", async () => {
    pair();
    const id = working();
    const ask = askDeveloper(db, id, "Gone soon");
    expect(choose(ask)).toBe(true);
    tellTask(db, id, "Answered at the desk");
    startLoop();
    await sleep(200);
    expect(fake.sent).toEqual([]);
    expect(phoneAskRows(db)).toEqual([]);
  });
});

describe("at least once", () => {
  it("sends only what is not recorded after a restart, and nothing twice", async () => {
    pair();
    startLoop();
    const a = askDeveloper(db, working(), "First?");
    choose(a);
    await until(() => fake.sent.length === 1);
    await loop!.close();
    loop = undefined;
    const b = askDeveloper(db, working("investigator", "Second"), "Second?");
    choose(b);
    startLoop();
    await until(() => fake.sent.length === 2);
    await sleep(150);
    expect(bodies().map((x: string) => x.includes("First?") ? "first" : "second")).toEqual(["first", "second"]);
  });

  it("sends a long ask's unrecorded parts only, after a stop in the middle", async () => {
    pair();
    const question = Array.from({ length: 30 }, (_, i) => `Line ${i}: ${"x".repeat(700)}`).join("\n\n");
    choose(askDeveloper(db, working(), question));
    startLoop({ sendGapMs: 120 });
    await until(() => fake.sent.length >= 2);
    await loop!.close(); // waits for the send in flight
    loop = undefined;
    const sentBefore = fake.sent.length;
    const recorded = phoneAskRows(db)[0]!.telegramIds.length;
    expect(recorded).toBe(sentBefore);
    startLoop();
    await until(() => phoneAskRows(db)[0]!.sentAt !== null);
    const marks = bodies().map((b: string) => b.match(/^\((\d+)\//)![1]);
    expect(marks).toEqual(marks.map((_: string, i: number) => String(i + 1)));
  });

  it("sends one message of the ask again when the daemon stops between Telegram's answer and its record, and loses none", async () => {
    pair();
    startLoop();
    fake.loseNextAnswer();
    choose(askDeveloper(db, working(), "Once or twice?"));
    await until(() => fake.sent.length >= 2, 8000);
    await until(() => phoneAskRows(db)[0]?.sentAt != null);
    // The first copy's id is unknown to sameboard; the second is the one recorded.
    expect(bodies()[0]).toBe(bodies()[1]);
    expect(phoneAskRows(db)[0]!.telegramIds).toEqual([2]);
    await sleep(150);
    expect(fake.sent).toHaveLength(2);
  });
});

describe("marking an ask that stopped waiting", () => {
  const lastEdit = () => fake.edits[fake.edits.length - 1];
  async function sentAsk(kindOfTask = "investigator") {
    pair();
    startLoop();
    const id = working(kindOfTask);
    choose(askDeveloper(db, id, "Answer me"));
    await until(() => fake.sent.length === 1);
    return id;
  }

  it("marks an ask answered elsewhere, without the answer's text, once", async () => {
    const id = await sentAsk();
    tellTask(db, id, "A secret answer from the desk");
    await until(() => fake.edits.length === 1);
    await sleep(150);
    expect(fake.edits).toHaveLength(1);
    expect(lastEdit()).toMatchObject({ chat_id: PHONE, message_id: 1 });
    expect(lastEdit().text).toBe("<b>❓ Question · default#" + id + " Phone</b>\nAnswer me\n\nReply to this message to answer.\n\n✔️ Answered on the Mac.");
    expect(JSON.stringify(fake.requests)).not.toContain("secret answer");
    expect(phoneAskRows(db)[0]).toMatchObject({ ended: "elsewhere" });
  });

  it("marks a task closed", async () => {
    const id = await sentAsk();
    // The edit is seen before its answer, which is when the mark is recorded (task 429).
    fake.delayNextEdit(100);
    closeTask(db, id, "dropped");
    await until(() => fake.edits.length === 1);
    expect(lastEdit().text).toMatch(/↩️ No longer waiting for you \(task closed\)\.$/);
    await until(() => phoneAskRows(db)[0]?.ended != null);
    expect(phoneAskRows(db)[0]).toMatchObject({ ended: "closed" });
  });

  it("marks an ask for any other way it left the developer's queue", async () => {
    const id = await sentAsk();
    fake.delayNextEdit(100);
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(id);
    await until(() => fake.edits.length === 1);
    expect(lastEdit().text).toMatch(/↩️ No longer waiting for you\.$/);
    await until(() => phoneAskRows(db)[0]?.ended != null);
    expect(phoneAskRows(db)[0]).toMatchObject({ ended: "gone" });
  });

  it("marks an ask taken back by its lead", async () => {
    pair();
    startLoop();
    const lead = createTask(db, "lead it", work, "lead").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "The slice", description: "do it", type: "investigator" }).id;
    readyTask(db, slice);
    claimNextReadyTask(db);
    // The lead failed, so the slice's ask is the developer's and is sent.
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(lead);
    const ask = askDeveloper(db, slice, "Back to the lead?");
    expect(choose(ask)).toBe(true);
    await until(() => fake.sent.length === 1);
    // The lead runs again: the ask is with it, and the phone says so.
    fake.delayNextEdit(100);
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    await until(() => fake.edits.length === 1);
    expect(lastEdit().text).toMatch(/↩️ No longer waiting for you \(with its lead again\)\.$/);
    // Recorded once Telegram answers the edit, not when the edit is seen.
    await until(() => phoneAskRows(db)[0]?.ended != null);
    expect(pendingMarks(db)).toEqual([]);
    // Passed on: the developer's again, sent again.
    passToDeveloper(db, lead, slice, "Yours");
    expect(choose(ask)).toBe(true);
    await until(() => fake.sent.length === 2);
    expect(bodies()[1]).toContain("passed on by its lead");
  });
});

describe("the bot's commands", () => {
  it("/help, /start and any other command get the help text; other chats get nothing", () => {
    pair();
    for (const body of ["/help", "/start", "/nonsense@sameboard_test_bot"]) {
      expect(handleUpdate(db, text(PHONE, body)).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    }
    expect(handleUpdate(db, text(999, "/help")).replies).toEqual([]);
    // Any other text answers an ask, or says none waits (slice 322); what is not text is said to be refused.
    expect(handleUpdate(db, text(PHONE, "hello")).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    expect(handleUpdate(db, { update_id: nextUpdate++, message: { chat: { id: PHONE, type: "private" } } }).replies).toEqual([{ chatId: PHONE, text: NOT_TEXT }]);
    expect(handleUpdate(db, { update_id: nextUpdate++, message: { chat: { id: 999, type: "private" } } }).replies).toEqual([]);
    expect(HELP_TEXT).toBe(
      [
        "sameboard sends here the asks that wait for you.",
        "• Reply to an ask's message to answer it in words.",
        "• Tap ✅ Approve to approve a plan or a hand-back.",
        "• Tap options, then 📨 Send, to answer an ask's decisions.",
        "• Tap a doc's button to read it.",
        "/asks lists the open asks, a button each: tap one to read it.",
      ].join("\n"),
    );
  });

  it("/asks says when none waits, else answers with a list; a tap sends that ask in full, its older copy marked", async () => {
    pair();
    startLoop();
    expect(handleUpdate(db, text(PHONE, "/asks")).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    const id = working();
    const ask = askDeveloper(db, id, "Open before");
    // Open at pairing and never sent by itself: /asks lists it, sending nothing in full.
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => fake.sent.length === 1);
    expect(bodies()[0]).toContain("Asks waiting for you (1):");
    expect(fake.messages[0].reply_markup.inline_keyboard).toHaveLength(1);
    expect(phoneAskRows(db)).toEqual([]);
    // The tap sends the ask whole.
    fake.tap(1, fake.messages[0].reply_markup.inline_keyboard[0][0].callback_data);
    await until(() => fake.sent.length === 2);
    expect(bodies()[1]).toContain("Open before");
    expect(fake.edits).toEqual([]);
    expect(fake.callbackAnswers.at(-1).text).toBe(`Sending default#${id}.`);
    // Again, from the same list: the first copy loses its buttons and says so, a new one is sent.
    await until(() => phoneAskRows(db)[0]?.sentAt != null);
    // The new copy's ids are recorded when Telegram answers its send, which may come after the edit is seen (task 447).
    fake.delayNextAnswer(200);
    fake.tap(1, fake.messages[0].reply_markup.inline_keyboard[0][0].callback_data);
    await until(() => fake.sent.length === 3);
    await until(() => fake.edits.length === 1);
    expect(fake.edits[0]).toMatchObject({ chat_id: PHONE, message_id: 2 });
    expect(fake.edits[0].text).toMatch(/↓ Sent again below\.$/);
    await until(() => phoneAskRows(db)[0]?.sentAt != null);
    expect(phoneAskRows(db)[0]!.telegramIds).toEqual([3]);
    // With phone.asks off for the project, /asks leaves it out.
    setSetting(db, "phone.asks", "off", { level: "user" });
    expect(handleUpdate(db, { ...text(PHONE, "/asks"), update_id: 90_000 }).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    expect(askById(db, ask.id)).toBeDefined();
  });

  it("registers the commands for the paired chat alone at start, and removes them for the chat it leaves", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    expect(fake.commands.get(PHONE)).toEqual([
      { command: "asks", description: expect.any(String) },
      { command: "help", description: expect.any(String) },
    ]);
    expect([...fake.commands.keys()]).toEqual([PHONE]);
    // A new pairing: the new chat gets them, the old chat's list and its asks' buttons go.
    choose(askDeveloper(db, working(), "For the old phone"));
    await until(() => fake.sent.length === 1);
    const { code } = startPairing(db);
    fake.push({ chat: { id: NEW_PHONE, type: "private", first_name: "Nour" }, text: code });
    await until(() => fake.commands.has(NEW_PHONE) && !fake.commands.has(PHONE));
    const removed = fake.requests.find((r: { method: string }) => r.method === "editMessageReplyMarkup");
    expect(removed.params).toMatchObject({ chat_id: PHONE, message_id: 1, reply_markup: { inline_keyboard: [] } });
    expect(phoneAskRows(db)).toEqual([]);
    expect(fake.sent.map((m: { chat_id: number; text: string }) => m.chat_id)).toContain(NEW_PHONE);
    expect(fake.sent.find((m: { chat_id: number }) => m.chat_id === NEW_PHONE).text).toBe(PAIRED_TEXT);
  });

  it("registers the commands at a start while a chat is paired, with no ask to send", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    await loop!.close();
    loop = undefined;
    fake.commands.clear();
    startLoop();
    await until(() => fake.commands.has(PHONE));
  });
});

describe("how the notifier chooses", () => {
  const settings = (over: Partial<{ enabled: boolean; events: string[]; command: string | undefined }> = {}) => () => ({ enabled: true, events: ["ask"] as never[], command: undefined, ...over }) as never;
  const noticeOf = (task: ReturnType<typeof createTask>, ask: { id: number }) =>
    askNotice({ id: task.id, project: "default", title: task.title, description: "d" }, "question", "Q", false, undefined, ask.id);

  it("sends to the phone with notifications off, or with ask out of notify.events, and with SAMEBOARD_NOTIFY=off", async () => {
    pair();
    startLoop();
    const queued: number[] = [];
    const phone = { queue: (id: number) => (queueAskForPhone(db, id, chatOf()) && loop!.kick(), queued.push(id)) };
    const id = working();
    const task = createTask(db, "x", work, "investigator");
    for (const over of [{ enabled: false }, { events: [] as string[] }, { enabled: false, events: [] as string[] }]) {
      createNotifier(() => {}, settings(over), { phone })(noticeOf(task, { id: 99 }));
    }
    expect(queued).toEqual([99, 99, 99]);
    // The real thing, through the core: an ask recorded, the notifier with notifications off.
    const ask = askDeveloper(db, id, "Silent desk, loud phone");
    createNotifier(() => {}, settings({ enabled: false }), { phone })(noticeOf(task, ask));
    await until(() => fake.sent.length === 1);
    expect(bodies()[0]).toContain("Silent desk, loud phone");
  });

  it("leaves notify.command as it was: the same arguments and environment, no ask id, phone paired or not", async () => {
    const record = join(home, "notifier.txt");
    const envRecord = join(home, "notifier-env.txt");
    process.env.FAKE_NOTIFIER_RECORD = record;
    process.env.FAKE_NOTIFIER_ENV_RECORD = envRecord;
    try {
      const task = createTask(db, "x", work, "investigator", undefined, "ready", undefined, [], "T");
      const run = async (phone?: { queue(id: number): void }) => {
        createNotifier(() => {}, settings({ command: FAKE_NOTIFIER }), phone === undefined ? {} : { phone })(noticeOf(task, { id: 5 }));
        await until(() => existsSync(record) && readFileSync(record, "utf8") !== "");
        await sleep(100);
      };
      await run();
      const without = [readFileSync(record, "utf8"), readFileSync(envRecord, "utf8")];
      writeFileSync(record, "");
      writeFileSync(envRecord, "");
      await run({ queue: () => {} });
      expect([readFileSync(record, "utf8"), readFileSync(envRecord, "utf8")]).toEqual(without);
      expect(without[1]).not.toContain("askId");
      expect(without[0]).toContain("Question");
    } finally {
      delete process.env.FAKE_NOTIFIER_RECORD;
      delete process.env.FAKE_NOTIFIER_ENV_RECORD;
    }
  });

  it("never lets the phone's failure reach the notifier: an error in queueing is said and the other destinations still run", async () => {
    const record = join(home, "notifier.txt");
    process.env.FAKE_NOTIFIER_RECORD = record;
    const said: string[] = [];
    try {
      const task = createTask(db, "x", work, "investigator", undefined, "ready", undefined, [], "T");
      createNotifier((l) => said.push(l), settings({ command: FAKE_NOTIFIER }), {
        phone: {
          queue: () => {
            throw new Error("store busy");
          },
        },
      })(noticeOf(task, { id: 5 }));
      await until(() => existsSync(record));
      await sleep(50);
      expect(readFileSync(record, "utf8")).toContain("Question");
      expect(said.join("\n")).toContain("store busy");
    } finally {
      delete process.env.FAKE_NOTIFIER_RECORD;
    }
  });
});

describe("when Telegram does not answer", () => {
  it("fails nothing, changes nothing, and sends the ask once Telegram answers again", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    fake.mode = "500";
    const id = working();
    const ask = askDeveloper(db, id, "While Telegram is down");
    choose(ask);
    await sleep(300);
    expect(lines.some((l) => l.startsWith("Telegram: unreachable"))).toBe(true);
    expect(listOpenAsks(db).map((a) => a.id)).toEqual([ask.id]);
    expect(phoneAskRows(db)[0]!.sentAt).toBeNull();
    fake.mode = undefined;
    await until(() => fake.sent.length === 1, 8000);
    expect(bodies()[0]).toContain("While Telegram is down");
    // The send lands before the loop says the outage ended, so wait for the line.
    await until(() => lines.includes("Telegram: reachable again."), 8000);
    await sleep(150);
    expect(fake.sent).toHaveLength(1);
  });

  it("does not send an ask that stopped waiting while Telegram was down", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    fake.mode = "500";
    const id = working();
    choose(askDeveloper(db, id, "Answered during the outage"));
    await sleep(150);
    tellTask(db, id, "answered");
    fake.mode = undefined;
    await sleep(500);
    expect(fake.sent).toEqual([]);
  });

  it("stops sending when Telegram refuses the token, and never logs it", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    fake.revoke(TOKEN);
    choose(askDeveloper(db, working(), "Refused?"));
    await until(() => (db.prepare("SELECT token_refused_at FROM phone_pairing").get() as { token_refused_at: string | null }).token_refused_at !== null, 8000);
    const calls = fake.requests.length;
    choose(askDeveloper(db, working("investigator", "More"), "Again?"));
    await sleep(300);
    expect(fake.requests.length).toBe(calls);
    expect(fake.sent).toEqual([]);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });
});

describe("the settings and the status", () => {
  it("shows phone.asks as an onoff option of Notifications, on by default, and says in the status when it is off", () => {
    recordBot(db, BOT);
    expect(phoneStatusLines(db.prepare("SELECT * FROM phone_pairing").get() ? undefined : undefined, true)).toEqual(["Nothing is set up: run sameboard phone pair."]);
    const row = { chatId: null, chatName: null, pairedAt: null, botUsername: BOT, code: null, codeExpiresAt: null, codeAttempts: 0, lastUpdateId: null, lastUpdateAt: null, tokenRefusedAt: null, conflictSince: null, sendsRefusedSince: null };
    expect(phoneStatusLines(row, true)).toEqual([`Bot @${BOT}, no phone paired: run sameboard phone pair.`]);
    expect(phoneStatusLines(row, true, new Date(), false)).toEqual([`Bot @${BOT}, no phone paired: run sameboard phone pair.`, "phone.asks is off."]);
  });

  it("forgetting the phone deletes what was sent", () => {
    pair();
    choose(askDeveloper(db, working(), "Sent?"));
    expect(phoneAskRows(db)).toHaveLength(1);
    forgetPhone(db);
    expect(phoneAskRows(db)).toEqual([]);
  });
});

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");
const longQuestion = (lines = 30) => Array.from({ length: lines }, (_, i) => `Line ${i}: ${"x".repeat(700)}`).join("\n\n");
const phoneMessages = (chat = PHONE) => fake.messages.filter((m: { chat_id: number }) => m.chat_id === chat);

describe("the sender's rules", () => {
  it("reads the count of attached files from the store", async () => {
    pair();
    startLoop();
    const id = working();
    choose(askDeveloper(db, id, "See the picture", "question", [], undefined, [{ name: "a.png", content: PNG }, { name: "b.png", content: PNG }]));
    await until(() => fake.sent.length === 1);
    expect(bodies()[0]).toContain("📎 2 files attached (pictures and PDFs are not sent here): open them on the Mac.");
  });

  it("keeps the gap between messages whatever the store does meanwhile", async () => {
    pair();
    startLoop({ sendGapMs: 300 });
    choose(askDeveloper(db, working(), longQuestion()));
    await until(() => phoneAskRows(db)[0]?.sentAt != null, 15000);
    const times: number[] = fake.sendTimes;
    expect(times.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(200);
  });

  it("waits Telegram's retry_after after a 429 on a send, whatever kicks the sender", async () => {
    pair();
    startLoop({ retryMs: 5000 });
    await until(() => fake.commands.has(PHONE));
    fake.mode = "429";
    fake.retryAfter = 1;
    choose(askDeveloper(db, working(), "Slow down"));
    await until(() => fake.requests.some((r: { method: string }) => r.method === "sendMessage"));
    const refusedAt = Date.now();
    fake.mode = undefined;
    // The sender's own commits and other writes move the store: none ends the wait.
    for (let i = 0; i < 5; i++) {
      db.prepare("UPDATE phone_pairing SET last_update_at = ? WHERE id = 1").run(new Date().toISOString());
      loop!.kick();
      await sleep(100);
    }
    expect(fake.sent).toEqual([]);
    await until(() => fake.sent.length === 1, 8000);
    expect(fake.sendTimes[0] - refusedAt).toBeGreaterThanOrEqual(700);
  });

  it("ends a row whose parts are all recorded already (the ask got shorter), and goes on to the next ask", async () => {
    pair();
    const ask = askDeveloper(db, working(), "Short now");
    choose(ask);
    db.prepare("UPDATE phone_asks SET telegram_message_ids = '[5,6,7]'").run();
    expect(nextToSend(db)).toBeUndefined();
    expect(phoneAskRows(db)[0]!.sentAt).not.toBeNull();
    // And through the loop: no hang, the next ask leaves.
    db.prepare("UPDATE phone_asks SET sent_at = NULL").run();
    startLoop();
    choose(askDeveloper(db, working("investigator", "Next"), "After it"));
    await until(() => fake.sent.length === 1);
    expect(bodies()[0]).toContain("After it");
  });

  it("sends the asks although Telegram refuses the command list, saying so once", async () => {
    fake.refuseMethod("setMyCommands");
    pair();
    startLoop();
    choose(askDeveloper(db, working(), "Commands refused"));
    await until(() => fake.sent.length === 1);
    await sleep(100);
    expect(fake.requests.filter((r: { method: string }) => r.method === "setMyCommands")).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("Telegram: the command list was refused"))).toHaveLength(1);
  });

  it("stops sending the rest of a long ask to a chat no longer paired, in flight", async () => {
    pair();
    fake.holdSend(2);
    startLoop({ sendGapMs: 20 });
    choose(askDeveloper(db, working(), longQuestion()));
    await until(() => fake.messages.length === 2); // part 2 accepted, its answer held
    const { code } = startPairing(db);
    handleUpdate(db, { ...text(NEW_PHONE, code), update_id: 90_001 });
    expect(phoneAskRows(db)).toEqual([]);
    fake.release();
    await sleep(500);
    expect(phoneMessages(PHONE)).toHaveLength(2);
  });

  it("sends nothing more during the gap after a new pairing", async () => {
    pair();
    startLoop({ sendGapMs: 700 });
    choose(askDeveloper(db, working(), longQuestion()));
    await until(() => fake.sent.length === 1); // the next part waits out the gap
    const { code } = startPairing(db);
    handleUpdate(db, { ...text(NEW_PHONE, code), update_id: 90_010 });
    await sleep(1200);
    expect(phoneMessages(PHONE)).toHaveLength(1);
  });

  it("sends nothing more during the gap after phone remove", async () => {
    pair();
    writeTelegramToken(home, TOKEN);
    startLoop({ sendGapMs: 700 });
    choose(askDeveloper(db, working(), longQuestion()));
    await until(() => fake.sent.length === 1);
    removeTelegramToken(home);
    forgetPhone(db);
    await sleep(1200);
    expect(fake.sent).toHaveLength(1);
  });

  it("sends nothing more when a stop comes during the gap", async () => {
    pair();
    startLoop({ sendGapMs: 700 });
    choose(askDeveloper(db, working(), longQuestion()));
    await until(() => fake.sent.length === 1);
    await loop!.close();
    loop = undefined;
    await sleep(900);
    expect(fake.sent).toHaveLength(1);
  });

  it("a tap while an ask is being sent in parts starts no second copy: it arrives whole and in order, and a tap after it sends another", async () => {
    pair();
    fake.holdSend(2);
    startLoop({ sendGapMs: 20 });
    const ask = askDeveloper(db, working(), longQuestion());
    choose(ask);
    await until(() => fake.messages.length === 2);
    const busy = handleUpdate(db, listTap(ask.id));
    expect(busy.toast?.text).toBe("Already being sent.");
    expect(busy.actions).toEqual([]);
    fake.release();
    await until(() => phoneAskRows(db)[0]?.sentAt != null, 15000);
    const total = phoneAskRows(db)[0]!.telegramIds.length;
    const marks = bodies().map((b: string) => Number(b.match(/^\((\d+)\//)![1]));
    expect(marks).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(fake.edits).toEqual([]);
    // After the copy arrived, a tap sends another, whole and in order, the old last part marked.
    const again = handleUpdate(db, listTap(ask.id));
    expect(again.actions).toEqual([expect.objectContaining({ kind: "edit", messageId: total })]);
    loop!.kick();
    await until(() => phoneAskRows(db)[0]?.sentAt != null && fake.sent.length === 2 * total, 15000);
    expect(bodies().slice(total).map((b: string) => Number(b.match(/^\((\d+)\//)![1]))).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  });

  it("a second tap while the ask is queued, with no part sent yet, still makes one copy", async () => {
    pair();
    startLoop({ sendGapMs: 20 });
    await until(() => fake.commands.has(PHONE));
    const ask = askDeveloper(db, working(), "Queued twice");
    handleUpdate(db, listTap(ask.id));
    handleUpdate(db, listTap(ask.id));
    loop!.kick();
    await until(() => fake.sent.length >= 1);
    await sleep(200);
    expect(fake.sent).toHaveLength(1);
    expect(phoneAskRows(db)).toHaveLength(1);
  });

  it("does not send the rest of a long ask answered while it was being sent, and marks it", async () => {
    pair();
    fake.holdSend(2);
    startLoop({ sendGapMs: 20 });
    const id = working();
    choose(askDeveloper(db, id, longQuestion()));
    await until(() => fake.messages.length === 2);
    tellTask(db, id, "answered");
    fake.release();
    await until(() => fake.edits.length === 1);
    await sleep(200);
    expect(fake.sent).toHaveLength(2);
    expect(fake.edits[0].message_id).toBe(2);
    expect(phoneAskRows(db)[0]).toMatchObject({ ended: "elsewhere" });
  });

  it("finishes a partly sent ask after phone.asks went off", async () => {
    pair();
    fake.holdSend(2);
    startLoop({ sendGapMs: 20 });
    choose(askDeveloper(db, working(), longQuestion(6)));
    await until(() => fake.messages.length === 2);
    setSetting(db, "phone.asks", "off", { level: "user" });
    fake.release();
    await until(() => phoneAskRows(db)[0]?.sentAt != null, 15000);
    expect(phoneAskRows(db)[0]!.telegramIds.length).toBeGreaterThanOrEqual(2);
  });

  it("starts a refused row over at a tap on the /asks list, and says its refusal once", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    fake.refuseMethod("sendMessage");
    const ask = askDeveloper(db, working(), "Refused until asked again");
    choose(ask);
    await until(() => lines.some((l) => l.includes("was refused")));
    fake.allowMethod("sendMessage");
    handleUpdate(db, listTap(ask.id));
    loop!.kick();
    await until(() => fake.sent.length === 1, 1500); // long before the back-off ends
    expect(lines.filter((l) => l.includes("was refused"))).toHaveLength(1);
  });

  it("tries a row Telegram refused again after the longest back-off", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    fake.refuseMethod("sendMessage");
    choose(askDeveloper(db, working(), "Refused once"));
    await until(() => lines.some((l) => l.includes("was refused")));
    fake.allowMethod("sendMessage");
    await until(() => fake.sent.length === 1, 8000);
    expect(bodies()[0]).toContain("Refused once");
  });

  it("tells asks refused for a lasting while (the chat blocked the bot), not only in daemon.log (task 359)", async () => {
    pair();
    const states: string[] = [];
    startLoop({ onPhoneState: (s) => states.push(s) });
    await until(() => fake.commands.has(PHONE));
    // The paired chat blocked the bot: Telegram answers 403 to every message.
    fake.refuseMethod("sendMessage", 403);
    choose(askDeveloper(db, working(), "Never reaches the phone"));
    // Lasting is 10 minutes, scaled with retryMs 40: 4.8 seconds; the row is tried again every 2.4 seconds.
    await until(() => states.includes("sends-refused"), 12_000);
    expect(states).toEqual(["sends-refused"]);
    fake.allowMethod("sendMessage");
    await until(() => states.includes("sends-accepted"), 8000);
    expect(states).toEqual(["sends-refused", "sends-accepted"]);
    expect(fake.sent).toHaveLength(1);
  }, 30_000);

  it("does not send an ask chosen before phone.asks was turned off", async () => {
    pair();
    choose(askDeveloper(db, working(), "Chosen, then off"));
    setSetting(db, "phone.asks", "off", { level: "user" });
    startLoop();
    await sleep(300);
    expect(fake.sent).toEqual([]);
    expect(phoneAskRows(db)).toEqual([]);
  });

  it("waits for a send in flight at a stop, and has recorded it", async () => {
    pair();
    startLoop();
    await until(() => fake.commands.has(PHONE));
    fake.delayNextAnswer(500);
    choose(askDeveloper(db, working(), "In flight"));
    await until(() => fake.messages.length === 1);
    const stopped = Date.now();
    await loop!.close();
    loop = undefined;
    expect(Date.now() - stopped).toBeGreaterThanOrEqual(350);
    expect(phoneAskRows(db)[0]).toMatchObject({ telegramIds: [1] });
    expect(phoneAskRows(db)[0]!.sentAt).not.toBeNull();
  });

  it("keeps the indent of a line that starts a part", () => {
    const text = `${"a".repeat(8)}\n    indented`;
    expect(splitText(text, 15)).toEqual(["a".repeat(8), "    indented"]);
  });
});

describe("the /asks list (slice 7)", () => {
  const listOf = () => handleUpdate(db, text(PHONE, "/asks"));
  const tapOf = (update: TelegramUpdate) => handleUpdate(db, update);

  it("lists the open asks oldest first, a line and a button each, the cut covering the whole line, with no row written and nothing in full", () => {
    pair();
    const a = askDeveloper(db, working("investigator", "First task"), "Question one\nsecond line is not shown");
    const b = askDeveloper(db, working("builder", `Second ${"long ".repeat(14)}`), `Approve ${"words ".repeat(30)}`, "plan");
    const c = askDeveloper(db, working("investigator", "Third"), "Done?", "plan");
    const effect = listOf();
    expect(effect.actions).toEqual([]);
    expect(effect.replies).toHaveLength(1);
    const reply = effect.replies[0]!;
    const lines = reply.text.split("\n");
    expect(lines[0]).toBe("Asks waiting for you (3):");
    expect(lines[2]).toBe(`default#${a.taskId} First task · Question: Question one`);
    expect(lines[3]!.startsWith(`default#${b.taskId} Second long long`)).toBe(true);
    expect(lines[3]!.length).toBeLessThanOrEqual(120);
    expect(lines[3]!.endsWith("…")).toBe(true);
    expect(lines[4]).toBe(`default#${c.taskId} Third · Plan: Done?`);
    expect(reply.text).not.toContain("second line");
    expect(reply.buttons!.flat().map((x) => x.data)).toEqual([a, b, c].map((x) => listData(x.id, listStamp(phonePairing(db)!.pairedAt)!)));
    expect(reply.buttons!.every((r) => r.length === 1)).toBe(true);
    expect(phoneAskRows(db)).toEqual([]); // a list is no choice of the phone and sends nothing
  });

  it("is the same list with one ask and one button; none says so; an ask of a project with phone.asks off is left out", () => {
    pair();
    expect(listOf().replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    const only = askDeveloper(db, working(), "Only one");
    expect(listOf().replies[0]!.buttons).toHaveLength(1);
    addProject(db, "quiet");
    setSetting(db, "phone.asks", "off", { level: "project", project: "quiet" });
    const other = createTask(db, "Other project", work, "investigator", undefined, "ready", "quiet").id;
    claimNextReadyTask(db);
    askDeveloper(db, other, "In quiet?");
    const effect = listOf();
    expect(effect.replies[0]!.text).toContain("Asks waiting for you (1):");
    expect(effect.replies[0]!.buttons!.flat()[0]!.data).toContain(`l:${only.id}:`);
  });

  it("answers from the paired chat alone, and a tap sends only that ask, never answering any task", () => {
    pair();
    const a = askDeveloper(db, working("investigator", "A"), "Qa");
    const b = askDeveloper(db, working("investigator", "B"), "Qb");
    expect(handleUpdate(db, text(999, "/asks")).replies).toEqual([]);
    const entries = (db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;
    const effect = tapOf(listTap(b.id));
    expect(effect.toast?.text).toBe(`Sending default#${b.taskId}.`);
    expect(effect.replies).toEqual([]);
    expect(phoneAskRows(db).map((r) => r.messageId)).toEqual([b.id]); // a is untouched: no row
    expect((db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n).toBe(entries);
    expect(askById(db, a.id)).toBeDefined();
    expect(tapOf(listTap(a.id, 999)).toast).toBeUndefined(); // another chat: nothing at all
  });

  it("starts an ask that ended while it is the developer's again clean, and keeps what is staged on a copy still open", () => {
    pair();
    const ask = askDeveloper(db, working(), "Again?");
    queueAskForPhone(db, ask.id, PHONE);
    db.prepare("UPDATE phone_asks SET ended = 'lead', ended_at = 'x', telegram_message_ids = '[5]', comment = 'old' WHERE message_id = ?").run(ask.id);
    const effect = tapOf(listTap(ask.id));
    expect(effect.actions).toEqual([]); // the old copy was marked already
    expect(phoneAskRows(db)[0]).toMatchObject({ ended: null, telegramIds: [], sentAt: null, comment: null });
  });

  it("refuses a button of an ask answered, closed or with its lead, saying so and changing nothing", () => {
    pair();
    const answered = askDeveloper(db, working("investigator", "Answered"), "Q1");
    const closed = askDeveloper(db, working("investigator", "Closed"), "Q2");
    closeTask(db, closed.taskId, "done");
    const lead = createTask(db, "lead it", work, "lead").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "The slice", description: "do it", type: "investigator" }).id;
    readyTask(db, slice);
    claimNextReadyTask(db);
    const withLead = askDeveloper(db, slice, "Q3");
    tellTask(db, answered.taskId, "done at the desk");
    const before = (db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;
    expect(tapOf(listTap(answered.id)).replies[0]!.text).toBe(`default#${answered.taskId}: this ask was already answered. Nothing was sent.`);
    expect(tapOf(listTap(closed.id)).replies[0]!.text).toContain("closed");
    expect(tapOf(listTap(withLead.id)).replies[0]!.text).toContain("is with its lead");
    expect(phoneAskRows(db)).toEqual([]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n).toBe(before);
  });

  it("says phone.asks is off for the project, in a line of its own, when it was turned off since the list", () => {
    pair();
    const ask = askDeveloper(db, working(), "Off now?");
    const list = listOf();
    setSetting(db, "phone.asks", "off", { level: "user" });
    const effect = tapOf({ ...listTap(ask.id), update_id: nextUpdate++ });
    expect(list.replies[0]!.buttons).toHaveLength(1);
    expect(effect.replies[0]!.text).toBe(`default#${ask.taskId}: phone.asks is off for its project, so it is not sent here. Nothing was sent.`);
    expect(phoneAskRows(db)).toEqual([]);
  });

  it("gives the out-of-date line for a missing ask, bad data, and a list made under an earlier pairing; nothing at all after phone remove", () => {
    pair();
    const ask = askDeveloper(db, working(), "Stale?");
    const oldStamp = listStamp(phonePairing(db)!.pairedAt)!;
    expect(tapOf(listTap(999_999)).toast?.text).toBe("This button is out of date.");
    expect(tapOf({ ...listTap(ask.id), callback_query: { ...listTap(ask.id).callback_query!, data: "l:abc" } }).toast?.text).toBe("This button is out of date.");
    expect(tapOf(listTap(ask.id, PHONE, "zzzz")).toast?.text).toBe("This button is out of date.");
    // The same chat paired again: the stamp differs, so the older list is out of date.
    db.prepare("UPDATE phone_pairing SET paired_at = ? WHERE id = 1").run(new Date(Date.now() + 5000).toISOString());
    expect(tapOf(listTap(ask.id, PHONE, oldStamp)).toast?.text).toBe("This button is out of date.");
    expect(phoneAskRows(db)).toEqual([]);
    // After `phone remove` the pairing is gone: the tap gets nothing and sends nothing.
    forgetPhone(db);
    const gone = tapOf(listTap(ask.id, PHONE, listStamp(new Date().toISOString())!));
    expect(gone).toMatchObject({ replies: [], actions: [] });
    expect(gone.toast).toBeUndefined();
    expect(phoneAskRows(db)).toEqual([]);
  });

  it("keeps every button's data within Telegram's 64 bytes", () => {
    expect(Buffer.byteLength(listData(999_999_999_999_999, "zzzzzzzzzzzz"))).toBeLessThanOrEqual(64);
  });

  it("arrives whole when long: several messages of at most LIST_BUTTONS buttons, every ask once, answered with Telegram's own limits", async () => {
    pair();
    startLoop({ sendGapMs: 5 });
    const total = LIST_BUTTONS + 12;
    const asks = Array.from({ length: total }, (_, i) => askDeveloper(db, working("investigator", `Task ${i}`), `Question ${i}`));
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => fake.sent.length === 2);
    const keyboards = fake.messages.map((m: { reply_markup: { inline_keyboard: unknown[][] } }) => m.reply_markup.inline_keyboard);
    expect(keyboards.map((k: unknown[][]) => k.length)).toEqual([LIST_BUTTONS, 12]);
    expect(bodies()[0]).toMatch(/^\(1\/2\) Asks waiting for you \(62\):/);
    expect(bodies()[1]).toMatch(/^\(2\/2\) /);
    const ids = keyboards.flat().map((r: { callback_data: string }[]) => Number(r[0]!.callback_data.split(":")[1]));
    expect(ids).toEqual(asks.map((a) => a.id));
    expect(phoneAskRows(db)).toEqual([]);
  });

  it("says the list could not be shown whole when Telegram refuses a message of it, and never fails for the number of asks", async () => {
    pair();
    startLoop({ sendGapMs: 5 });
    await until(() => fake.commands.has(PHONE));
    for (let i = 0; i < LIST_BUTTONS + 5; i++) askDeveloper(db, working("investigator", `T${i}`), `Q${i}`);
    fake.maxButtons = 20; // the first message (50 buttons) is refused, the second (5) is not
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => bodies().includes(LIST_NOT_WHOLE));
    expect(bodies().filter((b: string) => b.startsWith("(2/2)"))).toHaveLength(1);
    expect(lines.some((l) => l.includes("a reply could not be sent"))).toBe(true);
    // The next /asks is answered all the same.
    fake.maxButtons = undefined;
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => bodies().filter((b: string) => b.startsWith("(1/2)")).length === 1);
  });

  it("does not wait for a slow-down: the list is lost (the log says so) and the next /asks, at once, is answered", async () => {
    pair();
    startLoop({ sendGapMs: 5 });
    await until(() => fake.commands.has(PHONE));
    askDeveloper(db, working(), "Slow down");
    fake.refuseMethod("sendMessage", 429, 30);
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => lines.some((l) => l.includes("a reply could not be sent")));
    expect(fake.sent).toEqual([]); // the line saying the list is not whole was refused too: only the log says it
    await sleep(300);
    // The list message was tried once, and the line once: no retry of the list.
    expect(fake.requests.filter((r: { method: string }) => r.method === "sendMessage")).toHaveLength(2);
    fake.allowMethod("sendMessage");
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => bodies().some((b: string) => b.startsWith("Asks waiting for you (1):")), 2000);
  });

  it("starts over, at a tap on the list, an ask whose part 2 Telegram refused and the sender left for its back-off", async () => {
    pair();
    startLoop({ sendGapMs: 150 });
    await until(() => fake.commands.has(PHONE));
    const ask = askDeveloper(db, working(), longQuestion());
    choose(ask);
    await until(() => fake.sent.length === 1);
    fake.refuseMethod("sendMessage");
    await until(() => lines.some((l) => l.includes("was refused")));
    expect(phoneAskRows(db)[0]!.telegramIds).toEqual([1]);
    fake.allowMethod("sendMessage");
    fake.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: "/asks" });
    await until(() => fake.sent.length === 2);
    const list = fake.messages[1];
    fake.tap(list.message_id, list.reply_markup.inline_keyboard[0][0].callback_data);
    await until(() => phoneAskRows(db)[0]?.sentAt != null, 15000);
    const total = phoneAskRows(db)[0]!.telegramIds.length;
    // The partial copy stays, its last part marked; the new copy is whole and in order.
    expect(fake.edits).toHaveLength(1);
    expect(fake.edits[0]).toMatchObject({ message_id: 1 });
    expect(fake.edits[0].text).toMatch(/↓ Sent again below\.$/);
    const marks = bodies().slice(2).map((b: string) => Number(b.match(/^\((\d+)\//)![1]));
    expect(marks).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  });
});
