// A pull request linked to a human task (slice F of human-tasks#362): the developer links a
// pull request of their own with `sameboard task link`; sameboard follows it as an agent's, it is approved
// in Ready or Doing, the daemon merges it in the queue, and its merge closes the task.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  approvePullRequest,
  ApprovalRefusedError,
  closeTask,
  createTask,
  getTask,
  linkPullRequest,
  listConversation,
  listPullRequests,
  NotHumanTaskError,
  openDatabase,
  PullRequestUrlError,
  recordPullRequestStatus,
  registerPullRequest,
  startTask,
  TaskClosedError,
  tasksClosableByMerge,
} from "../src/core/index.js";
import { setSetting } from "../src/core/settings.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { humanConflictReason } from "../src/daemon/messages.js";
import { RUN_HOME } from "./run-home.js";
import { removeHome } from "./remove-home.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const FAKE_GH = join(import.meta.dirname, "fixtures", "fake-gh.mjs");
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const ONE = "https://github.com/acme/widgets/pull/1";
const TWO = "https://github.com/acme/widgets/pull/2";
const HEAD = "abc1234" + "0".repeat(33);

let home: string;
let work: string;
let db: DatabaseSync;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-human-pr-")));
  work = join(home, "work");
  mkdirSync(work);
  // A builder's task needs a git repository; a human task needs none.
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  removeHome(home);
});

const human = (state: "ready" | "backlog" = "ready") => createTask(db, "Ship the release", work, "human", undefined, state).id;
const builder = (state: "ready" | "backlog" = "backlog") => createTask(db, "Build it", work, "builder", undefined, state).id;
const systemLines = (id: number) => listConversation(db, id).filter((m) => m.kind === "system").map((m) => m.body);
const seen = (taskId: number, url: string, head = HEAD) => {
  const pr = listPullRequests(db, taskId).find((p) => p.url === url)!;
  recordPullRequestStatus(db, pr.id, { state: "open", head, base: "main" });
};

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

// Criterion 1.
describe("linking a pull request", () => {
  it("registers it on an open human task in the Backlog, Ready or Doing; the same link again changes nothing", () => {
    const backlog = human("backlog");
    const ready = human();
    const doing = human();
    startTask(db, doing);
    for (const id of [backlog, ready, doing]) {
      expect(linkPullRequest(db, id, ` ${ONE} `)).toMatchObject({ added: true, pullRequest: { url: ONE, state: "open", number: 1 } });
    }
    expect(linkPullRequest(db, ready, ONE).added).toBe(false);
    linkPullRequest(db, ready, TWO);
    expect(listPullRequests(db, ready).map((p) => p.url)).toEqual([ONE, TWO]);
  });

  it("refuses a task of another type, an address that is not a pull request's, and a closed task", () => {
    const agent = builder();
    expect(() => linkPullRequest(db, agent, ONE)).toThrow(NotHumanTaskError);
    expect(() => linkPullRequest(db, agent, ONE)).toThrow(
      "default#1 is a builder task: its agent registers its own pull requests. sameboard task link is for a task you work yourself.",
    );
    const id = human();
    for (const bad of ["https://github.com/acme/widgets/issues/1", "github.com/acme/widgets/pull/1", "https://github.com/acme/widgets/pull/0"]) {
      expect(() => linkPullRequest(db, id, bad)).toThrow(PullRequestUrlError);
    }
    closeTask(db, id, "done");
    expect(() => linkPullRequest(db, id, ONE)).toThrow(TaskClosedError);
    expect(listPullRequests(db, agent)).toEqual([]);
    expect(listPullRequests(db, id)).toEqual([]);
  });

  it("leaves the agents' registration as it was: a builder registers, a human task is refused", () => {
    const agent = builder();
    expect(registerPullRequest(db, agent, ONE).added).toBe(true);
    expect(() => registerPullRequest(db, human(), ONE)).toThrow("Not registered: this is a human task");
  });

  it("from the CLI: links, says so, says a second time it was already linked, and refuses with the core's words", () => {
    human();
    builder();
    expect(cli("task", "link", "1", ONE)).toEqual({ out: `Linked ${ONE} to default#1: sameboard follows it from the daemon's next check.\n`, err: "", code: 0 });
    expect(cli("task", "link", "1", ONE)).toEqual({ out: `${ONE} was already linked to default#1.\n`, err: "", code: 0 });
    expect(cli("task", "link", "2", ONE)).toEqual({
      out: "",
      err: "default#2 is a builder task: its agent registers its own pull requests. sameboard task link is for a task you work yourself.\n",
      code: 1,
    });
    expect(cli("task", "link", "1", "https://example.com/x")).toMatchObject({ err: expect.stringContaining('"https://example.com/x" is not a pull request link.'), code: 1 });
    expect(cli("task", "link", "1")).toEqual({ out: "", err: "Usage: sameboard task link <task-id> <pull request's address>\n", code: 1 });
    expect(cli("task", "link", "9", ONE)).toMatchObject({ code: 1 });
    expect(cli("task", "show", "1").out).toContain(ONE);
  });
});

