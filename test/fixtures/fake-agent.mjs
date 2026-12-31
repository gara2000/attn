#!/usr/bin/env node
// A stand-in for `claude` in tests. It speaks the open channel's protocol (src/daemon/channel.ts):
// it reads one JSON user line per line of standard input, echoes each line (marked isReplay) when
// it "takes" it, writes a result line when its turn ends, and exits when its input is closed.
// It accepts any argument and records them all (`--system-prompt-snapshot off` on a resume included).
// One run: record how it was called, take the first line (the prompt), optionally call the
// `note` tool, then the `pull_request` tool, then any other tool by name ("calls": a lead's
// `answer_task` and `pass_to_developer`), then the `ask` tool (kind `waiting` included), optionally sleep, take the lines that came meanwhile
// (as Claude Code does when an action ends), write the result line, wait for its input to close
// and exit with the code in FAKE_AGENT_EXIT (default 0).
// An interrupt during the sleep is answered as Claude Code does: acknowledged, the sleep cut short,
// a result line of subtype error_during_execution, then a new turn taking every line there is.
//   FAKE_AGENT_VERSION    what `--version` says (default 2.1.332)
//   FAKE_AGENT_LOGGED_OUT when set, `auth status` says loggedIn false and exits 1
//   FAKE_AGENT_AUTH_GARBAGE  when set, `auth status` prints this instead of JSON
//   FAKE_AGENT_AUTH_HANG  when set, `auth status` never answers
//   FAKE_AGENT_RECORD     file to append one JSON line to: "start" (at launch, with the --mcp-config
//                         file's contents, the SAMEBOARD_* and SWITCH_* variables it was given and what its SAMEBOARD_HOME holds), "prompt" (the first line taken, with its text,
//                         and, when it carried pictures, `pictures` and `blocks`; `addDirs` on "start"),
//                         "pull_request", "note", "call" (with the tool's name) and "ask" (with the tool's result), "message" (each later
//                         line taken during the turn, with its text), "interrupt" (one asked for), "late" (a line taken after
//                         the result line, with its text), "end"
//   FAKE_AGENT_ASK        a question: read the file after --mcp-config and call `ask` with it
//   FAKE_AGENT_ASK_TIMES  how many times to call `ask` (default 1)
//   FAKE_AGENT_ASK_KIND   the `kind` to pass to `ask` (default: none)
//   FAKE_AGENT_ASK_DECISIONS  the `decisions` to pass to `ask`, as JSON (default: none)
//   FAKE_AGENT_ASK_ATTACHMENTS  the `attachments` to pass to `ask`, as a JSON list of paths (default: none)
//   FAKE_AGENT_SLEEP_MS   how long its action lasts, before the turn ends
//   FAKE_AGENT_HOLD_FILE  when set, each action also lasts until this file exists (polled every 20 ms),
//                         so a test ends the runs when it has seen what it checks, not after a fixed time
//   FAKE_AGENT_EXIT       exit code
//   FAKE_AGENT_SIZE       the size of its conversation, in tokens, that it reports at the end of its turn: a reply
//                         on the main thread whose usage adds up to it (input, cache read, cache written), followed
//                         by a sub-agent's reply and a `<synthetic>` one, which a reader must pass over (default: none)
//   FAKE_AGENT_LIMITS     the limits of the subscription it reports at the end of its turn, as JSON: the
//                         `unifiedWindows` of a `rate_limit_event` line, e.g.
//                         {"five_hour":{"utilization":0.36,"resetsAt":1797042600,"status":"allowed"}} (default: none)
//   FAKE_AGENT_LIMITS_FIRST  1: that line comes at the start of its turn, before its sleep, not at its end
//                         (`limitsFirst` in a FAKE_AGENT_RUNS entry)
//   FAKE_AGENT_USAGE      what each turn consumes, per model, as JSON: the growth of a result line's
//                         `modelUsage`, e.g. {"claude-haiku-4-5":{"inputTokens":12,"outputTokens":800,
//                         "cacheReadInputTokens":40000,"cacheCreationInputTokens":9000,"costUSD":0.02}}. Each result
//                         line of a turn then carries `modelUsage` and `total_cost_usd`, cumulative for the session
//                         across resumes as Claude Code's are (kept in fake-agent-usage/<session>.json beside its
//                         agent home, in the daemon's runs/), with `num_turns` and `duration_ms` (default: none)
//   FAKE_AGENT_LIMIT_REACHED  its turn ends on a limit of the subscription, as Claude Code 2.1.332's does
//                         (test/fixtures/limit/): a `rate_limit_event` rejected, a `<synthetic>` reply with
//                         `api_error: "usage_limit_reached"` and its `api_error_params.rate_limit_info`, then a
//                         result line marked as an error with that `api_error`. As JSON: {"rateLimitType":
//                         "five_hour", "resetsAt": <seconds since 1970>} or "resetsInS": n for n seconds from now;
//                         a key left out is left out of the lines too (default: none)
//   FAKE_AGENT_ACTIVITY   1: it shows activity as Claude Code writes it (`activity` in a FAKE_AGENT_RUNS entry): a
//                         `system/init` line (with its --model, else fake-model) before it takes its prompt, then
//                         its action in three steps, each an assistant line (a text and a `tool_use`), a third of
//                         its sleep, the tool's result (the second failed, `is_error`), and the lines that came
//                         meanwhile taken (echoed, recorded as "message"), each followed by an assistant text
//                         "Got your message: <text>". No `usage` on these lines. Without it: none of them
//   FAKE_AGENT_RESUME_DELAY_MS  a run started with --resume has claimed its run, then waits that long before it records
//                         its start, as a process that boots late on a loaded machine: an agent launched after it then
//                         records its start first (default: none)
//   FAKE_AGENT_RUNS       JSON array, one entry per run in order (counted by marker files beside the record file):
//                         {"ask": "q", "askTimes": n, "usage": {...}, "askKind": "plan", "decisions": [...], "sleepMs": n, "exit": n, "size": n,
//                          "pullRequests": ["url", ...], "notes": ["text", ...], "askAttachments": ["path", ...],
//                          "write": {"path": "base64", ...} (files written, relative to its directory, before it calls any tool),
//                          "calls": [{"name": "answer_task", "arguments": {"task": 2, "text": "…"}}, ...]}; when set it
//                         replaces the variables above, so {} asks nothing and exits 0
//                         A run may also have, for the awkward cases:
//                         "awaitLine": true      its action starts (asking included) only once a line has come
//                                                behind its prompt, so a test's message is sent in time
//                         "errorResult": "text"  its result line is marked as an error, with that text
//                         "noEcho": true         it takes lines without echoing them
//                         "noResult": true       it exits at the end of its turn without a result line
//                         "lateTurn": true       it ends its turn without taking the lines that came
//                                                during its action, then, like Claude Code, starts a
//                                                new turn with them (echo, "late", two seconds of
//                                                work, a second result)
//                         "noAck": true          it ignores interrupts: no acknowledgement, its action goes on
//                         "orphans": true        before taking its prompt it reports background commands
//                                                killed with the last process, with a result line of no turn
//                         "noPrompt": true       it never takes its prompt, nor anything else (it hangs)
//                         "askOnInterrupt": "q"  it calls `ask` as an interrupt lands, before acknowledging it
//                         "askOnInterruptAfterMs": n  with "askOnInterrupt", how long it waits before that ask
//                         "askAfter": "q"        it calls `ask` in the turn that follows an interrupt
//                         "sleepAfterMs": n      how long its action lasts in a turn that follows an interrupt
//                         "lingers": true        it does not exit when its input is closed, only on SIGTERM,
//                                                with code 143 as Claude Code does
//                         "sandboxUnavailable": true  it refuses to start as Claude Code does when the sandbox its
//                                                --settings require cannot start (doc 158, section 10): its line
//                                                on stderr, a result line of no turn, exit 1, its prompt never taken
//                         "exitAfterMs": n       with "sandboxUnavailable", how long it waits after its result line
//                                                before exiting, so that the daemon stops it first
//                         "compact": {"pre": n, "post": n}  the sizes a compaction reports (default 60000 and 9000)
//                         "compactFails": "text" a compaction fails as Claude Code's does with nothing to compact:
//                                                a `<synthetic>` reply with that text, no compact_boundary
//                         "compactExit": n       it exits with that code in the middle of a compaction, no result line
//                         "limitReached": {...}  as FAKE_AGENT_LIMIT_REACHED
// A first line `/compact <instructions>` is answered as Claude Code 2.1.332 does (doc `Plan` of #224): the
// status lines, compact_boundary (or, failing, the `<synthetic>` reply), the summary line, the line's echo,
// then a result line of no turn (`num_turns` 0, `local_command` "compact"); the next line is then its prompt.
// Recorded as "compact", with the line's text.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
// The prerequisite checks (src/daemon/prerequisites.ts): `--version`, and `auth status`, which says what
// `claude auth status` does on Claude Code 2.1.323 (JSON with `loggedIn`). Neither starts a run.
if (args[0] === "--version") {
  process.stdout.write(`${process.env.FAKE_AGENT_VERSION ?? "2.1.332"} (Claude Code)\n`);
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  if (process.env.FAKE_AGENT_AUTH_HANG) await new Promise((resolve) => setTimeout(resolve, 600_000));
  const loggedIn = process.env.FAKE_AGENT_LOGGED_OUT === undefined;
  process.stdout.write(process.env.FAKE_AGENT_AUTH_GARBAGE ?? JSON.stringify(loggedIn ? { loggedIn, authMethod: "claude.ai" } : { loggedIn }) + "\n");
  process.exit(loggedIn ? 0 : 1);
}
const record = process.env.FAKE_AGENT_RECORD;
// This run's behaviour: its FAKE_AGENT_RUNS entry, else the variables.
// Claimed atomically (a marker file created exclusively), so agents started at the same moment get
// different runs, not the same count of the record's start lines.
const claimRun = () => {
  if (!record) return 0;
  for (let n = 0; ; n++) {
    try {
      writeFileSync(`${record}.run${n}`, "", { flag: "wx" });
      return n;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
};
const runIndex = claimRun();
const runs = JSON.parse(process.env.FAKE_AGENT_RUNS ?? "null");
const plan = runs
  ? (runs[runIndex] ?? {})
  : {
      ask: process.env.FAKE_AGENT_ASK,
      askTimes: process.env.FAKE_AGENT_ASK_TIMES,
      askKind: process.env.FAKE_AGENT_ASK_KIND,
      decisions: process.env.FAKE_AGENT_ASK_DECISIONS ? JSON.parse(process.env.FAKE_AGENT_ASK_DECISIONS) : undefined,
      askAttachments: process.env.FAKE_AGENT_ASK_ATTACHMENTS ? JSON.parse(process.env.FAKE_AGENT_ASK_ATTACHMENTS) : undefined,
      sleepMs: process.env.FAKE_AGENT_SLEEP_MS,
      exit: process.env.FAKE_AGENT_EXIT,
      size: process.env.FAKE_AGENT_SIZE,
      limits: process.env.FAKE_AGENT_LIMITS ? JSON.parse(process.env.FAKE_AGENT_LIMITS) : undefined,
      limitsFirst: process.env.FAKE_AGENT_LIMITS_FIRST === "1",
      usage: process.env.FAKE_AGENT_USAGE ? JSON.parse(process.env.FAKE_AGENT_USAGE) : undefined,
      limitReached: process.env.FAKE_AGENT_LIMIT_REACHED ? JSON.parse(process.env.FAKE_AGENT_LIMIT_REACHED) : undefined,
      activity: process.env.FAKE_AGENT_ACTIVITY === "1",
    };

// What the session consumed so far, grown by plan.usage at each result line of a turn: the fields
// of that line. Kept in a file per session, so that a resumed session goes on from its last figures.
const sessionAt = Math.max(args.indexOf("--session-id"), args.indexOf("--resume"));
const usageSession = sessionAt >= 0 ? args[sessionAt + 1] : "no-session";
const agentHome = process.env.SAMEBOARD_HOME ?? process.cwd();
const usageFile = join(existsSync(join(agentHome, ".sameboard-agent-home")) ? dirname(agentHome) : agentHome, "fake-agent-usage", `${usageSession}.json`);
const consumed = () => {
  if (plan.usage === undefined) return {};
  const total = existsSync(usageFile) ? JSON.parse(readFileSync(usageFile, "utf8")) : {};
  for (const [model, growth] of Object.entries(plan.usage)) {
    const was = total[model] ?? {};
    total[model] = Object.fromEntries(Object.entries(growth).map(([k, v]) => [k, (was[k] ?? 0) + v]));
  }
  mkdirSync(dirname(usageFile), { recursive: true });
  writeFileSync(usageFile, JSON.stringify(total));
  const cost = Object.values(total).reduce((sum, m) => sum + (m.costUSD ?? 0), 0);
  return { num_turns: 2, duration_ms: 1500, total_cost_usd: cost, modelUsage: total };
};

const note = (event, extra = {}) => {
  if (!record) return;
  const line = { event, run: runIndex + 1, pid: process.pid, time: Date.now(), args, cwd: process.cwd(), ...extra };
  appendFileSync(record, JSON.stringify(line) + "\n");
};

const configAt = args.indexOf("--mcp-config");
const mcpConfig = configAt >= 0 ? readFileSync(args[configAt + 1], "utf8") : undefined;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("SAMEBOARD_") || k.startsWith("SWITCH_")));
// The confined settings it was given (`--settings`, parsed when it is JSON, else as given) and gh's token.
const settingsAt = args.indexOf("--settings");
const settingsText = settingsAt >= 0 ? args[settingsAt + 1] : undefined;
let settings = settingsText;
try {
  if (settingsText !== undefined) settings = JSON.parse(settingsText);
} catch {
  // Kept as given.
}
const resumeDelay = Number(process.env.FAKE_AGENT_RESUME_DELAY_MS ?? 0);
if (resumeDelay > 0 && args.includes("--resume")) await new Promise((r) => setTimeout(r, resumeDelay));
note("start", {
  mcpConfig,
  // The directories given with --add-dir, in order.
  addDirs: process.argv.flatMap((a, i) => (a === "--add-dir" ? [process.argv[i + 1]] : [])),
  env,
  home: existsSync(env.SAMEBOARD_HOME ?? "") ? readdirSync(env.SAMEBOARD_HOME) : null,
  settings,
  ghToken: process.env.GH_TOKEN ?? null,
  // The package tools' cache variables as the run got them, each or null (decision 30).
  nodeEnvProxy: process.env.NODE_USE_ENV_PROXY ?? null,
  caches: Object.fromEntries(
    ["npm_config_cache", "UV_CACHE_DIR", "PIP_CACHE_DIR", "GOPATH", "GOMODCACHE", "GOCACHE", "GEM_SPEC_CACHE", "XDG_CACHE_HOME"].map((k) => [k, process.env[k] ?? null]),
  ),
});
if (plan.sandboxUnavailable) {
  const why = "the settings passed with --settings or the SDK's settings option configure the sandbox but failed validation, so none of them apply (fake). Fix them and start again";
  process.stderr.write(`Error: sandbox required but unavailable: ${why}\n  Refusing to start without a working sandbox (see sandbox.failIfUnavailable).\n`);
  process.stdout.write(
    JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, errors: [`Sandbox required but unavailable: ${why}`] }) + "\n",
  );
  note("end");
  if (plan.exitAfterMs) setTimeout(() => process.exit(1), Number(plan.exitAfterMs));
  else process.exit(1);
}

