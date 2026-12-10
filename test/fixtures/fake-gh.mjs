#!/usr/bin/env node
// A stand-in for `gh` in tests. Answers
// `pr view <url> --json state,headRefOid,baseRefName,statusCheckRollup,mergeable` from the JSON file
// named by FAKE_GH_STATES, which a test rewrites as it goes:
//   {"<url>": "OPEN" | "MERGED" | "CLOSED"}   the state alone: no checks, a
//   head commit of forty zeros and the base branch main; or the whole answer, printed as written:
//   {"<url>": {"state": "OPEN", "headRefOid": "…", "statusCheckRollup": [...], "mergeable": "CONFLICTING"}}
//   A url that is absent, or the file itself being absent, makes it fail like gh
//   does (a line on stderr, exit 1)
// and `pr merge <url> --merge|--squash|--rebase --match-head-commit <sha>` from the same file, answering
// as gh did when tried on 2 Dec 2026: refused (a line on stderr, exit 1) when the head
// is not <sha> or the pull request conflicts, else the url's state becomes MERGED in
// the file and nothing is printed; an answer with "mergeFails": "<line>" fails the
// merge with that line on stderr instead, a refusal or not by what the line says.
//   FAKE_GH_RECORD   file to append each call's arguments to, one JSON line each
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_GH_RECORD) appendFileSync(process.env.FAKE_GH_RECORD, JSON.stringify(args) + "\n");

// The prerequisite check (src/daemon/prerequisites.ts): `auth status` exits non-zero when logged out, as gh does.
//   FAKE_GH_LOGGED_OUT   when set, `auth status` fails
if (args[0] === "auth" && args[1] === "status") {
  if (process.env.FAKE_GH_LOGGED_OUT !== undefined) {
    process.stderr.write("You are not logged into any GitHub hosts. To log in, run: gh auth login\n");
    process.exit(1);
  }
  process.stdout.write("github.com\n  ✓ Logged in\n");
  process.exit(0);
}

// The token a confined agent is given (src/daemon/github.ts, ghToken): logged out, it fails as gh does.
//   FAKE_GH_TOKEN   the token printed (default gho_faketoken)
if (args[0] === "auth" && args[1] === "token") {
  if (process.env.FAKE_GH_LOGGED_OUT !== undefined) {
    process.stderr.write("no oauth token found for github.com\n");
    process.exit(1);
  }
  process.stdout.write(`${process.env.FAKE_GH_TOKEN ?? "gho_faketoken"}\n`);
  process.exit(0);
}

// A failed job's log (src/daemon/github.ts, failedCheckLog):
// `run view --job <job> --log-failed -R <owner>/<repo>`, or `run view <run> --log-failed -R …`,
// answered from the JSON file named by FAKE_GH_LOGS: {"<job or run>": "<log>"} prints the log;
// {"<job or run>": {"fails": "<line>"}} fails with that line, as gh does when the run's logs expired;
// an absent key or file fails with "log not found". Logged out (FAKE_GH_LOGGED_OUT), it fails as gh does.
if (args[0] === "run" && args[1] === "view") {
  if (process.env.FAKE_GH_LOGGED_OUT !== undefined) {
    process.stderr.write("To get started with GitHub CLI, please run:  gh auth login\n");
    process.exit(4);
  }
  const key = args[2] === "--job" ? args[3] : args[2];
  let logs = {};
  try {
    logs = JSON.parse(readFileSync(process.env.FAKE_GH_LOGS, "utf8"));
  } catch {
    // No file: no log.
  }
  const log = logs[key];
  if (!args.includes("--log-failed") || !args.includes("-R") || log === undefined) {
    process.stderr.write(`failed to get run log: log not found\n`);
    process.exit(1);
  }
  if (typeof log === "object") {
    process.stderr.write(`${log.fails}\nsecond line\n`);
    process.exit(1);
  }
  process.stdout.write(log);
  process.exit(0);
}

const [pr, view, url, json, fields] = args;
let state;
let states = {};
try {
  states = JSON.parse(readFileSync(process.env.FAKE_GH_STATES, "utf8"));
  state = states[url];
} catch {
  // No file: fail below.
}
const whole = (s) =>
  typeof s === "string" ? { state: s, headRefOid: "0".repeat(40), baseRefName: "main", statusCheckRollup: [], mergeable: "MERGEABLE" } : s;
if (pr === "pr" && view === "merge" && state !== undefined) {
  const [, , , method, match, sha] = args;
  const now = whole(state);
  const refuse = (line) => {
    process.stderr.write(line + "\nsecond line\n");
    process.exit(1);
  };
  if (!["--merge", "--squash", "--rebase"].includes(method) || match !== "--match-head-commit" || args.length !== 6) refuse("fake gh: unexpected merge arguments");
  if (now.state === "MERGED") process.exit(0);
  if (now.mergeFails !== undefined) refuse(now.mergeFails);
  if (now.state !== "OPEN") refuse("GraphQL: Pull Request is closed (mergePullRequest)");
  if (now.headRefOid !== sha) refuse("GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)");
  if (now.mergeable === "CONFLICTING") refuse("GraphQL: Pull Request has merge conflicts (mergePullRequest)");
  states[url] = typeof state === "string" ? "MERGED" : { ...state, state: "MERGED" };
  writeFileSync(process.env.FAKE_GH_STATES, JSON.stringify(states));
  process.exit(0);
}
if (pr !== "pr" || view !== "view" || json !== "--json" || fields !== "state,headRefOid,baseRefName,statusCheckRollup,mergeable" || state === undefined) {
  process.stderr.write("fake gh: could not resolve to a PullRequest\nsecond line\n");
  process.exit(1);
}
const answer = whole(state);
process.stdout.write(JSON.stringify(answer) + "\n");
