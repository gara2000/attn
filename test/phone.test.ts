import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/core/index.js";
import {
  CODE_VOIDED,
  codeState,
  handleUpdate,
  HELP_TEXT,
  NO_DAEMON_FOR_PAIR,
  NO_PHONE_PAIRED,
  NOTHING_SET_UP,
  PAIRED_TEXT,
  phonePairing,
  phoneStatusLines,
  recordBot,
  recordTokenRefused,
  recordPhoneTrouble,
  dateTime,
  clearPhoneTrouble,
  REMOVED_TEXT,
  startPairing,
  TEST_TEXT,
  TOKEN_ACCEPTED_LOG,
  TOKEN_REFUSED_LOG,
  TOKEN_WRONG,
  UNPAIRED_TEXT,
  WRONG_CODE_TEXT,
  forgetPhone,
  type TelegramUpdate,
} from "../src/core/phone.js";
import { NO_ASK_WAITS } from "../src/core/phone-asks.js";
import { getMe, hideToken, readTelegramToken, sendMessage, startTelegram, TelegramError, telegramTokenKept, telegramTokenPath, writeTelegramToken } from "../src/daemon/telegram.js";
import { BEFORE_PHONE_PAIRING, BEFORE_PHONE_TROUBLE } from "./asks.js";
import { RUN_HOME } from "./run-home.js";
// @ts-expect-error: a plain JavaScript fixture
import { startFakeTelegram } from "./fixtures/fake-telegram.mjs";
import { startPageListener, type StatusResponse } from "../src/daemon/page.js";
import { keyedFetch, pageKey } from "./page-key.js";

// The phone's pairing with a Telegram bot (ADR 0017, task 320), against the fake Telegram only.
// An obviously fake token: no test holds a real one.
const TOKEN = "123456:FAKE-test-token_not-real";
const OTHER_TOKEN = "654321:ANOTHER-fake-token_not-real";
const BOT = "sameboard_test_bot";
const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
// Times are printed in local time: the tests read them in UTC.
process.env.TZ = "UTC";

type Fake = Awaited<ReturnType<typeof startFakeTelegram>>;

let home: string;
let db: DatabaseSync;
let fake: Fake | undefined;
const savedApi = process.env.SAMEBOARD_TELEGRAM_API;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-")));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(async () => {
  db.close();
  await fake?.close();
  fake = undefined;
  process.env.SAMEBOARD_HOME = RUN_HOME;
  process.env.SAMEBOARD_TELEGRAM_API = savedApi;
  rmSync(home, { recursive: true, force: true });
});

let nextUpdate = 1;
const text = (chatId: number, body: string, type = "private", firstName = "Firas"): TelegramUpdate => ({
  update_id: nextUpdate++,
  message: { chat: { id: chatId, type, first_name: firstName }, text: body },
});
const PHONE = 111;
const STRANGER = 222;
const NEW_PHONE = 333;
const T0 = new Date("2026-12-19T15:33:00Z");
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

function pairedAt(chatId: number, at = T0): void {
  recordBot(db, BOT);
  const { code } = startPairing(db, at);
  handleUpdate(db, text(chatId, code), at);
}

describe("the store", () => {
  it("adds the table phone_pairing as a schema step, with every column of the design", () => {
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    const columns = (db.prepare("PRAGMA table_info(phone_pairing)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual([
      "id",
      "chat_id",
      "chat_name",
      "paired_at",
      "bot_username",
      "code",
      "code_expires_at",
      "code_attempts",
      "last_update_id",
      "last_update_at",
      "token_refused_at",
      "kept_text",
      "kept_text_at",
      "conflict_since",
      "sends_refused_since",
    ]);
  });

  it("upgrades a store of step 53 keeping its pairing, with no trouble recorded (task 359)", () => {
    recordBot(db, BOT);
    db.exec(BEFORE_PHONE_TROUBLE);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(phonePairing(db)).toMatchObject({ botUsername: BOT, conflictSince: null, sendsRefusedSince: null });
  });

  it("upgrades a store of step 49, and holds one row at most", () => {
    db.exec(BEFORE_PHONE_PAIRING);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(phonePairing(db)).toBeUndefined();
    recordBot(db, BOT);
    recordBot(db, "other_bot");
    expect(phonePairing(db)!.botUsername).toBe("other_bot");
    expect(() => db.prepare("INSERT INTO phone_pairing (id) VALUES (2)").run()).toThrow();
  });
});

