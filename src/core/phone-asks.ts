// The asks on the phone (ADR 0017, task 321): which asks are sent, what each message says, the
// table `phone_asks` of what was sent (the outbox), and how a sent ask is marked when it stops
// waiting for the developer. No network here: src/daemon/telegram.ts sends what these functions
// give and records each message as Telegram answers it.
import type { DatabaseSync } from "node:sqlite";
import { askById, attachmentsOfEntries, listDocs, listOpenAsks, listPullRequests, waitsForLead, type OpenAsk } from "./index.js";
import type { Decision } from "./decisions.js";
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

/** The edit of a message already sent: its text (HTML), and its buttons (none given: they go). */
export interface PhoneEdit {
  chatId: number;
  messageId: number;
  text: string;
  buttons?: PhoneButton[][];
  /** Tried once when Telegram refuses the keyboard above and it holds doc buttons: the same without them, saying so. */
  fallback?: { text: string; buttons?: PhoneButton[][] };
}

/** The line a message carries when its doc buttons were refused by Telegram (task 324; the ADR does not give it). */
export const DOCS_NOT_SHOWN = "The docs' buttons could not be shown: read them on the Mac.";

/** The last part of an ask as it is sent without its doc buttons, for when Telegram refuses the keyboard with them. */
function withoutDocs(text: string, ask: OpenAsk, docs: readonly DocRef[], staged: Staged): { text: string; buttons?: PhoneButton[][] } | undefined {
  if (docs.length === 0) return undefined;
  return { text: `${text}\n\n${DOCS_NOT_SHOWN}`, buttons: askButtons(ask, [], staged) };
}

/** The longest message Telegram takes, in UTF-16 units of visible text (F6). */
export const TELEGRAM_LIMIT = 4096;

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

/** The heading line, as `❓ Question · sameboard#312 Pairing code`. */
export function askHeading(ask: OpenAsk): string {
  const passed = ask.passedBySameboard ? ", passed on by sameboard" : ask.passedBy === null ? "" : `, passed on by its lead ${ask.passedBy.project}#${ask.passedBy.id}`;
  return `${KIND_HEAD[ask.kind]}${passed} · ${ask.taskProject}#${ask.taskId} ${ask.taskName}`;
}

