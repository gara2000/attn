// Answering an ask from the phone (ADR 0017, task 322): what a reply, a plain text, a tap on
// Approve or on one of "Which ask is this for?"'s buttons, and anything that is not text mean,
// and the texts the bot says for them. Every answer is `tellTaskWithin` (the rules of `tellTask`,
// in the transaction of `handleUpdate` that also records the update's id, so an answer is neither
// lost nor given twice). No network here: src/daemon/telegram.ts sends what these functions give.
import type { DatabaseSync } from "node:sqlite";
import { APPROVED } from "./approval.js";
import {
  AskNotWaitingError,
  askById,
  askLabel,
  EmptyMessageError,
  listOpenAsks,
  PicksError,
  TaskIsClosedError,
  tellTaskWithin,
  type OpenAsk,
} from "./index.js";
import { editOf, ENDED_LINE, markEnded, NO_ASK_WAITS, reasonOf, rowOfAsk, rowOfTelegramMessage, sentOpenAsks, type PhoneAskRow } from "./phone-asks.js";
import type { PhonePairing, TelegramUpdate, UpdateEffect } from "./phone.js";

/** How long a text kept for "Which ask is this for?" can still be sent (ADR 0017, decision 8). */
export const KEEP_MS = 10 * 60_000;

// The texts of the bot that the ADR gives.
export const NOT_TEXT = "Only text answers an ask here: files stay on the Mac.";
export const WHICH_ASK = "Which ask is this for?";
export const KEPT_EXPIRED = "That text expired: send it again as a reply to the ask.";
export const COPY_OUT_OF_DATE = "This message is out of date: use the copy below.";
// The texts of the bot that the ADR does not give (task 322; listed in the pull request).
export const BUTTON_OUT_OF_DATE = "This button is out of date.";
export const UPDATE_FAILED = "Something went wrong with that message: nothing was sent to any ask.";
export const ASK_GONE = "That ask no longer exists. Nothing was sent.";
export const NOT_APPROVABLE = "is not a plan or a hand-back: reply to its message to answer it.";

/** `attn#312`: the task's label in the bot's lines. */
const taskLabel = (ask: Pick<OpenAsk, "taskProject" | "taskId">): string => `${ask.taskProject}#${ask.taskId}`;

const sentLine = (ask: OpenAsk, only: boolean): string => `Sent to ${taskLabel(ask)}${only ? " (the only ask open)." : ". Its agent resumes."}`;

/** What the core refuses an answer for: said to the developer, nothing written. */
const REFUSALS = [AskNotWaitingError, TaskIsClosedError, EmptyMessageError, PicksError];

/** Why an ask that no longer waits for the developer cannot be answered, as the bot says it. */
function refusalLine(db: DatabaseSync, ask: OpenAsk): string {
  const label = taskLabel(ask);
  switch (reasonOf(db, ask)) {
    case "phone":
    case "elsewhere":
      return `${label}: this ask was already answered. Nothing was sent.`;
    case "lead":
      return `${label}: this ask is with its lead again. Nothing was sent.`;
    case "closed":
      return new TaskIsClosedError({ id: ask.taskId, project: ask.taskProject }).message;
    case "gone":
      return `${label}: this ask no longer waits for you. Nothing was sent.`;
  }
}

/** An effect that says one line to the chat. */
const say = (chatId: number, text: string, extra: Partial<UpdateEffect> = {}): UpdateEffect => ({ replies: [{ chatId, text }], actions: [], log: [], ...extra });
const nothing = (): UpdateEffect => ({ replies: [], actions: [], log: [] });

/**
 * Answers `ask` with `text`, as the page's answer: `tellTaskWithin` (refused, with its line, when
 * the ask no longer waits for the developer, whoever it is with), the ask's row ended as `phone`,
 * and its message edited after the commit. `tell` is what the bot says on success.
 */
