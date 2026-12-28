// `sameboard phone pair|status|test|remove` (ADR 0017): the CLI's side of the phone. What the
// pairing means is src/core/phone.ts; every call to Telegram is src/daemon/telegram.ts.
// `pair` needs the daemon, the only reader of the code the phone sends; the others do not.
import { createInterface } from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import { sameboardHome, openDatabase } from "./core/index.js";
import {
  chatLabel,
  clockTime,
  codeState,
  CODE_VOIDED,
  forgetPhone,
  NO_DAEMON_FOR_PAIR,
  NO_PHONE_PAIRED,
  NOTHING_SET_UP,
  phonePairing,
  phoneStatusLines,
  recordBot,
  recordTokenRefused,
  REMOVED_TEXT,
  spacedCode,
  startPairing,
  TEST_TEXT,
  TOKEN_PROMPT,
  TOKEN_REFUSED_LOG,
  TOKEN_WRONG,
  wrongCodeLine,
} from "./core/phone.js";
import { openMessagesOf } from "./core/phone-asks.js";
import { settingValue } from "./core/settings.js";
import { readDaemonInfo } from "./daemon/control.js";
import {
  deleteCommands,
  getMe,
  hideToken,
  isTokenShaped,
  readTelegramToken,
  removeButtons,
  removeTelegramToken,
  sendMessage,
  TelegramError,
  writeTelegramToken,
} from "./daemon/telegram.js";

export const PHONE_USAGE = `Usage:
  sameboard phone pair
  sameboard phone status
  sameboard phone test
  sameboard phone remove
`;

/** How long `phone remove` gives Telegram to tell the chat. */
const REMOVE_LIMIT_MS = 5000;
/** How often `phone pair` reads the pairing row while it waits. */
const WAIT_STEP_MS = 1000;

const out = (line: string) => process.stdout.write(`${line}\n`);
const err = (line: string) => process.stderr.write(`${line}\n`);

/** A Telegram error as the commands say it; its message never holds the token (telegram.ts hides it). */
function telegramProblem(e: unknown, token: string): string {
  if (e instanceof TelegramError) {
    if (e.kind === "refused-token") return TOKEN_REFUSED_LOG;
    if (e.kind === "refused-request" || e.kind === "conflict" || e.kind === "slow-down") return `Telegram refused the request: ${e.message}.`;
    return `Telegram could not be reached: ${e.message}.`;
  }
  return `Telegram could not be reached: ${hideToken((e as Error).message, token)}.`;
}

export async function phoneCommand(sub: string, args: string[]): Promise<number> {
  if (args.length > 0) {
    process.stderr.write(PHONE_USAGE);
    return 1;
  }
  const home = sameboardHome();
  if (sub === "pair") {
    // Before anything is asked: only the daemon reads the code the phone sends.
    if (readDaemonInfo(home) === undefined) {
      err(NO_DAEMON_FOR_PAIR);
      return 1;
    }
    // A daemon of an older build cannot run beside this: opening the store then refuses its new step.
    const db = openDatabase();
    try {
      return await pair(db, home);
    } finally {
      db.close();
    }
  }
  const db = openDatabase();
  try {
    if (sub === "status") {
      for (const line of phoneStatusLines(phonePairing(db), readTelegramToken(home) !== undefined, new Date(), settingValue(db, "phone.asks", { level: "user" }).value !== false)) out(line);
      return 0;
    }
    if (sub === "test") return await sendTest(db, home);
    return await remove(db, home);
  } finally {
    db.close();
  }
}

