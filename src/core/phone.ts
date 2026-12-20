// The phone's pairing with a Telegram bot (ADR 0017, task 320): what the table `phone_pairing`
// holds and what it means, the one-time code and its attempts, what an incoming update means,
// and the texts the developer reads, on the Mac and on the phone. No network here: every call
// to Telegram is src/daemon/telegram.ts, which acts on what these functions return.
import { randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { forgetChatAsks, NO_ASK_WAITS, openMessagesOf, resendOpenAsks, type PhoneEdit } from "./phone-asks.js";

/** How long a pairing code stays valid. */
export const CODE_LIFETIME_MS = 10 * 60_000;
/** How many wrong codes, from any chats, void the code. */
export const MAX_CODE_ATTEMPTS = 5;

// What the bot says, and what the commands print (ADR 0017, "How the developer sets it up").
export const PAIRED_TEXT =
  "Paired with attn on this Mac. Asks that wait for you will arrive here. Reply to an ask to answer it; /asks shows the open ones, /help says the rest.";
export const HELP_TEXT = [
  "attn sends here the asks that wait for you.",
  "• Reply to an ask's message to answer it in words.",
  "• Tap ✅ Approve to approve a plan or a hand-back.",
  "• Tap options, then 📨 Send, to answer an ask's decisions.",
  "• Tap a doc's button to read it.",
  "/asks sends the open asks again.",
].join("\n");
/** The bot's commands, registered for the paired chat alone (ADR 0017, Q16). */
export const BOT_COMMANDS = [
  { command: "asks", description: "Send the open asks again" },
  { command: "help", description: "What the bot does" },
];
export const UNPAIRED_TEXT = "This chat is no longer paired with attn.";
export const REMOVED_TEXT = "attn is no longer connected to this chat.";
export const WRONG_CODE_TEXT = "That is not the code attn printed; nothing was sent to any ask.";
export const TEST_TEXT = "attn: test message. Asks that wait for you arrive in this chat.";
export const NOTHING_SET_UP = "Nothing is set up: run attn phone pair.";
export const NO_PHONE_PAIRED = "No phone is paired: run attn phone pair.";
export const NO_DAEMON_FOR_PAIR = "No daemon runs: start it with attn start, then run attn phone pair again.";
export const TOKEN_PROMPT = "Paste your bot's token (from @BotFather): ";
export const TOKEN_WRONG = "Telegram refused this token. Copy it again from @BotFather.";
export const TOKEN_REFUSED_LOG = "Telegram refused the bot's token: run attn phone remove, then attn phone pair.";
export const CODE_VOIDED = "Too many wrong codes: the code is void. Run attn phone pair again.";

/** The pairing row, or undefined while nothing is set up. */
export interface PhonePairing {
  chatId: number | null;
  chatName: string | null;
  pairedAt: string | null;
  botUsername: string | null;
  code: string | null;
  codeExpiresAt: string | null;
  codeAttempts: number;
  lastUpdateId: number | null;
  lastUpdateAt: string | null;
  tokenRefusedAt: string | null;
}

/** The part of a Telegram update this slice reads. */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id?: number;
    /** When it was sent, in Unix seconds. */
    date?: number;
    chat: { id: number; type: string; first_name?: string };
    text?: string;
    reply_to_message?: unknown;
  };
  callback_query?: unknown;
}

/** A message to send once the update's effect is committed. */
export interface Reply {
  chatId: number;
  text: string;
}

/** A call to Telegram an update leads to besides its replies, made after the commit. */
export type PhoneAction =
  | ({ kind: "edit" } & PhoneEdit)
  | { kind: "unbutton"; chatId: number; messageId: number }
  | { kind: "no-commands"; chatId: number };

export function phonePairing(db: DatabaseSync): PhonePairing | undefined {
  const row = db.prepare("SELECT * FROM phone_pairing WHERE id = 1").get() as Record<string, unknown> | undefined;
  if (row === undefined) return undefined;
  return {
    chatId: row.chat_id === null ? null : Number(row.chat_id),
    chatName: row.chat_name as string | null,
    pairedAt: row.paired_at as string | null,
    botUsername: row.bot_username as string | null,
    code: row.code as string | null,
    codeExpiresAt: row.code_expires_at as string | null,
    codeAttempts: Number(row.code_attempts),
    lastUpdateId: row.last_update_id === null ? null : Number(row.last_update_id),
    lastUpdateAt: row.last_update_at as string | null,
    tokenRefusedAt: row.token_refused_at as string | null,
  };
}

/** Records the bot's username, Telegram having accepted its token: creates the row when there is none. */
export function recordBot(db: DatabaseSync, username: string): void {
  db.prepare(
    `INSERT INTO phone_pairing (id, bot_username) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET bot_username = excluded.bot_username, token_refused_at = NULL`,
  ).run(username);
}

