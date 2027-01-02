import type { DatabaseSync } from "node:sqlite";
import { openAskFor, tellTask, type Decision, type TellResult } from "../src/core/index.js";

// Schema step 18 copied the asks table into messages and dropped it. A test that
// builds a database at an older version creates the asks table of steps 3 and 4
// (ASKS_TABLE), or, on a database just made at the current version, puts it back
// in place of messages (BACK_TO_ASKS), without the dependencies table of step 22
// and the pause column of step 24, which the upgrade creates again.
export const ASKS_TABLE = `CREATE TABLE asks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id),
    question    TEXT NOT NULL CHECK (length(trim(question)) > 0),
    answer      TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    answered_at TEXT,
    delivered_at TEXT
  );
  CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL;`;
/** Takes a database at the current version back to before step 57, which added `sent_back` and `passed_by_sameboard` to `messages` and the latter to the trigger `messages_passed_once` (task 499). */
export const BEFORE_SENT_BACK = `DROP TRIGGER IF EXISTS messages_passed_once;
  CREATE TRIGGER messages_passed_once BEFORE UPDATE OF passed_at, recommendation ON messages
    WHEN OLD.passed_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'a question is passed on once'); END;
  ALTER TABLE messages DROP COLUMN sent_back; ALTER TABLE messages DROP COLUMN passed_by_sameboard; PRAGMA user_version = 56;`;
/** Takes a database at the current version back to before step 56, which added the lead's `verdict` to `messages` and to the trigger `messages_fixed` (task 430). */
export const BEFORE_VERDICT = `${BEFORE_SENT_BACK} DROP TRIGGER messages_fixed;
  CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes, seen_by, answered_by ON messages
  BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END;
  ALTER TABLE messages DROP COLUMN verdict; PRAGMA user_version = 55;`;
/** Takes a database at the current version back to before step 55, which added `conflict_sent_head` to `pull_requests` (task 412). */
export const BEFORE_CONFLICTS_SENT = `${BEFORE_VERDICT} ALTER TABLE pull_requests DROP COLUMN conflict_sent_head; PRAGMA user_version = 54;`;
/** Takes a database at the current version back to before step 54, which added the phone's lasting troubles to `phone_pairing` (task 359). */
export const BEFORE_PHONE_TROUBLE = `${BEFORE_CONFLICTS_SENT} ALTER TABLE phone_pairing DROP COLUMN conflict_since; ALTER TABLE phone_pairing DROP COLUMN sends_refused_since; PRAGMA user_version = 53;`;
/** Takes a database at the current version back to before step 53, which added the author association of a review comment and the reason `untrusted` (task 371): the table is rebuilt with the narrower CHECK and no `association`, the rows held back left out. */
export const BEFORE_COMMENT_ASSOCIATION = `${BEFORE_PHONE_TROUBLE} CREATE TABLE review_comments_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT, pull_request_id INTEGER NOT NULL REFERENCES pull_requests(id), github_id INTEGER NOT NULL,
    thread TEXT NOT NULL, path TEXT NOT NULL, line INTEGER, outdated INTEGER NOT NULL DEFAULT 0 CHECK (outdated IN (0,1)),
    author TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
    seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), told_at TEXT,
    not_sent TEXT CHECK (not_sent IN ('existing','resolved','deleted')), posted INTEGER NOT NULL DEFAULT 0 CHECK (posted IN (0,1)),
    reply_tried_at TEXT, UNIQUE (pull_request_id, github_id));
  INSERT INTO review_comments_old SELECT id, pull_request_id, github_id, thread, path, line, outdated, author, body, created_at, seen_at, told_at, not_sent, posted, reply_tried_at
    FROM review_comments WHERE not_sent IS NULL OR not_sent <> 'untrusted';
  DROP TABLE review_comments; ALTER TABLE review_comments_old RENAME TO review_comments;
  CREATE INDEX review_comments_thread ON review_comments(pull_request_id, thread, created_at);
  PRAGMA user_version = 52;`;
