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
  MAX_REPLY,
  NotYourCommentError,
  recordPostedReply,
  REPLY_FOOTER,
  replyBody,
  ReplyTextError,
  replyTarget,
} from "../src/core/index.js";
import { reviewCommentsOn, SETTING_OPTIONS, setSetting } from "../src/core/settings.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_REPLY_TRIED, BEFORE_REVIEW_COMMENTS } from "./asks.js";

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
  it("is an on/off option under Pull requests, at user and repository level, on by default (slice 3)", () => {
    expect(SETTING_OPTIONS.find((o) => o.key === "review.comments")).toMatchObject({
      kind: "onoff",
      default: true,
      defaultText: "on",
      levels: ["user", "repository"],
      group: "Pull requests",
    });
    expect(reviewCommentsOn(db, ONE)).toBe(true);
    setSetting(db, "review.comments", "off", { level: "user" });
    expect(reviewCommentsOn(db, ONE)).toBe(false);
    setSetting(db, "review.comments", "on", { level: "repository", repository: "acme/widgets" });
    expect(reviewCommentsOn(db, ONE)).toBe(true);
    expect(reviewCommentsOn(db, "https://github.com/acme/other/pull/1")).toBe(false);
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
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 51 });
    expect(listPullRequests(db, 1)).toHaveLength(1);
    expect(recordReviewComments(db, pr, [])).toEqual({ first: true, added: 0 });
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });

  it("adds when a reply was tried as a schema step, the comments kept and no reply left tried", () => {
    const { pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("T1", [comment(1, "Use a map.")])]);
    db.exec(BEFORE_REPLY_TRIED);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 51 });
    expect(db.prepare("SELECT github_id, reply_tried_at FROM review_comments").all()).toEqual([{ github_id: 1, reply_tried_at: null }]);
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
        { path: "README.md", line: null, outdated: false, comments: [{ githubId: 2, author: "alice", body: "file", isNew: true, posted: false }] },
        {
          path: "src/a.ts",
          line: 3,
          outdated: false,
          comments: [
            { githubId: 1, author: "alice", body: "before", isNew: false, posted: false },
            { githubId: 3, author: "alice", body: "after", isNew: true, posted: false },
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

describe("replies attn posted (slice 3 of main#248)", () => {
  /** A task whose comment 2 in thread T1 (after comment 1, there before) was sent to its agent. */
  function sent(): { task: number; pr: number } {
    const ids = handedBack();
    recordReviewComments(db, ids.pr, [thread("T1", [comment(1, "before")])]);
    recordReviewComments(db, ids.pr, [thread("T1", [comment(1, "before"), comment(2, "why?")])]);
    expect(sendReviewComments(db, ids.pr, 0, answer)).toMatchObject({ sent: true, comments: 1 });
    return ids;
  }
  const reply = (githubId: number, body = `Because.\n\n${REPLY_FOOTER}`) => ({ githubId, author: "alice", body, createdAt: `2026-12-15T10:00:${String(githubId).padStart(2, "0")}Z` });

  it("reply_comment's body: trimmed, the footer added once after a blank line, the limit counted without it", () => {
    expect(replyBody("  Done.  ")).toBe(`Done.\n\n${REPLY_FOOTER}`);
    expect(replyBody(`Done.\n\n${REPLY_FOOTER}`)).toBe(`Done.\n\n${REPLY_FOOTER}`);
    expect(replyBody("x".repeat(MAX_REPLY))).toBe(`${"x".repeat(MAX_REPLY)}\n\n${REPLY_FOOTER}`);
    expect(() => replyBody("x".repeat(MAX_REPLY + 1))).toThrow(ReplyTextError);
    expect(() => replyBody("x".repeat(MAX_REPLY + 1))).toThrow(`The reply is 501 characters long; a reply is at most 500 characters`);
    expect(() => replyBody("   ")).toThrow("The reply is empty");
    expect(() => replyBody(REPLY_FOOTER)).toThrow("The reply is empty");
  });

  it("names as a target only a comment sent to the calling task", () => {
    const { task, pr } = sent();
    expect(replyTarget(db, task, 2)).toEqual({ pullRequestId: pr, url: ONE, githubId: 2, thread: "T1", path: "src/a.ts", line: 3, outdated: false });
    // There before, never sent; unknown; another task's.
    expect(() => replyTarget(db, task, 1)).toThrow(NotYourCommentError);
    expect(() => replyTarget(db, task, 99)).toThrow("Comment 99 was not sent to this task");
    const other = createTask(db, "Other", work, "builder").id;
    expect(() => replyTarget(db, other, 2)).toThrow(NotYourCommentError);
  });

  it("records a reply as attn's own: never told, never marked gone, shown as attn's with a reviewer's later comment", () => {
    const { task, pr } = sent();
    recordPostedReply(db, replyTarget(db, task, 2), reply(3));
    expect(rows(pr)).toMatchObject([{ github_id: 1 }, { github_id: 2, told: 1 }, { github_id: 3, thread: "T1", told: 0, not_sent: null, posted: 1 }]);
    // The next read sees it on GitHub: nothing new; a read that misses it marks nothing.
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(task);
    askDeveloper(db, task, "Answered.", "handback");
    const all = [comment(1, "before"), comment(2, "why?"), reply(3)];
    expect(recordReviewComments(db, pr, [thread("T1", all)])).toEqual({ first: false, added: 0 });
    expect(sendReviewComments(db, pr, 0, answer)).toEqual({ sent: false, reason: "none" });
    recordReviewComments(db, pr, [thread("T1", all.slice(0, 2))]);
    expect(rows(pr)).toMatchObject([{}, {}, { not_sent: null, posted: 1 }]);
    // A reviewer's follow-up is sent with the thread, the reply among it as attn's.
    recordReviewComments(db, pr, [thread("T1", [...all, comment(4, "no, do it anyway")])]);
    expect(sendReviewComments(db, pr, 0, answer)).toMatchObject({ sent: true, comments: 1 });
    expect(told.at(-1)![0]!.comments).toEqual([
      { githubId: 1, author: "alice", body: "before", isNew: false, posted: false },
      { githubId: 2, author: "alice", body: "why?", isNew: false, posted: false },
      { githubId: 3, author: "alice", body: `Because.\n\n${REPLY_FOOTER}`, isNew: false, posted: true },
      { githubId: 4, author: "alice", body: "no, do it anyway", isNew: true, posted: false },
    ]);
  });

  it("marks a reply the check read first as attn's own", () => {
    const { task, pr } = sent();
    recordReviewComments(db, pr, [thread("T1", [comment(1, "before"), comment(2, "why?"), reply(3)])]);
    expect(rows(pr)).toMatchObject([{}, {}, { github_id: 3, posted: 0, not_sent: null }]);
    recordPostedReply(db, replyTarget(db, task, 2), reply(3));
    expect(rows(pr)).toMatchObject([{}, {}, { github_id: 3, posted: 1, told: 0, not_sent: null }]);
    expect(rows(pr)).toHaveLength(3);
  });

  it("replies in a file comment's thread as in a line's", () => {
    const { task, pr } = handedBack();
    recordReviewComments(db, pr, []);
    recordReviewComments(db, pr, [thread("F1", [comment(5, "mention it")], { path: "README.md", line: null })]);
    sendReviewComments(db, pr, 0, answer);
    const target = replyTarget(db, task, 5);
    expect(target).toMatchObject({ thread: "F1", path: "README.md", line: null });
    recordPostedReply(db, target, reply(6));
    expect(rows(pr)).toMatchObject([{ github_id: 5 }, { github_id: 6, thread: "F1", posted: 1 }]);
  });
});
