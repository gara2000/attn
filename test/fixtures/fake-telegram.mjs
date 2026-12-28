// A stand-in for Telegram's Bot API in tests (ADR 0017), as fake-gh.mjs is for `gh`: a local HTTP
// server, reached through SAMEBOARD_TELEGRAM_API, answering under /bot<token>/ the methods sameboard calls
// (getMe, getUpdates, sendMessage, editMessageText, editMessageReplyMarkup, answerCallbackQuery, setMyCommands,
// deleteMyCommands; later slices add theirs). It follows the design
// where Telegram's behaviour is not verified (doc 308, F12): an unknown or revoked token gets 401.
//
//   const fake = await startFakeTelegram({ tokens: { [TOKEN]: "sameboard_test_bot" } });
//   fake.url                     the address to give SAMEBOARD_TELEGRAM_API
//   fake.push(message)           queues an update (its update_id is given), as a phone sending it
//   fake.sent                    every sendMessage accepted: { token, chat_id, text }
//   fake.messages                the same with each one's message_id, parse_mode and reply_markup
//   fake.callbackAnswers         every answerCallbackQuery accepted: { token, callback_query_id, text }
//   fake.tap(message, data, chat) queues a callback query: a tap on `message` (a message_id) of `chat` (default: the one sent to), carrying `data`
//                                (a query id is made; `extra` fields of the callback query as a 4th argument)
//   fake.edits                   every editMessageText / editMessageReplyMarkup accepted: { token, chat_id, message_id, text?, markup }
//                                (an edit that changes neither the text nor the buttons is refused, 400 "message is not modified", as Telegram does)
//   fake.current(message_id)     what a message shows now, after its edits: { text, keyboard } (keyboard: the inline_keyboard rows, [] for none)
//   fake.commands                the command lists by chat id (setMyCommands with a chat scope); deleteMyCommands removes one
//   fake.loseNextAnswer()        the next sendMessage is accepted and recorded but never answered (the connection is cut):
//                                the window between Telegram's answer and the daemon's record
//   fake.delayNextAnswer(ms)     the next sendMessage is accepted and recorded at once but answered after `ms`
//   fake.delayNextEdit(ms)       the next editMessageText / editMessageReplyMarkup is accepted and recorded at once but answered after `ms`
//   fake.holdSend(n)             the n-th sendMessage accepted (counting from 1) is recorded but answered only when fake.release() is called
//   fake.refuseMethod(name, status?, retryAfter?)  that method alone answers 400 (or `status`, with `retry_after` when given) from now on; fake.allowMethod(name) undoes it
//   fake.maxButtons = n          a keyboard of more than n buttons is refused, 400 (a stand-in for a limit on a large keyboard, unverified; undefined: none)
//   fake.sendTimes               the time (ms) of each sendMessage accepted, for the spacing
//   fake.requests                every request: { token, method, params }
//   fake.revoke(token)           the token is refused from now on (401), as BotFather's /revoke
//   fake.accept(token, username) the token is accepted (again)
//   startFakeTelegram({ firstUpdateId })  the first update's id (default 1000)
//   fake.mode = "429" | "409" | "silent" | "500" | "html401" | undefined
//                                the next calls answer 429 (retry_after: fake.retryAfter, default 1),
//                                409, 500, not at all, or 401 with an HTML page (a proxy's, not Telegram's),
//                                until it is set back to undefined
//   fake.close()
// This side door is JavaScript of the test's own process, never the Bot API.
import { createServer } from "node:http";

/** The longest text sendMessage takes (F6). */
const MAX_TEXT = 4096;
/** The most bytes of an inline button's callback data (Telegram's limit). */
const MAX_DATA_BYTES = 64;

// A message's buttons as Telegram keeps them: an empty keyboard is none.
function keyboardOf(markup) {
  const rows = markup && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard : [];
  return rows.flat().length === 0 ? "" : JSON.stringify(rows);
}

// An inline keyboard Telegram would refuse: callback data over 64 bytes or empty.
function badKeyboard(markup, maxButtons) {
  const rows = markup && Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard : [];
  if (maxButtons !== undefined && rows.flat().length > maxButtons) return true;
  return rows.flat().some((b) => typeof b.callback_data === "string" && (b.callback_data === "" || Buffer.byteLength(b.callback_data) > MAX_DATA_BYTES));
}