// Criteria 3 and 6, in the core.
describe("approving it", () => {
  it("works on a Ready and on a Doing human task, once the head is known", () => {
    const ready = human();
    const doing = human();
    startTask(db, doing);
    linkPullRequest(db, ready, ONE);
    linkPullRequest(db, doing, TWO);
    expect(() => approvePullRequest(db, doing)).toThrow("The head commit of acme/widgets#2 is not known yet");
    seen(ready, ONE);
    seen(doing, TWO);
    expect(approvePullRequest(db, ready)).toMatchObject({ added: true, pullRequest: { approvedHead: HEAD } });
    expect(approvePullRequest(db, doing)).toMatchObject({ added: true, pullRequest: { approvedHead: HEAD } });
    expect(systemLines(doing)).toContain("Approved acme/widgets#2 at abc1234");
    expect(cli("task", "unapprove", String(doing))).toMatchObject({ out: "Approval of acme/widgets#2 withdrawn.\n", code: 0 });
    expect(cli("task", "approve", String(doing))).toMatchObject({ out: "Approved acme/widgets#2 at abc1234.\n", code: 0 });
    expect(getTask(db, doing).state).toBe("doing");
  });

  it("is still refused on an agent's task in Doing", () => {
    const agent = builder();
    registerPullRequest(db, agent, ONE);
    seen(agent, ONE);
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(agent);
    expect(() => approvePullRequest(db, agent)).toThrow(ApprovalRefusedError);
    expect(() => approvePullRequest(db, agent)).toThrow("An agent is working on default#1");
  });
});

// Criteria 4 and 6, in the core.
describe("the merge rule", () => {
  it("lets a merge close a human task in Doing, and still not an agent's task in Doing", () => {
    const doing = human();
    startTask(db, doing);
    const agent = builder();
    linkPullRequest(db, doing, ONE);
    registerPullRequest(db, agent, TWO);
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(agent);
    db.prepare("UPDATE pull_requests SET state = 'merged'").run();
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: doing, url: ONE }]);
  });
});

