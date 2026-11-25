#!/usr/bin/env node
// A stand-in for `claude` in tests. Records how it was called, optionally sleeps,
// and exits with the code in FAKE_AGENT_EXIT (default 0).
//   FAKE_AGENT_RECORD    file to append one JSON line to (at start and at end)
//   FAKE_AGENT_SLEEP_MS  how long to run before exiting
//   FAKE_AGENT_EXIT      exit code
import { appendFileSync } from "node:fs";

const record = process.env.FAKE_AGENT_RECORD;
const note = (event) => {
  if (!record) return;
  const line = { event, time: Date.now(), args: process.argv.slice(2), cwd: process.cwd() };
  appendFileSync(record, JSON.stringify(line) + "\n");
};

note("start");
await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_AGENT_SLEEP_MS ?? 0)));
process.stdout.write("fake agent output\n");
note("end");
process.exit(Number(process.env.FAKE_AGENT_EXIT ?? 0));