// What Telegram counts: the text after its entities are parsed (F6), in UTF-16 units.
function visibleLength(text, parseMode) {
  if (parseMode !== "HTML") return text.length;
  return text
    .replace(/<\/?[a-z]+[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&").length;
}

export async function startFakeTelegram({ tokens = {}, firstUpdateId = 1000 } = {}) {
  const bots = new Map(Object.entries(tokens));
  const queue = [];
  const waiting = new Set();
  let nextId = firstUpdateId;
  const fake = {
    url: "",
    sent: [],
    messages: [],
    edits: [],
    callbackAnswers: [],
    shown: new Map(),
    current(message_id) {
      const m = fake.shown.get(message_id);
      return m && { text: m.text, keyboard: m.keyboard === "" ? [] : JSON.parse(m.keyboard) };
    },
    tap(message_id, data, chat_id, extra = {}) {
      const id = `cb${nextId}`;
      const chat = chat_id ?? fake.messages.find((m) => m.message_id === message_id)?.chat_id;
      queue.push({ update_id: nextId++, callback_query: { id, from: { id: chat, is_bot: false }, message: { message_id, chat: { id: chat, type: "private" } }, data, ...extra } });
      for (const w of [...waiting]) w();
    },
    commands: new Map(),
    lose: 0,
    delays: [],
    holdAt: undefined,
    held: undefined,
    holdSend(n) {
      fake.holdAt = n;
    },
    release() {
      fake.held?.();
    },
    refused: new Map(),
    refusedRetry: new Map(),
    maxButtons: undefined,
    sendTimes: [],
    delayNextAnswer(ms) {
      fake.delays.push(ms);
    },
    editDelays: [],
    delayNextEdit(ms) {
      fake.editDelays.push(ms);
    },
    refuseMethod(name, status = 400, retryAfter = undefined) {
      fake.refused.set(name, status);
      fake.refusedRetry.set(name, retryAfter);
    },
    allowMethod(name) {
      fake.refused.delete(name);
    },
    loseNextAnswer() {
      fake.lose++;
    },
    requests: [],
    mode: undefined,
    retryAfter: 1,
    push(message) {
      queue.push({ update_id: nextId++, message: { message_id: nextId, date: Math.floor(Date.now() / 1000), ...message } });
      for (const w of [...waiting]) w();
    },
    pushUpdate(update) {
      queue.push({ update_id: nextId++, ...update });
      for (const w of [...waiting]) w();
    },
    revoke(token) {
      bots.delete(token);
    },
    accept(token, username) {
      bots.set(token, username);
    },
    pending() {
      return queue.length;
    },
    async close() {
      for (const w of [...waiting]) w(true);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let params = {};
    try {
      params = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } catch {
      params = {};
    }
    const match = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? "");
    const answer = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!match) return answer(404, { ok: false, error_code: 404, description: "Not Found" });
    const [, token, method] = match;
    fake.requests.push({ token, method, params });
    if (fake.mode === "silent") return; // never answers; the caller's time limit ends it
    if (fake.mode === "429") return answer(429, { ok: false, error_code: 429, description: `Too Many Requests: retry after ${fake.retryAfter}`, parameters: { retry_after: fake.retryAfter } });
    if (fake.mode === "409") return answer(409, { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" });
    if (fake.mode === "500") return answer(500, { ok: false, error_code: 500, description: "Internal Server Error" });
    if (fake.mode === "html401") {
      res.writeHead(401, { "content-type": "text/html" });
      return res.end("<html><body>Sign in to the network</body></html>");
    }
    if (fake.refused.has(method)) {
      const status = fake.refused.get(method);
      const after = fake.refusedRetry.get(method);
      return answer(status, { ok: false, error_code: status, description: status === 429 ? `Too Many Requests: retry after ${after ?? 5}` : "Bad Request: refused by the fake", ...(after === undefined ? {} : { parameters: { retry_after: after } }) });
    }
    const username = bots.get(token);
    if (username === undefined) return answer(401, { ok: false, error_code: 401, description: "Unauthorized" });
    if (method === "getMe") return answer(200, { ok: true, result: { id: 42, is_bot: true, first_name: "sameboard", username } });
    if (method === "sendMessage") {
      const text = String(params.text ?? "");
      const visible = visibleLength(text, params.parse_mode);
      if (visible === 0 || visible > MAX_TEXT) return answer(400, { ok: false, error_code: 400, description: "Bad Request: message text is empty or too long" });
      if (badKeyboard(params.reply_markup, fake.maxButtons)) return answer(400, { ok: false, error_code: 400, description: "Bad Request: BUTTON_DATA_INVALID" });
      const message_id = fake.messages.length + 1;
      fake.sent.push({ token, chat_id: params.chat_id, text });
      fake.messages.push({ token, chat_id: params.chat_id, text, message_id, parse_mode: params.parse_mode, reply_markup: params.reply_markup });
      fake.shown.set(message_id, { text, keyboard: keyboardOf(params.reply_markup) });
      fake.sendTimes.push(Date.now());
      if (fake.holdAt === fake.messages.length) {
        fake.holdAt = undefined;
        await new Promise((r) => (fake.held = r));
        fake.held = undefined;
      }
      const delay = fake.delays.shift();
      if (delay) await new Promise((r) => setTimeout(r, delay));
      if (fake.lose > 0) {
        fake.lose--;
        return res.destroy();
      }
      return answer(200, { ok: true, result: { message_id, chat: { id: params.chat_id }, text } });
    }
    if (method === "editMessageText" || method === "editMessageReplyMarkup") {
      const sent = fake.messages.find((m) => m.chat_id === params.chat_id && m.message_id === params.message_id);
      if (!sent) return answer(400, { ok: false, error_code: 400, description: "Bad Request: message to edit not found" });
      if (method === "editMessageText") {
        const visible = visibleLength(String(params.text ?? ""), params.parse_mode);
        if (visible === 0 || visible > MAX_TEXT) return answer(400, { ok: false, error_code: 400, description: "Bad Request: message text is empty or too long" });
      }
      if (badKeyboard(params.reply_markup, fake.maxButtons)) return answer(400, { ok: false, error_code: 400, description: "Bad Request: BUTTON_DATA_INVALID" });
      // editMessageText without buttons removes them; editMessageReplyMarkup keeps the text.
      const shown = fake.shown.get(params.message_id);
      const next = { text: method === "editMessageText" ? String(params.text) : shown.text, keyboard: keyboardOf(params.reply_markup) };
      if (next.text === shown.text && next.keyboard === shown.keyboard) {
        return answer(400, { ok: false, error_code: 400, description: "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message" });
      }
      fake.shown.set(params.message_id, next);
      fake.edits.push({ token, chat_id: params.chat_id, message_id: params.message_id, text: params.text, markup: params.reply_markup });
      const editDelay = fake.editDelays.shift();
      if (editDelay) await new Promise((r) => setTimeout(r, editDelay));
      return answer(200, { ok: true, result: true });
    }
    if (method === "answerCallbackQuery") {
      if (typeof params.callback_query_id !== "string" || params.callback_query_id === "") return answer(400, { ok: false, error_code: 400, description: "Bad Request: query is too old or query ID is invalid" });
      fake.callbackAnswers.push({ token, callback_query_id: params.callback_query_id, text: params.text });
      return answer(200, { ok: true, result: true });
    }
    if (method === "setMyCommands" || method === "deleteMyCommands") {
      const scope = params.scope;
      if (!scope || scope.type !== "chat") return answer(400, { ok: false, error_code: 400, description: "Bad Request: the fake takes a chat scope only" });
      if (method === "setMyCommands") fake.commands.set(scope.chat_id, params.commands);
      else fake.commands.delete(scope.chat_id);
      return answer(200, { ok: true, result: true });
    }
    if (method === "getUpdates") {
      const offset = typeof params.offset === "number" ? params.offset : undefined;
      // Updates below the offset are confirmed and forgotten (F4).
      if (offset !== undefined) while (queue.length && queue[0].update_id < offset) queue.shift();
      if (queue.length || !params.timeout) return answer(200, { ok: true, result: [...queue] });
      const wait = new Promise((resolve) => {
        const done = (closing) => {
          waiting.delete(done);
          clearTimeout(timer);
          resolve(closing);
        };
        const timer = setTimeout(() => done(false), Number(params.timeout) * 1000);
        waiting.add(done);
        res.on("close", () => done(true));
      });
      const closing = await wait;
      if (closing) return res.destroy();
      return answer(200, { ok: true, result: [...queue] });
    }
    return answer(404, { ok: false, error_code: 404, description: "Not Found: method not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  return fake;
}
