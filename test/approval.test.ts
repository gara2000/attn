// Approving a pull request (ADR 0009, decision 2; first slice): the approval on the
// pull request's row, its refusals, what withdraws and what dismisses it, the Attention
// rule, and the same from the command line and the page's API.
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ApprovalRefusedError,
  approvePullRequest,
  askDeveloper,
  askResolution,
  carryApproval,
  claimNextReadyTask,
  closeTask,
  countOpenTasks,
  createTask,
  dismissalReason,
  dismissApproval,
  getTask,
  listConversation,
  listOpenAsks,
  listPaused,
  listPullRequests,
  mergeQueues,
  mergeQueuePlaces,
  ordinal,
  queuePlaceWords,
  recordMergeWait,
  recordMerged,
  recordMergeRefusal,
  openDatabase,
  openPullRequestsOfOpenTasks,
  pauseTask,
  recordPullRequestStatus,
  registerPullRequest,
  requestPause,
  startChecksWait,
  TaskIsClosedError,
  tasksWaitingToMerge,
  tellTask,
  UnknownTaskError,
  waitsToMerge,
  withdrawApproval,
  type AskKind,
  checksTimeLimitMinutes,
} from "../src/core/index.js";
import { startPageListener } from "../src/daemon/page.js";
import { RUN_HOME } from "./run-home.js";
import { keyedFetch, pageKey } from "./page-key.js";
import { BEFORE_APPROVAL } from "./asks.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const ONE = "https://github.com/acme/widgets/pull/1";
const TWO = "https://github.com/acme/widgets/pull/2";
const HEAD = "abc1234" + "0".repeat(33);
const NEXT = "def5678" + "1".repeat(33);

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-approval-")));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  // A git repository: a task that opens pull requests is a feature, which needs one.
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

/** A task whose agent registered these pull requests and asked (a hand-back unless said otherwise); the daemon has seen each head. */
function handedBack(links: string[] = [ONE], kind: AskKind = "handback"): number {
  const id = createTask(db, "Widgets", work, "builder").id;
  expect(claimNextReadyTask(db)).toMatchObject({ id });
  for (const link of links) {
    const { pullRequest } = registerPullRequest(db, id, link);
    recordPullRequestStatus(db, pullRequest.id, { state: "open", head: HEAD, base: "main" });
  }
  askDeveloper(db, id, "Done, please check.", kind);
  return id;
}
const systemLines = (id: number) => listConversation(db, id).filter((m) => m.kind === "system").map((m) => m.body);
const waitingIds = () => [...listOpenAsks(db).map((a) => a.taskId), ...listPaused(db).map((p) => p.taskId)];
const pr = (id: number, n = 0) => listPullRequests(db, id)[n]!;

describe("the schema step", () => {
  it("adds the head, the base and the approval to the pull requests of an existing store, empty, with a backup", () => {
    const id = createTask(db, "old", work, "builder").id;
    registerPullRequest(db, id, ONE);
    db.exec(BEFORE_APPROVAL);
    const before = db.prepare("SELECT * FROM pull_requests").all();
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 55 });
    expect(db.prepare("SELECT * FROM pull_requests").all()).toEqual(
      before.map((row) => ({
        ...row,
        head: null,
        base: null,
        approved_head: null,
        approved_at: null,
        merge_refused: null,
        resolution_from: null,
        resolution_asked_at: null,
        merge_wait: null,
        checks_wait_from: null,
        conflict_sent_head: null,
        comments_read_at: null,
      })),
    );
    expect(pr(id)).toMatchObject({ number: 1, head: null, base: null, approvedHead: null, approvedAt: null });
    expect(readdirSync(join(home, "backups"))[0]).toMatch(/^sameboard-v26-/);
  });
});

