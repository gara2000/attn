// Answering an ask from the phone (ADR 0017, task 322): what a reply, a plain text, a tap on
// Approve or on one of "Which ask is this for?"'s buttons, and anything that is not text mean,
// and the texts the bot says for them. Every answer is `tellTaskWithin` (the rules of `tellTask`,
// in the transaction of `handleUpdate` that also records the update's id, so an answer is neither
// lost nor given twice). No network here: src/daemon/telegram.ts sends what these functions give.
import type { DatabaseSync } from "node:sqlite";
import { APPROVED } from "./approval.js";
import type { Picks } from "./decisions.js";
import {
  AskNotWaitingError,
  askById,
  askLabel,
  EmptyMessageError,
  getDoc,
  listOpenAsks,
  UnknownDocError,
  PicksError,
  TaskIsClosedError,
  HumanTaskTellError,
  LeadAnsweringSlicesError,
  tellTaskWithin,
  type OpenAsk,
} from "./index.js";
import {
  allRecommend,
  buttonLabel,
  clearStaged,
  commentPromptPending,
  cutUnits,
  docStamp,
  editOf,
  escapeHtml,
  moreData,
  PART_LIMIT,
  splitText,
  ENDED_LINE,
  markEnded,
  NO_ASK_WAITS,
  listStamp,
  partsStillMatch,
  phoneAsksOn,
  phoneAskRows,
  resendAsk,
  reasonOf,
  rowOfAsk,
  rowOfTelegramMessage,
  sentOpenAsks,
  setStaged,
  stagedOf,
  type PhoneAskRow,
  type Stalled,
} from "./phone-asks.js";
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
// Picks from the phone (task 323). The ADR's own line (Q18):
export const PICKS_NOT_SENT = "Answered in words: the picks were not sent.";
// The texts the ADR does not give (listed in the pull request):
export const COMMENT_NOT_SENT = "Answered in words: the comment was not sent.";
export const PROMPT_OUT_OF_DATE = "That comment prompt is out of date: tap 💬 Add a comment again. Nothing was sent.";
export const REPLY_WITH_COMMENT = "Reply with your comment.";
export const PROMPT_NOT_SENT = "The comment prompt could not be sent: tap 💬 Add a comment again.";
// The list's taps (slice 7; the texts the ADR does not give, listed in the pull request).
export const sendingLine = (label: string): string => `Sending ${label}.`;
export const SENDING_ALREADY = "Already being sent.";
export const askOffLine = (label: string): string => `${label}: phone.asks is off for its project, so it is not sent here. Nothing was sent.`;
export const ASK_CHANGED = "This ask changed since it was sent: send /asks and tap its button to get it again, then pick on the new copy. Nothing was changed.";
/** The comment's prompt, sent with ForceReply: the ADR's line, and its variant for one decision, which has no Send. */
export const commentPrompt = (label: string, several: boolean): string =>
  several ? `Your comment for ${label} (sent with the picks when you tap Send):` : `Your comment for ${label} (sent with your pick when you tap an option):`;
/** What every comment prompt begins with, before its task's label. */
const PROMPT_START = "Your comment for ";
export const commentKept = (label: string, several: boolean): string =>
  several ? `Comment kept for ${label}: tap 📨 Send to send it with the picks.` : `Comment kept for ${label}: tap an option to send it with your pick.`;

// Reading a doc (task 324). The ADR's own lines:
export const DOC_REMOVED = "This doc was removed.";
export const DOC_CHANGED = "(the doc changed since part 1)";
// The texts the ADR does not give (listed in the pull request):
export const docsClosedLine = (label: string): string => `${label}: this ask no longer waits for you, so its docs cannot be read here.`;
/** The room a doc part keeps under `PART_LIMIT` for its header (the title cut at `DOC_TITLE_UNITS`, the count, the changed note). */
const DOC_TITLE_UNITS = 100;
const DOC_ROOM = PART_LIMIT - 250;

/**
 * Part `part` (from 1) of a doc as it is now, with the "More" button of the next part when there is one.
 * `stamp` is the doc's version at part 1 (the tap's own for part 1): a doc written since says so.
 * Its text is never logged, and its title is escaped.
 */