function answer(db: DatabaseSync, chatId: number, ask: OpenAsk, text: string, now: Date, success: string): UpdateEffect {
  const row = rowOfAsk(db, ask.id);
  if (!listOpenAsks(db).some((a) => a.id === ask.id) || row === undefined || row.chatId !== chatId) return say(chatId, refusalLine(db, ask));
  // The mark's text is read before the answer changes the task's state, from the ask as sent.
  const mark = editOf(db, row, ENDED_LINE.phone);
  db.exec("SAVEPOINT phone_answer");
  try {
    tellTaskWithin(db, ask.taskId, text, { ask: askLabel(ask) });
    markEnded(db, row.id, "phone", now);
    db.exec("RELEASE phone_answer");
  } catch (err) {
    db.exec("ROLLBACK TO phone_answer");
    db.exec("RELEASE phone_answer");
    if (REFUSALS.some((c) => err instanceof c)) return say(chatId, (err as Error).message);
    throw err;
  }
  return {
    replies: [{ chatId, text: success }],
    actions: mark === undefined ? [] : [{ kind: "edit", ...mark }],
    log: [`Telegram: answer to ${askLabel(ask)} from the phone`],
  };
}

/** Whether a text is one bot command and nothing else (`/asks`, `/help2`, `/help@attn_bot`): a reply that is one answers no ask. */
export function isBotCommand(text: string): boolean {
  return /^\/[A-Za-z0-9_]+(?:@\S+)?$/.test(text.trim());
}

/** Whether a text begins with a bot command, whatever follows (`/asks now`, `/start payload`): a message that is no reply and does is that command. */
export function startsWithBotCommand(text: string): boolean {
  return /^\/[A-Za-z0-9_]+(?:@\S+)?(?:\s|$)/.test(text.trim());
}

/** The row of the ask a message replies to, if the message it replies to is one of an ask's. */
export function replyTarget(db: DatabaseSync, chatId: number, replyToMessageId: number | undefined): PhoneAskRow | undefined {
  return replyToMessageId === undefined ? undefined : rowOfTelegramMessage(db, chatId, replyToMessageId);
}

/** A reply to an ask's message (any part): that ask is answered, or refused saying why. */
export function answerReply(db: DatabaseSync, chatId: number, row: PhoneAskRow, text: string, now: Date): UpdateEffect {
  const ask = askById(db, row.messageId);
  return ask === undefined ? say(chatId, ASK_GONE) : answer(db, chatId, ask, text, now, sentLine(ask, false));
}

/** A text that replies to no ask: the only ask sent and open takes it; several offer a button each, the text kept; none says so. */
export function answerPlain(db: DatabaseSync, chatId: number, text: string, now: Date): UpdateEffect {
  const open = sentOpenAsks(db, chatId);
  if (open.length === 0) return say(chatId, NO_ASK_WAITS);
  if (open.length === 1) return answer(db, chatId, open[0]!.ask, text, now, sentLine(open[0]!.ask, true));
  db.prepare("UPDATE phone_pairing SET kept_text = ?, kept_text_at = ? WHERE id = 1").run(text, now.toISOString());
  return {
    replies: [{ chatId, text: WHICH_ASK, buttons: open.map(({ ask }) => [{ text: buttonLabel(`${taskLabel(ask)} ${ask.taskName}`), data: keptData(ask.id, now.getTime()) }]) }],
    actions: [],
    log: ["Telegram: a text was kept for the developer to say which ask it is for"],
  };
}

/** Button labels are plain text, cut at 40 characters with `…`. */
export function buttonLabel(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return [...one].length <= 40 ? one : `${[...one].slice(0, 39).join("")}…`;
}

/** `k:<ask id>:<when the text was kept, in ms>`: the button is bound to the text it was offered for. */
export const keptData = (askId: number, keptMs: number): string => `k:${askId}:${keptMs}`;

/** What a message that is not text gets (from the paired chat). */
export const notText = (chatId: number): UpdateEffect => say(chatId, NOT_TEXT);