// The input: lines wait in `inbox` until the agent takes them.
const inbox = [];
let inputClosed = false;
let wake = () => undefined;
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (line.trim() === "") return;
  const said = JSON.parse(line);
  if (said.type === "control_request") void interrupted(said.request_id);
  else inbox.push(said);
  wake();
});
input.on("close", () => {
  inputClosed = true;
  wake();
});
let turnOver = false;
let interrupt = false;
let cutShort = () => undefined;
async function interrupted(id) {
  note("interrupt");
  if (plan.noAck || plan.noPrompt) return;
  if (plan.askOnInterrupt !== undefined) {
    if (plan.askOnInterruptAfterMs) await new Promise((resolve) => setTimeout(resolve, Number(plan.askOnInterruptAfterMs)));
    await callAsk(plan.askOnInterrupt);
  }
  const response = { subtype: "success", request_id: id, response: { still_queued: inbox.map((l) => l.uuid) } };
  emit({ type: "control_response", response });
  if (turnOver) return; // acknowledged, and nothing to cancel
  interrupt = true;
  cutShort();
}
const holdFile = process.env.FAKE_AGENT_HOLD_FILE;
// The agent's action. True when an interrupt cut it short: its turn has then ended with a result line.
async function action(ms) {
  if (!interrupt) {
    await new Promise((resolve) => {
      cutShort = resolve;
      setTimeout(resolve, ms);
    });
    while (!interrupt && holdFile && !existsSync(holdFile)) {
      await new Promise((resolve) => {
        cutShort = resolve;
        setTimeout(resolve, 20);
      });
    }
  }
  if (!interrupt) return false;
  interrupt = false;
  emit({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], ...consumed() });
  return true;
}
const arrival = () => new Promise((resolve) => (wake = resolve));

