// The comments on the lines and files of a task's pull request (slice 2 of main#248): what the
// store records of each read of GitHub's review threads, and when the new ones are sent to the
// task's agent as an automatic answer, under the CI nudge's rules. The daemon's side, with the
// fake gh, is in test/daemon.test.ts ("comments on lines and files").
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  approvePullRequest,
  askDeveloper,
  claimNextReadyTask,
  createTask,
  getTask,
  listConversation,
  listPullRequests,
  openDatabase,
  pauseTask,
  recordPullRequestStatus,
  recordReviewComments,
  registerPullRequest,
  requestPause,
  sendReviewComments,
  stopReadingReviewComments,
  type ReviewThread,
  type ToldThread,
} from "../src/core/index.js";
import { reviewCommentsOn, SETTING_OPTIONS, setSetting } from "../src/core/settings.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_REVIEW_COMMENTS } from "./asks.js";

const ONE = "https://github.com/acme/widgets/pull/1";
const HEAD = "abc1234" + "0".repeat(33);

let home: string;
let work: string;
let db: DatabaseSync;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "attn-review-comments-")));
  process.env.ATTN_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.ATTN_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

/** A task whose agent registered pull request ONE and handed back; returns the pull request's id. */
function handedBack(): { task: number; pr: number } {
  const task = createTask(db, "Widgets", work, "builder").id;
  claimNextReadyTask(db);
  const { pullRequest } = registerPullRequest(db, task, ONE);
  recordPullRequestStatus(db, pullRequest.id, { state: "open", head: HEAD, base: "main" });
  askDeveloper(db, task, "Done, please check.", "handback");
  return { task, pr: pullRequest.id };
}

const comment = (githubId: number, body: string) => ({ githubId, author: "alice", body, createdAt: `2026-12-15T10:00:${String(githubId).padStart(2, "0")}Z` });
const thread = (id: string, comments: ReviewThread["comments"], more: Partial<ReviewThread> = {}): ReviewThread => ({
  id,
  resolved: false,
  outdated: false,
  path: "src/a.ts",
  line: 3,
  comments,
  ...more,
});
const rows = (pr: number) =>
  db.prepare("SELECT github_id, thread, body, told_at IS NOT NULL AS told, not_sent, posted FROM review_comments WHERE pull_request_id = ? ORDER BY github_id").all(pr);
const told: ToldThread[][] = [];
const answer = (threads: ToldThread[]) => {
  told.push(threads);
  return `told ${threads.length}`;
};
beforeEach(() => {
  told.length = 0;
});

describe("the setting review.comments", () => {
  it("is an on/off option under Pull requests, at user and repository level, off by default", () => {
    expect(SETTING_OPTIONS.find((o) => o.key === "review.comments")).toMatchObject({
      kind: "onoff",
      default: false,
      levels: ["user", "repository"],
      group: "Pull requests",
    });
    expect(reviewCommentsOn(db, ONE)).toBe(false);
    setSetting(db, "review.comments", "on", { level: "user" });
    expect(reviewCommentsOn(db, ONE)).toBe(true);
    setSetting(db, "review.comments", "off", { level: "repository", repository: "acme/widgets" });
    expect(reviewCommentsOn(db, ONE)).toBe(false);
    expect(reviewCommentsOn(db, "https://github.com/acme/other/pull/1")).toBe(true);
  });
});