describe("pairing's rules", () => {
  it("makes a 6-digit code, valid 10 minutes", () => {
    recordBot(db, BOT);
    const { code, expiresAt } = startPairing(db, T0);
    expect(code).toMatch(/^\d{6}$/);
    expect(expiresAt).toBe(later(10).toISOString());
    expect(codeState(phonePairing(db)!, later(9))).toEqual({ kind: "waiting", expiresAt, attempts: 0 });
    expect(codeState(phonePairing(db)!, later(10))).toEqual({ kind: "expired", expiresAt });
  });

  it("pairs the private chat that sends the right code, spaces ignored, and the code is used once", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    const effect = handleUpdate(db, text(PHONE, `${code.slice(0, 3)} ${code.slice(3)}`), later(1));
    expect(effect.replies).toEqual([{ chatId: PHONE, text: PAIRED_TEXT }]);
    expect(effect.replies[0]!.text).toContain("/asks");
    expect(effect.replies[0]!.text).toContain("/help");
    const row = phonePairing(db)!;
    expect(row).toMatchObject({ chatId: PHONE, chatName: "Firas", pairedAt: later(1).toISOString(), code: null, codeAttempts: 0 });
    // Sent again, from another chat: nothing (no code pending).
    expect(handleUpdate(db, text(STRANGER, code), later(2))).toEqual({ replies: [], actions: [], log: [] });
    expect(phonePairing(db)!.chatId).toBe(PHONE);
  });

  it("never pairs a group or a channel, even with the right code, and answers it nothing", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    expect(handleUpdate(db, text(STRANGER, code, "group"), later(1)).replies).toEqual([]);
    expect(handleUpdate(db, text(STRANGER, code, "supergroup"), later(1)).replies).toEqual([]);
    expect(handleUpdate(db, text(STRANGER, code, "channel"), later(1)).replies).toEqual([]);
    expect(phonePairing(db)).toMatchObject({ chatId: null, code, codeAttempts: 0 });
  });

  it("answers a chat that is not paired nothing: a wrong code counts, unanswered, and 5 from any chats void the code", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      expect(handleUpdate(db, text(STRANGER + i, wrong), later(1)).replies).toEqual([]);
      expect(phonePairing(db)!.codeAttempts).toBe(i);
    }
    expect(codeState(phonePairing(db)!, later(1)).kind).toBe("waiting");
    handleUpdate(db, text(STRANGER, wrong), later(1));
    expect(codeState(phonePairing(db)!, later(1))).toEqual({ kind: "voided" });
    // Void: the right code no longer pairs.
    expect(handleUpdate(db, text(PHONE, code), later(2)).replies).toEqual([]);
    expect(phonePairing(db)!.chatId).toBeNull();
    // Anything else from a chat not paired: nothing.
    for (const body of ["/start", "hello", "123456"]) expect(handleUpdate(db, text(STRANGER, body), later(3)).replies).toEqual([]);
  });

  it("takes a 6-digit text from the paired chat as an attempt while a code is pending, and answers a wrong one there", () => {
    pairedAt(PHONE);
    // No code pending: a code-shaped text and any other text of the paired chat are plain texts (no ask waits).
    expect(handleUpdate(db, text(PHONE, "123456"), later(1)).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    expect(handleUpdate(db, text(PHONE, "hello"), later(1)).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    expect(handleUpdate(db, text(STRANGER, "123456"), later(1))).toEqual({ replies: [], actions: [], log: [] });
    const { code } = startPairing(db, later(2));
    const wrong = code === "000000" ? "111111" : "000000";
    expect(handleUpdate(db, text(PHONE, wrong), later(3)).replies).toEqual([{ chatId: PHONE, text: WRONG_CODE_TEXT }]);
    expect(phonePairing(db)!.codeAttempts).toBe(1);
    expect(handleUpdate(db, text(PHONE, "hello"), later(3)).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
  });

  it("pairing again keeps the old chat until the new code is sent, then binds the new chat and tells the old one", () => {
    pairedAt(PHONE);
    const { code } = startPairing(db, later(5));
    expect(phonePairing(db)!.chatId).toBe(PHONE);
    const effect = handleUpdate(db, text(NEW_PHONE, code, "private", "Nour"), later(6));
    expect(effect.replies).toEqual([
      { chatId: NEW_PHONE, text: PAIRED_TEXT },
      { chatId: PHONE, text: UNPAIRED_TEXT },
    ]);
    expect(phonePairing(db)).toMatchObject({ chatId: NEW_PHONE, chatName: "Nour" });
  });

  it("the same chat pairing again gets a new paired_at, which is how phone pair sees it", () => {
    pairedAt(PHONE);
    const before = phonePairing(db)!.pairedAt;
    const { code } = startPairing(db, later(5));
    expect(handleUpdate(db, text(PHONE, code), later(6)).replies).toEqual([{ chatId: PHONE, text: PAIRED_TEXT }]);
    expect(phonePairing(db)!.pairedAt).not.toBe(before);
  });

  it("acts on an update once: one at or below the last read is skipped, unless the last read is not trusted", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    const wrong = text(STRANGER, code === "000000" ? "111111" : "000000");
    handleUpdate(db, wrong, later(1));
    handleUpdate(db, wrong, later(1));
    expect(phonePairing(db)).toMatchObject({ codeAttempts: 1, lastUpdateId: wrong.update_id, lastUpdateAt: later(1).toISOString() });
    handleUpdate(db, wrong, later(1), false);
    expect(phonePairing(db)!.codeAttempts).toBe(2);
  });

  it("writes nothing when the row is gone (phone remove meanwhile)", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    forgetPhone(db);
    expect(handleUpdate(db, text(PHONE, code), later(1))).toEqual({ replies: [], actions: [], log: [] });
    expect(phonePairing(db)).toBeUndefined();
  });

  it("takes no message sent before the code was made as an attempt (a day of unread messages at a first pairing)", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    const old = (body: string, at: Date): TelegramUpdate => ({ ...text(STRANGER, body), message: { ...text(STRANGER, body).message!, date: Math.floor(at.getTime() / 1000) } });
    for (let i = 0; i < 6; i++) expect(handleUpdate(db, old("000000", later(-60)), later(1)).replies).toEqual([]);
    expect(codeState(phonePairing(db)!, later(1))).toEqual({ kind: "waiting", expiresAt: later(10).toISOString(), attempts: 0 });
    const right = { ...text(PHONE, code), message: { ...text(PHONE, code).message!, date: Math.floor(later(1).getTime() / 1000) } };
    expect(handleUpdate(db, right, later(1)).replies).toEqual([{ chatId: PHONE, text: PAIRED_TEXT }]);
  });

  it("an expired code pairs nothing", () => {
    recordBot(db, BOT);
    const { code } = startPairing(db, T0);
    expect(handleUpdate(db, text(PHONE, code), later(11)).replies).toEqual([]);
    expect(phonePairing(db)!.chatId).toBeNull();
  });
});