/** The line that invites an answer, last in an ask's last message: `where` says which message(s) a reply may go to. */
export function inviteLine(kind: OpenAsk["kind"], where: "this message" | "any part", decisions = 0): string {
  if (decisions > 1) return `Tap an option per decision, then Send; or reply to ${where} to answer in words.`;
  if (decisions === 1) return `Tap an option to answer; or reply to ${where} to answer in words.`;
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

// The buttons of an ask with decisions (ADR 0017, decision 7), their data at most 64 bytes:
// `p:<ask>:<decision>:<option>` (both from 1), `ar:<ask>`, `cm:<ask>`, `sd:<ask>`.
export const ALL_RECOMMENDED_BUTTON = "★ All recommended";
export const COMMENT_BUTTON = "💬 Add a comment";
export const SEND_BUTTON = "📨 Send";
export const pickData = (askId: number, decision: number, option: number): string => `p:${askId}:${decision}:${option}`;
export const allRecommendedData = (askId: number): string => `ar:${askId}`;
export const commentData = (askId: number): string => `cm:${askId}`;
export const sendData = (askId: number): string => `sd:${askId}`;
// The docs of the asking task (ADR 0017, decision 9): `d:<ask>:<doc>:<part>` from a doc's button (part 1),
// and `d:<ask>:<doc>:<part>:<stamp>` from a "More" (part 2 and on), the stamp being the doc's `updated_at`
// in ms, base 36, as read when part 1 was sent: the reading position travels in the data, nothing is stored.
export const docData = (askId: number, docId: number): string => `d:${askId}:${docId}:1`;
export const moreData = (askId: number, docId: number, part: number, stamp: string): string => `d:${askId}:${docId}:${part}:${stamp}`;
/** A doc's version as the stamp a "More" carries. */
export const docStamp = (updatedAt: string): string => {
  const ms = Date.parse(updatedAt);
  return (Number.isFinite(ms) ? ms : 0).toString(36);
};

/** What the buttons of an ask need to know of a doc of its task. */
export interface DocRef {
  id: number;
  title: string;
}

/** The docs of the asking task, as each ask lists them (`listDocs` of its task), in the order made. */
export const docsOf = (db: DatabaseSync, ask: Pick<OpenAsk, "taskId">): DocRef[] => listDocs(db, { task: ask.taskId }).map((d) => ({ id: d.id, title: d.title }));

/** What is staged on the phone for an ask with decisions: a pick per decision (null: none yet) and the comment. */
export interface Staged {
  picks: (number | null)[];
  comment: string | null;
}

/** Nothing staged for these decisions. */
export const noneStaged = (decisions: readonly Decision[]): Staged => ({ picks: decisions.map(() => null), comment: null });

/** Whether every decision recommends an option: then "All recommended" is offered, as on the page. */
export const allRecommend = (decisions: readonly Decision[]): boolean => decisions.length > 0 && decisions.every((d) => d.recommended !== undefined);

/**
 * What a row holds staged for its ask, checked against the ask's decisions: picks that do not fit
 * them (another count, an option out of range) are treated as none, never trusted.
 */
export function stagedOf(row: Pick<PhoneAskRow, "picks" | "comment"> | undefined, ask: Pick<OpenAsk, "decisions">): Staged {
  const none = noneStaged(ask.decisions);
  if (row === undefined) return none;
  const comment = row.comment !== null && row.comment.trim() !== "" ? row.comment : null;
  const picks = row.picks;
  const fits =
    Array.isArray(picks) &&
    picks.length === ask.decisions.length &&
    picks.every((p, i) => p === null || (Number.isInteger(p) && p >= 1 && p <= ask.decisions[i]!.options.length));
  return { picks: fits ? (picks as (number | null)[]) : none.picks, comment };
}

/** Whether anything is staged: a pick or a comment. */
export const hasStaged = (staged: Staged): boolean => staged.comment !== null || staged.picks.some((p) => p !== null);

/**
 * The buttons of an ask's last message. With decisions: a row of its options per decision (the
 * picked one marked `●`), then All recommended (only when every decision recommends one) and Add a
 * comment, then Send when there are several decisions; Approve is not offered, as on the page.
 * Without: Approve for a plan and a hand-back, none for any other ask.
 */
export function askButtons(ask: OpenAsk, docs: readonly DocRef[], staged: Staged = noneStaged(ask.decisions)): PhoneButton[][] | undefined {
  const rows = ownButtons(ask, staged);
  // A button per doc of the asking task, no cap, two to a row, last.
  for (let i = 0; i < docs.length; i += 2) {
    rows.push(docs.slice(i, i + 2).map((d) => ({ text: buttonLabel(`📄 ${d.title}`), data: docData(ask.id, d.id) })));
  }
  return rows.length === 0 ? undefined : rows;
}

function ownButtons(ask: OpenAsk, staged: Staged): PhoneButton[][] {
  if (ask.decisions.length === 0) return ask.kind === "plan" || ask.kind === "handback" ? [[{ text: APPROVE_BUTTON, data: approveData(ask.id) }]] : [];
  const rows: PhoneButton[][] = ask.decisions.map((decision, i) =>
    decision.options.map((option, j) => ({
      text: buttonLabel(`${staged.picks[i] === j + 1 ? "● " : ""}${i + 1}.${j + 1} ${option.label}`),
      data: pickData(ask.id, i + 1, j + 1),
    })),
  );
  const quick: PhoneButton[] = [];
  if (allRecommend(ask.decisions)) quick.push({ text: ALL_RECOMMENDED_BUTTON, data: allRecommendedData(ask.id) });
  quick.push({ text: COMMENT_BUTTON, data: commentData(ask.id) });
  rows.push(quick);
  if (ask.decisions.length > 1) rows.push([{ text: SEND_BUTTON, data: sendData(ask.id) }]);
  return rows;
}

/** Cuts a text to at most `units` UTF-16 units, with `…` when cut, never inside a surrogate pair. */
export function cutUnits(text: string, units: number): string {
  if (text.length <= units) return text;
  if (units <= 0) return "";
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > units - 1) break;
    out += ch;
  }
  return out + "…";
}

/** Button labels are plain text, cut at 40 characters with `…` (ADR 0017, "The messages"). */
export function buttonLabel(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return [...one].length <= 40 ? one : `${[...one].slice(0, 39).join("")}…`;
}