const emit = (line) => process.stdout.write(JSON.stringify(line) + "\n");
// What a line gave the model: its text blocks, joined, and, when it carries any, its pictures
// (each image block's media type and decoded size, in order) and the blocks' types in order.
const received = (line) => {
  const blocks = line.message.content;
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
  const images = blocks.filter((b) => b.type === "image");
  // The PDFs copied for it into its home, when there are any: what its Read tool would open.
  const dir = join(process.env.SAMEBOARD_HOME ?? "", "attachments");
  const copied = existsSync(dir) ? readdirSync(dir).sort() : [];
  const files = copied.length > 0 ? { attachments: copied } : {};
  if (images.length === 0) return { text, ...files };
  return {
    text,
    ...files,
    blocks: blocks.map((b) => b.type),
    pictures: images.map((b) => ({ mediaType: b.source.media_type, bytes: Buffer.from(b.source.data, "base64").length })),
  };
};
// Take every line that has arrived: echo it, as Claude Code does when it gives it to the model.
const take = (event) => {
  const taken = [];
  while (inbox.length > 0) {
    const line = inbox.shift();
    // Recorded before it is echoed: the daemon acts on the echo, and a test on what the daemon did.
    const what = received(line);
    note(event, what);
    taken.push(what.text);
    if (!plan.noEcho) emit({ ...line, isReplay: true });
    if (event === "prompt") event = "message";
  }
  return taken;
};
// What `activity` writes: an assistant line of text and tool calls, and a tool's result.
const said = (content) => emit({ type: "assistant", parent_tool_use_id: null, message: { model: "fake-model", role: "assistant", content } });
const toolResult = (id, text, failed) =>
  emit({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, ...(failed && { is_error: true }) }] } });
