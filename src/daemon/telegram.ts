// The one place sameboard talks to Telegram (ADR 0017): the Bot API over HTTPS with Node's `fetch`,
// at `https://api.telegram.org`, or `SAMEBOARD_TELEGRAM_API` (tests point it at the fake,
// test/fixtures/fake-telegram.mjs). The daemon polls through `startTelegram`; the CLI checks a
// token, sends the test message and tells the chat at `phone remove` through the same calls.
// The token is in every request's address: nothing here logs an address, a request or an
// error object as it is, and every error text leaving this module has the token replaced.
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { env } from "../core/env.js";
import { askLabel } from "../core/index.js";
import {
  BOT_COMMANDS,
  clearPhoneTrouble,
  handleUpdate,
  phonePairing,
  recordBot,
  recordPhoneTrouble,
  recordTokenRefused,
  TOKEN_ACCEPTED_LOG,
  TOKEN_REFUSED_LOG,
  type PhoneAction,
  type PhoneTrouble,
  type TelegramUpdate,
} from "../core/phone.js";
import { PROMPT_NOT_SENT } from "../core/phone-answers.js";
import {
  askStillOpen,
  forgetPendingPrompt,
  type PhoneButton,
  markEnded,
  nextToSend,
  pendingMarks,
  recordCommentPrompt,
  recordPartSent,
  LIST_NOT_WHOLE,
  refreshOf,
  rowStillAt,
  stagedRows,
} from "../core/phone-asks.js";

const DEFAULT_API = "https://api.telegram.org";
/** What a token is: `123456:ABC-DEF…` (ADR 0017, F13). Anything else is never sent to Telegram. */
const TOKEN = /^\d{1,20}:[A-Za-z0-9_-]{10,200}$/;

/** How long getUpdates waits for an update, in seconds, and the time limit of that call. */
const POLL_TIMEOUT_S = 50;
const POLL_LIMIT_MS = 60_000;
/** The time limit of any other call. */
export const CALL_LIMIT_MS = 10_000;
/** After an error: 5 seconds, doubling up to 5 minutes. */
const RETRY_FIRST_MS = 5000;
const RETRY_MOST_MS = 5 * 60_000;
/** How many times an edit is tried in all, the first included. */
const EDIT_TRIES = 4;
/** How many times an edit waits out a 429's `retry_after` before it counts as a failed try. */
const EDIT_RATE_WAITS = 10;
/** After a 409 (another getUpdates on the same bot, or a webhook). */
const CONFLICT_WAIT_MS = 60_000;
/** How long a 409 or the asks' refusal lasts before the developer is told, and how long without a 409 ends a conflict (task 359). */
const LASTING_MS = 10 * 60_000;
/** The gap between two calls to the paired chat (F9). */
const SEND_GAP_MS = 1000;
/** A last update read older than this is not trusted to skip by id (ADR 0017, F5, Q20). */
const STALE_UPDATE_MS = 6 * 24 * 3600_000;

/** The file of the bot's token, in the home, where a confined agent reads nothing. */
export function telegramTokenPath(home: string): string {
  return join(home, "telegram.token");
}

export function isTokenShaped(text: string): boolean {
  return TOKEN.test(text);
}

/**
 * The bot's token as the home holds it, made owner-only if it was not; undefined when there is
 * no file or it holds no token (junk is never sent to Telegram: nothing is set up).
 */
export function readTelegramToken(home: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(telegramTokenPath(home), "utf8").trim();
  } catch {
    return undefined;
  }
  if (!TOKEN.test(text)) return undefined;
  try {
    chmodSync(telegramTokenPath(home), 0o600);
  } catch {
    // Removed meanwhile (`phone remove`): the token read is still returned, and the next read finds none.
  }
  return text;
}

/** Whether a bot's token is kept in the home, for what says the phone's state: the token itself never leaves this module. */
export function telegramTokenKept(home: string): boolean {
  return readTelegramToken(home) !== undefined;
}

/** Keeps a token Telegram accepted: owner-only, written only if no file is there (a file holding junk is replaced). */
export function writeTelegramToken(home: string, token: string): void {
  if (!TOKEN.test(token)) throw new Error("not a bot token");
  rmSync(telegramTokenPath(home), { force: true });
  writeFileSync(telegramTokenPath(home), token + "\n", { mode: 0o600, flag: "wx" });
}

export function removeTelegramToken(home: string): void {
  rmSync(telegramTokenPath(home), { force: true });
}

/** The Bot API's address: SAMEBOARD_TELEGRAM_API, else Telegram's. */
export function telegramApi(): string {
  return (env("TELEGRAM_API") || DEFAULT_API).replace(/\/+$/, "");
}

