#!/usr/bin/env node
// A stand-in for `gh` in tests. Answers
// `pr view <url> --json state,headRefOid,baseRefName,statusCheckRollup,mergeable` from the JSON file
// named by FAKE_GH_STATES, which a test rewrites as it goes:
//   {"<url>": "OPEN" | "MERGED" | "CLOSED"}   the state alone: no checks, a
//   head commit of forty zeros and the base branch main; or the whole answer, printed as written:
//   {"<url>": {"state": "OPEN", "headRefOid": "…", "statusCheckRollup": [...], "mergeable": "CONFLICTING"}}
//   A url that is absent, or the file itself being absent, makes it fail like gh
//   does (a line on stderr, exit 1)
//   FAKE_GH_RECORD   file to append each call's arguments to, one JSON line each
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_GH_RECORD) appendFileSync(process.env.FAKE_GH_RECORD, JSON.stringify(args) + "\n");

const [pr, view, url, json, fields] = args;
let state;
try {
  state = JSON.parse(readFileSync(process.env.FAKE_GH_STATES, "utf8"))[url];
} catch {
  // No file: fail below.
}
if (pr !== "pr" || view !== "view" || json !== "--json" || fields !== "state,headRefOid,baseRefName,statusCheckRollup,mergeable" || state === undefined) {
  process.stderr.write("fake gh: could not resolve to a PullRequest\nsecond line\n");
  process.exit(1);
}
const answer =
  typeof state === "string" ? { state, headRefOid: "0".repeat(40), baseRefName: "main", statusCheckRollup: [], mergeable: "MERGEABLE" } : state;
process.stdout.write(JSON.stringify(answer) + "\n");