describe("phone status's lines", () => {
  it("says a lasting trouble while it is recorded, each told once, and a new pairing clears the refused asks (task 359)", () => {
    recordBot(db, BOT);
    pairedAt(PHONE);
    expect(recordPhoneTrouble(db, "conflict", T0)).toBe(true);
    expect(recordPhoneTrouble(db, "conflict", later(5))).toBe(false); // once per episode: the first time is kept
    expect(recordPhoneTrouble(db, "sends-refused", later(1))).toBe(true);
    expect(phoneStatusLines(phonePairing(db), true, later(10)).slice(1)).toEqual([
      "Another program reads this bot's updates (Telegram answers 409) since " + dateTime(T0.toISOString()) + ": the phone's answers may not reach sameboard. Stop the other sameboard daemon or client of this bot.",
      "Telegram refuses the asks sent to the Telegram chat of Firas since " + dateTime(later(1).toISOString()) + " (the chat may have blocked the bot): run sameboard phone pair again.",
    ]);
    expect(clearPhoneTrouble(db, "conflict")).toBe(true);
    expect(clearPhoneTrouble(db, "conflict")).toBe(false);
    // Pairing a chat again starts its sends afresh.
    const { code } = startPairing(db, later(20));
    handleUpdate(db, text(PHONE, code), later(20));
    expect(phonePairing(db)).toMatchObject({ conflictSince: null, sendsRefusedSince: null });
    expect(phoneStatusLines(phonePairing(db), true, later(21))).toHaveLength(1);
  });

  it("GET /api/status carries the same lines, and whether one warns (task 385)", async () => {
    const page = await startPageListener(db, {
      key: pageKey(),
      port: 0,
      home,
      build: "sameboard 0.0.0 (test)",
      startedAt: T0.toISOString(),
      maxAgents: () => 1,
      awake: () => ({ holding: false, agents: 0 }),
      phoneTokenKept: () => telegramTokenKept(home),
      watch: openDatabase(),
      watchMs: 20,
    });
    try {
      const phone = async () => ((await (await keyedFetch(`${page.url}/api/status`)).json()) as StatusResponse).phone;
      expect(await phone()).toEqual({ lines: [NOTHING_SET_UP], warning: false });
      writeTelegramToken(home, TOKEN);
      pairedAt(PHONE);
      expect(await phone()).toEqual({ lines: phoneStatusLines(phonePairing(db), true), warning: false });
      recordPhoneTrouble(db, "conflict", T0);
      const shown = await phone();
      expect(shown.warning).toBe(true);
      expect(shown.lines).toEqual(phoneStatusLines(phonePairing(db), true));
      expect(shown.lines[1]).toMatch(/^Another program reads this bot's updates \(Telegram answers 409\)/);
      expect(JSON.stringify(shown)).not.toContain(TOKEN);
      clearPhoneTrouble(db, "conflict");
      recordTokenRefused(db, T0);
      expect((await phone()).warning).toBe(true);
    } finally {
      await page.close();
    }
  });

  it("says each state with the design's lines", () => {
    expect(phoneStatusLines(undefined, false, T0)).toEqual([NOTHING_SET_UP]);
    recordBot(db, BOT);
    // A row but no token kept: nothing is set up.
    expect(phoneStatusLines(phonePairing(db), false, T0)).toEqual([NOTHING_SET_UP]);
    expect(phoneStatusLines(phonePairing(db), true, T0)).toEqual([`Bot @${BOT}, no phone paired: run sameboard phone pair.`]);
    const { code } = startPairing(db, T0);
    expect(phoneStatusLines(phonePairing(db), true, later(1))).toEqual([`Bot @${BOT}, no phone paired: run sameboard phone pair.`, "A code is waiting, valid until 15:43."]);
    const wrong = code === "000000" ? "111111" : "000000";
    handleUpdate(db, text(STRANGER, wrong), later(1));
    expect(phoneStatusLines(phonePairing(db), true, later(1)).slice(1)).toEqual(["A code is waiting, valid until 15:43.", "1 wrong code was sent; 4 attempts left."]);
    handleUpdate(db, text(STRANGER, wrong), later(1));
    expect(phoneStatusLines(phonePairing(db), true, later(1))[2]).toBe("2 wrong codes were sent; 3 attempts left.");
    expect(phoneStatusLines(phonePairing(db), true, later(12)).slice(1)).toEqual(["The last code expired unused at 15:43."]);
    for (let i = 0; i < 3; i++) handleUpdate(db, text(STRANGER, wrong), later(2));
    expect(phoneStatusLines(phonePairing(db), true, later(2)).slice(1)).toEqual(["The last code was voided after 5 wrong codes: run sameboard phone pair again."]);
    const fresh = startPairing(db, later(20));
    handleUpdate(db, text(PHONE, fresh.code), later(20));
    expect(phoneStatusLines(phonePairing(db), true, later(21))).toEqual([`Paired with the Telegram chat of Firas (@${BOT}) since 19 Dec 2026 15:53.`]);
    recordTokenRefused(db, later(30));
    expect(phoneStatusLines(phonePairing(db), true, later(31))).toEqual([
      `Paired with the Telegram chat of Firas (@${BOT}) since 19 Dec 2026 15:53.`,
      "Telegram refused the token on 19 Dec 2026 16:03: run sameboard phone remove, then sameboard phone pair with a new token.",
      "The daemon checks it again every 5 minutes: if Telegram accepts it, the phone works again by itself.",
    ]);
  });
});

describe("the token's file", () => {
  it("is written owner-only, made owner-only when read, and junk in it is no token", () => {
    writeTelegramToken(home, TOKEN);
    expect(statSync(telegramTokenPath(home)).mode & 0o777).toBe(0o600);
    chmodSync(telegramTokenPath(home), 0o644);
    expect(readTelegramToken(home)).toBe(TOKEN);
    expect(statSync(telegramTokenPath(home)).mode & 0o777).toBe(0o600);
    writeFileSync(telegramTokenPath(home), "not a token\n");
    expect(readTelegramToken(home)).toBeUndefined();
    writeTelegramToken(home, OTHER_TOKEN); // junk is replaced
    expect(readTelegramToken(home)).toBe(OTHER_TOKEN);
  });
});

describe("telegram.ts", () => {
  it("turns Telegram's answers into kinds, and keeps the token out of every error text", async () => {
    fake = await startFakeTelegram({ tokens: { [TOKEN]: BOT } });
    process.env.SAMEBOARD_TELEGRAM_API = fake.url;
    expect(await getMe(TOKEN)).toEqual({ username: BOT, firstName: "sameboard" });
    await expect(getMe(OTHER_TOKEN)).rejects.toMatchObject({ kind: "refused-token" });
    fake.mode = "409";
    await expect(getMe(TOKEN)).rejects.toMatchObject({ kind: "conflict" });
    fake.mode = "429";
    await expect(getMe(TOKEN)).rejects.toMatchObject({ kind: "slow-down", retryAfter: 1 });
    fake.mode = "500";
    await expect(getMe(TOKEN)).rejects.toMatchObject({ kind: "unreachable" });
    fake.mode = "silent";
    await expect(getMe(TOKEN, { limitMs: 200 })).rejects.toMatchObject({ kind: "unreachable", message: "no answer within 0 seconds" });
    fake.mode = undefined;
    await sendMessage(TOKEN, PHONE, "hi");
    expect(fake.sent).toEqual([{ token: TOKEN, chat_id: PHONE, text: "hi" }]);
  });

  it("replaces the token in an error text that would hold it, the candidate's included", async () => {
    // An address fetch cannot parse: its error names the whole address, token and all.
    process.env.SAMEBOARD_TELEGRAM_API = "http://bad host";
    const error = await getMe(TOKEN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelegramError);
    expect((error as Error).message).not.toContain(TOKEN);
    expect(hideToken(`a ${TOKEN} b ${TOKEN}`, TOKEN)).toBe("a <token> b <token>");
    process.env.SAMEBOARD_TELEGRAM_API = "http://127.0.0.1:0";
    const unreachable = await getMe(TOKEN).catch((e: TelegramError) => e);
    expect(unreachable).toMatchObject({ kind: "unreachable" });
    expect(unreachable.message).not.toContain(TOKEN);
  });
});

const until = async (check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the daemon's loop", () => {
  let watch: DatabaseSync;
  let loop: { close(): Promise<void> } | undefined;
  let lines: string[];
  beforeEach(async () => {
    fake = await startFakeTelegram({ tokens: { [TOKEN]: BOT } });
    process.env.SAMEBOARD_TELEGRAM_API = fake.url;
    watch = openDatabase();
    lines = [];
  });
  afterEach(async () => {
    await loop?.close();
    loop = undefined;
    watch.close();
  });
  let states: string[] = [];
  const start = () => {
    states = [];
    loop = startTelegram({ db, watch, home, say: (l) => lines.push(l), watchMs: 50, retryMs: 50, pollTimeoutS: 1, onPhoneState: (s) => states.push(s) });
  };

  it("makes no call to Telegram with nothing set up", async () => {
    start();
    await sleep(1500);
    expect(fake!.requests).toEqual([]);
  });

  it("pairs the chat that sends the code, answering it after the commit, and starts when the token is kept", async () => {
    start();
    await sleep(200);
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT); // a write: the store moves, the loop reads the token
    const { code } = startPairing(db);
    await until(() => fake!.requests.some((r: { method: string }) => r.method === "getUpdates"));
    fake!.push({ chat: { id: STRANGER, type: "private", first_name: "Eve" }, text: "/start" });
    fake!.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code });
    await until(() => fake!.sent.length === 1);
    expect(fake!.sent).toEqual([{ token: TOKEN, chat_id: PHONE, text: PAIRED_TEXT }]);
    expect(phonePairing(db)!.chatId).toBe(PHONE);
    expect(lines).toContain("Telegram: paired with a chat");
  });

  it("stops calling Telegram within about a second of phone remove", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    start();
    await until(() => fake!.requests.length > 0);
    // phone remove, from another process: the file, then the row.
    rmSync(telegramTokenPath(home));
    const other = openDatabase();
    forgetPhone(other);
    other.close();
    await sleep(1000);
    const count = fake!.requests.length;
    await sleep(1500);
    expect(fake!.requests.length).toBe(count);
  });

  it("a refused token stops the polling, is recorded, logged and told once, and is only checked with getMe at the longest back-off, after a restart too", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    start();
    await until(() => fake!.requests.length > 0);
    fake!.revoke(TOKEN);
    await until(() => phonePairing(db)!.tokenRefusedAt !== null, 5000);
    await sleep(300);
    const count = fake!.requests.length;
    // The longest back-off is 3 seconds with retryMs 50: two checks in 7 seconds, nothing else.
    await sleep(7000);
    const later = fake!.requests.slice(count).map((r: { method: string }) => r.method);
    expect(later).toEqual(["getMe", "getMe"]);
    expect(lines.filter((l) => l === TOKEN_REFUSED_LOG)).toHaveLength(1);
    expect(states).toEqual(["stopped"]);
    await loop!.close();
    const before = fake!.requests.length;
    start();
    await sleep(1000);
    expect(fake!.requests.length).toBe(before);
    expect(states).toEqual([]);
  }, 15_000);

  it("a 401 that is not Telegram's answer (a proxy's page) is an outage, never a refused token", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    fake!.mode = "html401";
    start();
    await until(() => fake!.requests.length >= 3);
    expect(phonePairing(db)!.tokenRefusedAt).toBeNull();
    expect(lines).toContain("Telegram: unreachable (HTTP 401, not an answer of Telegram); retrying.");
    expect(states).toEqual([]);
    fake!.mode = undefined;
    await until(() => lines.includes("Telegram: reachable again."));
  });

  it("a token refused for a while and then accepted again is polled again without phone remove and phone pair (task 355)", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    db.prepare("UPDATE phone_pairing SET chat_id = ?, chat_name = 'Firas', paired_at = ? WHERE id = 1").run(PHONE, new Date().toISOString());
    start();
    await until(() => fake!.requests.length > 0);
    // Telegram (or something between) answers 401 to getUpdates and getMe for a moment, then accepts the same token again.
    fake!.revoke(TOKEN);
    await until(() => phonePairing(db)!.tokenRefusedAt !== null, 5000);
    fake!.accept(TOKEN, BOT);
    const count = fake!.requests.filter((r: { method: string }) => r.method === "getUpdates").length;
    await until(() => fake!.requests.filter((r: { method: string }) => r.method === "getUpdates").length > count, 8000);
    expect(phonePairing(db)!.tokenRefusedAt).toBeNull();
    expect(phonePairing(db)!.chatId).toBe(PHONE);
    expect(lines.filter((l) => l === TOKEN_ACCEPTED_LOG)).toHaveLength(1);
    expect(states).toEqual(["stopped", "working"]);
  }, 15_000);

  it("tells two pollers taking turns on one bot as one lasting conflict, not reset by the polls that work between their 409s (task 359)", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    start();
    // Another poller takes the bot now and then: a 409, then a few polls that work (lasting is 6 seconds here).
    for (let i = 0; i < 9 && !states.includes("conflict"); i++) {
      const said = lines.filter((l) => l.includes("(409)")).length;
      fake!.refuseMethod("getUpdates", 409);
      await until(() => lines.filter((l) => l.includes("(409)")).length > said, 3000);
      fake!.allowMethod("getUpdates");
      await sleep(1000);
    }
    expect(states).toEqual(["conflict"]);
    expect(phonePairing(db)!.conflictSince).not.toBeNull();
  }, 30_000);

  it("keeps a conflict recorded before a restart, and tells its end once (task 359)", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    recordPhoneTrouble(db, "conflict", new Date(Date.now() - 3600_000));
    start();
    await until(() => states.includes("conflict-ended"), 12_000);
    expect(states).toEqual(["conflict-ended"]);
    expect(phonePairing(db)!.conflictSince).toBeNull();
  }, 20_000);

  it("tells a 409 that lasts (another program reads this bot's updates), not only in daemon.log (task 359)", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    db.prepare("UPDATE phone_pairing SET chat_id = ?, chat_name = 'Firas', paired_at = ? WHERE id = 1").run(PHONE, new Date().toISOString());
    // Another daemon, or another client of the bot, polls the same token: every getUpdates is refused with 409.
    fake!.refuseMethod("getUpdates", 409);
    start();
    // Lasting is 10 minutes, scaled with retryMs 50: 6 seconds.
    await until(() => states.includes("conflict"), 12_000);
    expect(states).toEqual(["conflict"]);
    fake!.allowMethod("getUpdates");
    await until(() => states.includes("conflict-ended"), 12_000);
    expect(states).toEqual(["conflict", "conflict-ended"]);
  }, 30_000);

  it("trusts no stored id after a quiet week, at every poll: an update with a lower id after an empty poll is handled", async () => {
    // The fake's ids start at 1000; the store last read 5000, eight days ago (F5: the next ids may be random).
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    db.prepare("UPDATE phone_pairing SET last_update_id = 5000, last_update_at = ? WHERE id = 1").run(new Date(Date.now() - 8 * 24 * 3600_000).toISOString());
    const { code } = startPairing(db);
    start();
    await until(() => fake!.requests.filter((r: { method: string }) => r.method === "getUpdates").length >= 2, 5000);
    expect(fake!.requests.every((r: { params: { offset?: number } }) => r.params.offset === undefined)).toBe(true);
    fake!.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code });
    await until(() => fake!.sent.length === 1);
    expect(phonePairing(db)).toMatchObject({ chatId: PHONE, lastUpdateId: 1000 });
  });

  it("stops calling Telegram at phone remove even when a token was kept with no pairing row", async () => {
    writeTelegramToken(home, TOKEN); // a pair killed between the token and the row
    start();
    const other = openDatabase();
    await until(() => fake!.requests.length > 0);
    await sleep(300); // past the watch's checks of the store before the removal
    rmSync(telegramTokenPath(home));
    forgetPhone(other);
    await sleep(1000);
    const count = fake!.requests.length;
    await sleep(1500);
    expect(fake!.requests.length).toBe(count);
    other.close();
  });

  it("a refused token removed, then kept again and accepted, is polled again without a restart", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    start();
    await until(() => fake!.requests.length > 0);
    fake!.revoke(TOKEN);
    await until(() => phonePairing(db)?.tokenRefusedAt != null, 5000);
    // phone remove, then phone pair with the token, which Telegram accepts again.
    rmSync(telegramTokenPath(home));
    forgetPhone(db);
    await sleep(200);
    fake!.accept(TOKEN, BOT);
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    const { code } = startPairing(db);
    fake!.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code });
    await until(() => fake!.sent.length === 1, 5000);
    expect(phonePairing(db)!.chatId).toBe(PHONE);
  });

  it("says an outage once and its end, and never the token", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    fake!.mode = "500";
    start();
    await until(() => fake!.requests.length >= 3);
    fake!.mode = undefined;
    await until(() => lines.includes("Telegram: reachable again."));
    expect(lines.filter((l) => l.startsWith("Telegram: unreachable ("))).toEqual(["Telegram: unreachable (Telegram answered 500); retrying."]);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });
});