/** `text` with every occurrence of the token replaced by `<token>`. */
export function hideToken(text: string, token: string): string {
  return token === "" ? text : text.split(token).join("<token>");
}

/** What went wrong with a call, as the loop and the commands act on it. */
export type TelegramErrorKind = "unreachable" | "refused-token" | "conflict" | "slow-down" | "refused-request";

export class TelegramError extends Error {
  constructor(
    readonly kind: TelegramErrorKind,
    message: string,
    /** Seconds to wait, for "slow-down". */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "TelegramError";
  }
}

interface CallOptions {
  limitMs?: number;
  signal?: AbortSignal;
}

/** Calls one method; the answer's `result`, or a TelegramError whose message never holds the token. */
async function call<T>(token: string, method: string, params: Record<string, unknown>, options: CallOptions = {}): Promise<T> {
  const fail = (kind: TelegramErrorKind, message: string, retryAfter?: number) => new TelegramError(kind, hideToken(message, token), retryAfter);
  if (!TOKEN.test(token)) throw fail("refused-token", "not a bot token");
  const limitMs = options.limitMs ?? CALL_LIMIT_MS;
  const limit = AbortSignal.timeout(limitMs);
  const signal = options.signal === undefined ? limit : AbortSignal.any([limit, options.signal]);
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${telegramApi()}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal,
    });
    body = await response.json().catch(() => undefined);
  } catch (err) {
    if (options.signal?.aborted) throw fail("unreachable", "stopped");
    if (limit.aborted) throw fail("unreachable", `no answer within ${Math.round(limitMs / 1000)} seconds`);
    const cause = (err as { cause?: { code?: unknown; message?: unknown } }).cause;
    const reason = typeof cause?.code === "string" ? cause.code : typeof cause?.message === "string" ? cause.message : (err as Error).message;
    throw fail("unreachable", String(reason));
  }
  const answer = (typeof body === "object" && body !== null ? body : {}) as { ok?: unknown; result?: unknown; description?: unknown; parameters?: { retry_after?: unknown } };
  if (response.ok && answer.ok === true) return answer.result as T;
  const description = typeof answer.description === "string" ? answer.description : `HTTP ${response.status}`;
  const status = response.status;
  // Only Telegram's own answer (its JSON, `ok` false) refuses a token: a 401 or 404 of anything between (a proxy, a captive portal) is an outage.
  if ((status === 401 || status === 404) && answer.ok === false) throw fail("refused-token", description);
  if (status === 401 || status === 404) throw fail("unreachable", `HTTP ${status}, not an answer of Telegram`);
  if (status === 409) throw fail("conflict", description);
  if (status === 429) {
    const after = Number(answer.parameters?.retry_after);
    throw fail("slow-down", description, Number.isFinite(after) && after > 0 ? after : 5);
  }
  if (status >= 500) throw fail("unreachable", `Telegram answered ${status}`);
  throw fail("refused-request", description);
}

/** The bot itself: Telegram's check of a token. */
export async function getMe(token: string, options?: CallOptions): Promise<{ username: string; firstName: string }> {
  const me = await call<{ username?: unknown; first_name?: unknown }>(token, "getMe", {}, options);
  return { username: String(me.username ?? ""), firstName: String(me.first_name ?? "") };
}

export async function getUpdates(token: string, offset: number | undefined, options?: CallOptions & { timeoutS?: number }): Promise<TelegramUpdate[]> {
  const timeoutS = options?.timeoutS ?? POLL_TIMEOUT_S;
  const params: Record<string, unknown> = { timeout: timeoutS, allowed_updates: ["message", "callback_query"] };
  if (offset !== undefined) params.offset = offset;
  const updates = await call<unknown>(token, "getUpdates", params, { limitMs: options?.limitMs ?? POLL_LIMIT_MS, signal: options?.signal });
  return Array.isArray(updates) ? (updates as TelegramUpdate[]) : [];
}

const inlineKeyboard = (buttons: PhoneButton[][]) => ({ inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) });

/**
 * Sends a message and returns Telegram's id for it; `html` sends it with parse mode HTML (every
 * text not sameboard's own escaped by the core); `forceReply` makes the phone open a reply to it (F14).
 */
export async function sendMessage(
  token: string,
  chatId: number,
  text: string,
  options?: CallOptions & { html?: boolean; buttons?: PhoneButton[][]; forceReply?: boolean },
): Promise<number> {
  const params: Record<string, unknown> = { chat_id: chatId, text };
  if (options?.html) params.parse_mode = "HTML";
  if (options?.buttons !== undefined) params.reply_markup = inlineKeyboard(options.buttons);
  else if (options?.forceReply) params.reply_markup = { force_reply: true };
  const sent = await call<{ message_id?: unknown }>(token, "sendMessage", params, options);
  return Number(sent?.message_id);
}