describe("the merge queues (ADR 0009, decision 3)", () => {
  const THREE = "https://github.com/acme/gadgets/pull/1";
  const approveAt = (id: number, at: string) => {
    approvePullRequest(db, id);
    db.prepare("UPDATE pull_requests SET approved_at = ? WHERE task_id = ?").run(at, id);
  };
  const queues = () => mergeQueues(db).map((queue) => queue.map((p) => p.url));

  it("are one per repository and base branch, oldest approval first, of approved open pull requests of open tasks", () => {
    const one = handedBack([ONE]);
    const two = handedBack([TWO]);
    const three = handedBack([THREE]);
    const four = handedBack(["https://github.com/acme/widgets/pull/4"]);
    const five = handedBack(["https://github.com/acme/widgets/pull/5"]);
    handedBack(["https://github.com/acme/widgets/pull/6"]); // Not approved: in no queue.
    recordPullRequestStatus(db, pr(four).id, { state: "open", base: "release" });
    approveAt(two, "2026-12-02T10:00:00.000Z");
    approveAt(one, "2026-12-02T10:00:01.000Z");
    approveAt(three, "2026-12-02T10:00:02.000Z");
    approveAt(four, "2026-12-02T10:00:03.000Z");
    approveAt(five, "2026-12-02T10:00:04.000Z");
    expect(queues()).toEqual([[TWO, ONE, "https://github.com/acme/widgets/pull/5"], [THREE], ["https://github.com/acme/widgets/pull/4"]]);
    // An approval given again goes to the back; a closed task's and a merged one leave.
    withdrawApproval(db, two);
    approvePullRequest(db, two);
    closeTask(db, five, "dropped");
    recordMerged(db, pr(three).id, HEAD);
    expect(queues()).toEqual([[ONE, TWO], ["https://github.com/acme/widgets/pull/4"]]);
  });

  it("give each approved pull request its place, and the head what it waits for, in words", () => {
    const one = handedBack([ONE]);
    const two = handedBack([TWO]);
    const three = handedBack([THREE]);
    const four = handedBack(["https://github.com/acme/widgets/pull/4"]);
    handedBack(["https://github.com/acme/widgets/pull/5"]); // Not approved: no place.
    approveAt(one, "2026-12-02T10:00:00.000Z");
    approveAt(two, "2026-12-02T10:00:01.000Z");
    approveAt(three, "2026-12-02T10:00:02.000Z");
    approveAt(four, "2026-12-02T10:00:03.000Z");
    const words = () => {
      const places = mergeQueuePlaces(db);
      return [one, two, three, four, 5].map((id) => {
        const place = places.get(pr(id).id);
        return place === undefined ? null : queuePlaceWords(place);
      });
    };
    expect(words()).toEqual(["next to merge", "2nd to merge", "next to merge", "3rd to merge", null]);
    // A wait is of the approval of that commit only.
    recordMergeWait(db, pr(one).id, NEXT, "checks");
    expect(words()).toEqual(["next to merge", "2nd to merge", "next to merge", "3rd to merge", null]);
    for (const [wait, said] of [
      ["checks", "waiting for CI"],
      ["github", "waiting for GitHub"],
      ["conflict", "conflicts with its base"],
      ["resolving", "resolving conflicts"],
      ["agent", "waiting for its agent"],
      ["merging", "merging"],
    ] as const) {
      recordMergeWait(db, pr(one).id, HEAD, wait);
      expect(words()[0]).toBe(said);
    }
    expect(mergeQueuePlaces(db).get(pr(one).id)).toEqual({ taskId: one, place: 1, wait: "merging" });
    // Merged: the others move up, and what the old second waited for is not known yet.
    recordMerged(db, pr(one).id, HEAD);
    expect(words()).toEqual([null, "next to merge", "next to merge", "2nd to merge", null]);
    // Withdrawn and approved again: to the back, its wait forgotten; dismissed: no place.
    recordMergeWait(db, pr(two).id, HEAD, "checks");
    withdrawApproval(db, two);
    approvePullRequest(db, two);
    expect(words()).toEqual([null, "2nd to merge", "next to merge", "next to merge", null]);
    expect(db.prepare("SELECT merge_wait FROM pull_requests WHERE id = ?").get(pr(two).id)).toEqual({ merge_wait: null });
    dismissApproval(db, pr(four).id, HEAD, "why");
    expect(words()).toEqual([null, "next to merge", "next to merge", null, null]);
  });

  it("write a place as it is said", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101].map(ordinal)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st",
    ]);
  });

  it("records a merge with a line in the conversation, once", () => {
    const id = handedBack();
    approvePullRequest(db, id);
    recordMerged(db, pr(id).id, HEAD);
    recordMerged(db, pr(id).id, HEAD);
    expect(pr(id).state).toBe("merged");
    expect(systemLines(id)).toEqual(["Approved acme/widgets#1 at abc1234", "Merged acme/widgets#1 at abc1234, the commit approved"]);
  });

  it("remembers a first refused merge in the store, says the second, and forgets with the approval", () => {
    const id = handedBack();
    expect(recordMergeRefusal(db, pr(id).id, HEAD)).toBeUndefined(); // Not approved.
    approvePullRequest(db, id);
    expect(recordMergeRefusal(db, pr(id).id, NEXT)).toBeUndefined(); // Not the commit approved.
    expect(recordMergeRefusal(db, pr(id).id, HEAD)).toBe("first");
    db.close();
    db = openDatabase(); // A restart of the daemon.
    expect(recordMergeRefusal(db, pr(id).id, HEAD)).toBe("second");
    withdrawApproval(db, id);
    approvePullRequest(db, id);
    expect(recordMergeRefusal(db, pr(id).id, HEAD)).toBe("first");
    dismissApproval(db, pr(id).id, HEAD, "why");
    approvePullRequest(db, id);
    expect(recordMergeRefusal(db, pr(id).id, HEAD)).toBe("first");
  });
});

