#!/usr/bin/env node
// Checks, against the real `claude`, the facts the open channel relies on
// (src/daemon/channel.ts). The protocol is not a documented contract, so run this
// after every Claude Code upgrade: `npm run check:claude`. It is not part of
// `npm test` or CI: it needs a logged-in `claude` and spends a few cents on a cheap
// model (haiku, or SAMEBOARD_CHECK_MODEL). Then it checks the facts the confinement relies
// on (src/daemon/confinement.ts), with check-claude-confinement.mjs: run it also before
// changing that module. Prints each fact with `holds`, `does not hold` or `skipped`,
// and exits 1 if one does not hold.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { CHANNEL_ARGS, RESUME_ARGS, interruptLine, openChannel, readOutputLine, userLine } from "../dist/daemon/channel.js";
import { env } from "../dist/core/env.js";
import { checkConfinement, removeSessions } from "./check-claude-confinement.mjs";

const bin = env("CLAUDE_BIN") || "claude";
const model = env("CHECK_MODEL") || "haiku";
const SLEEP_S = 8;
const LONG_S = 60;
const LIMIT_MS = 120_000;

// The real path: Claude Code names its sessions after it (/private/var/…, not /var/…).
const dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-check-claude-")));
const logFd = openSync(join(dir, "claude.log"), "a");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(...more) {
  const child = spawn(bin, ["-p", ...CHANNEL_ARGS, "--dangerously-skip-permissions", "--model", model, ...more], {
    cwd: dir,
    stdio: ["pipe", "pipe", logFd],
  });
  const exited = new Promise((resolve) => child.on("close", () => resolve(Date.now())));
  child.on("error", (err) => {
    console.error(`Could not start ${bin}: ${err.message}`);
    process.exit(2);
  });
  const limit = setTimeout(() => child.kill("SIGKILL"), LIMIT_MS);
  exited.then(() => clearTimeout(limit));
  return { child, exited };
}