/** Answers a tap on an inline button, with a toast: Telegram shows it for a moment and stops the button's spinner. */
export async function answerCallbackQuery(token: string, callbackQueryId: string, text: string, options?: CallOptions): Promise<void> {
  await call(token, "answerCallbackQuery", { callback_query_id: callbackQueryId, text }, options);
}

/** Replaces a message's text (HTML) and its inline buttons: those given, else none (they go). */
export async function editMessageText(token: string, chatId: number, messageId: number, text: string, options?: CallOptions & { buttons?: PhoneButton[][] }): Promise<void> {
  const params: Record<string, unknown> = { chat_id: chatId, message_id: messageId, text, parse_mode: "HTML" };
  if (options?.buttons !== undefined) params.reply_markup = inlineKeyboard(options.buttons);
  await call(token, "editMessageText", params, options);
}

/** Removes a message's inline buttons and nothing else. */
export async function removeButtons(token: string, chatId: number, messageId: number, options?: CallOptions): Promise<void> {
  await call(token, "editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }, options);
}

/** The bot's command list for one chat alone (BotCommandScopeChat, F17). */
export async function setCommands(token: string, chatId: number, options?: CallOptions): Promise<void> {
  await call(token, "setMyCommands", { commands: BOT_COMMANDS, scope: { type: "chat", chat_id: chatId } }, options);
}

export async function deleteCommands(token: string, chatId: number, options?: CallOptions): Promise<void> {
  await call(token, "deleteMyCommands", { scope: { type: "chat", chat_id: chatId } }, options);
}

/** Whether an error of an edit means the message cannot be edited (gone, or already as wanted): said once, not retried. */
const isSettled = (err: unknown) => err instanceof TelegramError && err.kind === "refused-request";

/**
 * Telegram's refusal of an edit that changes nothing: the message already shows what was wanted,
 * so it is done, never tried again. Matched by its description (not verified against the real
 * Telegram, ADR 0017 F12; the fake answers as Telegram is documented to).
 */
/** A refusal that can be the keyboard's: any refused request but the ones known not to be (a message not modified). */
const mayBeKeyboard = (err: unknown) => isSettled(err) && !isNotModified(err);
const isNotModified = (err: unknown) => err instanceof TelegramError && err.kind === "refused-request" && /message is not modified/i.test(err.message);

export interface TelegramLoopOptions {
  /** The store the loop writes through. */
  db: DatabaseSync;
  /** A connection of its own, used only to watch the store (`PRAGMA data_version` moves only for commits made through another connection). */
  watch: DatabaseSync;
  home: string;
  /** The daemon's log. */
  say: (line: string) => void;
  /** Milliseconds between checks of the store. Default 1000. */
  watchMs?: number;
  /** The first wait after an error; tests shorten it. Default 5000. */
  retryMs?: number;
  /** getUpdates' timeout in seconds; tests shorten it. Default 50. */
  pollTimeoutS?: number;
  /** Milliseconds between two calls to the paired chat by the sender (Telegram: at most one message a second, F9); tests shorten it. Default 1000. */
  sendGapMs?: number;
  /**
   * Told once when the token is judged refused (`stopped`), and once when Telegram accepts it again (`working`) (task 355);
   * once when 409s have lasted (`conflict`) and when they ended (`conflict-ended`), and once when the asks sent to the
   * paired chat have been refused for a lasting while (`sends-refused`) and when one is accepted again (`sends-accepted`) (task 359).
   * The daemon notifies the event `phone`.
   */
  onPhoneState?: (state: PhoneState) => void;
}

/** What `onPhoneState` is told. */
export type PhoneState = "stopped" | "working" | "conflict" | "conflict-ended" | "sends-refused" | "sends-accepted";

export interface TelegramLoop {
  /** Tells the sender the store has new work (an ask was chosen for the phone). */
  kick(): void;
  close(): Promise<void>;
}

/** A wait that one call of `wake` ends early. */
function waiter(): { pause(ms: number): Promise<void>; wake(): void } {
  let wake: () => void = () => {};
  return {
    pause: (ms) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(done, ms);
        function done() {
          clearTimeout(t);
          wake = () => {};
          resolve();
        }
        wake = done;
      }),
    wake: () => wake(),
  };
}

/**
 * The daemon's loops, both started with a token and stopped without one: the poll (`getUpdates`,
 * every update acted on through the core's `handleUpdate`, its replies and calls sent after the
 * commit) and the sender (the outbox of asks: it registers the command list, marks the asks that
 * stopped waiting for the developer, and sends the asks chosen for the phone, each part recorded as
 * Telegram answers it). The sender never waits behind the poll. Each time the store changes the
 * token file is read again; when it is gone or holds another token, the calls in flight are
 * aborted, so `phone remove` stops every call within about a second. With no token file nothing
 * is called. `close` waits for a send in flight, so an ask is not sent twice by a stop.
 */