/** Takes a database at the current version back to before step 52, which widened the kind of a hold to `turns` and `stop` and made `usage.hold-at` and `usage.hold-at-weekly` three numbers (task 345): the table is rebuilt with the narrower CHECK, the rows of those kinds left out, and each setting keeps its first number. */
export const BEFORE_HOLD_LEVELS = `${BEFORE_COMMENT_ASSOCIATION} CREATE TABLE holds_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT, limit_key TEXT NOT NULL CHECK (length(limit_key) > 0), since TEXT NOT NULL, until TEXT NOT NULL,
    told_at TEXT, lifted_at TEXT, kind TEXT NOT NULL DEFAULT 'limit' CHECK (kind IN ('limit', 'threshold')));
  INSERT INTO holds_old SELECT id, limit_key, since, until, told_at, lifted_at, kind FROM holds WHERE kind IN ('limit', 'threshold');
  DROP TABLE holds; ALTER TABLE holds_old RENAME TO holds;
  UPDATE settings SET value = json_extract(value, '$[0]') WHERE key IN ('usage.hold-at', 'usage.hold-at-weekly') AND json_type(value) = 'array';
  PRAGMA user_version = 51;`;
/** Takes a database at the current version back to before step 51, which added the table `phone_asks`, what was sent to the phone (task 321). */
export const BEFORE_PHONE_ASKS = `${BEFORE_HOLD_LEVELS} DROP TABLE phone_asks; PRAGMA user_version = 50;`;
/** Takes a database at the current version back to before step 50, which added the table `phone_pairing`, the phone's pairing with a Telegram bot (task 320). */
export const BEFORE_PHONE_PAIRING = `${BEFORE_PHONE_ASKS} DROP TABLE phone_pairing; PRAGMA user_version = 49;`;
/** Takes a database at the current version back to before step 49, which added the table `custom_types`, the developer's own types of task (task 299). */
export const BEFORE_CUSTOM_TYPES = `${BEFORE_PHONE_PAIRING} DROP TABLE custom_types; PRAGMA user_version = 48;`;
/** Takes a database at the current version back to before step 48, which added when a closed task was last reopened (task 297). */
export const BEFORE_REOPENED = `${BEFORE_CUSTOM_TYPES} ALTER TABLE tasks DROP COLUMN reopened_at; PRAGMA user_version = 47;`;
/** Takes a database at the current version back to before step 47, which added the kind of a hold, a limit's or a threshold's (task 278). */
export const BEFORE_HOLD_KIND = `${BEFORE_REOPENED} ALTER TABLE holds DROP COLUMN kind; PRAGMA user_version = 46;`;
/** Takes a database at the current version back to before step 46, which added the table `holds`, the holds on a limit of the Claude subscription (task 277). */
export const BEFORE_HOLDS = `${BEFORE_HOLD_KIND} DROP TABLE holds; PRAGMA user_version = 45;`;
/** Takes a database at the current version back to before step 45, which added the table `runs`, what each turn consumed (task 272). */
export const BEFORE_RUNS = `${BEFORE_HOLDS} DROP TABLE runs; PRAGMA user_version = 44;`;
/** Takes a database at the current version back to before step 44, which added when a reply to a comment was tried (task 266). */
export const BEFORE_REPLY_TRIED = `${BEFORE_RUNS} ALTER TABLE review_comments DROP COLUMN reply_tried_at; PRAGMA user_version = 43;`;
/** Takes a database at the current version back to before step 43, which added the comments on the lines and files of pull requests. */
export const BEFORE_REVIEW_COMMENTS = `${BEFORE_REPLY_TRIED} DROP TABLE review_comments; ALTER TABLE pull_requests DROP COLUMN comments_read_at; PRAGMA user_version = 42;`;
/** Takes a database at the current version back to before step 42, which added the priority of a task. */
export const BEFORE_PRIORITY = `${BEFORE_REVIEW_COMMENTS} ALTER TABLE tasks DROP COLUMN priority; PRAGMA user_version = 41;`;
/** Takes a database at the current version back to before step 41, which added the attachments of conversation entries. */
export const BEFORE_ATTACHMENTS = `${BEFORE_PRIORITY} DROP TABLE attachments; PRAGMA user_version = 40;`;
/** Takes a database at the current version back to before step 40, which added the limits of the Claude subscription. */
export const BEFORE_CLAUDE_USAGE = `${BEFORE_ATTACHMENTS} DROP TABLE claude_usage; PRAGMA user_version = 39;`;
/** Takes a database at the current version back to before step 39, which added a lead's conversation size and when it was told of its limit. */
export const BEFORE_CONVERSATION_SIZE = `${BEFORE_CLAUDE_USAGE} ALTER TABLE tasks DROP COLUMN limit_told_at; ALTER TABLE tasks DROP COLUMN conversation_tokens; PRAGMA user_version = 38;`;
/** Takes a database at the current version back to before step 38, which added the permission level a task started with. */
export const BEFORE_PERMISSIONS = `${BEFORE_CONVERSATION_SIZE} ALTER TABLE tasks DROP COLUMN permissions; PRAGMA user_version = 37;`;
/** Takes a database at the current version back to before step 37, which added the repository of a task. */
export const BEFORE_REPOSITORY = `${BEFORE_PERMISSIONS} ALTER TABLE tasks DROP COLUMN repository; PRAGMA user_version = 36;`;
/** Takes a database at the current version back to before step 36, which added the table of settings. */
export const BEFORE_SETTINGS = `${BEFORE_REPOSITORY} DROP TABLE settings; PRAGMA user_version = 35;`;