describe("the resolution of a conflicting head of queue (task 103)", () => {
  it("answers the open ask once per approval, carries the approval to the merge commit, and forgets with the approval", () => {
    const id = handedBack();
    expect(askResolution(db, pr(id).id, HEAD, "resolve")).toEqual({ asked: false, reason: "gone" }); // Not approved.
    approvePullRequest(db, id);
    expect(askResolution(db, pr(id).id, HEAD, "resolve")).toEqual({ asked: true, label: `${id}-1` });
    expect(getTask(db, id).state).toBe("ready");
    expect(pr(id)).toMatchObject({ approvedHead: HEAD, resolutionFrom: HEAD });
    expect(pr(id).resolutionAskedAt).not.toBeNull();
    expect(askResolution(db, pr(id).id, HEAD, "resolve")).toEqual({ asked: false, reason: "gone" }); // One attempt.
    expect(carryApproval(db, pr(id).id, NEXT, HEAD, "main")).toBe(false); // Not the commit it started from.
    expect(carryApproval(db, pr(id).id, HEAD, NEXT, "main")).toBe(true);
    const approvedAt = pr(id).approvedAt;
    expect(pr(id)).toMatchObject({ approvedHead: NEXT, resolutionFrom: HEAD, approvedAt });
    expect(systemLines(id).at(-1)).toBe(
      "Resolution of acme/widgets#1 accepted: merge commit def5678 of main on abc1234, the commit approved; the approval is carried to it. " +
        `It is git's own merge, which reports no conflicted file: https://github.com/acme/widgets/commit/${NEXT}`,
    );
    expect(askResolution(db, pr(id).id, NEXT, "resolve")).toEqual({ asked: false, reason: "gone" });
    dismissApproval(db, pr(id).id, NEXT, "why");
    expect(pr(id)).toMatchObject({ approvedHead: null, resolutionFrom: null, resolutionAskedAt: null });
  });

  it("names the conflicted files in the line of a carried resolution", () => {
    const id = handedBack();
    approvePullRequest(db, id);
    askResolution(db, pr(id).id, HEAD, "resolve");
    expect(carryApproval(db, pr(id).id, HEAD, NEXT, "main", ["a.ts", "b.ts"])).toBe(true);
    expect(systemLines(id).at(-1)).toMatch(/Outside the conflicted files \(a\.ts, b\.ts\) it is git's own merge; inside them it was not checked: /);
  });

  it("says why the agent cannot be sent: at work, failed, or no open question", () => {
    const id = handedBack();
    approvePullRequest(db, id);
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(id);
    expect(askResolution(db, pr(id).id, HEAD, "resolve")).toEqual({ asked: false, reason: "working" });
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(id);
    expect(askResolution(db, pr(id).id, HEAD, "resolve")).toEqual({ asked: false, reason: "failed" });
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(id);
    tellTask(db, id, "an answer"); // Answers the open ask, and withdraws the approval.
    approvePullRequest(db, id);
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(id);
    expect(askResolution(db, pr(id).id, HEAD, "resolve")).toEqual({ asked: false, reason: "no-open-ask" });
  });

  it("claims the run of a resolution before an older answer and a new task", () => {
    const other = handedBack([TWO], "question");
    const id = handedBack();
    createTask(db, "new", work, "builder");
    tellTask(db, other, "an older answer");
    approvePullRequest(db, id);
    askResolution(db, pr(id).id, HEAD, "resolve");
    expect(claimNextReadyTask(db)).toMatchObject({ id, resume: { answer: "resolve" } });
    expect(claimNextReadyTask(db)).toMatchObject({ id: other });
  });
});

describe("what the check records", () => {
  it("keeps the head and the base last seen, and what GitHub did not give stays", () => {
    const id = handedBack();
    expect(pr(id)).toMatchObject({ head: HEAD, base: "main", state: "open" });
    recordPullRequestStatus(db, pr(id).id, { state: "open", head: NEXT });
    expect(pr(id)).toMatchObject({ head: NEXT, base: "main" });
    recordPullRequestStatus(db, pr(id).id, { state: "closed" });
    expect(pr(id)).toMatchObject({ head: NEXT, base: "main", state: "closed" });
    expect(openPullRequestsOfOpenTasks(db)).toEqual([]);
  });
});

describe("approving", () => {
  it("records the head last seen and the time on the pull request, with a line in the conversation", () => {
    const id = handedBack();
    const { pullRequest, added } = approvePullRequest(db, id);
    expect(added).toBe(true);
    expect(pullRequest).toMatchObject({ url: ONE, approvedHead: HEAD });
    expect(Date.parse(pullRequest.approvedAt!)).not.toBeNaN();
    expect(systemLines(id)).toEqual(["Approved acme/widgets#1 at abc1234"]);
    expect(getTask(db, id).state).toBe("attention");
    expect(openPullRequestsOfOpenTasks(db)[0]).toMatchObject({ approvedHead: HEAD });
  });

  it("changes nothing when the commit is already approved", () => {
    const id = handedBack();
    const first = approvePullRequest(db, id).pullRequest;
    expect(approvePullRequest(db, id)).toMatchObject({ added: false, pullRequest: { approvedAt: first.approvedAt } });
    expect(systemLines(id)).toHaveLength(1);
  });

  it("is refused with no head recorded, for a pull request not open, while the agent works, and on a closed or unknown task", () => {
    const fresh = createTask(db, "no head yet", work, "builder").id;
    registerPullRequest(db, fresh, ONE);
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(fresh);
    expect(() => approvePullRequest(db, fresh)).toThrow(/head commit of acme\/widgets#1 is not known yet/);

    const id = handedBack([TWO]);
    recordPullRequestStatus(db, pr(id).id, { state: "closed" });
    expect(() => approvePullRequest(db, id)).toThrow(/has no open pull request to approve/);
    expect(() => approvePullRequest(db, id, 2)).toThrow(/acme\/widgets#2 is closed, not open/);
    recordPullRequestStatus(db, pr(id).id, { state: "open" });

    tellTask(db, id, "one more thing");
    expect(claimNextReadyTask(db)).toMatchObject({ id });
    expect(() => approvePullRequest(db, id)).toThrow(/An agent is working on default#\d+ and may be about to push/);
    expect(() => approvePullRequest(db, id)).toThrow(ApprovalRefusedError);

    askDeveloper(db, id, "again", "handback");
    closeTask(db, id, "dropped");
    expect(() => approvePullRequest(db, id)).toThrow(TaskIsClosedError);
    expect(() => approvePullRequest(db, 99)).toThrow(UnknownTaskError);
    expect(listPullRequests(db, id).every((p) => p.approvedHead === null)).toBe(true);
  });

  it("takes the pull request's number when the task has several open, and refuses without it or with an unknown one", () => {
    const id = handedBack([ONE, TWO]);
    expect(() => approvePullRequest(db, id)).toThrow(
      "default#1 has several: acme/widgets#1, acme/widgets#2. Say which with --pr <number>.",
    );
    expect(() => approvePullRequest(db, id, 7)).toThrow(/no pull request numbered 7: it has acme\/widgets#1, acme\/widgets#2/);
    expect(approvePullRequest(db, id, 2).pullRequest).toMatchObject({ url: TWO, approvedHead: HEAD });
    expect(pr(id, 0).approvedHead).toBeNull();
  });
});

describe("withdrawing", () => {
  it("removes the approval, with a line, and is refused when nothing is approved", () => {
    const id = handedBack();
    expect(() => withdrawApproval(db, id)).toThrow(/has no approved pull request/);
    approvePullRequest(db, id);
    expect(withdrawApproval(db, id).pullRequest).toMatchObject({ url: ONE, approvedHead: null });
    expect(pr(id)).toMatchObject({ approvedHead: null, approvedAt: null });
    expect(systemLines(id)).toEqual(["Approved acme/widgets#1 at abc1234", "Approval of acme/widgets#1 withdrawn by you"]);
    expect(() => withdrawApproval(db, id, 1)).toThrow("acme/widgets#1 is not approved.");
  });

  it("goes with any message to the task, and the result names what was withdrawn", () => {
    const id = handedBack();
    approvePullRequest(db, id);
    const told = tellTask(db, id, "change the colour");
    expect(told).toMatchObject({ outcome: "answered", withdrawn: ["acme/widgets#1"] });
    expect(pr(id).approvedHead).toBeNull();
    expect(systemLines(id).at(-1)).toBe("Approval of acme/widgets#1 withdrawn: you sent a message");
    expect(tellTask(db, id, "and the size")).toMatchObject({ outcome: "kept", withdrawn: [] });
  });
});

describe("dismissing", () => {
  it("removes the approval and says why in the conversation, once, and only for the commit it was read at", () => {
    const id = handedBack();
    approvePullRequest(db, id);
    expect(dismissApproval(db, pr(id).id, NEXT, "not this commit")).toBeUndefined();
    expect(pr(id).approvedHead).toBe(HEAD);
    expect(dismissApproval(db, pr(id).id, HEAD, "the head moved")).toEqual({ taskId: id });
    expect(dismissApproval(db, pr(id).id, HEAD, "the head moved")).toBeUndefined();
    expect(dismissApproval(db, pr(id).id, null, "closed")).toBeUndefined();
    expect(pr(id)).toMatchObject({ approvedHead: null, approvedAt: null });
    expect(systemLines(id)).toEqual(["Approved acme/widgets#1 at abc1234", "Approval dismissed: the head moved"]);
    expect(getTask(db, id).state).toBe("attention");
  });

  it("gives its reason while it is the last thing that happened: not once approved again, withdrawn, or asked anew", () => {
    const id = handedBack();
    expect(dismissalReason(db, id)).toBeNull();
    approvePullRequest(db, id);
    expect(dismissalReason(db, id)).toBeNull();
    dismissApproval(db, pr(id).id, HEAD, "the head moved");
    expect(dismissalReason(db, id)).toBe("the head moved");
    expect(listOpenAsks(db)[0]).toMatchObject({ taskId: id, dismissal: "the head moved" });

    recordPullRequestStatus(db, pr(id).id, { state: "open", head: NEXT });
    expect(approvePullRequest(db, id).pullRequest.approvedHead).toBe(NEXT);
    expect(dismissalReason(db, id)).toBeNull();
    expect(dismissApproval(db, pr(id).id, null, "closed without merging")).toEqual({ taskId: id });
    expect(dismissalReason(db, id)).toBe("closed without merging");

    tellTask(db, id, "fix it");
    claimNextReadyTask(db);
    askDeveloper(db, id, "Fixed.", "handback");
    expect(dismissalReason(db, id)).toBeNull();
    expect(listOpenAsks(db)[0]).toMatchObject({ taskId: id, dismissal: null });
  });
});

describe("the Attention rule", () => {
  it("leaves a task on a hand-back with every open pull request approved out of every list of what waits, and counts it apart", () => {
    const id = handedBack();
    const other = handedBack([TWO]);
    expect(waitingIds()).toEqual([id, other]);
    expect(countOpenTasks(db)).toEqual([{ state: "attention", count: 2 }]);

    approvePullRequest(db, id);
    expect(waitsToMerge(db, id)).toBe(true);
    expect(waitsToMerge(db, other)).toBe(false);
    expect([...tasksWaitingToMerge(db)]).toEqual([id]);
    expect(waitingIds()).toEqual([other]);
    expect(listOpenAsks(db, "handback").map((a) => a.taskId)).toEqual([other]);
    expect(countOpenTasks(db)).toEqual([
      { state: "attention", count: 1 },
      { state: "approved", count: 1 },
    ]);

    dismissApproval(db, pr(id).id, HEAD, "the head moved");
    expect(waitsToMerge(db, id)).toBe(false);
    expect(waitingIds()).toEqual([id, other]);
    expect(countOpenTasks(db)).toEqual([{ state: "attention", count: 2 }]);
  });

  it("still lists a task whose open ask is a question or a plan, and one with an open pull request not approved", () => {
    const question = handedBack([ONE], "question");
    approvePullRequest(db, question);
    const plan = handedBack([ONE], "plan");
    approvePullRequest(db, plan);
    const two = handedBack([ONE, TWO]);
    approvePullRequest(db, two, 1);
    expect(waitingIds()).toEqual([question, plan, two]);
    expect(tasksWaitingToMerge(db).size).toBe(0);

    approvePullRequest(db, two, 2);
    expect(waitingIds()).toEqual([question, plan]);
    // A merged or closed pull request needs no approval; with none left open, nothing waits to merge.
    recordPullRequestStatus(db, pr(two, 0).id, { state: "merged" });
    expect(waitsToMerge(db, two)).toBe(true);
    recordPullRequestStatus(db, pr(two, 1).id, { state: "closed" });
    expect(waitsToMerge(db, two)).toBe(false);
  });

  it("covers a paused task, back in the list after a dismissal with its reason", () => {
    const id = handedBack();
    tellTask(db, id, "go on");
    claimNextReadyTask(db);
    requestPause(db, id);
    pauseTask(db, id);
    expect(listPaused(db).map((p) => p.taskId)).toEqual([id]);
    approvePullRequest(db, id);
    expect(listPaused(db)).toEqual([]);
    expect(waitsToMerge(db, id)).toBe(true);
    dismissApproval(db, pr(id).id, HEAD, "acme/widgets#1 was closed without merging");
    expect(listPaused(db)).toMatchObject([{ taskId: id, dismissal: "acme/widgets#1 was closed without merging" }]);
  });
});

describe("the command line", () => {
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };

  it("approves and unapproves, printing the short hash, and shows it in task show, ask list and status", () => {
    const id = handedBack();
    expect(run("ask", "list").out).toContain(`Ask ${id}-1 · handback`);
    expect(run("task", "approve", String(id))).toEqual({ out: "Approved acme/widgets#1 at abc1234.\n", err: "", code: 0 });
    expect(run("task", "approve", String(id)).out).toBe("Already approved: acme/widgets#1 at abc1234.\n");
    const shown = run("task", "show", String(id)).out;
    expect(shown).toContain(`  ${ONE}  open  approved at abc1234, next to merge\n`);
    expect(shown).toContain("Approved: waits to merge, not for you.\n");
    expect(shown).toContain("Approved acme/widgets#1 at abc1234");
    expect(run("ask", "list").out).toBe("No open asks.\n");
    expect(run("ask", "list", "--kind", "handback").out).toBe("No open handback asks.\n");
    expect(run("status").out).toContain("approved 1\n");
    expect(run("status").out).not.toContain("attention");

    expect(run("task", "unapprove", String(id))).toEqual({ out: "Approval of acme/widgets#1 withdrawn.\n", err: "", code: 0 });
    expect(run("ask", "list").out).toContain(`Ask ${id}-1 · handback`);
    expect(run("task", "show", String(id)).out).not.toContain("approved at");
    expect(run("status").out).toContain("attention 1\n");
  });

  it("lists only the first line of a dismissal holding a diff, the whole of it in task show (task 104)", () => {
    const id = handedBack();
    run("task", "approve", String(id));
    const reason = "the resolution of acme/widgets#1 changes 1 file outside the conflict: g.txt\nCompared with git's own merge:\n+one";
    dismissApproval(db, pr(id).id, HEAD, reason);
    expect(run("ask", "list").out).toContain(
      `Ask ${id}-1 · handback · task default#${id} · Widgets\n    Approval dismissed: the resolution of acme/widgets#1 changes 1 file outside the conflict: g.txt (the rest: sameboard task show default#${id})\n    Done, please check.\n`,
    );
    expect(run("task", "show", String(id)).out).toContain(`Approval dismissed: ${reason}`);
  });

  it("shows in task show each approved pull request's place in its queue, and the head's wait", () => {
    const one = handedBack([ONE]);
    const two = handedBack([TWO]);
    run("task", "approve", String(one));
    run("task", "approve", String(two));
    recordMergeWait(db, pr(one).id, HEAD, "checks");
    expect(run("task", "show", String(one)).out).toContain(`  ${ONE}  open  approved at abc1234, waiting for CI\n`);
    expect(run("task", "show", String(two)).out).toContain(`  ${TWO}  open  approved at abc1234, 2nd to merge\n`);
    recordMerged(db, pr(one).id, HEAD);
    expect(run("task", "show", String(one)).out).toContain(`  ${ONE}  merged  approved at abc1234\n`); // No place once merged.
    expect(run("task", "show", String(two)).out).toContain(`  ${TWO}  open  approved at abc1234, next to merge\n`);
  });

  it("says a message withdrew the approval, and shows a dismissal's reason above the ask", () => {
    const id = handedBack();
    run("task", "approve", String(id));
    dismissApproval(db, pr(id).id, HEAD, "the head of acme/widgets#1 moved");
    expect(run("ask", "list").out).toContain(
      `Ask ${id}-1 · handback · task default#${id} · Widgets\n    Approval dismissed: the head of acme/widgets#1 moved\n    Done, please check.\n`,
    );
    expect(run("task", "show", String(id)).out).toContain("Approval dismissed: the head of acme/widgets#1 moved");
    run("task", "approve", String(id));
    expect(run("task", "tell", String(id), "one more thing").out).toBe(
      `Answered default#${id} (question ${id}-1). Its agent resumes.\nApproval of acme/widgets#1 withdrawn.\n`,
    );
  });

  it("refuses with the reason, and takes --pr", () => {
    const id = handedBack([ONE, TWO]);
    expect(run("task", "approve", String(id))).toEqual({
      out: "",
      err: `default#${id} has several: acme/widgets#1, acme/widgets#2. Say which with --pr <number>.\n`,
      code: 1,
    });
    expect(run("task", "approve", String(id), "--pr", "2").out).toBe("Approved acme/widgets#2 at abc1234.\n");
    expect(run("task", "unapprove", String(id), "--pr", "1")).toMatchObject({ err: "acme/widgets#1 is not approved.\n", code: 1 });
    expect(run("task", "unapprove", String(id)).out).toBe("Approval of acme/widgets#2 withdrawn.\n");
    expect(run("task", "approve", "99")).toMatchObject({ err: "Task 99 does not exist.\n", code: 1 });
    expect(run("task", "approve")).toMatchObject({ err: "Usage: sameboard task approve <task-id> [--pr <number>]\n", code: 1 });
    expect(run("task", "unapprove", String(id), "--pr", "x")).toMatchObject({
      err: "Usage: sameboard task unapprove <task-id> [--pr <number>]\n",
      code: 1,
    });
    expect(run("--help").out).toContain("sameboard task approve <task-id> [--pr <number>]");
  });
});

describe("the page's API", () => {
  let closers: (() => unknown)[] = [];
  afterEach(async () => {
    for (const close of closers.reverse()) await close();
    closers = [];
  });
  async function serve(): Promise<string> {
    const own = openDatabase();
    const page = await startPageListener(own, {
      key: pageKey(),
      port: 0,
      home,
      build: "sameboard 9.9.9 (test)",
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      watch: openDatabase(),
      watchMs: 20,
      awake: () => ({ holding: false, agents: 0 }),
    });
    closers.push(() => own.close(), () => page.close());
    return page.url;
  }
  const fetch = keyedFetch; // the developer's browser, with the page's key
  const get = async (url: string) => (await fetch(url)).json();
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  it("approves and unapproves with POST /api/tasks/<n>/approve and /unapprove, and every reading follows the rule", async () => {
    const id = handedBack();
    const url = await serve();
    expect((await get(`${url}/api/asks`)).map((a: { taskId: number }) => a.taskId)).toEqual([id]);
    expect(await get(`${url}/api/tasks/${id}`)).toMatchObject({
      approved: false,
      dismissal: null,
      pullRequests: [{ url: ONE, number: 1, state: "open", head: HEAD, approvedHead: null, approvedAt: null, queue: null }],
    });
    expect(await get(`${url}/api/tasks`)).toMatchObject([{ id, approved: false, mergeQueue: null }]);

    expect(await post(`${url}/api/tasks/${id}/approve`, {})).toEqual({
      status: 200,
      body: {
        id,
        project: "default",
        pullRequest: {
          url: ONE,
          number: 1,
          state: "open",
          head: HEAD,
          approvedHead: HEAD,
          approvedAt: expect.any(String),
          queue: { place: 1, wait: null, words: "next to merge" },
        },
      },
    });
    expect(await get(`${url}/api/asks`)).toEqual([]);
    recordMergeWait(db, pr(id).id, HEAD, "checks");
    expect(await get(`${url}/api/tasks`)).toMatchObject([{ id, state: "attention", approved: true, mergeQueue: "waiting for CI" }]);
    expect(await get(`${url}/api/tasks/${id}`)).toMatchObject({
      approved: true,
      pullRequests: [{ approvedHead: HEAD, queue: { place: 1, wait: "checks", words: "waiting for CI" } }],
    });
    expect((await get(`${url}/api/status`)).counts).toEqual([{ state: "approved", count: 1 }]);

    dismissApproval(db, pr(id).id, HEAD, "the head moved");
    expect(await get(`${url}/api/asks`)).toMatchObject([{ taskId: id, dismissal: "the head moved" }]);
    expect(await get(`${url}/api/tasks/${id}`)).toMatchObject({ approved: false, dismissal: "the head moved", pullRequests: [{ queue: null }] });
    expect(await get(`${url}/api/tasks`)).toMatchObject([{ id, mergeQueue: null }]);

    expect((await post(`${url}/api/tasks/${id}/approve`, { pr: 1 })).status).toBe(200);
    expect(await post(`${url}/api/tasks/${id}/unapprove`, { pr: 1 })).toMatchObject({
      status: 200,
      body: { pullRequest: { approvedHead: null, approvedAt: null, queue: null } },
    });
    expect(await get(`${url}/api/tasks`)).toMatchObject([{ id, approved: false }]);
  });

  it("refuses as the core does, and says in the reply to a message what it withdrew", async () => {
    const id = handedBack([ONE, TWO]);
    const url = await serve();
    expect(await post(`${url}/api/tasks/${id}/approve`, {})).toEqual({
      status: 409,
      body: { error: `default#${id} has several: acme/widgets#1, acme/widgets#2. Say which with --pr <number>.` },
    });
    expect((await post(`${url}/api/tasks/${id}/unapprove`, {})).status).toBe(409);
    expect((await post(`${url}/api/tasks/99/approve`, {})).status).toBe(404);
    expect((await post(`${url}/api/tasks/${id}/approve`, { pr: "1" })).status).toBe(400);
    expect((await post(`${url}/api/tasks/${id}/approve`, { other: 1 })).status).toBe(400);

    await post(`${url}/api/tasks/${id}/approve`, { pr: 1 });
    await post(`${url}/api/tasks/${id}/approve`, { pr: 2 });
    expect(await post(`${url}/api/tasks/${id}/messages`, { text: "one more thing" })).toEqual({
      status: 200,
      body: { outcome: "answered", label: `${id}-1`, id, project: "default", state: "ready", withdrawn: ["acme/widgets#1", "acme/widgets#2"] },
    });
  });
});

describe("the time an approved head of queue waits for its checks (task 104)", () => {
  it("is recorded once per approval, cleared with it, and starts afresh on a carried resolution", () => {
    const id = handedBack();
    expect(startChecksWait(db, pr(id).id, HEAD)).toBeUndefined(); // Not approved.
    approvePullRequest(db, id);
    const since = startChecksWait(db, pr(id).id, HEAD)!;
    expect(pr(id).checksWaitFrom).toBe(since);
    expect(startChecksWait(db, pr(id).id, NEXT)).toBeUndefined(); // Not the approved commit.
    db.prepare("UPDATE pull_requests SET checks_wait_from = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(pr(id).id);
    expect(startChecksWait(db, pr(id).id, HEAD)).toBe("2026-01-01T00:00:00.000Z"); // Kept.
    askResolution(db, pr(id).id, HEAD, "resolve");
    carryApproval(db, pr(id).id, HEAD, NEXT, "main");
    expect(pr(id).checksWaitFrom).toBeNull();
    expect(startChecksWait(db, pr(id).id, NEXT)).not.toBe("2026-01-01T00:00:00.000Z");
    dismissApproval(db, pr(id).id, NEXT, "why");
    expect(pr(id).checksWaitFrom).toBeNull();
    approvePullRequest(db, id);
    startChecksWait(db, pr(id).id, NEXT);
    withdrawApproval(db, id);
    expect(pr(id).checksWaitFrom).toBeNull();
  });

  it("is 30 minutes unless the repository says otherwise", () => {
    expect(checksTimeLimitMinutes(db, "https://github.com/acme/widgets/pull/1")).toBe(30);
  });
});