export function startTelegram(options: TelegramLoopOptions): TelegramLoop {
  const { db, watch, home, say } = options;
  const retryFirst = options.retryMs ?? RETRY_FIRST_MS;
  const retryMost = Math.max(retryFirst, RETRY_MOST_MS * (retryFirst / RETRY_FIRST_MS));
  const gapMs = options.sendGapMs ?? SEND_GAP_MS;
  const lasting = LASTING_MS * (retryFirst / RETRY_FIRST_MS);
  let closed = false;
  let token = readTelegramToken(home);
  // A token recorded as refused is not polled again until the file holds another one.
  let refused: string | undefined = token !== undefined && phonePairing(db)?.tokenRefusedAt != null ? token : undefined;
  let inFlight: AbortController | undefined;
  // Rows Telegram refused, left alone by the sender until `until`; the poller reads it to start a stalled copy over at a tap on the `/asks` list.
  const refusedRows = new Map<number, { until: number; chosenAt: string }>();
  // The sender's calls in flight: `sending` (the command list, a mark) is aborted at a stop; `asking` (an ask's message) is waited for.
  let sending: AbortController | undefined;
  let asking: AbortController | undefined;
  // A comment prompt left unrecorded by the last run (`-1`) does not outlive it: its reply is then refused, never staged elsewhere.
  try {
    forgetPendingPrompt(db);
  } catch {
    // a busy store: the next start forgets it
  }
  // The rows whose message may not show what is staged: all of them at the sender's start (an edit lost by a
  // stop), and any whose refresh failed for good; refreshed by the sender once Telegram answers.
  const staleRows = new Set<number>();
  let staleLoadedFor: string | undefined;
  const pollWait = waiter();
  const sendWait = waiter();
  // Waits that must last (the gap between messages, Telegram's `retry_after`, a back-off): ended only by a stop or a change of token, never by `kick`.
  const holdWait = waiter();
  // Said once per outage, by whichever loop meets it first.
  let outage = false;
  // The sender has work to look at: set by a change of the store and by `kick`.
  let dirty = true;
  const kick = () => {
    dirty = true;
    sendWait.wake();
  };

  const version = () => (watch.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  let last = version();
  const timer = setInterval(() => {
    let now: number;
    try {
      now = version();
    } catch {
      return; // busy or closing: look again next time
    }
    if (now === last) return;
    last = now;
    kick();
    let read: string | undefined;
    try {
      read = readTelegramToken(home);
    } catch {
      return; // the file changing under the read: look again at the next change
    }
    if (read !== token) {
      token = read;
      // A refusal holds for the token refused only: `phone remove` clears it, and a token kept again is polled.
      if (read !== refused) refused = undefined;
      inFlight?.abort();
      sending?.abort();
      asking?.abort();
      pollWait.wake();
      holdWait.wake();
      sendWait.wake();
      redoWait.wake();
    }
  }, options.watchMs ?? 1000);

  /** Judged refused only when getMe is refused too (ADR 0017, "Receiving"; the codes not verified, F12). */
  const refusedByTelegram = async (t: string): Promise<boolean> => {
    const again = await getMe(t).then(
      () => undefined,
      (err: unknown) => (err instanceof TelegramError ? err : undefined),
    );
    if (again?.kind !== "refused-token") return false;
    if (refused !== t) say(TOKEN_REFUSED_LOG);
    refused = t;
    if (recordTokenRefused(db)) options.onPhoneState?.("stopped");
    return true;
  };

  /** A lasting trouble recorded, or one ended cleared, in the store; told only when the store changed, so once per episode, across restarts too. */
  const troubleChanged = (trouble: PhoneTrouble, since: Date | undefined, state: PhoneState): void => {
    let changed: boolean;
    try {
      changed = since === undefined ? clearPhoneTrouble(db, trouble) : recordPhoneTrouble(db, trouble, since);
    } catch {
      return; // a busy store: tried again at the next 409, refusal or success
    }
    if (changed) options.onPhoneState?.(state);
  };

  /** A refused token checked again (task 355): accepted by getMe, the refusal is lifted and both loops go on; refused or unreachable, nothing changes and nothing is said. */
  const acceptedAgain = async (t: string): Promise<boolean> => {
    let username: string;
    try {
      username = (await getMe(t)).username;
    } catch {
      return false;
    }
    if (closed || token !== t) return false;
    refused = undefined;
    recordBot(db, username); // clears token_refused_at
    say(TOKEN_ACCEPTED_LOG);
    options.onPhoneState?.("working");
    kick();
    return true;
  };

  /** The calls an update led to besides its replies; best effort, each said once if it fails. */
  // An edit that Telegram refused or could not be reached for is tried again, paced, a few times: the
  // mark of an answer from the phone has no other copy (a crash leaves the Approve button, whose tap is refused).
  const redo: { token: string; action: Extract<PhoneAction, { kind: "edit" | "unbutton" | "refresh" }>; tries: number; waits: number; waitMs?: number }[] = [];
  // Every edit, one at a time (the updates' actions, their retries, the sender's marks with their
  // record): a refresh built from the store before a mark lands before it, and one built after it
  // finds the row ended and is not made, so a late edit never brings buttons back.
  let editChain: Promise<unknown> = Promise.resolve();
  const oneEditAtATime = <T>(f: () => Promise<T>): Promise<T> => {
    const run = editChain.then(f);
    editChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  let redoing = false;
  let redoRun: Promise<void> = Promise.resolve();
  const redoWait = waiter();
  const redoEdits = async (): Promise<void> => {
    if (redoing) return;
    redoing = true;
    try {
      while (redo.length > 0 && !closed) {
        const head = redo[0]!;
        await redoWait.pause(head.waitMs ?? retryFirst);
        const item = redo.shift()!;
        item.waitMs = undefined;
        if (closed || token !== item.token) continue;
        try {
          await doAction(item.token, item.action);
        } catch (err) {
          if (err instanceof TelegramError && err.kind === "slow-down" && item.waits++ < EDIT_RATE_WAITS) {
            // Telegram said how long to wait: it is waited, and the try is not used.
            item.waitMs = (err.retryAfter ?? 5) * 1000 * (retryFirst / RETRY_FIRST_MS);
            redo.unshift(item);
          } else if (++item.tries < EDIT_TRIES) redo.push(item);
          else {
            say(`Telegram: a message could not be edited (${hideToken((err as Error).message, item.token)})`);
            // Shown again by the sender from the store once Telegram answers, so the message shows what Send would send.
            if (item.action.kind === "refresh") {
              staleRows.add(item.action.rowId);
              kick();
            }
          }
        }
      }
    } finally {
      redoing = false;
    }
  };
  const doAction = async (t: string, action: PhoneAction): Promise<void> => {
    if (action.kind === "no-commands") return deleteCommands(t, action.chatId);
    await oneEditAtATime(async () => {
      try {
        if (action.kind === "edit") await editMessageText(t, action.chatId, action.messageId, action.text, { buttons: action.buttons });
        else if (action.kind === "unbutton") await removeButtons(t, action.chatId, action.messageId);
        else {
          // Built now, from the store: the row ended or the ask answered meanwhile, there is nothing to show.
          const edit = refreshOf(db, action.rowId);
          if (edit !== undefined) {
            try {
              await editMessageText(t, edit.chatId, edit.messageId, edit.text, { buttons: edit.buttons });
            } catch (err) {
              // The keyboard with the doc buttons refused: once more without them, saying so. Refused too, it was not the keyboard.
              if (!mayBeKeyboard(err) || edit.fallback === undefined) throw err;
              await editMessageText(t, edit.chatId, edit.messageId, edit.fallback.text, { buttons: edit.fallback.buttons });
            }
          }
        }
      } catch (err) {
        if (!isNotModified(err)) throw err;
      }
    });
  };
  const runActions = async (t: string, actions: PhoneAction[]): Promise<void> => {
    for (const action of actions) {
      if (readTelegramToken(home) !== t) return;
      try {
        await doAction(t, action);
      } catch (err) {
        if (action.kind !== "no-commands") {
          // A newer refresh of a row replaces an older one waiting: both would build the same edit from the store.
          if (action.kind === "refresh") {
            for (let i = redo.length - 1; i >= 0; i--) {
              const queued = redo[i]!.action;
              if (queued.kind === "refresh" && queued.rowId === action.rowId) redo.splice(i, 1);
            }
          }
          redo.push({ token: t, action, tries: 1, waits: 0, waitMs: err instanceof TelegramError && err.kind === "slow-down" ? (err.retryAfter ?? 5) * 1000 * (retryFirst / RETRY_FIRST_MS) : undefined });
          if (!redoing) redoRun = redoEdits();
        } else say(`Telegram: a call could not be made (${hideToken((err as Error).message, t)})`);
      }
    }
  };

  const loop = (async () => {
    let offset: number | undefined;
    let offsetFor: string | undefined;
    let retry = retryFirst;
    let conflict = false;
    // The conflict's episode (task 359): since its first 409, and the last one. It ends only after `lasting` without a 409,
    // so two pollers taking turns (each 409 followed by successes) stay one episode. One recorded before a restart goes on.
    let conflictSince: number | undefined;
    let lastConflict = 0;
    try {
      const stored = phonePairing(db)?.conflictSince;
      if (stored != null) {
        conflictSince = Date.parse(stored);
        lastConflict = Date.now();
      }
    } catch {
      // a busy store: the episode starts again at the next 409
    }
    let refusedRequest = false;
    while (!closed) {
      const t = token;
      if (t === undefined) {
        await pollWait.pause(3600_000);
        continue;
      }
      if (t === refused) {
        // A refusal may not be Telegram's last word (its codes not verified, F12): checked again at the longest back-off.
        await pollWait.pause(retryMost);
        if (!closed && token === t && refused === t) await acceptedAgain(t);
        continue;
      }
      // At every poll: with the last update read over 6 days old (or none yet), the next ids may be
      // random and lower (F5), so the call has no offset (F18) and no id is skipped (Q20). Otherwise
      // the offset this loop reached, else the store's.
      if (offsetFor !== t) {
        offsetFor = t;
        offset = undefined;
      }
      let row: ReturnType<typeof phonePairing>;
      try {
        row = phonePairing(db);
      } catch (err) {
        // A busy store must not end the loop.
        say(`Telegram: the store could not be read (${hideToken((err as Error).message, t)}); retrying.`);
        await pollWait.pause(retry);
        retry = Math.min(retry * 2, retryMost);
        continue;
      }
      const stale = row !== undefined && (row.lastUpdateAt === null || Date.now() - Date.parse(row.lastUpdateAt) > STALE_UPDATE_MS);
      if (stale) offset = undefined;
      const trustId = !stale;
      const from = stale ? undefined : (offset ?? (row?.lastUpdateId != null ? row.lastUpdateId + 1 : undefined));
      inFlight = new AbortController();
      try {
        const updates = await getUpdates(t, from, { signal: inFlight.signal, timeoutS: options.pollTimeoutS });
        if (outage) say("Telegram: reachable again.");
        outage = conflict = refusedRequest = false;
        retry = retryFirst;
        if (conflictSince !== undefined && Date.now() - lastConflict >= lasting) {
          conflictSince = undefined;
          troubleChanged("conflict", undefined, "conflict-ended");
        }
        for (const update of updates) {
          if (closed || token !== t) break;
          const effect = handleUpdate(db, update, new Date(), trustId, (row) => {
            const refused = refusedRows.get(row.id);
            return refused !== undefined && refused.chosenAt === row.chosenAt && refused.until > Date.now();
          });
          offset = Math.max(offset ?? from ?? 0, update.update_id + 1);
          for (const line of effect.log) say(line);
          // A tap's toast first, at once (it stops the button's spinner).
          if (effect.toast !== undefined && readTelegramToken(home) === t) {
            await answerCallbackQuery(t, effect.toast.id, effect.toast.text).catch((err: Error) => say(`Telegram: a tap could not be answered (${hideToken(err.message, t)})`));
          }
          let listBroken: number | undefined;
          for (const reply of effect.replies) {
            // Never after `phone remove`, nor with a token that is no longer the one kept.
            if (readTelegramToken(home) !== t) {
              if (reply.promptFor !== undefined) forgetPendingPrompt(db, reply.promptFor);
              continue;
            }
            const sent = await sendMessage(t, reply.chatId, reply.text, { html: reply.html, buttons: reply.buttons, forceReply: reply.forceReply }).catch((err: Error) => {
              say(`Telegram: a reply could not be sent (${hideToken(err.message, t)})`);
              if (reply.list === true) listBroken = reply.chatId;
              return undefined;
            });
            if (reply.promptFor === undefined) continue;
            // A comment prompt's id is recorded before the next update is read, so a reply to it is found by its id.
            if (sent !== undefined) recordCommentPrompt(db, reply.promptFor, sent);
            else {
              // The toast said to reply: the chat is told the prompt did not come, and the placeholder goes.
              forgetPendingPrompt(db, reply.promptFor);
              await sendMessage(t, reply.chatId, PROMPT_NOT_SENT).catch(() => undefined);
            }
          }
          // A message of the list that did not arrive: the chat is told the list is not whole (never silently shorter).
          if (listBroken !== undefined && readTelegramToken(home) === t) {
            await sendMessage(t, listBroken, LIST_NOT_WHOLE).catch((err: Error) => say(`Telegram: a reply could not be sent (${hideToken(err.message, t)})`));
          }
          await runActions(t, effect.actions);
        }
      } catch (err) {
        if (closed || token !== t) continue;
        let e = err instanceof TelegramError ? err : new TelegramError("unreachable", hideToken(String((err as Error).message), t));
        if (e.kind === "refused-token") {
          if (await refusedByTelegram(t)) continue;
          e = new TelegramError("refused-request", e.message);
        }
        if (e.kind === "slow-down") {
          await pollWait.pause((e.retryAfter ?? 5) * 1000 * (retryFirst / RETRY_FIRST_MS));
          continue;
        }
        if (e.kind === "conflict") {
          if (!conflict) say("Telegram: another program reads this bot's updates (409); retrying each minute.");
          conflict = true;
          const now = Date.now();
          conflictSince ??= now;
          lastConflict = now;
          if (now - conflictSince >= lasting) troubleChanged("conflict", new Date(conflictSince), "conflict");
          await pollWait.pause(CONFLICT_WAIT_MS * (retryFirst / RETRY_FIRST_MS));
          continue;
        }
        if (e.kind === "refused-request") {
          if (!refusedRequest) say(`Telegram: a request was refused (${e.message}); retrying.`);
          refusedRequest = true;
        } else if (!outage) {
          say(`Telegram: unreachable (${e.message}); retrying.`);
          outage = true;
        }
        await pollWait.pause(retry);
        retry = Math.min(retry * 2, retryMost);
      } finally {
        inFlight = undefined;
      }
    }
  })();

  // The sender: one call at a time to the paired chat, at least `gapMs` apart.
  const sender = (async () => {
    let retry = retryFirst;
    let lastCall = 0;
    let commandsFor: string | undefined;
    // The refusals said already, once per row and `chosenAt` (`refusedRows`, above, holds the rows left alone for the longest back-off, then tried again; a tap on the `/asks` list starts a row over with a new `chosenAt`, which ends the wait).
    const toldRows = new Set<string>();
    // Since the first refusal of an ask's part to this token and chat with none accepted after it (task 359).
    let sendsRefused: { key: string; since: number } | undefined;
    // After a wait the world may have changed: the loop closed, the token replaced, another chat paired.
    const stillMine = (t: string, chat: number) => !closed && token === t && phonePairing(db)?.chatId === chat;
    const gap = async () => {
      const wait = lastCall + gapMs - Date.now();
      if (wait > 0 && !closed) await holdWait.pause(wait);
      lastCall = Date.now();
    };
    // True when something was done (so the store is looked at again at once).
    const work = async (t: string, chat: number): Promise<boolean> => {
      let did = false;
      const key = `${t}:${chat}`;
      if (commandsFor !== key) {
        await gap();
        if (!stillMine(t, chat)) return did;
        sending = new AbortController();
        // Best effort: a list Telegram refuses (not verified, F17) is said once and never in the way of the asks.
        try {
          await setCommands(t, chat, { signal: sending.signal });
        } catch (err) {
          if (!isSettled(err)) throw err;
          say(`Telegram: the command list was refused (${hideToken((err as Error).message, t)}); the asks are sent without it`);
        }
        commandsFor = key;
      }
      if (staleLoadedFor !== key) {
        staleLoadedFor = key;
        for (const id of stagedRows(db)) staleRows.add(id);
      }
      for (const rowId of [...staleRows]) {
        if (closed || token !== t) return did;
        await gap();
        if (!stillMine(t, chat)) return did;
        try {
          await doAction(t, { kind: "refresh", rowId });
        } catch (err) {
          // A message Telegram will not edit (gone): left as it is; anything else is tried again after the back-off.
          if (!isSettled(err)) throw err;
        }
        staleRows.delete(rowId);
        did = true;
      }
      for (const mark of pendingMarks(db)) {
        if (closed || token !== t) return did;
        await gap();
        if (!stillMine(t, chat) || !rowStillAt(db, mark.rowId, mark.chatId)) return did;
        sending = new AbortController();
        const signal = sending.signal;
        await oneEditAtATime(async () => {
          // Ended meanwhile (answered from the phone, whose own mark is made): not marked twice.
          if (!rowStillAt(db, mark.rowId, mark.chatId)) return;
          try {
            await editMessageText(t, mark.chatId, mark.messageId, mark.text, { signal });
          } catch (err) {
            if (!isSettled(err)) throw err;
          }
          markEnded(db, mark.rowId, mark.reason);
        });
        did = true;
      }
      for (;;) {
        if (closed || token !== t) return did;
        const now = Date.now();
        for (const [id, r] of refusedRows) if (r.until <= now) refusedRows.delete(id);
        const next = nextToSend(db, (row) => refusedRows.get(row.id)?.chosenAt === row.chosenAt);
        if (next === undefined) return did;
        const { row, ask, messages, buttons, fallback } = next;
        for (let i = row.telegramIds.length; i < messages.length; i++) {
          if (closed || token !== t) return did;
          await gap();
          // Checked again after the wait: a stop, a token replaced, another chat paired, the row gone or started over.
          if (!stillMine(t, chat) || !rowStillAt(db, row.id, row.chatId, i)) break;
          // Answered meanwhile: its remaining parts are not sent, the mark says so.
          if (!askStillOpen(db, ask.id)) break;
          asking = new AbortController();
          let id: number;
          try {
            // The last part carries the ask's buttons (its options, or Approve for a plan and a hand-back).
            const lastPart = i === messages.length - 1;
            try {
              id = await sendMessage(t, row.chatId, messages[i]!, { html: true, signal: asking.signal, buttons: lastPart ? buttons : undefined });
            } catch (err) {
              // The keyboard with the doc buttons refused (Telegram's own limit, unverified): once more without them, saying so.
              // Refused again, it was not the keyboard: handled as any refusal, with the ask's other buttons kept.
              if (!lastPart || fallback === undefined || !mayBeKeyboard(err)) throw err;
              id = await sendMessage(t, row.chatId, fallback.text, { html: true, signal: asking.signal, buttons: fallback.buttons });
              say(`Telegram: ask ${askLabel(ask)} was sent without its doc buttons (the keyboard was refused)`);
            }
          } catch (err) {
            if (!isSettled(err)) throw err;
            // Said once for a row (until a tap on the `/asks` list starts it over); tried again after the longest back-off.
            if (refusedRows.get(row.id)?.chosenAt !== row.chosenAt && !toldRows.has(`${row.id}:${row.chosenAt}`)) {
              toldRows.add(`${row.id}:${row.chosenAt}`);
              say(`Telegram: ask ${askLabel(ask)} was refused (${hideToken((err as Error).message, t)}); it is tried again later`);
            }
            refusedRows.set(row.id, { until: Date.now() + retryMost, chosenAt: row.chosenAt });
            const now = Date.now();
            if (sendsRefused?.key !== key) sendsRefused = { key, since: now };
            if (now - sendsRefused.since >= lasting) troubleChanged("sends-refused", new Date(sendsRefused.since), "sends-refused");
            break;
          }
          // Recorded at once: the only window for a second copy is between Telegram's answer and this line.
          // A row gone (a new pairing, `phone remove`) or started again (a tap on the `/asks` list) stops the ask here.
          if (!recordPartSent(db, row.id, i, id, messages.length)) break;
          did = true;
          if (sendsRefused !== undefined || phonePairing(db)?.sendsRefusedSince != null) {
            sendsRefused = undefined;
            troubleChanged("sends-refused", undefined, "sends-accepted");
          }
          if (i === messages.length - 1) say(`Telegram: sent ask ${askLabel(ask)}`);
        }
      }
    };
    while (!closed) {
      const t = token;
      let chat: number | null | undefined;
      try {
        chat = t === undefined ? undefined : phonePairing(db)?.chatId;
      } catch {
        await holdWait.pause(retryFirst); // a busy store must not end the loop
        continue;
      }
      if (t === undefined || t === refused || chat == null) {
        dirty = false;
        if (closed) break;
        await sendWait.pause(3600_000);
        continue;
      }
      dirty = false;
      try {
        const did = await work(t, chat);
        if (outage) {
          outage = false;
          say("Telegram: reachable again.");
        }
        retry = retryFirst;
        if (did || dirty) continue;
        if (closed) break; // a wake-up made while the sender was busy is not kept
        // A row Telegram refused is tried again when its time comes; otherwise the sender waits for the store to change.
        await sendWait.pause(refusedRows.size > 0 ? Math.max(50, Math.min(...[...refusedRows.values()].map((r) => r.until)) - Date.now()) : 3600_000);
      } catch (err) {
        if (closed || token !== t) continue;
        const e = err instanceof TelegramError ? err : new TelegramError("unreachable", hideToken(String((err as Error).message), t));
        if (e.kind === "refused-token" && (await refusedByTelegram(t))) continue;
        if (e.kind === "slow-down") {
          await holdWait.pause((e.retryAfter ?? 5) * 1000 * (retryFirst / RETRY_FIRST_MS));
          continue;
        }
        if (e.kind === "unreachable" && !outage) {
          say(`Telegram: unreachable (${e.message}); retrying.`);
          outage = true;
        } else if (e.kind !== "unreachable") {
          say(`Telegram: a request was refused (${e.message}); retrying.`);
        }
        await holdWait.pause(retry);
        retry = Math.min(retry * 2, retryMost);
      }
    }
  })();

  return {
    kick,
    async close() {
      closed = true;
      clearInterval(timer);
      inFlight?.abort();
      sending?.abort();
      pollWait.wake();
      holdWait.wake();
      sendWait.wake();
      redoWait.wake();
      await Promise.all([loop, sender, redoRun]);
    },
  };
}