// The limit the turn ends on, as the lines give it: its name and reset time, each when the plan gives one.
const reached = (() => {
  const l = plan.limitReached;
  if (l === undefined) return undefined;
  const resetsAt = l.resetsAt ?? (l.resetsInS !== undefined ? Math.round(Date.now() / 1000) + Number(l.resetsInS) : undefined);
  return {
    status: "rejected",
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(l.rateLimitType !== undefined ? { rateLimitType: l.rateLimitType } : {}),
    overageStatus: "rejected",
    overageDisabledReason: "out_of_credits",
    isUsingOverage: false,
  };
})();
const LIMIT_TEXT = "You've hit your 5-hour limit · resets 6am (Europe/Paris) · out of usage credits";
const result = () =>
  reached !== undefined
    ? emit({
        type: "result",
        subtype: "success",
        is_error: true,
        num_turns: 3,
        terminal_reason: "api_error",
        api_error_status: 429,
        api_error_type: "rate_limit_error",
        api_error: "usage_limit_reached",
        result: LIMIT_TEXT,
        ...consumed(),
      })
    : emit({
        type: "result",
        subtype: "success",
        is_error: plan.errorResult !== undefined,
        result: plan.errorResult ?? `fake agent done (run ${runIndex + 1})`,
        ...consumed(),
      });

