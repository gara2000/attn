#!/usr/bin/env node
// A stand-in for `claude` in tests. Records how it was called, optionally calls
// the `pull_request` tool, then the `ask` tool, optionally sleeps, and exits with the code in FAKE_AGENT_EXIT (default 0).
//   FAKE_AGENT_RECORD     file to append one JSON line to (at start, after each ask, at end);
//                         the start line carries the --mcp-config file's contents
//   FAKE_AGENT_ASK        a question: read the file after --mcp-config and call `ask` with it
//   FAKE_AGENT_ASK_TIMES  how many times to call `ask` (default 1)
//   FAKE_AGENT_ASK_KIND   the `kind` to pass to `ask` (default: none)
//   FAKE_AGENT_ASK_DECISIONS  the `decisions` to pass to `ask`, as JSON (default: none)
//   FAKE_AGENT_SLEEP_MS   how long to run before exiting
//   FAKE_AGENT_EXIT       exit code
//   FAKE_AGENT_RUNS       JSON array, one entry per run in order (counted from the record file):
//                         {"ask": "q", "askTimes": n, "askKind": "plan", "decisions": [...], "sleepMs": n, "exit": n,
//                          "pullRequests": ["url", ...]}; when set it
//                         replaces the variables above, so {} asks nothing and exits 0
//                         A run may also have "errorResult": "text": its last output line is then
//                         a Claude Code result marked as an error, with that text
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
const record = process.env.FAKE_AGENT_RECORD;
const note = (event, extra = {}) => {
  if (!record) return;
  const line = { event, time: Date.now(), args, cwd: process.cwd(), ...extra };
  appendFileSync(record, JSON.stringify(line) + "\n");
};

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

const configAt = args.indexOf("--mcp-config");
const mcpConfig = configAt >= 0 ? readFileSync(args[configAt + 1], "utf8") : undefined;
note("start", { mcpConfig, run: runIndex + 1 });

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
if (plan.errorResult !== undefined) {
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: plan.errorResult }) + "\n");
}
note("end");
process.exit(Number(plan.exit ?? 0));