function docPart(askId: number, doc: { id: number; title: string; body: string; updatedAt: string }, part: number, stamp: string | undefined, chatId: number): { toast: string; reply: UpdateEffect["replies"][number] } {
  const parts = splitText(doc.body, DOC_ROOM);
  const total = parts.length;
  const title = `<b>${escapeHtml(cutUnits(doc.title, DOC_TITLE_UNITS))}</b>`;
  const at = stamp ?? docStamp(doc.updatedAt);
  const changed = at !== docStamp(doc.updatedAt) ? `\n${DOC_CHANGED}` : "";
  if (part > total) {
    return {
      toast: `Part ${part} no longer exists.`,
      reply: { chatId, html: true, text: `📄 ${title}: the doc is now shorter (${total === 1 ? "1 part" : `${total} parts`}): part ${part} no longer exists.${changed}` },
    };
  }
  const count = total === 1 ? "" : ` (${part}/${total})`;
  const buttons = part < total ? [[{ text: `More ▸ ${part + 1}/${total}`, data: moreData(askId, doc.id, part + 1, at) }]] : undefined;
  return {
    toast: total === 1 ? "Sending the doc." : `Sending part ${part}/${total}.`,
    reply: { chatId, html: true, text: `📄 ${title}${count}${changed}\n\n${escapeHtml(parts[part - 1]!)}`, buttons },
  };
}

/** `sameboard#312`: the task's label in the bot's lines. */
const taskLabel = (ask: Pick<OpenAsk, "taskProject" | "taskId">): string => `${ask.taskProject}#${ask.taskId}`;

const sentLine = (ask: OpenAsk, only: boolean): string => `Sent to ${taskLabel(ask)}${only ? " (the only ask open)." : ". Its agent resumes."}`;

/** What the core refuses an answer for: said to the developer, nothing written. */
const REFUSALS = [AskNotWaitingError, TaskIsClosedError, HumanTaskTellError, LeadAnsweringSlicesError, EmptyMessageError, PicksError];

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
 * Answers `ask` with a text or with picks, as the page's answer: `tellTaskWithin` (refused, with
 * its line, when the ask no longer waits for the developer, whoever it is with), the ask's row
 * ended as `phone`, and its message edited after the commit. `success` is what the bot says.
 * A text drops what was staged on the phone, the bot saying so (ADR 0017, Q18); picks are kept on
 * the row as sent, so the mark shows them. The mark is built after that: it never shows what was
 * not sent. Every answer of the phone passes here: a reply, a plain text, a kept text, Approve, picks.
 */
function answer(db: DatabaseSync, chatId: number, ask: OpenAsk, message: string | { picks: Picks; comment: string | null }, now: Date, success: string): UpdateEffect {
  const row = rowOfAsk(db, ask.id);
  if (!listOpenAsks(db).some((a) => a.id === ask.id) || row === undefined || row.chatId !== chatId) return say(chatId, refusalLine(db, ask));
  const staged = stagedOf(row, ask);
  let mark: ReturnType<typeof editOf>;
  db.exec("SAVEPOINT phone_answer");
  try {
    if (typeof message === "string") clearStaged(db, row.id);
    else {
      const sent = message.picks === "recommended" ? ask.decisions.map((d) => d.recommended ?? null) : [...message.picks];
      setStaged(db, row.id, { picks: sent, comment: message.comment });
    }
    // The mark's text is read before the answer changes the task's state, from the ask as sent and the row as now.
    mark = editOf(db, rowOfAsk(db, ask.id)!, ENDED_LINE.phone);
    if (typeof message === "string") tellTaskWithin(db, ask.taskId, message, { ask: askLabel(ask) });
    else tellTaskWithin(db, ask.taskId, { picks: message.picks, comment: message.comment ?? undefined, ask: askLabel(ask) }, {});
    markEnded(db, row.id, "phone", now);
    db.exec("RELEASE phone_answer");
  } catch (err) {
    db.exec("ROLLBACK TO phone_answer");
    db.exec("RELEASE phone_answer");
    if (REFUSALS.some((c) => err instanceof c)) return say(chatId, (err as Error).message);
    throw err;
  }
  const dropped = typeof message !== "string" ? [] : staged.picks.some((p) => p !== null) ? [PICKS_NOT_SENT] : staged.comment !== null ? [COMMENT_NOT_SENT] : [];
  return {
    replies: [success, ...dropped].map((text) => ({ chatId, text })),
    actions: mark === undefined ? [] : [{ kind: "edit", ...mark }],
    log: [`Telegram: answer to ${askLabel(ask)} from the phone`],
  };
}