// The CLI, run as the developer runs it. Asynchronously: the fake Telegram answers from this process.
function cli(args: string[], options: { input?: string; env?: Record<string, string> } = {}): Promise<{ out: string; err: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, SAMEBOARD_HOME: home, TZ: "UTC", ...options.env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.end(options.input ?? "");
    child.on("close", (code) => resolve({ out, err, code }));
  });
}

describe("sameboard phone", () => {
  it("with nothing set up: status, test and remove say so, with no daemon", async () => {
    db.close();
    expect(await cli(["phone", "status"])).toEqual({ out: `${NOTHING_SET_UP}\n`, err: "", code: 0 });
    expect(await cli(["phone", "test"])).toEqual({ out: "", err: `${NOTHING_SET_UP}\n`, code: 1 });
    expect(await cli(["phone", "remove"])).toEqual({ out: `${NOTHING_SET_UP}\n`, err: "", code: 0 });
    expect((await cli(["phone", "nope"])).err).toContain("sameboard phone pair");
    db = openDatabase();
  });

  it("config set phone.asks off, for everything or one project, and status says when it is off", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    pairedAt(PHONE);
    expect((await cli(["phone", "status"])).out).not.toContain("phone.asks");
    expect(await cli(["project", "add", "demo"])).toMatchObject({ code: 0 });
    // For a project alone: the project's value is shown, the status (the user's level) says nothing.
    expect(await cli(["config", "set", "phone.asks", "off", "--project", "demo"])).toMatchObject({ code: 0 });
    expect((await cli(["config", "get", "phone.asks", "--project", "demo"])).out).toContain("off");
    expect((await cli(["config", "get", "phone.asks"])).out).toContain("on");
    expect((await cli(["phone", "status"])).out).not.toContain("phone.asks");
    expect(await cli(["config", "set", "phone.asks", "off"])).toMatchObject({ code: 0 });
    expect((await cli(["phone", "status"])).out).toBe(`Paired with the Telegram chat of Firas (@${BOT}) since 19 Dec 2026 15:33.\nphone.asks is off.\n`);
    expect(await cli(["config", "set", "phone.asks", "maybe"])).toMatchObject({ code: 1 });
  });

  it("pair with no daemon says to start it before asking anything, and keeps nothing", async () => {
    const r = await cli(["phone", "pair"], { input: `${TOKEN}\n` });
    expect(r).toEqual({ out: "", err: `${NO_DAEMON_FOR_PAIR}\n`, code: 1 });
    expect(existsSync(telegramTokenPath(home))).toBe(false);
  });

  it("test sends the test message to the paired chat, and says what to do with no phone paired; remove tells the chat and forgets", async () => {
    fake = await startFakeTelegram({ tokens: { [TOKEN]: BOT } });
    const env = { SAMEBOARD_TELEGRAM_API: fake.url };
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    expect(await cli(["phone", "test"], { env })).toEqual({ out: "", err: `${NO_PHONE_PAIRED}\n`, code: 1 });
    pairedAt(PHONE);
    expect(await cli(["phone", "test"], { env })).toEqual({ out: "Sent to the Telegram chat of Firas.\n", err: "", code: 0 });
    expect(fake.sent).toEqual([{ token: TOKEN, chat_id: PHONE, text: TEST_TEXT }]);
    const status = await cli(["phone", "status"], { env });
    expect(status.out).toBe(`Paired with the Telegram chat of Firas (@${BOT}) since 19 Dec 2026 15:33.\n`);
    expect(await cli(["phone", "remove"], { env })).toEqual({ out: "The token and the pairing are forgotten.\n", err: "", code: 0 });
    expect(fake.sent[1]).toEqual({ token: TOKEN, chat_id: PHONE, text: REMOVED_TEXT });
    expect(existsSync(telegramTokenPath(home))).toBe(false);
    expect((await cli(["phone", "status"], { env })).out).toBe(`${NOTHING_SET_UP}\n`);
  });

  it("test and remove with Telegram unreachable say so without the token; remove forgets all the same", async () => {
    writeTelegramToken(home, TOKEN);
    pairedAt(PHONE);
    const t = await cli(["phone", "test"]);
    expect(t.code).toBe(1);
    expect(t.err).toMatch(/^Telegram could not be reached: .+\.\n$/);
    const r = await cli(["phone", "remove"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^The token and the pairing are forgotten\.\nThe chat could not be told: Telegram could not be reached: .+\.\n$/);
    for (const x of [t, r]) expect(x.out + x.err).not.toContain(TOKEN);
    expect(existsSync(telegramTokenPath(home))).toBe(false);
  });
});