// Each output line, parsed, as it arrives (the channel reads the same stream).
function onLines(child, each) {
  let rest = "";
  child.stdout.on("data", (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      try {
        each(JSON.parse(line), line);
      } catch {
        // not JSON: not ours
      }
    }
  });
}
// What the size of a conversation is read from (readOutputLine, `size`): each assistant line of the main
// thread says `parent_tool_use_id: null` and gives the three counts of `message.usage` as numbers.
const shape = { replies: 0, wellFormed: 0 };
// What the subscription's limits are read from (readOutputLine, `limits`): the `rate_limit_event` lines.
const limitLines = { seen: 0, read: 0, keys: new Set() };
const countReply = (m, line) => {
  if (m.type === "rate_limit_event") {
    limitLines.seen++;
    const event = readOutputLine(line);
    if (event?.kind === "limits") {
      limitLines.read++;
      for (const l of event.limits) limitLines.keys.add(l.key);
    }
    return;
  }
  if (m.type !== "assistant" || m.message?.model === "<synthetic>") return;
  if (!("parent_tool_use_id" in m) || m.parent_tool_use_id !== null) return;
  shape.replies++;
  const u = m.message?.usage ?? {};
  if (["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].every((k) => typeof u[k] === "number")) shape.wellFormed++;
};
const has = (m, type) => Array.isArray(m.message?.content) && m.message.content.some((b) => b.type === type);

// Run 1, through the channel module itself: a prompt that starts an action, a
// second message written in the middle of that action, then the end of the turn.
async function duringAnAction() {
  const { child, exited } = start();
  const t = {};
  let reply = "";
  let resolveResult;
  const resultSeen = new Promise((resolve) => (resolveResult = resolve));
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, (r) => {
    t.result = Date.now();
    t.pending = r.pending;
    resolveResult();
  });
  onLines(child, (m) => {
    if (m.type === "assistant" && has(m, "tool_use") && t.action === undefined) {
      t.action = Date.now();
      setTimeout(() => {
        t.written = Date.now();
        channel.send("Change: the word to reply with is PINEAPPLE.", () => (t.echo2 = Date.now()));
      }, 2000);
    }
    if (m.type === "user" && !m.isReplay && has(m, "tool_result")) t.actionEnd ??= Date.now();
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
  });
  channel.send(
    `Run the bash command \`sleep ${SLEEP_S}\` exactly once. When it has finished, reply with the single word FINISHED, unless I have told you another word by then.`,
    () => (t.echo1 = Date.now()),
  );
  await Promise.race([resultSeen, exited]);
  // The channel closed the input at the result line. Was the process still there a moment before?
  const closedAt = t.result;
  const exitedAt = await exited;
  channel.release();
  return { t, reply, closedAt, exitedAt };
}

// Run 2, on the raw lines: the input is left open after the turn, to see that the
// process waits; then a line is written after the result line and the input closed.
async function afterTheTurn() {
  const { child, exited } = start();
  const t = {};
  const late = randomUUID();
  let results = 0;
  let resolveFirst;
  const first = new Promise((resolve) => (resolveFirst = resolve));
  onLines(child, (_m, line) => {
    const event = readOutputLine(line);
    if (event?.kind === "result" && ++results === 1) resolveFirst();
    if (event?.kind === "echo" && event.uuid === late) t.lateEcho = Date.now();
  });
  child.stdin.on("error", () => undefined);
  child.stdin.write(userLine("Reply with the single word HELLO.", randomUUID()));
  await Promise.race([first, exited]);
  await sleep(3000);
  t.aliveAfterTurn = results > 0 && child.exitCode === null && child.signalCode === null;
  child.stdin.write(userLine("Now reply with the single word LATE.", late));
  child.stdin.end();
  t.closed = Date.now();
  t.exited = await exited;
  t.results = results;
  return t;
}

// Run 3, through the channel module: a message written during an action, then an
// interrupt with a message behind it, and what the same process does after that.
async function interrupted() {
  const { child, exited } = start();
  const t = { echoes: [] };
  let reply = "";
  let resolveResult;
  const resultSeen = new Promise((resolve) => (resolveResult = resolve));
  const channel = openChannel(
    { input: child.stdin, output: child.stdout },
    logFd,
    (r) => {
      t.result = Date.now();
      t.pending = r.pending;
      resolveResult();
    },
    () => {
      t.cancelled = Date.now();
      return true;
    },
  );
  onLines(child, (m, line) => {
    if (m.type === "assistant" && has(m, "tool_use") && t.action === undefined) {
      t.action = Date.now();
      setTimeout(() => channel.send("The second code word is KIWI.", () => t.echoes.push("plain")), 1500);
      setTimeout(() => {
        t.interrupt = Date.now();
        channel.cutIn([
          {
            text: "The developer stopped your last action on purpose. Do not run it again. Reply with every code word you were told, and nothing else.",
            taken: () => {
              t.taken = Date.now();
              t.echoes.push("urgent");
            },
          },
        ]);
      }, 3000);
    }
    if (readOutputLine(line)?.kind === "acknowledged") t.acknowledged ??= Date.now();
    if (m.type === "result" && typeof m.result === "string") reply = m.result;
  });
  channel.send(
    `The first code word is MANGO. Run this bash command once, in the foreground: \`node -e "setTimeout(()=>{}, ${LONG_S * 1000})"\`. When it has finished, reply with the single word FINISHED.`,
  );
  await Promise.race([resultSeen, exited]);
  await exited;
  channel.release();
  return { t, reply };
}

// Run 4, on the raw lines: an interrupt sent once the turn is over.
async function interruptAfterTheTurn() {
  const { child, exited } = start();
  const t = { results: 0, acknowledged: false };
  let resolveFirst;
  const first = new Promise((resolve) => (resolveFirst = resolve));
  onLines(child, (_m, line) => {
    const event = readOutputLine(line);
    if (event?.kind === "acknowledged") t.acknowledged = true;
    if (event?.kind === "result" && ++t.results === 1) resolveFirst();
  });
  child.stdin.on("error", () => undefined);
  child.stdin.write(userLine("Reply with the single word HELLO.", randomUUID()));
  await Promise.race([first, exited]);
  child.stdin.write(interruptLine(randomUUID()));
  await sleep(3000);
  child.stdin.end();
  await exited;
  return t;
}

// Run 5, through the channel module: a pause. An interrupt with nothing behind it, which
// ends the run, then another process on the same session, which first reports the
// background command that went with the first.
async function pausedAndResumed() {
  const session = randomUUID();
  const t = {};
  const first = start("--session-id", session);
  let paused;
  const over = new Promise((resolve) => (paused = resolve));
  const channel = openChannel(
    { input: first.child.stdin, output: first.child.stdout },
    logFd,
    () => {
      t.ended = Date.now();
      paused();
    },
    () => false,
  );
  onLines(first.child, (m, line) => {
    countReply(m, line);
    if (m.type === "system" && m.subtype === "task_started" && t.interrupt === undefined) {
      t.interrupt = 0;
      setTimeout(() => {
        t.interrupt = Date.now();
        channel.cutIn([]);
      }, 2000);
    }
  });
  channel.send(
    `The code word is MANGO. Run this bash command with run_in_background set to true: \`node -e "setTimeout(()=>{}, ${LONG_S * 1000})"\`. Then run this one in the foreground: \`node -e "setTimeout(()=>{}, ${LONG_S * 1000 - 1})"\`. When it has finished, reply with the single word FINISHED.`,
  );
  await Promise.race([over, first.exited]);
  t.exited = await first.exited;
  t.firstSize = channel.size();
  channel.release();

  const second = start("--resume", session);
  let reply = "";
  const again = openChannel({ input: second.child.stdin, output: second.child.stdout }, logFd, () => undefined);
  onLines(second.child, (m, line) => {
    countReply(m, line);
    if (m.type === "result" && t.taken === undefined) t.orphans = true;
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
  });
  again.send("Do not run the command again. Reply with the code word only.", () => (t.taken = Date.now()));
  await second.exited;
  t.secondSize = again.size();
  again.release();
  return { t, reply };
}

// Run 6, through the channel module: one turn with an appended text, then the session
// resumed with another, with RESUME_ARGS or without (the control). What the resumed
// agent answers says which text it read.
// What its last result line consumed is kept too, as the channel reads it (`usage`), with the line's own
// `modelUsage` (what `recordTurnUsage` takes the session's growth from).
async function oneTurn(args, prompt, kept = {}) {
  const { child, exited } = start(...args);
  let reply = "";
  let usage;
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => undefined);
  onLines(child, (m, line) => {
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
    if (m.type === "result") usage = { read: readOutputLine(line)?.usage, raw: m.modelUsage, turns: m.num_turns, ms: m.duration_ms };
  });
  channel.send(prompt);
  await exited;
  channel.release();
  kept.usage = usage;
  return reply;
}
// The session's figures on the resumed process's result line are its first process's and more: for every
// model of the first, each figure not lower, output and cost higher; both lines read by the channel.
function cumulativeAcrossResume(first, resumed) {
  if (first?.read === undefined || resumed?.read === undefined) return false;
  if (typeof first.turns !== "number" || typeof resumed.ms !== "number") return false;
  const after = new Map(resumed.read.models.map((m) => [m.model, m]));
  return first.read.models.every((m) => {
    const r = after.get(m.model);
    if (r === undefined) return false;
    return r.input >= m.input && r.cacheRead >= m.cacheRead && r.cacheWrite >= m.cacheWrite && r.output > m.output && r.costUsd > m.costUsd;
  });
}
async function resumedWithNewText(withFlag) {
  const session = randomUUID();
  const ask = "Reply with the codeword from your instructions, and nothing else.";
  const usage = { first: {}, resumed: {} };
  const first = await oneTurn(["--session-id", session, "--append-system-prompt", "The codeword is ZEBRA-17."], ask, usage.first);
  const resumed = await oneTurn(
    ["--resume", session, ...(withFlag ? RESUME_ARGS : []), "--append-system-prompt", "The codeword is ZEBRA-99."],
    ask,
    usage.resumed,
  );
  return { first, resumed, usage: { first: usage.first.usage, resumed: usage.resumed.usage } };
}