/**
 * Takes a database at the current version back to before step 35, which rebuilt messages for a lead's `waiting` ask and added
 * what a lead writes (passed_at, recommendation, answered_by) and the table of its events: all but the wider CHECK is undone.
 */
export const BEFORE_LEAD = `${BEFORE_SETTINGS} DROP TABLE lead_events; DROP TRIGGER messages_passed_once; DROP TRIGGER messages_fixed;
  ALTER TABLE messages DROP COLUMN recommendation; ALTER TABLE messages DROP COLUMN passed_at; ALTER TABLE messages DROP COLUMN answered_by;
  CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes, seen_by ON messages
  BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END; PRAGMA user_version = 34;`;

/** Takes a database at the current version back to before step 34, which gave every task a type and refuses a task without one. */
export const BEFORE_EVERY_TYPED = `${BEFORE_LEAD} DROP TRIGGER tasks_type_insert; DROP TRIGGER tasks_type_update; PRAGMA user_version = 33;`;

/** Takes a database at the current version back to before step 33, which renamed the types after roles: its tasks get the old names back. */
export const BEFORE_ROLE_NAMES = `${BEFORE_EVERY_TYPED} UPDATE tasks SET type = CASE type
    WHEN 'builder' THEN 'feature' WHEN 'fixer' THEN 'bugfix' WHEN 'investigator' THEN 'investigation' WHEN 'designer' THEN 'design' END
  WHERE type IN ('builder', 'fixer', 'investigator', 'designer'); PRAGMA user_version = 32;`;

/** Takes a database at the current version back to before step 32, which added the time a head of queue started waiting for its checks. */
export const BEFORE_CHECKS_WAIT = `${BEFORE_ROLE_NAMES} ALTER TABLE pull_requests DROP COLUMN checks_wait_from; PRAGMA user_version = 31;`;

/** Takes a database at the current version back to before step 31, which added the title of a task. */
export const BEFORE_TITLE = `${BEFORE_CHECKS_WAIT} ALTER TABLE tasks DROP COLUMN title; PRAGMA user_version = 30;`;

/** Takes a database at the current version back to before step 29, which added the resolution of conflicts to pull requests (and step 30, the head's wait). */
export const BEFORE_RESOLUTION = `${BEFORE_TITLE} ALTER TABLE pull_requests DROP COLUMN merge_wait; ALTER TABLE pull_requests DROP COLUMN resolution_from; ALTER TABLE pull_requests DROP COLUMN resolution_asked_at; PRAGMA user_version = 28;`;