if (plan.orphans) {
  emit({ type: "result", subtype: "success", is_error: false, num_turns: 0, result: "", origin: { kind: "task-notification" } });
  await new Promise((resolve) => setTimeout(resolve, 100)); // a reader that took it for the end closes the input now
}
// A compaction asked for as the first line, before the prompt.
while (inbox.length === 0 && !plan.noPrompt && !inputClosed) await arrival();
if (inbox.length > 0 && !plan.noPrompt && inbox[0].message.content[0].text.startsWith("/compact ")) {
  const line = inbox.shift();
  note("compact", { text: line.message.content[0].text });
  const session = { session_id: "fake-session" };
  emit({ type: "system", subtype: "status", status: "compacting", ...session });
  if (plan.compactExit !== undefined) process.exit(Number(plan.compactExit));
  if (plan.compactFails !== undefined) {
    emit({ type: "assistant", parent_tool_use_id: null, message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: plan.compactFails }], usage: { input_tokens: 0, output_tokens: 0 } } });
  } else {
    const { pre = 60000, post = 9000 } = plan.compact ?? {};
    emit({ type: "system", subtype: "status", status: null, compact_result: "success", ...session });
    emit({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: pre, post_tokens: post, duration_ms: 5 }, ...session });
    emit({ type: "user", isSynthetic: true, message: { role: "user", content: "This session is being continued from a previous conversation. Summary: (fake)" }, ...session });
  }
  emit({ ...line, isReplay: true });
  emit({ type: "result", subtype: "success", is_error: false, num_turns: 0, result: "", local_command: "compact", ...session });
}
// The prompt is the first line; the lines already behind it wait for the end of the action.
while ((inbox.length === 0 || plan.noPrompt) && !inputClosed) await arrival();
const behind = inbox.splice(1);
if (plan.activity) {
  const modelAt = args.indexOf("--model");
  emit({ type: "system", subtype: "init", cwd: process.cwd(), session_id: usageSession, tools: ["Bash", "Read"], model: modelAt >= 0 ? args[modelAt + 1] : "fake-model", permissionMode: "default" });
}
take("prompt");
inbox.push(...behind);
while (plan.awaitLine && inbox.length === 0 && !inputClosed) await arrival();