// Run 7, through the channel module: a renewal as the daemon does it for a lead (task 224). A first
// process takes a turn with one appended text; a second resumes the session with another, compacts it
// with `Channel.compact`, and writes a question once the compaction's result is read.
async function compacted() {
  const session = randomUUID();
  const t = { sessions: new Set() };
  const first = start("--session-id", session, "--append-system-prompt", "The codeword is ZEBRA-17.");
  let firstResult;
  const firstOver = new Promise((resolve) => (firstResult = resolve));
  onLines(first.child, (m) => m.type === "result" && firstResult());
  first.child.stdin.on("error", () => undefined);
  first.child.stdin.write(userLine("Remember: the fruit is MANGO. Reply with the single word OK.", randomUUID()));
  await Promise.race([firstOver, first.exited]);
  first.child.stdin.end();
  await first.exited;

  const second = start("--resume", session, ...RESUME_ARGS, "--append-system-prompt", "The codeword is ZEBRA-99.");
  let ended;
  const over = new Promise((resolve) => (ended = resolve));
  const channel = openChannel({ input: second.child.stdin, output: second.child.stdout }, logFd, (r) => {
    t.result = Date.now();
    t.pending = r.pending;
    ended();
  });
  onLines(second.child, (m) => {
    if (typeof m.session_id === "string") t.sessions.add(m.session_id);
    if (m.type === "system" && m.subtype === "compact_boundary") t.boundary = m.compact_metadata;
    if (m.type === "user" && m.isSynthetic === true && typeof m.message?.content === "string") t.summary = m.message.content;
    if (m.type === "result" && m.local_command === "compact") t.compactResult = m;
    else if (m.type === "result") {
      t.turns = m.num_turns;
      t.reply = typeof m.result === "string" ? m.result : "";
    }
  });
  t.asked = channel.compact("Start the summary with the line STEERED-OK, and keep the fruit.", (outcome) => {
    t.outcome = outcome;
    channel.send("Without tools, reply with two words separated by a space: the fruit, then the codeword your system prompt gives.", () => (t.taken = Date.now()));
  });
  await Promise.race([over, second.exited]);
  await second.exited;
  channel.release();
  t.session = session;
  return t;
}

