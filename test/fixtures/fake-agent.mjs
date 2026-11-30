#!/usr/bin/env node
// A stand-in for `claude` in tests. It speaks the open channel's protocol (src/daemon/channel.ts):
// it reads one JSON user line per line of standard input, echoes each line (marked isReplay) when
// it "takes" it, writes a result line when its turn ends, and exits when its input is closed.
// One run: record how it was called, take the first line (the prompt), optionally call the
// `pull_request` tool, then the `ask` tool, optionally sleep, take the lines that came meanwhile
// (as Claude Code does when an action ends), write the result line, wait for its input to close
// and exit with the code in FAKE_AGENT_EXIT (default 0).
//   FAKE_AGENT_RECORD     file to append one JSON line to: "start" (at launch, with the --mcp-config
//                         file's contents), "prompt" (the first line taken, with its text),
//                         "pull_request" and "ask" (with the tool's result), "message" (each later
//                         line taken during the turn, with its text), "late" (a line taken after
//                         the result line, with its text), "end"
//   FAKE_AGENT_ASK        a question: read the file after --mcp-config and call `ask` with it
//   FAKE_AGENT_ASK_TIMES  how many times to call `ask` (default 1)
//   FAKE_AGENT_ASK_KIND   the `kind` to pass to `ask` (default: none)
//   FAKE_AGENT_ASK_DECISIONS  the `decisions` to pass to `ask`, as JSON (default: none)
//   FAKE_AGENT_SLEEP_MS   how long its action lasts, before the turn ends
//   FAKE_AGENT_EXIT       exit code
//   FAKE_AGENT_RUNS       JSON array, one entry per run in order (counted from the record file):
//                         {"ask": "q", "askTimes": n, "askKind": "plan", "decisions": [...], "sleepMs": n, "exit": n,
//                          "pullRequests": ["url", ...]}; when set it
//                         replaces the variables above, so {} asks nothing and exits 0
//                         A run may also have, for the awkward cases:
//                         "errorResult": "text"  its result line is marked as an error, with that text
//                         "noEcho": true         it takes lines without echoing them
//                         "noResult": true       it exits at the end of its turn without a result line
//                         "lateTurn": true       it ends its turn without taking the lines that came
//                                                during its action, then, like Claude Code, starts a
//                                                new turn with them (echo, "late", two seconds of
//                                                work, a second result)
//                         "lingers": true        it does not exit when its input is closed, only on SIGTERM,
//                                                with code 143 as Claude Code does
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
const record = process.env.FAKE_AGENT_RECORD;
// This run's behaviour: its FAKE_AGENT_RUNS entry, else the variables.
const runIndex =
  record && existsSync(record)
    ? readFileSync(record, "utf8").split("\n").filter((l) => l.includes('"event":"start"')).length
    : 0;
const runs = JSON.parse(process.env.FAKE_AGENT_RUNS ?? "null");
const plan = runs
  ? (runs[runIndex] ?? {})
  : {
      ask: process.env.FAKE_AGENT_ASK,
      askTimes: process.env.FAKE_AGENT_ASK_TIMES,
      askKind: process.env.FAKE_AGENT_ASK_KIND,
      decisions: process.env.FAKE_AGENT_ASK_DECISIONS ? JSON.parse(process.env.FAKE_AGENT_ASK_DECISIONS) : undefined,
      sleepMs: process.env.FAKE_AGENT_SLEEP_MS,
      exit: process.env.FAKE_AGENT_EXIT,
    };

const note = (event, extra = {}) => {
  if (!record) return;
  const line = { event, run: runIndex + 1, pid: process.pid, time: Date.now(), args, cwd: process.cwd(), ...extra };
  appendFileSync(record, JSON.stringify(line) + "\n");
};

const configAt = args.indexOf("--mcp-config");
const mcpConfig = configAt >= 0 ? readFileSync(args[configAt + 1], "utf8") : undefined;
note("start", { mcpConfig });

// The input: lines wait in `inbox` until the agent takes them.
const inbox = [];
let inputClosed = false;
let wake = () => undefined;
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (line.trim() !== "") inbox.push(JSON.parse(line));
  wake();
});
input.on("close", () => {
  inputClosed = true;
  wake();
});
const arrival = () => new Promise((resolve) => (wake = resolve));

const emit = (line) => process.stdout.write(JSON.stringify(line) + "\n");
// Take every line that has arrived: echo it, as Claude Code does when it gives it to the model.
const take = (event) => {
  while (inbox.length > 0) {
    const line = inbox.shift();
    if (!plan.noEcho) emit({ ...line, isReplay: true });
    note(event, { text: line.message.content[0].text });
    if (event === "prompt") event = "message";
  }
};
const result = () =>
  emit({
    type: "result",
    subtype: "success",
    is_error: plan.errorResult !== undefined,
    result: plan.errorResult ?? `fake agent done (run ${runIndex + 1})`,
  });

// The prompt is the first line; the lines already behind it wait for the end of the action.
while (inbox.length === 0 && !inputClosed) await arrival();
const behind = inbox.splice(1);
take("prompt");
inbox.push(...behind);

const pullRequests = plan.pullRequests ?? [];
if (plan.ask !== undefined || pullRequests.length > 0) {
  const config = JSON.parse(mcpConfig);
  const { url, headers } = config.mcpServers.switch;
  const client = new Client({ name: "fake-agent", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  // Each link is registered with `pull_request` before asking, as the routine says.
  for (const link of pullRequests) {
    const result = await client.callTool({ name: "pull_request", arguments: { url: link } });
    note("pull_request", { result });
  }
  const times = plan.ask === undefined ? 0 : Number(plan.askTimes ?? 1);
  for (let i = 0; i < times; i++) {
    const result = await client.callTool({
      name: "ask",
      arguments: {
        question: plan.ask,
        ...(plan.askKind !== undefined && { kind: plan.askKind }),
        ...(plan.decisions !== undefined && { decisions: plan.decisions }),
      },
    });
    note("ask", { result });
  }
  await client.close();
}

await new Promise((resolve) => setTimeout(resolve, Number(plan.sleepMs ?? 0)));
process.stdout.write(`fake agent output (run ${runIndex + 1})\n`);
if (!plan.lateTurn) take("message");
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