// Criteria 3, 4 and 5, with the daemon and the fake gh.
describe("the daemon", () => {
  const RUNNING = [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: "" }];
  const PASSED = [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
  const FAILED = [
    { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/acme/widgets/actions/runs/1/job/ci" },
  ];
  const open = (more: object = {}) => ({ state: "OPEN", headRefOid: HEAD, baseRefName: "main", statusCheckRollup: RUNNING, mergeable: "MERGEABLE", ...more });
  const VARIABLES = ["SAMEBOARD_GH_BIN", "FAKE_GH_STATES", "FAKE_GH_RECORD", "FAKE_GH_COMMENTS", "SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RECORD"] as const;
  const saved = Object.fromEntries(VARIABLES.map((k) => [k, process.env[k]]));
  let daemon: Daemon | undefined;
  let states: string;
  let ghRecord: string;
  let comments: string;
  let agentRecord: string;
  let lines: string[];

  beforeEach(() => {
    states = join(home, "gh-states.json");
    ghRecord = join(home, "gh-record.jsonl");
    comments = join(home, "gh-comments.json");
    agentRecord = join(home, "agent-record.jsonl");
    process.env.SAMEBOARD_GH_BIN = FAKE_GH;
    process.env.FAKE_GH_STATES = states;
    process.env.FAKE_GH_RECORD = ghRecord;
    process.env.FAKE_GH_COMMENTS = comments;
    process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
    process.env.FAKE_AGENT_RECORD = agentRecord;
    lines = [];
  });
  afterEach(async () => {
    await daemon?.stop();
    daemon = undefined;
    for (const k of VARIABLES) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const github = (answers: Record<string, unknown>) => writeFileSync(states, JSON.stringify(answers));
  async function start(): Promise<void> {
    const started = await startDaemon({ pollMs: 20, pullRequestCheckMs: 20, print: (l) => lines.push(l), maxAgents: 1, noAskRetries: 0, reviewQuietMs: 0 });
    if ("alreadyRunning" in started) throw new Error("daemon already running");
    daemon = started.daemon;
  }
  async function until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}\n${lines.join("\n")}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  const inDb = <T>(use: (d: DatabaseSync) => T): T => {
    const d = openDatabase();
    try {
      return use(d);
    } finally {
      d.close();
    }
  };
  const stateOf = (id: number) => inDb((d) => getTask(d, id).state);
  const headOf = (id: number) => inDb((d) => listPullRequests(d, id)[0]?.head ?? null);
  const linesOf = (id: number) => inDb((d) => listConversation(d, id).filter((m) => m.kind === "system").map((m) => m.body));
  const merges = (): string[][] =>
    existsSync(ghRecord)
      ? readFileSync(ghRecord, "utf8")
          .split("\n")
          .filter(Boolean)
          .flatMap((l) => {
            try {
              return [JSON.parse(l) as string[]];
            } catch {
              return [];
            }
          })
          .filter((c) => c[0] === "pr" && c[1] === "merge")
      : [];
  const agentStarts = () => (existsSync(agentRecord) ? readFileSync(agentRecord, "utf8").split("\n").filter((l) => l.includes('"event":"start"')).length : 0);
  const pause = () => new Promise((r) => setTimeout(r, 5));

  it("merges the approved pull request of a Doing human task at the approved commit, and closes it as Done", async () => {
    const id = human();
    startTask(db, id);
    linkPullRequest(db, id, ONE);
    github({ [ONE]: open() });
    await start();
    await until(() => headOf(id) === HEAD, "the head to be recorded");
    inDb((d) => approvePullRequest(d, id));
    github({ [ONE]: open({ statusCheckRollup: PASSED }) });
    await until(() => stateOf(id) === "done", "the task to be done");
    expect(merges()).toEqual([["pr", "merge", ONE, "--merge", "--match-head-commit", HEAD]]);
    expect(linesOf(id)).toEqual([
      "Started by you",
      "Approved acme/widgets#1 at abc1234",
      "Merged acme/widgets#1 at abc1234, the commit approved",
      "Closed as Done: pull request merged",
    ]);
    expect(agentStarts()).toBe(0);
  });

  it("closes a Ready human task as Done when its pull request is merged", async () => {
    const id = human();
    linkPullRequest(db, id, ONE);
    github({ [ONE]: open() });
    await start();
    await until(() => headOf(id) === HEAD, "the head to be recorded");
    inDb((d) => approvePullRequest(d, id));
    github({ [ONE]: open({ statusCheckRollup: PASSED }) });
    await until(() => stateOf(id) === "done", "the task to be done");
    expect(linesOf(id).at(-1)).toBe("Closed as Done: pull request merged");
    expect(agentStarts()).toBe(0);
  });

  it("merges in the queue with an agent's task's pull request, oldest approval first", async () => {
    const agent = builder(); // In the Backlog: never started, its pull request registered as by its agent.
    const mine = human();
    startTask(db, mine);
    registerPullRequest(db, agent, ONE);
    linkPullRequest(db, mine, TWO);
    github({ [ONE]: open(), [TWO]: open() });
    await start();
    await until(() => headOf(agent) === HEAD && headOf(mine) === HEAD, "both heads to be recorded");
    inDb((d) => approvePullRequest(d, mine));
    await pause();
    inDb((d) => approvePullRequest(d, agent));
    await until(() => lines.some((l) => l.includes("Task 2: acme/widgets#2 waits to merge: checks are running (ci)")), "the human task's pull request to be the head of the queue");
    github({ [ONE]: open({ statusCheckRollup: PASSED }), [TWO]: open({ statusCheckRollup: PASSED }) });
    await until(() => stateOf(agent) === "done" && stateOf(mine) === "done", "both tasks to be done");
    expect(merges().map((c) => c[2])).toEqual([TWO, ONE]);
  });

  it("sends nothing and starts nothing on a red check or a review comment: the failed check dismisses the approval, as for any task", async () => {
    inDb((d) => setSetting(d, "review.comments", "on", { level: "user" }));
    const id = human();
    startTask(db, id);
    linkPullRequest(db, id, ONE);
    writeFileSync(comments, JSON.stringify({ "acme/widgets#1": [] }));
    github({ [ONE]: open() });
    await start();
    await until(() => headOf(id) === HEAD, "the head to be recorded");
    inDb((d) => approvePullRequest(d, id));
    // A comment from the developer's reviewer, and the check fails.
    const comment = { databaseId: 1, author: { login: "bob" }, authorAssociation: "MEMBER", body: "Rename this.", createdAt: "2026-12-24T10:00:00Z", state: "SUBMITTED" };
    writeFileSync(
      comments,
      JSON.stringify({ "acme/widgets#1": [{ id: "T1", isResolved: false, isOutdated: false, path: "a.ts", line: 3, originalLine: 3, subjectType: "LINE", comments: [comment] }] }),
    );
    github({ [ONE]: open({ statusCheckRollup: FAILED }) });
    await until(() => inDb((d) => (d.prepare("SELECT COUNT(*) AS n FROM review_comments").get() as { n: number }).n) === 1, "the comment to be recorded");
    await until(() => linesOf(id).some((l) => l.startsWith("Approval dismissed: ")), "the approval to be dismissed");
    await new Promise((r) => setTimeout(r, 300)); // Several rounds more, past the quiet moment.
    expect(linesOf(id)).toEqual(["Started by you", "Approved acme/widgets#1 at abc1234", expect.stringContaining("CI failed on acme/widgets#1 at abc1234, the commit approved (ci)")]);
    expect(inDb((d) => d.prepare("SELECT told_at FROM review_comments").all())).toEqual([{ told_at: null }]);
    expect(lines.filter((l) => l.includes("nudged") || l.includes("sent to its agent"))).toEqual([]);
    expect(inDb((d) => listConversation(d, id).filter((m) => m.kind !== "system"))).toEqual([]);
    expect(agentStarts()).toBe(0);
    expect(merges()).toEqual([]);
    expect(stateOf(id)).toBe("doing");
  });

  it("dismisses the approval of a conflicting head of queue with a reason of its own, and the queue goes on", async () => {
    const first = human();
    const second = human();
    startTask(db, first);
    linkPullRequest(db, first, ONE);
    linkPullRequest(db, second, TWO);
    github({ [ONE]: open(), [TWO]: open() });
    await start();
    await until(() => headOf(first) === HEAD && headOf(second) === HEAD, "both heads to be recorded");
    inDb((d) => approvePullRequest(d, first));
    await pause();
    inDb((d) => approvePullRequest(d, second));
    github({ [ONE]: open({ statusCheckRollup: PASSED, mergeable: "CONFLICTING" }), [TWO]: open({ statusCheckRollup: PASSED }) });
    await until(() => stateOf(second) === "done", "the next of the queue to merge");
    expect(linesOf(first)).toContain(`Approval dismissed: ${humanConflictReason("acme/widgets#1", HEAD)}`);
    expect(humanConflictReason("acme/widgets#1", HEAD)).toBe(
      "acme/widgets#1 conflicts with its base at abc1234, and its task is yours: merge the base in yourself, then approve again",
    );
    expect(stateOf(first)).toBe("doing");
    expect(merges().map((c) => c[2])).toEqual([TWO]);
    expect(agentStarts()).toBe(0);
  });
});