/** A new one-time code, replacing any pending one, valid CODE_LIFETIME_MS from `now`. The row must exist (`recordBot`). */
export function startPairing(db: DatabaseSync, now: Date = new Date()): { code: string; expiresAt: string } {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(now.getTime() + CODE_LIFETIME_MS).toISOString();
  const changed = db.prepare("UPDATE phone_pairing SET code = ?, code_expires_at = ?, code_attempts = 0 WHERE id = 1").run(code, expiresAt);
  if (changed.changes === 0) throw new Error("No bot is set up: its token must be kept first.");
  return { code, expiresAt };
}

/** Records that Telegram refused the token, once: the first time is kept. False when it was recorded already, or nothing is set up. */
export function recordTokenRefused(db: DatabaseSync, now: Date = new Date()): boolean {
  return db.prepare("UPDATE phone_pairing SET token_refused_at = ? WHERE id = 1 AND token_refused_at IS NULL").run(now.toISOString()).changes > 0;
}

/**
 * Forgets the pairing: the row goes (`attn phone remove`, after the token file). It always commits
 * a change, a row or none, so the daemon's watch of `PRAGMA data_version` sees it and reads the
 * token's file again, even when a `pair` killed early left a token with no row.
 */
export function forgetPhone(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR IGNORE INTO phone_pairing (id) VALUES (1)").run();
    db.prepare("DELETE FROM phone_asks").run();
    db.prepare("DELETE FROM phone_pairing WHERE id = 1").run();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** What the last code is: waiting (with its wrong attempts), voided, expired, or none (never made, or used). */
export type CodeState =
  | { kind: "waiting"; expiresAt: string; attempts: number }
  | { kind: "voided" }
  | { kind: "expired"; expiresAt: string }
  | { kind: "none" };

export function codeState(row: PhonePairing, now: Date = new Date()): CodeState {
  if (row.code !== null && row.codeExpiresAt !== null) {
    return Date.parse(row.codeExpiresAt) > now.getTime()
      ? { kind: "waiting", expiresAt: row.codeExpiresAt, attempts: row.codeAttempts }
      : { kind: "expired", expiresAt: row.codeExpiresAt };
  }
  return row.codeAttempts >= MAX_CODE_ATTEMPTS ? { kind: "voided" } : { kind: "none" };
}

/** When a code expiring at `expiresAt` was made. */
function codeMadeAt(expiresAt: string): number {
  return Date.parse(expiresAt) - CODE_LIFETIME_MS;
}

/** A text is a code attempt when it is 6 digits once spaces are removed. */
export function codeShaped(text: string): string | undefined {
  const digits = text.replace(/\s/g, "");
  return /^\d{6}$/.test(digits) ? digits : undefined;
}

/** What one update did: the messages to send after the commit, and lines for the daemon's log (never a text of the chat's). */
export interface UpdateEffect {
  replies: Reply[];
  actions: PhoneAction[];
  log: string[];
}

/**
 * Acts on one update and records it as the last read, in one transaction, so an update is acted
 * on once. An update at or below the last one read is skipped unless `trustId` is false (the
 * last read is over 6 days old and the next ids may be random, ADR 0017, "Receiving").
 * With no row (nothing set up, or `phone remove` meanwhile), nothing is written or answered.
 * Under slice 321: pairing attempts, and from the paired chat the commands (`/asks`, and the help
 * text for `/help`, `/start`, any other command and any other text); answers are slice 322's.
 */
export function handleUpdate(db: DatabaseSync, update: TelegramUpdate, now: Date = new Date(), trustId = true): UpdateEffect {
  const none: UpdateEffect = { replies: [], actions: [], log: [] };
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = phonePairing(db);
    if (row === undefined || (trustId && row.lastUpdateId !== null && update.update_id <= row.lastUpdateId)) {
      db.exec("COMMIT");
      return none;
    }
    const effect = effectOf(db, row, update, now);
    db.prepare("UPDATE phone_pairing SET last_update_id = ?, last_update_at = ? WHERE id = 1").run(update.update_id, now.toISOString());
    db.exec("COMMIT");
    return effect;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function effectOf(db: DatabaseSync, row: PhonePairing, update: TelegramUpdate, now: Date): UpdateEffect {
  const none: UpdateEffect = { replies: [], actions: [], log: [] };
  const message = update.message;
  // Only a private chat's text is ever read; a group or a channel never pairs and gets nothing.
  if (message === undefined || message.chat.type !== "private" || typeof message.text !== "string") return none;
  const attempt = codeShaped(message.text);
  const code = codeState(row, now);
  // A message sent before the code was made is no attempt at it: at a first pairing Telegram may
  // hand over a day of unread messages, whose old 6-digit texts must not void the new code.
  if (code.kind === "waiting" && message.date !== undefined && message.date * 1000 < Math.floor(codeMadeAt(code.expiresAt) / 1000) * 1000) return none;
  const chatId = message.chat.id;
  const fromPaired = row.chatId !== null && row.chatId === chatId;
  // A pending code makes a 6-digit text an attempt; any other text of the paired chat is a command or gets the help text; any other chat gets nothing.
  if (attempt === undefined || code.kind !== "waiting") return fromPaired ? commandEffect(db, chatId, message.text, now) : none;
  if (attempt === row.code) {
    const name = message.chat.first_name?.trim() || "an unnamed account";
    db.prepare(
      "UPDATE phone_pairing SET chat_id = ?, chat_name = ?, paired_at = ?, code = NULL, code_expires_at = NULL, code_attempts = 0 WHERE id = 1",
    ).run(chatId, name, now.toISOString());
    const replies: Reply[] = [{ chatId, text: PAIRED_TEXT }];
    // The sender registers the command list for the new chat; the old chat loses its list and the buttons of the asks sent to it.
    const actions: PhoneAction[] = [];
    if (row.chatId !== null && row.chatId !== chatId) {
      replies.push({ chatId: row.chatId, text: UNPAIRED_TEXT });
      for (const open of openMessagesOf(db, row.chatId)) actions.push({ kind: "unbutton", ...open });
      actions.push({ kind: "no-commands", chatId: row.chatId });
      forgetChatAsks(db, row.chatId);
    }
    return { replies, actions, log: [row.chatId !== null && row.chatId !== chatId ? "Telegram: paired with a new chat; the old one was told" : "Telegram: paired with a chat"] };
  }
  const attempts = row.codeAttempts + 1;
  const voided = attempts >= MAX_CODE_ATTEMPTS;
  db.prepare(
    voided
      ? "UPDATE phone_pairing SET code = NULL, code_expires_at = NULL, code_attempts = ? WHERE id = 1"
      : "UPDATE phone_pairing SET code_attempts = ? WHERE id = 1",
  ).run(attempts);
  // A wrong code from a chat that is not paired gets no answer on Telegram; the paired chat is the developer's own.
  return {
    replies: fromPaired ? [{ chatId, text: WRONG_CODE_TEXT }] : [],
    actions: [],
    log: [voided ? "Telegram: a wrong pairing code; the code is void" : `Telegram: a wrong pairing code (${MAX_CODE_ATTEMPTS - attempts} left)`],
  };
}

/** What the paired chat's text means: `/asks` sends the open asks again, anything else gets the help text. */
function commandEffect(db: DatabaseSync, chatId: number, text: string, now: Date): UpdateEffect {
  const command = /^\/([A-Za-z_]+)(?:@\S+)?(?:\s|$)/.exec(text.trim())?.[1]?.toLowerCase();
  if (command !== "asks") return { replies: [{ chatId, text: HELP_TEXT }], actions: [], log: [] };
  const { edits, sending } = resendOpenAsks(db, chatId, now);
  return {
    replies: sending === 0 ? [{ chatId, text: NO_ASK_WAITS }] : [],
    actions: edits.map((e) => ({ kind: "edit" as const, ...e })),
    log: [`Telegram: /asks, ${sending} ask${sending === 1 ? "" : "s"} to send again`],
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

/** `15:43`, local time. */
export function clockTime(stamp: string): string {
  const d = new Date(stamp);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** `19 Dec 2026 15:33`, local time. */
export function dateTime(stamp: string): string {
  const d = new Date(stamp);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${clockTime(stamp)}`;
}

/** `482 913`. */
export function spacedCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** The chat as the Mac's lines name it. */
export function chatLabel(row: PhonePairing): string {
  return `the Telegram chat of ${row.chatName ?? "an unnamed account"}`;
}

/** The line of a wrong code sent while `phone pair` waits. */
export function wrongCodeLine(attempts: number): string {
  const left = MAX_CODE_ATTEMPTS - attempts;
  return `A wrong code was sent to the bot (${left} attempt${left === 1 ? "" : "s"} left).`;
}

/** What `attn phone status` prints: one line per fact, never the token. */
export function phoneStatusLines(row: PhonePairing | undefined, tokenKept: boolean, now: Date = new Date(), asksOn = true): string[] {
  if (!tokenKept || row === undefined) return [NOTHING_SET_UP];
  const bot = row.botUsername === null ? "the bot" : `@${row.botUsername}`;
  const lines = [
    row.chatId === null || row.pairedAt === null
      ? `Bot ${bot}, no phone paired: run attn phone pair.`
      : `Paired with ${chatLabel(row)} (${bot}) since ${dateTime(row.pairedAt)}.`,
  ];
  const code = codeState(row, now);
  if (code.kind === "waiting") {
    lines.push(`A code is waiting, valid until ${clockTime(code.expiresAt)}.`);
    if (code.attempts > 0) {
      const left = MAX_CODE_ATTEMPTS - code.attempts;
      lines.push(code.attempts === 1 ? `1 wrong code was sent; ${left} attempts left.` : `${code.attempts} wrong codes were sent; ${left} attempt${left === 1 ? "" : "s"} left.`);
    }
  } else if (code.kind === "voided") {
    lines.push(`The last code was voided after ${MAX_CODE_ATTEMPTS} wrong codes: run attn phone pair again.`);
  } else if (code.kind === "expired") {
    lines.push(`The last code expired unused at ${clockTime(code.expiresAt)}.`);
  }
  if (row.tokenRefusedAt !== null) {
    lines.push(`Telegram refused the token on ${dateTime(row.tokenRefusedAt)}: run attn phone remove, then attn phone pair with a new token.`);
  }
  if (!asksOn) lines.push("phone.asks is off.");
  return lines;
}