/** The longest line a mark adds under a message, with its blank line before it. */
const MARK_LINE_ROOM = 2 + Math.max(...[...Object.values(ENDED_LINE), SENT_AGAIN_LINE].map((l) => l.length));

/**
 * The lines that show what is staged, within `room` UTF-16 units (with their line breaks):
 * `Picked: 1 → <label> · 2 → none yet` for several decisions, or one decision once picked, and
 * `Comment: <text>` when there is one. Labels and the comment are cut for display only, to fit
 * the room left under Telegram's limit; the whole comment still reaches the task.
 */
export function stagedLines(decisions: readonly Decision[], staged: Staged, room: number): string[] {
  const showPicked = decisions.length > 1 || staged.picks.some((p) => p !== null);
  const comment = staged.comment === null ? null : staged.comment.replace(/\s+/g, " ").trim();
  const pickedLine = (cut: number): string => {
    if (!staged.picks.some((p) => p !== null)) return "Picked: none yet";
    const parts = decisions.map((d, i) => {
      const pick = staged.picks[i];
      return `${i + 1} → ${pick === null || pick === undefined ? "none yet" : cutUnits(d.options[pick - 1]!.label, cut)}`;
    });
    return `Picked: ${parts.join(" · ")}`;
  };
  for (const cut of [40, 24, 12, 6, 1]) {
    const lines = showPicked ? [pickedLine(cut)] : [];
    const used = lines.reduce((n, l) => n + l.length + 1, 0);
    if (comment === null) {
      if (used <= room) return lines;
      continue;
    }
    const left = room - used - "Comment: ".length - 1;
    if (left >= Math.min(20, comment.length)) return [...lines, `Comment: ${cutUnits(comment, Math.min(left, 200))}`];
  }
  return showPicked ? [pickedLine(1)].filter((l) => l.length + 1 <= room) : [];
}