/** Whether a text is one bot command and nothing else (`/asks`, `/help2`, `/help@sameboard_bot`): a reply that is one answers no ask. */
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

/**
 * The comment prompt a message replies to: the row whose prompt it is, by its id; else, while a
 * prompt's id is not recorded yet (between its send and its record, or a crash there), the one row
 * of that task waiting for it, named by the prompt's own text from the bot. `stale` when it is a
 * prompt of the bot that matches no row: it is refused, never taken as a plain text.
 */
export function promptTarget(
  db: DatabaseSync,
  chatId: number,
  replyTo: { message_id?: number; text?: string; from?: { is_bot?: boolean } } | undefined,
): PhoneAskRow | { stale: true; taskId?: number; promptId?: number } | undefined {
  if (replyTo?.message_id === undefined) return undefined;
  const rows = phoneAskRows(db).filter((r) => r.chatId === chatId);
  const byId = rows.find((r) => r.commentPromptId === replyTo.message_id);
  if (byId !== undefined) return byId;
  if (replyTo.from?.is_bot !== true || typeof replyTo.text !== "string" || !replyTo.text.startsWith(PROMPT_START)) return undefined;
  const label = /^(\S+)#(\d+) /.exec(replyTo.text.slice(PROMPT_START.length));
  if (label === null) return { stale: true };
  // The prompt was sent after the ask's last part, and Telegram's ids grow in a chat: an older prompt cannot be this row's.
  const waiting = rows.filter((r) => {
    if (r.commentPromptId !== -1 || r.ended !== null) return false;
    if (replyTo.message_id! <= Math.max(0, ...r.telegramIds)) return false;
    const ask = askById(db, r.messageId);
    return ask !== undefined && ask.taskProject === label[1] && ask.taskId === Number(label[2]);
  });
  return waiting.length === 1 ? waiting[0]! : { stale: true, taskId: Number(label[2]), promptId: replyTo.message_id };
}

/** A reply to a comment prompt: the comment is kept on the row (replacing an earlier one) and shown on the ask's message; nothing reaches the task. */
export function commentReply(db: DatabaseSync, chatId: number, row: PhoneAskRow | { stale: true; taskId?: number; promptId?: number }, text: string): UpdateEffect {
  if ("stale" in row) {
    // A late comment for an ask of that task already answered (or no longer waiting) is told so; any other prompt is out of date.
    // The prompt's ask: the latest of that task's sent before the prompt (Telegram's ids grow in a chat).
    const latest = phoneAskRows(db)
      .filter((r) => r.chatId === chatId && askById(db, r.messageId)?.taskId === row.taskId && r.telegramIds.length > 0 && Math.max(...r.telegramIds) < (row.promptId ?? Infinity))
      .sort((a, b) => Math.max(...b.telegramIds) - Math.max(...a.telegramIds))[0];
    const ask = latest === undefined ? undefined : askById(db, latest.messageId);
    if (ask !== undefined && (latest!.ended !== null || !listOpenAsks(db).some((a) => a.id === ask.id))) return say(chatId, refusalLine(db, ask));
    return say(chatId, PROMPT_OUT_OF_DATE);
  }
  const ask = askById(db, row.messageId);
  if (ask === undefined) return say(chatId, PROMPT_OUT_OF_DATE);
  if (row.ended !== null || !listOpenAsks(db).some((a) => a.id === ask.id)) return say(chatId, refusalLine(db, ask));
  if (ask.decisions.length === 0) return say(chatId, PROMPT_OUT_OF_DATE);
  if (!partsStillMatch(db, row, ask)) return say(chatId, ASK_CHANGED);
  const staged = stagedOf(row, ask);
  setStaged(db, row.id, { picks: staged.picks, comment: text.trim() === "" ? staged.comment : text.trim() });
  return {
    replies: [{ chatId, text: commentKept(taskLabel(ask), ask.decisions.length > 1) }],
    actions: [{ kind: "refresh", rowId: row.id }],
    log: [`Telegram: a comment was kept for ${askLabel(ask)}`],
  };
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
 * A tap: Approve (`ok:<ask id>`), one of "Which ask is this for?" (`k:<ask id>:<kept ms>`), or one
 * of an ask's decisions (`p:<ask>:<decision>:<option>`, `ar:<ask>` All recommended, `cm:<ask>` Add
 * a comment, `sd:<ask>` Send). Only a tap on a message of the paired private chat means anything;
 * any other is not answered at all, not even with a toast. Every tap that does is acknowledged
 * first, with its toast.
 */
