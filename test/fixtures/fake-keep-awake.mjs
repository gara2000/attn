#!/usr/bin/env node
// A stand-in for `caffeinate -i|-s -w <pid>` in tests (SAMEBOARD_KEEP_AWAKE_CMD), given the same arguments.
// Appends "start <its arguments>" to FAKE_KEEP_AWAKE_RECORD, stays until it is terminated, then appends
// "end". It never keeps anything awake.
import { appendFileSync } from "node:fs";

const record = process.env.FAKE_KEEP_AWAKE_RECORD;
const note = (line) => record && appendFileSync(record, line + "\n");
note(`start ${process.argv.slice(2).join(" ")}`);
process.on("SIGTERM", () => {
  note("end");
  process.exit(0);
});
setInterval(() => {}, 1 << 30);