describe("recording the comments read", () => {
  it("records those there at the first read as never to be told, and the later ones to be told", () => {
    const { pr } = handedBack();
    expect(recordReviewComments(db, pr, [thread("T1", [comment(1, "old")])])).toEqual({ first: true, added: 0 });
    expect(recordReviewComments(db, pr, [thread("T1", [comment(1, "old"), comment(2, "new")])])).toEqual({ first: false, added: 1 });
    expect(rows(pr)).toEqual([
      { github_id: 1, thread: "T1", body: "old", told: 0, not_sent: "existing", posted: 0 },
      { github_id: 2, thread: "T1", body: "new", told: 0, not_sent: null, posted: 0 },
    ]);
  });

  it("counts a first read with no comment as a first read", () => {
    const { pr } = handedBack();
    expect(recordReviewComments(db, pr, [])).toEqual({ first: true, added: 0 });
    expect(recordReviewComments(db, pr, [thread("T1", [comment(1, "new")])])).toEqual({ first: false, added: 1 });
  });

  it("never tells a comment of a resolved thread, nor one not yet told whose thread was resolved or which is gone", () => {
    const { pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "a")]), thread("T2", [comment(2, "b")]), thread("T3", [comment(3, "c")], { resolved: true })]);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "a")], { resolved: true })]);
    expect(rows(pr).map((r) => (r as { not_sent: string | null }).not_sent)).toEqual(["resolved", "deleted", "resolved"]);
    expect(sendReviewComments(db, pr, 0, answer)).toEqual({ sent: false, reason: "none" });
  });

  it("keeps an edit's text, and never tells a comment again for it", () => {
    const { pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "first")])]);
    expect(sendReviewComments(db, pr, 0, answer)).toMatchObject({ sent: true });
    expect(recordReviewComments(db, pr, [thread("T1", [comment(1, "edited")])])).toEqual({ first: false, added: 0 });
    expect(rows(pr)).toMatchObject([{ body: "edited", told: 1 }]);
  });

  it("starts again with a first read once the setting was off: what came meanwhile is not told", () => {
    const { pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "untold")])]);
    stopReadingReviewComments(db, pr);
    expect(recordReviewComments(db, pr, [thread("T1", [comment(1, "untold"), comment(2, "while off")])])).toEqual({ first: true, added: 0 });
    expect(rows(pr).map((r) => (r as { not_sent: string | null }).not_sent)).toEqual(["existing", "existing"]);
  });

  it("is a schema step that upgrades a store from before it, every pull request kept and read afresh", () => {
    const { pr } = handedBack();
    db.exec(BEFORE_REVIEW_COMMENTS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 43 });
    expect(listPullRequests(db, 1)).toHaveLength(1);
    expect(recordReviewComments(db, pr, [])).toEqual({ first: true, added: 0 });
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("sending the new comments", () => {
  it("waits for the quiet moment after the newest one", () => {
    const { pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "a")])]);
    expect(sendReviewComments(db, pr, 60_000, answer)).toEqual({ sent: false, reason: "quiet" });
    expect(told).toEqual([]);
  });

  it("answers the open ask with every thread holding a new comment, its earlier ones too, and tells each once", () => {
    const { task, pr } = handedBack();
    recordReviewComments(db, pr, [thread("T1", [comment(1, "before")])]);
    recordReviewComments(db, pr, [
      thread("T1", [comment(1, "before"), comment(3, "after")]),
      thread("T2", [comment(2, "file")], { path: "README.md", line: null }),
    ]);
    expect(sendReviewComments(db, pr, 0, answer)).toEqual({ sent: true, taskId: task, label: `${task}-1`, comments: 2, withdrawn: [] });
    expect(told).toEqual([
      [
        { path: "README.md", line: null, outdated: false, comments: [{ author: "alice", body: "file", isNew: true }] },
        {
          path: "src/a.ts",
          line: 3,
          outdated: false,
          comments: [
            { author: "alice", body: "before", isNew: false },
            { author: "alice", body: "after", isNew: true },
          ],
        },
      ],
    ]);
    expect(getTask(db, task).state).toBe("ready");
    expect(listConversation(db, task).at(-1)).toMatchObject({ kind: "developer", body: "told 2" });
    expect(sendReviewComments(db, pr, 0, answer)).toEqual({ sent: false, reason: "none" });
  });

  it("holds them while the task has no open ask: its agent at work, or paused", () => {
    const { task, pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "a")])]);
    // At work: answered by the developer, claimed again.
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(task);
    expect(sendReviewComments(db, pr, 0, answer)).toEqual({ sent: false, reason: "not-waiting" });
    // Paused: in Attention with no open ask.
    db.prepare("INSERT INTO messages (task_id, kind, body, answers) SELECT task_id, 'developer', 'go on', id FROM messages WHERE task_id = ? AND kind = 'question'").run(task);
    requestPause(db, task);
    expect(pauseTask(db, task)).toBe(true);
    expect(getTask(db, task).state).toBe("attention");
    expect(sendReviewComments(db, pr, 0, answer)).toEqual({ sent: false, reason: "not-waiting" });
    expect(rows(pr)).toMatchObject([{ told: 0, not_sent: null }]);
    // Its next ask takes them.
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(task);
    askDeveloper(db, task, "Next.", "question");
    expect(sendReviewComments(db, pr, 0, answer)).toMatchObject({ sent: true, comments: 1 });
  });

  it("withdraws the task's approval, as a message does", () => {
    const { task, pr } = handedBack();
    approvePullRequest(db, task);
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "a")])]);
    expect(sendReviewComments(db, pr, 0, answer)).toMatchObject({ sent: true, withdrawn: ["acme/widgets#1"] });
    expect(listPullRequests(db, task)[0]!.approvedHead).toBeNull();
    expect(listConversation(db, task).filter((m) => m.kind === "system").at(-1)!.body).toBe(
      "Approval of acme/widgets#1 withdrawn: comments left on acme/widgets#1 were sent to its agent",
    );
  });
});