export function tapEffect(db: DatabaseSync, row: PhonePairing, update: TelegramUpdate, now: Date, stalled: Stalled = () => false): UpdateEffect {
  const tap = update.callback_query;
  const chat = tap?.message?.chat;
  if (tap === undefined || chat === undefined || chat.type !== "private" || row.chatId === null || chat.id !== row.chatId) return nothing();
  const chatId = chat.id;
  const tapped = tap.message?.message_id;
  const toast = (text: string, effect: UpdateEffect = nothing()): UpdateEffect => ({ ...effect, toast: { id: tap.id, text } });
  const data = typeof tap.data === "string" ? tap.data : "";
  const listed = /^l:(\d{1,15}):([0-9a-z]{1,12})$/.exec(data);
  const ok = /^ok:(\d+)$/.exec(data);
  const kept = /^k:(\d+):(\d+)$/.exec(data);
  const docTap = /^d:(\d{1,15}):(\d{1,15}):(\d{1,6})(?::([0-9a-z]{1,12}))?$/.exec(data);
  const choice = /^(?:p:(\d+):(\d+):(\d+)|(ar|cm|sd):(\d+))$/.exec(data);
  if (ok === null && kept === null && choice === null && docTap === null && listed === null) return toast(BUTTON_OUT_OF_DATE);
  if (listed !== null) {
    // A list's button: bound to the pairing it was made under (a new pairing of the same chat makes it out of date).
    const listAsk = askById(db, Number(listed[1]));
    if (listAsk === undefined || listed[2] !== listStamp(row.pairedAt)) return toast(BUTTON_OUT_OF_DATE);
    if (!listOpenAsks(db).some((a) => a.id === listAsk.id)) return toast("Not sent.", say(chatId, refusalLine(db, listAsk)));
    if (!phoneAsksOn(db, listAsk.taskProject)) return toast("Not sent.", say(chatId, askOffLine(taskLabel(listAsk))));
    const sent = resendAsk(db, chatId, listAsk, now, stalled);
    if (sent.kind === "busy") return toast(SENDING_ALREADY);
    return toast(sendingLine(taskLabel(listAsk)), { replies: [], actions: sent.edit === undefined ? [] : [{ kind: "edit", ...sent.edit }], log: [`Telegram: ask ${askLabel(listAsk)} sent again from the list`] });
  }
  const askId = Number(ok?.[1] ?? kept?.[1] ?? docTap?.[1] ?? choice?.[1] ?? choice?.[5]);
  const ask = askById(db, askId);
  const phoneRow = ask === undefined ? undefined : rowOfAsk(db, ask.id);
  if (ask === undefined || phoneRow === undefined || phoneRow.chatId !== chatId) return toast(BUTTON_OUT_OF_DATE);
  const open = listOpenAsks(db).some((a) => a.id === ask.id);
  if (docTap !== null) {
    // Part 1 comes from a doc's button, with no stamp; part 2 and on from a "More", which carries one. Any other shape is out of date.
    const part = Number(docTap[3]);
    const stamp = docTap[4];
    if (part < 1 || (part === 1) !== (stamp === undefined)) return toast(BUTTON_OUT_OF_DATE);
    // Read only while the ask waits for the developer: not once its row ended (marked or not yet) nor once it left the queue.
    if (!open || phoneRow.ended !== null) return toast("Not shown.", say(chatId, docsClosedLine(taskLabel(ask))));
    // A doc's button on the ask's own message must be on one of its messages (an old copy is out of date).
    // A "More" message is in no row: the paired chat, the row of this chat, the ask still waiting and the doc still the task's are checked instead.
    if (stamp === undefined && (tapped === undefined || !phoneRow.telegramIds.includes(tapped))) return toast(COPY_OUT_OF_DATE, say(chatId, COPY_OUT_OF_DATE));
    let doc;
    try {
      doc = getDoc(db, Number(docTap[2]));
    } catch (err) {
      if (!(err instanceof UnknownDocError)) throw err;
    }
    // A doc of another task (moved, or a project doc, or another task's) is the same as one removed: never read.
    if (doc === undefined || doc.taskId !== ask.taskId) return toast(DOC_REMOVED, say(chatId, DOC_REMOVED));
    const { toast: text, reply } = docPart(ask.id, doc, part, stamp, chatId);
    return toast(text, { replies: [reply], actions: [], log: [] });
  }
  const sentOrNot = (effect: UpdateEffect): UpdateEffect => toast(effect.log.length > 0 ? `Sent to ${taskLabel(ask)}.` : "Not sent.", effect);
  if (ok !== null || choice !== null) {
    // An ask that no longer waits is refused as that, whichever message was tapped (a part sent while the answer committed has no copy).
    if (!open) return toast("Not sent.", say(chatId, refusalLine(db, ask)));
    // The message tapped must be one of this ask's own, else it is an old copy.
    if (tapped === undefined || !phoneRow.telegramIds.includes(tapped)) return toast(COPY_OUT_OF_DATE, say(chatId, COPY_OUT_OF_DATE));
  }
  if (ok !== null) {
    if (ask.kind !== "plan" && ask.kind !== "handback") return toast("Not sent.", say(chatId, `${taskLabel(ask)} ${NOT_APPROVABLE}`));
    return sentOrNot(answer(db, chatId, ask, APPROVED, now, sentLine(ask, false)));
  }
  if (choice !== null) {
    const decisions = ask.decisions;
    const several = decisions.length > 1;
    const staged = stagedOf(phoneRow, ask);
    if (decisions.length === 0) return toast(BUTTON_OUT_OF_DATE);
    if (choice[1] !== undefined) {
      const i = Number(choice[2]);
      const j = Number(choice[3]);
      if (i < 1 || i > decisions.length || j < 1 || j > decisions[i - 1]!.options.length) return toast(BUTTON_OUT_OF_DATE);
      // One decision: its tap answers at once, with the comment added before it.
      if (!several) return sentOrNot(answer(db, chatId, ask, { picks: [j], comment: staged.comment }, now, sentLine(ask, false)));
      // Several: the pick is staged (a tap on the picked option unpicks it, as the page's group allows), and the message shows it.
      // An ask whose parts changed since it was sent could not show it: refused, never staged unseen.
      if (!partsStillMatch(db, phoneRow, ask)) return toast("Not changed.", say(chatId, ASK_CHANGED));
      const unpick = staged.picks[i - 1] === j;
      setStaged(db, phoneRow.id, { picks: staged.picks.map((p, k) => (k === i - 1 ? (unpick ? null : j) : p)), comment: staged.comment });
      return toast(`${unpick ? "Unpicked" : "Picked"} ${i}.${j}.`, { replies: [], actions: [{ kind: "refresh", rowId: phoneRow.id }], log: [] });
    }
    switch (choice[4]) {
      case "ar":
        if (!allRecommend(decisions)) return toast(BUTTON_OUT_OF_DATE);
        return sentOrNot(answer(db, chatId, ask, { picks: "recommended", comment: staged.comment }, now, sentLine(ask, false)));
      case "sd":
        if (!several) return toast(BUTTON_OUT_OF_DATE);
        // The picks and the comment go to the core as they are: its refusal (no option picked, a decision left without a comment) is said, nothing sent, the picks kept.
        return sentOrNot(answer(db, chatId, ask, { picks: staged.picks, comment: staged.comment }, now, sentLine(ask, false)));
      default:
        if (!partsStillMatch(db, phoneRow, ask)) return toast("Not changed.", say(chatId, ASK_CHANGED));
        // Add a comment: a prompt with ForceReply, whose id the daemon records once Telegram answers (-1 meanwhile).
        commentPromptPending(db, phoneRow.id);
        return toast(REPLY_WITH_COMMENT, { replies: [{ chatId, text: commentPrompt(taskLabel(ask), several), forceReply: true, promptFor: phoneRow.id }], actions: [], log: [] });
    }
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