/** The plain text of an ask: heading, the lead's recommendation, the whole question, the decisions, the facts, and `invite` last when given. */
export function askPlainText(ask: OpenAsk, facts: AskFacts, invite?: string): string {
  const out = [askHeading(ask)];
  if (ask.passedBy !== null && ask.recommendation !== null && ask.recommendation.trim() !== "") {
    out.push(`Its lead recommends: ${ask.recommendation.trim()}`, "");
  } else if (ask.passedBySameboard && ask.recommendation !== null) {
    out.push(ask.recommendation.trim(), "");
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
 * The messages of an ask, in HTML (everything not sameboard's own is escaped): one when it fits in
 * `PART_LIMIT` characters, else several marked `(1/3)`, the heading on the first and the facts on
 * the last.
 */
export function askMessages(ask: OpenAsk, facts: AskFacts, staged: Staged = noneStaged(ask.decisions), showEmpty = true): string[] {
  // The invitation is part of the text that is split, worded for one message (the longer wording): when
  // the ask is several parts its last part says `any part` instead, which is shorter, so no part grows
  // and the count of parts is the one the longer text gave.
  const decisions = ask.decisions.length;
  const one = inviteLine(ask.kind, "this message", decisions);
  const plain = askPlainText(ask, facts, one);
  const chunks = plain.length <= PART_LIMIT ? [plain] : splitText(plain, PART_LIMIT - MARK_ROOM);
  const last = chunks.length - 1;
  const invite = chunks.length > 1 ? inviteLine(ask.kind, "any part", decisions) : one;
  if (chunks.length > 1 && chunks[last]!.endsWith(one)) chunks[last] = chunks[last]!.slice(0, -one.length) + invite;
  // What is staged goes above the invitation of the last part, added after the split so that the
  // count of parts never changes with a tap, and cut to fit what is left under Telegram's limit.
  // A mark (`showEmpty` false) shows the picks only when some were sent: never `Picked: none yet`.
  if (decisions > 0 && chunks[last]!.endsWith(invite) && (showEmpty || hasStaged(staged))) {
    const mark = chunks.length === 1 ? 0 : `(${chunks.length}/${chunks.length}) `.length;
    const lines = stagedLines(ask.decisions, staged, TELEGRAM_LIMIT - mark - chunks[last]!.length - MARK_LINE_ROOM);
    if (lines.length > 0) chunks[last] = chunks[last]!.slice(0, -invite.length) + lines.join("\n") + "\n" + invite;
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

export function messagesOfAsk(db: DatabaseSync, ask: OpenAsk, staged?: Staged, showEmpty = true): string[] {
  return askMessages(ask, factsOf(db, ask), staged, showEmpty);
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
  /** The picks staged, as stored (read through `stagedOf`, which checks them against the ask). */
  picks: unknown;
  /** The comment staged. */
  comment: string | null;
  /** Telegram's id of the comment prompt last sent for this ask; -1 while its send is not recorded yet. */
  commentPromptId: number | null;
}

function parsePicks(text: unknown): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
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
    picks: parsePicks(r.picks),
    comment: r.comment as string | null,
    commentPromptId: r.comment_prompt_message_id === null || r.comment_prompt_message_id === undefined ? null : Number(r.comment_prompt_message_id),
  };
}

/** Writes what is staged on a row. */
export function setStaged(db: DatabaseSync, rowId: number, staged: Staged): void {
  const picks = staged.picks.some((p) => p !== null) ? JSON.stringify(staged.picks) : null;
  db.prepare("UPDATE phone_asks SET picks = ?, comment = ? WHERE id = ?").run(picks, staged.comment, rowId);
}

/** Forgets what is staged on a row and its comment prompt. */
export function clearStaged(db: DatabaseSync, rowId: number): void {
  db.prepare("UPDATE phone_asks SET picks = NULL, comment = NULL, comment_prompt_message_id = NULL WHERE id = ?").run(rowId);
}

/** A comment prompt is being sent for a row: its id is not known until Telegram answers (-1). */
export function commentPromptPending(db: DatabaseSync, rowId: number): void {
  db.prepare("UPDATE phone_asks SET comment_prompt_message_id = -1 WHERE id = ? AND ended IS NULL").run(rowId);
}

/** A comment prompt whose send failed, or that a restart left unrecorded: the placeholder goes (a recorded id stays). */
export function forgetPendingPrompt(db: DatabaseSync, rowId?: number): void {
  if (rowId === undefined) db.prepare("UPDATE phone_asks SET comment_prompt_message_id = NULL WHERE comment_prompt_message_id = -1").run();
  else db.prepare("UPDATE phone_asks SET comment_prompt_message_id = NULL WHERE id = ? AND comment_prompt_message_id = -1").run(rowId);
}

/**
 * Whether a row's parts are still the ask's parts (same count): else the ask changed since it
 * was sent (a doc added, say) and what is staged could not be shown on its last part.
 */
export function partsStillMatch(db: DatabaseSync, row: PhoneAskRow, ask: OpenAsk): boolean {
  return messagesOfAsk(db, ask, stagedOf(row, ask)).length === row.telegramIds.length;
}

/** The open rows, wholly sent, with something staged: refreshed at the sender's start so the message shows what Send would send. */
export function stagedRows(db: DatabaseSync): number[] {
  const rows = (db.prepare("SELECT * FROM phone_asks WHERE ended IS NULL AND sent_at IS NOT NULL AND (picks IS NOT NULL OR comment IS NOT NULL) ORDER BY id").all() as Record<string, unknown>[]).map(toRow);
  return rows.map((r) => r.id);
}

/** Records Telegram's id of a comment prompt sent for a row, still open. */
export function recordCommentPrompt(db: DatabaseSync, rowId: number, telegramId: number): void {
  db.prepare("UPDATE phone_asks SET comment_prompt_message_id = ? WHERE id = ? AND ended IS NULL").run(telegramId, rowId);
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
  // An ask queued again after it ended starts clean: nothing staged, no comment prompt.
  db.prepare(
    "UPDATE phone_asks SET chat_id = ?, chosen_at = ?, sent_at = NULL, telegram_message_ids = '[]', ended = NULL, ended_at = NULL, picks = NULL, comment = NULL, comment_prompt_message_id = NULL WHERE id = ?",
  ).run(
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
export function nextToSend(
  db: DatabaseSync,
  skip: (row: PhoneAskRow) => boolean = () => false,
): { row: PhoneAskRow; ask: OpenAsk; messages: string[]; buttons: PhoneButton[][] | undefined; fallback: PhoneEdit["fallback"] } | undefined {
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
    // A copy sent again (a tap on the `/asks` list) shows what is staged.
    const staged = stagedOf(row, ask);
    const messages = messagesOfAsk(db, ask, staged);
    // Every part is recorded already (the ask's text got shorter meanwhile): it is sent.
    if (row.telegramIds.length >= messages.length) {
      db.prepare("UPDATE phone_asks SET sent_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
      continue;
    }
    const docs = docsOf(db, ask);
    return { row, ask, messages, buttons: askButtons(ask, docs, staged), fallback: withoutDocs(messages[messages.length - 1]!, ask, docs, staged) };
  }
  return undefined;
}

/**
 * Records part `index` (from 0) as Telegram answered it; the last one completes the row. False,
 * and nothing recorded, when the row is gone (a new pairing, `phone remove`) or no longer at that
 * part (a tap on the `/asks` list started it again): the sender stops.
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

/**
 * The last part sent of a row, edited with `line` under it, showing what the row holds staged
 * (the callers drop what was not sent first: a mark never shows picks that did not reach the task).
 */
export function editOf(db: DatabaseSync, row: PhoneAskRow, line: string): PhoneEdit | undefined {
  const last = row.telegramIds[row.telegramIds.length - 1];
  const ask = askById(db, row.messageId);
  if (last === undefined || ask === undefined) return undefined;
  // The invitation is kept, as slice 3's marks keep it; the picks' line only when something was sent with it.
  const parts = messagesOfAsk(db, ask, stagedOf(row, ask), false);
  const text = parts[Math.min(row.telegramIds.length, parts.length) - 1]!;
  return { chatId: row.chatId, messageId: last, text: `${text}\n\n${line}` };
}

/**
 * The last part of a row as it should show now, with its buttons and what is staged: built from
 * the store at the moment it is sent, so a late edit never shows other picks, nor brings buttons
 * back after the ask's mark. Undefined when the row is gone or ended, its ask no longer waits for
 * the developer, or nothing of it was sent.
 */
export function refreshOf(db: DatabaseSync, rowId: number): PhoneEdit | undefined {
  const r = db.prepare("SELECT * FROM phone_asks WHERE id = ? AND ended IS NULL").get(rowId) as Record<string, unknown> | undefined;
  if (r === undefined) return undefined;
  const row = toRow(r);
  const last = row.telegramIds[row.telegramIds.length - 1];
  const ask = listOpenAsks(db).find((a) => a.id === row.messageId);
  if (last === undefined || ask === undefined) return undefined;
  const staged = stagedOf(row, ask);
  const parts = messagesOfAsk(db, ask, staged);
  // Only the part that carries the buttons is refreshed: a row still being sent has none yet.
  if (row.telegramIds.length < parts.length) return undefined;
  const docs = docsOf(db, ask);
  const text = parts[parts.length - 1]!;
  return { chatId: row.chatId, messageId: last, text, buttons: askButtons(ask, docs, staged), fallback: withoutDocs(text, ask, docs, staged) };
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
    // Answered on the Mac, taken back or closed: what was staged on the phone was not sent, and is not shown.
    const edit = editOf(db, { ...row, picks: null, comment: null }, ENDED_LINE[reason]);
    if (edit !== undefined) marks.push({ ...edit, rowId: row.id, reason });
  }
  return marks;
}

/** Records that a sent ask was marked on the phone. */
export function markEnded(db: DatabaseSync, rowId: number, reason: PhoneEnded, now: Date = new Date()): void {
  db.prepare("UPDATE phone_asks SET ended = ?, ended_at = ? WHERE id = ? AND ended IS NULL").run(reason, now.toISOString(), rowId);
}

/** Whether the sender has left a row alone for its back-off (Telegram refused it): the daemon knows, the core is told. */
export type Stalled = (row: PhoneAskRow) => boolean;

/** What a tap on an ask's list button leads to. */
export type ResendOutcome = { kind: "sending"; edit?: PhoneEdit } | { kind: "busy" };

/**
 * The tap on an ask's button of the `/asks` list (slice 7): that one ask goes again, in full. Its older
 * copy, if sent and still open, is edited (buttons gone, `↓ Sent again below.`) and its row starts over, with
 * what is staged kept; an ask never sent gets a row; a row that ended while its ask is the developer's again
 * starts clean, as `queueAskForPhone` does. A copy still being sent in several parts is left alone (`busy`: a
 * second copy would orphan the first); one queued with no part sent yet starts over, which is still one copy,
 * as only the sender writes parts. A copy sent in part and left by the sender for its back-off (`stalled`: Telegram
 * refused a part) is started over as the old loop did: the last part sent is marked `↓ Sent again below.` (the
 * developer sees the parts already sent, the last one without buttons, then the whole copy), and the row starts again.
 * The sender sends it, as it sends every ask. The caller checked that it waits.
 */
export function resendAsk(db: DatabaseSync, chatId: number, ask: OpenAsk, now: Date = new Date(), stalled: Stalled = () => false): ResendOutcome {
  const row = rowOfAsk(db, ask.id);
  if (row === undefined) {
    db.prepare("INSERT INTO phone_asks (message_id, chat_id, chosen_at) VALUES (?, ?, ?)").run(ask.id, chatId, now.toISOString());
    return { kind: "sending" };
  }
  if (row.ended !== null) {
    queueAskForPhone(db, ask.id, chatId, {}, now);
    return { kind: "sending" };
  }
  if (row.sentAt === null && row.telegramIds.length > 0 && !stalled(row)) return { kind: "busy" };
  const edit = row.telegramIds.length > 0 ? editOf(db, row, SENT_AGAIN_LINE) : undefined;
  db.prepare("UPDATE phone_asks SET chat_id = ?, chosen_at = ?, sent_at = NULL, telegram_message_ids = '[]', ended = NULL, ended_at = NULL WHERE id = ?").run(chatId, now.toISOString(), row.id);
  return { kind: "sending", edit };
}

// The `/asks` list (slice 7, the developer's decision 11 of the Brief, reversing Q13 of ADR 0017).
/** A line of the list is cut to this many UTF-16 units, the whole line, the task's name included. */
export const LIST_LINE_UNITS = 120;
/** Buttons in one message of the list: half of the 100 Telegram is believed to allow (unverified, F19). */
export const LIST_BUTTONS = 50;
export const LIST_HEADING = (count: number): string => `Asks waiting for you (${count}):`;
export const LIST_NOT_WHOLE = "The list could not be shown whole: send /asks again.";
const KIND_WORD = { question: "Question", plan: "Plan", handback: "Hand-back", waiting: "Question" } as const;

/** The stamp a list button carries: the pairing's `paired_at` in ms, base 36 (a new pairing makes every older list out of date). */
export function listStamp(pairedAt: string | null): string | undefined {
  const ms = pairedAt === null ? NaN : Date.parse(pairedAt);
  return Number.isFinite(ms) ? ms.toString(36) : undefined;
}
export const listData = (askId: number, stamp: string): string => `l:${askId}:${stamp}`;

/** One line of the list: `sameboard#312 Pairing code · Question: first line of the question`, cut as a whole. */
export function listLine(ask: OpenAsk): string {
  const first = ask.question.trim().split("\n")[0] ?? "";
  const line = `${ask.taskProject}#${ask.taskId} ${ask.taskName} · ${KIND_WORD[ask.kind]}: ${first}`.replace(/\s+/g, " ").trim();
  return cutUnits(line, LIST_LINE_UNITS);
}

/**
 * The messages of the `/asks` list, plain text: the open asks of the projects with `phone.asks` on, oldest
 * first (by id: the order they were asked in), a line and a button each. Several messages, marked `(1/2)`,
 * when it holds more than `LIST_BUTTONS` asks or does not fit in `PART_LIMIT`; no ask is left out.
 */
export function askListMessages(db: DatabaseSync, stamp: string): { text: string; buttons: PhoneButton[][] }[] {
  const asks = listOpenAsks(db).filter((a) => phoneAsksOn(db, a.taskProject));
  const groups: OpenAsk[][] = [];
  let size = 0;
  for (const ask of asks) {
    const cost = listLine(ask).length + 1;
    const last = groups[groups.length - 1];
    if (last === undefined || last.length >= LIST_BUTTONS || size + cost > PART_LIMIT - MARK_ROOM - 200) {
      groups.push([ask]);
      size = cost;
    } else {
      last.push(ask);
      size += cost;
    }
  }
  return groups.map((group, i) => ({
    text: `${groups.length > 1 ? `(${i + 1}/${groups.length}) ` : ""}${i === 0 ? `${LIST_HEADING(asks.length)}\n\n` : ""}${group.map(listLine).join("\n")}`,
    buttons: group.map((a) => [{ text: buttonLabel(`${a.taskProject}#${a.taskId} ${a.taskName}`), data: listData(a.id, stamp) }]),
  }));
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