// Call the agent tools, as `use` says, on a connection of its own.
async function withTools(use) {
  const { url, headers } = JSON.parse(mcpConfig).mcpServers.sameboard;
  const client = new Client({ name: "fake-agent", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  await use(client);
  await client.close();
}
async function callAsk(question, client) {
  if (client === undefined) return withTools((c) => callAsk(question, c));
  const result = await client.callTool({
    name: "ask",
    arguments: {
      question,
      ...(plan.askKind !== undefined && { kind: plan.askKind }),
      ...(plan.decisions !== undefined && { decisions: plan.decisions }),
      ...(plan.askAttachments !== undefined && { attachments: plan.askAttachments }),
    },
  });
  note("ask", { result });
}

// What it makes before it calls a tool: files it then attaches.
for (const [path, data] of Object.entries(plan.write ?? {})) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, Buffer.from(data, "base64"));
}

const pullRequests = plan.pullRequests ?? [];
const notes = plan.notes ?? [];
const calls = plan.calls ?? [];
if (plan.ask !== undefined || pullRequests.length > 0 || notes.length > 0 || calls.length > 0) {
  await withTools(async (client) => {
    for (const text of notes) {
      const result = await client.callTool({ name: "note", arguments: { text } });
      note("note", { result });
    }
    // Each link is registered with `pull_request` before asking, as the routine says.
    for (const link of pullRequests) {
      const result = await client.callTool({ name: "pull_request", arguments: { url: link } });
      note("pull_request", { result });
    }
    // Any other tool, by name, in order: what a lead does with its slices' asks before it waits again.
    for (const call of calls) {
      const result = await client.callTool({ name: call.name, arguments: call.arguments });
      note("call", { name: call.name, result });
    }
    const times = plan.ask === undefined ? 0 : Number(plan.askTimes ?? 1);
    for (let i = 0; i < times; i++) await callAsk(plan.ask, client);
  });
}

// The limits of the subscription: one `rate_limit_event` line, at the end of the turn, or at its
// start, before its sleep, with `limitsFirst`.
function limitsLine() {
  const first = Object.entries(plan.limits)[0];
  emit({
    type: "rate_limit_event",
    rate_limit_info: { status: "allowed", resetsAt: first?.[1]?.resetsAt, rateLimitType: first?.[0], isUsingOverage: false, unifiedWindows: plan.limits },
  });
}
if (plan.limits !== undefined && plan.limitsFirst) limitsLine();