describe("sameboard phone pair, with a daemon", () => {
  let env: Record<string, string>;
  beforeEach(async () => {
    fake = await startFakeTelegram({ tokens: { [TOKEN]: BOT } });
    env = { SAMEBOARD_TELEGRAM_API: fake.url, SAMEBOARD_DAEMONS_DIR: join(home, "daemons") };
    db.close();
    expect((await cli(["start", "--skip-checks"], { env })).code).toBe(0);
    db = openDatabase();
  });
  afterEach(async () => {
    await cli(["stop"], { env });
  });

  it("refuses a wrong token saying why, and keeps nothing; says Telegram unreachable", async () => {
    expect(await cli(["phone", "pair"], { env, input: `${OTHER_TOKEN}\n` })).toEqual({ out: "", err: `Paste your bot's token (from @BotFather): \n${TOKEN_WRONG}\n`, code: 1 });
    expect(await cli(["phone", "pair"], { env, input: "not a token\n" })).toMatchObject({ err: expect.stringContaining(TOKEN_WRONG), code: 1 });
    const unreachable = await cli(["phone", "pair"], { env: { ...env, SAMEBOARD_TELEGRAM_API: "http://127.0.0.1:0" }, input: `${TOKEN}\n` });
    expect(unreachable.code).toBe(1);
    expect(unreachable.err).toMatch(/Telegram could not be reached: .+\. Nothing was kept\.\n$/);
    expect(unreachable.err).not.toContain(TOKEN);
    expect(existsSync(telegramTokenPath(home))).toBe(false);
    expect(phonePairing(db)).toBeUndefined();
  });

  it("keeps the token, prints the code, counts a stranger's wrong code unanswered, and pairs the chat that sends the code", async () => {
    const child = spawn(process.execPath, [CLI, "phone", "pair"], { env: { ...process.env, SAMEBOARD_HOME: home, TZ: "UTC", ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.end(`${TOKEN}\n`);
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    await until(() => /Waiting for it/.test(out), 10_000);
    const code = /^ {4}(\d{3}) (\d{3})$/m.exec(out)!.slice(1).join("");
    expect(out).toMatch(new RegExp(`^Bot: @${BOT}\nSend this code to @${BOT} from your phone within 10 minutes:\n\n    \\d{3} \\d{3}\n\nWaiting for it… \\(Ctrl-C stops waiting; the code stays valid until \\d\\d:\\d\\d\\)\n$`));
    expect(statSync(telegramTokenPath(home)).mode & 0o777).toBe(0o600);
    const wrong = code === "000000" ? "111111" : "000000";
    fake!.push({ chat: { id: STRANGER, type: "private", first_name: "Eve" }, text: wrong });
    await until(() => out.includes("A wrong code was sent to the bot (4 attempts left)."), 10_000);
    fake!.push({ chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code });
    expect(await exited).toBe(0);
    expect(out.endsWith("Paired with the Telegram chat of Firas. sameboard phone test sends a test message.\n")).toBe(true);
    expect(err).toBe("Paste your bot's token (from @BotFather): \n");
    // The stranger got nothing; the phone got the confirmation.
    expect(fake!.sent).toEqual([{ token: TOKEN, chat_id: PHONE, text: PAIRED_TEXT }]);

    // Pairing again, from another phone: the old chat is told.
    const again = spawn(process.execPath, [CLI, "phone", "pair"], { env: { ...process.env, SAMEBOARD_HOME: home, TZ: "UTC", ...env } });
    let out2 = "";
    again.stdout.on("data", (d) => (out2 += d));
    again.stdin.end();
    const exited2 = new Promise<number | null>((resolve) => again.on("close", resolve));
    await until(() => /Waiting for it/.test(out2), 10_000);
    expect(out2.split("\n")[0]).toBe("Paired with the Telegram chat of Firas; a new code replaces it once sent from a phone.");
    const code2 = /^ {4}(\d{3}) (\d{3})$/m.exec(out2)!.slice(1).join("");
    fake!.push({ chat: { id: NEW_PHONE, type: "private", first_name: "Nour" }, text: code2 });
    expect(await exited2).toBe(0);
    await until(() => fake!.sent.length === 3);
    expect(fake!.sent.slice(1)).toEqual([
      { token: TOKEN, chat_id: NEW_PHONE, text: PAIRED_TEXT },
      { token: TOKEN, chat_id: PHONE, text: UNPAIRED_TEXT },
    ]);

    // The token is nowhere it must not be.
    const info = readFileSync(join(home, "daemon.json"), "utf8");
    expect(info).not.toContain(TOKEN);
    expect(readFileSync(join(home, "daemon.log"), "utf8")).not.toContain(TOKEN);
    for (const file of readdirSync(join(home, "logs"))) expect(readFileSync(join(home, "logs", file), "utf8")).not.toContain(TOKEN);
    const config = await cli(["config", "list"], { env });
    expect(config.out + config.err).not.toContain(TOKEN);
    const status = await cli(["phone", "status"], { env });
    expect(status.out).toMatch(new RegExp(`^Paired with the Telegram chat of Nour \\(@${BOT}\\) since `));
    expect(status.out + status.err).not.toContain(TOKEN);
    const { pageUrl } = JSON.parse(info) as { pageUrl: string };
    const key = readFileSync(join(home, "page.key"), "utf8").trim();
    for (const route of ["/api/settings", "/api/status", "/api/asks", "/api/tasks", "/api/projects"]) {
      const body = await (await fetch(pageUrl + route, { headers: { "X-Sameboard-Key": key } })).text();
      expect(body).not.toContain(TOKEN);
    }
  });

  it("the waiting command says each wrong code and that 5 void the code", async () => {
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
    const child = spawn(process.execPath, [CLI, "phone", "pair"], { env: { ...process.env, SAMEBOARD_HOME: home, TZ: "UTC", ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.end();
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    await until(() => /Waiting for it/.test(out), 10_000);
    const code = /^ {4}(\d{3}) (\d{3})$/m.exec(out)!.slice(1).join("");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) fake!.push({ chat: { id: STRANGER + i, type: "private" }, text: wrong });
    expect(await exited).toBe(1);
    expect(err).toBe(`${CODE_VOIDED}\n`);
    expect(fake!.sent).toEqual([]);
    expect((await cli(["phone", "status"], { env })).out).toBe(`Bot @${BOT}, no phone paired: run sameboard phone pair.\nThe last code was voided after 5 wrong codes: run sameboard phone pair again.\n`);
  });
});

describe("sameboard phone pair's wait ends", () => {
  let env: Record<string, string>;
  beforeEach(async () => {
    fake = await startFakeTelegram({ tokens: { [TOKEN]: BOT } });
    env = { SAMEBOARD_TELEGRAM_API: fake.url, SAMEBOARD_DAEMONS_DIR: join(home, "daemons") };
    db.close();
    expect((await cli(["start", "--skip-checks"], { env })).code).toBe(0);
    db = openDatabase();
    writeTelegramToken(home, TOKEN);
    recordBot(db, BOT);
  });
  afterEach(async () => {
    await cli(["stop"], { env });
  });

  function waitingPair() {
    const child = spawn(process.execPath, [CLI, "phone", "pair"], { env: { ...process.env, SAMEBOARD_HOME: home, TZ: "UTC", ...env } });
    const seen = { out: "", err: "" };
    child.stdout.on("data", (d) => (seen.out += d));
    child.stderr.on("data", (d) => (seen.err += d));
    child.stdin.end();
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    return { seen, exited };
  }

  it("when the code expires", async () => {
    const { seen, exited } = waitingPair();
    await until(() => /Waiting for it/.test(seen.out), 10_000);
    const until_ = /valid until (\d\d:\d\d)\)/.exec(seen.out)![1];
    db.prepare("UPDATE phone_pairing SET code_expires_at = ? WHERE id = 1").run(new Date(Date.now() - 1000).toISOString());
    expect(await exited).toBe(1);
    expect(seen.err).toBe(`The code expired unused at ${until_}: run sameboard phone pair again.\n`);
  });

  it("when the daemon stops", async () => {
    const { seen, exited } = waitingPair();
    await until(() => /Waiting for it/.test(seen.out), 10_000);
    const until_ = /valid until (\d\d:\d\d)\)/.exec(seen.out)![1];
    expect((await cli(["stop"], { env })).code).toBe(0);
    expect(await exited).toBe(1);
    expect(seen.err).toBe(`The daemon stopped; the code stays valid until ${until_}: start it with sameboard start.\n`);
  });
});

describe("who reads the token", () => {
  it("only telegram.ts reads its file, and no module of the page or the agents' endpoint imports it", () => {
    const src = join(import.meta.dirname, "..", "src");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
    const all = files(src);
    const naming = all.filter((f) => readFileSync(f, "utf8").includes(`"telegram.token"`)).map((f) => f.slice(src.length + 1));
    expect(naming).toEqual(["daemon/telegram.ts"]);
    const importing = all.filter((f) => /from "\.{1,2}\/(daemon\/)?telegram\.js"/.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1)).sort();
    expect(importing).toEqual(["daemon/index.ts", "phone-command.ts"]);
    expect(readFileSync(join(src, "daemon", "index.ts"), "utf8")).not.toMatch(/readTelegramToken/);
  });
});