/** The update's failure, when something other than a refusal threw while it was handled: told, and its id recorded all the same. */
export function failedUpdate(chatId: number | undefined, err: unknown): UpdateEffect {
  const why = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return {
    replies: chatId === undefined ? [] : [{ chatId, text: UPDATE_FAILED }],
    actions: [],
    log: [`Telegram: an update could not be handled, nothing was sent to any ask (${why.slice(0, 200)})`],
  };
}

/** Clears the kept text. */
const forgetKept = (db: DatabaseSync): void => void db.prepare("UPDATE phone_pairing SET kept_text = NULL, kept_text_at = NULL WHERE id = 1").run();

/**
 * A tap: Approve (`ok:<ask id>`) or one of "Which ask is this for?" (`k:<ask id>:<kept ms>`). Only
 * a tap on a message of the paired private chat means anything; any other is not answered at all,
 * not even with a toast. Every tap that does is acknowledged first, with its toast.
 */
export function tapEffect(db: DatabaseSync, row: PhonePairing, update: TelegramUpdate, now: Date): UpdateEffect {
  const tap = update.callback_query;
  const chat = tap?.message?.chat;
  if (tap === undefined || chat === undefined || chat.type !== "private" || row.chatId === null || chat.id !== row.chatId) return nothing();
  const chatId = chat.id;
  const tapped = tap.message?.message_id;
  const toast = (text: string, effect: UpdateEffect = nothing()): UpdateEffect => ({ ...effect, toast: { id: tap.id, text } });
  const data = typeof tap.data === "string" ? tap.data : "";
  const ok = /^ok:(\d+)$/.exec(data);
  const kept = /^k:(\d+):(\d+)$/.exec(data);
  if (ok === null && kept === null) return toast(BUTTON_OUT_OF_DATE);
  const ask = askById(db, Number((ok ?? kept)![1]));
  const phoneRow = ask === undefined ? undefined : rowOfAsk(db, ask.id);
  if (ask === undefined || phoneRow === undefined || phoneRow.chatId !== chatId) return toast(BUTTON_OUT_OF_DATE);
  const open = listOpenAsks(db).some((a) => a.id === ask.id);
  if (ok !== null) {
    // An ask that no longer waits is refused as that, whichever message was tapped (a part sent while the answer committed has no copy).
    if (!open) return toast("Not sent.", say(chatId, refusalLine(db, ask)));
    // The message tapped must be one of this ask's own, else it is an old copy.
    if (tapped === undefined || !phoneRow.telegramIds.includes(tapped)) return toast(COPY_OUT_OF_DATE, say(chatId, COPY_OUT_OF_DATE));
    if (ask.kind !== "plan" && ask.kind !== "handback") return toast("Not sent.", say(chatId, `${taskLabel(ask)} ${NOT_APPROVABLE}`));
    const effect = answer(db, chatId, ask, APPROVED, now, sentLine(ask, false));
    return toast(effect.log.length > 0 ? `Sent to ${taskLabel(ask)}.` : "Not sent.", effect);
  }
  // A kept text: still the one this button was offered for, and not older than KEEP_MS.
  const keptMs = Number(kept![2]);
  const unbutton: UpdateEffect = { replies: [], actions: tapped === undefined ? [] : [{ kind: "unbutton", chatId, messageId: tapped }], log: [] };
  const keptAt = row.keptTextAt === null ? undefined : Date.parse(row.keptTextAt);
  if (row.keptText !== null && keptAt !== undefined && now.getTime() - keptAt > KEEP_MS) forgetKept(db);
  if (row.keptText === null || keptAt === undefined || keptAt !== keptMs || now.getTime() - keptAt > KEEP_MS) {
    return toast(KEPT_EXPIRED, { ...say(chatId, KEPT_EXPIRED), actions: unbutton.actions });
  }
  if (!open) return toast("Not sent.", say(chatId, refusalLine(db, ask)));
  const effect = answer(db, chatId, ask, row.keptText, now, sentLine(ask, false));
  if (effect.log.length === 0) return toast("Not sent.", effect);
  forgetKept(db);
  return toast(`Sent to ${taskLabel(ask)}.`, { ...effect, actions: [...effect.actions, ...unbutton.actions] });
}
