#!/usr/bin/env node
// Checks, against the real `claude`, the facts the open channel relies on
// (src/daemon/channel.ts). The protocol is not a documented contract, so run this
// after every Claude Code upgrade: `npm run check:claude`. It is not part of
// `npm test` or CI: it needs a logged-in `claude` and spends a few cents on a cheap
// model (haiku, or ATTN_CHECK_MODEL). Then it checks the facts the confinement relies
// on (src/daemon/confinement.ts), with check-claude-confinement.mjs: run it also before
// changing that module. Prints each fact with `holds`, `does not hold` or `skipped`,
// and exits 1 if one does not hold.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, realpathSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { CHANNEL_ARGS, RESUME_ARGS, interruptLine, openChannel, readOutputLine, userLine } from "../dist/daemon/channel.js";
import { env } from "../dist/core/env.js";
import { checkConfinement, removeSessions } from "./check-claude-confinement.mjs";

const bin = env("CLAUDE_BIN") || "claude";
const model = env("CHECK_MODEL") || "haiku";
const SLEEP_S = 8;
const LONG_S = 60;
const LIMIT_MS = 120_000;

// The real path: Claude Code names its sessions after it (/private/var/…, not /var/…).
const dir = realpathSync(mkdtempSync(join(tmpdir(), "attn-check-claude-")));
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
async function oneTurn(args, prompt) {
  const { child, exited } = start(...args);
  let reply = "";
  const channel = openChannel({ input: child.stdin, output: child.stdout }, logFd, () => undefined);
  onLines(child, (m) => {
    if (m.type === "result" && typeof m.result === "string") reply ||= m.result;
  });
  channel.send(prompt);
  await exited;
  channel.release();
  return reply;
}
async function resumedWithNewText(withFlag) {
  const session = randomUUID();
  const ask = "Reply with the codeword from your instructions, and nothing else.";
  const first = await oneTurn(["--session-id", session, "--append-system-prompt", "The codeword is ZEBRA-17."], ask);
  const resumed = await oneTurn(
    ["--resume", session, ...(withFlag ? RESUME_ARGS : []), "--append-system-prompt", "The codeword is ZEBRA-99."],
    ask,
  );
  return { first, resumed };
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

let version = "unknown version";
try {
  version = execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
} catch {
  // the runs below say what is wrong
}
console.log(`Checking the open channel, then the confinement, against ${bin} (${version}), model ${model}. About four minutes.`);

// What `attn doctor` reads (src/daemon/prerequisites.ts): `claude auth status` prints JSON with a boolean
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
    "A run gives `rate_limit_event` lines whose `rate_limit_info.unifiedWindows` holds each limit of the subscription with its `utilization`, `resetsAt` and `status`, `five_hour` and `seven_day` among them (what `attn usage` shows; a login with no subscription gives none, and this fails)",
    limitLines.seen > 0 && limitLines.read === limitLines.seen && limitLines.keys.has("five_hour") && limitLines.keys.has("seven_day"),
    `rate_limit_event lines: ${limitLines.seen}, read: ${limitLines.read}, limits: ${[...limitLines.keys].join(", ") || "none"}`,
  ],
  [
    "A session resumed with RESUME_ARGS reads the appended text given to the resume, not its first run's (why a resumed agent reads the current routine)",
    /ZEBRA-17/i.test(six.first) && /ZEBRA-99/i.test(six.resumed) && !/ZEBRA-17/i.test(six.resumed),
    `first reply: ${JSON.stringify(six.first.slice(0, 40))}, resumed reply: ${JSON.stringify(six.resumed.slice(0, 40))}`,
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
    "`claude auth status` prints JSON with a boolean `loggedIn` and `claude --version` starts with the version (what `attn doctor` reads)",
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
  console.log(`\n${failing.length} fact(s) do not hold, which attn relies on:`);
  for (const fact of failing) console.log(`- ${fact}`);
  console.log(`Claude Code's output is in ${join(dir, "claude.log")}.`);
  removeSessions(dir);
  process.exit(1);
}
removeSessions(dir);
rmSync(dir, { recursive: true, force: true });
console.log("\nEvery fact holds.");