// Run 8, through the channel module: a compaction that fails, on a session with nothing to compact,
// then a line written once its result is read.
async function compactionFails() {
  const t = {};
  const { child, exited } = start("--session-id", randomUUID());
  let ended;
  const over = new Promise((resolve) => (ended = resolve));
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => {
    t.result = Date.now();
    ended();
  });
  onLines(child, (m) => {
    if (m.type === "system" && m.subtype === "compact_boundary") t.boundary = true;
    if (m.type === "result" && m.local_command === "compact") t.compactResult = m;
    else if (m.type === "result") t.reply = typeof m.result === "string" ? m.result : "";
  });
  channel.compact("Keep everything.", (outcome) => {
    t.outcome = outcome;
    channel.send("Reply with the single word AFTER.", () => (t.taken = Date.now()));
  });
  await Promise.race([over, exited]);
  await exited;
  channel.release();
  return t;
}

// The pictures of the facts about them (S4 of media-support#128, doc `Findings` of media-support#242):
// one of each kind, each showing a word, so that a reply naming the word proves the model saw it.
const fixture = (name) => readFileSync(join(import.meta.dirname, "fixtures", name));
const PICTURES = {
  png: { kind: "image/png", data: fixture("ocelot.png"), word: "OCELOT" },
  jpeg: { kind: "image/jpeg", data: fixture("banjo.jpg"), word: "BANJO" },
  gif: { kind: "image/gif", data: fixture("tulip.gif"), word: "TULIP" },
  webp: { kind: "image/webp", data: fixture("comet.webp"), word: "COMET" },
};
const picture = ({ kind, data }) => ({ kind, data });

// A PNG of random pixels (which does not compress) with a solid red square in the middle: a few MB.
function noisePng(side) {
  const raw = randomBytes((side * 3 + 1) * side);
  for (let y = 0; y < side; y++) {
    raw[y * (side * 3 + 1)] = 0; // no filter
    if (y < side / 3 || y >= (2 * side) / 3) continue;
    for (let x = Math.floor(side / 3); x < (2 * side) / 3; x++) raw.set([255, 0, 0], y * (side * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

// The image blocks of an echo, each `data`'s length: what the echo of a line with pictures holds.
const echoedImages = (m) => (Array.isArray(m.message?.content) ? m.message.content.filter((b) => b.type === "image").map((b) => b.source?.data?.length ?? 0) : []);

// Picture run 1, through the channel module: a text then the four kinds in one line, as a run's
// first line, on a session the next run resumes.
async function picturesFirstLine(session) {
  const { child, exited } = start("--session-id", session);
  const t = {};
  let reply = "";
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => (t.result = Date.now()));
  onLines(child, (m) => {
    if (m.type === "user" && m.isReplay === true) t.images = echoedImages(m).length;
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
  });
  channel.send(
    ["Without tools: each attached picture shows a word and a number. Reply with the words only, in the order the pictures were attached, one per line.", ...Object.values(PICTURES).map(picture)],
    () => (t.taken = Date.now()),
  );
  await exited;
  channel.release();
  return { t, reply };
}

// Picture run 1b: two entries in one line, as the daemon writes the messages kept for a run's
// first line: each entry's text followed by its own picture (text, image, text, image).
async function twoEntriesInOneLine() {
  const { child, exited } = start();
  const t = {};
  let reply = "";
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => (t.result = Date.now()));
  onLines(child, (m) => {
    if (m.type === "user" && m.isReplay === true) t.blocks = (m.message?.content ?? []).map((b) => b.type).join(",");
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
  });
  channel.send(
    [
      "First message: the picture after this text is the FIRST one.",
      picture(PICTURES.png),
      "Second message: the picture after this text is the SECOND one. Without tools, reply with two lines: FIRST, then the word the first picture shows; SECOND, then the word the second picture shows.",
      picture(PICTURES.gif),
    ],
    () => (t.taken = Date.now()),
  );
  await exited;
  channel.release();
  return { t, reply };
}

// Picture run 2: the first line of a run resumed with RESUME_ARGS carries a picture.
async function pictureOnResume(session) {
  const { child, exited } = start("--resume", session, ...RESUME_ARGS);
  const t = {};
  let reply = "";
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => (t.result = Date.now()));
  onLines(child, (m) => m.type === "result" && typeof m.result === "string" && (reply ||= m.result));
  channel.send(["Without tools: reply with the word the attached picture shows, and nothing else.", picture(PICTURES.jpeg)], () => (t.taken = Date.now()));
  await exited;
  channel.release();
  return { t, reply };
}

// Picture run 3: a picture in a line written during an action.
async function pictureDuringAnAction() {
  const { child, exited } = start();
  const t = {};
  let reply = "";
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => (t.result = Date.now()));
  onLines(child, (m) => {
    if (m.type === "assistant" && has(m, "tool_use") && t.action === undefined) {
      t.action = Date.now();
      setTimeout(() => channel.send(["Here is a picture.", picture(PICTURES.gif)], () => (t.echo = Date.now())), 2000);
    }
    if (m.type === "user" && !m.isReplay && has(m, "tool_result")) t.actionEnd ??= Date.now();
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
  });
  channel.send(
    `Run the bash command \`sleep ${SLEEP_S}\` exactly once. When it has finished, reply with the word shown in any picture I have sent you by then, or NONE.`,
  );
  await exited;
  channel.release();
  return { t, reply };
}