// The action, in steps with `activity`: true when an interrupt cut it short, as `action`.
const STEPS = [
  { text: "Looking at the files.", name: "Bash", input: { command: "ls -la", description: "List the files" }, result: "total 0" },
  { text: "Reading the notes.", name: "Read", input: { file_path: "notes/missing.md" }, result: "<tool_use_error>File does not exist.</tool_use_error>", failed: true },
  { text: "Writing it down.", name: "mcp__sameboard__note", input: { text: "halfway" }, result: "Recorded." },
];
async function work(ms) {
  if (!plan.activity) return action(ms);
  for (const [i, step] of STEPS.entries()) {
    const id = `toolu_fake_${runIndex + 1}_${i + 1}`;
    said([{ type: "text", text: step.text }, { type: "tool_use", id, name: step.name, input: step.input }]);
    if (await action(ms / STEPS.length)) return true;
    toolResult(id, step.result, step.failed === true);
    // As Claude Code does when an action ends: the lines that came meanwhile, each answered.
    for (const text of take("message")) said([{ type: "text", text: `Got your message: ${text}` }]);
  }
  return false;
}

if (await work(Number(plan.sleepMs ?? 0))) {
  // A new turn, with every line there is, until one is not cut short.
  do {
    while (inbox.length === 0 && !inputClosed) await arrival();
    if (inbox.length === 0) process.exit(1); // as Claude Code does when its last turn was interrupted
    take("message");
  } while (await action(Number(plan.sleepAfterMs ?? 0)));
  if (plan.askAfter !== undefined) await callAsk(plan.askAfter);
}
// Stopped in its late turn, which it must have recorded: with a handler, a signal waits for the code
// between the result line and that record to finish. Exits as Claude Code does on SIGTERM.
if (plan.lateTurn) process.on("SIGTERM", () => process.exit(143));
turnOver = true;
process.stdout.write(`fake agent output (run ${runIndex + 1})\n`);
if (!plan.lateTurn) take("message");
// The size of its conversation, as Claude Code gives it: on its last reply of the main thread.
if (plan.size !== undefined) {
  const total = Number(plan.size);
  const read = Math.floor(total * 0.9);
  const reply = (parent, model, usage) =>
    emit({ type: "assistant", parent_tool_use_id: parent, message: { model, role: "assistant", content: [{ type: "text", text: "fake reply" }], usage } });
  reply(null, "fake-model", { input_tokens: 3, cache_read_input_tokens: read, cache_creation_input_tokens: total - read - 3, output_tokens: 20 });
  reply("toolu_fake_subagent", "fake-model", { input_tokens: 5, cache_read_input_tokens: 27_000, cache_creation_input_tokens: 500, output_tokens: 10 });
  reply(null, "<synthetic>", { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 });
}
// The limits of the subscription, as Claude Code gives them several times in a run.
if (plan.limits !== undefined && !plan.limitsFirst) limitsLine();
// The end of a turn on the limit, as Claude Code writes it: the limit rejected, then its own reply saying so.
if (reached !== undefined) {
  const windows = reached.rateLimitType !== undefined && reached.resetsAt !== undefined
    ? { unifiedWindows: { [reached.rateLimitType]: { utilization: 1, resetsAt: reached.resetsAt, status: "rejected", surpassedThreshold: 1 } } }
    : {};
  emit({ type: "rate_limit_event", rate_limit_info: { ...reached, ...windows } });
  emit({
    type: "assistant",
    message: { model: "<synthetic>", role: "assistant", type: "message", content: [{ type: "text", text: LIMIT_TEXT }], usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
    parent_tool_use_id: null,
    error: "rate_limit",
    is_api_error_message: true,
    api_error_status: 429,
    api_error: "usage_limit_reached",
    api_error_params: { rate_limit_info: reached },
    api_error_type: "rate_limit_error",
  });
}
if (plan.noResult) {
  note("end");
  process.exit(Number(plan.exit ?? 0));
}
result();
// The turn is over. A line still to take starts a new turn, input closed or not.
for (;;) {
  if (inbox.length > 0) {
    take("late");
    // The new turn is work too: it lasts a while, unless the process is stopped first.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    result();
  } else if (inputClosed) break;
  else await arrival();
}
if (plan.lingers) {
  // Stopped at last, it exits as Claude Code does on SIGTERM: by itself, with code 143.
  process.on("SIGTERM", () => process.exit(143));
  await new Promise(() => setInterval(() => undefined, 1000));
}
note("end");
process.exit(Number(plan.exit ?? 0));
