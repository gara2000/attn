#!/usr/bin/env node
// A stand-in for `claude` in tests. Records how it was called, optionally calls
// the `ask` tool, optionally sleeps, and exits with the code in FAKE_AGENT_EXIT (default 0).
//   FAKE_AGENT_RECORD     file to append one JSON line to (at start, after each ask, at end);
//                         the start line carries the --mcp-config file's contents
//   FAKE_AGENT_ASK        a question: read the file after --mcp-config and call `ask` with it
//   FAKE_AGENT_ASK_TIMES  how many times to call `ask` (default 1)
//   FAKE_AGENT_SLEEP_MS   how long to run before exiting
//   FAKE_AGENT_EXIT       exit code
import { appendFileSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
const record = process.env.FAKE_AGENT_RECORD;
const note = (event, extra = {}) => {
  if (!record) return;
  const line = { event, time: Date.now(), args, cwd: process.cwd(), ...extra };
  appendFileSync(record, JSON.stringify(line) + "\n");
};

const configAt = args.indexOf("--mcp-config");
const mcpConfig = configAt >= 0 ? readFileSync(args[configAt + 1], "utf8") : undefined;
note("start", { mcpConfig });

if (process.env.FAKE_AGENT_ASK !== undefined) {
  const config = JSON.parse(mcpConfig);
  const { url, headers } = config.mcpServers.switch;
  const client = new Client({ name: "fake-agent", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const times = Number(process.env.FAKE_AGENT_ASK_TIMES ?? 1);
  for (let i = 0; i < times; i++) {
    const result = await client.callTool({
      name: "ask",
      arguments: { question: process.env.FAKE_AGENT_ASK },
    });
    note("ask", { result });
  }
  await client.close();
}

await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_AGENT_SLEEP_MS ?? 0)));
process.stdout.write("fake agent output\n");
note("end");
process.exit(Number(process.env.FAKE_AGENT_EXIT ?? 0));
