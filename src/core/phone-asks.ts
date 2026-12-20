// The asks on the phone (ADR 0017, task 321): which asks are sent, what each message says, the
// table `phone_asks` of what was sent (the outbox), and how a sent ask is marked when it stops
// waiting for the developer. No network here: src/daemon/telegram.ts sends what these functions
// give and records each message as Telegram answers it.
import type { DatabaseSync } from "node:sqlite";
import { askById, attachmentsOfEntries, listDocs, listOpenAsks, listPullRequests, waitsForLead, type OpenAsk } from "./index.js";
import { settingValue } from "./settings.js";

/** The visible characters of a message, before its parts' marks (Telegram's limit is 4096, F6). */
export const PART_LIMIT = 3800;
/** Room kept in each part of a long ask for its mark, `(12/12) `. */
const MARK_ROOM = 20;

export const NO_ASK_WAITS = "No ask waits for you.";
export const SENT_AGAIN_LINE = "↓ Sent again below.";

/** How a sent ask ended. */
export type PhoneEnded = "phone" | "elsewhere" | "lead" | "closed" | "gone";

export const ENDED_LINE: Record<PhoneEnded, string> = {
  phone: "✔️ Answered from this phone.",
  elsewhere: "✔️ Answered on the Mac.",
  lead: "↩️ No longer waiting for you (with its lead again).",
  closed: "↩️ No longer waiting for you (task closed).",
  gone: "↩️ No longer waiting for you.",
};

