#!/usr/bin/env node
// A stand-in for `caffeinate -i -w <pid>` in tests (SWITCH_KEEP_AWAKE_CMD). Appends "start <pid>" to
// FAKE_KEEP_AWAKE_RECORD, stays until it is terminated, then appends "end". It never keeps anything awake.
import { appendFileSync } from "node:fs";

const record = process.env.FAKE_KEEP_AWAKE_RECORD;
const note = (line) => record && appendFileSync(record, line + "\n");
note(`start ${process.argv[2]}`);
process.on("SIGTERM", () => {
  note("end");
  process.exit(0);
});
setInterval(() => {}, 1 << 30);