// Picture run 4: pictures in the line written behind an interrupt, echoed under its own uuid.
async function picturesBehindAnInterrupt() {
  const { child, exited } = start();
  const t = {};
  let reply = "";
  const channel = openChannel(
    { input: child.stdin, output: child.stdout },
    logFd,
    () => (t.result = Date.now()),
    () => ((t.cancelled = Date.now()), true),
  );
  onLines(child, (m) => {
    if (m.type === "assistant" && has(m, "tool_use") && t.interrupt === undefined) {
      t.interrupt = 0;
      setTimeout(() => {
        t.interrupt = Date.now();
        channel.cutIn([
          {
            text: ["The developer stopped your last action on purpose. Do not run it again. Reply with the words the attached pictures show, in order, and nothing else.", picture(PICTURES.webp), picture(PICTURES.png)],
            taken: () => (t.taken = Date.now()),
          },
        ]);
      }, 2000);
    }
    if (m.type === "result" && typeof m.result === "string") reply = m.result;
  });
  channel.send(`Run this bash command once, in the foreground: \`node -e "setTimeout(()=>{}, ${LONG_S * 1000})"\`. When it has finished, reply with the single word FINISHED.`);
  await exited;
  channel.release();
  return { t, reply };
}

// Picture run 5: a large picture (a few MB of noise) is re-encoded by Claude Code, not refused:
// the turn ends with a reply, not an error.
async function largePicture() {
  const { child, exited } = start();
  const t = { replies: [] };
  const png = noisePng(1200);
  t.size = png.length;
  t.sent = png.toString("base64").length;
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, (r) => (t.error = r.error));
  onLines(child, (m) => {
    if (m.type === "user" && m.isReplay === true && echoedImages(m).length > 0) t.echoed = echoedImages(m)[0];
    if (m.type === "result" && typeof m.result === "string") t.replies.push(m.result);
  });
  channel.send(["Without tools: what colour is the square in the middle of the attached picture? One word.", { kind: "image/png", data: png }], () => (t.taken = true));
  await exited;
  channel.release();
  return t;
}

let version = "unknown version";
try {
  version = execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
} catch {
  // the runs below say what is wrong
}
console.log(`Checking the open channel, then the confinement, against ${bin} (${version}), model ${model}. About six minutes.`);

// What `sameboard doctor` reads (src/daemon/prerequisites.ts): `claude auth status` prints JSON with a boolean
// `loggedIn`, and `--version` starts with the version. Neither is a documented contract; neither costs anything.
let authStatus = "did not run";
let loginFact = false;
try {
  const said = execFileSync(bin, ["auth", "status"], { encoding: "utf8", timeout: 20_000 });
  authStatus = `printed ${JSON.stringify(said.slice(0, 60))}`;
  loginFact = typeof JSON.parse(said).loggedIn === "boolean" && /^\d+\.\d+\.\d+/.test(version);
} catch (err) {
  authStatus = `failed: ${err.message.split("\n")[0]}`;
}

const one = await duringAnAction();
const two = await afterTheTurn();
const three = await interrupted();
const four = await interruptAfterTheTurn();
const five = await pausedAndResumed();
const [six, control] = await Promise.all([resumedWithNewText(true), resumedWithNewText(false)]);
const seven = await compacted();
const eight = await compactionFails();
const pictureSession = randomUUID();
const p1 = await picturesFirstLine(pictureSession);
const p1b = await twoEntriesInOneLine();
const p2 = await pictureOnResume(pictureSession);
const p3 = await pictureDuringAnAction();
const p4 = await picturesBehindAnInterrupt();
const p5 = await largePicture();
const confined = await checkConfinement({ bin, model, log: (chunk) => writeSync(logFd, chunk) });
closeSync(logFd);

