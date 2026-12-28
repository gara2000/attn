#!/usr/bin/env node
// A stand-in for the notifier in tests (SAMEBOARD_NOTIFY_CMD). Appends its arguments (the title
// and the message) as one JSON line to FAKE_NOTIFIER_RECORD, and exits with the code in
// FAKE_NOTIFIER_EXIT (default 0). When FAKE_NOTIFIER_ENV_RECORD is set, it also appends the
// SAMEBOARD_NOTIFY_* variables it was given, as one JSON object per line.
import { appendFileSync } from "node:fs";

const record = process.env.FAKE_NOTIFIER_RECORD;
if (record) appendFileSync(record, JSON.stringify(process.argv.slice(2)) + "\n");
const envRecord = process.env.FAKE_NOTIFIER_ENV_RECORD;
if (envRecord) {
  const given = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("SAMEBOARD_NOTIFY_") && k !== "SAMEBOARD_NOTIFY_CMD"));
  appendFileSync(envRecord, JSON.stringify(given) + "\n");
}
process.exit(Number(process.env.FAKE_NOTIFIER_EXIT ?? 0));
