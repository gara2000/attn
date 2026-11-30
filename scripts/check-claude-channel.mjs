#!/usr/bin/env node
// Checks, against the real `claude`, the facts the open channel relies on
// (src/daemon/channel.ts). The protocol is not a documented contract, so run this
// after every Claude Code upgrade: `npm run check:claude`. It is not part of
// `npm test` or CI: it needs a logged-in `claude` and spends a few cents on a cheap
// model (haiku, or SWITCH_CHECK_MODEL). Prints each fact with `holds` or
// `does not hold` and exits 1 if one does not.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { CHANNEL_ARGS, openChannel, readOutputLine, userLine } from "../dist/daemon/channel.js";

const bin = process.env.SWITCH_CLAUDE_BIN || "claude";
const model = process.env.SWITCH_CHECK_MODEL || "haiku";
const SLEEP_S = 8;
const LIMIT_MS = 120_000;

const dir = mkdtempSync(join(tmpdir(), "switch-check-claude-"));
const logFd = openSync(join(dir, "claude.log"), "a");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start() {
  const child = spawn(bin, ["-p", ...CHANNEL_ARGS, "--dangerously-skip-permissions", "--model", model], {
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

let version = "unknown version";
try {
  version = execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
} catch {
  // the runs below say what is wrong
}
console.log(`Checking the open channel against ${bin} (${version}), model ${model}. About a minute.`);

const one = await duringAnAction();
const two = await afterTheTurn();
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
];

let failed = 0;
facts.forEach(([fact, holds, seen], i) => {
  if (!holds) failed++;
  console.log(`${i + 1}. ${fact}: ${holds ? "holds" : "DOES NOT HOLD"}\n   (${seen})`);
});
if (failed > 0) {
  console.log(`\n${failed} fact(s) do not hold: src/daemon/channel.ts relies on them. Claude Code's output is in ${join(dir, "claude.log")}.`);
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });
console.log("\nEvery fact holds.");