const { t } = one;
const s = (from, to) => (from === undefined || to === undefined ? "never" : `${((to - from) / 1000).toFixed(1)} s`);
const facts = [
  [
    "With no prompt argument, it reads user messages as JSON lines on standard input",
    t.echo1 !== undefined && t.result !== undefined,
    `first line taken: ${t.echo1 !== undefined}, turn ended with a result line: ${t.result !== undefined}`,
  ],
  [
    "A line written during an action is held and given to the model with that action's result, without cutting the action short or waiting for the end of the turn",
    t.action !== undefined &&
      t.actionEnd !== undefined &&
      t.echo2 !== undefined &&
      t.actionEnd - t.action >= (SLEEP_S - 1) * 1000 &&
      t.echo2 >= t.actionEnd &&
      t.echo2 <= t.result &&
      /PINEAPPLE/i.test(one.reply),
    `action lasted ${s(t.action, t.actionEnd)} (sleep ${SLEEP_S}), line written ${s(t.action, t.written)} into it, taken ${s(t.actionEnd, t.echo2)} after its end, before the result: ${t.echo2 !== undefined && t.echo2 <= t.result}, reply: ${JSON.stringify(one.reply.slice(0, 40))}`,
  ],
  [
    "Each line is echoed (isReplay) when it is given to the model, and its uuid comes back on the echo",
    t.echo1 !== undefined && t.echo2 !== undefined && t.pending === 0,
    `echoes matched by uuid: ${[t.echo1, t.echo2].filter((e) => e !== undefined).length} of 2`,
  ],
  [
    "A turn ends with a result line; the process then waits for more input, and exits once its input is closed",
    t.result !== undefined && two.aliveAfterTurn === true && one.exitedAt - one.closedAt < 5000,
    `alive 3 s after a turn with its input open: ${two.aliveAfterTurn}, exit ${s(one.closedAt, one.exitedAt)} after its input was closed`,
  ],
  [
    "A line not taken before the result line starts a new turn, even with the input closed (why the daemon stops the process when one is outstanding)",
    two.lateEcho !== undefined && two.results === 2,
    `late line taken: ${two.lateEcho !== undefined}, result lines: ${two.results}, exit ${s(two.closed, two.exited)} after its input was closed`,
  ],
  [
    "An interrupt is acknowledged, cancels the action in progress, and ends the turn with a result line of its own (error_during_execution)",
    three.t.acknowledged !== undefined && three.t.cancelled !== undefined && three.t.cancelled - three.t.interrupt < 5000,
    `acknowledged after ${s(three.t.interrupt, three.t.acknowledged)}, turn ended after ${s(three.t.interrupt, three.t.cancelled)}, ${s(three.t.action, three.t.interrupt)} into a ${LONG_S} s action`,
  ],
  [
    "After that the same process carries on with its context: the lines queued by then start one turn, in the order written",
    three.t.taken !== undefined &&
      three.t.taken - three.t.interrupt < (LONG_S - 10) * 1000 &&
      three.t.echoes.join() === "plain,urgent" &&
      three.t.pending === 0 &&
      /MANGO/i.test(three.reply) &&
      /KIWI/i.test(three.reply),
    `taken ${s(three.t.interrupt, three.t.taken)} after the interrupt, order: ${three.t.echoes.join(", ") || "none"}, left: ${three.t.pending}, reply: ${JSON.stringify(three.reply.slice(0, 60))}`,
  ],
  [
    "An interrupt sent once the turn is over is acknowledged and adds no result line",
    four.acknowledged && four.results === 1,
    `acknowledged: ${four.acknowledged}, result lines: ${four.results}`,
  ],
  [
    "With nothing written behind the interrupt, the process exits once its input is closed, and the session can be resumed with its context, the report of a killed background command passed over",
    five.t.interrupt > 0 &&
      five.t.ended - five.t.interrupt < 5000 &&
      five.t.exited - five.t.ended < 5000 &&
      five.t.taken !== undefined &&
      /MANGO/i.test(five.reply),
    `turn ended ${s(five.t.interrupt || undefined, five.t.ended)} after the interrupt, exit ${s(five.t.ended, five.t.exited)} later, killed command reported before the prompt: ${five.t.orphans === true}, resumed reply: ${JSON.stringify(five.reply.slice(0, 40))}`,
  ],
  [
    "Each reply of the main thread is an assistant line with `parent_tool_use_id` null and `message.usage` giving `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens`, whose sum, the conversation's size, grows when the session is resumed (what a lead's size is read from)",
    shape.replies > 0 &&
      shape.wellFormed === shape.replies &&
      five.t.firstSize > 0 &&
      five.t.secondSize > five.t.firstSize,
    `main-thread replies: ${shape.replies}, with the three counts: ${shape.wellFormed}, size at the end of the first process: ${five.t.firstSize ?? "none"}, of the resumed one: ${five.t.secondSize ?? "none"}`,
  ],
  [
    "A run gives `rate_limit_event` lines whose `rate_limit_info.unifiedWindows` holds each limit of the subscription with its `utilization`, `resetsAt` and `status`, `five_hour` and `seven_day` among them (what `sameboard usage` shows; a login with no subscription gives none, and this fails)",
    limitLines.seen > 0 && limitLines.read === limitLines.seen && limitLines.keys.has("five_hour") && limitLines.keys.has("seven_day"),
    `rate_limit_event lines: ${limitLines.seen}, read: ${limitLines.read}, limits: ${[...limitLines.keys].join(", ") || "none"}`,
  ],
  [
    "A session resumed with RESUME_ARGS reads the appended text given to the resume, not its first run's (why a resumed agent reads the current routine)",
    /ZEBRA-17/i.test(six.first) && /ZEBRA-99/i.test(six.resumed) && !/ZEBRA-17/i.test(six.resumed),
    `first reply: ${JSON.stringify(six.first.slice(0, 40))}, resumed reply: ${JSON.stringify(six.resumed.slice(0, 40))}`,
  ],
  [
    "A result line carries `modelUsage`, per model `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens` and `costUSD`, cumulative for the session across a resume, with the turn's `num_turns` and `duration_ms` (what `recordTurnUsage` records the growth of)",
    cumulativeAcrossResume(six.usage.first, six.usage.resumed),
    `first process: ${JSON.stringify(six.usage.first?.raw ?? "no modelUsage")}; resumed: ${JSON.stringify(six.usage.resumed?.raw ?? "no modelUsage")}`,
  ],
  [
    "Without RESUME_ARGS, a resumed session keeps its first run's appended text (why RESUME_ARGS is passed; if this stops holding, the flag may no longer be needed)",
    /ZEBRA-17/i.test(control.first) && /ZEBRA-17/i.test(control.resumed) && !/ZEBRA-99/i.test(control.resumed),
    `first reply: ${JSON.stringify(control.first.slice(0, 40))}, resumed reply: ${JSON.stringify(control.resumed.slice(0, 40))}`,
  ],
  [
    "A line `/compact <instructions>` compacts the conversation as the instructions say: a `compact_boundary` line (trigger manual, with `pre_tokens` and `post_tokens`), then a result line of no turn (`num_turns` 0, `local_command` \"compact\") that does not end the turn",
    seven.boundary?.trigger === "manual" &&
      seven.boundary.pre_tokens > 0 &&
      seven.boundary.post_tokens > 0 &&
      seven.compactResult?.num_turns === 0 &&
      "pre" in (seven.outcome ?? {}) &&
      /STEERED-OK/.test(seven.summary ?? ""),
    `boundary: ${JSON.stringify(seven.boundary ? { trigger: seven.boundary.trigger, pre_tokens: seven.boundary.pre_tokens, post_tokens: seven.boundary.post_tokens } : null)}, its result: ${JSON.stringify(seven.compactResult ? { num_turns: seven.compactResult.num_turns, local_command: seven.compactResult.local_command, is_error: seven.compactResult.is_error } : null)}, summary steered: ${/STEERED-OK/.test(seven.summary ?? "")}`,
  ],
  [
    "The session id stays the same through the compaction",
    seven.sessions.size === 1 && seven.sessions.has(seven.session),
    `session ids seen: ${seven.sessions.size}, the one resumed: ${seven.sessions.has(seven.session)}`,
  ],
  [
    "A line written once the compaction's result is read takes a normal turn, ending on its own result, with the appended instruction text of this start, not the first one's",
    seven.taken !== undefined && seven.turns >= 1 && seven.pending === 0 && /MANGO/i.test(seven.reply ?? "") && /ZEBRA-99/.test(seven.reply ?? ""),
    `taken: ${seven.taken !== undefined}, its result's num_turns: ${seven.turns}, left: ${seven.pending}, reply: ${JSON.stringify((seven.reply ?? "").slice(0, 60))}`,
  ],
  [
    "A compaction with nothing to compact fails: no `compact_boundary`, a `<synthetic>` reply with the error, the same result line; a line written after it still takes a turn",
    eight.boundary !== true && typeof eight.outcome?.error === "string" && eight.compactResult?.num_turns === 0 && eight.taken !== undefined && /AFTER/i.test(eight.reply ?? ""),
    `outcome: ${JSON.stringify(eight.outcome ?? null)}, its result: ${JSON.stringify(eight.compactResult ? { num_turns: eight.compactResult.num_turns, is_error: eight.compactResult.is_error } : null)}, reply after it: ${JSON.stringify((eight.reply ?? "").slice(0, 30))}`,
  ],
  [
    "A user line holding a text block then image blocks (PNG, JPEG, GIF, WebP) is taken and echoed with its uuid, and the model sees each picture, in order",
    (() => {
      const at = Object.values(PICTURES).map((p) => p1.reply.toUpperCase().indexOf(p.word));
      return p1.t.taken !== undefined && p1.t.images === 4 && at.every((i) => i >= 0) && at.every((i, n) => n === 0 || i > at[n - 1]);
    })(),
    `taken: ${p1.t.taken !== undefined}, image blocks in its echo: ${p1.t.images ?? "none"}, reply: ${JSON.stringify(p1.reply.slice(0, 60))}`,
  ],
  [
    "Two entries in one line, each text followed by its own picture (text, image, text, image), are taken in order: the model ties each picture to its text",
    p1b.t.taken !== undefined && p1b.t.blocks === "text,image,text,image" && /FIRST\W+OCELOT/i.test(p1b.reply) && /SECOND\W+TULIP/i.test(p1b.reply),
    `taken: ${p1b.t.taken !== undefined}, blocks of its echo: ${p1b.t.blocks ?? "none"}, reply: ${JSON.stringify(p1b.reply.slice(0, 60))}`,
  ],
  [
    "A picture in the first line of a run resumed with RESUME_ARGS reaches the model",
    p2.t.taken !== undefined && /BANJO/i.test(p2.reply),
    `taken: ${p2.t.taken !== undefined}, reply: ${JSON.stringify(p2.reply.slice(0, 40))}`,
  ],
  [
    "A picture in a line written during an action is taken after the action's end and reaches the model with its result",
    p3.t.echo !== undefined && p3.t.actionEnd !== undefined && p3.t.echo >= p3.t.actionEnd && /TULIP/i.test(p3.reply),
    `taken ${s(p3.t.actionEnd, p3.t.echo)} after the action's end, reply: ${JSON.stringify(p3.reply.slice(0, 40))}`,
  ],
  [
    "Pictures in the line written behind an interrupt reach the model, the line echoed with its uuid",
    p4.t.cancelled !== undefined && p4.t.taken !== undefined && /COMET/i.test(p4.reply) && /OCELOT/i.test(p4.reply),
    `turn ended ${s(p4.t.interrupt || undefined, p4.t.cancelled)} after the interrupt, taken: ${p4.t.taken !== undefined}, reply: ${JSON.stringify(p4.reply.slice(0, 60))}`,
  ],
  [
    "A large picture is re-encoded by Claude Code, not refused: its echo holds a smaller picture, and the turn ends with a reply, not an error",
    p5.taken === true && p5.echoed !== undefined && p5.echoed < p5.sent && p5.error === undefined && /red/i.test(p5.replies.join(" ")),
    `${(p5.size / 1e6).toFixed(1)} MB sent as ${p5.sent} base64 characters, echoed as ${p5.echoed ?? "nothing"}, replies: ${JSON.stringify(p5.replies.map((r) => r.slice(0, 30)))}`,
  ],
  [
    "`claude auth status` prints JSON with a boolean `loggedIn` and `claude --version` starts with the version (what `sameboard doctor` reads)",
    loginFact,
    `${authStatus}, version: ${JSON.stringify(version)}`,
  ],
];

// Each fact: holds (true), does not (false), or "skipped" with the reason in what was seen.
const failing = [];
let number = 0;
const print = ([fact, holds, seen]) => {
  if (holds === false) failing.push(fact);
  const said = holds === "skipped" ? "skipped" : holds ? "holds" : "DOES NOT HOLD";
  console.log(`${++number}. ${fact}: ${said}\n   (${seen})`);
};
facts.forEach(print);
console.log("\nThe confinement (src/daemon/confinement.ts), the settings as the daemon builds them:");
confined.forEach(print);
if (failing.length > 0) {
  console.log(`\n${failing.length} fact(s) do not hold, which sameboard relies on:`);
  for (const fact of failing) console.log(`- ${fact}`);
  console.log(`Claude Code's output is in ${join(dir, "claude.log")}.`);
  removeSessions(dir);
  process.exit(1);
}
removeSessions(dir);
rmSync(dir, { recursive: true, force: true });
console.log("\nEvery fact holds.");
