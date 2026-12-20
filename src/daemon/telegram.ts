// The one place attn talks to Telegram (ADR 0017): the Bot API over HTTPS with Node's `fetch`,
// at `https://api.telegram.org`, or `ATTN_TELEGRAM_API` (tests point it at the fake,
// test/fixtures/fake-telegram.mjs). The daemon polls through `startTelegram`; the CLI checks a
// token, sends the test message and tells the chat at `phone remove` through the same calls.
// The token is in every request's address: nothing here logs an address, a request or an
// error object as it is, and every error text leaving this module has the token replaced.
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { env } from "../core/env.js";
import { handleUpdate, phonePairing, recordTokenRefused, TOKEN_REFUSED_LOG, type TelegramUpdate } from "../core/phone.js";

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
/** After a 409 (another getUpdates on the same bot, or a webhook). */
const CONFLICT_WAIT_MS = 60_000;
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

/** Keeps a token Telegram accepted: owner-only, written only if no file is there (a file holding junk is replaced). */
export function writeTelegramToken(home: string, token: string): void {
  if (!TOKEN.test(token)) throw new Error("not a bot token");
  rmSync(telegramTokenPath(home), { force: true });
  writeFileSync(telegramTokenPath(home), token + "\n", { mode: 0o600, flag: "wx" });
}

export function removeTelegramToken(home: string): void {
  rmSync(telegramTokenPath(home), { force: true });
}

/** The Bot API's address: ATTN_TELEGRAM_API, else Telegram's. */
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
  if (status === 401 || status === 404) throw fail("refused-token", description);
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

export async function sendMessage(token: string, chatId: number, text: string, options?: CallOptions): Promise<void> {
  await call(token, "sendMessage", { chat_id: chatId, text }, options);
}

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
}

export interface TelegramLoop {
  close(): Promise<void>;
}

/**
 * The daemon's loop: polls getUpdates while a token is kept and was not refused, acts on each
 * update through the core (`handleUpdate`), and sends its replies after the commit. Each time
 * the store changes it reads the token file again; when it is gone or holds another token, the
 * poll in flight is aborted, so `phone remove` stops every call within about a second. With
 * no token file it makes no call at all.
 */
export function startTelegram(options: TelegramLoopOptions): TelegramLoop {
  const { db, watch, home, say } = options;
  const retryFirst = options.retryMs ?? RETRY_FIRST_MS;
  const retryMost = Math.max(retryFirst, RETRY_MOST_MS * (retryFirst / RETRY_FIRST_MS));
  let closed = false;
  let token = readTelegramToken(home);
  // A token recorded as refused is not polled again until the file holds another one.
  let refused: string | undefined = token !== undefined && phonePairing(db)?.tokenRefusedAt != null ? token : undefined;
  let inFlight: AbortController | undefined;
  let wake: () => void = () => {};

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
      wake();
    }
  }, options.watchMs ?? 1000);

  // Waits `ms`, or until the token changes or the loop closes.
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        wake = () => {};
        resolve();
      }
      wake = done;
    });

  const loop = (async () => {
    let offset: number | undefined;
    let offsetFor: string | undefined;
    let retry = retryFirst;
    let outage = false;
    let conflict = false;
    let refusedRequest = false;
    while (!closed) {
      const t = token;
      if (t === undefined || t === refused) {
        await pause(3600_000);
        continue;
      }
      // At every poll: with the last update read over 6 days old (or none yet), the next ids may be
      // random and lower (F5), so the call has no offset (F18) and no id is skipped (Q20). Otherwise
      // the offset this loop reached, else the store's.
      if (offsetFor !== t) {
        offsetFor = t;
        offset = undefined;
      }
      const row = phonePairing(db);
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
        for (const update of updates) {
          if (closed || token !== t) break;
          const effect = handleUpdate(db, update, new Date(), trustId);
          offset = Math.max(offset ?? from ?? 0, update.update_id + 1);
          for (const line of effect.log) say(line);
          for (const reply of effect.replies) {
            // Never after `phone remove`, nor with a token that is no longer the one kept.
            if (readTelegramToken(home) !== t) break;
            await sendMessage(t, reply.chatId, reply.text).catch((err: Error) => say(`Telegram: a reply could not be sent (${hideToken(err.message, t)})`));
          }
        }
      } catch (err) {
        if (closed || token !== t) continue;
        let e = err instanceof TelegramError ? err : new TelegramError("unreachable", hideToken(String((err as Error).message), t));
        if (e.kind === "refused-token") {
          // Judged refused only when getMe is refused too (ADR 0017, "Receiving"; the codes not verified, F12).
          const again = await getMe(t).then(
            () => undefined,
            (err2: unknown) => (err2 instanceof TelegramError ? err2 : undefined),
          );
          if (again?.kind === "refused-token") {
            refused = t;
            recordTokenRefused(db);
            say(TOKEN_REFUSED_LOG);
            continue;
          }
          e = new TelegramError("refused-request", e.message);
        }
        if (e.kind === "slow-down") {
          await pause((e.retryAfter ?? 5) * 1000 * (retryFirst / RETRY_FIRST_MS));
          continue;
        }
        if (e.kind === "conflict") {
          if (!conflict) say("Telegram: another program reads this bot's updates (409); retrying each minute.");
          conflict = true;
          await pause(CONFLICT_WAIT_MS * (retryFirst / RETRY_FIRST_MS));
          continue;
        }
        if (e.kind === "refused-request") {
          if (!refusedRequest) say(`Telegram: a request was refused (${e.message}); retrying.`);
          refusedRequest = true;
        } else if (!outage) {
          say(`Telegram: unreachable (${e.message}); retrying.`);
          outage = true;
        }
        await pause(retry);
        retry = Math.min(retry * 2, retryMost);
      } finally {
        inFlight = undefined;
      }
    }
  })();

  return {
    async close() {
      closed = true;
      clearInterval(timer);
      inFlight?.abort();
      wake();
      await loop;
    },
  };
}