/** The edit of a message already sent: its text (HTML), its buttons gone. */
export interface PhoneEdit {
  chatId: number;
  messageId: number;
  text: string;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const KIND_HEAD = {
  question: "❓ Question",
  plan: "📋 Plan to approve",
  handback: "📦 Hand-back to check",
  waiting: "❓ Question",
} as const;

/** What a message says beside the ask itself. */
export interface AskFacts {
  /** How many files are attached to the ask. */
  attachments: number;
  /** The titles of the asking task's docs. */
  docs: string[];
  /** A hand-back's pull request links; empty for any other ask. */
  pullRequests: string[];
}

/** The heading line, as `❓ Question · attn#312 Pairing code`. */
export function askHeading(ask: OpenAsk): string {
  const passed = ask.passedBy === null ? "" : `, passed on by its lead ${ask.passedBy.project}#${ask.passedBy.id}`;
  return `${KIND_HEAD[ask.kind]}${passed} · ${ask.taskProject}#${ask.taskId} ${ask.taskName}`;
}

/** The line that invites an answer, last in an ask's last message: `where` says which message(s) a reply may go to. */
export function inviteLine(kind: OpenAsk["kind"], where: "this message" | "any part"): string {
  const reply = `reply to ${where} to answer.`;
  return kind === "plan" || kind === "handback" ? `Approve, or ${reply}` : `Reply to ${where} to answer.`;
}

/** The button of a plan or a hand-back: its data is `ok:<the ask's id>` (at most 64 bytes, Telegram's limit). */
export const APPROVE_BUTTON = "✅ Approve";
export const approveData = (askId: number): string => `ok:${askId}`;

/** An inline button: its text and the data a tap sends back. */
export interface PhoneButton {
  text: string;
  data: string;
}

/** The buttons of an ask's last message: Approve for a plan and a hand-back, none for any other ask (until its options have theirs). */
export function askButtons(ask: OpenAsk): PhoneButton[][] | undefined {
  return ask.kind === "plan" || ask.kind === "handback" ? [[{ text: APPROVE_BUTTON, data: approveData(ask.id) }]] : undefined;
}

/** The plain text of an ask: heading, the lead's recommendation, the whole question, the decisions, the facts, and `invite` last when given. */
export function askPlainText(ask: OpenAsk, facts: AskFacts, invite?: string): string {
  const out = [askHeading(ask)];
  if (ask.passedBy !== null && ask.recommendation !== null && ask.recommendation.trim() !== "") {
    out.push(`Its lead recommends: ${ask.recommendation.trim()}`, "");
  }
  out.push(ask.question.trim());
  if (ask.decisions.length > 0) {
    out.push("");
    ask.decisions.forEach((decision, i) => {
      out.push(`${i + 1}. ${decision.title}`);
      decision.options.forEach((option, j) => {
        out.push(`   ${i + 1}.${j + 1} ${option.label}${decision.recommended === j + 1 ? " ★" : ""}`);
        if (option.detail !== undefined && option.detail.trim() !== "") {
          for (const line of option.detail.trim().split("\n")) out.push(`       ${line}`);
        }
      });
    });
  }
  const lines: string[] = [];
  if (facts.attachments > 0) {
    const files = facts.attachments === 1 ? "1 file" : `${facts.attachments} files`;
    lines.push(`📎 ${files} attached (pictures and PDFs are not sent here): open ${facts.attachments === 1 ? "it" : "them"} on the Mac.`);
  }
  if (facts.pullRequests.length > 0) lines.push(`Pull requests: ${facts.pullRequests.join(", ")}`);
  if (facts.docs.length > 0) lines.push(`Docs: ${facts.docs.join(", ")}`);
  if (invite !== undefined) lines.push(invite);
  if (lines.length > 0) out.push("", ...lines);
  return out.join("\n");
}

/** Splits a text before `limit` characters, at the last blank line, else line break, else space (never inside a surrogate pair). */
export function splitText(text: string, limit: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    // What the cut removes is the separator alone: the next part's first line keeps its indent.
    let cut = rest.lastIndexOf("\n\n", limit);
    let gap = /^\n+/;
    if (cut <= 0) cut = rest.lastIndexOf("\n", limit);
    if (cut <= 0) {
      cut = rest.lastIndexOf(" ", limit);
      gap = /^ /;
    }
    if (cut <= 0) {
      cut = limit;
      gap = /^$/;
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(gap, "");
  }
  parts.push(rest);
  return parts;
}

/**
 * The messages of an ask, in HTML (everything not attn's own is escaped): one when it fits in
 * `PART_LIMIT` characters, else several marked `(1/3)`, the heading on the first and the facts on
 * the last.
 */
export function askMessages(ask: OpenAsk, facts: AskFacts): string[] {
  // The invitation is part of the text that is split, worded for one message (the longer wording): when
  // the ask is several parts its last part says `any part` instead, which is shorter, so no part grows
  // and the count of parts is the one the longer text gave.
  const plain = askPlainText(ask, facts, inviteLine(ask.kind, "this message"));
  const chunks = plain.length <= PART_LIMIT ? [plain] : splitText(plain, PART_LIMIT - MARK_ROOM);
  if (chunks.length > 1) {
    const last = chunks.length - 1;
    const one = inviteLine(ask.kind, "this message");
    chunks[last] = chunks[last]!.endsWith(one) ? chunks[last]!.slice(0, -one.length) + inviteLine(ask.kind, "any part") : chunks[last]!;
  }
  return chunks.map((chunk, i) => {
    const body = i === 0 ? headed(chunk) : escapeHtml(chunk);
    return chunks.length === 1 ? body : `(${i + 1}/${chunks.length}) ${body}`;
  });
}

// The first line of the first part is the heading: bold.
function headed(chunk: string): string {
  const at = chunk.indexOf("\n");
  return at < 0 ? `<b>${escapeHtml(chunk)}</b>` : `<b>${escapeHtml(chunk.slice(0, at))}</b>${escapeHtml(chunk.slice(at))}`;
}

/** What `askMessages` needs of the store. */
export function factsOf(db: DatabaseSync, ask: OpenAsk): AskFacts {
  return {
    attachments: attachmentsOfEntries(db, [ask.id]).get(ask.id)?.length ?? 0,
    docs: listDocs(db, { task: ask.taskId }).map((d) => d.title),
    pullRequests: ask.kind === "handback" ? listPullRequests(db, ask.taskId).map((p) => p.url) : [],
  };
}

export function messagesOfAsk(db: DatabaseSync, ask: OpenAsk): string[] {
  return askMessages(ask, factsOf(db, ask));
}

/** One row of the table `phone_asks`. */
export interface PhoneAskRow {
  id: number;
  /** The ask: the id of its entry. */
  messageId: number;
  chatId: number;
  chosenAt: string;
  sentAt: string | null;
  /** Telegram's ids of the parts sent so far, in order. */
  telegramIds: number[];
  ended: PhoneEnded | null;
}

function toRow(r: Record<string, unknown>): PhoneAskRow {
  return {
    id: Number(r.id),
    messageId: Number(r.message_id),
    chatId: Number(r.chat_id),
    chosenAt: r.chosen_at as string,
    sentAt: r.sent_at as string | null,
    telegramIds: JSON.parse(r.telegram_message_ids as string) as number[],
    ended: r.ended as PhoneEnded | null,
  };
}

export function phoneAskRows(db: DatabaseSync): PhoneAskRow[] {
  return (db.prepare("SELECT * FROM phone_asks ORDER BY id").all() as Record<string, unknown>[]).map(toRow);
}

export const rowOfAsk = (db: DatabaseSync, askId: number): PhoneAskRow | undefined => {
  const r = db.prepare("SELECT * FROM phone_asks WHERE message_id = ?").get(askId) as Record<string, unknown> | undefined;
  return r === undefined ? undefined : toRow(r);
};

/** Whether `phone.asks` is on for a project: its own value, else the user's, else on. */
export function phoneAsksOn(db: DatabaseSync, project: string, variables: Record<string, string> = {}): boolean {
  return settingValue(db, "phone.asks", { level: "project", project }, variables).value !== false;
}

/**
 * The choice of the phone for an ask (`choose` in src/daemon/notify.ts, at the ask's event): a
 * row is written when a chat is paired (`chat`, from the pairing, which src/core/phone.ts owns), the ask waits for the developer (`listOpenAsks`, so never
 * one with its lead nor a `waiting` one) and `phone.asks` is on for its project. An ask sent
 * already, and still not ended, is not chosen twice; one that ended and is the developer's again
 * (taken back by its lead, then passed on) is sent again. True when the sender has work.
 */
export function queueAskForPhone(db: DatabaseSync, askId: number, chat: number | null | undefined, variables: Record<string, string> = {}, now: Date = new Date()): boolean {
  if (chat === null || chat === undefined) return false;
  const ask = listOpenAsks(db).find((a) => a.id === askId);
  if (ask === undefined || !phoneAsksOn(db, ask.taskProject, variables)) return false;
  const row = rowOfAsk(db, askId);
  if (row === undefined) {
    db.prepare("INSERT INTO phone_asks (message_id, chat_id, chosen_at) VALUES (?, ?, ?)").run(askId, chat, now.toISOString());
    return true;
  }
  if (row.ended === null) return false;
  db.prepare("UPDATE phone_asks SET chat_id = ?, chosen_at = ?, sent_at = NULL, telegram_message_ids = '[]', ended = NULL, ended_at = NULL WHERE id = ?").run(
    chat,
    now.toISOString(),
    row.id,
  );
  return true;
}

/**
 * The next ask to send, oldest first: a row not ended and not complete whose ask still waits for
 * the developer. A row of an ask that left `listOpenAsks` before any part was sent is dropped
 * unsent. `skip` says which rows Telegram refused and are left alone for now.
 */
export function nextToSend(db: DatabaseSync, skip: (row: PhoneAskRow) => boolean = () => false): { row: PhoneAskRow; ask: OpenAsk; messages: string[] } | undefined {
  const rows = (db.prepare("SELECT * FROM phone_asks WHERE sent_at IS NULL AND ended IS NULL ORDER BY chosen_at, id").all() as Record<string, unknown>[]).map(toRow);
  if (rows.length === 0) return undefined;
  const open = new Map(listOpenAsks(db).map((a) => [a.id, a]));
  for (const row of rows) {
    const ask = open.get(row.messageId);
    // Dropped unsent: the ask left the developer's queue, or `phone.asks` was turned off since it was chosen.
    if (ask === undefined || (row.telegramIds.length === 0 && !phoneAsksOn(db, ask.taskProject))) {
      if (row.telegramIds.length === 0) db.prepare("DELETE FROM phone_asks WHERE id = ?").run(row.id);
      continue;
    }
    if (skip(row)) continue;
    const messages = messagesOfAsk(db, ask);
    // Every part is recorded already (the ask's text got shorter meanwhile): it is sent.
    if (row.telegramIds.length >= messages.length) {
      db.prepare("UPDATE phone_asks SET sent_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
      continue;
    }
    return { row, ask, messages };
  }
  return undefined;
}

/**
 * Records part `index` (from 0) as Telegram answered it; the last one completes the row. False,
 * and nothing recorded, when the row is gone (a new pairing, `phone remove`) or no longer at that
 * part (`/asks` started it again): the sender stops.
 */
export function recordPartSent(db: DatabaseSync, rowId: number, index: number, telegramId: number, total: number, now: Date = new Date()): boolean {
  const r = db.prepare("SELECT telegram_message_ids FROM phone_asks WHERE id = ? AND ended IS NULL").get(rowId) as { telegram_message_ids: string } | undefined;
  if (r === undefined) return false;
  const before = JSON.parse(r.telegram_message_ids) as number[];
  if (before.length !== index) return false;
  const ids = [...before, telegramId];
  db.prepare("UPDATE phone_asks SET telegram_message_ids = ?, sent_at = ? WHERE id = ?").run(JSON.stringify(ids), ids.length >= total ? now.toISOString() : null, rowId);
  return true;
}

/** The last part sent of a row, edited with `line` under it. */
export function editOf(db: DatabaseSync, row: PhoneAskRow, line: string): PhoneEdit | undefined {
  const last = row.telegramIds[row.telegramIds.length - 1];
  const ask = askById(db, row.messageId);
  if (last === undefined || ask === undefined) return undefined;
  const parts = messagesOfAsk(db, ask);
  const text = parts[Math.min(row.telegramIds.length, parts.length) - 1]!;
  return { chatId: row.chatId, messageId: last, text: `${text}\n\n${line}` };
}

/** A sent ask to mark, and how. */
export interface PhoneMark extends PhoneEdit {
  rowId: number;
  reason: PhoneEnded;
}

/** Whether a row is still there, not ended, and at part `index` (any part when not given): what the sender checks again after each wait. */
export function rowStillAt(db: DatabaseSync, rowId: number, chatId: number, index?: number): boolean {
  const r = db.prepare("SELECT telegram_message_ids, chat_id FROM phone_asks WHERE id = ? AND ended IS NULL").get(rowId) as { telegram_message_ids: string; chat_id: number } | undefined;
  if (r === undefined || Number(r.chat_id) !== chatId) return false;
  return index === undefined || (JSON.parse(r.telegram_message_ids) as number[]).length === index;
}

/**
 * Why a task's ask is no longer the developer's, for the line under its message. It reads the
 * entries and the task's state only to word that line; who an ask is with is `listOpenAsks`'s and
 * `waitsForLead`'s alone, and decides nothing here but which line is printed.
 */
export function reasonOf(db: DatabaseSync, ask: OpenAsk): PhoneEnded {
  if (db.prepare("SELECT 1 FROM messages WHERE answers = ?").get(ask.id) !== undefined) return "elsewhere";
  const task = db.prepare("SELECT state FROM tasks WHERE id = ?").get(ask.taskId) as { state: string };
  if (task.state === "done" || task.state === "dropped") return "closed";
  return waitsForLead(db, ask.taskId) !== undefined ? "lead" : "gone";
}

/**
 * The sent asks that stopped waiting for the developer and are not marked yet, each with its last
 * part's text and the design's line (the answer's own text is never sent). Compared with
 * `listOpenAsks` each time the store changes.
 */
export function pendingMarks(db: DatabaseSync): PhoneMark[] {
  const rows = (db.prepare("SELECT * FROM phone_asks WHERE ended IS NULL AND telegram_message_ids <> '[]' ORDER BY id").all() as Record<string, unknown>[]).map(toRow);
  if (rows.length === 0) return [];
  const open = new Set(listOpenAsks(db).map((a) => a.id));
  const marks: PhoneMark[] = [];
  for (const row of rows) {
    if (open.has(row.messageId)) continue;
    const ask = askById(db, row.messageId);
    if (ask === undefined) continue;
    const reason = reasonOf(db, ask);
    const edit = editOf(db, row, ENDED_LINE[reason]);
    if (edit !== undefined) marks.push({ ...edit, rowId: row.id, reason });
  }
  return marks;
}

/** Records that a sent ask was marked on the phone. */
export function markEnded(db: DatabaseSync, rowId: number, reason: PhoneEnded, now: Date = new Date()): void {
  db.prepare("UPDATE phone_asks SET ended = ?, ended_at = ? WHERE id = ? AND ended IS NULL").run(reason, now.toISOString(), rowId);
}

/** `/asks`: the open asks of the projects with `phone.asks` on go again; their older messages are edited, and the rows start over. */
export function resendOpenAsks(db: DatabaseSync, chatId: number, now: Date = new Date()): { edits: PhoneEdit[]; sending: number } {
  const edits: PhoneEdit[] = [];
  let sending = 0;
  for (const ask of listOpenAsks(db)) {
    if (!phoneAsksOn(db, ask.taskProject)) continue;
    sending++;
    const row = rowOfAsk(db, ask.id);
    if (row === undefined) {
      db.prepare("INSERT INTO phone_asks (message_id, chat_id, chosen_at) VALUES (?, ?, ?)").run(ask.id, chatId, now.toISOString());
      continue;
    }
    if (row.ended === null && row.telegramIds.length > 0) {
      const edit = editOf(db, row, SENT_AGAIN_LINE);
      if (edit !== undefined) edits.push(edit);
    }
    db.prepare("UPDATE phone_asks SET chat_id = ?, chosen_at = ?, sent_at = NULL, telegram_message_ids = '[]', ended = NULL, ended_at = NULL WHERE id = ?").run(chatId, now.toISOString(), row.id);
  }
  return { edits, sending };
}

/** The last message of each ask sent to a chat and not ended: the buttons to remove when the chat is left. */
export function openMessagesOf(db: DatabaseSync, chatId: number | undefined): { chatId: number; messageId: number }[] {
  const rows = (db.prepare("SELECT * FROM phone_asks WHERE ended IS NULL" + (chatId === undefined ? "" : " AND chat_id = ?")).all(...(chatId === undefined ? [] : [chatId])) as Record<string, unknown>[]).map(toRow);
  return rows.flatMap((r) => (r.telegramIds.length === 0 ? [] : [{ chatId: r.chatId, messageId: r.telegramIds[r.telegramIds.length - 1]! }]));
}

/** Forgets what was sent to a chat (it is no longer paired). */
export function forgetChatAsks(db: DatabaseSync, chatId: number): void {
  db.prepare("DELETE FROM phone_asks WHERE chat_id = ?").run(chatId);
}

/** Forgets everything sent (`phone remove`). */
export function forgetAllAsks(db: DatabaseSync): void {
  db.prepare("DELETE FROM phone_asks").run();
}

/** Whether an ask still waits for the developer (`listOpenAsks`). */
export function askStillOpen(db: DatabaseSync, askId: number): boolean {
  return listOpenAsks(db).some((a) => a.id === askId);
}

/** The row whose messages (any part) include Telegram's message `messageId` in `chatId`, ended or not. */
export function rowOfTelegramMessage(db: DatabaseSync, chatId: number, messageId: number): PhoneAskRow | undefined {
  const rows = (db.prepare("SELECT * FROM phone_asks WHERE chat_id = ?").all(chatId) as Record<string, unknown>[]).map(toRow);
  return rows.find((r) => r.telegramIds.includes(messageId));
}

/** The asks sent to a chat (a part at least) that still wait for the developer, oldest first. */
export function sentOpenAsks(db: DatabaseSync, chatId: number): { row: PhoneAskRow; ask: OpenAsk }[] {
  const open = new Map(listOpenAsks(db).map((a) => [a.id, a]));
  const found: { row: PhoneAskRow; ask: OpenAsk }[] = [];
  for (const row of phoneAskRows(db)) {
    const ask = open.get(row.messageId);
    if (ask !== undefined && row.chatId === chatId && row.ended === null && row.telegramIds.length > 0) found.push({ row, ask });
  }
  return found.sort((a, b) => a.ask.id - b.ask.id);
}