async function pair(db: DatabaseSync, home: string): Promise<number> {
  let token = readTelegramToken(home);
  if (token === undefined) {
    const candidate = (await readSecret(TOKEN_PROMPT)).trim();
    if (candidate === "") {
      err("No token was given: nothing was kept.");
      return 1;
    }
    if (!isTokenShaped(candidate)) {
      err(TOKEN_WRONG);
      return 1;
    }
    let username: string;
    try {
      username = (await getMe(candidate)).username;
    } catch (e) {
      if (e instanceof TelegramError && e.kind === "refused-token") err(TOKEN_WRONG);
      else if (e instanceof TelegramError && e.kind !== "unreachable") err(`Telegram refused the request: ${e.message}. Nothing was kept.`);
      else err(`Telegram could not be reached: ${hideToken((e as Error).message, candidate)}. Nothing was kept.`);
      return 1;
    }
    writeTelegramToken(home, candidate);
    recordBot(db, username);
    token = candidate;
  } else {
    if (phonePairing(db)?.tokenRefusedAt != null) {
      err(TOKEN_REFUSED_LOG);
      return 1;
    }
    try {
      recordBot(db, (await getMe(token)).username);
    } catch (e) {
      if (e instanceof TelegramError && e.kind === "refused-token") recordTokenRefused(db);
      err(telegramProblem(e, token));
      return 1;
    }
  }
  const before = phonePairing(db)!;
  if (before.chatId !== null) out(`Paired with ${chatLabel(before)}; a new code replaces it once sent from a phone.`);
  const { code, expiresAt } = startPairing(db);
  const bot = `@${before.botUsername}`;
  const until = clockTime(expiresAt);
  out(`Bot: ${bot}`);
  out(`Send this code to ${bot} from your phone within 10 minutes:`);
  out("");
  out(`    ${spacedCode(code)}`);
  out("");
  out(`Waiting for it… (Ctrl-C stops waiting; the code stays valid until ${until})`);
  // Ctrl-C leaves the code valid: the daemon still pairs the chat that sends it.
  const onInterrupt = () => {
    out(`\nStopped waiting; the code stays valid until ${until}.`);
    process.exit(130);
  };
  process.once("SIGINT", onInterrupt);
  try {
    let attempts = 0;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
      const row = phonePairing(db);
      if (row === undefined) {
        err("The pairing was removed.");
        return 1;
      }
      if (row.pairedAt !== null && row.pairedAt !== before.pairedAt) {
        out(`Paired with ${chatLabel(row)}. sameboard phone test sends a test message.`);
        return 0;
      }
      const state = codeState(row);
      if (state.kind === "voided") {
        err(CODE_VOIDED);
        return 1;
      }
      if (state.kind === "expired") {
        err(`The code expired unused at ${until}: run sameboard phone pair again.`);
        return 1;
      }
      if (row.code !== code) {
        err("Another sameboard phone pair replaced this code.");
        return 1;
      }
      for (; attempts < row.codeAttempts; attempts++) out(wrongCodeLine(attempts + 1));
      if (readDaemonInfo(home) === undefined) {
        err(`The daemon stopped; the code stays valid until ${until}: start it with sameboard start.`);
        return 1;
      }
    }
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

async function sendTest(db: DatabaseSync, home: string): Promise<number> {
  const token = readTelegramToken(home);
  const row = phonePairing(db);
  if (token === undefined || row === undefined) {
    err(NOTHING_SET_UP);
    return 1;
  }
  if (row.chatId === null) {
    err(NO_PHONE_PAIRED);
    return 1;
  }
  try {
    await sendMessage(token, row.chatId, TEST_TEXT);
  } catch (e) {
    err(telegramProblem(e, token));
    return 1;
  }
  out(`Sent to ${chatLabel(row)}.`);
  return 0;
}

async function remove(db: DatabaseSync, home: string): Promise<number> {
  const token = readTelegramToken(home);
  const row = phonePairing(db);
  if (token === undefined && row === undefined) {
    removeTelegramToken(home); // a file holding no token
    out(NOTHING_SET_UP);
    return 0;
  }
  // Best effort, within 5 seconds in all: the chat is told, the buttons of the asks sent to it removed and its command list deleted, then the token and the pairing are forgotten whatever Telegram says.
  let told: string | undefined;
  if (token !== undefined && row?.chatId != null) {
    const chatId = row.chatId;
    const until = Date.now() + REMOVE_LIMIT_MS;
    const budget = () => ({ limitMs: Math.max(1, until - Date.now()) });
    try {
      await sendMessage(token, chatId, REMOVED_TEXT, budget());
    } catch (e) {
      told = telegramProblem(e, token);
    }
    // After the line, whatever it came to: each call is made only while time is left, and none says anything.
    const calls = [...openMessagesOf(db, chatId).map((m) => () => removeButtons(token, chatId, m.messageId, budget())), () => deleteCommands(token, chatId, budget())];
    for (const make of calls) {
      if (Date.now() >= until) break;
      await make().catch(() => undefined);
    }
  }
  removeTelegramToken(home);
  forgetPhone(db);
  out("The token and the pairing are forgotten.");
  if (told !== undefined) out(`The chat could not be told: ${told}`);
  return 0;
}

/**
 * Asks for a secret on the terminal without echoing it; from a pipe, reads one line.
 * The prompt goes to standard error, so that standard output carries only the command's lines.
 */
async function readSecret(prompt: string): Promise<string> {
  const input = process.stdin;
  process.stderr.write(prompt);
  if (!input.isTTY) {
    const lines = createInterface({ input, terminal: false });
    try {
      for await (const line of lines) return line;
      return "";
    } finally {
      lines.close();
      process.stderr.write("\n");
    }
  }
  return new Promise((resolve) => {
    let text = "";
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.resume();
    const done = (value: string) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener("data", onData);
      process.stderr.write("\n");
      resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(text);
        if (ch === "\u0003") {
          input.setRawMode(false);
          process.stderr.write("\n");
          process.exit(130);
        }
        if (ch === "\u0004") return done(text);
        if (ch === "\u007f" || ch === "\b") text = text.slice(0, -1);
        else text += ch;
      }
    };
    input.on("data", onData);
  });
}
