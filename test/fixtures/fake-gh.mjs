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

// The review threads of a pull request (src/daemon/github.ts, reviewThreads):
// `api graphql -f owner=… -f name=… -F number=… [-f after=<cursor>] -f query=<reviewThreads query>`,
// and the rest of one thread's comments, `api graphql -f id=<thread> [-f after=…] -f query=<node query>`,
// answered from the JSON file named by FAKE_GH_COMMENTS:
//   {"pageSize": <n, default 100>, "<owner>/<repo>#<number>": [thread, …] | {"fails": "<line>"}}
// each thread as GitHub's GraphQL gives it, its comments a plain array:
//   {"id": "PRRT_1", "isResolved": false, "isOutdated": false, "path": "a.ts", "line": 3, "originalLine": 3,
//    "subjectType": "LINE" | "FILE", "comments": [{"databaseId": 1, "author": {"login": "alice"}, "body": "…",
//    "authorAssociation": "OWNER" | "MEMBER" | "COLLABORATOR" | "CONTRIBUTOR" | "NONE" | …,
//    "createdAt": "…", "state": "SUBMITTED" | "PENDING"}]}
// (a comment with no authorAssociation is read as GitHub giving none: a stranger's, task 371)
// paged by pageSize, threads and a thread's comments alike, the cursor being the next index.
// An absent key or file answers no thread.
//
// A reply in a thread (src/daemon/github.ts, replyToComment, slice 3 of main#248):
// `api repos/<owner>/<repo>/pulls/<n>/comments/<id>/replies -f body=<text>`, answered as GitHub
// did when tried by slice 1 (task 249): the thread of `<owner>/<repo>#<n>` holding comment <id>
// in FAKE_GH_COMMENTS gets the reply appended (written back to the file, so that the next read
// sees it, under FAKE_GH_LOGIN, default alice: the developer's own login, association OWNER), and the reply is
// printed: {id, in_reply_to_id: <the thread's first comment>, html_url, user: {login}, created_at},
// its id one more than the file's highest. Refused as GitHub refuses (a line on stderr, exit 1):
// an unknown <id> (404), an empty body (422), or every reply when the file has "replyFails": "<line>".
// With "replyHangs": <ms> in the file, the reply is appended as above and the answer printed only
// that many milliseconds later: GitHub took the post, and a shorter time limit runs out first.
// Any other `gh api` call fails: the daemon writes nothing else to GitHub.
if (args[0] === "api" && /^repos\/[^/]+\/[^/]+\/pulls\/\d+\/comments\/\d+\/replies$/.test(args[1] ?? "")) {
  const [, owner, repo, , number, , id] = args[1].split("/");
  const body = args[2] === "-f" && args[3]?.startsWith("body=") && args.length === 4 ? args[3].slice("body=".length) : undefined;
  if (body === undefined) {
    process.stderr.write("fake gh: unexpected reply call\n");
    process.exit(1);
  }
  let file = {};
  try {
    file = JSON.parse(readFileSync(process.env.FAKE_GH_COMMENTS, "utf8"));
  } catch {
    // No file: no comment to reply to.
  }
  if (typeof file.replyFails === "string") {
    process.stderr.write(`${file.replyFails}\n`);
    process.exit(1);
  }
  const threads = Array.isArray(file[`${owner}/${repo}#${number}`]) ? file[`${owner}/${repo}#${number}`] : [];
  const thread = threads.find((t) => (t.comments ?? []).some((c) => c.databaseId === Number(id)));
  if (thread === undefined) {
    process.stderr.write("gh: Parent comment not found (HTTP 404)\n");
    process.exit(1);
  }
  if (body === "") {
    process.stderr.write("gh: Validation Failed (HTTP 422)\n");
    process.exit(1);
  }
  const ids = Object.values(file)
    .filter(Array.isArray)
    .flat()
    .flatMap((t) => (t.comments ?? []).map((c) => c.databaseId));
  const reply = {
    databaseId: Math.max(0, ...ids) + 1,
    author: { login: process.env.FAKE_GH_LOGIN ?? "alice" },
    authorAssociation: "OWNER",
    body,
    createdAt: new Date().toISOString(),
    state: "SUBMITTED",
  };
  thread.comments.push(reply);
  writeFileSync(process.env.FAKE_GH_COMMENTS, JSON.stringify(file));
  if (typeof file.replyHangs === "number") await new Promise((resolve) => setTimeout(resolve, file.replyHangs));
  process.stdout.write(
    JSON.stringify({
      id: reply.databaseId,
      in_reply_to_id: thread.comments[0].databaseId,
      html_url: `https://github.com/${owner}/${repo}/pull/${number}#discussion_r${reply.databaseId}`,
      path: thread.path,
      line: thread.line,
      user: { login: reply.author.login },
      created_at: reply.createdAt,
    }) + "\n",
  );
  process.exit(0);
}
if (args[0] === "api") {
  const vars = {};
  for (let i = 1; i < args.length - 1; i++) {
    if (args[i] === "-f" || args[i] === "-F") {
      const at = args[i + 1].indexOf("=");
      vars[args[i + 1].slice(0, at)] = args[i + 1].slice(at + 1);
      i++;
    }
  }
  // The comparison of a branch with its base (the hand-back check, task 432): answered from
  // FAKE_GH_STATES' entry "compare:<owner>/<repo>", {behindBy, baseSha}, behind by nothing when absent.
  // FAKE_GH_DELAY_MS holds the answer back, to be cut off by the caller's limit.
  const compared = /^repos\/([^/]+\/[^/]+)\/compare\//.exec(args[1] ?? "");
  if (compared !== null) {
    if (process.env.FAKE_GH_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_GH_DELAY_MS)));
    let all = {};
    try {
      all = JSON.parse(readFileSync(process.env.FAKE_GH_STATES, "utf8"));
    } catch {
      // No file: nothing behind.
    }
    const c = all[`compare:${compared[1]}`] ?? {};
    process.stdout.write(JSON.stringify({ behind_by: c.behindBy ?? 0, base_commit: { sha: c.baseSha ?? "1".repeat(40) } }) + "\n");
    process.exit(0);
  }
  if (args[1] !== "graphql" || vars.query === undefined || /mutation/.test(vars.query)) {
    process.stderr.write("fake gh: unexpected api call\nsecond line\n");
    process.exit(1);
  }
  let file = {};
  try {
    file = JSON.parse(readFileSync(process.env.FAKE_GH_COMMENTS, "utf8"));
  } catch {
    // No file: no thread.
  }
  const size = file.pageSize ?? 100;
  const page = (items, after) => {
    const from = after === undefined ? 0 : Number(after);
    const next = from + size;
    return { pageInfo: { hasNextPage: next < items.length, endCursor: next < items.length ? String(next) : null }, nodes: items.slice(from, next) };
  };
  const out = (data) => {
    process.stdout.write(JSON.stringify({ data }) + "\n");
    process.exit(0);
  };
  if (/reviewThreads/.test(vars.query)) {
    const threads = file[`${vars.owner}/${vars.name}#${vars.number}`] ?? [];
    if (!Array.isArray(threads)) {
      process.stderr.write(`${threads.fails}\nsecond line\n`);
      process.exit(1);
    }
    const { pageInfo, nodes } = page(threads, vars.after);
    out({
      repository: {
        pullRequest: { reviewThreads: { pageInfo, nodes: nodes.map((t) => ({ ...t, comments: page(t.comments ?? []) })) } },
      },
    });
  }
  const thread = Object.values(file)
    .filter(Array.isArray)
    .flat()
    .find((t) => t.id === vars.id);
  if (thread === undefined) out({ node: null });
  out({ node: { comments: page(thread.comments ?? [], vars.after) } });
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
