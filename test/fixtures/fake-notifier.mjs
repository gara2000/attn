#!/usr/bin/env node
// A stand-in for the notifier in tests (SWITCH_NOTIFY_CMD). Appends its arguments (the title
// and the message) as one JSON line to FAKE_NOTIFIER_RECORD, and exits with the code in
// FAKE_NOTIFIER_EXIT (default 0).
import { appendFileSync } from "node:fs";

const record = process.env.FAKE_NOTIFIER_RECORD;
if (record) appendFileSync(record, JSON.stringify(process.argv.slice(2)) + "\n");
process.exit(Number(process.env.FAKE_NOTIFIER_EXIT ?? 0));