/** Takes a database at the current version back to before step 27, which added the head, the base and the approval to pull requests. */
export const BEFORE_APPROVAL = `${BEFORE_RESOLUTION} ALTER TABLE pull_requests DROP COLUMN merge_refused; ALTER TABLE pull_requests DROP COLUMN head; ALTER TABLE pull_requests DROP COLUMN base;
  ALTER TABLE pull_requests DROP COLUMN approved_head; ALTER TABLE pull_requests DROP COLUMN approved_at; PRAGMA user_version = 26;`;

export const BACK_TO_ASKS = `${BEFORE_APPROVAL} ALTER TABLE tasks DROP COLUMN type; ALTER TABLE tasks DROP COLUMN pause_requested_at; DROP TABLE task_dependencies; DROP TABLE messages; ${ASKS_TABLE}`;

/** Takes a database at the current version back to before step 26, which added `seen_by` to messages (sightings). */
export const BEFORE_SIGHTINGS = `${BEFORE_APPROVAL} DROP TRIGGER messages_fixed; ALTER TABLE messages DROP COLUMN seen_by;
  CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes ON messages
  BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END; PRAGMA user_version = 25;`;

/** Takes a database at the current version back to before step 25, which added the type of a task. */
export const BEFORE_TYPES = `${BEFORE_SIGHTINGS} ALTER TABLE tasks DROP COLUMN type; PRAGMA user_version = 24;`;

/** Takes a database at the current version back to before step 24, which added the pause columns. */
export const BEFORE_PAUSE = `${BEFORE_TYPES} ALTER TABLE tasks DROP COLUMN pause_requested_at;
  DROP TRIGGER messages_fixed; ALTER TABLE messages DROP COLUMN resumes;
  CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent ON messages
  BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END; PRAGMA user_version = 23;`;

/** Takes a database at the current version back to before step 23, which added `urgent` to messages. */
export const BEFORE_URGENT = `${BEFORE_PAUSE} DROP TRIGGER messages_fixed; ALTER TABLE messages DROP COLUMN urgent;
  CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions ON messages
  BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END; PRAGMA user_version = 22;`;

/** One question of the messages table with its answer, in the shape an asks row had; `id` is the question's. */
export interface AskRow {
  id: number;
  task_id: number;
  question: string;
  answer: string | null;
  created_at: string;
  answered_at: string | null;
  delivered_at: string | null;
}

/** Every question with its answer, oldest first, as asks rows read; `where` filters on the question `q`. */
export function askRows(db: DatabaseSync, where = "1"): AskRow[] {
  return db
    .prepare(
      `SELECT q.id, q.task_id, q.body AS question, d.body AS answer, q.created_at,
              d.created_at AS answered_at, d.delivered_at
       FROM messages q LEFT JOIN messages d ON d.answers = q.id
       WHERE q.kind = 'question' AND (${where}) ORDER BY q.id`,
    )
    .all() as unknown as AskRow[];
}

/**
 * Answer the question `askId` the one way there is (ADR 0006): tell its task. Throws
 * when the message was not taken as that question's answer.
 */
export function answerQuestion(db: DatabaseSync, askId: number, text: string): TellResult {
  const q = db.prepare("SELECT task_id FROM messages WHERE id = ? AND kind = 'question'").get(askId) as
    | { task_id: number }
    | undefined;
  if (q === undefined) throw new Error(`No question ${askId}`);
  const told = tellTask(db, q.task_id, text);
  if (told.outcome !== "answered" || openAskFor(db, q.task_id) !== undefined) {
    throw new Error(`The message to task ${q.task_id} was not the answer to question ${askId}`);
  }
  return told;
}

/** Two decisions, the second recommending its second option. */
export const TWO_DECISIONS: Decision[] = [
  {
    title: "How the agent is nudged",
    options: [
      { label: "Switch answers the open ask itself", detail: "No schema change.\nReuses the answer path." },
      { label: "A new nudge concept" },
    ],
    recommended: 1,
  },
  {
    title: "When CI counts as failed",
    options: [{ label: "As soon as any one check fails" }, { label: "When all are done" }, { label: "Never" }],
    recommended: 2,
  },
];
