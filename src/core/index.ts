import { DEFAULT_PRIORITY, checkPriority, priorityOfRank, priorityRank, type Priority } from "./priority.js";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { type Stats, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ciNudgeLimit, handBackChecked, mergeMethod, settingValue } from "./settings.js";
import { ATTACHMENT_NEEDS_TEXT, AttachmentError, checkAttachments, type AttachmentInput, type AttachmentKind, type CheckedAttachment } from "./attachments.js";
import { env } from "./env.js";
import { isDaemonProcess, isZombie } from "./processes.js";
import { versionString } from "../version.js";
import { APPROVED } from "./approval.js";
import { checkDecisions, composeAnswer, PicksError, readPicks, type Decision, type Picks } from "./decisions.js";
import { ADR_PREFIX, BRIEF_DOC, DECISION_DOC, deliverableName, FINDINGS_DOC, HUMAN_TYPES, isHuman, isLead, LEAD_TYPES, RENAMED_TYPES, TASK_TYPES, taskType, type Deliverable } from "./task-types.js";
import type { MergeMethod } from "./settings.js";
import { customType, handsBackName, typeNames, typeRules, type TypeRules } from "./custom-types.js";
import { dropRule, type BoardLane, type DropFacts } from "./moves.js";

export * from "./decisions.js";
export * from "./task-types.js";
export * from "./settings.js";
export * from "./attachments.js";
export * from "./priority.js";
export * from "./moves.js";

export type TaskState = "backlog" | "ready" | "doing" | "attention" | "done" | "failed" | "dropped";

/** How a closed task ended: the work accepted, or abandoned. */
export type CloseOutcome = "done" | "dropped";

export interface Task {
  id: number;
  /** Its short name, as given; null: none, and lists name it by the first line of its description (`taskName`). */
  title: string | null;
  description: string;
  state: TaskState;
  createdAt: string;
  sessionId: string | null;
  failureReason: string | null;
  /** Absolute path the agent works in; null for tasks created before directories were recorded. */
  dir: string | null;
  /** The git worktree the agent works in, when the task's directory is in a repository. */
  worktree: string | null;
  /** The worktree's branch; cleared once the daemon deletes it, after the worktree. */
  branch: string | null;
  /** The model the agent runs on, as given to `create`; null: the settings' (`settingValue`), else Claude Code's default. */
  model: string | null;
  /** The name of the project the task belongs to. */
  project: string;
  /** When the task entered its current state, as an ISO timestamp (UTC). */
  stateSince: string;
  /** The task whose agent created this one (`create_task`, `file_triage`); null when the developer did. */
  createdBy: number | null;
  /** Filed by an agent with `file_triage`: a problem it noticed outside its task. Set at creation, never changed. */
  triage: boolean;
  /** The name of the task's type (see task-types.ts); every task has one. */
  type: string;
  /** Its GitHub repository, `owner/repo` in lower case, once the daemon has started it in one; else null. */
  repository: string | null;
  /** The permission level recorded at its first start; null before, and for a task started before levels were recorded (it runs at full). */
  permissions: "confined" | "full" | null;
  /** Whether its agent has ever been started. */
  started: boolean;
  /** Its priority, a level's name (src/core/priority.ts); the store keeps its rank. */
  priority: Priority;
}

// Ordered schema steps. PRAGMA user_version records how many have been applied.
const MIGRATIONS: string[] = [
  `CREATE TABLE tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL CHECK (length(trim(description)) > 0),
    state       TEXT NOT NULL DEFAULT 'ready'
                CHECK (state IN ('ready','doing','attention','done','failed')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `ALTER TABLE tasks ADD COLUMN session_id TEXT;
   ALTER TABLE tasks ADD COLUMN failure_reason TEXT`,
  `CREATE TABLE asks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id),
    question    TEXT NOT NULL CHECK (length(trim(question)) > 0),
    answer      TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    answered_at TEXT
  );
  CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL`,
  // When the daemon handed the answer to the agent.
  `ALTER TABLE asks ADD COLUMN delivered_at TEXT`,
  // Allow 'dropped'. SQLite cannot alter a CHECK, so the table is rebuilt under its
  // own name. Dropping it orphans the asks for a moment; with deferred foreign keys
  // that only counts violations, and reinserting each task takes its asks off the
  // count again, so the commit sees none. (Building a new table and renaming it
  // does not work: the rename leaves the count from the drop in place.) The
  // AUTOINCREMENT high-water mark is carried over so ids are never reused.
  `PRAGMA defer_foreign_keys = ON;
   CREATE TEMP TABLE tasks_copy AS SELECT * FROM tasks;
   CREATE TEMP TABLE tasks_seq AS SELECT seq FROM sqlite_sequence WHERE name = 'tasks';
   DROP TABLE tasks;
   CREATE TABLE tasks (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     description    TEXT NOT NULL CHECK (length(trim(description)) > 0),
     state          TEXT NOT NULL DEFAULT 'ready'
                    CHECK (state IN ('ready','doing','attention','done','failed','dropped')),
     created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     session_id     TEXT,
     failure_reason TEXT
   );
   INSERT INTO tasks (id, description, state, created_at, session_id, failure_reason)
     SELECT id, description, state, created_at, session_id, failure_reason FROM tasks_copy;
   DELETE FROM sqlite_sequence WHERE name = 'tasks';
   INSERT INTO sqlite_sequence (name, seq) SELECT 'tasks', seq FROM tasks_seq;
   DROP TABLE temp.tasks_copy;
   DROP TABLE temp.tasks_seq`,
  // The directory the task's agent works in. Older rows keep NULL: the daemon's directory.
  `ALTER TABLE tasks ADD COLUMN dir TEXT`,
  // The task's git worktree and its branch, recorded by the daemon at the first start.
  `ALTER TABLE tasks ADD COLUMN worktree TEXT;
   ALTER TABLE tasks ADD COLUMN branch TEXT`,
  // The model named at creation. Older rows keep NULL: no choice was made for them.
  `ALTER TABLE tasks ADD COLUMN model TEXT`,
  // Allow 'backlog': a task written but not yet released. Rebuilt the same way as
  // the step that added 'dropped' (see there for why); every column (model included) is kept.
  `PRAGMA defer_foreign_keys = ON;
   CREATE TEMP TABLE tasks_copy AS SELECT * FROM tasks;
   CREATE TEMP TABLE tasks_seq AS SELECT seq FROM sqlite_sequence WHERE name = 'tasks';
   DROP TABLE tasks;
   CREATE TABLE tasks (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     description    TEXT NOT NULL CHECK (length(trim(description)) > 0),
     state          TEXT NOT NULL DEFAULT 'ready'
                    CHECK (state IN ('backlog','ready','doing','attention','done','failed','dropped')),
     created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     session_id     TEXT,
     failure_reason TEXT,
     dir            TEXT,
     worktree       TEXT,
     branch         TEXT,
     model          TEXT
   );
   INSERT INTO tasks (id, description, state, created_at, session_id, failure_reason, dir, worktree, branch, model)
     SELECT id, description, state, created_at, session_id, failure_reason, dir, worktree, branch, model
     FROM tasks_copy;
   DELETE FROM sqlite_sequence WHERE name = 'tasks';
   INSERT INTO sqlite_sequence (name, seq) SELECT 'tasks', seq FROM tasks_seq;
   DROP TABLE temp.tasks_copy;
   DROP TABLE temp.tasks_seq`,
  // The pull requests an agent registered on its task, and what the daemon last
  // learned of each from GitHub.
  `CREATE TABLE pull_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    INTEGER NOT NULL REFERENCES tasks(id),
    url        TEXT NOT NULL,
    state      TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','merged','closed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (task_id, url)
  )`,
  // Projects: every task belongs to exactly one. The default project takes every
  // existing task; it is marked, not named, so renaming it keeps its role, and it
  // can never be archived. `archived_at` is NULL while the project is active.
  // tasks is rebuilt the same way as the step that added 'dropped' (see there for
  // why), because SQLite cannot add a NOT NULL column with a foreign key.
  `CREATE TABLE projects (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     name        TEXT NOT NULL UNIQUE
                 CHECK (length(name) BETWEEN 1 AND 32 AND name NOT GLOB '*[^a-z0-9-]*'),
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     archived_at TEXT,
     is_default  INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
     CHECK (is_default = 0 OR archived_at IS NULL)
   );
   CREATE UNIQUE INDEX projects_one_default ON projects(is_default) WHERE is_default = 1;
   INSERT INTO projects (name, is_default) VALUES ('default', 1);
   PRAGMA defer_foreign_keys = ON;
   CREATE TEMP TABLE tasks_copy AS SELECT * FROM tasks;
   CREATE TEMP TABLE tasks_seq AS SELECT seq FROM sqlite_sequence WHERE name = 'tasks';
   DROP TABLE tasks;
   CREATE TABLE tasks (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     description    TEXT NOT NULL CHECK (length(trim(description)) > 0),
     state          TEXT NOT NULL DEFAULT 'ready'
                    CHECK (state IN ('backlog','ready','doing','attention','done','failed','dropped')),
     created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     session_id     TEXT,
     failure_reason TEXT,
     dir            TEXT,
     worktree       TEXT,
     branch         TEXT,
     model          TEXT,
     project_id     INTEGER NOT NULL REFERENCES projects(id)
   );
   INSERT INTO tasks (id, description, state, created_at, session_id, failure_reason, dir, worktree, branch, model, project_id)
     SELECT id, description, state, created_at, session_id, failure_reason, dir, worktree, branch, model,
            (SELECT id FROM projects WHERE is_default = 1)
     FROM tasks_copy;
   CREATE INDEX tasks_project ON tasks(project_id);
   DELETE FROM sqlite_sequence WHERE name = 'tasks';
   INSERT INTO sqlite_sequence (name, seq) SELECT 'tasks', seq FROM tasks_seq;
   DROP TABLE temp.tasks_copy;
   DROP TABLE temp.tasks_seq`,
  // Docs: titled Markdown texts of a project, attached to one of its tasks or not.
  // Titles are unique within their place: a project's own docs, or one task's docs.
  // A task doc's project is always its task's: the first two triggers refuse a doc
  // that says otherwise, the third carries a task's docs along when it moves. A
  // later step that rebuilds tasks drops tasks_move_docs and must create it again.
  `CREATE TABLE docs (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     project_id INTEGER NOT NULL REFERENCES projects(id),
     task_id    INTEGER REFERENCES tasks(id),
     title      TEXT NOT NULL CHECK (length(trim(title)) > 0),
     body       TEXT NOT NULL CHECK (length(trim(body)) > 0),
     written_by TEXT NOT NULL CHECK (written_by IN ('developer','agent')),
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   );
   CREATE UNIQUE INDEX docs_project_title ON docs(project_id, title) WHERE task_id IS NULL;
   CREATE UNIQUE INDEX docs_task_title ON docs(task_id, title) WHERE task_id IS NOT NULL;
   CREATE INDEX docs_project ON docs(project_id);
   CREATE TRIGGER docs_task_project_insert BEFORE INSERT ON docs
     WHEN NEW.task_id IS NOT NULL
      AND NEW.project_id IS NOT (SELECT project_id FROM tasks WHERE id = NEW.task_id)
   BEGIN SELECT RAISE(ABORT, 'a task doc belongs to its task''s project'); END;
   CREATE TRIGGER docs_task_project_update BEFORE UPDATE OF project_id, task_id ON docs
     WHEN NEW.task_id IS NOT NULL
      AND NEW.project_id IS NOT (SELECT project_id FROM tasks WHERE id = NEW.task_id)
   BEGIN SELECT RAISE(ABORT, 'a task doc belongs to its task''s project'); END;
   CREATE TRIGGER tasks_move_docs AFTER UPDATE OF project_id ON tasks
   BEGIN UPDATE docs SET project_id = NEW.project_id WHERE task_id = NEW.id; END`,
  // The task whose agent created this one (the create_task tool). NULL: the developer did.
  `ALTER TABLE tasks ADD COLUMN created_by INTEGER REFERENCES tasks(id)`,
  // When the task entered its current state. Existing tasks take their creation time;
  // from here on every statement that changes `state` sets it (see setState).
  `ALTER TABLE tasks ADD COLUMN state_since TEXT;
   UPDATE tasks SET state_since = created_at`,
  // A project doc's folder: one optional name, the same form as a project's. A task
  // doc has none. Existing docs keep NULL: no folder.
  `ALTER TABLE docs ADD COLUMN folder TEXT
     CHECK (folder IS NULL OR (task_id IS NULL AND length(folder) BETWEEN 1 AND 32
                               AND folder NOT GLOB '*[^a-z0-9-]*'))`,
  // The mark of a triage task: filed by an agent with the file_triage tool. Only
  // fileTriageTask writes 1, and nothing changes it afterwards.
  `ALTER TABLE tasks ADD COLUMN triage INTEGER NOT NULL DEFAULT 0 CHECK (triage IN (0, 1))`,
  // CI nudges: the head commit the task's agent was last nudged about because a
  // check failed on it, and how many nudges this pull request has had.
  `ALTER TABLE pull_requests ADD COLUMN nudged_head TEXT;
   ALTER TABLE pull_requests ADD COLUMN nudges INTEGER NOT NULL DEFAULT 0`,
  // A task's conversation (ADR 0006): one ordered list of messages, in id order.
  // Kinds: the agent's questions (ask) and notes, the developer's messages, sameboard's
  // own lines. A developer message records the question it answers (NULL: context)
  // and when it was handed to the agent. A question is open while no message answers
  // it; the first trigger keeps one open question per task, as the unique index on
  // asks did; the second lets a message answer only a question of its own task; the
  // third keeps both true by refusing to change what they depend on.
  // asks is copied in, then dropped. Each ask becomes its question (id 2·ask − 1,
  // same time) and, if answered, the answer (id 2·ask, at the answer's time, its
  // delivery mark kept), so a task's conversation reads Q1, A1, Q2… in the order
  // labels count. Nothing references asks and it has no trigger, so no table is
  // rebuilt and no foreign key is deferred.
  `CREATE TABLE messages (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     task_id      INTEGER NOT NULL REFERENCES tasks(id),
     kind         TEXT NOT NULL CHECK (kind IN ('question','note','developer','system')),
     body         TEXT NOT NULL CHECK (length(trim(body)) > 0),
     created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     answers      INTEGER REFERENCES messages(id),
     delivered_at TEXT,
     CHECK (kind = 'developer' OR (answers IS NULL AND delivered_at IS NULL))
   );
   CREATE INDEX messages_task ON messages(task_id, id);
   CREATE UNIQUE INDEX messages_one_answer ON messages(answers) WHERE answers IS NOT NULL;
   INSERT INTO messages (id, task_id, kind, body, created_at)
     SELECT 2 * id - 1, task_id, 'question', question, created_at FROM asks;
   INSERT INTO messages (id, task_id, kind, body, created_at, answers, delivered_at)
     SELECT 2 * id, task_id, 'developer', answer, COALESCE(answered_at, created_at), 2 * id - 1, delivered_at
     FROM asks WHERE answer IS NOT NULL;
   DROP TABLE asks;
   CREATE TRIGGER messages_one_open_question BEFORE INSERT ON messages
     WHEN NEW.kind = 'question' AND EXISTS (
       SELECT 1 FROM messages q WHERE q.task_id = NEW.task_id AND q.kind = 'question'
         AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = q.id))
   BEGIN SELECT RAISE(ABORT, 'a task has at most one open question'); END;
   CREATE TRIGGER messages_answer_own_question BEFORE INSERT ON messages
     WHEN NEW.answers IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM messages q WHERE q.id = NEW.answers AND q.kind = 'question' AND q.task_id = NEW.task_id)
   BEGIN SELECT RAISE(ABORT, 'a message answers only a question of its own task'); END;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // An ask's kind: what the agent wants from the developer (a decision or information,
  // a plan approved, finished work checked). Only a question has one. askDeveloper
  // writes it on every new question; questions asked before keep NULL, read as
  // 'question'. Fixed once written: messages_fixed now covers it too.
  `ALTER TABLE messages ADD COLUMN ask_kind TEXT
     CHECK (ask_kind IS NULL OR (kind = 'question' AND ask_kind IN ('question','plan','handback')));
   DROP TRIGGER messages_fixed;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // When a task's agent first started: set once, by the first claim, and never moved.
  // NULL for a task never claimed, and for tasks started before this step. Read by
  // flowStats only, to tell time not started (Backlog, queue) from the agent's.
  `ALTER TABLE tasks ADD COLUMN started_at TEXT`,
  // The decisions attached to an ask (src/core/decisions.ts), as JSON; NULL: none.
  // Only a question has any. Fixed once written: messages_fixed now covers them too.
  `ALTER TABLE messages ADD COLUMN decisions TEXT
     CHECK (decisions IS NULL OR (kind = 'question' AND json_valid(decisions)));
   DROP TRIGGER messages_fixed;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // Dependencies between tasks (ADR 0007): one row says task_id depends on
  // depends_on, removed with either task. Nothing here says a task is held: that is
  // worked out from these rows and the tasks' states each time (HELD), so it cannot
  // disagree with them. Circles are refused by the core (setDependencies).
  `CREATE TABLE task_dependencies (
     task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     depends_on INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     PRIMARY KEY (task_id, depends_on),
     CHECK (task_id <> depends_on)
   ) WITHOUT ROWID;
   CREATE INDEX task_dependencies_needed ON task_dependencies(depends_on)`,
  // Whether a message was sent to cut in on a working agent (`task tell --now`). Only
  // a developer's context message can be. Fixed once written, as the rest is.
  `ALTER TABLE messages ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0
     CHECK (urgent IN (0, 1) AND (urgent = 0 OR (kind = 'developer' AND answers IS NULL)));
   DROP TRIGGER messages_fixed;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // Pause (ADR 0006, decision 4). The developer's request to pause a working task,
  // waiting for the daemon: every change of state clears it (setState). And whether a
  // message is the one that resumed a paused task: only a developer's plain context
  // message can be, fixed once written.
  `ALTER TABLE tasks ADD COLUMN pause_requested_at TEXT;
   ALTER TABLE messages ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0
     CHECK (resumes IN (0, 1) AND (resumes = 0 OR (kind = 'developer' AND answers IS NULL AND urgent = 0)));
   DROP TRIGGER messages_fixed;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // The type of a task (ADR 0008): the name of one of the types built into sameboard, or
  // NULL for none. The store does not list the types, so it does not check the name.
  `ALTER TABLE tasks ADD COLUMN type TEXT`,
  // A sighting: the agent of another task saw a triage task's problem again and said
  // so (the triage_seen tool). It is a note in the triage task's conversation that
  // records the task whose agent wrote it; NULL: a note by the task's own agent.
  // How often a problem was seen is counted from these rows, never stored. Fixed once
  // written, as the rest is.
  `ALTER TABLE messages ADD COLUMN seen_by INTEGER REFERENCES tasks(id)
     CHECK (seen_by IS NULL OR kind = 'note');
   DROP TRIGGER messages_fixed;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes, seen_by ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // The approval of a pull request (ADR 0009, decision 2): the head commit and base
  // branch the daemon last saw on GitHub, recorded on every round of its check, and
  // the developer's approval, which is of one commit: approved_head (NULL: not
  // approved) and when it was given. Its history is the system lines of the task's
  // conversation; nothing else is stored.
  `ALTER TABLE pull_requests ADD COLUMN head TEXT;
   ALTER TABLE pull_requests ADD COLUMN base TEXT;
   ALTER TABLE pull_requests ADD COLUMN approved_head TEXT;
   ALTER TABLE pull_requests ADD COLUMN approved_at TEXT`,
  // The merge of an approved pull request (ADR 0009, decision 1): the approved commit
  // at which GitHub last refused the merge, so that a second refusal in a row is known
  // after a restart (NULL: none). It goes with the approval: approving, withdrawing
  // and dismissing each clear it.
  `ALTER TABLE pull_requests ADD COLUMN merge_refused TEXT`,
  // The resolution of a conflicting head of queue (ADR 0009, task 103): the approved
  // commit its agent was sent to resolve from, and when. Resolving while it is still
  // the approved commit; resolved once the approval was carried to the merge commit.
  // One attempt per approval: they go with the approval, as merge_refused does.
  `ALTER TABLE pull_requests ADD COLUMN resolution_from TEXT;
   ALTER TABLE pull_requests ADD COLUMN resolution_asked_at TEXT`,
  // The merge queue on the page (ADR 0009): what the head of its queue waits for, as
  // the daemon last saw it on GitHub (a MergeWait; NULL: not seen at the head yet).
  // It goes with the approval: approving, withdrawing and dismissing each clear it.
  `ALTER TABLE pull_requests ADD COLUMN merge_wait TEXT`,
  // The title of a task: a short name for lists and the board, on one line, at most
  // MAX_TASK_TITLE characters. NULL: none was given, and the task is named by the
  // first line of its description (taskName).
  `ALTER TABLE tasks ADD COLUMN title TEXT
     CHECK (title IS NULL OR (length(trim(title)) > 0 AND length(title) <= 80))`,
  // When the approved commit, at the head of its merge queue, first waited for its
  // checks alone (ADR 0009, task 104): `merge.checks-time-limit` minutes after it, checks still
  // running dismiss the approval. It goes with the approval, and starts afresh when the
  // approval is carried to a resolution's merge commit.
  `ALTER TABLE pull_requests ADD COLUMN checks_wait_from TEXT`,
  // The types named after roles (task 136): every task's type renamed, open or closed.
  // Written out rather than taken from RENAMED_TYPES, as a step never changes once shipped.
  `UPDATE tasks SET type = CASE type
     WHEN 'feature' THEN 'builder'
     WHEN 'bugfix' THEN 'fixer'
     WHEN 'investigation' THEN 'investigator'
     WHEN 'design' THEN 'designer'
   END
   WHERE type IN ('feature', 'bugfix', 'investigation', 'design')`,
  // Every task has a type (task 133; supersedes the untyped task of ADR 0008, decision
  // 5). A task that had none gets one: builder when it worked on a branch (it has one,
  // or registered a pull request), investigator otherwise. From now on the store
  // refuses a task with no type; SQLite cannot add NOT NULL to a column in place.
  `UPDATE tasks SET type = CASE
       WHEN branch IS NOT NULL OR EXISTS (SELECT 1 FROM pull_requests p WHERE p.task_id = tasks.id) THEN 'builder'
       ELSE 'investigator' END
     WHERE type IS NULL;
   CREATE TRIGGER tasks_type_insert BEFORE INSERT ON tasks WHEN NEW.type IS NULL
   BEGIN SELECT RAISE(ABORT, 'a task has a type'); END;
   CREATE TRIGGER tasks_type_update BEFORE UPDATE OF type ON tasks WHEN NEW.type IS NULL
   BEGIN SELECT RAISE(ABORT, 'a task has a type'); END`,
  // A slice's ask goes to its lead first (ADR 0010, task 137). messages is rebuilt, as
  // tasks was for a new state (see there for why it is done this way), so that ask_kind
  // allows 'waiting', the ask a lead ends its turn on; every row, index and trigger is
  // kept, and ids are never reused. Three columns come with it. On a question: when its
  // task's lead passed it on to the developer and the lead's recommendation, written
  // together, once. On an answer: the lead's task that wrote it (NULL: the developer, or
  // Sameboard itself). "With its lead" is not stored: it is worked out (WAITS_FOR_LEAD).
  // lead_events is what a lead is told at its next wake: one row per thing that happened
  // to a task it created, written by the core where it happens, stamped told when sameboard
  // answers the lead's waiting ask with it. Its kinds are the core's, not checked here.
  `PRAGMA defer_foreign_keys = ON;
   CREATE TEMP TABLE messages_copy AS SELECT * FROM messages;
   CREATE TEMP TABLE messages_seq AS SELECT seq FROM sqlite_sequence WHERE name = 'messages';
   DROP TABLE messages;
   CREATE TABLE messages (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     task_id        INTEGER NOT NULL REFERENCES tasks(id),
     kind           TEXT NOT NULL CHECK (kind IN ('question','note','developer','system')),
     body           TEXT NOT NULL CHECK (length(trim(body)) > 0),
     created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     answers        INTEGER REFERENCES messages(id),
     delivered_at   TEXT,
     ask_kind       TEXT
                    CHECK (ask_kind IS NULL OR (kind = 'question' AND ask_kind IN ('question','plan','handback','waiting'))),
     decisions      TEXT CHECK (decisions IS NULL OR (kind = 'question' AND json_valid(decisions))),
     urgent         INTEGER NOT NULL DEFAULT 0
                    CHECK (urgent IN (0, 1) AND (urgent = 0 OR (kind = 'developer' AND answers IS NULL))),
     resumes        INTEGER NOT NULL DEFAULT 0
                    CHECK (resumes IN (0, 1) AND (resumes = 0 OR (kind = 'developer' AND answers IS NULL AND urgent = 0))),
     seen_by        INTEGER REFERENCES tasks(id) CHECK (seen_by IS NULL OR kind = 'note'),
     passed_at      TEXT CHECK (passed_at IS NULL OR kind = 'question'),
     recommendation TEXT CHECK ((passed_at IS NULL) = (recommendation IS NULL)),
     answered_by    INTEGER REFERENCES tasks(id)
                    CHECK (answered_by IS NULL OR (kind = 'developer' AND answers IS NOT NULL)),
     CHECK (kind = 'developer' OR (answers IS NULL AND delivered_at IS NULL))
   );
   INSERT INTO messages (id, task_id, kind, body, created_at, answers, delivered_at, ask_kind, decisions, urgent, resumes, seen_by)
     SELECT id, task_id, kind, body, created_at, answers, delivered_at, ask_kind, decisions, urgent, resumes, seen_by
     FROM messages_copy ORDER BY id;
   DELETE FROM sqlite_sequence WHERE name = 'messages';
   INSERT INTO sqlite_sequence (name, seq) SELECT 'messages', seq FROM messages_seq;
   DROP TABLE temp.messages_copy;
   DROP TABLE temp.messages_seq;
   CREATE INDEX messages_task ON messages(task_id, id);
   CREATE UNIQUE INDEX messages_one_answer ON messages(answers) WHERE answers IS NOT NULL;
   CREATE TRIGGER messages_one_open_question BEFORE INSERT ON messages
     WHEN NEW.kind = 'question' AND EXISTS (
       SELECT 1 FROM messages q WHERE q.task_id = NEW.task_id AND q.kind = 'question'
         AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = q.id))
   BEGIN SELECT RAISE(ABORT, 'a task has at most one open question'); END;
   CREATE TRIGGER messages_answer_own_question BEFORE INSERT ON messages
     WHEN NEW.answers IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM messages q WHERE q.id = NEW.answers AND q.kind = 'question' AND q.task_id = NEW.task_id)
   BEGIN SELECT RAISE(ABORT, 'a message answers only a question of its own task'); END;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes, seen_by, answered_by ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END;
   CREATE TRIGGER messages_passed_once BEFORE UPDATE OF passed_at, recommendation ON messages
     WHEN OLD.passed_at IS NOT NULL
   BEGIN SELECT RAISE(ABORT, 'a question is passed on once'); END;
   CREATE TABLE lead_events (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     lead_id    INTEGER NOT NULL REFERENCES tasks(id),
     slice_id   INTEGER NOT NULL REFERENCES tasks(id),
     kind       TEXT NOT NULL,
     message_id INTEGER REFERENCES messages(id),
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     told_at    TEXT
   );
   CREATE INDEX lead_events_lead ON lead_events(lead_id, id)`,
  // Settings (src/core/settings.ts): a row per value set, at a level and for its
  // target: the user (none), a repository by its GitHub name in lower case, a project
  // by its id (kept on rename, gone with the project). The value is JSON text.
  `CREATE TABLE settings (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     level      TEXT NOT NULL CHECK (level IN ('user','repository','project')),
     project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
     repository TEXT CHECK (repository IS NULL OR (length(repository) > 0 AND repository = lower(repository))),
     key        TEXT NOT NULL CHECK (length(key) > 0),
     value      TEXT NOT NULL CHECK (json_valid(value)),
     updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     CHECK ((level = 'user' AND project_id IS NULL AND repository IS NULL)
         OR (level = 'repository' AND project_id IS NULL AND repository IS NOT NULL)
         OR (level = 'project' AND project_id IS NOT NULL AND repository IS NULL))
   );
   CREATE UNIQUE INDEX settings_one ON settings(level, coalesce(project_id, 0), coalesce(repository, ''), key)`,
  // The GitHub repository of a task, `owner/repo` in lower case, as the settings name it:
  // recorded by the daemon from origin's address when it starts the task; NULL until
  // then, and when the task's directory has no GitHub remote.
  `ALTER TABLE tasks ADD COLUMN repository TEXT
     CHECK (repository IS NULL OR (length(repository) > 0 AND repository = lower(repository)))`,
  // The permission level a task's agent runs at (ADR 0013, decision 12): recorded by the
  // daemon at the task's first start, and used by every later run. NULL until then, and
  // for a task that started before this step, which keeps full permissions.
  `ALTER TABLE tasks ADD COLUMN permissions TEXT CHECK (permissions IS NULL OR permissions IN ('confined','full'))`,
  // A lead's conversation and its limit (D2 of lead-optimization#195, task 223): the size
  // of its conversation in tokens at the end of its last run that gave one, and when it
  // was told, at a wake for its slices, that the size is over `lead.conversation-limit`
  // and it will be renewed. Both NULL until then, and always for the other types.
  `ALTER TABLE tasks ADD COLUMN conversation_tokens INTEGER CHECK (conversation_tokens IS NULL OR conversation_tokens >= 0);
   ALTER TABLE tasks ADD COLUMN limit_told_at TEXT`,
  // The limits of the Claude subscription (task 216), one row each, as the agents'
  // output last gave them (src/daemon/channel.ts): Claude Code's own key for the limit,
  // the share of it used (0 to 1), when it starts again and when it was last seen.
  `CREATE TABLE claude_usage (
     key       TEXT PRIMARY KEY CHECK (length(key) > 0),
     used      REAL NOT NULL CHECK (used >= 0),
     resets_at TEXT NOT NULL,
     status    TEXT NOT NULL,
     seen_at   TEXT NOT NULL
   )`,
  // Pictures and PDFs attached to a conversation entry (decision 1 of the Brief of
  // media-support#128, task 243): one row each, its entry, the name its sender gave it,
  // its kind judged by content, its size in bytes. Its content is a file of the home,
  // attachments/<id>, never in the database. Fixed once written, like an entry.
  `CREATE TABLE attachments (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     message_id INTEGER NOT NULL REFERENCES messages(id),
     name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
     kind       TEXT NOT NULL CHECK (kind IN ('image/png','image/jpeg','image/gif','image/webp','application/pdf')),
     size       INTEGER NOT NULL CHECK (size > 0),
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   );
   CREATE INDEX attachments_message ON attachments(message_id, id);
   CREATE TRIGGER attachments_fixed BEFORE UPDATE ON attachments
   BEGIN SELECT RAISE(ABORT, 'an attachment is fixed once written'); END`,
  // The priority of a task (Brief of prioritization#114): its rank, 1 Lowest to 5
  // Highest, 3 Medium for every existing task. The names are in src/core/priority.ts.
  `ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5)`,
  // The comments on the lines and files of a pull request (task 250, slice 2 of main#248),
  // one row each as the daemon read it from GitHub's review threads, comments of a review
  // not yet submitted never recorded: its GitHub id (`databaseId`, what a reply names), its
  // thread, file, line (null for a comment on the whole file; an outdated one's original
  // line), author and text as last read, when GitHub says it was written and when sameboard
  // first saw it (the quiet moment is measured on that), when it was told to the task's
  // agent, or why it never will be (there at sameboard's first read; its thread resolved, or the
  // comment gone, before it was told), and whether sameboard posted it (slice 3).
  // `comments_read_at` on the pull request says when sameboard first read its comments: null
  // means the next read is a first one, whose comments are recorded and not told.
  `CREATE TABLE review_comments (
     id              INTEGER PRIMARY KEY AUTOINCREMENT,
     pull_request_id INTEGER NOT NULL REFERENCES pull_requests(id),
     github_id       INTEGER NOT NULL,
     thread          TEXT NOT NULL,
     path            TEXT NOT NULL,
     line            INTEGER,
     outdated        INTEGER NOT NULL DEFAULT 0 CHECK (outdated IN (0,1)),
     author          TEXT NOT NULL,
     body            TEXT NOT NULL,
     created_at      TEXT NOT NULL,
     seen_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     told_at         TEXT,
     not_sent        TEXT CHECK (not_sent IN ('existing','resolved','deleted')),
     posted          INTEGER NOT NULL DEFAULT 0 CHECK (posted IN (0,1)),
     UNIQUE (pull_request_id, github_id)
   );
   CREATE INDEX review_comments_thread ON review_comments(pull_request_id, thread, created_at);
   ALTER TABLE pull_requests ADD COLUMN comments_read_at TEXT`,
  // When `reply_comment` began posting a reply to this comment and its outcome is not yet
  // recorded (task 266): set just before the post, cleared once the reply is recorded or GitHub
  // refuses it. Left set when the post's time limit ran out, or the daemon stopped mid-post: a
  // comment ending with REPLY_FOOTER read later in its thread is then sameboard's own reply.
  `ALTER TABLE review_comments ADD COLUMN reply_tried_at TEXT`,
  // What each turn of a task's agent consumed (decision 1 and m1 of the Brief of
  // cost-tracking#119, task 272): one row per result line and per model that grew, its
  // share being the session's cumulative figures less the rows already recorded for that
  // session and model (`recordTurnUsage`). `cache_write_tokens` holds the 5-minute and
  // 1-hour writes together; `cost_usd` is Claude Code's estimate at list price. The turn's
  // `num_turns` and `duration_ms` are on one of its rows only, null on the others.
  `CREATE TABLE runs (
     id                 INTEGER PRIMARY KEY AUTOINCREMENT,
     task_id            INTEGER NOT NULL REFERENCES tasks(id),
     session_id         TEXT NOT NULL CHECK (length(session_id) > 0),
     ended_at           TEXT NOT NULL,
     model              TEXT NOT NULL CHECK (length(model) > 0),
     input_tokens       INTEGER NOT NULL CHECK (input_tokens >= 0),
     output_tokens      INTEGER NOT NULL CHECK (output_tokens >= 0),
     cache_read_tokens  INTEGER NOT NULL CHECK (cache_read_tokens >= 0),
     cache_write_tokens INTEGER NOT NULL CHECK (cache_write_tokens >= 0),
     cost_usd           REAL NOT NULL CHECK (cost_usd >= 0),
     num_turns          INTEGER CHECK (num_turns IS NULL OR num_turns >= 0),
     duration_ms        INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0)
   );
   CREATE INDEX runs_session_model ON runs(session_id, model);
   CREATE INDEX runs_task ON runs(task_id)`,
  // The holds of every start on a limit of the Claude subscription (decision 5 of the Brief
  // of cost-tracking#119, task 277): one row per hold, the limit's key as Claude Code names
  // it, since and until when (ISO text), when the developer was told and when it was lifted
  // by hand. A hold acts while it is not lifted and its `until` is ahead (`activeHold`).
  `CREATE TABLE holds (
     id        INTEGER PRIMARY KEY AUTOINCREMENT,
     limit_key TEXT NOT NULL CHECK (length(limit_key) > 0),
     since     TEXT NOT NULL,
     until     TEXT NOT NULL,
     told_at   TEXT,
     lifted_at TEXT
   )`,
  // What a hold is (task 278): `limit`, every start held on a limit reached (task 277), or
  // `threshold`, tasks never started held while a window's share is at or over its setting
  // (`usage.hold-at`, `usage.hold-at-weekly`). The rows before it were all on a limit.
  `ALTER TABLE holds ADD COLUMN kind TEXT NOT NULL DEFAULT 'limit' CHECK (kind IN ('limit', 'threshold'))`,
  // When a closed task was last reopened (decision 5 of the Brief of task-reopen#295,
  // task 297): NULL when never. A merge closes a reopened task only for the pull requests
  // registered after it (`tasksClosableByMerge`).
  `ALTER TABLE tasks ADD COLUMN reopened_at TEXT`,
  // The developer's own types of task (ADR 0016, task 299): one row each, read and written
  // only by src/core/custom-types.ts, which holds their rules and limits. A type hands back
  // a pull request, or a doc titled `doc_title`; `opening` is its opening text ('' for none)
  // and `phases` a JSON array of {title, text}, in order. Nothing on a task refers to a row.
  `CREATE TABLE custom_types (
     name       TEXT PRIMARY KEY CHECK (length(name) > 0),
     icon       TEXT NOT NULL CHECK (length(icon) > 0),
     summary    TEXT NOT NULL CHECK (length(summary) > 0),
     hands_back TEXT NOT NULL CHECK (hands_back IN ('pull-request', 'doc')),
     doc_title  TEXT,
     opening    TEXT NOT NULL DEFAULT '',
     phases     TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     CHECK ((hands_back = 'doc') = (doc_title IS NOT NULL))
   )`,
  // The phone's pairing with a Telegram bot (ADR 0017, task 320): one row, id 1, read and
  // written only by src/core/phone.ts; no row while nothing is set up. The chat paired (its id
  // and first name, when), the bot's username, the pending code (6 digits, its expiry, the wrong
  // attempts; a code voided is NULL with 5 attempts), the last update read and when, when
  // Telegram refused the token, and the text kept while the developer picks its ask (first used
  // by task 322). The token itself is the file telegram.token in the home, never here.
  `CREATE TABLE phone_pairing (
     id               INTEGER PRIMARY KEY CHECK (id = 1),
     chat_id          INTEGER,
     chat_name        TEXT,
     paired_at        TEXT,
     bot_username     TEXT,
     code             TEXT CHECK (code IS NULL OR (length(code) = 6 AND code NOT GLOB '*[^0-9]*')),
     code_expires_at  TEXT,
     code_attempts    INTEGER NOT NULL DEFAULT 0 CHECK (code_attempts >= 0),
     last_update_id   INTEGER,
     last_update_at   TEXT,
     token_refused_at TEXT,
     kept_text        TEXT,
     kept_text_at     TEXT,
     CHECK ((chat_id IS NULL) = (paired_at IS NULL))
   )`,
  // What was sent to the phone (ADR 0017, task 321): one row per ask sent, read and written only
  // by src/core/phone-asks.ts. The ask (messages.id, unique), the chat it went to, when it was
  // chosen and when all its parts were sent, its Telegram message ids in order (JSON, one per part
  // sent so far), how it ended and when, and what slices 5 and 6 use first: the picks in progress
  // (JSON), the comment and its prompt's message id.
  `CREATE TABLE phone_asks (
     id                        INTEGER PRIMARY KEY AUTOINCREMENT,
     message_id                INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
     chat_id                   INTEGER NOT NULL,
     chosen_at                 TEXT NOT NULL,
     sent_at                   TEXT,
     telegram_message_ids      TEXT NOT NULL DEFAULT '[]',
     ended                     TEXT CHECK (ended IS NULL OR ended IN ('phone','elsewhere','lead','closed','gone')),
     ended_at                  TEXT,
     picks                     TEXT,
     comment                   TEXT,
     comment_prompt_message_id INTEGER,
     CHECK ((ended IS NULL) = (ended_at IS NULL))
   )`,
  // Two more kinds of hold (task 345), the levels 2 and 3 of a window's thresholds: `turns`,
  // every start held, answers and retries included, agents at work finishing their turn, and
  // `stop`, the same with every agent
  // at work stopped at once. SQLite cannot widen a CHECK in place, so the table is rebuilt, its
  // rows kept. The settings `usage.hold-at` and `usage.hold-at-weekly` now hold one number per
  // level: a single number stored before is level 1, the other two 100 (never).
  `CREATE TABLE holds_new (
     id        INTEGER PRIMARY KEY AUTOINCREMENT,
     limit_key TEXT NOT NULL CHECK (length(limit_key) > 0),
     since     TEXT NOT NULL,
     until     TEXT NOT NULL,
     told_at   TEXT,
     lifted_at TEXT,
     kind      TEXT NOT NULL DEFAULT 'limit' CHECK (kind IN ('limit', 'threshold', 'turns', 'stop'))
   );
   INSERT INTO holds_new (id, limit_key, since, until, told_at, lifted_at, kind)
     SELECT id, limit_key, since, until, told_at, lifted_at, kind FROM holds;
   DROP TABLE holds;
   ALTER TABLE holds_new RENAME TO holds;
   UPDATE settings SET value = json_array(json(value), 100, 100)
     WHERE key IN ('usage.hold-at', 'usage.hold-at-weekly') AND json_type(value) = 'integer'`,
  // Comments of people who may not write to the repository (task 371): GitHub's author
  // association of each comment (`association`, null for the rows recorded before this step),
  // and a reason of its own why one is never told, `untrusted`. SQLite cannot widen a CHECK in
  // place, so the table is rebuilt, its rows kept as they are: nothing recorded is judged again.
  `CREATE TABLE review_comments_new (
     id              INTEGER PRIMARY KEY AUTOINCREMENT,
     pull_request_id INTEGER NOT NULL REFERENCES pull_requests(id),
     github_id       INTEGER NOT NULL,
     thread          TEXT NOT NULL,
     path            TEXT NOT NULL,
     line            INTEGER,
     outdated        INTEGER NOT NULL DEFAULT 0 CHECK (outdated IN (0,1)),
     author          TEXT NOT NULL,
     body            TEXT NOT NULL,
     created_at      TEXT NOT NULL,
     seen_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     told_at         TEXT,
     not_sent        TEXT CHECK (not_sent IN ('existing','resolved','deleted','untrusted')),
     posted          INTEGER NOT NULL DEFAULT 0 CHECK (posted IN (0,1)),
     reply_tried_at  TEXT,
     association     TEXT,
     UNIQUE (pull_request_id, github_id)
   );
   INSERT INTO review_comments_new (id, pull_request_id, github_id, thread, path, line, outdated, author, body, created_at, seen_at, told_at, not_sent, posted, reply_tried_at)
     SELECT id, pull_request_id, github_id, thread, path, line, outdated, author, body, created_at, seen_at, told_at, not_sent, posted, reply_tried_at FROM review_comments;
   DROP TABLE review_comments;
   ALTER TABLE review_comments_new RENAME TO review_comments;
   CREATE INDEX review_comments_thread ON review_comments(pull_request_id, thread, created_at)`,
  // The phone's lasting troubles (task 359), written and read only by src/core/phone.ts: since
  // when another program reads the bot's updates (409s for 10 minutes), and since when Telegram
  // refuses the asks sent to the paired chat (10 minutes without one accepted). Each is set once
  // per episode, which is when the developer is told, and cleared when it ends.
  `ALTER TABLE phone_pairing ADD COLUMN conflict_since TEXT;
   ALTER TABLE phone_pairing ADD COLUMN sends_refused_since TEXT`,
  // The head commit of a pull request not approved whose agent was sent back because it
  // conflicts with its base (`review.conflicts`, task 412): once per head, as `nudged_head`.
  `ALTER TABLE pull_requests ADD COLUMN conflict_sent_head TEXT`,
  // The lead's verdict on a slice's plan or hand-back it answered (answer_task, task 430):
  // 'approved' or 'sent_back', on the lead's answer only; NULL for every other message and
  // for a lead's answer recorded before this step. Fixed once written: messages_fixed covers it.
  `ALTER TABLE messages ADD COLUMN verdict TEXT
     CHECK (verdict IS NULL OR (kind = 'developer' AND verdict IN ('approved','sent_back')));
   DROP TRIGGER messages_fixed;
   CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind, decisions, urgent, resumes, seen_by, answered_by, verdict ON messages
   BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END`,
  // A slice's ask its lead was sent back for (S2 of the doc `Decision` of kaizen#434, task 499):
  // `sent_back` counts the side wakes that named it after the lead was told of it, only going up;
  // `passed_by_sameboard` says sameboard passed it on, its lead having left it after two send-backs,
  // set with `passed_at` and, like it, once. Every ask passed before this step stays the lead's.
  `ALTER TABLE messages ADD COLUMN sent_back INTEGER NOT NULL DEFAULT 0
     CHECK (sent_back >= 0 AND (sent_back = 0 OR kind = 'question'));
   ALTER TABLE messages ADD COLUMN passed_by_sameboard INTEGER NOT NULL DEFAULT 0
     CHECK (passed_by_sameboard IN (0, 1) AND (passed_by_sameboard = 0 OR passed_at IS NOT NULL));
   DROP TRIGGER messages_passed_once;
   CREATE TRIGGER messages_passed_once BEFORE UPDATE OF passed_at, recommendation, passed_by_sameboard ON messages
     WHEN OLD.passed_at IS NOT NULL
   BEGIN SELECT RAISE(ABORT, 'a question is passed on once'); END`,
];

/** The data directory: SAMEBOARD_HOME, else ~/.sameboard. */
export function sameboardHome(vars: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env("HOME", vars) || join(home, ".sameboard");
}

/**
 * The file that makes a directory an agent's home: the daemon gives each agent a
 * directory holding it as its SAMEBOARD_HOME, and the CLI refuses to work in one, so an
 * agent cannot change the live data (agents use the MCP tools).
 */
export const AGENT_HOME_MARKER = ".sameboard-agent-home";

export function isAgentHome(home: string): boolean {
  return existsSync(join(home, AGENT_HOME_MARKER));
}

/** The database file in `home`: sameboard.db. */
export function databasePath(home: string): string {
  return join(home, "sameboard.db");
}

export function openDatabase(): DatabaseSync {
  const home = sameboardHome();
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(databasePath(home), { timeout: 5000 });
  try {
    // Before anything is written: a newer build's store is left as it is.
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > MIGRATIONS.length) throw new NewerStoreError(version, MIGRATIONS.length);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, home);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/** How many copies of the database, taken before schema changes, are kept. */
const KEPT_BACKUPS = 5;
// New copies are named sameboard-v…; those named sameboard-v… before the rename are kept, and counted.
const BACKUP_NAME = /^(?:sameboard|attn)-v\d+-(\d{8}T\d{9}Z)\.db$/;

function migrate(db: DatabaseSync, home: string): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (row.user_version >= MIGRATIONS.length) return;
  // A daemon running on the store has the old schema in mind: nothing is applied
  // under it (any daemon: one of this build would have applied the steps already).
  const running = runningDaemon(home);
  if (running !== undefined) throw new SchemaStepRefusedError(running, versionString());
  // An existing database is copied aside first, so a bad step cannot lose it.
  // VACUUM INTO cannot run inside a transaction, so this comes before the lock;
  // if another process migrates in between, the extra copy is harmless.
  const backup = row.user_version > 0 ? backUp(db, home, row.user_version) : undefined;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Re-read inside the write lock: another process may have migrated meanwhile.
    const current = (db.prepare("PRAGMA user_version").get() as { user_version: number })
      .user_version;
    for (let i = current; i < MIGRATIONS.length; i++) {
      db.exec(MIGRATIONS[i]!);
    }
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  if (backup) {
    process.stderr.write(
      `Database upgraded from version ${row.user_version} to ${MIGRATIONS.length}; backup: ${backup}\n`,
    );
    pruneBackups(join(home, "backups"));
  }
}

/** Whether a process with this pid exists (one owned by another user counts) and has not ended: a zombie, ended but not reaped, is gone (`isZombie`). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return !isZombie(pid);
}

/**
 * The daemon running on the store in `home`, other than this process, as its
 * `daemon.json` says: its pid and its version line; undefined when there is none,
 * the file cannot be read, or its process is gone or is not the one that wrote it
 * (`isDaemonProcess`). The daemon opens the store
 * before it writes the file, and tests run daemons in their own process, hence
 * this process is left out.
 */
export function runningDaemon(home: string): { pid: number; version: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { pid, version, startedAt } = parsed as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid === process.pid) return undefined;
  if (!isAlive(pid) || !isDaemonProcess(pid, Date.parse(String(startedAt)))) return undefined;
  return { pid, version: typeof version === "string" ? version : "an unknown build" };
}

/** The store has schema steps to apply and a daemon runs on it: nothing was applied, and nothing read or written. */
export class SchemaStepRefusedError extends Error {
  constructor(running: { pid: number; version: string }, installed: string) {
    super(
      `The running daemon (pid ${running.pid}) is ${running.version}; ${installed} is installed and must upgrade the store first. Run: sameboard restart`,
    );
    this.name = "SchemaStepRefusedError";
  }
}

/** The store was written by a newer build than this one: nothing was read or written. */
export class NewerStoreError extends Error {
  constructor(store: number, known: number) {
    super(
      `This store was written by a newer sameboard (schema ${store}; this build knows ${known}). Upgrade: npm i -g sameboard@latest`,
    );
    this.name = "NewerStoreError";
  }
}

/** Writes a consistent copy of the database to backups/; throws if it cannot. */
function backUp(db: DatabaseSync, home: string, version: number): string {
  const dir = join(home, "backups");
  // 2026-11-25T19:30:05.123Z -> 20261125T193005123Z
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const path = join(dir, `sameboard-v${version}-${stamp}.db`);
  try {
    mkdirSync(dir, { recursive: true });
    db.prepare("VACUUM INTO ?").run(path);
  } catch (err) {
    throw new BackupFailedError(path, (err as Error).message);
  }
  return path;
}

export class BackupFailedError extends Error {
  constructor(path: string, reason: string) {
    super(
      `Could not back up the database to ${path} before upgrading it (${reason}); nothing was changed.`,
    );
    this.name = "BackupFailedError";
  }
}

/** Deletes all but the newest backups, by the time in their names. */
function pruneBackups(dir: string): void {
  const backups = readdirSync(dir)
    .map((name) => ({ name, stamp: BACKUP_NAME.exec(name)?.[1] }))
    .filter((b): b is { name: string; stamp: string } => b.stamp !== undefined)
    .sort((a, b) => b.stamp.localeCompare(a.stamp));
  for (const old of backups.slice(KEPT_BACKUPS)) rmSync(join(dir, old.name), { force: true });
}

interface TaskRow {
  id: number;
  title: string | null;
  description: string;
  state: TaskState;
  created_at: string;
  session_id: string | null;
  failure_reason: string | null;
  dir: string | null;
  worktree: string | null;
  branch: string | null;
  model: string | null;
  project: string;
  state_since: string;
  created_by: number | null;
  triage: number;
  type: string;
  repository: string | null;
  permissions: "confined" | "full" | null;
  started_at: string | null;
  priority: number;
}

// The current time as SQL, in the form every timestamp column uses.
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// The SET clause that puts a task in a state (a quoted state or `?`): the state and
// when it was entered, always together, so no statement changes one without the other.
// A request to pause is for the work in progress, so it goes with the state: a task
// that asked, failed or was closed first is not paused by it later.
const setState = (value: string): string => `state = ${value}, state_since = ${NOW}, pause_requested_at = NULL`;

// The names of the types the developer works (ADR 0018), as SQL: constants of the core, never input.
const HUMAN_TYPES_SQL = HUMAN_TYPES.map((name) => `'${name}'`).join(", ");

// The SET clause of a claim: Doing, and the first start stamped if this is it.
const CLAIM = `${setState("'doing'")}, started_at = COALESCE(started_at, ${NOW})`;

// The project's name comes through a subquery, so the same list serves SELECT and
// RETURNING. `project_id` is unqualified: projects has no such column, so it
// names the outer task's.
const COLUMNS =
  "id, title, description, state, created_at, session_id, failure_reason, dir, worktree, branch, model, created_by, triage, type, state_since, repository, permissions, started_at, priority, " +
  "(SELECT p.name FROM projects p WHERE p.id = project_id) AS project";

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    state: r.state,
    createdAt: r.created_at,
    sessionId: r.session_id,
    failureReason: r.failure_reason,
    dir: r.dir,
    worktree: r.worktree,
    branch: r.branch,
    model: r.model,
    project: r.project,
    createdBy: r.created_by,
    triage: r.triage === 1,
    type: r.type,
    stateSince: r.state_since,
    repository: r.repository,
    permissions: r.permissions,
    // started_at is NULL for tasks started before it was recorded; those have a session.
    started: r.started_at !== null || r.session_id !== null,
    priority: priorityOfRank(r.priority),
  };
}

/** The first non-empty line of a description, without a leading `#`, on one line: how a task with no title is named, once cut (`taskName`). */
export function taskTitle(description: string): string {
  const first = description.split("\n").find((line) => line.trim() !== "") ?? "";
  return first.replace(/^\s*#+\s*/, "").replace(/\s+/g, " ").trim();
}

/** The most characters a task's title holds (the same number is in the store's CHECK). */
export const MAX_TASK_TITLE = 80;

/**
 * How a task is named in a list, on a card and in a heading: its title, or, when it has
 * none, the first line of its description cut at MAX_TASK_TITLE characters, `…` included.
 */
export function taskName(task: { title: string | null; description: string }): string {
  if (task.title !== null) return task.title;
  const first = taskTitle(task.description);
  return first.length > MAX_TASK_TITLE ? first.slice(0, MAX_TASK_TITLE - 1).trimEnd() + "…" : first;
}

export class TaskTitleError extends Error {
  constructor(problem: string) {
    super(`${problem} A task's title is one line of at most ${MAX_TASK_TITLE} characters.`);
    this.name = "TaskTitleError";
  }
}

// Check a title given for a task: trimmed; undefined or null is none. A blank one, one
// over MAX_TASK_TITLE characters and one holding a line break are refused.
function checkTaskTitle(title: string | null | undefined): string | null {
  if (title === undefined || title === null) return null;
  const t = title.trim();
  if (t === "") throw new TaskTitleError("The title is blank.");
  if (/[\r\n]/.test(t)) throw new TaskTitleError("The title holds a line break.");
  if (t.length > MAX_TASK_TITLE) throw new TaskTitleError(`The title has ${t.length} characters.`);
  return t;
}

export class WorkingDirectoryError extends Error {
  constructor(path: string, problem: "does not exist" | "is not a directory") {
    super(`${path} ${problem}; a task's directory must be an existing directory.`);
    this.name = "WorkingDirectoryError";
  }
}

/** Whether `path` names an existing directory. */
export function isDirectory(path: string): boolean {
  return statPath(path)?.isDirectory() === true;
}

// The stat of a path, or undefined when nothing can be there: missing, a name too long
// for the file system, or a parent that is not a directory.
function statPath(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENAMETOOLONG" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

export class EmptyModelError extends Error {
  constructor() {
    super("A model name is required: pass --model <name>, or leave --model out.");
    this.name = "EmptyModelError";
  }
}

export class EmptyDescriptionError extends Error {
  constructor() {
    super("A task description is required");
    this.name = "EmptyDescriptionError";
  }
}

export class UnknownTaskTypeError extends Error {
  constructor(name: string, names: readonly string[], why = "is not a type of task") {
    super(`"${name}" ${why}. The types are: ${names.join(", ")}.`);
    this.name = "UnknownTaskTypeError";
  }
}

/** An old name of a type (RENAMED_TYPES), refused with its new name: there is no alias. */
export class RenamedTaskTypeError extends UnknownTaskTypeError {
  constructor(name: string, names: readonly string[], renamed: string) {
    super(name, names, `is no longer a type of task: it was renamed "${renamed}"`);
    this.name = "RenamedTaskTypeError";
  }
}

export class TypeNeedsRepositoryError extends Error {
  constructor(type: string, dir: string, detached: readonly string[]) {
    super(
      `A ${type} task works in a git worktree on its own branch, and ${dir} is not in a git repository. Create it in a directory of a repository, or give it a type that works without a branch (${detached.join(", ")}).`,
    );
    this.name = "TypeNeedsRepositoryError";
  }
}

export class TaskTypeRequiredError extends Error {
  constructor(names: readonly string[]) {
    super(`A task needs a type. The types are: ${names.join(", ")}.`);
    this.name = "TaskTypeRequiredError";
  }
}

/** A model given for a human task (ADR 0018, m3): no agent runs it, so it has none. */
export class HumanTaskModelError extends Error {
  constructor(type: string, to: "developer" | "agent" = "developer") {
    super(
      to === "developer"
        ? `A ${type} task has no model: you work it yourself, no agent runs it. Give it no model.`
        : `A ${type} task has no model: the developer works it, no agent runs it. Give it no model.`,
    );
    this.name = "HumanTaskModelError";
  }
}

/** A task changed to a human type while it has a model of its own. */
export class HumanTaskHasModelError extends Error {
  constructor(taskId: number, type: string, model: string) {
    super(`Task ${taskId} runs on the model ${model}, and a ${type} task has none: remove its model in the same change (--default-model) to make it ${article(type)} ${type} task.`);
    this.name = "HumanTaskHasModelError";
  }
}

/** An agent's tool naming a human type (ADR 0018): file_triage never files one (m10), and a change of type to or from one is always the developer's (decision 14). */
export class HumanTypeForAgentError extends Error {
  constructor(type: string, action: "create" | "change") {
    super(
      action === "create"
        ? `"${type}" is the developer's own type of task: an agent cannot create one.`
        : `A change of type to or from "${type}" is the developer's to make: an agent cannot make it.`,
    );
    this.name = "HumanTypeForAgentError";
  }
}

/** Whether a task's directory may still change: no agent has worked on it, in the Backlog or Ready and never started. */
export function dirChangeable(task: Pick<Task, "state" | "started" | "worktree">): boolean {
  return (task.state === "backlog" || task.state === "ready") && !task.started && task.worktree === null;
}

export class TaskDirFixedError extends Error {
  constructor(taskId: number) {
    super(`Task ${taskId} has started or left the Backlog and Ready, so its directory can no longer change: its agent works there.`);
    this.name = "TaskDirFixedError";
  }
}

/** A closed task whose type no longer exists (a custom type removed since), refused a reopen. */
export class TypeGoneError extends Error {
  constructor(taskId: number, type: string) {
    super(`Task ${taskId} cannot be reopened: its type "${type}" no longer exists. Add it again with sameboard type add, then reopen the task.`);
    this.name = "TypeGoneError";
  }
}

export class TaskTypeFixedError extends Error {
  /** `toHuman`: the change asked was to the developer's own type (decision 7 of ADR 0018). */
  constructor(taskId: number, toHuman = false) {
    super(
      toHuman
        ? `Task ${taskId} has started, so it can no longer be made yours: only a task whose agent never started can change hands.`
        : `Task ${taskId} has started, so its type can no longer change: its agent follows the routine the type chose.`,
    );
    this.name = "TaskTypeFixedError";
  }
}

/**
 * Whether `dir` is inside a git repository: it or a directory above it holds a `.git`
 * entry (a directory, or the file of a worktree). A look at the file system only: the
 * daemon asks git itself when the task runs.
 */
export function inGitRepository(dir: string): boolean {
  let current = resolve(dir);
  for (;;) {
    if (statSync(join(current, ".git"), { throwIfNoEntry: false }) !== undefined) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

// Check a type given for a task working in `dir` (absolute): every task has one, so
// undefined, null or blank is refused; a name must be a known type, built in or the
// developer's (ADR 0016), and a type that works on a branch needs `dir` to be in a git
// repository.
// `offered` lists the types a refusal names: every type for the developer, the agents'
// types only for an agent's tool (the developer's own type is not offered to agents).
function checkType(db: DatabaseSync, type: string | null | undefined, dir: string | null, offered: readonly string[] = typeNames(db)): string {
  if (type === undefined || type === null || type.trim() === "") throw new TaskTypeRequiredError(offered);
  const known = typeRules(db, type.trim());
  if (known === undefined) {
    const renamed = Object.hasOwn(RENAMED_TYPES, type.trim()) ? RENAMED_TYPES[type.trim()] : undefined;
    if (renamed !== undefined) throw new RenamedTaskTypeError(type.trim(), offered, renamed);
    throw new UnknownTaskTypeError(type.trim(), offered);
  }
  if (known.worktree === "branch" && (dir === null || !inGitRepository(dir))) {
    const detached = typeNames(db).filter((n) => typeRules(db, n)?.worktree === "detached");
    throw new TypeNeedsRepositoryError(known.name, dir ?? process.cwd(), detached);
  }
  return known.name;
}

/** A task to insert, its fields already checked. */
interface NewTask {
  title: string | null;
  description: string;
  dir: string;
  model: string | null;
  type: string;
  state: "ready" | "backlog";
  /** undefined: the default project. */
  project: string | undefined;
  createdBy: number | null;
  triage: boolean;
  priority?: Priority;
}

// A task's directory made absolute against `base` (default the working directory);
// refused unless it is an existing directory.
function checkDirectory(dir: string, base?: string): string {
  const absolute = base === undefined ? resolve(dir) : resolve(base, dir);
  const stat = statPath(absolute);
  if (stat === undefined) throw new WorkingDirectoryError(absolute, "does not exist");
  if (!stat.isDirectory()) throw new WorkingDirectoryError(absolute, "is not a directory");
  return absolute;
}

// Check a new task's fields: the description and model are trimmed (a blank one is
// refused; undefined model means no choice), the directory is made absolute against
// `base` and must be an existing directory.
function checkNewTask(
  db: DatabaseSync,
  description: string,
  dir: string,
  model: string | undefined,
  base?: string,
  type?: string,
  title?: string,
  agent?: "create" | "triage",
) {
  const trimmed = description.trim();
  if (trimmed === "") throw new EmptyDescriptionError();
  const named = checkTaskTitle(title);
  const chosen = model === undefined ? null : model.trim();
  if (chosen === "") throw new EmptyModelError();
  const absolute = checkDirectory(dir, base);
  // An agent may create a task for the developer (decision 8 of ADR 0018), but never file one
  // as triage (m10 of human-tasks#362): file_triage is neither offered nor given the type.
  if (agent === "triage" && type !== undefined && isHuman(type.trim())) throw new HumanTypeForAgentError(type.trim(), "create");
  const checked = checkType(db, type, absolute, agent === "triage" ? agentTypeNames(db) : typeNames(db));
  if (isHuman(checked) && chosen !== null) throw new HumanTaskModelError(checked, agent === undefined ? "developer" : "agent");
  return { title: named, description: trimmed, dir: absolute, model: chosen, type: checked };
}

/** The types file_triage and edit_task offer and name in their refusals: every type but the developer's own (ADR 0018); create_task offers them all. */
export function agentTypeNames(db: DatabaseSync): string[] {
  return typeNames(db).filter((n) => !isHuman(n));
}

// Insert a checked task; inside a transaction. An unknown or archived project is refused.
function insertTask(db: DatabaseSync, t: NewTask): Task {
  const target = t.project === undefined ? defaultProject(db) : projectNamed(db, t.project);
  if (target.archived_at !== null) throw new ProjectArchivedError(target.name);
  const row = db
    .prepare(
      `INSERT INTO tasks (title, description, dir, model, type, state, project_id, created_by, triage, priority, state_since)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${NOW})
       RETURNING ${COLUMNS}`,
    )
    .get(t.title, t.description, t.dir, t.model, t.type, t.state, target.id, t.createdBy, t.triage ? 1 : 0, priorityRank(t.priority ?? DEFAULT_PRIORITY)) as unknown as TaskRow;
  return toTask(row);
}

// Create a task whose agent works in `dir`, made absolute against the caller's
// working directory, Ready unless `state` says Backlog (written, not yet
// released; see readyTask). Refused unless `dir` is an existing directory.
// `model` is passed to Claude Code as written; undefined means no choice, a blank one is refused.
// `project` names the task's project; undefined means the default project. An
// unknown or archived project is refused.
// `dependsOn` lists the tasks it depends on (see setDependencies); one that does
// not exist is refused and no task is created.
// `type` names the task's type (task-types.ts), which every task has: undefined (none
// given) and an unknown name are refused, and so is a type that works on a branch when
// `dir` is not in a git repository.
// `title` is its short name (checkTaskTitle); undefined: none.
// `priority` is its level (priority.ts); undefined: the default, Medium.
export function createTask(
  db: DatabaseSync,
  description: string,
  dir: string,
  type: string | undefined,
  model?: string,
  state: "ready" | "backlog" = "ready",
  project?: string,
  dependsOn: readonly number[] = [],
  title?: string,
  priority?: Priority,
): Task {
  const checked = checkNewTask(db, description, dir, model, undefined, type, title);
  if (priority !== undefined) checkPriority(priority);
  return inTransaction(db, () => {
    const task = insertTask(db, { ...checked, state, project, createdBy: null, triage: false, priority });
    if (dependsOn.length > 0) setDependencies(db, task.id, dependsOn);
    return task;
  });
}

/** The setting that says how many tasks one task's agent may create. */
export const TASKS_PER_TASK_KEY = "agents.tasks-per-task";

/** How many tasks the agent of `task` may create, read from the setting at each call. */
export function taskCreationLimit(db: DatabaseSync, task: Pick<Task, "type" | "model" | "repository" | "project">): number {
  return Number(
    settingValue(db, TASKS_PER_TASK_KEY, {
      task: { type: task.type, model: task.model, repository: task.repository, project: task.project },
    }).value,
  );
}

export class TaskLimitError extends Error {
  constructor(taskId: number, limit: number) {
    super(
      `Task ${taskId} has already created ${limit} tasks, the most one task may create (${TASKS_PER_TASK_KEY}); no task was created.`,
    );
    this.name = "TaskLimitError";
  }
}

// How many tasks the agent of task `taskId` has created, in any state.
export function countTasksCreatedBy(db: DatabaseSync, taskId: number): number {
  const row = db.prepare("SELECT count(*) AS n FROM tasks WHERE created_by = ?").get(taskId) as { n: number };
  return Number(row.n);
}

// The agent of task `callerId` creates a task (the create_task tool). It is always
// created in Backlog and records its creator. What is left out comes from the
// caller: its project, its directory (the one it was created with, never its
// worktree; a relative `dir` is taken against it), and no model. The same checks
// as createTask apply, and a caller that has already created
// as many tasks as `agents.tasks-per-task` allows it is refused. `dependsOn` lists the tasks it depends
// on, in any project, the caller included, with the refusals of setDependencies; a
// refusal creates nothing. `type` and `title` as for createTask, with their refusals.
export function createTaskForAgent(
  db: DatabaseSync,
  callerId: number,
  request: {
    title?: string;
    description: string;
    project?: string;
    dir?: string;
    model?: string;
    dependsOn?: readonly number[];
    type?: string;
    priority?: string;
  },
): Task {
  return inTransaction(db, () => {
    const caller = getTask(db, callerId);
    const limit = taskCreationLimit(db, caller);
    if (countTasksCreatedBy(db, callerId) >= limit) throw new TaskLimitError(callerId, limit);
    const base = caller.dir ?? process.cwd();
    const checked = checkNewTask(db, request.description, request.dir ?? base, request.model, base, request.type, request.title, "create");
    // A priority given wins; else a lead's slice has its lead's priority now, any other task is Medium.
    const priority =
      request.priority !== undefined ? checkPriority(request.priority) : isLead(caller.type) ? caller.priority : DEFAULT_PRIORITY;
    const task = insertTask(db, {
      ...checked,
      priority,
      state: "backlog",
      project: request.project ?? caller.project,
      createdBy: callerId,
      triage: false,
    });
    if (request.dependsOn !== undefined) setDependencies(db, task.id, request.dependsOn);
    return task;
  });
}

// The agent of task `callerId` files a triage task (the file_triage tool): a problem
// it noticed outside its own task. The agent gives the description and nothing
// else: the task is always in Backlog, marked triage, records its creator, is in
// the caller's project and directory (the one it was created with, never its
// worktree), and runs on `model` when the agent chose one (trimmed; undefined means
// no choice, a blank one is refused). A blank description and an archived project
// are refused, and the tasks count towards `agents.tasks-per-task` with those of
// createTaskForAgent. `type` and `title` as for createTask, with their refusals.
// `priority` is its level when the agent gave one (refused when unknown); else Medium.
export function fileTriageTask(
  db: DatabaseSync,
  callerId: number,
  description: string,
  type: string | undefined,
  model?: string,
  title?: string,
  priority?: string,
): Task {
  return inTransaction(db, () => {
    const caller = getTask(db, callerId);
    const limit = taskCreationLimit(db, caller);
    if (countTasksCreatedBy(db, callerId) >= limit) throw new TaskLimitError(callerId, limit);
    const checked = checkNewTask(db, description, caller.dir ?? process.cwd(), model, undefined, type, title, "triage");
    return insertTask(db, {
      ...checked,
      priority: priority === undefined ? DEFAULT_PRIORITY : checkPriority(priority),
      state: "backlog",
      project: caller.project,
      createdBy: callerId,
      triage: true,
    });
  });
}

// ---- Triage sightings -------------------------------------------------------------
// Before filing, an agent looks at the open triage tasks; when its problem is already
// there it adds a sighting to that task instead (a note recording the task whose agent
// saw it, messages.seen_by). How often a problem was seen is counted from those notes:
// once for the filing, once more per sighting.

/** An open triage task as an agent sees it in the list. */
export interface TriageSummary {
  id: number;
  project: string;
  /** Its name, as lists show it (`taskName`). */
  title: string;
  /** When it was filed (ISO, UTC). */
  createdAt: string;
  /** How many times its problem was seen: 1 for the filing, plus one per sighting. */
  seen: number;
}

// The count of sightings of task `alias`.id, as SQL; the filing counts as the first.
const SEEN = (alias: string): string =>
  `1 + (SELECT count(*) FROM messages m WHERE m.task_id = ${alias}.id AND m.seen_by IS NOT NULL)`;

// The open triage tasks (not Done or Dropped) of every project not archived, oldest first.
export function listOpenTriage(db: DatabaseSync): TriageSummary[] {
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.created_at, p.name AS project, ${SEEN("t")} AS seen
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.triage = 1 AND t.state NOT IN ('done','dropped') AND p.archived_at IS NULL
       ORDER BY t.id ASC`,
    )
    .all() as { id: number; title: string | null; description: string; created_at: string; project: string; seen: number }[];
  return rows.map((r) => ({
    id: r.id,
    project: r.project,
    title: taskName(r),
    createdAt: r.created_at,
    seen: Number(r.seen),
  }));
}

/**
 * How many times each triage task's problem was seen (1 for the filing, plus one per
 * sighting), by task id; tasks that are not triage are left out.
 */
export function triageSeenCounts(db: DatabaseSync): Map<number, number> {
  const rows = db.prepare(`SELECT t.id, ${SEEN("t")} AS seen FROM tasks t WHERE t.triage = 1`).all() as {
    id: number;
    seen: number;
  }[];
  return new Map(rows.map((r) => [r.id, Number(r.seen)]));
}

/** How many times a triage task's problem was seen; 0 for a task that is not triage. */
export function triageSeenCount(db: DatabaseSync, taskId: number): number {
  const row = db.prepare(`SELECT t.triage, ${SEEN("t")} AS seen FROM tasks t WHERE t.id = ?`).get(taskId) as
    | { triage: number; seen: number }
    | undefined;
  if (row === undefined) throw new UnknownTaskError(taskId);
  return row.triage === 1 ? Number(row.seen) : 0;
}

export class NotOpenTriageError extends Error {
  constructor(taskId: number, reason: "not triage" | "closed") {
    super(
      reason === "not triage"
        ? `Task ${taskId} is not a triage task; sightings are added only to open triage tasks (see triage_list).`
        : `Task ${taskId} is closed; sightings are added only to open triage tasks (see triage_list). If the problem is still there, file it again with file_triage.`,
    );
    this.name = "NotOpenTriageError";
  }
}

export class OwnSightingError extends Error {
  constructor(taskId: number, reason: "self" | "filer" | "again") {
    super(
      reason === "self"
        ? `Task ${taskId} is your own task; a sighting is added to another task.`
        : reason === "filer"
          ? `Task ${taskId} was filed by this task; it already counts your sighting.`
          : `This task has already added a sighting to task ${taskId}; it counts once.`,
    );
    this.name = "OwnSightingError";
  }
}

/** One open triage task in full, for the agent that reads it (triage_read). */
export interface TriageDetail extends TriageSummary {
  description: string;
  state: TaskState;
  /** The task that filed it; null when the developer marked it (not possible today). */
  filedBy: number | null;
  /** Its sightings, oldest first. */
  sightings: { by: { id: number; project: string }; body: string; createdAt: string }[];
}

// One open triage task in full: its description and its sightings. A task that does
// not exist, is not triage or is closed is refused.
export function readTriage(db: DatabaseSync, id: number): TriageDetail {
  const task = getTask(db, id);
  if (!task.triage) throw new NotOpenTriageError(id, "not triage");
  if (task.state === "done" || task.state === "dropped") throw new NotOpenTriageError(id, "closed");
  const sightings = listConversation(db, id).flatMap((m) =>
    m.seenBy === null ? [] : [{ by: m.seenBy, body: m.body, createdAt: m.createdAt }],
  );
  return {
    id,
    project: task.project,
    title: taskName(task),
    createdAt: task.createdAt,
    seen: 1 + sightings.length,
    description: task.description,
    state: task.state,
    filedBy: task.createdBy,
    sightings,
  };
}

// The agent of task `callerId` saw the problem of open triage task `triageId` again
// (the triage_seen tool): a note recording the caller is added to that task's
// conversation. Nothing else changes: no state, no notification, no task created.
// Refused: an empty text or one over MAX_NOTE characters, a task that does not exist,
// is not triage or is closed, the caller's own task, the task the caller filed, and a
// second sighting from the same caller, so one agent cannot inflate the count.
export function addSighting(db: DatabaseSync, callerId: number, triageId: number, text: string): TriageDetail {
  const body = text.trim();
  if (body === "" || body.length > MAX_NOTE) throw new NoteTextError(body.length);
  return inTransaction(db, () => {
    const task = getTask(db, triageId);
    if (!task.triage) throw new NotOpenTriageError(triageId, "not triage");
    if (task.state === "done" || task.state === "dropped") throw new NotOpenTriageError(triageId, "closed");
    if (triageId === callerId) throw new OwnSightingError(triageId, "self");
    if (task.createdBy === callerId) throw new OwnSightingError(triageId, "filer");
    const again = db.prepare("SELECT 1 FROM messages WHERE task_id = ? AND seen_by = ?").get(triageId, callerId);
    if (again !== undefined) throw new OwnSightingError(triageId, "again");
    db.prepare("INSERT INTO messages (task_id, kind, body, seen_by) VALUES (?, 'note', ?, ?)").run(triageId, body, callerId);
    return readTriage(db, triageId);
  });
}

// ---- Close descriptions: the safety net of file_triage --------------------------
// Two descriptions are close when they share at least TRIAGE_CLOSE_MIN_SHARED
// significant words, and those are at least TRIAGE_CLOSE_MIN_RATIO of the shorter
// description's significant words. A significant word is a lower-cased run of
// letters, digits and `._/-` (so a path or a test file is one word), at least three
// characters long once trimmed of punctuation at its ends, and not a common English
// word. Simple and explainable; it may miss, and it never blocks a confirmed filing.

/** How many significant words two close descriptions share, at least. */
export const TRIAGE_CLOSE_MIN_SHARED = 3;
/** The share of the shorter description's significant words that two close descriptions share, at least. */
export const TRIAGE_CLOSE_MIN_RATIO = 0.4;
/** How many close triage tasks the reply of file_triage names, at most. */
export const MAX_CLOSE_TRIAGE = 3;

const COMMON_WORDS = new Set(
  (
    "the and for are but not you all any can had her was one our out has have this that with from they will would " +
    "there their what when where which while who why how its it's into than then them these those been being were " +
    "does did doing done also only just more most some such very should could may might must shall about after " +
    "before because between both each few other same own over under again further once here off down upon onto " +
    "per via etc nor yet too his him she whom your yours ours itself what's isn't doesn't don't can't won't " +
    "is was get got gets see seen saw says said say like make makes made one two three use used uses using " +
    "file task problem wrong instead"
  ).split(" "),
);

/** The significant words of a description, each once. */
export function significantWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z0-9._/-]+/g) ?? []) {
    const word = raw.replace(/^[._/-]+|[._/-]+$/g, "");
    if (word.length >= 3 && !COMMON_WORDS.has(word)) words.add(word);
  }
  return words;
}

/** How close two descriptions are: the shared significant words over the shorter one's; 0 when they share too few. */
export function triageCloseness(a: string, b: string): number {
  const wa = significantWords(a);
  const wb = significantWords(b);
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  if (shared < TRIAGE_CLOSE_MIN_SHARED) return 0;
  return shared / Math.min(wa.size, wb.size);
}

// The open triage tasks (as listOpenTriage) whose title and description are close to
// `description` (the text of a problem: a title and a description, or either), closest first, at most MAX_CLOSE_TRIAGE.
export function findCloseTriage(db: DatabaseSync, description: string): TriageSummary[] {
  const open = listOpenTriage(db);
  if (open.length === 0) return [];
  const descriptions = new Map(
    (
      db
        .prepare(`SELECT id, title, description FROM tasks WHERE id IN (${open.map(() => "?").join(",")})`)
        .all(...open.map((t) => t.id)) as { id: number; title: string | null; description: string }[]
    ).map((r) => [r.id, r.title === null ? r.description : `${r.title}\n${r.description}`]),
  );
  return open
    .map((t) => ({ t, score: triageCloseness(description, descriptions.get(t.id) ?? "") }))
    .filter((x) => x.score >= TRIAGE_CLOSE_MIN_RATIO)
    .sort((x, y) => y.score - x.score || x.t.id - y.t.id)
    .slice(0, MAX_CLOSE_TRIAGE)
    .map((x) => x.t);
}

// Open tasks oldest first; with `closed`, closed ones (Done, Dropped) too. Tasks of
// archived projects are left out unless `project` names one; with `project`, only
// that project's tasks (an unknown name is refused). `all` is `closed` plus the
// tasks of archived projects.
export function listTasks(
  db: DatabaseSync,
  options: { all?: boolean; closed?: boolean; project?: string } = {},
): Task[] {
  const where: string[] = [];
  const args: number[] = [];
  if (!options.all && !options.closed) where.push("state NOT IN ('done','dropped')");
  if (options.project !== undefined) {
    where.push("project_id = ?");
    args.push(projectNamed(db, options.project).id);
  } else if (!options.all) {
    where.push("project_id IN (SELECT id FROM projects WHERE archived_at IS NULL)");
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM tasks ${clause} ORDER BY id ASC`)
    .all(...args) as unknown as TaskRow[];
  return rows.map(toTask);
}

// The directories a project's tasks were created with, each once, the one used most
// recently first (by its newest task), in any state. An unknown project is refused.
// The page offers them when a task is created.
export function listTaskDirs(db: DatabaseSync, project: string): string[] {
  const rows = db
    .prepare(
      `SELECT dir FROM tasks WHERE project_id = ? AND dir IS NOT NULL
       GROUP BY dir ORDER BY max(id) DESC`,
    )
    .all(projectNamed(db, project).id) as { dir: string }[];
  return rows.map((r) => r.dir);
}

/** What `countOpenTasks` counts: a state, or one of the three conditions of a task in Attention that does not wait for the developer. */
export type CountedState = TaskState | "doing by you" | "approved" | "with lead" | "leading";

/**
 * How many open tasks are in each open state, in the order backlog, ready, doing, doing by you, attention, with lead, leading, approved, failed; states with none are left out.
 * `doing` counts only agents' tasks, so that "doing N of max" is about agents; `doing by you` counts the human tasks in Doing (ADR 0018), which no agent works.
 * `approved` is not a state: it counts the tasks in Attention that wait to merge, not for the developer (`waitsToMerge`), which `attention` leaves out.
 * Nor are `with lead` (the tasks whose ask is with their lead, `waitsForLead`) and `leading` (the leads that wait for their slices, `leadWaits`): `attention` leaves them out too.
 */
export function countOpenTasks(db: DatabaseSync): { state: CountedState; count: number }[] {
  const rows = db
    .prepare(
      `SELECT CASE WHEN ${WAITS_TO_MERGE} THEN 'approved' WHEN ${LEAD_WAITS("t")} THEN 'leading'
                   WHEN ${WAITS_FOR_LEAD} THEN 'with lead'
                   WHEN t.state = 'doing' AND t.type IN (${HUMAN_TYPES_SQL}) THEN 'doing by you' ELSE t.state END AS state, count(*) AS count
       FROM tasks t WHERE t.state NOT IN ('done','dropped') GROUP BY 1`,
    )
    .all() as { state: CountedState; count: number }[];
  const order: CountedState[] = ["backlog", "ready", "doing", "doing by you", "attention", "with lead", "leading", "approved", "failed"];
  return order.flatMap((state) => {
    const row = rows.find((r) => r.state === state);
    return row ? [{ state, count: Number(row.count) }] : [];
  });
}

export class UnknownTaskError extends Error {
  constructor(taskId: number) {
    super(`Task ${taskId} does not exist.`);
    this.name = "UnknownTaskError";
  }
}

// One task by id, in any state.
export function getTask(db: DatabaseSync, id: number): Task {
  const row = db.prepare(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`).get(id) as
    | TaskRow
    | undefined;
  if (row === undefined) throw new UnknownTaskError(id);
  return toTask(row);
}

export class TaskDoingError extends Error {
  constructor(taskId: number) {
    super(`An agent is working on task ${taskId}; it can be closed once the agent hands it back.`);
    this.name = "TaskDoingError";
  }
}

export class TaskAlreadyClosedError extends Error {
  constructor(taskId: number, state: string) {
    super(`Task ${taskId} is already closed (${state}).`);
    this.name = "TaskAlreadyClosedError";
  }
}

// Close a task no agent is running on (Backlog, Attention, Ready or Failed, and a human
// task in Doing too) as Done or Dropped. Only the state changes: its asks, session id and failure reason stay. Its
// lead, if it has one, is told (ADR 0010, decision 10): `merged` when the daemon closes
// it for a merged pull request (`options.merged`), else `closed` or `dropped`.
export function closeTask(db: DatabaseSync, id: number, outcome: CloseOutcome, options: { merged?: boolean; by?: CloseActor } = {}): Task {
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state, type FROM tasks WHERE id = ?").get(id) as
      | { state: TaskState; type: string }
      | undefined;
    if (task === undefined) throw new UnknownTaskError(id);
    // A human task in Doing is the developer's at work, not an agent's: it closes from any open state (m2).
    if (task.state === "doing" && !isHuman(task.type)) throw new TaskDoingError(id);
    if (task.state === "done" || task.state === "dropped") {
      throw new TaskAlreadyClosedError(id, task.state);
    }
    const row = db
      .prepare(`UPDATE tasks SET ${setState("?")} WHERE id = ? RETURNING ${COLUMNS}`)
      .get(outcome, id) as unknown as TaskRow;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
      id,
      closedLine(outcome, options.merged === true ? "merge" : (options.by ?? "you")),
    );
    recordLeadEvent(db, id, outcome === "dropped" ? "dropped" : options.merged === true ? "merged" : "closed");
    db.exec("COMMIT");
    return toTask(row);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Change an open task (Backlog, Ready, Doing, Attention or Failed): what it runs
// with, its model, and what it is to do, its description. `model` is trimmed (a
// blank one is refused); null clears the choice: the settings' model (`settingValue`
// in settings.ts), else Claude Code's default. `description` is trimmed (a blank one
// is refused). Nothing else changes:
// state, session and a running agent stay as they are. The daemon reads the model
// when it starts a run, so a Doing task keeps its run's model until its next run;
// the description is the prompt of a task's first run only, so a task that has
// started keeps the one it started with (a fresh retry starts from the new one).
// `dependsOn` replaces the list of tasks it depends on ([] clears it), with the
// refusals of setDependencies; a refusal changes nothing else either.
// `type` names its type (null: none), with the refusals of createTask; the type chose
// the routine its agent follows, so it is refused once the task has first started.
// A human task (which never starts) given an agent's type is handed over: a Ready or Doing one goes
// to Ready, and `handedOverLine` is written; an agent's task made human gets `madeYoursLine`.
// `title` is its short name (null: none), with the refusals of createTask; it names the
// task and is no part of what its agent was told, so it changes at any time.
// Returns the task as changed, and the model and description it had.
export function editTask(
  db: DatabaseSync,
  id: number,
  changes: { model?: string | null; title?: string | null; description?: string; dependsOn?: readonly number[]; type?: string; dir?: string; priority?: Priority },
): { task: Task; previousModel: string | null; previousDescription: string } {
  return inTransaction(db, () => {
    const current = db.prepare(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`).get(id) as
      | TaskRow
      | undefined;
    if (current === undefined) throw new UnknownTaskError(id);
    return changeTask(db, current, changes);
  });
}

// The body of editTask, inside its transaction, for the task as read.
function changeTask(
  db: DatabaseSync,
  current: TaskRow,
  changes: { model?: string | null; title?: string | null; description?: string; dependsOn?: readonly number[]; type?: string; dir?: string; priority?: Priority },
  offered: readonly string[] = typeNames(db),
  to: "developer" | "agent" = "developer",
): { task: Task; previousModel: string | null; previousDescription: string } {
  const model = typeof changes.model === "string" ? changes.model.trim() : changes.model;
  if (model === "") throw new EmptyModelError();
  const description = changes.description?.trim();
  if (description === "") throw new EmptyDescriptionError();
  const title = changes.title === undefined ? current.title : checkTaskTitle(changes.title);
  if (current.state === "done" || current.state === "dropped") {
    throw new TaskAlreadyClosedError(current.id, current.state);
  }
  let dir = current.dir;
  if (changes.dir !== undefined) {
    if (!dirChangeable(toTask(current))) throw new TaskDirFixedError(current.id);
    dir = checkDirectory(changes.dir);
  }
  let type = current.type;
  if (changes.type !== undefined) {
    const { started_at } = db.prepare("SELECT started_at FROM tasks WHERE id = ?").get(current.id) as {
      started_at: string | null;
    };
    if (started_at !== null) throw new TaskTypeFixedError(current.id, isHuman(changes.type.trim()) && !isHuman(current.type));
    type = checkType(db, changes.type, dir, offered);
  } else if (changes.dir !== undefined) {
    type = checkType(db, current.type, dir, offered);
  }
  // A human task has no model (m3): none given for it, and none kept when a task becomes one.
  if (isHuman(type) && typeof model === "string") throw new HumanTaskModelError(type, to);
  if (isHuman(type) && !isHuman(current.type) && current.model !== null && model !== null) {
    throw new HumanTaskHasModelError(current.id, type, current.model);
  }
  const priority = changes.priority === undefined ? current.priority : priorityRank(checkPriority(changes.priority));
  const previous = { previousModel: current.model, previousDescription: current.description };
  if (changes.dependsOn !== undefined) setDependencies(db, current.id, changes.dependsOn);
  if (model === undefined && description === undefined && changes.type === undefined && changes.title === undefined && changes.dir === undefined && changes.priority === undefined) {
    return { task: toTask(current), ...previous };
  }
  // A hand-over (decision 6 of ADR 0018): a human task given to an agent counts as never started, so a Ready or
  // Doing one goes to Ready (m4), where the claim takes it as a new task; the move is a line of its conversation (m8).
  const handedOver = isHuman(current.type) && !isHuman(type);
  const madeYours = !isHuman(current.type) && isHuman(type);
  const back = handedOver && (current.state === "ready" || current.state === "doing") ? `, ${setState("'ready'")}` : "";
  const row = db
    .prepare(
      `UPDATE tasks SET model = ?, title = ?, description = ?, type = ?, dir = ?, priority = ?${back} WHERE id = ? RETURNING ${COLUMNS}`,
    )
    .get(model === undefined ? current.model : model, title, description ?? current.description, type, dir, priority, current.id) as unknown as TaskRow;
  if (handedOver || madeYours) {
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
      current.id,
      handedOver ? handedOverLine(type, row.model) : madeYoursLine(current.type),
    );
  }
  return { task: toTask(row), ...previous };
}

export class TaskNotInProjectError extends Error {
  constructor(taskId: number, action: AgentTaskAction = "edit") {
    super(`Task ${taskId} is not in this task's project; an agent can only ${action === "ready" ? "make Ready" : action} tasks of its own project.`);
    this.name = "TaskNotInProjectError";
  }
}

export class NothingToEditError extends Error {
  constructor() {
    super("Nothing to change: give at least one of description, title, model, type, priority and depends_on.");
    this.name = "NothingToEditError";
  }
}

/** What an edit of a task changes; a field left out is kept, null clears it (`dependsOn: []` clears the list); the type cannot be cleared. */
export interface TaskChanges {
  model?: string | null;
  title?: string | null;
  description?: string;
  dependsOn?: readonly number[];
  type?: string;
  priority?: Priority;
}

/** What an agent does to a task of its project through its tools. */
export type AgentTaskAction = "edit" | "read" | "ready" | "close";

/** An agent's tool asked to move a human task the developer is working on (Doing): only the developer moves it out of Doing. */
export class DeveloperWorkingError extends Error {
  constructor(task: { id: number; project: string }, action: "ready" | "close") {
    super(
      `${task.project}#${task.id} is the developer's own task and they are working on it (Doing): only the developer can ${action === "ready" ? "put it back to Ready" : "close it"}.`,
    );
    this.name = "DeveloperWorkingError";
  }
}

export class OwnTaskError extends Error {
  constructor(taskId: number, action: "ready" | "close") {
    super(
      `Task ${taskId} is your own task: an agent cannot ${action === "ready" ? "make Ready" : "close"} its own task; hand it back with ask instead.`,
    );
    this.name = "OwnTaskError";
  }
}

// Task `id` as the agent of task `callerId` may reach it: only a task of the caller's
// own project (the caller itself included); any other is refused.
function taskForAgent(db: DatabaseSync, callerId: number, id: number, action: AgentTaskAction): TaskRow {
  const caller = getTask(db, callerId);
  const row = db.prepare(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined;
  if (row === undefined) throw new UnknownTaskError(id);
  if (row.project !== caller.project) throw new TaskNotInProjectError(id, action);
  return row;
}

// The agent of task `callerId` changes task `id` (the edit_task tool), as editTask
// does, under the same rules: its description, title, model, type and dependencies.
// Only a task of the caller's own project (the caller itself included): any other is
// refused, and so is an edit that changes nothing.
export function editTaskForAgent(
  db: DatabaseSync,
  callerId: number,
  id: number,
  changes: TaskChanges,
): { task: Task; previousModel: string | null; previousDescription: string } {
  return inTransaction(db, () => {
    const current = taskForAgent(db, callerId, id, "edit");
    const given = (["model", "title", "description", "dependsOn", "type", "priority"] as const).some((k) => changes[k] !== undefined);
    if (!given) throw new NothingToEditError();
    // A change of type to or from the developer's own type is the developer's (decision 14 of ADR 0018).
    if (changes.type !== undefined && changes.type.trim() !== current.type && (isHuman(current.type) || isHuman(changes.type.trim()))) {
      throw new HumanTypeForAgentError(isHuman(current.type) ? current.type : changes.type.trim(), "change");
    }
    return changeTask(db, current, changes, agentTypeNames(db), "agent");
  });
}

// The agent of task `callerId` reads task `id` (the task_read tool): only a task of
// the caller's own project (the caller itself included), in any state.
export function readTaskForAgent(db: DatabaseSync, callerId: number, id: number): Task {
  return toTask(taskForAgent(db, callerId, id, "read"));
}

// The agent of task `callerId` releases task `id` (the ready_task tool), as readyTask
// does, under the same rules: only a Backlog task. Only a task of the caller's own
// project, and never the caller itself.
export function readyTaskForAgent(db: DatabaseSync, callerId: number, id: number): Task {
  const target = taskForAgent(db, callerId, id, "ready");
  if (id === callerId) throw new OwnTaskError(id, "ready");
  // A human task in Doing goes back to Ready by the developer's hand only (decision 14 of ADR 0018).
  if (target.state === "doing" && isHuman(target.type)) throw new DeveloperWorkingError(toTask(target), "ready");
  return readyTask(db, id);
}

// The agent of task `callerId` closes task `id` as Done or Dropped (the close_task
// tool), as closeTask does, under the same rules: never a task an agent works on, nor
// one already closed. Only a task of the caller's own project, and never the caller itself.
export function closeTaskForAgent(db: DatabaseSync, callerId: number, id: number, outcome: CloseOutcome): Task {
  const target = taskForAgent(db, callerId, id, "close");
  if (id === callerId) throw new OwnTaskError(id, "close");
  // A human task in Doing is closed by the developer's hand only (decision 14 of ADR 0018).
  if (target.state === "doing" && isHuman(target.type)) throw new DeveloperWorkingError(toTask(target), "close");
  const creator = db.prepare("SELECT created_by FROM tasks WHERE id = ?").get(id) as { created_by: number | null };
  const caller = db.prepare("SELECT type FROM tasks WHERE id = ?").get(callerId) as { type: string | null };
  const label = taskLabelOf(db, callerId);
  const name = `${label.project}#${label.id}`;
  return closeTask(db, id, outcome, { by: creator.created_by === callerId && isLead(caller.type) ? `its lead ${name}` : name });
}

// The tasks of the caller's project (the task_list tool), oldest first: open ones, and
// with `closed` Done and Dropped ones too.
export function listTasksForAgent(db: DatabaseSync, callerId: number, closed = false): Task[] {
  return listTasks(db, { project: getTask(db, callerId).project, closed });
}

/** A task as another task's dependency lists name it. */
export interface TaskRef {
  id: number;
  project: string;
  state: TaskState;
  /** Its name, as lists show it (`taskName`). */
  title: string;
}

export class SelfDependencyError extends Error {
  constructor(taskId: number) {
    super(`Task ${taskId} cannot depend on itself.`);
    this.name = "SelfDependencyError";
  }
}

export class DependencyCircleError extends Error {
  /** `circle` is the tasks in order, each depending on the next, the last on the first; as `<project>#<n>`. */
  constructor(readonly circle: readonly string[]) {
    const [first, ...others] = circle;
    super(
      `That would close a circle: ${first} depends on ${others.map((o) => `${o}, which depends on `).join("")}${first}. Nothing was changed.`,
    );
    this.name = "DependencyCircleError";
  }
}

// A task is held (ADR 0007) when it is Ready, has never started, and a task it
// depends on is not Done. Never started: no start time and no session (tasks started
// before start times were recorded have a session). A task that has started is
// never held, even back in Ready: answered, retried, interrupted. For a task `t`.
const HELD = `(t.state = 'ready' AND t.started_at IS NULL AND t.session_id IS NULL
               AND EXISTS (SELECT 1 FROM task_dependencies x JOIN tasks b ON b.id = x.depends_on
                           WHERE x.task_id = t.id AND b.state <> 'done'))`;

// The columns of a TaskRef, for the task `b`.
const refColumns = (b: string): string =>
  `${b}.id, ${b}.state, ${b}.title, ${b}.description, (SELECT p.name FROM projects p WHERE p.id = ${b}.project_id) AS project`;
const REF_COLUMNS = refColumns("b");

interface RefRow {
  id: number;
  state: TaskState;
  title: string | null;
  description: string;
  project: string;
}

const toRef = (r: RefRow): TaskRef => ({ id: r.id, project: r.project, state: r.state, title: taskName(r) });

// Replace the list of tasks `taskId` depends on; inside a transaction, the task
// known to exist. A task listed twice counts once. Refused, nothing changed: a task
// that does not exist, the task itself, and a list that would close a circle (some
// listed task already depends, directly or through others, on this one). The state
// of a task depended on is not looked at: a Done one is already met, a Dropped one holds.
function setDependencies(db: DatabaseSync, taskId: number, dependsOn: readonly number[]): void {
  const wanted = [...new Set(dependsOn)];
  for (const id of wanted) {
    if (id === taskId) throw new SelfDependencyError(taskId);
    getTask(db, id);
  }
  // The task's own rows are being replaced, and no path back to it goes through them.
  const rows = db
    .prepare("SELECT task_id, depends_on FROM task_dependencies WHERE task_id <> ?")
    .all(taskId) as { task_id: number; depends_on: number }[];
  const next = new Map<number, number[]>();
  for (const r of rows) next.set(r.task_id, [...(next.get(r.task_id) ?? []), r.depends_on]);
  // The tasks from `from` to this one, each depending on the next; undefined when there is no such path.
  const seen = new Set<number>();
  const pathBack = (from: number): number[] | undefined => {
    if (from === taskId) return [];
    if (seen.has(from)) return undefined;
    seen.add(from);
    for (const n of next.get(from) ?? []) {
      const rest = pathBack(n);
      if (rest !== undefined) return [from, ...rest];
    }
    return undefined;
  };
  for (const id of wanted) {
    const path = pathBack(id);
    if (path !== undefined) {
      throw new DependencyCircleError(
        [taskId, ...path].map((t) => {
          const task = getTask(db, t);
          return `${task.project}#${task.id}`;
        }),
      );
    }
  }
  db.prepare("DELETE FROM task_dependencies WHERE task_id = ?").run(taskId);
  const insert = db.prepare("INSERT INTO task_dependencies (task_id, depends_on) VALUES (?, ?)");
  for (const id of wanted) insert.run(taskId, id);
}

// The tasks a task depends on, in any state, by number.
export function listDependencies(db: DatabaseSync, taskId: number): TaskRef[] {
  const rows = db
    .prepare(
      `SELECT ${REF_COLUMNS} FROM task_dependencies x JOIN tasks b ON b.id = x.depends_on
       WHERE x.task_id = ? ORDER BY b.id`,
    )
    .all(taskId) as unknown as RefRow[];
  return rows.map(toRef);
}

// The tasks that depend on a task, in any state, by number.
export function listDependents(db: DatabaseSync, taskId: number): TaskRef[] {
  const rows = db
    .prepare(
      `SELECT ${REF_COLUMNS} FROM task_dependencies x JOIN tasks b ON b.id = x.task_id
       WHERE x.depends_on = ? ORDER BY b.id`,
    )
    .all(taskId) as unknown as RefRow[];
  return rows.map(toRef);
}

// Every held task (see HELD), with what holds it: the tasks it depends on that are
// not Done, by number. A task that is not held is not in the map.
export function listHeld(db: DatabaseSync): Map<number, TaskRef[]> {
  return heldRows(db, "", []);
}

// What holds one task: the tasks it depends on that are not Done, when it is held;
// empty when it is not (no such dependency, not Ready, or already started).
export function heldBy(db: DatabaseSync, taskId: number): TaskRef[] {
  return heldRows(db, "AND t.id = ?", [taskId]).get(taskId) ?? [];
}

// Every human task an agent's task waits for (m6 of ADR 0018), with the tasks that wait for it: a human task in Ready
// or Doing, and a task of another type that depends on it directly and is held (HELD), by number. The one place of the
// rule that puts a human task under the board's Needs you; a task no agent's task waits for is not in the map.
export function waitedForBy(db: DatabaseSync): Map<number, TaskRef[]> {
  const rows = db
    .prepare(
      `SELECT x.depends_on AS waited, ${refColumns("t")}
       FROM tasks h JOIN task_dependencies x ON x.depends_on = h.id JOIN tasks t ON t.id = x.task_id
       WHERE h.type IN (${HUMAN_TYPES_SQL}) AND h.state IN ('ready', 'doing')
         AND t.type NOT IN (${HUMAN_TYPES_SQL}) AND ${HELD}
       ORDER BY x.depends_on, t.id`,
    )
    .all() as unknown as (RefRow & { waited: number })[];
  const waited = new Map<number, TaskRef[]>();
  for (const r of rows) waited.set(r.waited, [...(waited.get(r.waited) ?? []), toRef(r)]);
  return waited;
}

function heldRows(db: DatabaseSync, only: string, args: number[]): Map<number, TaskRef[]> {
  const rows = db
    .prepare(
      `SELECT x.task_id AS held, ${REF_COLUMNS}
       FROM tasks t JOIN task_dependencies x ON x.task_id = t.id JOIN tasks b ON b.id = x.depends_on
       WHERE ${HELD} AND b.state <> 'done' ${only}
       ORDER BY x.task_id, b.id`,
    )
    .all(...args) as unknown as (RefRow & { held: number })[];
  const held = new Map<number, TaskRef[]>();
  for (const r of rows) held.set(r.held, [...(held.get(r.held) ?? []), toRef(r)]);
  return held;
}

export class TaskNotInBacklogError extends Error {
  constructor(taskId: number, state: string) {
    super(`Task ${taskId} is ${state}, not in the backlog; only a backlog task can be made ready.`);
    this.name = "TaskNotInBacklogError";
  }
}

// Release a Backlog task: set it Ready, so the daemon can claim it. Only Backlog tasks,
// and a human task in Doing (m2 of ADR 0018), put back to Ready with sameboard's line
// (PUT_BACK_LINE); a release from the Backlog writes no line, for any type.
export function readyTask(db: DatabaseSync, id: number): Task {
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state, type FROM tasks WHERE id = ?").get(id) as
      | { state: TaskState; type: string }
      | undefined;
    if (task === undefined) throw new UnknownTaskError(id);
    const putBack = task.state === "doing" && isHuman(task.type);
    if (task.state === "ready" && isHuman(task.type)) throw new HumanTaskReadyError(id);
    if (task.state !== "backlog" && !putBack) throw new TaskNotInBacklogError(id, task.state);
    const row = db
      .prepare(`UPDATE tasks SET ${setState("'ready'")} WHERE id = ? RETURNING ${COLUMNS}`)
      .get(id) as unknown as TaskRow;
    if (putBack) db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, PUT_BACK_LINE);
    db.exec("COMMIT");
    return toTask(row);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** `task ready` on a human task already Ready: a human task is made Ready from the Backlog, or put back from Doing. */
export class HumanTaskReadyError extends TaskNotInBacklogError {
  constructor(taskId: number) {
    super(taskId, "ready");
    this.message = `Task ${taskId} is already Ready: a human task is made Ready from the Backlog, or put back to Ready from Doing.`;
    this.name = "HumanTaskReadyError";
  }
}

/** What only a human task takes from the developer: what `NotHumanTaskError` names. */
export type DeveloperAction = "start" | "link";

export class NotHumanTaskError extends Error {
  constructor(task: { id: number; project: string; type: string }, action: DeveloperAction = "start") {
    const why = { start: "the daemon starts it when it is Ready", link: "its agent registers its own pull requests" }[action];
    super(`${task.project}#${task.id} is ${article(task.type)} ${task.type} task: ${why}. sameboard task ${action} is for a task you work yourself.`);
    this.name = "NotHumanTaskError";
  }
}

export class TaskNotReadyError extends Error {
  constructor(task: { id: number; project: string; state: TaskState }) {
    super(`${task.project}#${task.id} is ${inState(task.state)}: only a Ready task, or your own task in the Backlog, can be started.`);
    this.name = "TaskNotReadyError";
  }
}

export class TaskHeldError extends Error {
  constructor(task: { id: number; project: string }, holders: readonly TaskRef[]) {
    super(`${task.project}#${task.id} is held: it waits for ${holders.map((h) => `${h.project}#${h.id}`).join(", ")} to be Done.`);
    this.name = "TaskHeldError";
  }
}

// The developer starts a Ready human task (ADR 0018): Doing, with sameboard's line
// (STARTED_LINE). A human task in the Backlog is started in one move: made Ready, then
// started, in the same transaction, so that a held one is refused whole and stays in the
// Backlog (decisions/2026-12-31-human-task-backlog-moves.md). Refused for a task of another
// type (the daemon starts those), for a task neither Ready nor in the Backlog, and for a
// held one. No start time is stamped and no session made: `started_at` says an agent ran,
// which every "never started" rule reads.
export function startTask(db: DatabaseSync, id: number): Task {
  return inTransaction(db, () => {
    const task = getTask(db, id);
    if (!isHuman(task.type)) throw new NotHumanTaskError(task);
    if (task.state !== "ready" && task.state !== "backlog") throw new TaskNotReadyError(task);
    if (task.state === "backlog") db.prepare(`UPDATE tasks SET ${setState("'ready'")} WHERE id = ?`).run(id);
    const holders = heldBy(db, id);
    if (holders.length > 0) throw new TaskHeldError(task, holders);
    const row = db
      .prepare(`UPDATE tasks SET ${setState("'doing'")} WHERE id = ? RETURNING ${COLUMNS}`)
      .get(id) as unknown as TaskRow;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, STARTED_LINE);
    return toTask(row);
  });
}

/** `task backlog` on a task that cannot go back to the Backlog: what `backlogTask` refuses. */
export class TaskNotBackloggableError extends Error {
  constructor(task: { id: number; project: string; state: TaskState }) {
    super(
      task.state === "ready"
        ? `${task.project}#${task.id} has started before: its agent has a session and work behind it, so it cannot go back to the Backlog. Close it, or let it resume.`
        : `${task.project}#${task.id} is ${inState(task.state)}: only a Ready task never started, or your own task in Doing, can go back to the Backlog.`,
    );
    this.name = "TaskNotBackloggableError";
  }
}

// The developer puts a task back to the Backlog, with sameboard's line (PUT_BACK_TO_BACKLOG_LINE):
// a Ready task never started (`dirChangeable`), of any type, held or not, and a human task in
// Doing (decisions/2026-12-31-human-task-backlog-moves.md). Its dependencies, priority, model
// and directory are kept. Refused for any other task (`TaskNotBackloggableError`).
export function backlogTask(db: DatabaseSync, id: number): Task {
  return inTransaction(db, () => {
    const task = getTask(db, id);
    const neverStarted = task.state === "ready" && dirChangeable(task);
    if (!neverStarted && !(task.state === "doing" && isHuman(task.type))) throw new TaskNotBackloggableError(task);
    const row = db
      .prepare(`UPDATE tasks SET ${setState("'backlog'")} WHERE id = ? RETURNING ${COLUMNS}`)
      .get(id) as unknown as TaskRow;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, PUT_BACK_TO_BACKLOG_LINE);
    return toTask(row);
  });
}

/** A drop the matrix refuses (`dropRule` in moves.ts): its message is the matrix's sentence. */
export class DropRefusedError extends Error {
  constructor(why: string) {
    super(why);
    this.name = "DropRefusedError";
  }
}

/** What the board already read for every task, so that `dropFacts` asks the store nothing more for these. */
export interface DropKnown {
  approved: ReadonlySet<number>;
  withLead: ReadonlyMap<number, unknown>;
  leading: ReadonlySet<number>;
  waited: ReadonlyMap<number, unknown>;
}

// What the matrix needs to know of a task (`DropFacts`), read from what the core already has: its
// state and type, "never started" as `dirChangeable` reads it (m4 of the Brief), the Attention
// conditions (`WAITS_TO_MERGE`, `WAITS_FOR_LEAD`, `LEAD_WAITS`), `waitedForBy`, and for a human task
// in the Backlog or Ready whether a dependency is not Done.
export function dropFacts(db: DatabaseSync, task: Task, known?: DropKnown): DropFacts {
  const developer = isHuman(task.type);
  return {
    state: task.state,
    developer,
    neverStarted: dirChangeable(task),
    approved: known ? known.approved.has(task.id) : waitsToMerge(db, task.id),
    withLead: known ? known.withLead.has(task.id) : waitsForLead(db, task.id) !== undefined,
    leadWaiting: known ? known.leading.has(task.id) : leadWaits(db, task.id),
    waited: (known?.waited ?? waitedForBy(db)).has(task.id),
    held: developer && (task.state === "backlog" || task.state === "ready") && listDependencies(db, task.id).some((d) => d.state !== "done"),
  };
}

// A drop on the Board (ADR 0021): the matrix's cell for the task and the lane (`dropRule`), then
// its move through the core's existing function for it, which checks its own rules again; a cell
// the matrix refuses throws `DropRefusedError` and changes nothing, and a refusal of that function
// (a dependency holds the start, the task changed meanwhile) passes as it is.
export function dropTask(db: DatabaseSync, id: number, to: BoardLane): Task {
  const rule = dropRule(dropFacts(db, getTask(db, id)), to);
  if (!rule.taken) throw new DropRefusedError(rule.why);
  switch (rule.move) {
    case "ready":
      return readyTask(db, id);
    case "backlog":
      return backlogTask(db, id);
    case "start":
      return startTask(db, id);
    case "retry":
      return retryTask(db, id);
    case "done":
    case "dropped":
      return closeTask(db, id, rule.move);
  }
}

/** What a resumed run needs: the answered ask it carries to the agent. */
export interface Resume {
  askId: number;
  /** The answer's own entry, which carries its attachments. */
  answerId: number;
  /** The ask's label for the developer, e.g. `3-1`. */
  label: string;
  question: string;
  answer: string;
  /** The lead whose agent wrote the answer (answer_task); null for the developer's and sameboard's own. */
  answeredBy: { id: number; project: string } | null;
}

/** A message the developer sent a task as context, not yet handed to its agent. */
export interface KeptMessage {
  id: number;
  body: string;
  createdAt: string;
  /** Sent with `--now` while an agent was at work: the daemon cuts in to hand it over. */
  urgent: boolean;
  /** The message that resumed the task after the developer paused it. */
  resumes: boolean;
}

/**
 * A task just set to Doing. `resume` is present when it resumes with an answer;
 * `retry` is true when it continues a session after a failed run. `kept` holds the
 * developer's messages waiting for this run, oldest first (often none). `held` says why a
 * hold put it back to Ready, when one did and it was not started since (`heldResumes`).
 */
export type ClaimedTask = Task & {
  resume?: Resume;
  retry?: boolean;
  kept: KeptMessage[];
  held?: HeldResume;
  /** Present when the run is a side run (`SIDE_RUN`): a lead woken for its slices, its own ask, of this label, still open. */
  side?: { label: string };
};

/** The directories agents are running in, for the claim to keep clear of. */
export interface BusyDirectories {
  /** Directories in use by a running task that has no worktree. */
  dirs: readonly string[];
  /** Where a task with no recorded directory runs (the daemon's own directory). */
  defaultDir?: string;
  /** Tasks whose agent is still running: never claimed again until it has exited. */
  running?: readonly number[];
}

// Whether task `t` has a pull request whose agent was sent to resolve its conflicts and
// has not yet had its resolution accepted (ADR 0009, task 103): its run holds a merge
// queue, so its answer is claimed before every other.
const RESOLVING = `EXISTS (SELECT 1 FROM pull_requests r WHERE r.task_id = t.id AND r.state = 'open'
  AND r.resolution_from IS NOT NULL AND r.resolution_from = r.approved_head)`;

// Take the next Ready task and set it Doing. Tasks with an answered, undelivered
// ask go first (a resolution's first, then oldest answer first), then retried tasks (oldest first), then
// tasks never started (oldest first). Inside each of these three groups a higher
// priority goes first (the resolution still before all), and the order above settles
// equal priorities: the groups themselves keep their order whatever the priorities
// (decisions/2026-12-15-priority-in-the-pick.md). A resumed task keeps its session id. Its
// answer is not stamped delivered here: that waits until the run ends by itself or
// asks again (`markDelivered`, `askDeveloper`), so a run interrupted before the
// agent read it carries the same answer next time. A Ready task with a session id
// and no such answer has been retried or interrupted: it keeps its session id too.
// A task never started gets a new session id.
// A task without a worktree whose directory is in `busy` is passed over, so two
// agents never work in the same directory; the next task in the order is taken.
// A task with a worktree has a directory of its own and is never passed over for it.
// A task in `running` is passed over too, worktree or not: its agent has not exited
// yet (an answer can come before the asking agent ends), and a second one on the same
// session would take its place.
// A held task (HELD: never started, a task it depends on not Done) is passed over
// too, and is taken by a later claim once every task it depends on is Done; only
// tasks never started can be held, so the first two groups need no such check.
// With `neverStarted: false` the third group is not taken at all: a threshold hold
// (`thresholdHold`) holds tasks never started while answers, retries and interrupted tasks go on.
export function claimNextReadyTask(
  db: DatabaseSync,
  busy: BusyDirectories = { dirs: [] },
  options: { neverStarted?: boolean } = {},
): ClaimedTask | undefined {
  // '' matches no directory: stored ones are absolute.
  // A human task (ADR 0018) is never claimed: it has no agent.
  const free = `(t.worktree IS NOT NULL
                 OR COALESCE(t.dir, ?, '') NOT IN (SELECT value FROM json_each(?)))
                AND t.id NOT IN (SELECT value FROM json_each(?))
                AND t.type NOT IN (${HUMAN_TYPES_SQL})`;
  const busyArgs = [busy.defaultDir ?? null, JSON.stringify(busy.dirs), JSON.stringify(busy.running ?? [])];
  db.exec("BEGIN IMMEDIATE");
  try {
    // Read before the claim changes the claimed task's state.
    const held = heldResumes(db);
    let claimed: ClaimedTask | undefined;
    const answered = db
      .prepare(
        `SELECT q.id, q.task_id, ${SEQ_Q}, q.body AS question, d.id AS answer_id, d.body AS answer, d.answered_by
         FROM messages d JOIN messages q ON q.id = d.answers JOIN tasks t ON t.id = d.task_id
         WHERE t.state = 'ready' AND d.delivered_at IS NULL
           AND ${free}
         ORDER BY ${RESOLVING} DESC, t.priority DESC, d.created_at ASC, d.id ASC LIMIT 1`,
      )
      .get(...busyArgs) as
      | { id: number; task_id: number; seq: number; question: string; answer_id: number; answer: string; answered_by: number | null }
      | undefined;
    if (answered !== undefined) {
      const row = db
        .prepare(`UPDATE tasks SET ${CLAIM} WHERE id = ? RETURNING ${COLUMNS}`)
        .get(answered.task_id) as unknown as TaskRow;
      claimed = {
        ...toTask(row),
        resume: {
          askId: answered.id,
          answerId: answered.answer_id,
          label: `${answered.task_id}-${answered.seq}`,
          question: answered.question,
          answer: answered.answer,
          answeredBy: answered.answered_by === null ? null : taskLabelOf(db, answered.answered_by),
        },
        kept: [],
      };
    }
    if (claimed === undefined) {
      const row = db
        .prepare(
          `UPDATE tasks SET ${CLAIM}
           WHERE id = (SELECT id FROM tasks t WHERE state = 'ready' AND session_id IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.task_id = t.id
                                       AND d.answers IS NOT NULL AND d.delivered_at IS NULL)
                       AND ${free}
                       ORDER BY priority DESC, id ASC LIMIT 1)
           RETURNING ${COLUMNS}`,
        )
        .get(...busyArgs) as unknown as TaskRow | undefined;
      if (row !== undefined) {
        claimed = { ...toTask(row), retry: true, kept: [] };
        // A lead Ready with its own ask open (woken for its slices, or its side run interrupted) is claimed as a side run.
        const own = sideRunAsk(db, claimed.id);
        if (own !== undefined) claimed.side = { label: askLabel(own) };
      }
    }
    if (claimed === undefined && options.neverStarted !== false) {
      const row = db
        .prepare(
          `UPDATE tasks SET ${CLAIM}, session_id = ?
           WHERE id = (SELECT id FROM tasks t WHERE state = 'ready' AND session_id IS NULL
                       AND ${free} AND NOT ${HELD}
                       ORDER BY priority DESC, id ASC LIMIT 1)
           RETURNING ${COLUMNS}`,
        )
        .get(randomUUID(), ...busyArgs) as unknown as TaskRow | undefined;
      if (row !== undefined) claimed = { ...toTask(row), kept: [] };
    }
    if (claimed !== undefined) {
      claimed.kept = undeliveredContext(db, claimed.id);
      const why = held.get(claimed.id);
      if (why !== undefined) claimed.held = why;
    }
    db.exec("COMMIT");
    return claimed;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export class TaskNotFailedError extends Error {
  constructor(taskId: number, state: string) {
    super(`Task ${taskId} is ${state}, not failed; only a failed task can be retried.`);
    this.name = "TaskNotFailedError";
  }
}

// Put a Failed task back to Ready and clear its failure reason, with sameboard's line in
// its conversation (the end of the time it spent Failed, for `flowStats`). Its session id
// stays, so the next run resumes that session; with `fresh` it is cleared, so the
// next run starts a new session from the description, like a task never started.
export function retryTask(db: DatabaseSync, id: number, options: { fresh?: boolean } = {}): Task {
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state, type FROM tasks WHERE id = ?").get(id) as
      | { state: TaskState; type: string }
      | undefined;
    if (task === undefined) throw new UnknownTaskError(id);
    if (isHuman(task.type)) throw new HumanTaskNoAgentError(getTask(db, id), "retry");
    if (task.state !== "failed") throw new TaskNotFailedError(id, task.state);
    const session = options.fresh ? ", session_id = NULL" : "";
    const row = db
      .prepare(
        `UPDATE tasks SET ${setState("'ready'")}, failure_reason = NULL${session}
         WHERE id = ? RETURNING ${COLUMNS}`,
      )
      .get(id) as unknown as TaskRow;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, retriedLine(options.fresh === true));
    db.exec("COMMIT");
    return toTask(row);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export class TaskNotClosedError extends Error {
  constructor(taskId: number, state: string) {
    super(`Task ${taskId} is ${inState(state as TaskState)}, not closed; only a Done or Dropped task can be reopened.`);
    this.name = "TaskNotClosedError";
  }
}

/** The recommendation a reopened slice's open ask is passed on to the developer with (decision 2 of the Brief of task-reopen#295). */
export const REOPENED_RECOMMENDATION = "Reopened by the developer";

// The tasks that depend on task `id` and are held now (`HELD`: Ready, never started, a task
// they depend on not Done), by number.
function heldDependents(db: DatabaseSync, id: number): RefRow[] {
  return db
    .prepare(
      `SELECT ${REF_COLUMNS} FROM task_dependencies x JOIN tasks b ON b.id = x.task_id
       WHERE x.depends_on = ? AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = b.id AND ${HELD}) ORDER BY b.id ASC`,
    )
    .all(id) as unknown as RefRow[];
}

// What `reopenTask` would hold again, read without changing anything: the same rule
// (`heldDependents`), asked once with the task as it is and once with it back in Attention,
// the change rolled back.
export function reopenPreview(db: DatabaseSync, id: number): TaskRef[] {
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state, type FROM tasks WHERE id = ?").get(id) as { state: TaskState; type: string } | undefined;
    if (task === undefined) throw new UnknownTaskError(id);
    if (task.state !== "done" && task.state !== "dropped") throw new TaskNotClosedError(id, task.state);
    if (taskType(task.type) === undefined && customType(db, task.type) === undefined) throw new TypeGoneError(id, task.type);
    const before = new Set(heldDependents(db, id).map((r) => r.id));
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(id);
    return heldDependents(db, id).filter((r) => !before.has(r.id)).map(toRef);
  } finally {
    db.exec("ROLLBACK");
  }
}

// Bring a Done or Dropped task back (decisions 1, 2, 3 and 5 of the Brief of
// task-reopen#295), in one transaction: to Attention when its agent has a session to
// resume, on its open ask when the close left one (else paused, the last ask only in the
// conversation), or to the Backlog when it never started (no session). Its `reopened_at`
// is set (the merge rule counts only pull requests registered from then on, its pull
// requests still open re-dated to it so that they carry over), sameboard's line is
// written in its conversation, and, for a slice of an open lead, its open ask is passed
// on to the developer and the lead told, without being woken (kind `reopened`). Returns
// the task and the tasks that depend on it and are held again by it (`HELD`): Ready,
// never started, held now and not before.
export function reopenTask(db: DatabaseSync, id: number): { task: Task; heldAgain: TaskRef[] } {
  return inTransaction(db, () => {
    const task = db.prepare("SELECT state, session_id, type FROM tasks WHERE id = ?").get(id) as
      | { state: TaskState; session_id: string | null; type: string }
      | undefined;
    if (task === undefined) throw new UnknownTaskError(id);
    if (task.state !== "done" && task.state !== "dropped") throw new TaskNotClosedError(id, task.state);
    // No open task without its type's text (decision 6a of ADR 0016): a custom type removed since the close is added again first.
    if (taskType(task.type) === undefined && customType(db, task.type) === undefined) throw new TypeGoneError(id, task.type);
    const heldBefore = new Set(heldDependents(db, id).map((r) => r.id));
    const ask = openAskFor(db, id);
    const state = ask !== undefined || task.session_id !== null ? "attention" : "backlog";
    const row = db
      .prepare(`UPDATE tasks SET ${setState("?")}, reopened_at = ${NOW} WHERE id = ? RETURNING ${COLUMNS}`)
      .get(state, id) as unknown as TaskRow;
    // Its pull requests still open carry over into the reopened work: re-dated to the
    // reopen, they count for the merge rule; those merged or closed by then do not.
    db.prepare("UPDATE pull_requests SET created_at = (SELECT reopened_at FROM tasks WHERE id = ?) WHERE task_id = ? AND state = 'open'").run(id, id);
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, REOPENED_LINE);
    if (openLeadOf(db, id) !== undefined) {
      if (ask !== undefined && ask.passedAt === null && ask.kind !== "waiting") {
        db.prepare(`UPDATE messages SET passed_at = ${NOW}, recommendation = ? WHERE id = ?`).run(REOPENED_RECOMMENDATION, ask.id);
      }
      recordLeadEvent(db, id, "reopened");
    }
    const heldAgain = heldDependents(db, id).filter((r) => !heldBefore.has(r.id)).map(toRef);
    return { task: toTask(row), heldAgain };
  });
}

// Record the git worktree and branch the task's agent works in.
// A worktree with no branch (a type that hands back a doc) is recorded with a null branch.
export function recordWorktree(db: DatabaseSync, id: number, worktree: string, branch: string | null): void {
  db.prepare("UPDATE tasks SET worktree = ?, branch = ? WHERE id = ?").run(worktree, branch, id);
}

// Record the GitHub repository the daemon found the task's directory in (`owner/repo`,
// in lower case: `repositoryName` in settings.ts).
/**
 * Record the permission level a task's first start runs at; never changed after, except
 * by that first start itself (`firstStart`), once it has learnt the task's repository.
 */
export function recordPermissions(
  db: DatabaseSync,
  id: number,
  level: "confined" | "full",
  { firstStart = false }: { firstStart?: boolean } = {},
): void {
  db.prepare(`UPDATE tasks SET permissions = ? WHERE id = ?${firstStart ? "" : " AND permissions IS NULL"}`).run(level, id);
}

export function recordRepository(db: DatabaseSync, id: number, repository: string): void {
  db.prepare("UPDATE tasks SET repository = ? WHERE id = ?").run(repository, id);
}

// Forget a removed worktree. The branch stays recorded until it is deleted too.
export function clearWorktree(db: DatabaseSync, id: number): void {
  db.prepare("UPDATE tasks SET worktree = NULL WHERE id = ?").run(id);
}

// Forget a deleted branch.
export function clearBranch(db: DatabaseSync, id: number): void {
  db.prepare("UPDATE tasks SET branch = NULL WHERE id = ?").run(id);
}

// Closed tasks (Done, Dropped) that still have a worktree, oldest first.
export function closedTasksWithWorktree(db: DatabaseSync): Task[] {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM tasks
       WHERE state IN ('done','dropped') AND worktree IS NOT NULL ORDER BY id ASC`,
    )
    .all() as unknown as TaskRow[];
  return rows.map(toTask);
}

/** How the line sameboard writes in a task's conversation when it fails starts; the reason follows. */
export const FAILED_LINE_START = "Failed: ";

/** The line sameboard writes in a task's conversation when the developer retries it. */
// The system line a close writes: who closed it is "you" (the developer), "merge" (the
// daemon, for a merged pull request) or an agent's name, `<project>#<n>`, as the caller says.
export type CloseActor = string;
/** What every close line begins with, whoever closed. */
export const CLOSED_LINE_START = "Closed as ";
export const closedLine = (outcome: CloseOutcome, by: CloseActor): string =>
  by === "merge" ? `${CLOSED_LINE_START}${outcome === "done" ? "Done" : "Dropped"}: pull request merged` : `${CLOSED_LINE_START}${outcome === "done" ? "Done" : "Dropped"} by ${by}`;
export const retriedLine = (fresh: boolean): string => (fresh ? "Retried by you, fresh" : "Retried by you");
/** The line sameboard writes in a task's conversation when the developer reopens it. */
export const REOPENED_LINE = "Reopened by you";
/** The line sameboard writes in a human task's conversation when the developer starts it (Ready to Doing, `startTask`). */
export const STARTED_LINE = "Started by you";
/** The line sameboard writes in a human task's conversation when the developer puts it back from Doing to Ready (`readyTask`). */
export const PUT_BACK_LINE = "Put back to Ready by you";
/** The line sameboard writes in a task's conversation when the developer puts it back to the Backlog (`backlogTask`). */
export const PUT_BACK_TO_BACKLOG_LINE = "Put back to Backlog by you";
/** What the line of a hand-over begins with: a human task given to an agent (`changeTask`, decision 6 of ADR 0018). */
export const HANDED_OVER_LINE_START = "Handed by you to ";
/** The line sameboard writes when the developer hands a human task to an agent of `type`, on its own `model` or the default. */
export const handedOverLine = (type: string, model: string | null): string =>
  `${HANDED_OVER_LINE_START}${article(type)} ${type} agent, on ${model === null ? "the default model" : `model ${model}`}`;
/** The line sameboard writes when the developer makes an agent's task never started their own (decision 7 of ADR 0018). */
export const madeYoursLine = (was: string): string => `Made your own task by you (was ${was})`;

// Fail a task only if it is Doing, with sameboard's line in its conversation (from which
// `flowStats` measures the time it spent Failed). Returns whether anything changed.
export function failTask(db: DatabaseSync, id: number, reason: string, options: { forgetSession?: boolean } = {}): boolean {
  // With `forgetSession` the session id is cleared, for a first start whose agent never
  // ran (a failed worktree set-up): its retry is a first start, not a resume.
  const session = options.forgetSession ? ", session_id = NULL" : "";
  return inTransaction(db, () => {
    const r = db
      .prepare(`UPDATE tasks SET ${setState("'failed'")}, failure_reason = ?${session} WHERE id = ? AND state = 'doing'`)
      .run(reason, id);
    if (Number(r.changes) === 0) return false;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, FAILED_LINE_START + reason);
    recordLeadEvent(db, id, "failed");
    return true;
  });
}

/** The line sameboard writes in a task's conversation when it resumes an agent that stopped without asking. */
export const resumedWithoutAskLine = (retry: number, max: number): string =>
  `The agent stopped without asking; sameboard resumed it (${retry} of ${max}).`;

// Record that a Doing task's agent ended its turn without asking and is being resumed
// by sameboard itself: a line in its conversation, the task staying Doing. Returns whether
// anything was recorded: a task no longer Doing is not resumed.
export function recordAutomaticRetry(db: DatabaseSync, id: number, retry: number, max: number): boolean {
  return inTransaction(db, () => {
    const task = db.prepare("SELECT state FROM tasks WHERE id = ?").get(id) as { state: TaskState } | undefined;
    if (task?.state !== "doing") return false;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, resumedWithoutAskLine(retry, max));
    return true;
  });
}

/** A wait as a task's conversation says it: `30 seconds`, `2 minutes`. */
export function waitText(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return "less than a second";
  if (s >= 60 && s % 60 === 0) return s === 60 ? "1 minute" : `${s / 60} minutes`;
  return s === 1 ? "1 second" : `${s} seconds`;
}

/** The line sameboard writes in a task's conversation when its run ended on a network error and it will start it again after `waitMs`. */
export const networkRetryLine = (retry: number, max: number, waitMs: number): string =>
  `The agent's request failed on a network error; sameboard will start it again in ${waitText(waitMs)} (${retry} of ${max}).`;

// Record that a Doing task's run ended on a network error and will be started again by
// sameboard itself: a line in its conversation, the task staying Doing. Returns whether
// anything was recorded: a task no longer Doing is not started again.
export function recordNetworkRetry(db: DatabaseSync, id: number, retry: number, max: number, waitMs: number): boolean {
  return inTransaction(db, () => {
    const task = db.prepare("SELECT state FROM tasks WHERE id = ?").get(id) as { state: TaskState } | undefined;
    if (task?.state !== "doing") return false;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, networkRetryLine(retry, max, waitMs));
    return true;
  });
}

// Put a Doing task whose run the daemon interrupted back to Ready. Its session id
// stays, so the next run resumes it (with the undelivered answer, if it carried
// one); with `forgetSession` it is cleared, for a first start whose agent never
// ran. Returns whether anything changed: a task that asked before the interruption
// is in Attention and stays there.
export function interruptTask(
  db: DatabaseSync,
  id: number,
  options: { forgetSession?: boolean } = {},
): boolean {
  const session = options.forgetSession ? ", session_id = NULL" : "";
  const r = db
    .prepare(
      `UPDATE tasks SET ${setState("'ready'")}, failure_reason = NULL${session}
       WHERE id = ? AND state = 'doing'`,
    )
    .run(id);
  return Number(r.changes) > 0;
}

// Give a Doing task a new session, its run having been stopped before the agent
// took its prompt: Claude Code refuses to start the old one a second time, and may
// not know it well enough to resume it. Returns the new session id.
export function renewSession(db: DatabaseSync, id: number): string {
  const session = randomUUID();
  db.prepare("UPDATE tasks SET session_id = ? WHERE id = ? AND state = 'doing'").run(session, id);
  return session;
}

// Put every Doing task back to Ready, sessions kept: found at start, their runs
// were interrupted by the daemon stopping. One the developer had asked to pause is
// paused instead. Returns how many were put back to Ready.
export function interruptDoingTasks(db: DatabaseSync): number {
  return inTransaction(db, () => {
    // A human task in Doing is the developer's at work, never a run: it stays Doing.
    const asked = db
      .prepare(`SELECT id FROM tasks WHERE state = 'doing' AND pause_requested_at IS NOT NULL AND type NOT IN (${HUMAN_TYPES_SQL}) ORDER BY id`)
      .all() as { id: number }[];
    for (const { id } of asked) recordPause(db, id, false);
    const r = db
      .prepare(`UPDATE tasks SET ${setState("'ready'")}, failure_reason = NULL WHERE state = 'doing' AND type NOT IN (${HUMAN_TYPES_SQL})`)
      .run();
    return Number(r.changes);
  });
}

/** The line sameboard writes in a task's conversation when the developer pauses it. */
export const PAUSED_LINE = "Paused by you";

// How a task's state reads in a sentence: "is in attention", "is failed".
const inState = (state: TaskState): string => (state === "attention" || state === "backlog" ? `in ${state}` : state);

/** What has no agent on a human task: what `HumanTaskNoAgentError` names. */
export type AgentAction = "pause" | "retry" | "watch";

/** An action of an agent's task asked of a human task (ADR 0018), which has no agent. */
export class HumanTaskNoAgentError extends Error {
  constructor(task: { id: number; project: string; type: string }, action: AgentAction) {
    const what = { pause: "to pause", retry: "to retry", watch: "to watch" }[action];
    super(`${task.project}#${task.id} is ${article(task.type)} ${task.type} task: it has no agent ${what}; you work it yourself.`);
    this.name = "HumanTaskNoAgentError";
  }
}

export class NoAgentWorkingError extends Error {
  constructor(task: { id: number; project: string; state: TaskState }) {
    super(`${task.project}#${task.id} is ${inState(task.state)}, no agent is working.`);
    this.name = "NoAgentWorkingError";
  }
}

// Ask for a working task to be paused (ADR 0006, decision 4): the daemon sees the
// request, stops the agent and pauses the task (`pauseTask`). Only a Doing task; one
// already asked to be paused stays so.
export function requestPause(db: DatabaseSync, id: number): Task {
  return inTransaction(db, () => {
    const task = getTask(db, id);
    if (isHuman(task.type)) throw new HumanTaskNoAgentError(task, "pause");
    if (task.state !== "doing") throw new NoAgentWorkingError(task);
    db.prepare(`UPDATE tasks SET pause_requested_at = COALESCE(pause_requested_at, ${NOW}) WHERE id = ?`).run(id);
    return task;
  });
}

// Whether a working task is asked to be paused.
export function pauseRequested(db: DatabaseSync, id: number): boolean {
  return (
    db.prepare("SELECT 1 FROM tasks WHERE id = ? AND state = 'doing' AND pause_requested_at IS NOT NULL").get(id) !==
    undefined
  );
}

// Pause a Doing task the developer asked to pause, its agent being gone: Attention,
// with sameboard's line in its conversation, together or not at all. Its session stays,
// to be resumed by the next message; with `forgetSession` it is cleared, for a first
// run whose agent never took its prompt. Returns whether anything changed: a task that
// asked its question first is in Attention already and is not paused.
export function pauseTask(db: DatabaseSync, id: number, options: { forgetSession?: boolean } = {}): boolean {
  return inTransaction(db, () => {
    if (!pauseRequested(db, id)) return false;
    recordPause(db, id, options.forgetSession === true);
    return true;
  });
}

// The writes of a pause, inside the caller's transaction.
function recordPause(db: DatabaseSync, id: number, forgetSession: boolean): void {
  const session = forgetSession ? ", session_id = NULL" : "";
  db.prepare(`UPDATE tasks SET ${setState("'attention'")}, failure_reason = NULL${session} WHERE id = ?`).run(id);
  db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, PAUSED_LINE);
}

/** A task the developer paused, waiting for their next message. */
export interface PausedTask {
  taskId: number;
  /** How the task is named (`taskName`). */
  taskName: string;
  taskDescription: string;
  /** The name of the task's project. */
  taskProject: string;
  /** What is shown in place of a question. */
  line: string;
  /** When it was paused. */
  createdAt: string;
  /** Why its approval was dismissed, when that is the last thing that happened to it (`dismissalReason`); null otherwise. */
  dismissal: string | null;
  /** The task's priority. */
  priority: Priority;
}

/**
 * The order of what waits for the developer, for the page and `sameboard ask list` alike:
 * the task's priority, highest first, then the oldest ask (or the oldest pause) first.
 */
export function compareWaiting(a: { priority: Priority; createdAt: string }, b: { priority: Priority; createdAt: string }): number {
  return priorityRank(b.priority) - priorityRank(a.priority) || a.createdAt.localeCompare(b.createdAt);
}

// Every paused task, oldest pause first. Paused is not stored: it is being in
// Attention with no open question, and pausing is the only way there without one.
// One that waits to merge (`waitsToMerge`) does not wait for the developer and is left out.
export function listPaused(db: DatabaseSync): PausedTask[] {
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.state_since, t.priority, p.name AS project
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.state = 'attention' AND NOT EXISTS (SELECT 1 FROM messages q WHERE q.task_id = t.id AND ${OPEN_Q})
         AND NOT (${WAITS_TO_MERGE})
       ORDER BY t.state_since ASC, t.id ASC`,
    )
    .all() as { id: number; title: string | null; description: string; state_since: string; priority: number; project: string }[];
  return rows.map((r) => ({
    taskId: r.id,
    taskName: taskName(r),
    taskDescription: r.description,
    taskProject: r.project,
    line: PAUSED_LINE,
    createdAt: r.state_since,
    dismissal: dismissalReason(db, r.id),
    priority: priorityOfRank(r.priority),
  }));
}

// How many Ready tasks will continue an existing session when they run: tasks
// interrupted or retried, and tasks with an answer waiting.
export function countTasksToResume(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM tasks WHERE state = 'ready' AND session_id IS NOT NULL")
    .get() as { n: number };
  return row.n;
}

// Stamp an answered ask delivered: the run that carried it ended by itself.
// Already stamped stays as it was.
export function markDelivered(db: DatabaseSync, askId: number): void {
  db.prepare(
    `UPDATE messages SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE answers = ? AND delivered_at IS NULL`,
  ).run(askId);
}

/**
 * The messages the developer sent a task as context that its agent does not have
 * yet, oldest first: what the claim gives a run, and what the daemon reads again
 * while the run goes on, to hand over those sent meanwhile.
 */
export function undeliveredContext(db: DatabaseSync, taskId: number): KeptMessage[] {
  const rows = db
    .prepare(
      `SELECT id, body, created_at AS createdAt, urgent, resumes FROM messages
       WHERE task_id = ? AND kind = 'developer' AND answers IS NULL AND delivered_at IS NULL
       ORDER BY id ASC`,
    )
    .all(taskId) as unknown as (Omit<KeptMessage, "urgent" | "resumes"> & { urgent: number; resumes: number })[];
  return rows.map((r) => ({ ...r, urgent: r.urgent === 1, resumes: r.resumes === 1 }));
}

// Stamp the developer's context messages handed over: Claude Code gave them to
// the agent. Only these ids; one already stamped stays as it was.
export function markHandedOver(db: DatabaseSync, ids: readonly number[]): void {
  const stamp = db.prepare(
    `UPDATE messages SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND kind = 'developer' AND answers IS NULL AND delivered_at IS NULL`,
  );
  for (const id of ids) stamp.run(id);
}

/**
 * What an ask wants from the developer: a decision or information (`question`), a
 * plan approved (`plan`), finished work checked (`handback`). The fourth wants nothing
 * from them: `waiting` is the ask a lead ends its turn on while it waits for its slices
 * (ADR 0010), which sameboard answers itself and no list of what waits for the developer holds.
 */
export type AskKind = "question" | "plan" | "handback" | "waiting";

/** Every ask kind, in the order they are told to the agent. */
export const ASK_KINDS: readonly AskKind[] = ["question", "plan", "handback", "waiting"];

/** The kinds of ask that are for the developer: every kind but a lead's `waiting`. */
export const DEVELOPER_ASK_KINDS: readonly AskKind[] = ASK_KINDS.filter((k) => k !== "waiting");

export interface Ask {
  id: number;
  taskId: number;
  /** This ask's count among its task's asks, 1 for the first. */
  seq: number;
  question: string;
  /** Fixed when asked; an ask recorded before kinds existed reads as `question`. */
  kind: AskKind;
  /** The choices attached to it, fixed when asked; empty when there are none. */
  decisions: Decision[];
  createdAt: string;
  /** When its task's lead passed it on to the developer (`passToDeveloper`); null when it was not, and for a task with no lead. */
  passedAt: string | null;
  /** The lead's recommendation and why it did not answer, written when it passed the ask on; null otherwise. */
  recommendation: string | null;
  /** Sameboard passed it on, not its lead: the lead left it after two send-backs (`passLeftAsks`). */
  passedBySameboard: boolean;
}

export interface OpenAsk extends Ask {
  /** The lead that passed the ask on, its task's creator; null when it was not passed on, or sameboard passed it (`passedBySameboard`). */
  passedBy: { id: number; project: string } | null;
  /** How the task is named (`taskName`). */
  taskName: string;
  taskDescription: string;
  /** The name of the task's project. */
  taskProject: string;
  /** Why the task's approval was dismissed, when that happened after this ask (`dismissalReason`); null otherwise. */
  dismissal: string | null;
  /** The task's priority. */
  priority: Priority;
}

export class EmptyQuestionError extends Error {
  constructor() {
    super("The question is empty. Write what you need from the developer.");
    this.name = "EmptyQuestionError";
  }
}

export class TaskNotDoingError extends Error {
  constructor(taskId: number, state: string | undefined) {
    super(
      state === undefined
        ? `Task ${taskId} does not exist.`
        : `Task ${taskId} is ${state}, not doing, so it cannot ask the developer.`,
    );
    this.name = "TaskNotDoingError";
  }
}

export class UnknownAskKindError extends Error {
  constructor(kind: string) {
    super(`"${kind}" is not a kind of ask. Use one of: ${DEVELOPER_ASK_KINDS.join(", ")}.`);
    this.name = "UnknownAskKindError";
  }
}

// "a" or "an", before a type's name.
export function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

export class HandBackMissingError extends Error {
  constructor(type: string, deliverable: TypeRules["handsBack"]) {
    const what = handsBackName({ name: type, worktree: "branch", handsBack: deliverable });
    const missing =
      deliverable === "pull-request"
        ? `${what}, registered with the pull_request tool, and none is. Register it`
        : `${what} on the task, written with doc_write, and there is none. Write it`;
    super(
      `Not recorded: this is ${article(type)} ${type} task, and its hand-back needs ${missing}, then hand back again. ` +
        `If it cannot be delivered, hand back with impossible set to why, and the developer will read it.`,
    );
    this.name = "HandBackMissingError";
  }
}

/** What GitHub says of an open pull request at a hand-back (task 432): read by the daemon, judged by `handBackCheck`. */
export interface HandBackFacts {
  url: string;
  /** The head commit, in full. */
  head: string;
  /** The base branch's name. */
  base: string;
  /** The base's tip commit, in full, when the head does not contain it; undefined when it does, or when the base was not read. */
  missingBase?: string;
}

/** A hand-back refused by `handBackCheck`; the message says what to do, and nothing was recorded. */
export class HandBackCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandBackCheckError";
  }
}

/** The pull requests of a task whose hand-back is checked at `review.handback-checks`, and whether each one's base is (task 432). */
export interface HandBackTarget {
  url: string;
  checkBase: boolean;
}

/**
 * The open pull requests the daemon must read from GitHub before this `ask` is recorded (task 432): none unless
 * it is a hand-back without `impossible`, and then only those not approved yet (the merge queue's own
 * resolution is never refused) of a repository whose `review.handback-checks` is on; the base is
 * not checked in a repository merged by `rebase`, as `review.conflicts` is not.
 * The cheap refusals come first, so that nothing waits on GitHub for an ask that is refused anyway.
 */
export function handBackTargets(
  db: DatabaseSync,
  taskId: number,
  question: string,
  kind: AskKind,
  impossible?: string,
): HandBackTarget[] {
  if (kind !== "handback" || impossible?.trim()) return [];
  const rows = db
    .prepare("SELECT url FROM pull_requests WHERE task_id = ? AND state = 'open' AND approved_head IS NULL ORDER BY id")
    .all(taskId) as { url: string }[];
  const targets = rows
    .filter((r) => handBackChecked(db, r.url))
    .map((r) => ({ url: r.url, checkBase: mergeMethod(db, r.url) !== "rebase" }));
  if (targets.length === 0) return [];
  if (question.trim() === "") throw new EmptyQuestionError();
  refuseSecondAsk(db, taskId);
  const task = db.prepare("SELECT state FROM tasks WHERE id = ?").get(taskId) as { state: TaskState } | undefined;
  if (task?.state !== "doing") throw new TaskNotDoingError(taskId, task?.state);
  return targets;
}

/**
 * The hand-back rule (task 432), and nowhere else: for each pull request read, its head must contain its base's
 * tip, and the hand-back's text must name the head commit (7 characters or more, or all 40).
 * Throws `HandBackCheckError`, whose message says what to do.
 */
export function handBackCheck(question: string, facts: readonly HandBackFacts[]): void {
  for (const f of facts) {
    if (f.missingBase !== undefined) {
      throw new HandBackCheckError(
        `Not recorded: the head of ${f.url} (${f.head.slice(0, 7)}) does not contain ${f.base} at ${f.missingBase.slice(0, 7)}. ` +
          `Merge ${f.base} into the branch, run the checks again, push, then hand back again.`,
      );
    }
  }
  const head = (sha: string) => sha.toLowerCase();
  const words = question.match(/\b[0-9a-f]{7,40}\b/gi) ?? [];
  for (const f of facts) {
    if (!words.some((w) => head(f.head).startsWith(head(w)))) {
      throw new HandBackCheckError(
        `Not recorded: the hand-back must name the head commit of ${f.url}, which is ${f.head.slice(0, 7)}. ` +
          `Name it, and say what ran on it (the checks and tests should be run on that commit), then hand back again.`,
      );
    }
  }
}

export class ImpossibleNotHandBackError extends Error {
  constructor() {
    super("impossible says why a hand-back lacks what its task's type requires; it goes only with kind handback.");
    this.name = "ImpossibleNotHandBackError";
  }
}

/** An ask of kind `waiting` by a task that is not a lead. */
export class WaitingNotLeadError extends Error {
  constructor() {
    super("Not recorded: kind waiting is only for a lead task, which waits for its slices. Ask with kind question, plan or handback.");
    this.name = "WaitingNotLeadError";
  }
}

/** A lead that would wait while asks of its slices it was told of are neither answered nor passed on: nobody would see them. */
export class SlicesUnansweredError extends Error {
  constructor(left: readonly { id: number; project: string; label: string }[]) {
    const names = left.map((l) => `${l.project}#${l.id} (ask ${l.label})`).join(", ");
    super(
      `Not recorded: you were told of ${left.length === 1 ? "an ask" : "asks"} that you have neither answered nor passed on: ${names}. ` +
        "Until you do, the developer does not see them. Answer each with answer_task or pass it on with pass_to_developer, then wait again.",
    );
    this.name = "SlicesUnansweredError";
  }
}

/** What a lead was told about a slice and must act on before it waits again, by kind. */
const UNHANDLED_ACTION: Partial<Record<LeadEventKind, string>> = {
  merged: "merged, and a slice that depends on it is unblocked but not released",
  closed: "closed Done, and a slice that depends on it is unblocked but not released",
  failed: "failed and is still Failed",
  dropped: "dropped, and a slice still in the Backlog depends on it",
};

/** A lead that would wait while a merge, a failure or a drop it was told of still needs it, and it has not asked the developer since. */
export class SlicesLeftWaitingError extends Error {
  constructor(left: readonly { id: number; project: string; kind: LeadEventKind }[]) {
    const names = left.map((l) => `${l.project}#${l.id} ${UNHANDLED_ACTION[l.kind] ?? l.kind}`).join("; ");
    super(
      `Not recorded: you were told of ${left.length === 1 ? "an event" : "events"} you have not acted on: ${names}. ` +
        "After a merge, revise and release (ready_task) each slice whose dependencies are all Done, or ask the developer with kind plan when the revision changes what was agreed; report a failed slice, and ask what to do with the slices that depend on a dropped one, with ask on your own task. Then wait again.",
    );
    this.name = "SlicesLeftWaitingError";
  }
}

export class AskAlreadyOpenError extends Error {
  constructor(taskId: number) {
    super(
      `Task ${taskId} already has a question waiting for the developer. Only one can be open at a time. End your turn now.`,
    );
    this.name = "AskAlreadyOpenError";
  }
}

/** An `ask` by a lead in a side run (`SIDE_RUN`): its own ask is still open, and it was woken only for its slices. */
export class SideRunAskError extends Error {
  constructor(label: string) {
    super(
      `Not recorded: sameboard woke you for your slices while your ask ${label} is still open and waits for the developer. ` +
        "Do not ask: answer or pass on each ask you were told of, then end your turn.",
    );
    this.name = "SideRunAskError";
  }
}

// Refuse an ask of a task that has one open: a lead in a side run is told why it has one
// and what to do; any other has just asked.
function refuseSecondAsk(db: DatabaseSync, taskId: number): void {
  const open = openAskFor(db, taskId);
  if (open === undefined) return;
  if (sideRunAsk(db, taskId) !== undefined) throw new SideRunAskError(askLabel(open));
  throw new AskAlreadyOpenError(taskId);
}

// An ask is a `question` message; its id is the message's. Its count among its
// task's questions, selected as `seq` from `messages q`.
const SEQ_Q =
  "(SELECT count(*) FROM messages s WHERE s.task_id = q.task_id AND s.kind = 'question' AND s.id <= q.id) AS seq";
// A question `q` with no message answering it.
const OPEN_Q = "q.kind = 'question' AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = q.id)";

// An ask's kind as selected from `messages q`: NULL, written before kinds existed, reads as 'question'.
const KIND_Q = "COALESCE(q.ask_kind, 'question') AS ask_kind";
// What says whether and how a question `q` was passed on by its task's lead.
const PASSED_Q = "q.passed_at, q.recommendation, q.passed_by_sameboard";

interface AskRow {
  id: number;
  task_id: number;
  seq: number;
  question: string;
  ask_kind: AskKind;
  decisions: string | null;
  created_at: string;
  passed_at: string | null;
  recommendation: string | null;
  passed_by_sameboard: number;
}

const toDecisions = (json: string | null): Decision[] => (json === null ? [] : (JSON.parse(json) as Decision[]));

function toAsk(r: AskRow): Ask {
  return {
    id: r.id,
    taskId: r.task_id,
    seq: r.seq,
    question: r.question,
    kind: r.ask_kind,
    decisions: toDecisions(r.decisions),
    createdAt: r.created_at,
    passedAt: r.passed_at,
    recommendation: r.recommendation,
    passedBySameboard: r.passed_by_sameboard === 1,
  };
}

// Record a question for the developer, with the decisions attached to it if any, and
// set the task to Attention, together or not at all.
// The hand-back check (ADR 0008, decision 9): a hand-back is refused
// when what its type requires is missing (for a pull request: none registered on the
// task), unless `impossible` says why it cannot be delivered; that reason is then added
// to the question, so the developer reads it. `impossible` goes only with a hand-back.
// Any other kind of ask is never checked.
export function askDeveloper(
  db: DatabaseSync,
  taskId: number,
  question: string,
  kind: AskKind = "question",
  decisions: readonly Decision[] = [],
  impossible?: string,
  attachments: readonly AttachmentInput[] = [],
): Ask {
  if (question.trim() === "") throw new EmptyQuestionError();
  if (!ASK_KINDS.includes(kind)) throw new UnknownAskKindError(kind);
  const reason = impossible?.trim() || undefined;
  if (impossible !== undefined && kind !== "handback") throw new ImpossibleNotHandBackError();
  const checked = checkDecisions(decisions);
  // Nobody reads a lead's `waiting` ask, so nothing is attached to it.
  if (kind === "waiting" && attachments.length > 0) throw new AttachmentError(WAITING_NO_ATTACHMENTS, "agent");
  // Checked before anything is written: a refused file refuses the whole ask.
  const files = checkAttachments(attachments, "agent");
  const written: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state, type FROM tasks WHERE id = ?").get(taskId) as
      | { state: TaskState; type: string }
      | undefined;
    if (kind === "waiting" && !isLead(task?.type ?? null)) throw new WaitingNotLeadError();
    // The open ask first: a task that has just asked is in attention, and the
    // agent should hear that it already asked rather than that its task moved.
    refuseSecondAsk(db, taskId);
    if (task?.state !== "doing") throw new TaskNotDoingError(taskId, task?.state);
    if (kind === "waiting") {
      const left = slicesLeftUnanswered(db, taskId);
      if (left.length > 0) throw new SlicesUnansweredError(left);
      const unhandled = eventsLeftUnhandled(db, taskId);
      if (unhandled.length > 0) throw new SlicesLeftWaitingError(unhandled);
    }
    const type = kind === "handback" ? typeRules(db, task.type) : undefined;
    if (type !== undefined && reason === undefined && !delivered(db, taskId, type.handsBack)) {
      throw new HandBackMissingError(type.name, type.handsBack);
    }
    // The reason, whenever given, is shown with the hand-back rather than dropped.
    const what = type !== undefined ? handsBackName(type) : "what was asked";
    const body = reason === undefined ? question.trim() : `${question.trim()}\n\nHanded back without ${what}: ${reason}`;
    let row: AskRow;
    try {
      row = db
        .prepare(
          `INSERT INTO messages (task_id, kind, body, ask_kind, decisions) VALUES (?, 'question', ?, ?, ?)
           RETURNING id, task_id, body AS question, ask_kind, decisions, created_at, passed_at, recommendation, passed_by_sameboard, 0 AS seq`,
        )
        .get(taskId, body, kind, checked.length === 0 ? null : JSON.stringify(checked)) as unknown as AskRow;
      row.seq = (
        db.prepare("SELECT count(*) AS n FROM messages WHERE task_id = ? AND kind = 'question'").get(taskId) as {
          n: number;
        }
      ).n;
    } catch (err) {
      if (/at most one open question/.test((err as Error).message)) {
        throw new AskAlreadyOpenError(taskId);
      }
      throw err;
    }
    storeAttachments(db, row.id, files, written);
    // Asking again shows the agent read the answer its run carried. While the task
    // is Doing no new answer can arrive, so any undelivered one is that answer.
    db.prepare(
      `UPDATE messages SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE task_id = ? AND answers IS NOT NULL AND delivered_at IS NULL`,
    ).run(taskId);
    db.prepare(`UPDATE tasks SET ${setState("'attention'")} WHERE id = ?`).run(taskId);
    // An ask of a task that waits to merge (the hand-back after the merge queue's
    // resolution) is not its lead's: the merge queue deals with it, and its approval stays.
    if (kind !== "waiting" && !waitsToMerge(db, taskId)) recordLeadEvent(db, taskId, "asked", row.id);
    db.exec("COMMIT");
    return toAsk(row);
  } catch (err) {
    db.exec("ROLLBACK");
    removeWritten(written);
    throw err;
  }
}

/** What refuses a lead's `waiting` ask that carries attachments. */
export const WAITING_NO_ATTACHMENTS = "An ask of kind waiting carries no attachments: nobody reads it.";

// Whether task `taskId` has what a type hands back: for a pull request, one registered on
// it, in any state; for findings, a doc of the task titled `Findings`; for a decision, a
// doc of the task titled `Decision`, or whose title starts with `ADR` (case counts); for
// a brief, a doc of the task titled `Brief`; for a custom type's doc, a doc of the task
// titled exactly as the type says (case counts).
function delivered(db: DatabaseSync, taskId: number, deliverable: TypeRules["handsBack"]): boolean {
  // A human type (ADR 0018) hands back nothing, so nothing is missing.
  if (deliverable === null) return true;
  if (typeof deliverable !== "string") {
    return db.prepare("SELECT 1 FROM docs WHERE task_id = ? AND title = ? LIMIT 1").get(taskId, deliverable.doc) !== undefined;
  }
  switch (deliverable) {
    case "pull-request":
      return db.prepare("SELECT 1 FROM pull_requests WHERE task_id = ? LIMIT 1").get(taskId) !== undefined;
    case "findings-doc":
      return db.prepare("SELECT 1 FROM docs WHERE task_id = ? AND title = ? LIMIT 1").get(taskId, FINDINGS_DOC) !== undefined;
    case "decision-doc":
      return (
        db
          .prepare("SELECT 1 FROM docs WHERE task_id = ? AND (title = ? OR substr(title, 1, ?) = ?) LIMIT 1")
          .get(taskId, DECISION_DOC, ADR_PREFIX.length, ADR_PREFIX) !== undefined
      );
    case "brief-doc":
      return db.prepare("SELECT 1 FROM docs WHERE task_id = ? AND title = ? LIMIT 1").get(taskId, BRIEF_DOC) !== undefined;
  }
}

// Whether a doc titled `title` on a task is what a type that hands back `deliverable`
// needs, as `delivered` recognises it.
function isHandBackDoc(deliverable: TypeRules["handsBack"], title: string): boolean {
  // A human type (ADR 0018) hands back nothing, so no doc of it is held on it.
  if (deliverable === null) return false;
  if (typeof deliverable !== "string") return title === deliverable.doc;
  switch (deliverable) {
    case "pull-request":
      return false;
    case "findings-doc":
      return title === FINDINGS_DOC;
    case "decision-doc":
      return title === DECISION_DOC || title.startsWith(ADR_PREFIX);
    case "brief-doc":
      return title === BRIEF_DOC;
  }
}

/** The longest note, in characters. */
export const MAX_NOTE = 2000;
/** How many notes one task's agent may write, over the task's whole life. */
export const MAX_NOTES_PER_TASK = 50;
/** How many notes a lead's agent may write: it notes each scoping step and each slice it releases. */
export const MAX_NOTES_PER_LEAD = 500;

/** How many notes the agent of a task of type `type` may write. */
export function maxNotes(type: string): number {
  return isLead(type) ? MAX_NOTES_PER_LEAD : MAX_NOTES_PER_TASK;
}

/** A note that is empty or too long. */
export class NoteTextError extends Error {
  constructor(length: number) {
    super(
      length === 0
        ? "The note is empty. Write what the developer should know."
        : `The note is ${length} characters long; a note is at most ${MAX_NOTE} characters. Shorten it, or put the rest in a doc.`,
    );
    this.name = "NoteTextError";
  }
}

export class NoteLimitError extends Error {
  constructor(taskId: number, limit: number = MAX_NOTES_PER_TASK) {
    super(
      `Task ${taskId} already has ${limit} notes, the most one task may have; the note was not recorded. Carry on without notes: what the developer must know goes in your ask.`,
    );
    this.name = "NoteLimitError";
  }
}

export class NoteTaskNotDoingError extends Error {
  constructor(taskId: number, state: TaskState) {
    super(`Task ${taskId} is ${state}, not doing, so its agent cannot add a note.`);
    this.name = "NoteTaskNotDoingError";
  }
}

// Add a note by the agent of task `taskId` to its conversation (the note tool). The
// task must be Doing, as for an ask; nothing but the message is written, so no state,
// pause request or delivery mark changes. Refused: an empty note, one over MAX_NOTE
// characters, and one more than its type allows (maxNotes).
// With `attachments`, checked before anything is written, their rows and files are kept
// with the note, and the files written are removed if it is refused.
export function addNote(db: DatabaseSync, taskId: number, text: string, attachments: readonly AttachmentInput[] = []): void {
  const body = text.trim();
  if (body === "" || body.length > MAX_NOTE) throw new NoteTextError(body.length);
  const files = checkAttachments(attachments, "agent");
  const written: string[] = [];
  try {
    inTransaction(db, () => {
      const task = getTask(db, taskId);
      if (task.state !== "doing") throw new NoteTaskNotDoingError(taskId, task.state);
      const { n } = db.prepare("SELECT count(*) AS n FROM messages WHERE task_id = ? AND kind = 'note' AND seen_by IS NULL").get(taskId) as {
        n: number;
      };
      const limit = maxNotes(task.type);
      if (n >= limit) throw new NoteLimitError(taskId, limit);
      const entry = Number(db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'note', ?)").run(taskId, body).lastInsertRowid);
      storeAttachments(db, entry, files, written);
    });
  } catch (err) {
    removeWritten(written);
    throw err;
  }
}

// The task's open ask, if it has one.
export function openAskFor(db: DatabaseSync, taskId: number): Ask | undefined {
  const row = db
    .prepare(
      `SELECT q.id, q.task_id, ${SEQ_Q}, q.body AS question, ${KIND_Q}, q.decisions, q.created_at, ${PASSED_Q} FROM messages q WHERE q.task_id = ? AND ${OPEN_Q}`,
    )
    .get(taskId) as unknown as AskRow | undefined;
  return row === undefined ? undefined : toAsk(row);
}

// Every open ask whose task is waiting in Attention, oldest first, with its task's
// description. The open ask of a closed task stays in the table but is not listed.
// With `kind`, only the asks of that kind; one recorded before kinds existed is a `question`.
// A task that waits to merge (`waitsToMerge`) does not wait for the developer: its hand-back is left out.
// So is an ask that is with its task's lead (`waitsForLead`), until the lead passes it on, and
// a lead's own `waiting` ask, always: neither is for the developer.
// The ask of a lead in a side run (`SIDE_RUN`: Ready or Doing, woken for its slices) stays listed (task 498).
export function listOpenAsks(db: DatabaseSync, kind?: AskKind): OpenAsk[] {
  if (kind !== undefined && !DEVELOPER_ASK_KINDS.includes(kind)) throw new UnknownAskKindError(kind);
  const rows = db
    .prepare(
      `SELECT q.id, q.task_id, ${SEQ_Q}, q.body AS question, ${KIND_Q}, q.decisions, q.created_at, ${PASSED_Q}, t.title, t.description, t.created_by, t.priority, p.name AS project
       FROM messages q JOIN tasks t ON t.id = q.task_id JOIN projects p ON p.id = t.project_id
       WHERE ${OPEN_Q} AND (t.state = 'attention' OR ${SIDE_RUN}) AND NOT (${WAITS_TO_MERGE}) AND NOT (${WAITS_FOR_LEAD})
         AND COALESCE(q.ask_kind, 'question') <> 'waiting'
         AND (? IS NULL OR COALESCE(q.ask_kind, 'question') = ?) ORDER BY q.id ASC`,
    )
    .all(kind ?? null, kind ?? null) as unknown as (AskRow & {
    title: string | null;
    description: string;
    project: string;
    created_by: number | null;
    priority: number;
  })[];
  return rows.map((r) => toOpenAsk(db, r));
}

type OpenAskRow = AskRow & { title: string | null; description: string; project: string; created_by: number | null; priority: number };

function toOpenAsk(db: DatabaseSync, r: OpenAskRow): OpenAsk {
  return {
    ...toAsk(r),
    passedBy: r.passed_at === null || r.created_by === null || r.passed_by_sameboard === 1 ? null : taskLabelOf(db, r.created_by),
    taskName: taskName(r),
    taskDescription: r.description,
    taskProject: r.project,
    dismissal: dismissalReason(db, r.task_id),
    priority: priorityOfRank(r.priority),
  };
}

/**
 * One ask by its entry's id, open or answered, shaped as `listOpenAsks` gives it. It says nothing
 * of whom the ask is with: that is `listOpenAsks`'s alone. The phone reads an ask it sent after it
 * left that list (to mark it), and for its text.
 */
export function askById(db: DatabaseSync, id: number): OpenAsk | undefined {
  const r = db
    .prepare(
      `SELECT q.id, q.task_id, ${SEQ_Q}, q.body AS question, ${KIND_Q}, q.decisions, q.created_at, ${PASSED_Q}, t.title, t.description, t.created_by, t.priority, p.name AS project
       FROM messages q JOIN tasks t ON t.id = q.task_id JOIN projects p ON p.id = t.project_id
       WHERE q.id = ? AND q.kind = 'question'`,
    )
    .get(id) as unknown as OpenAskRow | undefined;
  return r === undefined ? undefined : toOpenAsk(db, r);
}

export interface AnsweredAsk extends Ask {
  answer: string;
  answeredAt: string;
}

/** An ask of one task, answered or not: `answer` and `answeredAt` are null while it is open. */
export interface TaskAsk extends Ask {
  answer: string | null;
  answeredAt: string | null;
  /** The lead whose agent wrote the answer (answer_task); null for the developer's and sameboard's own, and while it is open. */
  answeredBy: { id: number; project: string } | null;
}

// Every ask of a task, answered and open, oldest first.
export function listAsksForTask(db: DatabaseSync, taskId: number): TaskAsk[] {
  if (db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId) === undefined) {
    throw new UnknownTaskError(taskId);
  }
  const rows = db
    .prepare(
      `SELECT q.id, q.task_id, ${SEQ_Q}, q.body AS question, ${KIND_Q}, q.decisions, q.created_at, ${PASSED_Q}, d.body AS answer, d.created_at AS answered_at, d.answered_by
       FROM messages q LEFT JOIN messages d ON d.answers = q.id
       WHERE q.task_id = ? AND q.kind = 'question' ORDER BY q.id ASC`,
    )
    .all(taskId) as unknown as (AskRow & { answer: string | null; answered_at: string | null; answered_by: number | null })[];
  return rows.map((r) => ({
    ...toAsk(r),
    answer: r.answer,
    answeredAt: r.answered_at,
    answeredBy: r.answered_by === null ? null : taskLabelOf(db, r.answered_by),
  }));
}

/**
 * Who wrote a message of a task's conversation: the agent (`question` through ask,
 * `note`), the developer (`developer`), or sameboard itself (`system`).
 */
export type MessageKind = "question" | "note" | "developer" | "system";

/** One message of a task's conversation. */
export interface Message {
  id: number;
  taskId: number;
  kind: MessageKind;
  body: string;
  createdAt: string;
  /** A question's label, `3-1`; null for every other kind. */
  label: string | null;
  /** A question's ask kind (`question` for one asked before kinds existed); null for every other kind. */
  askKind: AskKind | null;
  /** A question's decisions; empty when it has none, and for every other kind. */
  decisions: Decision[];
  /** A developer message's question (its id); null when it is context, and for every other kind. */
  answers: number | null;
  /** When a developer message was handed to the agent; null until then, and for every other kind. */
  deliveredAt: string | null;
  /** A context message sent to cut in on a working agent (`--now`); false for every other. */
  urgent: boolean;
  /** A sighting: the task whose agent saw this triage task's problem again (triage_seen); null for every other message. */
  seenBy: { id: number; project: string } | null;
  /** When a question was passed on to the developer by its task's lead; null when it was not, and for every other kind. */
  passedAt: string | null;
  /** The lead's recommendation on a question it passed on; null otherwise. */
  recommendation: string | null;
  /** Sameboard passed the question on, not its lead (`passLeftAsks`). */
  passedBySameboard: boolean;
  /** The lead whose agent wrote an answer (answer_task); null for the developer's and sameboard's own, and for every other message. */
  answeredBy: { id: number; project: string } | null;
}

// A task's conversation: every message, in order.
export function listConversation(db: DatabaseSync, taskId: number): Message[] {
  if (db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId) === undefined) {
    throw new UnknownTaskError(taskId);
  }
  const rows = db
    .prepare(
      `SELECT q.id, q.task_id, q.kind, q.body, q.decisions, q.created_at, q.answers, q.delivered_at, q.urgent,
              q.seen_by, (SELECT p.name FROM tasks s JOIN projects p ON p.id = s.project_id WHERE s.id = q.seen_by) AS seen_by_project,
              q.passed_at, q.recommendation, q.passed_by_sameboard,
              q.answered_by, (SELECT p.name FROM tasks s JOIN projects p ON p.id = s.project_id WHERE s.id = q.answered_by) AS answered_by_project,
              CASE q.kind WHEN 'question' THEN ${SEQ_Q.replace(/ AS seq$/, "")} END AS seq,
              CASE q.kind WHEN 'question' THEN COALESCE(q.ask_kind, 'question') END AS ask_kind
       FROM messages q WHERE q.task_id = ? ORDER BY q.id ASC`,
    )
    .all(taskId) as unknown as {
    id: number;
    task_id: number;
    kind: MessageKind;
    body: string;
    created_at: string;
    answers: number | null;
    delivered_at: string | null;
    seq: number | null;
    ask_kind: AskKind | null;
    decisions: string | null;
    urgent: number;
    seen_by: number | null;
    seen_by_project: string | null;
    passed_at: string | null;
    recommendation: string | null;
    passed_by_sameboard: number;
    answered_by: number | null;
    answered_by_project: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    taskId: r.task_id,
    kind: r.kind,
    body: r.body,
    createdAt: r.created_at,
    label: r.seq === null ? null : askLabel({ taskId: r.task_id, seq: r.seq }),
    askKind: r.ask_kind,
    decisions: toDecisions(r.decisions),
    answers: r.answers,
    deliveredAt: r.delivered_at,
    urgent: r.urgent === 1,
    seenBy:
      r.seen_by === null ? null : { id: r.seen_by, project: r.seen_by_project! },
    passedAt: r.passed_at,
    recommendation: r.recommendation,
    passedBySameboard: r.passed_by_sameboard === 1,
    answeredBy: r.answered_by === null ? null : { id: r.answered_by, project: r.answered_by_project! },
  }));
}

export class EmptyAnswerError extends Error {
  constructor() {
    super("The answer is empty. Write what the agent should know.");
    this.name = "EmptyAnswerError";
  }
}

/** How the developer names an ask: its task's id and its count among that task's asks, `3-1`. */
export function askLabel(ask: { taskId: number; seq: number }): string {
  return `${ask.taskId}-${ask.seq}`;
}

/** The label's task id and count, or undefined when `text` is not of the form `<task>-<n>`. */
export function parseAskLabel(text: string): { taskId: number; seq: number } | undefined {
  const m = /^([1-9]\d*)-([1-9]\d*)$/.exec(text);
  return m === null ? undefined : { taskId: Number(m[1]), seq: Number(m[2]) };
}

/** The row id of the ask with this label, or undefined when there is none. */
export function findAskId(db: DatabaseSync, label: { taskId: number; seq: number }): number | undefined {
  const row = db
    .prepare("SELECT id FROM messages WHERE task_id = ? AND kind = 'question' ORDER BY id ASC LIMIT 1 OFFSET ?")
    .get(label.taskId, label.seq - 1) as { id: number } | undefined;
  return row?.id;
}

export class UnknownAskError extends Error {
  constructor(askId: number | string) {
    super(`Ask ${askId} does not exist.`);
    this.name = "UnknownAskError";
  }
}

/** Picks made for a question that is no longer the one waiting: the screen they were made on is out of date. */
export class AskNotWaitingError extends Error {
  constructor(label: string) {
    super(`Ask ${label} is no longer waiting for an answer, so nothing was sent. Read the task again and answer what it asks now.`);
    this.name = "AskNotWaitingError";
  }
}

export class EmptyMessageError extends Error {
  constructor(what: "message" | "note" = "message") {
    super(what === "note" ? "The note is empty. Write what you want to keep on the task." : "The message is empty. Write what the agent should know.");
    this.name = "EmptyMessageError";
  }
}

/** A message to a human task (ADR 0018), which no agent reads: the developer writes notes on it instead (decision 15). */
export class HumanTaskTellError extends Error {
  constructor(task: { id: number; project: string; type: string }) {
    super(`${task.project}#${task.id} is ${article(task.type)} ${task.type} task: no agent reads messages on it. Write a note with sameboard task note ${task.id}.`);
    this.name = "HumanTaskTellError";
  }
}

/** A note asked of an agent's task: notes are on human tasks only, and what the developer writes to an agent is a message (decision 10). */
export class NotHumanNoteError extends Error {
  constructor(task: { id: number; project: string; type: string }) {
    super(`${task.project}#${task.id} is ${article(task.type)} ${task.type} task: notes are for a task you work yourself. Write to its agent with sameboard task tell ${task.id}.`);
    this.name = "NotHumanNoteError";
  }
}

export class TaskIsClosedError extends Error {
  constructor(task: { id: number; project: string }) {
    super(`${task.project}#${task.id} is closed.`);
    this.name = "TaskIsClosedError";
  }
}

/** A message to a lead in a side run (`SIDE_RUN`): nothing is stored, and it is to be sent again once the run has ended. */
export class LeadAnsweringSlicesError extends Error {
  constructor(task: { id: number; project: string }, label: string) {
    super(
      `${task.project}#${task.id} is answering its slices: sameboard woke it while its ask ${label} waits for you. Nothing was sent. Send it again in a moment.`,
    );
    this.name = "LeadAnsweringSlicesError";
  }
}

/**
 * What a message to a task turned out to be (ADR 0006): the answer to its open
 * question (`answered`, the task back in Ready), what resumes it after the developer
 * paused it (`resumed`, back in Ready too), or context kept for its next run (`kept`; `running` when an agent is at work on it now; `urgent` when it cuts in on
 * that agent).
 */
type Told =
  | { outcome: "answered"; task: Task; label: string; answer: string }
  | { outcome: "resumed"; task: Task }
  | { outcome: "kept"; task: Task; running: boolean; urgent: boolean };
export type TellResult = Told & {
  /** The pull requests whose approval the message withdrew, by name (`owner/repo#12`); empty when none was approved. */
  withdrawn: string[];
};

/** An answer given by choosing options, with words of the developer's own if they add any. */
export interface PickedAnswer {
  picks: Picks;
  comment?: string;
  /** The label of the question the picks were made for; given, any other question refuses them (AskNotWaitingError). */
  ask?: string;
}

/**
 * A task's situation, which decides what a message to it is (ADR 0006): the answer
 * (`question`), what resumes it (`paused`), context for the agent at work (`working`;
 * `pausing`, when that agent is about to be stopped), context kept for the next run
 * (`notRunning`), or refused (`closed`).
 */
export type Situation = "question" | "paused" | "working" | "pausing" | "notRunning" | "closed";

/** The situation of `task`, with the question waiting when it is `question`. */
function situationWithAsk(db: DatabaseSync, task: Task): { situation: Situation; ask: Ask | undefined } {
  const at = (situation: Situation, ask?: Ask) => ({ situation, ask });
  switch (task.state) {
    case "done":
    case "dropped":
      return at("closed");
    case "attention": {
      const ask = openAskFor(db, task.id);
      return at(ask === undefined ? "paused" : "question", ask);
    }
    case "doing":
      return at(pauseRequested(db, task.id) ? "pausing" : "working");
    case "backlog":
    case "ready":
    case "failed":
      return at("notRunning");
  }
}

export function taskSituation(db: DatabaseSync, task: Task): Situation {
  return situationWithAsk(db, task).situation;
}

// Tell a task something. In one transaction, the task's situation decides what the
// message is: the answer when it waits in Attention on an open question (stored as
// before: the task goes back to Ready and is resumed first), what resumes it when it
// waits there paused (back to Ready too), context otherwise, kept for its next run and
// starting nothing. A closed task refuses it. Picks (a
// choice for each of the open question's decisions) are only ever an answer: they
// are composed into its text here, and refused when no question waits, or when
// they name a question (`ask`) other than the one waiting. `now` makes a message to a
// working agent urgent, to be handed over at once; for any other task it changes nothing.
// Any message withdraws the approvals of the task's pull requests (ADR 0009), in the same transaction.
export function tellTask(
  db: DatabaseSync,
  taskId: number,
  message: string | PickedAnswer,
  options: { now?: boolean; attachments?: readonly AttachmentInput[]; ask?: string } = {},
): TellResult {
  // Checked before anything is written: a refused file refuses the whole message.
  const files = checkAttachments(options.attachments ?? []);
  const written: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const told = tellTaskWithin(db, taskId, message, options, files, written);
    db.exec("COMMIT");
    return told;
  } catch (err) {
    db.exec("ROLLBACK");
    removeWritten(written);
    throw err;
  }
}

/**
 * What `tellTask` does inside a transaction the caller holds (`BEGIN IMMEDIATE`, committed or
 * rolled back by it): all its rules, none copied, returning what `tellTask` returns. The phone
 * answers inside the transaction that records its update (src/core/phone-answers.ts), which the
 * transaction of `tellTask` itself cannot join. Nothing else calls it; `files` are what
 * `checkAttachments` gave, `written` collects the paths written, for the caller to remove on a rollback.
 * With `options.ask`, a text is refused (AskNotWaitingError) unless that question is the one waiting, as picks are.
 */
export function tellTaskWithin(
  db: DatabaseSync,
  taskId: number,
  message: string | PickedAnswer,
  options: { now?: boolean; ask?: string },
  files: readonly CheckedAttachment[] = [],
  written: string[] = [],
): TellResult {
  const task = getTask(db, taskId);
  // A human task has no agent to tell: what the developer writes on it is a note (`noteTask`).
  if (isHuman(task.type)) throw new HumanTaskTellError(task);
  const { situation, ask } = situationWithAsk(db, task);
  if (situation === "closed") throw new TaskIsClosedError(task);
  // A lead in a side run takes no message: its ask cannot be answered until the run ends (S1 of the doc `Decision` of kaizen#434).
  const own = sideRunAsk(db, taskId);
  if (own !== undefined) throw new LeadAnsweringSlicesError(task, askLabel(own));
  const named = typeof message === "string" ? options.ask : message.ask;
  if (named !== undefined && (ask === undefined || askLabel(ask) !== named)) {
    throw new AskNotWaitingError(named);
  }
  if (typeof message !== "string" && ask === undefined) {
    throw new PicksError(`${task.project}#${task.id} is not waiting on a question, so there is nothing to pick.`);
  }
  const body = typeof message === "string" ? message.trim() : composeAnswer(ask!.decisions, message.picks, message.comment);
  if (body === "") throw files.length > 0 ? new AttachmentError(ATTACHMENT_NEEDS_TEXT) : new EmptyMessageError();
  let result: Told;
  let entry: number;
  if (ask !== undefined) {
    // A slice's lead is told of the developer's own answer at its next wake.
    storeAnswer(db, { id: ask.id, task_id: ask.taskId, seq: ask.seq }, body, { tellLead: true });
    entry = (db.prepare("SELECT id FROM messages WHERE answers = ?").get(ask.id) as { id: number }).id;
    result = { outcome: "answered", task: getTask(db, taskId), label: askLabel(ask), answer: body };
  } else if (situation === "paused") {
    entry = Number(db.prepare("INSERT INTO messages (task_id, kind, body, resumes) VALUES (?, 'developer', ?, 1)").run(taskId, body).lastInsertRowid);
    db.prepare(`UPDATE tasks SET ${setState("'ready'")} WHERE id = ?`).run(taskId);
    result = { outcome: "resumed", task: getTask(db, taskId) };
  } else {
    const running = situation === "working" || situation === "pausing";
    const urgent = running && options.now === true;
    entry = Number(
      db.prepare("INSERT INTO messages (task_id, kind, body, urgent) VALUES (?, 'developer', ?, ?)").run(taskId, body, urgent ? 1 : 0).lastInsertRowid,
    );
    result = { outcome: "kept", task, running, urgent };
  }
  storeAttachments(db, entry, files, written);
  // Whatever the message is, the agent may push because of it: what was approved may not be what merges.
  const withdrawn = withdrawApprovals(db, taskId, undefined, ": you sent a message");
  return { ...result, withdrawn };
}

/**
 * The developer's note on a human task (ADR 0018, decisions 10 and 19): stored as the existing
 * `developer` entry, never handed over (`delivered_at` NULL), with its attachments. It changes no
 * state and withdraws no approval: no agent reads it, so nothing may push because of it. Refused
 * on a task of another type (`NotHumanNoteError`) and on a closed one (`TaskIsClosedError`).
 */
export function noteTask(
  db: DatabaseSync,
  taskId: number,
  text: string,
  options: { attachments?: readonly AttachmentInput[] } = {},
): { task: Task; entry: number } {
  const files = checkAttachments(options.attachments ?? []);
  const written: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = getTask(db, taskId);
    if (!isHuman(task.type)) throw new NotHumanNoteError(task);
    if (task.state === "done" || task.state === "dropped") throw new TaskIsClosedError(task);
    const body = text.trim();
    if (body === "") throw files.length > 0 ? new AttachmentError(ATTACHMENT_NEEDS_TEXT) : new EmptyMessageError("note");
    const entry = Number(db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'developer', ?)").run(taskId, body).lastInsertRowid);
    storeAttachments(db, entry, files, written);
    db.exec("COMMIT");
    return { task, entry };
  } catch (err) {
    db.exec("ROLLBACK");
    removeWritten(written);
    throw err;
  }
}

// The rows are gone with the transaction: so are the files written for them.
function removeWritten(written: readonly string[]): void {
  for (const path of written) {
    try {
      rmSync(path, { force: true });
    } catch {
      // not a file we can remove (a directory in its place): left as it is, the refusal stands
    }
  }
}

// Write an answer on an open ask and set its task to Ready. Inside the caller's
// transaction, which has checked that the ask is open and its task in Attention.
// `answeredBy` is the lead's task whose agent wrote it (answer_task); `tellLead` records the
// answer, the developer's own, as an event for the task's lead.
function storeAnswer(
  db: DatabaseSync,
  ask: { id: number; task_id: number; seq: number },
  answer: string,
  options: { answeredBy?: number; verdict?: Verdict; tellLead?: boolean } = {},
): AnsweredAsk {
  const stored = db
    .prepare(
      `INSERT INTO messages (task_id, kind, body, answers, answered_by, verdict) VALUES (?, 'developer', ?, ?, ?, ?)
       RETURNING id, body, created_at`,
    )
    .get(ask.task_id, answer, ask.id, options.answeredBy ?? null, options.verdict ?? null) as { id: number; body: string; created_at: string };
  if (options.tellLead) recordLeadEvent(db, ask.task_id, "answered", stored.id);
  const question = db
    .prepare(
      `SELECT q.id, q.task_id, ${ask.seq} AS seq, q.body AS question, ${KIND_Q}, q.decisions, q.created_at, ${PASSED_Q} FROM messages q WHERE q.id = ?`,
    )
    .get(ask.id) as unknown as AskRow;
  db.prepare(`UPDATE tasks SET ${setState("'ready'")} WHERE id = ?`).run(ask.task_id);
  return { ...toAsk(question), answer: stored.body, answeredAt: stored.created_at };
}

/** The directory of the attachments' files: `attachments/` beside the database, in the home (decision 1). */
export function attachmentsDir(db: DatabaseSync): string {
  const location = db.location();
  if (location === null) throw new Error("An in-memory database keeps no attachments.");
  return join(dirname(location), "attachments");
}

/**
 * Write the rows and the files of an entry's attachments, inside the caller's
 * transaction; each file is named by its row's id, never by the name its sender gave
 * (m4), and replaces any file left at that name. Each path is added to `written`
 * before its write, for the caller to remove if the transaction does not commit.
 */
function storeAttachments(db: DatabaseSync, messageId: number, files: readonly CheckedAttachment[], written: string[]): void {
  if (files.length === 0) return;
  const dir = attachmentsDir(db);
  mkdirSync(dir, { recursive: true });
  for (const file of files) {
    const { id } = db
      .prepare("INSERT INTO attachments (message_id, name, kind, size) VALUES (?, ?, ?, ?) RETURNING id")
      .get(messageId, file.name, file.kind, file.content.length) as { id: number };
    const path = join(dir, String(id));
    // Recorded before writing, so that a write failing part-way is removed too. Overwritten, never refused:
    // an id just allocated in this transaction owns no file, and one found there was left by a write that never
    // committed (a full disk, a daemon that died, a database restored beside a newer attachments/), which would
    // otherwise refuse every later attachment as SQLite hands the same id out again.
    written.push(path);
    writeFileSync(path, file.content, { mode: 0o600 });
  }
}

/** A file attached to a conversation entry, as its row says; its content is the file `attachmentPath` names. */
export interface Attachment {
  id: number;
  messageId: number;
  name: string;
  kind: AttachmentKind;
  /** In bytes. */
  size: number;
  createdAt: string;
}

const toAttachment = (r: { id: number; message_id: number; name: string; kind: AttachmentKind; size: number; created_at: string }): Attachment => ({
  id: r.id,
  messageId: r.message_id,
  name: r.name,
  kind: r.kind,
  size: r.size,
  createdAt: r.created_at,
});

/** The attachments of a task's conversation, by entry, each entry's in the order they were sent; an entry without any is absent. */
export function listAttachments(db: DatabaseSync, taskId: number): Map<number, Attachment[]> {
  const rows = db
    .prepare(
      `SELECT a.id, a.message_id, a.name, a.kind, a.size, a.created_at FROM attachments a
       JOIN messages m ON m.id = a.message_id WHERE m.task_id = ? ORDER BY a.message_id, a.id`,
    )
    .all(taskId) as Parameters<typeof toAttachment>[0][];
  const byEntry = new Map<number, Attachment[]>();
  for (const row of rows) {
    const attachment = toAttachment(row);
    byEntry.set(attachment.messageId, [...(byEntry.get(attachment.messageId) ?? []), attachment]);
  }
  return byEntry;
}

/** The attachments of the entries with these ids, by entry; an entry without any is absent. */
export function attachmentsOfEntries(db: DatabaseSync, ids: readonly number[]): Map<number, Attachment[]> {
  const byEntry = new Map<number, Attachment[]>();
  if (ids.length === 0) return byEntry;
  const rows = db
    .prepare(
      `SELECT id, message_id, name, kind, size, created_at FROM attachments WHERE message_id IN (${ids.map(() => "?").join(",")}) ORDER BY message_id, id`,
    )
    .all(...ids) as Parameters<typeof toAttachment>[0][];
  for (const row of rows) {
    const attachment = toAttachment(row);
    byEntry.set(attachment.messageId, [...(byEntry.get(attachment.messageId) ?? []), attachment]);
  }
  return byEntry;
}

/** An attachment by its id; undefined when there is none. */
export function getAttachment(db: DatabaseSync, id: number): Attachment | undefined {
  const row = db.prepare("SELECT id, message_id, name, kind, size, created_at FROM attachments WHERE id = ?").get(id);
  return row === undefined ? undefined : toAttachment(row as Parameters<typeof toAttachment>[0]);
}

/** The file holding an attachment's content; it can be missing behind its row, which every reader survives. */
export function attachmentPath(db: DatabaseSync, id: number): string {
  return join(attachmentsDir(db), String(id));
}

export type PullRequestState = "open" | "merged" | "closed";

/** A pull request registered on a task, with its state as last learned from GitHub. */
export interface PullRequest {
  id: number;
  taskId: number;
  url: string;
  /** Its number on GitHub, the end of its link. */
  number: number;
  state: PullRequestState;
  createdAt: string;
  /** The head commit the daemon last saw on GitHub; null until its first round. */
  head: string | null;
  /** The base branch the daemon last saw on GitHub; null until its first round. */
  base: string | null;
  /** The commit the developer approved; null when it is not approved. */
  approvedHead: string | null;
  /** When the approval was given; null when it is not approved. */
  approvedAt: string | null;
  /** The approved commit a resolution of conflicts started from, at this approval; null when none was asked. */
  resolutionFrom: string | null;
  /** When that resolution was asked of the agent; null when none was. */
  resolutionAskedAt: string | null;
  /** When the approved commit first waited at the head of its queue for its checks alone; null when it has not. */
  checksWaitFrom: string | null;
}

interface PullRequestRow {
  id: number;
  task_id: number;
  url: string;
  state: PullRequestState;
  created_at: string;
  head: string | null;
  base: string | null;
  approved_head: string | null;
  approved_at: string | null;
  resolution_from: string | null;
  resolution_asked_at: string | null;
  checks_wait_from: string | null;
}

const PR_COLUMN_NAMES = [
  "id",
  "task_id",
  "url",
  "state",
  "created_at",
  "head",
  "base",
  "approved_head",
  "approved_at",
  "resolution_from",
  "resolution_asked_at",
  "checks_wait_from",
];
const PR_COLUMNS = PR_COLUMN_NAMES.join(", ");

function toPullRequest(r: PullRequestRow): PullRequest {
  return {
    id: r.id,
    taskId: r.task_id,
    url: r.url,
    number: Number(/\/pull\/(\d+)$/.exec(r.url)?.[1] ?? 0),
    state: r.state,
    createdAt: r.created_at,
    head: r.head,
    base: r.base,
    approvedHead: r.approved_head,
    approvedAt: r.approved_at,
    resolutionFrom: r.resolution_from,
    resolutionAskedAt: r.resolution_asked_at,
    checksWaitFrom: r.checks_wait_from,
  };
}

/** A pull request's name as GitHub writes it, `owner/repo#12`; any other link as it is. */
export function pullRequestName(url: string): string {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url);
  return m === null ? url : `${m[1]}#${m[2]}`;
}

/** The page of a commit on GitHub, in the repository of the pull request `url`; undefined when `url` is not a GitHub pull request. */
export function commitLink(url: string, commit: string): string | undefined {
  const m = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/pull\/\d+$/.exec(url);
  return m === null ? undefined : `${m[1]}/commit/${commit}`;
}

/** A commit's short hash: its first seven characters. */
export function shortHash(commit: string): string {
  return commit.slice(0, 7);
}

const PULL_REQUEST_URL = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/[1-9]\d*$/;

export class PullRequestUrlError extends Error {
  constructor(url: string) {
    super(
      `"${url}" is not a pull request link. Give the full link, exactly of the form https://github.com/<owner>/<repo>/pull/<number>.`,
    );
    this.name = "PullRequestUrlError";
  }
}

export class TaskClosedError extends Error {
  constructor(taskId: number, state: string) {
    super(`Task ${taskId} is closed (${state}); a pull request cannot be registered on it.`);
    this.name = "TaskClosedError";
  }
}

export class PullRequestNotExpectedError extends Error {
  constructor(type: string, deliverable: TypeRules["handsBack"]) {
    super(
      `Not registered: this is ${article(type)} ${type} task, which hands back ${handsBackName({ name: type, worktree: "branch", handsBack: deliverable })}, not a pull request. ` +
        `It does not commit, push or open pull requests; if answering needs a change to the code, ask the developer.`,
    );
    this.name = "PullRequestNotExpectedError";
  }
}

// Record a pull request on an open task, to be watched: an agent's, from its tool. Only a
// GitHub pull request link is accepted. The same link again changes nothing: `added` is then false.
export function registerPullRequest(
  db: DatabaseSync,
  taskId: number,
  url: string,
): { pullRequest: PullRequest; added: boolean } {
  return insertPullRequest(db, taskId, url, "agent");
}

// The developer links a pull request of their own to an open human task (`task link`,
// slice F of human-tasks#362): followed, approved and merged as an agent's. Refused on a
// task of another type, whose agent registers its own; otherwise as `registerPullRequest`.
export function linkPullRequest(
  db: DatabaseSync,
  taskId: number,
  url: string,
): { task: Task; pullRequest: PullRequest; added: boolean } {
  const result = insertPullRequest(db, taskId, url, "developer");
  return { task: getTask(db, taskId), ...result };
}

function insertPullRequest(
  db: DatabaseSync,
  taskId: number,
  url: string,
  by: "agent" | "developer",
): { pullRequest: PullRequest; added: boolean } {
  const link = url.trim();
  if (!PULL_REQUEST_URL.test(link)) throw new PullRequestUrlError(link);
  db.exec("BEGIN IMMEDIATE");
  try {
    const task = db.prepare("SELECT state, type FROM tasks WHERE id = ?").get(taskId) as
      | { state: TaskState; type: string }
      | undefined;
    if (task === undefined) throw new UnknownTaskError(taskId);
    if (by === "developer" && !isHuman(task.type)) throw new NotHumanTaskError(getTask(db, taskId), "link");
    if (task.state === "done" || task.state === "dropped") throw new TaskClosedError(taskId, task.state);
    if (by === "agent") {
      // A type that hands back something else never has a pull request to watch.
      const type = typeRules(db, task.type);
      if (type !== undefined && type.handsBack !== "pull-request") throw new PullRequestNotExpectedError(type.name, type.handsBack);
    }
    const inserted = db
      .prepare(
        `INSERT INTO pull_requests (task_id, url) VALUES (?, ?)
         ON CONFLICT (task_id, url) DO NOTHING RETURNING ${PR_COLUMNS}`,
      )
      .get(taskId, link) as unknown as PullRequestRow | undefined;
    const row =
      inserted ??
      (db
        .prepare(`SELECT ${PR_COLUMNS} FROM pull_requests WHERE task_id = ? AND url = ?`)
        .get(taskId, link) as unknown as PullRequestRow);
    db.exec("COMMIT");
    return { pullRequest: toPullRequest(row), added: inserted !== undefined };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// A task's pull requests, in the order they were registered.
export function listPullRequests(db: DatabaseSync, taskId: number): PullRequest[] {
  const rows = db
    .prepare(`SELECT ${PR_COLUMNS} FROM pull_requests WHERE task_id = ? ORDER BY id ASC`)
    .all(taskId) as unknown as PullRequestRow[];
  return rows.map(toPullRequest);
}

// The pull requests still to watch: open ones whose task is not closed, oldest first.
export function openPullRequestsOfOpenTasks(db: DatabaseSync): PullRequest[] {
  const rows = db
    .prepare(
      `SELECT ${PR_COLUMN_NAMES.map((c) => `p.${c}`).join(", ")}
       FROM pull_requests p JOIN tasks t ON t.id = p.task_id
       WHERE p.state = 'open' AND t.state NOT IN ('done','dropped') ORDER BY p.id ASC`,
    )
    .all() as unknown as PullRequestRow[];
  return rows.map(toPullRequest);
}

// Record what GitHub says of a pull request: its state and, when GitHub gave them,
// its head commit and base branch. What it did not give keeps its last value.
export function recordPullRequestStatus(
  db: DatabaseSync,
  id: number,
  status: { state: PullRequestState; head?: string; base?: string },
): boolean {
  const before = db.prepare("SELECT state FROM pull_requests WHERE id = ?").get(id) as { state: string } | undefined;
  db.prepare("UPDATE pull_requests SET state = ?, head = COALESCE(?, head), base = COALESCE(?, base) WHERE id = ?").run(
    status.state,
    status.head ?? null,
    status.base ?? null,
    id,
  );
  // True when this call is the one that first records it merged: what "once per pull request" rests on.
  return status.state === "merged" && before !== undefined && before.state !== "merged";
}

// The Attention rule (ADR 0009, decision 2), on a task named `t`: it waits to merge,
// not for the developer, when it is in Attention on a hand-back or paused (no open
// question of another kind), it has an open pull request, and every open one is
// approved. Every list of what waits for the developer leaves such a task out, and
// this is the one place that says which.
const WAITS_TO_MERGE = `(t.state = 'attention'
  AND EXISTS (SELECT 1 FROM pull_requests w WHERE w.task_id = t.id AND w.state = 'open')
  AND NOT EXISTS (SELECT 1 FROM pull_requests w WHERE w.task_id = t.id AND w.state = 'open' AND w.approved_head IS NULL)
  AND NOT EXISTS (SELECT 1 FROM messages q WHERE q.task_id = t.id AND ${OPEN_Q} AND COALESCE(q.ask_kind, 'question') <> 'handback'))`;

/** Whether a task waits to merge and not for the developer: the Attention rule, for one task. */
export function waitsToMerge(db: DatabaseSync, taskId: number): boolean {
  return db.prepare(`SELECT 1 FROM tasks t WHERE t.id = ? AND ${WAITS_TO_MERGE}`).get(taskId) !== undefined;
}

/** The open tasks that wait to merge (`waitsToMerge`), by id. */
export function tasksWaitingToMerge(db: DatabaseSync): Set<number> {
  const rows = db.prepare(`SELECT t.id FROM tasks t WHERE ${WAITS_TO_MERGE}`).all() as { id: number }[];
  return new Set(rows.map((r) => r.id));
}

// A task named `l` is a lead that waits for its slices (ADR 0010, decision 10): in
// Attention on an open ask of kind `waiting`. It does not wait for the developer.
const LEAD_WAITS = (l: string): string =>
  `(${l}.state = 'attention' AND EXISTS (SELECT 1 FROM messages q WHERE q.task_id = ${l}.id AND ${OPEN_Q} AND q.ask_kind = 'waiting'))`;

// The names of the types that lead, as SQL: they are constants of the core, never input.
const LEAD_TYPES_SQL = LEAD_TYPES.map((name) => `'${name}'`).join(", ");

// A task named `l` is a lead that can act on its slices' asks (ADR 0010, decision 12, as
// changed by the developer on 6 Dec 2026): Doing, Ready, or in Attention on an open ask
// of its own of kind `waiting`, `question` or `plan`: what it asks the developer is
// answered, and it then waits again and is told. Paused (no open ask), on a `handback`,
// failed or closed, it cannot.
const LEAD_CAN_ACT = (l: string): string =>
  `(${l}.state IN ('doing', 'ready') OR (${l}.state = 'attention' AND EXISTS (
     SELECT 1 FROM messages q WHERE q.task_id = ${l}.id AND ${OPEN_Q} AND q.ask_kind IN ('waiting', 'question', 'plan'))))`;

// The rule of an ask that is with its task's lead (ADR 0010, decision 12), on a task
// named `t`: it is in Attention with an open ask that was not passed on, it does not
// wait to merge (`WAITS_TO_MERGE`: the merge queue deals with it), and it was created
// (not filed as triage) by a lead that can act (`LEAD_CAN_ACT`). It is a condition, not
// a state: a lead that failed, is paused, hands back or is closed makes it false, and
// the ask is the developer's again. Every list of what waits for the developer leaves
// such a task out, and this is the one place that says which.
const WAITS_FOR_LEAD = `(t.state = 'attention' AND t.triage = 0
  AND EXISTS (SELECT 1 FROM messages q WHERE q.task_id = t.id AND ${OPEN_Q} AND q.passed_at IS NULL
              AND COALESCE(q.ask_kind, 'question') <> 'waiting')
  AND NOT ${WAITS_TO_MERGE}
  AND EXISTS (SELECT 1 FROM tasks l WHERE l.id = t.created_by AND l.type IN (${LEAD_TYPES_SQL})
              AND ${LEAD_CAN_ACT("l")}))`;

// A task named `t` is a lead in a side run (decision 1 of the doc `Decision` of kaizen#434, task
// 498): Ready or Doing with an open `question` or `plan` of its own. Sameboard woke it for its
// slices and left its ask open (`sideWakeLead`), and nothing else makes a task Ready or Doing with
// an open ask: an ask is made from Doing and puts its task in Attention at once. It is not stored,
// and is read whatever `lead.side-wake` says now, so that a run started under it ends as one.
// A Failed lead is not in one: its ask stays open, unlisted, until it is retried.
const SIDE_RUN = `(t.state IN ('ready', 'doing') AND t.type IN (${LEAD_TYPES_SQL})
  AND EXISTS (SELECT 1 FROM messages q WHERE q.task_id = t.id AND ${OPEN_Q}
              AND COALESCE(q.ask_kind, 'question') IN ('question', 'plan')))`;

/** The open ask of its own of a lead in a side run (`SIDE_RUN`); undefined for any other task. */
export function sideRunAsk(db: DatabaseSync, taskId: number): Ask | undefined {
  if (db.prepare(`SELECT 1 FROM tasks t WHERE t.id = ? AND ${SIDE_RUN}`).get(taskId) === undefined) return undefined;
  return openAskFor(db, taskId);
}

/** The setting that says whether a lead waiting for the developer on a question or a plan of its own is woken for its slices. */
export const SIDE_WAKE_KEY = "lead.side-wake";

// A lead named `l` that a side wake can wake: in Attention on an open `question` or `plan` of
// its own (never a `handback`: its slices' asks are the developer's then), with an event it
// was not told that wakes (`WAKES`, defined below, so this is read when asked), or a slice's ask
// with it now (`WAITS_FOR_LEAD`), told before or not (decision 5 of the doc `Decision` of
// kaizen#434, task 499). The setting is read apart, for its task.
const SIDE_WAKEABLE = (l: string): string => `(${l}.state = 'attention' AND ${l}.type IN (${LEAD_TYPES_SQL})
  AND EXISTS (SELECT 1 FROM messages q WHERE q.task_id = ${l}.id AND ${OPEN_Q}
              AND COALESCE(q.ask_kind, 'question') IN ('question', 'plan'))
  AND (EXISTS (SELECT 1 FROM lead_events e WHERE e.lead_id = ${l}.id AND e.told_at IS NULL AND ${WAKES})
       OR EXISTS (SELECT 1 FROM tasks t WHERE t.created_by = ${l}.id AND ${WAITS_FOR_LEAD})))`;

// Whether `lead.side-wake` is on for task `id`, read for its task (user and project level).
function sideWakeOn(db: DatabaseSync, id: number): boolean {
  const row = db
    .prepare("SELECT t.type, t.model, t.repository, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?")
    .get(id) as { type: string; model: string | null; repository: string | null; project: string } | undefined;
  return row !== undefined && settingValue(db, SIDE_WAKE_KEY, { task: row }).value === true;
}

/**
 * The leads to wake beside their own ask (a side wake): each waits for the developer on a
 * `question` or `plan` of its own, `lead.side-wake` is on for it, and something it must act on
 * happened to one of its tasks since it was last told (`WAKES`, judged on each poll), or a
 * slice's ask is with it now (task 499).
 */
export function leadsToSideWake(db: DatabaseSync): number[] {
  const rows = db.prepare(`SELECT ld.id FROM tasks ld WHERE ${SIDE_WAKEABLE("ld")} ORDER BY ld.id ASC`).all() as { id: number }[];
  return rows.map((r) => r.id).filter((id) => sideWakeOn(db, id));
}

/** A slice's ask with its lead that a side wake names again (task 499): the lead was told of it before and left it. */
export interface SentBackAsk {
  label: string;
  kind: AskKind;
  slice: { id: number; project: string; title: string };
  /** The send-backs for it, this one included: 1 or 2 (`SEND_BACKS`). */
  sentBack: number;
}

/** How many times a lead is sent back for the same ask before sameboard passes it on (decision 6 of the doc `Decision` of kaizen#434). */
export const SEND_BACKS = 2;

// The open asks of the slices of lead `leadId` that are with it now (`WAITS_FOR_LEAD`), oldest
// first, with their send-back count.
function asksWithLead(db: DatabaseSync, leadId: number): (SentBackAsk & { id: number })[] {
  const rows = db
    .prepare(
      `SELECT q.id, q.task_id, ${SEQ_Q}, ${KIND_Q}, q.sent_back, t.title, t.description, p.name AS project
       FROM tasks t JOIN messages q ON q.task_id = t.id JOIN projects p ON p.id = t.project_id
       WHERE t.created_by = ? AND ${WAITS_FOR_LEAD} AND ${OPEN_Q} AND q.passed_at IS NULL
         AND COALESCE(q.ask_kind, 'question') <> 'waiting'
       ORDER BY q.id ASC`,
    )
    .all(leadId) as { id: number; task_id: number; seq: number; ask_kind: AskKind; sent_back: number; title: string | null; description: string; project: string }[];
  return rows.map((r) => ({
    id: r.id,
    label: `${r.task_id}-${r.seq}`,
    kind: r.ask_kind,
    slice: { id: r.task_id, project: r.project, title: taskName(r) },
    sentBack: r.sent_back,
  }));
}

// The labels of the asks the untold `asked` events of a lead name: a side wake tells those as
// events, and names the other asks with it as sent back.
const untoldAskLabels = (events: readonly LeadEvent[]): Set<string> =>
  new Set(events.filter((e) => e.kind === "asked" && e.ask !== null).map((e) => e.ask!.label));

/** What sameboard writes when it passes on an ask a lead left after two send-backs (`passLeftAsks`), each worded in `src/daemon/messages.ts`. */
export interface LeftAskWords {
  /** The recommendation on the passed ask: `lead` the lead, `own` its own open ask's label. */
  recommendation: (lead: { id: number; project: string }, own: string) => string;
  /** The line in the slice's conversation. */
  sliceLine: (ask: string, lead: { id: number; project: string }) => string;
  /** The line in the lead's conversation. */
  leadLine: (ask: string, slice: { id: number; project: string }) => string;
}

// Pass on to the developer every ask a lead waiting for a side wake left after two send-backs
// (decision 6 of the doc `Decision` of kaizen#434, task 499), together or not at all: each is
// stamped passed (`passed_at`, the recommendation, `passed_by_sameboard`), a line is written in
// the slice's conversation and in the lead's, and the lead gets an event `passed`, which never
// wakes it and is told at its next wake. The lead and its own ask are left as they are. Nothing
// is done when the lead is not side-wakeable or the setting is off. Returns the asks passed, as the
// developer's queue lists them (`listOpenAsks`), for the daemon to notify.
export function passLeftAsks(db: DatabaseSync, leadId: number, words: LeftAskWords): OpenAsk[] {
  return inTransaction(db, () => {
    if (db.prepare(`SELECT 1 FROM tasks ld WHERE ld.id = ? AND ${SIDE_WAKEABLE("ld")}`).get(leadId) === undefined) return [];
    if (!sideWakeOn(db, leadId)) return [];
    const untold = untoldAskLabels(untoldEvents(db, leadId));
    const left = asksWithLead(db, leadId).filter((a) => a.sentBack >= SEND_BACKS && !untold.has(a.label));
    if (left.length === 0) return [];
    const lead = taskLabelOf(db, leadId);
    const own = askLabel(openAskFor(db, leadId)!);
    for (const ask of left) {
      db.prepare(`UPDATE messages SET passed_at = ${NOW}, recommendation = ?, passed_by_sameboard = 1 WHERE id = ?`).run(
        words.recommendation(lead, own).trim(),
        ask.id,
      );
      db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(ask.slice.id, words.sliceLine(ask.label, lead).trim());
      db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
        leadId,
        words.leadLine(ask.label, { id: ask.slice.id, project: ask.slice.project }).trim(),
      );
      recordLeadEvent(db, ask.slice.id, "passed", ask.id);
    }
    const ids = new Set(left.map((a) => a.id));
    return listOpenAsks(db).filter((a) => ids.has(a.id));
  });
}

// Wake a lead for its slices while its own `question` or `plan` stays open (decisions 1, 2 and 5
// of the doc `Decision` of kaizen#434), together or not at all: `message(label, events, sentBack)`,
// the events being everything it has not been told and `sentBack` the asks still with it that it
// was told of before (task 499), is stored as an entry that answers nothing, kept for its next run
// and stamped when that run takes it (`undeliveredContext`, `markHandedOver`); those events are
// stamped told, and each ask sent back has its count go up by one; `line(label, events, sentBack)`
// is written in its conversation; and the task goes to Ready, where the claim takes it as a side
// run. Its ask is not touched. Never fresh, no limit told, no renewal: the run resumes the session
// that asked. Nothing is done, and undefined returned, when it no longer waits so, the setting
// is off, or nothing wakes it.
export function sideWakeLead(
  db: DatabaseSync,
  leadId: number,
  message: (label: string, events: LeadEvent[], sentBack: SentBackAsk[]) => string,
  line: (label: string, events: LeadEvent[], sentBack: SentBackAsk[]) => string,
): { label: string; events: LeadEvent[]; sentBack: SentBackAsk[] } | undefined {
  return inTransaction(db, () => {
    if (db.prepare(`SELECT 1 FROM tasks ld WHERE ld.id = ? AND ${SIDE_WAKEABLE("ld")}`).get(leadId) === undefined) return undefined;
    if (!sideWakeOn(db, leadId)) return undefined;
    const label = askLabel(openAskFor(db, leadId)!);
    const events = untoldEvents(db, leadId);
    const untold = untoldAskLabels(events);
    const again = asksWithLead(db, leadId).filter((a) => !untold.has(a.label));
    if (events.length === 0 && again.length === 0) return undefined;
    const sentBack = again.map(({ id: _, ...a }) => ({ ...a, sentBack: a.sentBack + 1 }));
    const text = message(label, events, sentBack).trim();
    if (text === "") throw new EmptyAnswerError();
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'developer', ?)").run(leadId, text);
    if (events.length > 0) {
      db.prepare(`UPDATE lead_events SET told_at = ${NOW} WHERE lead_id = ? AND told_at IS NULL AND id <= ?`).run(
        leadId,
        events[events.length - 1]!.id,
      );
    }
    for (const a of again) db.prepare("UPDATE messages SET sent_back = sent_back + 1 WHERE id = ?").run(a.id);
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(leadId, line(label, events, sentBack).trim());
    db.prepare(`UPDATE tasks SET ${setState("'ready'")} WHERE id = ?`).run(leadId);
    return { label, events, sentBack };
  });
}

// End a side run whose agent ended its turn: the lead, Doing with its own ask still open,
// goes back to Attention on it. Nothing else is written, and nobody is notified: the ask is
// the one the developer already has. Returns whether anything changed: a task in no side
// run is left as it is.
export function endSideRun(db: DatabaseSync, id: number): boolean {
  const r = db.prepare(`UPDATE tasks AS t SET ${setState("'attention'")} WHERE t.id = ? AND t.state = 'doing' AND ${SIDE_RUN}`).run(id);
  return Number(r.changes) > 0;
}

// A task's name for a line: its number and its project's name.
function taskLabelOf(db: DatabaseSync, id: number): { id: number; project: string } {
  const row = db
    .prepare("SELECT p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?")
    .get(id) as { project: string };
  return { id, project: row.project };
}

/** The lead a task's open ask is with (the rule `WAITS_FOR_LEAD`, for one task); undefined when it is not with one. */
export function waitsForLead(db: DatabaseSync, taskId: number): { id: number; project: string } | undefined {
  const row = db.prepare(`SELECT t.created_by FROM tasks t WHERE t.id = ? AND ${WAITS_FOR_LEAD}`).get(taskId) as
    | { created_by: number }
    | undefined;
  return row === undefined ? undefined : taskLabelOf(db, row.created_by);
}

/** The open tasks whose ask is with their lead (`waitsForLead`), each with that lead. */
export function tasksWithLead(db: DatabaseSync): Map<number, { id: number; project: string }> {
  const rows = db.prepare(`SELECT t.id, t.created_by FROM tasks t WHERE ${WAITS_FOR_LEAD}`).all() as {
    id: number;
    created_by: number;
  }[];
  return new Map(rows.map((r) => [r.id, taskLabelOf(db, r.created_by)]));
}

/** Whether a task is a lead that waits for its slices, not for the developer: in Attention on an open `waiting` ask. */
export function leadWaits(db: DatabaseSync, taskId: number): boolean {
  return db.prepare(`SELECT 1 FROM tasks t WHERE t.id = ? AND ${LEAD_WAITS("t")}`).get(taskId) !== undefined;
}

/** The leads that wait for their slices (`leadWaits`), by id. */
export function leadsWaiting(db: DatabaseSync): Set<number> {
  const rows = db.prepare(`SELECT t.id FROM tasks t WHERE ${LEAD_WAITS("t")}`).all() as { id: number }[];
  return new Set(rows.map((r) => r.id));
}

// A slice (ADR 0010): a task `t` created, not filed as triage, by a task `l` of a type that leads.
const SLICE_OF = (t: string, l: string): string => `(${t}.triage = 0 AND ${l}.id = ${t}.created_by AND ${l}.type IN (${LEAD_TYPES_SQL}))`;

/** Every slice's lead, by the slice's id, whatever the state of either: what a slice's card and page name. */
export function leadsOfSlices(db: DatabaseSync): Map<number, { id: number; project: string }> {
  const rows = db
    .prepare(
      `SELECT t.id, l.id AS lead, p.name AS project FROM tasks t JOIN tasks l ON ${SLICE_OF("t", "l")} JOIN projects p ON p.id = l.project_id`,
    )
    .all() as { id: number; lead: number; project: string }[];
  return new Map(rows.map((r) => [r.id, { id: r.lead, project: r.project }]));
}

/** The lead a task is a slice of; undefined when it is not a slice. */
export function leadOf(db: DatabaseSync, taskId: number): { id: number; project: string } | undefined {
  const row = db
    .prepare(
      `SELECT l.id, p.name AS project FROM tasks t JOIN tasks l ON ${SLICE_OF("t", "l")} JOIN projects p ON p.id = l.project_id WHERE t.id = ?`,
    )
    .get(taskId) as { id: number; project: string } | undefined;
  return row === undefined ? undefined : { id: row.id, project: row.project };
}

/** How many of each lead's slices are Done, out of those not Dropped, by the lead's id; a lead with no such slice is not in the map. */
export function sliceCounts(db: DatabaseSync): Map<number, { done: number; total: number }> {
  const rows = db
    .prepare(
      `SELECT l.id, SUM(t.state = 'done') AS done, count(*) AS total
       FROM tasks t JOIN tasks l ON ${SLICE_OF("t", "l")} WHERE t.state <> 'dropped' GROUP BY l.id`,
    )
    .all() as { id: number; done: number; total: number }[];
  return new Map(rows.map((r) => [r.id, { done: Number(r.done), total: Number(r.total) }]));
}

/** A slice as its lead's page lists it: its name and state, and the conditions it is in. */
export interface Slice extends TaskRef {
  /** Its open ask is with its lead (`WAITS_FOR_LEAD`). */
  withLead: boolean;
  /** It waits to merge (`WAITS_TO_MERGE`). */
  approved: boolean;
  /** It is Ready and held by a task it depends on (`HELD`). */
  held: boolean;
}

/** A lead's slices, in the order they were created, in any state; empty for a task that is not a lead. */
export function listSlices(db: DatabaseSync, leadId: number): Slice[] {
  const rows = db
    .prepare(
      `SELECT ${REF_COLUMNS}, ${WAITS_FOR_LEAD} AS with_lead, ${WAITS_TO_MERGE} AS approved, ${HELD} AS held
       FROM tasks b JOIN tasks t ON t.id = b.id JOIN tasks l ON ${SLICE_OF("t", "l")} WHERE l.id = ? ORDER BY b.id`,
    )
    .all(leadId) as unknown as (RefRow & { with_lead: number; approved: number; held: number })[];
  return rows.map((r) => ({ ...toRef(r), withLead: r.with_lead === 1, approved: r.approved === 1, held: r.held === 1 }));
}

/**
 * What a lead is told happened to a task it created: its agent asked, the developer
 * answered its ask themselves, its pull request was merged (the task closed Done by it),
 * it failed, the developer closed it as Done or Dropped, or reopened it (which never wakes the lead),
 * or sameboard passed its ask on, the lead having left it after two send-backs (which never wakes it either, task 499).
 */
export type LeadEventKind = "asked" | "answered" | "merged" | "failed" | "closed" | "dropped" | "reopened" | "passed";

// Whether the untold event `e` (a row of lead_events) wakes its waiting lead, judged from
// how things are now (D5 of business#195): only what the lead must act on. An ask still
// open and with it; a failure still Failed; a merge or close that leaves a Backlog task
// the lead created with every dependency Done, a drop that such a task depends on; or a
// merge, close or drop that leaves every task the lead created Done or Dropped. The rest
// (an ask answered meanwhile or waiting to merge, a failure retried, a merge or drop that
// unblocks nothing while other slices are open, the developer's own answer) is told with
// the next wake.
const WAKES = `(
  (e.kind = 'asked' AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.answers = e.message_id)
     AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = e.slice_id AND ${WAITS_FOR_LEAD}))
  OR (e.kind = 'failed' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = e.slice_id AND t.state = 'failed'))
  OR (e.kind IN ('merged', 'closed', 'dropped') AND (
       EXISTS (SELECT 1 FROM tasks s JOIN task_dependencies x ON x.task_id = s.id AND x.depends_on = e.slice_id
               WHERE s.created_by = e.lead_id AND s.triage = 0 AND s.state = 'backlog'
                 AND (e.kind = 'dropped' OR NOT EXISTS (SELECT 1 FROM task_dependencies y JOIN tasks b ON b.id = y.depends_on
                                                        WHERE y.task_id = s.id AND b.state <> 'done')))
       OR NOT EXISTS (SELECT 1 FROM tasks s WHERE s.created_by = e.lead_id AND s.triage = 0 AND s.state NOT IN ('done', 'dropped')))))`;

// Record, for the lead of task `sliceId`, that something happened to it: nothing when
// the task was not created by a lead, was filed as triage, or its lead is closed.
// `messageId` is the question asked, or the answer given; none for the other kinds.
// Inside the caller's transaction.
function recordLeadEvent(db: DatabaseSync, sliceId: number, kind: LeadEventKind, messageId: number | null = null): void {
  const lead = openLeadOf(db, sliceId);
  if (lead === undefined) return;
  db.prepare("INSERT INTO lead_events (lead_id, slice_id, kind, message_id) VALUES (?, ?, ?, ?)").run(lead.id, sliceId, kind, messageId);
}

// The lead of task `sliceId` that is told what happens to it: the task was created by a
// lead, not filed as triage, and that lead is not closed. Undefined otherwise.
function openLeadOf(db: DatabaseSync, sliceId: number): { id: number } | undefined {
  const lead = db
    .prepare(
      `SELECT l.id, l.type FROM tasks t JOIN tasks l ON l.id = t.created_by
       WHERE t.id = ? AND t.triage = 0 AND l.state NOT IN ('done', 'dropped')`,
    )
    .get(sliceId) as { id: number; type: string | null } | undefined;
  return lead === undefined || !isLead(lead.type) ? undefined : { id: lead.id };
}

// The tasks created by lead `leadId` whose open ask it was told of and has neither
// answered nor passed on, while it is with it: what a lead must not leave when it waits.
function slicesLeftUnanswered(db: DatabaseSync, leadId: number): { id: number; project: string; label: string }[] {
  const rows = db
    .prepare(
      `SELECT q.id, q.task_id, ${SEQ_Q}, p.name AS project
       FROM messages q JOIN tasks t ON t.id = q.task_id JOIN projects p ON p.id = t.project_id
       WHERE t.created_by = ? AND t.triage = 0 AND t.state = 'attention' AND ${OPEN_Q} AND q.passed_at IS NULL
         AND EXISTS (SELECT 1 FROM lead_events e WHERE e.message_id = q.id AND e.kind = 'asked' AND e.told_at IS NOT NULL)
         AND NOT ${WAITS_TO_MERGE}
       ORDER BY q.id ASC`,
    )
    .all(leadId) as { id: number; task_id: number; seq: number; project: string }[];
  return rows.map((r) => ({ id: r.task_id, project: r.project, label: `${r.task_id}-${r.seq}` }));
}

// What a lead was told and must still act on before it waits again (ADR 0010, decisions
// 14 and the smaller points): a slice merged, or closed Done, that leaves a Backlog task
// of the lead whose dependencies are all Done, not released (one the developer put back to
// the Backlog since the lead was told is the developer's move, task 481); a slice that failed and is
// still Failed; a slice dropped that a Backlog task of the lead depends on. Asking the
// developer (kind `question` or `plan`) after being told is acting on it too, so that
// the developer can say to leave things as they are.
function eventsLeftUnhandled(db: DatabaseSync, leadId: number): { id: number; project: string; kind: LeadEventKind }[] {
  const mine = "s.created_by = e.lead_id AND s.triage = 0 AND s.state = 'backlog'";
  const rows = db
    .prepare(
      `SELECT e.slice_id, e.kind, p.name AS project
       FROM lead_events e JOIN tasks t ON t.id = e.slice_id JOIN projects p ON p.id = t.project_id
       WHERE e.lead_id = ? AND e.told_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM messages a WHERE a.task_id = e.lead_id AND a.kind = 'question'
                         AND a.ask_kind IN ('question', 'plan') AND a.created_at >= e.told_at)
         AND (
           (e.kind IN ('merged', 'closed') AND EXISTS (
              SELECT 1 FROM tasks s JOIN task_dependencies x ON x.task_id = s.id AND x.depends_on = e.slice_id
              WHERE ${mine} AND NOT EXISTS (SELECT 1 FROM task_dependencies y JOIN tasks b ON b.id = y.depends_on
                                             WHERE y.task_id = s.id AND b.state <> 'done')
                AND NOT EXISTS (SELECT 1 FROM messages k WHERE k.task_id = s.id AND k.kind = 'system'
                                AND k.body = ? AND k.created_at >= e.told_at)))
           OR (e.kind = 'failed' AND t.state = 'failed')
           OR (e.kind = 'dropped' AND EXISTS (
              SELECT 1 FROM tasks s JOIN task_dependencies x ON x.task_id = s.id AND x.depends_on = e.slice_id WHERE ${mine})))
       ORDER BY e.id ASC`,
    )
    .all(leadId, PUT_BACK_TO_BACKLOG_LINE) as { slice_id: number; kind: LeadEventKind; project: string }[];
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    const key = `${r.slice_id} ${r.kind}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ id: r.slice_id, project: r.project, kind: r.kind }];
  });
}

/** One thing a lead is told at its wake, read when it is told: what its ask and its answer are by then. */
export interface LeadEvent {
  id: number;
  kind: LeadEventKind;
  createdAt: string;
  /** The task it happened to, as it is now; `waitsToMerge`: its pull request is approved and it waits to merge. */
  slice: { id: number; project: string; title: string; state: TaskState; failureReason: string | null; waitsToMerge: boolean };
  /** For `asked` and `answered`, the ask: the one asked, or the one the developer answered; null for the other kinds. */
  ask: { label: string; kind: AskKind; question: string; passedAt: string | null; attachments: Attachment[] } | null;
  /**
   * The ask's answer: for `answered`, the developer's; for `asked`, the one it got
   * before the lead was told (the developer's, or sameboard's own), null while it is open.
   */
  answer: string | null;
  /** The answer's attachments; empty when it has none or there is no answer. */
  answerAttachments: Attachment[];
  /** The task's merged pull requests, by link, oldest first. */
  merged: string[];
}

// The events of lead `leadId` it has not been told, oldest first. Inside the caller's transaction.
function untoldEvents(db: DatabaseSync, leadId: number): LeadEvent[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.kind, e.created_at, t.id AS slice_id, t.title, t.description, t.state, t.failure_reason, p.name AS project,
              ${WAITS_TO_MERGE} AS waits_to_merge,
              q.id AS ask_id, q.task_id, ${SEQ_Q}, q.body AS question, ${KIND_Q}, q.passed_at,
              (SELECT d.body FROM messages d WHERE d.answers = q.id) AS answer,
              (SELECT d.id FROM messages d WHERE d.answers = q.id) AS answer_id,
              (SELECT json_group_array(url) FROM (SELECT url FROM pull_requests r WHERE r.task_id = t.id AND r.state = 'merged' ORDER BY r.id)) AS merged
       FROM lead_events e JOIN tasks t ON t.id = e.slice_id JOIN projects p ON p.id = t.project_id
       LEFT JOIN messages m ON m.id = e.message_id LEFT JOIN messages q ON q.id = COALESCE(m.answers, m.id)
       WHERE e.lead_id = ? AND e.told_at IS NULL ORDER BY e.id ASC`,
    )
    .all(leadId) as unknown as {
    id: number;
    kind: LeadEventKind;
    created_at: string;
    slice_id: number;
    title: string | null;
    description: string;
    state: TaskState;
    failure_reason: string | null;
    project: string;
    waits_to_merge: number;
    ask_id: number | null;
    task_id: number;
    seq: number;
    question: string;
    ask_kind: AskKind;
    passed_at: string | null;
    answer: string | null;
    answer_id: number | null;
    merged: string;
  }[];
  const attached = attachmentsOfEntries(db, rows.flatMap((r) => [r.ask_id, r.answer_id].filter((id): id is number => id !== null)));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    createdAt: r.created_at,
    slice: {
      id: r.slice_id,
      project: r.project,
      title: taskName(r),
      state: r.state,
      failureReason: r.failure_reason,
      waitsToMerge: r.waits_to_merge === 1,
    },
    ask: r.ask_id === null ? null : { label: `${r.task_id}-${r.seq}`, kind: r.ask_kind, question: r.question, passedAt: r.passed_at, attachments: attached.get(r.ask_id) ?? [] },
    answer: r.answer,
    answerAttachments: r.answer_id === null ? [] : (attached.get(r.answer_id) ?? []),
    merged: JSON.parse(r.merged) as string[],
  }));
}

/**
 * The leads to wake: each waits for its slices (`leadWaits`) and something it must act
 * on happened to one of its tasks since it was last told (`WAKES`, judged on each poll).
 */
export function leadsToWake(db: DatabaseSync): number[] {
  const rows = db
    .prepare(
      `SELECT t.id FROM tasks t WHERE ${LEAD_WAITS("t")}
         AND EXISTS (SELECT 1 FROM lead_events e WHERE e.lead_id = t.id AND e.told_at IS NULL AND ${WAKES})
       ORDER BY t.id ASC`,
    )
    .all() as { id: number }[];
  return rows.map((r) => r.id);
}

// Wake a lead that waits for its slices (ADR 0010, decision 10): answer its open
// `waiting` ask with `answer(events)`, the events being everything it has not been told,
// oldest first, the task going to Ready as for any answer, and stamp those events told,
// together or not at all. Nothing is done, and undefined returned, when the lead no
// longer waits or nothing that wakes it happened (`WAKES`): the rest is told with the
// next event that does.
export function wakeLead(
  db: DatabaseSync,
  leadId: number,
  answer: (events: LeadEvent[], limit?: ConversationLimit, fresh?: FreshWake) => string,
  limitLine: (limit: ConversationLimit) => string = () => "",
  freshLine: (fresh: FreshWake) => string = () => "",
): { label: string; events: LeadEvent[]; limit?: ConversationLimit; fresh?: FreshWake } | undefined {
  return inTransaction(db, () => {
    const ask = db
      .prepare(
        `SELECT q.id, q.task_id, ${SEQ_Q}, q.created_at FROM messages q JOIN tasks t ON t.id = q.task_id
         WHERE t.id = ? AND t.state = 'attention' AND ${OPEN_Q} AND q.ask_kind = 'waiting'`,
      )
      .get(leadId) as { id: number; task_id: number; seq: number; created_at: string } | undefined;
    if (ask === undefined) return undefined;
    const wakes = db.prepare(`SELECT 1 FROM lead_events e WHERE e.lead_id = ? AND e.told_at IS NULL AND ${WAKES}`).get(leadId);
    if (wakes === undefined) return undefined;
    const events = untoldEvents(db, leadId);
    // Decided once, here: a fresh wake is told nothing of its limit (decision 6 of the doc `Decision` of kaizen#433).
    const fresh = freshWake(db, leadId, ask, events);
    const limit = fresh === undefined ? limitToTell(db, leadId) : undefined;
    const text = answer(events, limit, fresh).trim();
    if (text === "") throw new EmptyAnswerError();
    storeAnswer(db, ask, text);
    db.prepare(`UPDATE lead_events SET told_at = ${NOW} WHERE lead_id = ? AND told_at IS NULL AND id <= ?`).run(
      leadId,
      events[events.length - 1]!.id,
    );
    const label = `${ask.task_id}-${ask.seq}`;
    if (fresh !== undefined) {
      // The new session's size is not the old one's, and it was told nothing: both marks start again.
      db.prepare("UPDATE tasks SET limit_told_at = NULL, conversation_tokens = NULL WHERE id = ?").run(leadId);
      const line = freshLine(fresh).trim();
      if (line !== "") db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(leadId, line);
      return { label, events, fresh };
    }
    if (limit === undefined) return { label, events };
    db.prepare(`UPDATE tasks SET limit_told_at = ${NOW} WHERE id = ?`).run(leadId);
    const line = limitLine(limit).trim();
    if (line !== "") db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(leadId, line);
    return { label, events, limit };
  });
}

/** The setting that says how a lead is woken for its slices: `resume` (its session resumed), or `fresh-when-cold`. */
export const WAKE_UP_KEY = "lead.wake-up";

/**
 * How long after a lead's last run its wake-up is cold: just under the hour Claude Code's
 * cache lasts. That run's end is taken as the `created_at` of the lead's open `waiting` ask,
 * made by its last tool call.
 */
export const COLD_WAKE_MS = 55 * 60_000;

/** How much of each of a lead's last answers a fresh wake quotes, in characters (cut where it is worded, `leadWakeAnswer`). */
export const MAX_LAST_ANSWER = 2000;

/** The lead's last answer to one task an event of a fresh wake names: what it wrote, where, and what the developer answered. */
export interface LastLeadAnswer {
  slice: { id: number; project: string; title: string };
  /**
   * `answered`: its last `answer_task`, `entry` being the answer's number in the task's
   * conversation. `passed`: its last `pass_to_developer`, `entry` being the ask's, `text`
   * the recommendation, and `developer` the developer's answer to that ask, when it has one
   * (`told`: an event of this wake already shows it). Null when the lead never answered it.
   */
  last:
    | { how: "answered"; ask: string; entry: number; text: string; verdict: Verdict | null }
    | { how: "passed"; ask: string; entry: number; text: string; developer: { entry: number; text: string; told: boolean } | null }
    | null;
}

/** A lead's wake that starts a new session: the number of its doc `Brief`, and its last answer to each task the events name. */
export interface FreshWake {
  brief: number;
  lastAnswers: LastLeadAnswer[];
}

/** Whether a doc `Brief` has a section `In flight`: a Markdown heading of any level with that text, case not counted. */
export function hasInFlight(brief: string): boolean {
  return /^#{1,6}[ \t]+in flight[ \t]*#*[ \t]*$/im.test(brief);
}

// Whether the wake that answers the lead's open `waiting` ask `ask` starts a new session
// (decisions 4 and 7 of the doc `Decision` of kaizen#433), and with what: the setting
// `lead.wake-up` says `fresh-when-cold` for the lead's task, the ask is older than
// COLD_WAKE_MS, it is not the lead's first `waiting` ask to be answered (the first wake
// after scoping), and its task doc `Brief` has a section `In flight`. Only `wakeLead`
// asks, so the developer's own answer never starts one.
function freshWake(db: DatabaseSync, leadId: number, ask: { id: number; created_at: string }, events: readonly LeadEvent[]): FreshWake | undefined {
  const row = db
    .prepare(
      `SELECT t.type, t.model, t.repository, p.name AS project,
              (SELECT d.id FROM docs d WHERE d.task_id = t.id AND d.title = 'Brief') AS brief,
              (SELECT d.body FROM docs d WHERE d.task_id = t.id AND d.title = 'Brief') AS body,
              EXISTS (SELECT 1 FROM messages q JOIN messages d ON d.answers = q.id
                      WHERE q.task_id = t.id AND q.ask_kind = 'waiting' AND q.id <> ?) AS woken_before
       FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?`,
    )
    .get(ask.id, leadId) as
    | { type: string; model: string | null; repository: string | null; project: string; brief: number | null; body: string | null; woken_before: number }
    | undefined;
  if (row === undefined || !isLead(row.type)) return undefined;
  const how = settingValue(db, WAKE_UP_KEY, { task: { type: row.type, model: row.model, repository: row.repository, project: row.project } }).value;
  if (how !== "fresh-when-cold") return undefined;
  if (Date.now() - Date.parse(ask.created_at) <= COLD_WAKE_MS) return undefined;
  if (row.woken_before !== 1) return undefined;
  if (row.brief === null || row.body === null || !hasInFlight(row.body)) return undefined;
  return { brief: row.brief, lastAnswers: lastLeadAnswers(db, leadId, events) };
}

// The lead's last answer to each task the events name, in the events' order, each once:
// the newest of its last `answer_task` and its last `pass_to_developer` (with the
// developer's answer to that passed ask), each text whole.
function lastLeadAnswers(db: DatabaseSync, leadId: number, events: readonly LeadEvent[]): LastLeadAnswer[] {
  const seen = new Set<number>();
  const answers: LastLeadAnswer[] = [];
  for (const event of events) {
    const slice = { id: event.slice.id, project: event.slice.project, title: event.slice.title };
    if (seen.has(slice.id)) continue;
    seen.add(slice.id);
    const answered = db
      .prepare(
        `SELECT d.id, d.body, d.verdict, d.created_at, q.task_id, ${SEQ_Q}
         FROM messages d JOIN messages q ON q.id = d.answers
         WHERE d.task_id = ? AND d.answered_by = ? ORDER BY d.id DESC LIMIT 1`,
      )
      .get(slice.id, leadId) as { id: number; body: string; verdict: Verdict | null; created_at: string; task_id: number; seq: number } | undefined;
    const passed = db
      .prepare(
        `SELECT q.id, q.task_id, ${SEQ_Q}, q.passed_at, q.recommendation,
                (SELECT d.id FROM messages d WHERE d.answers = q.id AND d.answered_by IS NULL) AS answer_id,
                (SELECT d.body FROM messages d WHERE d.answers = q.id AND d.answered_by IS NULL) AS answer
         FROM messages q WHERE q.task_id = ? AND q.kind = 'question' AND q.passed_at IS NOT NULL AND q.recommendation <> ?
           AND q.passed_by_sameboard = 0
         ORDER BY q.passed_at DESC, q.id DESC LIMIT 1`,
      )
      // An ask sameboard passed on, at a reopen or after two send-backs, is not the lead's.
      .get(slice.id, REOPENED_RECOMMENDATION) as
      | { id: number; task_id: number; seq: number; passed_at: string; recommendation: string; answer_id: number | null; answer: string | null }
      | undefined;
    if (passed !== undefined && (answered === undefined || passed.passed_at >= answered.created_at)) {
      const told = events.some((e) => e.kind === "answered" && e.ask?.label === `${passed.task_id}-${passed.seq}`);
      answers.push({
        slice,
        last: {
          how: "passed",
          ask: `${passed.task_id}-${passed.seq}`,
          entry: passed.id,
          text: passed.recommendation,
          developer: passed.answer_id === null || passed.answer === null ? null : { entry: passed.answer_id, text: passed.answer, told },
        },
      });
    } else if (answered !== undefined) {
      answers.push({ slice, last: { how: "answered", ask: `${answered.task_id}-${answered.seq}`, entry: answered.id, text: answered.body, verdict: answered.verdict } });
    } else {
      answers.push({ slice, last: null });
    }
  }
  return answers;
}

/** A lead's conversation over its limit: its size at the end of its last run, and the limit, in tokens. */
export interface ConversationLimit {
  tokens: number;
  limit: number;
}

/** The setting that says at what size, in tokens, a lead's conversation is to be renewed. */
export const CONVERSATION_LIMIT_KEY = "lead.conversation-limit";

/**
 * Keep the size of a lead's conversation at the end of a run, in tokens (read from the
 * stream by src/daemon/channel.ts). Nothing is kept for a task that is not a lead.
 */
export function recordConversationSize(db: DatabaseSync, taskId: number, tokens: number): void {
  const row = db.prepare("SELECT type FROM tasks WHERE id = ?").get(taskId) as { type: string | null } | undefined;
  if (row === undefined || !isLead(row.type)) return;
  db.prepare("UPDATE tasks SET conversation_tokens = ? WHERE id = ?").run(Math.max(0, Math.round(tokens)), taskId);
}

/**
 * Whether the run of task `taskId` that resumes with the answer to its ask `askId` renews its
 * conversation (D1 of lead-optimization#195): the task is a lead, the ask is of kind
 * `waiting`, and the lead was told its conversation is over its limit (`limit_told_at`)
 * before it made that ask, so in the run that was told or later. Whether the answer is
 * sameboard's own wake, and not the developer's, is for the caller to judge. When it renews,
 * the number of the lead's task doc `Brief`, or null when it has none.
 */
export function leadRenewal(db: DatabaseSync, taskId: number, askId: number): { brief: number | null } | undefined {
  const row = db
    .prepare(
      `SELECT t.type, (SELECT d.id FROM docs d WHERE d.task_id = t.id AND d.title = 'Brief') AS brief
       FROM tasks t JOIN messages q ON q.task_id = t.id
       WHERE t.id = ? AND q.id = ? AND q.kind = 'question' AND q.ask_kind = 'waiting'
         AND t.limit_told_at IS NOT NULL AND t.limit_told_at < q.created_at`,
    )
    .get(taskId, askId) as { type: string | null; brief: number | null } | undefined;
  if (row === undefined || !isLead(row.type)) return undefined;
  return { brief: row.brief };
}

/**
 * A lead's conversation was renewed: it is told again at the next passing of its limit,
 * its size is the summary's until its run ends, and `line` goes in its conversation.
 */
export function recordRenewal(db: DatabaseSync, leadId: number, size: number, line: string): void {
  inTransaction(db, () => {
    db.prepare("UPDATE tasks SET limit_told_at = NULL, conversation_tokens = ? WHERE id = ?").run(Math.max(0, Math.round(size)), leadId);
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(leadId, line);
  });
}

/** A lead's renewal failed: `line` goes in its conversation, and its mark stays, so that its next wake tries again. */
export function recordRenewalFailure(db: DatabaseSync, leadId: number, line: string): void {
  db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(leadId, line);
}

// The size to tell lead `leadId` of at this wake: its last size, when it is over its
// limit and it has not been told yet (it is told once, until it is renewed).
function limitToTell(db: DatabaseSync, leadId: number): ConversationLimit | undefined {
  const row = db
    .prepare(
      `SELECT t.type, t.model, t.repository, t.conversation_tokens, t.limit_told_at, p.name AS project
       FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?`,
    )
    .get(leadId) as
    | { type: string; model: string | null; repository: string | null; conversation_tokens: number | null; limit_told_at: string | null; project: string }
    | undefined;
  if (row === undefined || !isLead(row.type) || row.conversation_tokens === null || row.limit_told_at !== null) return undefined;
  const limit = Number(settingValue(db, CONVERSATION_LIMIT_KEY, { task: { type: row.type, model: row.model, repository: row.repository, project: row.project } }).value);
  return row.conversation_tokens > limit ? { tokens: row.conversation_tokens, limit } : undefined;
}

/** The two tools only a lead may call, as their refusals name them. */
export type LeadTool = "answer_task" | "pass_to_developer";

/** A call of a lead's tool by a task that is not a lead. */
export class NotLeadError extends Error {
  constructor(tool: LeadTool) {
    super(`Refused: ${tool} is only for a lead task, and this task is not one. Nothing was changed.`);
    this.name = "NotLeadError";
  }
}

/** A lead's tool called on a task the lead did not create. */
export class NotYourSliceError extends Error {
  constructor(taskId: number, tool: LeadTool) {
    super(`Refused: task ${taskId} was not created by this task, so ${tool} cannot reach it. A lead answers only the tasks it created. Nothing was changed.`);
    this.name = "NotYourSliceError";
  }
}

/** A lead's tool called on a task that has no ask waiting: it never asked, or its ask was answered meanwhile. */
export class NoSliceAskError extends Error {
  constructor(task: { id: number; project: string; state: TaskState }, last: string | undefined) {
    super(
      `Refused: ${task.project}#${task.id} is ${inState(task.state)} and has no ask waiting` +
        (last === undefined
          ? "."
          : `: its ask ${last} was answered meanwhile, by the developer or by sameboard itself. Read the answer with task_read and take it into account; there is nothing left to answer.`) +
        " Nothing was changed.",
    );
    this.name = "NoSliceAskError";
  }
}

/** A lead's tool called on an ask the lead already passed on: it is the developer's to answer. */
export class AskPassedOnError extends Error {
  constructor(task: { id: number; project: string }, label: string, bySameboard = false) {
    super(
      bySameboard
        ? `Refused: sameboard passed ask ${label} of ${task.project}#${task.id} on to the developer, since you left it after two send-backs, and it is theirs to answer. Nothing was changed.`
        : `Refused: you already passed ask ${label} of ${task.project}#${task.id} on to the developer, and it is theirs to answer. Nothing was changed.`,
    );
    this.name = "AskPassedOnError";
  }
}

/** A lead's tool called on a task whose pull request the developer approved meanwhile: it waits to merge, and an answer would withdraw the approval. */
export class SliceApprovedError extends Error {
  constructor(task: { id: number; project: string }, label: string) {
    super(
      `Refused: the developer approved the pull request of ${task.project}#${task.id} and it waits to merge, so ask ${label} is no longer yours: an answer would withdraw the approval. Nothing was changed.`,
    );
    this.name = "SliceApprovedError";
  }
}

export class EmptyRecommendationError extends Error {
  constructor() {
    super("The recommendation is empty. Write what you recommend and why you did not answer yourself.");
    this.name = "EmptyRecommendationError";
  }
}

/** A lead's verdict on a slice's plan or hand-back it answers (answer_task, task 430). */
export const VERDICTS = ["approved", "sent_back"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** answer_task on a plan or a hand-back without a verdict, or with one that is not of `VERDICTS`. */
export class VerdictRequiredError extends Error {
  constructor(task: { id: number; project: string }, label: string, kind: "plan" | "handback", given: string | undefined) {
    const what = kind === "plan" ? "a plan" : "a hand-back";
    super(
      `Refused: ask ${label} of ${task.project}#${task.id} is ${what}, so answer_task needs the argument verdict` +
        (given === undefined ? "" : ` (${JSON.stringify(given)} is not one of its values)`) +
        `: "approved" when you approve it, or "sent_back" when you send it back. Call answer_task again with the same text and verdict. Nothing was changed.`,
    );
    this.name = "VerdictRequiredError";
  }
}

/** answer_task with a verdict on a question, which has none. */
export class VerdictOnQuestionError extends Error {
  constructor(task: { id: number; project: string }, label: string) {
    super(`Refused: ask ${label} of ${task.project}#${task.id} is a question, which takes no verdict. Call answer_task again without verdict. Nothing was changed.`);
    this.name = "VerdictOnQuestionError";
  }
}

// What both of a lead's tools check, inside the caller's transaction: the caller is a
// lead at work, the task named was created by it (not filed as triage), and it waits in
// Attention on an open ask the lead has not passed on.
function sliceAskOf(db: DatabaseSync, leadId: number, taskId: number, tool: LeadTool): { task: Task; ask: Ask } {
  const lead = getTask(db, leadId);
  if (!isLead(lead.type)) throw new NotLeadError(tool);
  if (lead.state !== "doing") throw new NoAgentWorkingError(lead);
  const row = db.prepare(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`).get(taskId) as unknown as TaskRow | undefined;
  if (row === undefined || row.created_by !== leadId || row.triage === 1) throw new NotYourSliceError(taskId, tool);
  const task = toTask(row);
  const ask = task.state === "attention" ? openAskFor(db, taskId) : undefined;
  if (ask === undefined || ask.kind === "waiting") {
    const asks = listAsksForTask(db, taskId).filter((a) => a.answer !== null);
    throw new NoSliceAskError(task, asks.length === 0 ? undefined : askLabel(asks[asks.length - 1]!));
  }
  if (ask.passedAt !== null) throw new AskPassedOnError(task, askLabel(ask), ask.passedBySameboard);
  if (waitsToMerge(db, taskId)) throw new SliceApprovedError(task, askLabel(ask));
  return { task, ask };
}

// A lead answers the open ask of a task it created (the answer_task tool; ADR 0010,
// decision 11): the path of `tellTask`, the answer stored with the lead's task as its
// author, the task back in Ready and resumed first, its approvals withdrawn, together
// or not at all. Refused for a caller that is not a lead at work, a task it did not
// create, a task with no ask waiting (the developer or sameboard answered meanwhile) and
// an ask it already passed on. A plan or a hand-back takes the lead's verdict, approved or
// sent back, recorded with the answer (task 430); a question takes none.
export function answerTaskForLead(
  db: DatabaseSync,
  leadId: number,
  taskId: number,
  text: string,
  verdict?: string,
): { task: Task; label: string; withdrawn: string[] } {
  return inTransaction(db, () => {
    const { task, ask } = sliceAskOf(db, leadId, taskId, "answer_task");
    let given: Verdict | undefined;
    if (ask.kind === "question") {
      if (verdict !== undefined) throw new VerdictOnQuestionError(task, askLabel(ask));
    } else {
      const kind = ask.kind as "plan" | "handback";
      if (!(VERDICTS as readonly string[]).includes(verdict ?? "")) throw new VerdictRequiredError(task, askLabel(ask), kind, verdict);
      given = verdict as Verdict;
    }
    const body = text.trim();
    if (body === "") throw new EmptyAnswerError();
    storeAnswer(db, { id: ask.id, task_id: ask.taskId, seq: ask.seq }, body, { answeredBy: leadId, verdict: given });
    const withdrawn = withdrawApprovals(db, taskId, undefined, ": its lead answered its agent");
    return { task: getTask(db, taskId), label: askLabel(ask), withdrawn };
  });
}

// A lead passes the open ask of a task it created on to the developer (the
// pass_to_developer tool): the ask is stamped passed on with the lead's recommendation,
// and from then it waits for the developer like any other (`WAITS_FOR_LEAD` is false).
// The same refusals as `answerTaskForLead`, and an empty recommendation.
export function passToDeveloper(db: DatabaseSync, leadId: number, taskId: number, recommendation: string): OpenAsk {
  return inTransaction(db, () => {
    const { task, ask } = sliceAskOf(db, leadId, taskId, "pass_to_developer");
    const body = recommendation.trim();
    if (body === "") throw new EmptyRecommendationError();
    const stamped = db
      .prepare(`UPDATE messages SET passed_at = ${NOW}, recommendation = ? WHERE id = ? RETURNING passed_at`)
      .get(body, ask.id) as { passed_at: string };
    return {
      ...ask,
      passedAt: stamped.passed_at,
      recommendation: body,
      passedBySameboard: false,
      passedBy: taskLabelOf(db, leadId),
      taskName: taskName(task),
      taskDescription: task.description,
      taskProject: task.project,
      dismissal: dismissalReason(db, taskId),
      priority: task.priority,
    };
  });
}

// The lines sameboard writes in a task's conversation about an approval: together they
// are its history, and the last of them says where it stands.
const approvedLine = (name: string, head: string): string => `Approved ${name} at ${shortHash(head)}`;
const withdrawnLine = (name: string, why: string): string => `Approval of ${name} withdrawn${why}`;
/** How the line of a dismissal starts; its reason follows. */
export const DISMISSED_LINE_START = "Approval dismissed: ";

/** An approval, or its withdrawal, that cannot be done; the message says why and what to do. */
export class ApprovalRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalRefusedError";
  }
}

// The pull request of a task that an approval or a withdrawal is about: the one
// numbered `number`, or the only one of `candidates` when no number is given.
function pullRequestOf(
  task: Task,
  all: PullRequest[],
  candidates: PullRequest[],
  number: number | undefined,
  none: string,
): PullRequest {
  const name = `${task.project}#${task.id}`;
  if (number !== undefined) {
    const pr = all.find((p) => p.number === number);
    if (pr === undefined) {
      const known = all.length === 0 ? "it has none" : `it has ${all.map((p) => pullRequestName(p.url)).join(", ")}`;
      throw new ApprovalRefusedError(`${name} has no pull request numbered ${number}: ${known}.`);
    }
    return pr;
  }
  if (candidates.length === 0) throw new ApprovalRefusedError(`${name} ${none}.`);
  if (candidates.length > 1) {
    throw new ApprovalRefusedError(
      `${name} has several: ${candidates.map((p) => pullRequestName(p.url)).join(", ")}. Say which with --pr <number>.`,
    );
  }
  return candidates[0]!;
}

// Approve a task's open pull request (ADR 0009): record the commit approved, which
// is the head the daemon last saw, and when, with a line in the task's conversation.
// `number` says which when the task has several open ones. Refused when no head is
// recorded yet, when the pull request is not open, when the task is closed, and while
// its agent works (it may be about to push); a human task's is approved in Doing too. Approving again the commit already
// approved changes nothing: `added` is then false, and its place in time is kept.
export function approvePullRequest(
  db: DatabaseSync,
  taskId: number,
  number?: number,
): { task: Task; pullRequest: PullRequest; added: boolean } {
  return inTransaction(db, () => {
    const task = getTask(db, taskId);
    const all = listPullRequests(db, taskId);
    const pr = pullRequestOf(
      task,
      all,
      all.filter((p) => p.state === "open"),
      number,
      "has no open pull request to approve",
    );
    const name = pullRequestName(pr.url);
    if (pr.state !== "open") throw new ApprovalRefusedError(`${name} is ${pr.state}, not open: there is nothing to approve.`);
    if (task.state === "done" || task.state === "dropped") throw new TaskIsClosedError(task);
    // A human task in Doing is the developer at work, with no agent to push (ADR 0018).
    if (task.state === "doing" && !isHuman(task.type)) {
      throw new ApprovalRefusedError(
        `An agent is working on ${task.project}#${task.id} and may be about to push: approve ${name} once it hands back.`,
      );
    }
    if (pr.head === null) {
      throw new ApprovalRefusedError(
        `The head commit of ${name} is not known yet: the daemon records it on its next check of pull requests (about a minute, while it runs). Try again then.`,
      );
    }
    if (pr.approvedHead === pr.head) return { task, pullRequest: pr, added: false };
    db.prepare(`UPDATE pull_requests SET approved_head = ?, approved_at = ${NOW}, merge_refused = NULL, merge_wait = NULL, resolution_from = NULL, resolution_asked_at = NULL, checks_wait_from = NULL WHERE id = ?`).run(pr.head, pr.id);
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(taskId, approvedLine(name, pr.head));
    return { task, pullRequest: listPullRequests(db, taskId).find((p) => p.id === pr.id)!, added: true };
  });
}

// Remove the approvals of a task's pull requests (of the one numbered `number`, or of
// all), each with a line saying `why`. Inside the caller's transaction. Returns their names.
function withdrawApprovals(db: DatabaseSync, taskId: number, number: number | undefined, why: string): string[] {
  const approved = listPullRequests(db, taskId).filter(
    (p) => p.approvedHead !== null && (number === undefined || p.number === number),
  );
  for (const pr of approved) {
    db.prepare("UPDATE pull_requests SET approved_head = NULL, approved_at = NULL, merge_refused = NULL, merge_wait = NULL, resolution_from = NULL, resolution_asked_at = NULL, checks_wait_from = NULL WHERE id = ?").run(pr.id);
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
      taskId,
      withdrawnLine(pullRequestName(pr.url), why),
    );
  }
  return approved.map((p) => pullRequestName(p.url));
}

// The developer withdraws an approval: of the pull request numbered `number`, or of
// the task's only approved one. Refused when there is none to withdraw.
export function withdrawApproval(
  db: DatabaseSync,
  taskId: number,
  number?: number,
): { task: Task; pullRequest: PullRequest } {
  return inTransaction(db, () => {
    const task = getTask(db, taskId);
    const all = listPullRequests(db, taskId);
    const pr = pullRequestOf(
      task,
      all,
      all.filter((p) => p.approvedHead !== null),
      number,
      "has no approved pull request",
    );
    if (pr.approvedHead === null) throw new ApprovalRefusedError(`${pullRequestName(pr.url)} is not approved.`);
    withdrawApprovals(db, taskId, pr.number, " by you");
    return { task, pullRequest: { ...pr, approvedHead: null, approvedAt: null, resolutionFrom: null, resolutionAskedAt: null, checksWaitFrom: null } };
  });
}

// Dismiss the approval of a pull request (ADR 0009, decision 2): remove it and say
// why in the task's conversation, together or not at all. The one mechanism for
// every reason. With `approvedHead`, only the approval of that commit is dismissed:
// one withdrawn or given again since the caller read it stays as it is. With null,
// whatever approval it has, for a reason that holds for any commit (it was closed).
// Returns the task when an approval was dismissed, undefined when there was none.
export function dismissApproval(
  db: DatabaseSync,
  pullRequestId: number,
  approvedHead: string | null,
  reason: string,
): { taskId: number } | undefined {
  return inTransaction(db, () => {
    const row = db
      .prepare(
        `UPDATE pull_requests SET approved_head = NULL, approved_at = NULL, merge_refused = NULL, merge_wait = NULL, resolution_from = NULL, resolution_asked_at = NULL, checks_wait_from = NULL
         WHERE id = ? AND approved_head IS NOT NULL AND (? IS NULL OR approved_head = ?) RETURNING task_id`,
      )
      .get(pullRequestId, approvedHead, approvedHead) as { task_id: number } | undefined;
    if (row === undefined) return undefined;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
      row.task_id,
      DISMISSED_LINE_START + reason,
    );
    return { taskId: row.task_id };
  });
}

// The merge queues (ADR 0009, decision 3): the approved open pull requests of open
// tasks, one queue per repository and base branch, oldest approval first; an approval
// given again is a new one and goes to the back. Read from the database each time:
// nothing else holds a queue. The first of each is its head, the only one merged.
export function mergeQueues(db: DatabaseSync): PullRequest[][] {
  const rows = db
    .prepare(
      `SELECT ${PR_COLUMN_NAMES.map((c) => `p.${c}`).join(", ")}
       FROM pull_requests p JOIN tasks t ON t.id = p.task_id
       WHERE p.state = 'open' AND p.approved_head IS NOT NULL AND t.state NOT IN ('done','dropped')
       ORDER BY p.approved_at ASC, p.id ASC`,
    )
    .all() as unknown as PullRequestRow[];
  const queues = new Map<string, PullRequest[]>();
  for (const pr of rows.map(toPullRequest)) {
    const key = `${pr.url.replace(/\/pull\/\d+$/, "")} ${pr.base ?? ""}`;
    queues.set(key, [...(queues.get(key) ?? []), pr]);
  }
  return [...queues.values()];
}

/** The line sameboard writes in a task's conversation when it has merged its pull request. */
const mergedLine = (name: string, head: string, method: MergeMethod): string =>
  `Merged ${name} ${method === "merge" ? "" : `by ${method} `}at ${shortHash(head)}, the commit approved`;

// Record that the daemon merged a pull request at `head`, the commit approved, by
// `method` (named in the line unless it is a merge commit): it is
// merged, with a line in the task's conversation, together. The task then closes by
// the rule of every merge (`tasksClosableByMerge`).
export function recordMerged(db: DatabaseSync, pullRequestId: number, head: string, method: MergeMethod = "merge"): boolean {
  return inTransaction(db, () => {
    const row = db
      .prepare("UPDATE pull_requests SET state = 'merged' WHERE id = ? AND state = 'open' RETURNING task_id, url")
      .get(pullRequestId) as { task_id: number; url: string } | undefined;
    if (row === undefined) return false;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
      row.task_id,
      mergedLine(pullRequestName(row.url), head, method),
    );
    return true;
  });
}

// Record that GitHub refused to merge a pull request at `approvedHead`, the commit
// approved. Returns "first" when it had not refused the attempt before, at this
// approval: it is remembered, and the next round tries again. Returns "second" when
// it had: the caller dismisses the approval. Undefined when the approval is no longer
// of that commit, and nothing is recorded.
export function recordMergeRefusal(
  db: DatabaseSync,
  pullRequestId: number,
  approvedHead: string,
): "first" | "second" | undefined {
  return inTransaction(db, () => {
    const row = db
      .prepare("SELECT merge_refused FROM pull_requests WHERE id = ? AND state = 'open' AND approved_head = ?")
      .get(pullRequestId, approvedHead) as { merge_refused: string | null } | undefined;
    if (row === undefined) return undefined;
    if (row.merge_refused === approvedHead) return "second";
    db.prepare("UPDATE pull_requests SET merge_refused = ? WHERE id = ?").run(approvedHead, pullRequestId);
    return "first";
  });
}

/** Why the agent of a conflicting head of queue could not be sent to resolve it, or was not yet. */
export type ResolutionRefusal =
  /** The approval is no longer of that commit, the pull request is not open, or a resolution was already asked at this approval. */
  | "gone"
  /** The task's agent is at work: asked again on a later round. */
  | "working"
  /** The task failed: its agent cannot be sent. */
  | "failed"
  /** The task has no open ask to answer (paused, or not waiting): its agent cannot be sent. */
  | "no-open-ask";

// Send the agent of an approved pull request that conflicts at the head of its queue
// to resolve it (ADR 0009, task 103): answer the task's open ask with `answer`, the
// task going to Ready as for any answer, and record the approved commit the resolution
// starts from and when, together or not at all. One attempt per approval: refused once
// asked at this approval. The CI nudges' count is not touched.
export function askResolution(
  db: DatabaseSync,
  pullRequestId: number,
  approvedHead: string,
  answer: string,
): { asked: true; label: string } | { asked: false; reason: ResolutionRefusal } {
  return inTransaction(db, () => {
    const pr = db
      .prepare(
        `SELECT p.task_id, p.resolution_from, t.state AS task_state FROM pull_requests p JOIN tasks t ON t.id = p.task_id
         WHERE p.id = ? AND p.state = 'open' AND p.approved_head = ?`,
      )
      .get(pullRequestId, approvedHead) as
      | { task_id: number; resolution_from: string | null; task_state: TaskState }
      | undefined;
    if (pr === undefined || pr.resolution_from !== null) return { asked: false, reason: "gone" };
    if (pr.task_state === "doing") return { asked: false, reason: "working" };
    if (pr.task_state === "failed") return { asked: false, reason: "failed" };
    const ask =
      pr.task_state === "attention"
        ? (db
            .prepare(`SELECT q.id, q.task_id, ${SEQ_Q} FROM messages q WHERE q.task_id = ? AND ${OPEN_Q}`)
            .get(pr.task_id) as { id: number; task_id: number; seq: number } | undefined)
        : undefined;
    if (ask === undefined) return { asked: false, reason: "no-open-ask" };
    const text = answer.trim();
    if (text === "") throw new EmptyAnswerError();
    storeAnswer(db, ask, text);
    db.prepare(`UPDATE pull_requests SET resolution_from = ?, resolution_asked_at = ${NOW} WHERE id = ?`).run(
      approvedHead,
      pullRequestId,
    );
    return { asked: true, label: `${ask.task_id}-${ask.seq}` };
  });
}

/** The line sameboard writes in a task's conversation when it accepts a resolution and carries the approval to it. */
const carriedLine = (url: string, from: string, to: string, base: string, conflicted: string[]): string =>
  `Resolution of ${pullRequestName(url)} accepted: merge commit ${shortHash(to)} of ${base} on ${shortHash(from)}, the commit approved; the approval is carried to it. ` +
  (conflicted.length === 0
    ? "It is git's own merge, which reports no conflicted file: "
    : `Outside the conflicted files (${conflicted.join(", ")}) it is git's own merge; inside them it was not checked: `) +
  (commitLink(url, to) ?? to);

// Carry the approval of a pull request from `from`, the approved commit its resolution
// started from, to `to`, the merge commit the daemon checked (ADR 0009, decision 1: the
// only way a new head keeps an approval), with a line in the task's conversation. Its
// time of approval, and so its place in the queue, is kept; the resolution stays
// recorded, so a second one is not asked at this approval; the wait for checks starts
// afresh, on the merge commit's. `conflicted` names the files git reported as
// conflicted, whose content was not checked. Returns false, changing nothing, when the
// approval is no longer that resolution's.
export function carryApproval(
  db: DatabaseSync,
  pullRequestId: number,
  from: string,
  to: string,
  base: string,
  conflicted: string[] = [],
): boolean {
  return inTransaction(db, () => {
    const row = db
      .prepare(
        `UPDATE pull_requests SET approved_head = ?, merge_refused = NULL, checks_wait_from = NULL
         WHERE id = ? AND state = 'open' AND approved_head = ? AND resolution_from = ? RETURNING task_id, url`,
      )
      .get(to, pullRequestId, from, from) as { task_id: number; url: string } | undefined;
    if (row === undefined) return false;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(
      row.task_id,
      carriedLine(row.url, from, to, base, conflicted),
    );
    return true;
  });
}

/**
 * What the head of a merge queue waits for, as the daemon last saw it on GitHub:
 * `checks` (a check is running), `github` (GitHub has not said whether it can be
 * merged), `conflict` (it conflicts with its base), `resolving` (its agent was sent
 * to resolve the conflict, task 103), `agent` (its task's agent is running),
 * `merging` (the merge was asked of GitHub).
 */
export const MERGE_WAITS = ["checks", "github", "conflict", "resolving", "agent", "merging"] as const;
export type MergeWait = (typeof MERGE_WAITS)[number];

// Record what the head of a queue waits for, at the approval of `approvedHead`: an
// approval withdrawn or given again meanwhile is left alone. Writes only a change, so
// the page hears of it once.
export function recordMergeWait(db: DatabaseSync, pullRequestId: number, approvedHead: string, wait: MergeWait): void {
  db.prepare(
    `UPDATE pull_requests SET merge_wait = ?
     WHERE id = ? AND state = 'open' AND approved_head = ? AND merge_wait IS NOT ?`,
  ).run(wait, pullRequestId, approvedHead, wait);
}

/** Where an approved pull request is in its merge queue: its place, 1 at the head, and at the head what it waits for (null: not seen there yet). */
export interface QueuePlace {
  taskId: number;
  place: number;
  wait: MergeWait | null;
}

// The place of every approved open pull request of an open task in its merge queue
// (`mergeQueues`), by the pull request's id, with the head's wait: the one source of
// what the page, the card and `task show` say. A pull request that is not approved
// has none.
export function mergeQueuePlaces(db: DatabaseSync): Map<number, QueuePlace> {
  const waits = new Map(
    (
      db.prepare("SELECT id, merge_wait FROM pull_requests WHERE state = 'open' AND approved_head IS NOT NULL").all() as {
        id: number;
        merge_wait: string | null;
      }[]
    ).map((r) => [r.id, (MERGE_WAITS as readonly string[]).includes(r.merge_wait ?? "") ? (r.merge_wait as MergeWait) : null]),
  );
  const places = new Map<number, QueuePlace>();
  for (const queue of mergeQueues(db)) {
    queue.forEach((pr, i) => places.set(pr.id, { taskId: pr.taskId, place: i + 1, wait: i === 0 ? (waits.get(pr.id) ?? null) : null }));
  }
  return places;
}

const ORDINAL_SUFFIX: Record<string, string> = { one: "st", two: "nd", few: "rd", other: "th" };
const ordinalRules = new Intl.PluralRules("en", { type: "ordinal" });

/** "2nd", "3rd", "11th": a place in a queue as it is written. */
export const ordinal = (n: number): string => `${n}${ORDINAL_SUFFIX[ordinalRules.select(n)]}`;

/** What a place in a merge queue is called, on the page, the card and in `task show`: its place behind the head, its wait at the head. */
export function queuePlaceWords({ place, wait }: Pick<QueuePlace, "place" | "wait">): string {
  if (place > 1) return `${ordinal(place)} to merge`;
  switch (wait) {
    case "checks":
      return "waiting for CI";
    case "github":
      return "waiting for GitHub";
    case "conflict":
      return "conflicts with its base";
    case "resolving":
      return "resolving conflicts";
    case "agent":
      return "waiting for its agent";
    case "merging":
      return "merging";
    case null:
      return "next to merge";
  }
}

// Why a task's approval was dismissed, to show above what it waits on: the reason of
// its last approval line when that line is a dismissal and no question was asked
// since. Null once it is approved again, the approval withdrawn, or its agent has
// asked something newer. Read from the conversation: nothing else records it.
export function dismissalReason(db: DatabaseSync, taskId: number): string | null {
  const last = db
    .prepare(
      `SELECT id, body FROM messages WHERE task_id = ? AND kind = 'system'
         AND (body LIKE 'Approved %' OR body LIKE 'Approval %') ORDER BY id DESC LIMIT 1`,
    )
    .get(taskId) as { id: number; body: string } | undefined;
  if (last === undefined || !last.body.startsWith(DISMISSED_LINE_START)) return null;
  const later = db.prepare("SELECT 1 FROM messages WHERE task_id = ? AND kind = 'question' AND id > ?").get(taskId, last.id);
  return later === undefined ? last.body.slice(DISMISSED_LINE_START.length) : null;
}

// Record that the approved commit `approvedHead` of a pull request, at the head of its
// queue, waits for its checks alone, unless it already did at this approval. Returns
// when it started waiting, or undefined when the approval is no longer of that commit.
export function startChecksWait(db: DatabaseSync, pullRequestId: number, approvedHead: string): string | undefined {
  return inTransaction(db, () => {
    db.prepare(
      `UPDATE pull_requests SET checks_wait_from = ${NOW}
       WHERE id = ? AND state = 'open' AND approved_head = ? AND checks_wait_from IS NULL`,
    ).run(pullRequestId, approvedHead);
    const row = db
      .prepare("SELECT checks_wait_from FROM pull_requests WHERE id = ? AND state = 'open' AND approved_head = ?")
      .get(pullRequestId, approvedHead) as { checks_wait_from: string | null } | undefined;
    return row?.checks_wait_from ?? undefined;
  });
}

export type CiNudge =
  | { nudged: true; taskId: number; label: string; nudge: number }
  | { nudged: false; reason: "already-nudged" | "limit-reached" | "not-waiting" };

// Nudge a task's agent because a check failed on `head`, the head commit of one of
// its open pull requests: answer the task's open ask with `answer(n)`, n being this
// nudge's number for the pull request, and set the task to Ready, so the answer is
// carried to the agent like the developer's. Together or not at all. Nothing is
// done when this commit was already nudged about, when the pull request has had
// the limit of `ci.nudges`, or when the task is not in Attention with an open ask (its agent
// is at work, or it failed): the caller tries again later.
export function nudgeForFailedChecks(
  db: DatabaseSync,
  pullRequestId: number,
  head: string,
  answer: (nudge: number) => string,
): CiNudge {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = ((): CiNudge => {
      const pr = db
        .prepare(
          `SELECT p.task_id, p.url, p.nudged_head, p.nudges, t.state AS task_state
           FROM pull_requests p JOIN tasks t ON t.id = p.task_id WHERE p.id = ? AND p.state = 'open'`,
        )
        .get(pullRequestId) as
        | { task_id: number; url: string; nudged_head: string | null; nudges: number; task_state: TaskState }
        | undefined;
      if (pr === undefined) return { nudged: false, reason: "not-waiting" };
      if (pr.nudged_head === head) return { nudged: false, reason: "already-nudged" };
      if (pr.nudges >= ciNudgeLimit(db, pr.url)) return { nudged: false, reason: "limit-reached" };
      const ask =
        pr.task_state === "attention"
          ? (db
              .prepare(`SELECT q.id, q.task_id, ${SEQ_Q} FROM messages q WHERE q.task_id = ? AND ${OPEN_Q}`)
              .get(pr.task_id) as { id: number; task_id: number; seq: number } | undefined)
          : undefined;
      if (ask === undefined) return { nudged: false, reason: "not-waiting" };
      const nudge = pr.nudges + 1;
      const text = answer(nudge).trim();
      if (text === "") throw new EmptyAnswerError();
      storeAnswer(db, ask, text);
      db.prepare("UPDATE pull_requests SET nudged_head = ?, nudges = ? WHERE id = ?").run(head, nudge, pullRequestId);
      return { nudged: true, taskId: pr.task_id, label: `${ask.task_id}-${ask.seq}`, nudge };
    })();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export type ConflictSendBack =
  | { sent: true; taskId: number; label: string }
  | { sent: false; reason: "already-sent" | "approved" | "human" | "not-waiting" };

// Send the agent of a pull request not approved back because it conflicts with its base
// at `head` (`review.conflicts`, task 412): answer the task's open ask with `answer` and
// set the task to Ready, as `nudgeForFailedChecks` does, once per head commit. Nothing is
// done when this head was already sent back, when the pull request is approved (its
// conflict is resolved at the head of its queue, task 103), when its task is the
// developer's, or when the task is not in Attention with an open ask.
export function sendBackForConflict(db: DatabaseSync, pullRequestId: number, head: string, answer: string): ConflictSendBack {
  return inTransaction(db, (): ConflictSendBack => {
    const pr = db
      .prepare(
        `SELECT p.task_id, p.approved_head, p.conflict_sent_head, t.state AS task_state, t.type
         FROM pull_requests p JOIN tasks t ON t.id = p.task_id WHERE p.id = ? AND p.state = 'open'`,
      )
      .get(pullRequestId) as
      | { task_id: number; approved_head: string | null; conflict_sent_head: string | null; task_state: TaskState; type: string }
      | undefined;
    if (pr === undefined) return { sent: false, reason: "not-waiting" };
    if (pr.conflict_sent_head === head) return { sent: false, reason: "already-sent" };
    if (pr.approved_head !== null) return { sent: false, reason: "approved" };
    if (isHuman(pr.type)) return { sent: false, reason: "human" };
    const ask =
      pr.task_state === "attention"
        ? (db
            .prepare(`SELECT q.id, q.task_id, ${SEQ_Q} FROM messages q WHERE q.task_id = ? AND ${OPEN_Q}`)
            .get(pr.task_id) as { id: number; task_id: number; seq: number } | undefined)
        : undefined;
    if (ask === undefined) return { sent: false, reason: "not-waiting" };
    const text = answer.trim();
    if (text === "") throw new EmptyAnswerError();
    storeAnswer(db, ask, text);
    db.prepare("UPDATE pull_requests SET conflict_sent_head = ? WHERE id = ?").run(head, pullRequestId);
    return { sent: true, taskId: pr.task_id, label: `${ask.task_id}-${ask.seq}` };
  });
}

/** A review thread of a pull request as GitHub has it now (read by `reviewThreads` in src/daemon/github.ts). */
export interface ReviewThread {
  /** GitHub's id of the thread (`PRRT_…`). */
  id: string;
  resolved: boolean;
  /** Its line has changed since the comment was written. */
  outdated: boolean;
  path: string;
  /** Null for a comment on the whole file; an outdated thread's original line. */
  line: number | null;
  /**
   * Its submitted comments, oldest first: a review's not yet submitted are never here. `association`
   * is GitHub's `authorAssociation` of the comment (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE, …),
   * empty when GitHub gave none.
   */
  comments: { githubId: number; author: string; association: string; body: string; createdAt: string }[];
}

/**
 * The author associations whose comments may reach an agent (task 371): the repository's owner,
 * a member of the organisation owning it, and a collaborator invited to it. Everyone else (a
 * contributor, a first-timer, NONE, an association missing) is a stranger, whose comment is
 * recorded and never sent. Decided here, and nowhere else.
 */
export const TRUSTED_ASSOCIATIONS: readonly string[] = ["OWNER", "MEMBER", "COLLABORATOR"];

/** Whether a comment of `association` may be sent to an agent (TRUSTED_ASSOCIATIONS). */
export function trustedAuthor(association: string | null): boolean {
  return association !== null && TRUSTED_ASSOCIATIONS.includes(association);
}

/** At most this many held-back comments are named in one line of the conversation, the rest counted. */
const HELD_BACK_NAMED = 10;

/**
 * The line sameboard writes in a task's conversation when comments on `name` were held back from its
 * agent (task 371): each comment's number, author, association and place, never its text, which
 * the agent could read there with `task_read`.
 */
export function heldBackLine(
  name: string,
  held: readonly { githubId: number; author: string; association: string; path: string; line: number | null }[],
): string {
  const one = (c: (typeof held)[number]) =>
    `comment ${c.githubId} by ${c.author} (${c.association === "" ? "no association" : c.association}) on ${c.path}${c.line === null ? "" : ` line ${c.line}`}`;
  const named = held.slice(0, HELD_BACK_NAMED).map(one);
  if (held.length > HELD_BACK_NAMED) named.push(`and ${held.length - HELD_BACK_NAMED} more`);
  const lead = held.length === 1 ? `A comment on ${name} was held back from the agent` : `${held.length} comments on ${name} were held back from the agent`;
  return `${lead}, ${held.length === 1 ? "its author" : "their authors"} not the owner, a member or a collaborator of the repository: ${named.join("; ")}.`;
}

/**
 * Record what GitHub says of a pull request's review threads (slice 2 of main#248). At the
 * first read (`comments_read_at` null), every comment is recorded as there before and never
 * told, and so is any recorded one not yet told (m5). Later, a new comment is recorded to be
 * told, unless its thread is resolved (m3); one not yet told whose thread is now resolved, or
 * which is gone, will never be. An edit changes the text kept, never what is told (m6). A new
 * comment whose author is not trusted (`trustedAuthor`) is never told either, and one line in the
 * task's conversation names those of the read (task 371).
 * Returns whether it was the first read and how many comments are new to be told.
 */
export function recordReviewComments(db: DatabaseSync, pullRequestId: number, threads: readonly ReviewThread[]): { first: boolean; added: number } {
  return inTransaction(db, () => {
    const row = db.prepare("SELECT comments_read_at FROM pull_requests WHERE id = ?").get(pullRequestId) as
      | { comments_read_at: string | null }
      | undefined;
    if (row === undefined) return { first: false, added: 0 };
    const first = row.comments_read_at === null;
    const exists = db.prepare("SELECT 1 FROM review_comments WHERE pull_request_id = ? AND github_id = ?");
    const add = db.prepare(
      `INSERT INTO review_comments (pull_request_id, github_id, thread, path, line, outdated, author, body, created_at, not_sent, association)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const update = db.prepare("UPDATE review_comments SET line = ?, outdated = ?, body = ? WHERE pull_request_id = ? AND github_id = ?");
    const tried = db.prepare("SELECT 1 FROM review_comments WHERE pull_request_id = ? AND thread = ? AND reply_tried_at IS NOT NULL");
    const ownReply = db.prepare(
      `INSERT INTO review_comments (pull_request_id, github_id, thread, path, line, outdated, author, body, created_at, posted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    const seen: number[] = [];
    const held: Parameters<typeof heldBackLine>[1][number][] = [];
    let added = 0;
    for (const thread of threads) {
      for (const c of thread.comments) {
        seen.push(c.githubId);
        if (exists.get(pullRequestId, c.githubId) !== undefined) {
          update.run(thread.line, thread.outdated ? 1 : 0, c.body, pullRequestId, c.githubId);
          continue;
        }
        if (c.body.trimEnd().endsWith(REPLY_FOOTER) && tried.get(pullRequestId, thread.id) !== undefined) {
          // sameboard's own reply, posted but not recorded (a time-out, or the daemon stopped mid-post).
          ownReply.run(pullRequestId, c.githubId, thread.id, thread.path, thread.line, thread.outdated ? 1 : 0, c.author, c.body, c.createdAt);
          db.prepare("UPDATE review_comments SET reply_tried_at = NULL WHERE pull_request_id = ? AND thread = ?").run(pullRequestId, thread.id);
          continue;
        }
        // A stranger's comment is never told, whatever its thread (task 371).
        const notSent = first ? "existing" : !trustedAuthor(c.association) ? "untrusted" : thread.resolved ? "resolved" : null;
        add.run(pullRequestId, c.githubId, thread.id, thread.path, thread.line, thread.outdated ? 1 : 0, c.author, c.body, c.createdAt, notSent, c.association);
        if (notSent === null) added += 1;
        if (notSent === "untrusted") held.push({ githubId: c.githubId, author: c.author, association: c.association, path: thread.path, line: thread.line });
      }
      if (thread.resolved) {
        db.prepare(
          "UPDATE review_comments SET not_sent = 'resolved' WHERE pull_request_id = ? AND thread = ? AND told_at IS NULL AND not_sent IS NULL AND posted = 0",
        ).run(pullRequestId, thread.id);
      }
    }
    // sameboard's own replies (`posted`, slice 3) are never to be told, nor marked.
    const untold = "pull_request_id = ? AND told_at IS NULL AND not_sent IS NULL AND posted = 0";
    if (first) {
      db.prepare(`UPDATE review_comments SET not_sent = 'existing' WHERE ${untold}`).run(pullRequestId);
      db.prepare(`UPDATE pull_requests SET comments_read_at = ${NOW} WHERE id = ?`).run(pullRequestId);
    } else {
      db.prepare(`UPDATE review_comments SET not_sent = 'deleted' WHERE ${untold} AND github_id NOT IN (SELECT value FROM json_each(?))`).run(
        pullRequestId,
        JSON.stringify(seen),
      );
    }
    if (held.length > 0) {
      const pr = db.prepare("SELECT task_id, url FROM pull_requests WHERE id = ?").get(pullRequestId) as { task_id: number; url: string };
      db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(pr.task_id, heldBackLine(pullRequestName(pr.url), held));
    }
    return { first, added };
  });
}

/** Forget that a pull request's comments were read, when `review.comments` is off for it: the next read is a first one (m5). */
export function stopReadingReviewComments(db: DatabaseSync, pullRequestId: number): void {
  db.prepare("UPDATE pull_requests SET comments_read_at = NULL WHERE id = ? AND comments_read_at IS NOT NULL").run(pullRequestId);
}

/** A thread as an automatic answer tells it: its place and its comments, oldest first, each new one marked. */
export interface ToldThread {
  path: string;
  /** Null for a comment on the whole file. */
  line: number | null;
  outdated: boolean;
  /**
   * `githubId` is what `reply_comment` takes; `posted` marks a reply sameboard posted (slice 3). A comment
   * of an author who may not write to the repository is `{ heldBack: true }`, with neither its
   * author, its text nor its number (task 371).
   */
  comments: ({ githubId: number; author: string; body: string; isNew: boolean; posted: boolean } | { heldBack: true })[];
}

export type ReviewCommentsSending =
  | { sent: true; taskId: number; label: string; comments: number; withdrawn: string[] }
  | { sent: false; reason: "none" | "quiet" | "not-waiting" };

/**
 * Send the comments of a pull request not yet told to its task's agent (slice 2 of main#248):
 * once the newest of them was first seen `quietMs` ago or more, answer the task's open ask with
 * `answer(threads)` and set the task to Ready, under the CI nudge's rules (`nudgeForFailedChecks`:
 * the task in Attention with an open ask, else nothing and the caller tries again later). Each
 * thread comes with its earlier comments. The task's approvals are withdrawn, as a message
 * withdraws them. Together or not at all.
 */
export function sendReviewComments(
  db: DatabaseSync,
  pullRequestId: number,
  quietMs: number,
  answer: (threads: ToldThread[]) => string,
): ReviewCommentsSending {
  return inTransaction(db, (): ReviewCommentsSending => {
    const pr = db
      .prepare(
        `SELECT p.task_id, p.url, t.state AS task_state
         FROM pull_requests p JOIN tasks t ON t.id = p.task_id WHERE p.id = ? AND p.state = 'open'`,
      )
      .get(pullRequestId) as { task_id: number; url: string; task_state: TaskState } | undefined;
    if (pr === undefined) return { sent: false, reason: "not-waiting" };
    const untold = db
      .prepare(
        `SELECT id, thread, seen_at FROM review_comments
         WHERE pull_request_id = ? AND told_at IS NULL AND not_sent IS NULL AND posted = 0 ORDER BY created_at, id`,
      )
      .all(pullRequestId) as { id: number; thread: string; seen_at: string }[];
    if (untold.length === 0) return { sent: false, reason: "none" };
    const newest = Math.max(...untold.map((c) => Date.parse(c.seen_at)));
    if (Date.now() - newest < quietMs) return { sent: false, reason: "quiet" };
    const ask =
      pr.task_state === "attention"
        ? (db
            .prepare(`SELECT q.id, q.task_id, ${SEQ_Q} FROM messages q WHERE q.task_id = ? AND ${OPEN_Q}`)
            .get(pr.task_id) as { id: number; task_id: number; seq: number } | undefined)
        : undefined;
    if (ask === undefined) return { sent: false, reason: "not-waiting" };
    const fresh = new Set(untold.map((c) => c.id));
    const threads = [...new Set(untold.map((c) => c.thread))].map((thread): ToldThread => {
      const rows = db
        .prepare(
          `SELECT id, github_id, path, line, outdated, author, body, posted, not_sent, association FROM review_comments
           WHERE pull_request_id = ? AND thread = ? AND (not_sent IS NULL OR not_sent <> 'deleted') ORDER BY created_at, id`,
        )
        .all(pullRequestId, thread) as {
        id: number;
        github_id: number;
        path: string;
        line: number | null;
        outdated: number;
        author: string;
        body: string;
        posted: number;
        not_sent: string | null;
        association: string | null;
      }[];
      const last = rows[rows.length - 1]!;
      return {
        path: last.path,
        line: last.line,
        outdated: last.outdated === 1,
        // A stranger's comment, held back when it came or there at the first read, never carries its
        // text to the agent; rows recorded before associations were read (null) are shown as before.
        comments: rows.map((r) =>
          r.not_sent === "untrusted" || (r.posted === 0 && r.association !== null && !trustedAuthor(r.association))
            ? { heldBack: true as const }
            : { githubId: r.github_id, author: r.author, body: r.body, isNew: fresh.has(r.id), posted: r.posted === 1 },
        ),
      };
    });
    const text = answer(threads).trim();
    if (text === "") throw new EmptyAnswerError();
    storeAnswer(db, ask, text);
    db.prepare(`UPDATE review_comments SET told_at = ${NOW} WHERE id IN (SELECT value FROM json_each(?))`).run(JSON.stringify([...fresh]));
    const withdrawn = withdrawApprovals(db, pr.task_id, undefined, `: comments left on ${pullRequestName(pr.url)} were sent to its agent`);
    return { sent: true, taskId: pr.task_id, label: `${ask.task_id}-${ask.seq}`, comments: fresh.size, withdrawn };
  });
}

/** The longest reply `reply_comment` posts, the footer apart (decision 6 of main#248's Brief; a constant). */
export const MAX_REPLY = 500;
/** The line sameboard adds under every reply it posts, after a blank line (slice 3 of main#248; a constant). */
export const REPLY_FOOTER = "🤖 AI generated";

/** A reply `reply_comment` refuses for its text: empty, or over MAX_REPLY characters. */
export class ReplyTextError extends Error {
  constructor(length: number) {
    super(
      length === 0
        ? "The reply is empty: write what you did about the comment, or why you did not, in one or two sentences."
        : `The reply is ${length} characters long; a reply is at most ${MAX_REPLY} characters, the line ${REPLY_FOOTER} apart. Shorten it to one or two sentences.`,
    );
    this.name = "ReplyTextError";
  }
}

/** A comment `reply_comment` refuses: not one sameboard sent to the calling task, on one of its pull requests. */
export class NotYourCommentError extends Error {
  constructor(comment: number) {
    super(`Comment ${comment} was not sent to this task: reply only to a comment whose number an automatic answer of sameboard gave you.`);
    this.name = "NotYourCommentError";
  }
}

/** A comment `reply_comment` refuses: sameboard's reply is already after it in its thread, and nobody wrote since (task 266). */
export class AlreadyRepliedError extends Error {
  constructor(comment: number) {
    super(
      `Comment ${comment} already has sameboard's reply after it, and nobody wrote in its thread since: nothing was posted. Do not reply to it again; a new comment in the thread will be sent to you.`,
    );
    this.name = "AlreadyRepliedError";
  }
}

/**
 * The body `reply_comment` posts for `text`: trimmed, a footer the agent wrote itself taken off
 * so that it is never doubled, then a blank line and REPLY_FOOTER. Throws ReplyTextError for an
 * empty text or one over MAX_REPLY characters.
 */
export function replyBody(text: string): string {
  let own = text.trim();
  if (own.endsWith(REPLY_FOOTER)) own = own.slice(0, -REPLY_FOOTER.length).trim();
  if (own === "" || own.length > MAX_REPLY) throw new ReplyTextError(own.length);
  return `${own}\n\n${REPLY_FOOTER}`;
}

/** A comment `reply_comment` may answer: its pull request, its GitHub id and its thread's place. */
export interface ReplyTarget {
  pullRequestId: number;
  url: string;
  githubId: number;
  thread: string;
  path: string;
  line: number | null;
  outdated: boolean;
}

/**
 * The comment of GitHub id `comment` that sameboard sent to task `taskId` (told to its agent, on a pull
 * request registered on it), else NotYourCommentError (m8 of main#248's Brief).
 */
export function replyTarget(db: DatabaseSync, taskId: number, comment: number): ReplyTarget {
  const row = db
    .prepare(
      `SELECT c.pull_request_id, p.url, c.github_id, c.thread, c.path, c.line, c.outdated
       FROM review_comments c JOIN pull_requests p ON p.id = c.pull_request_id
       WHERE p.task_id = ? AND c.github_id = ? AND c.told_at IS NOT NULL AND c.posted = 0
       ORDER BY c.id LIMIT 1`,
    )
    .get(taskId, comment) as
    | { pull_request_id: number; url: string; github_id: number; thread: string; path: string; line: number | null; outdated: number }
    | undefined;
  if (row === undefined) throw new NotYourCommentError(comment);
  // The last comment after it in its thread, deleted ones left out: sameboard's reply means already answered.
  const last = db
    .prepare(
      `SELECT c.posted FROM review_comments c, review_comments t
       WHERE t.pull_request_id = ? AND t.github_id = ? AND c.pull_request_id = t.pull_request_id AND c.thread = t.thread
         AND (c.created_at > t.created_at OR (c.created_at = t.created_at AND c.id > t.id))
         AND (c.not_sent IS NULL OR c.not_sent <> 'deleted')
       ORDER BY c.created_at DESC, c.id DESC LIMIT 1`,
    )
    .get(row.pull_request_id, row.github_id) as { posted: number } | undefined;
  if (last?.posted === 1) throw new AlreadyRepliedError(comment);
  return {
    pullRequestId: row.pull_request_id,
    url: row.url,
    githubId: row.github_id,
    thread: row.thread,
    path: row.path,
    line: row.line,
    outdated: row.outdated === 1,
  };
}

/**
 * Record a reply sameboard posted in the thread of `target` as sameboard's own (`posted`): it is never told
 * to an agent, and is shown as sameboard's in the thread of a later comment. When the pull request check
 * read it from GitHub first, its row is marked instead.
 */
export function recordPostedReply(
  db: DatabaseSync,
  target: ReplyTarget,
  reply: { githubId: number; author: string; body: string; createdAt: string },
): void {
  db.prepare(
    `INSERT INTO review_comments (pull_request_id, github_id, thread, path, line, outdated, author, body, created_at, posted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT (pull_request_id, github_id) DO UPDATE SET posted = 1, told_at = NULL, not_sent = NULL`,
  ).run(
    target.pullRequestId,
    reply.githubId,
    target.thread,
    target.path,
    target.line,
    target.outdated ? 1 : 0,
    reply.author,
    reply.body,
    reply.createdAt,
  );
  replyTryEnded(db, target);
}

/** Mark that `reply_comment` begins posting a reply to `target`, its outcome unknown until recorded (task 266). */
export function replyTried(db: DatabaseSync, target: ReplyTarget): void {
  db.prepare(`UPDATE review_comments SET reply_tried_at = ${NOW} WHERE pull_request_id = ? AND github_id = ?`).run(target.pullRequestId, target.githubId);
}

/** Forget the post `replyTried` marked: its reply recorded, or refused by GitHub. */
export function replyTryEnded(db: DatabaseSync, target: ReplyTarget): void {
  db.prepare("UPDATE review_comments SET reply_tried_at = NULL WHERE pull_request_id = ? AND github_id = ?").run(target.pullRequestId, target.githubId);
}

// Open tasks a merge can close now: no agent is running on them (not Doing, but for a
// human task, which has no agent: ADR 0018), at
// least one of their pull requests is merged and none is still open. Each comes
// with its first merged pull request. Closing is `closeTask`. A task reopened
// (`reopened_at`, decision 5 of the Brief of task-reopen#295) counts only the pull
// requests registered from its last reopen on, for both conditions: those still open at
// the reopen were re-dated to it (`reopenTask`), those merged or closed by then are not.
export function tasksClosableByMerge(db: DatabaseSync): { taskId: number; url: string }[] {
  const counted = "task_id = t.id AND (t.reopened_at IS NULL OR created_at >= t.reopened_at)";
  return db
    .prepare(
      `SELECT t.id AS taskId,
              (SELECT url FROM pull_requests WHERE ${counted} AND state = 'merged'
               ORDER BY id ASC LIMIT 1) AS url
       FROM tasks t
       WHERE t.state NOT IN ('done','dropped')
         AND (t.state <> 'doing' OR t.type IN (${HUMAN_TYPES_SQL}))
         AND EXISTS (SELECT 1 FROM pull_requests WHERE ${counted} AND state = 'merged')
         AND NOT EXISTS (SELECT 1 FROM pull_requests WHERE ${counted} AND state = 'open')
       ORDER BY t.id ASC`,
    )
    .all() as unknown as { taskId: number; url: string }[];
}

/** One closed task's time, in milliseconds; `notStartedMs + agentMs + waitingMs` is `leadMs`. */
export interface TaskTimes {
  id: number;
  project: string;
  title: string;
  /** Creation to close. */
  leadMs: number;
  /** Creation to the first start: Backlog and queue. Zero when the start was not recorded. */
  notStartedMs: number;
  /** What is left: the agent at work, queueing between runs, waiting for CI, time spent approved. */
  agentMs: number;
  /** The time the task waited on the developer: its asks counted, its pauses and its time Failed, each moment once. */
  waitingMs: number;
  /** Asks left to the developer: those sameboard answered itself are not counted. */
  asks: number;
}

/** The waits of the asks of one kind; `kind` is null for asks from before kinds existed. */
export interface KindWait {
  kind: AskKind | null;
  asks: number;
  waitMs: number;
  medianMs: number;
}

export interface FlowStats {
  days: number;
  /** The one project counted; null for all of them. */
  project: string | null;
  /** Tasks closed as Done in the period, oldest close first. */
  tasks: TaskTimes[];
  /** Tasks closed as Dropped in the period: not counted. */
  dropped: number;
  total: { leadMs: number; notStartedMs: number; agentMs: number; waitingMs: number; asks: number };
  /** Kinds that have an ask, in the order plan, handback, question, none. */
  byKind: KindWait[];
  /** The median wait of the asks counted; null when there is none. */
  medianWaitMs: number | null;
  /** Asks sameboard answered itself (`isAutomatic`): in no count, their time left to the agent. */
  automatic: number;
  /** Asks a lead answered (answer_task): in no count either, their time left to the agent. */
  byLead: number;
  /** "Your tasks": human tasks closed as Done in the period, left out of everything above. */
  yours: { tasks: HumanTaskTimes[]; total: { totalMs: number; notStartedMs: number; doingMs: number } };
}

/** Spans of time, `[from, to]` in milliseconds. */
type Spans = [number, number][];

/** `spans` less every moment that is in one of `cuts`. */
function without(spans: Spans, cuts: Spans): Spans {
  let left = spans;
  for (const [cutFrom, cutTo] of cuts) {
    left = left.flatMap(([from, to]): Spans => {
      if (cutTo <= from || cutFrom >= to) return [[from, to]];
      const kept: Spans = [];
      if (cutFrom > from) kept.push([from, cutFrom]);
      if (cutTo < to) kept.push([cutTo, to]);
      return kept;
    });
  }
  return left;
}

/** How long `spans` last together, a moment in two of them counted once. */
function coveredMs(spans: Spans): number {
  const sorted = spans.filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of sorted) {
    if (to <= end) continue;
    total += to - Math.max(from, end);
    end = to;
  }
  return total;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Where the time of closed tasks went. Reads only. Counts the tasks closed as Done
// in the last `days` days before `now` (by closing time), of one project or all.
// An ask's wait runs from its question to its answer, or to the task's close when
// it was never answered, less the time the task stood approved while a hand-back
// waited (ADR 0009: it waits to merge, not for the developer). A task's time paused
// (from sameboard's `Paused by you` line to the developer's message that resumes it, or
// to the close), less the time it stood approved, and its time Failed (from sameboard's
// `Failed: …` line to its `Retried by you` line, or to the close) wait on the developer
// too: a task's waiting is every moment of these, counted once. A failure from before
// those lines were written is not seen, and stays the agent's. An ask whose answer `isAutomatic` says sameboard wrote (the
// caller knows the text; the core does not) is not the developer's: it is left out
// of the asks, the waits and the medians. So is an ask a lead answered, and a lead's own
// `waiting` asks; an ask a lead passed on waits from when it was passed. Kinds are read as stored, so an ask from
// before kinds existed is its own group, not a `question`.
export function flowStats(
  db: DatabaseSync,
  options: { days?: number; project?: string; isAutomatic?: (answer: string) => boolean; now?: Date } = {},
): FlowStats {
  const days = options.days ?? 7;
  const isAutomatic = options.isAutomatic ?? (() => false);
  const projectId = options.project === undefined ? null : projectNamed(db, options.project).id;
  const since = new Date((options.now ?? new Date()).getTime() - days * 86_400_000).toISOString();
  const inPeriod = "t.state_since >= ? AND (? IS NULL OR t.project_id = ?)";
  // The agents' figures leave human tasks out (ADR 0018, decision 13): they have a section of their own.
  const closed = `${inPeriod} AND t.type NOT IN (${HUMAN_TYPES_SQL})`;
  const args = [since, projectId, projectId];
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.created_at, t.state_since, t.started_at, t.session_id, p.name AS project
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.state = 'done' AND ${closed} ORDER BY t.state_since ASC, t.id ASC`,
    )
    .all(...args) as unknown as {
    id: number;
    title: string | null;
    description: string;
    created_at: string;
    state_since: string;
    started_at: string | null;
    session_id: string | null;
    project: string;
  }[];
  const questions = db
    .prepare(
      `SELECT q.task_id, q.ask_kind, q.created_at, q.passed_at, d.created_at AS answered_at, d.body AS answer, d.answered_by
       FROM messages q JOIN tasks t ON t.id = q.task_id LEFT JOIN messages d ON d.answers = q.id
       WHERE q.kind = 'question' AND t.state = 'done' AND ${closed} ORDER BY q.id ASC`,
    )
    .all(...args) as unknown as {
    task_id: number;
    ask_kind: AskKind | null;
    created_at: string;
    answered_at: string | null;
    answer: string | null;
    passed_at: string | null;
    answered_by: number | null;
  }[];
  const dropped = (
    db.prepare(`SELECT count(*) AS n FROM tasks t WHERE t.state = 'dropped' AND ${closed}`).get(...args) as {
      n: number;
    }
  ).n;

  const approvalLines = db
    .prepare(
      `SELECT m.task_id, m.body, m.created_at FROM messages m JOIN tasks t ON t.id = m.task_id
       WHERE m.kind = 'system' AND (m.body LIKE 'Approved %' OR m.body LIKE 'Approval %')
         AND t.state = 'done' AND ${closed} ORDER BY m.id ASC`,
    )
    .all(...args) as unknown as { task_id: number; body: string; created_at: string }[];

  const pauseLines = db
    .prepare(
      `SELECT m.task_id, m.kind, m.body, m.created_at FROM messages m JOIN tasks t ON t.id = m.task_id
       WHERE ((m.kind = 'system' AND (m.body IN (?, ?, ?) OR m.body LIKE ? || '%'))
              OR (m.kind = 'developer' AND m.resumes = 1))
         AND t.state = 'done' AND ${closed} ORDER BY m.id ASC`,
    )
    .all(PAUSED_LINE, retriedLine(false), retriedLine(true), FAILED_LINE_START, ...args) as unknown as {
    task_id: number;
    kind: "system" | "developer";
    body: string;
    created_at: string;
  }[];

  const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
  const closedAt = new Map(rows.map((r) => [r.id, Date.parse(r.state_since)]));
  // The times each task stood approved: from an `Approved …` line to the next
  // `Approval …` line (withdrawn or dismissed), or to its close. Task by task, as
  // `dismissalReason` reads where an approval stands: a dismissal names no pull request.
  const approvedOfTask = new Map<number, [number, number][]>();
  const approvedSince = new Map<number, number>();
  for (const line of approvalLines) {
    const time = Date.parse(line.created_at);
    const since = approvedSince.get(line.task_id);
    if (line.body.startsWith("Approved ")) {
      if (since === undefined) approvedSince.set(line.task_id, time);
    } else if (since !== undefined) {
      approvedOfTask.set(line.task_id, [...(approvedOfTask.get(line.task_id) ?? []), [since, time]]);
      approvedSince.delete(line.task_id);
    }
  }
  for (const [taskId, since] of approvedSince) {
    approvedOfTask.set(taskId, [...(approvedOfTask.get(taskId) ?? []), [since, closedAt.get(taskId)!]]);
  }
  // The times each task stood paused or Failed, task by task: a pause ends at the
  // message that resumes it, a failure at its retry, either at the close if nothing did.
  const pausedOfTask = new Map<number, Spans>();
  const failedOfTask = new Map<number, Spans>();
  const pausedSince = new Map<number, number>();
  const failedSince = new Map<number, number>();
  const add = (spans: Map<number, Spans>, taskId: number, span: [number, number]) =>
    spans.set(taskId, [...(spans.get(taskId) ?? []), span]);
  for (const line of pauseLines) {
    const time = Date.parse(line.created_at);
    if (line.kind === "developer") {
      const since = pausedSince.get(line.task_id);
      if (since !== undefined) add(pausedOfTask, line.task_id, [since, time]);
      pausedSince.delete(line.task_id);
    } else if (line.body === PAUSED_LINE) {
      if (!pausedSince.has(line.task_id)) pausedSince.set(line.task_id, time);
    } else if (line.body.startsWith(FAILED_LINE_START)) {
      if (!failedSince.has(line.task_id)) failedSince.set(line.task_id, time);
    } else {
      const since = failedSince.get(line.task_id);
      if (since !== undefined) add(failedOfTask, line.task_id, [since, time]);
      failedSince.delete(line.task_id);
    }
  }
  for (const [taskId, since] of pausedSince) add(pausedOfTask, taskId, [since, closedAt.get(taskId)!]);
  for (const [taskId, since] of failedSince) add(failedOfTask, taskId, [since, closedAt.get(taskId)!]);

  // Every moment each task waited on the developer, as spans, overlapping or not.
  const waitedOfTask = new Map<number, Spans>();
  for (const [taskId, spans] of pausedOfTask) {
    // Paused with every pull request approved, it waits to merge (ADR 0009).
    waitedOfTask.set(taskId, without(spans, approvedOfTask.get(taskId) ?? []));
  }
  for (const [taskId, spans] of failedOfTask) waitedOfTask.set(taskId, [...(waitedOfTask.get(taskId) ?? []), ...spans]);
  const waitsOfTask = new Map<number, number[]>();
  const waitsOfKind = new Map<AskKind | null, number[]>();
  let automatic = 0;
  let byLead = 0;
  for (const q of questions) {
    // A lead's `waiting` ask asks nothing of the developer: in no count, whoever answered it.
    if (q.ask_kind === "waiting") continue;
    // An ask its task's lead answered is not the developer's either: its time is left to the agent.
    if (q.answered_by !== null) {
      byLead++;
      continue;
    }
    if (q.answer !== null && isAutomatic(q.answer)) {
      automatic++;
      continue;
    }
    const end = q.answered_at !== null ? Date.parse(q.answered_at) : closedAt.get(q.task_id)!;
    // An ask its lead passed on waited for the lead until then, and for the developer from then.
    const asked = Date.parse(q.passed_at ?? q.created_at);
    // A hand-back approved waits to merge, not for the developer (ADR 0009).
    const waited = without([[asked, end]], q.ask_kind === "handback" ? (approvedOfTask.get(q.task_id) ?? []) : []);
    const wait = coveredMs(waited);
    waitedOfTask.set(q.task_id, [...(waitedOfTask.get(q.task_id) ?? []), ...waited]);
    waitsOfTask.set(q.task_id, [...(waitsOfTask.get(q.task_id) ?? []), wait]);
    waitsOfKind.set(q.ask_kind, [...(waitsOfKind.get(q.ask_kind) ?? []), wait]);
  }

  const tasks = rows.map((r): TaskTimes => {
    const created = Date.parse(r.created_at);
    const leadMs = Math.max(0, Date.parse(r.state_since) - created);
    const waits = waitsOfTask.get(r.id) ?? [];
    const waitingMs = Math.min(leadMs, coveredMs(waitedOfTask.get(r.id) ?? []));
    // No start recorded: a task never claimed (no session either) was not started
    // at all; one started before the column existed counts as started at creation.
    const start = r.started_at !== null ? Date.parse(r.started_at) - created : r.session_id === null ? leadMs : 0;
    const notStartedMs = Math.min(Math.max(0, start), leadMs - waitingMs);
    return {
      id: r.id,
      project: r.project,
      title: taskName(r),
      leadMs,
      notStartedMs,
      agentMs: leadMs - notStartedMs - waitingMs,
      waitingMs,
      asks: waits.length,
    };
  });
  const kinds: (AskKind | null)[] = ["plan", "handback", "question", null];
  const yours = yourTasks(db, inPeriod, args);
  const allWaits = [...waitsOfTask.values()].flat();
  return {
    days,
    project: options.project ?? null,
    tasks,
    dropped,
    total: {
      leadMs: sum(tasks.map((t) => t.leadMs)),
      notStartedMs: sum(tasks.map((t) => t.notStartedMs)),
      agentMs: sum(tasks.map((t) => t.agentMs)),
      waitingMs: sum(tasks.map((t) => t.waitingMs)),
      asks: allWaits.length,
    },
    byKind: kinds
      .filter((kind) => waitsOfKind.has(kind))
      .map((kind) => {
        const waits = waitsOfKind.get(kind)!;
        return { kind, asks: waits.length, waitMs: sum(waits), medianMs: median(waits) };
      }),
    medianWaitMs: allWaits.length === 0 ? null : median(allWaits),
    automatic,
    byLead,
    yours,
  };
}

/**
 * The times of the human tasks closed as Done in the period (`inPeriod`, with its `args`), read from
 * their own lines (`STARTED_LINE`, `PUT_BACK_LINE`, `PUT_BACK_TO_BACKLOG_LINE`, a hand-over's line, the close line) and timestamps. Not started runs
 * from creation to the first start (all of it when never started, even closed from the Backlog),
 * Doing is each start to the put back (to Ready or to the Backlog) or the close, added up; a reopened task is read as `flowStats`
 * reads one: by its last close, from its creation.
 */
function yourTasks(db: DatabaseSync, inPeriod: string, args: (string | number | null)[]): FlowStats["yours"] {
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.created_at, t.state_since, p.name AS project
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.state = 'done' AND t.type IN (${HUMAN_TYPES_SQL}) AND ${inPeriod} ORDER BY t.state_since ASC, t.id ASC`,
    )
    .all(...args) as unknown as { id: number; title: string | null; description: string; created_at: string; state_since: string; project: string }[];
  const lines = db
    .prepare(
      `SELECT m.task_id, m.body, m.created_at FROM messages m JOIN tasks t ON t.id = m.task_id
       WHERE m.kind = 'system' AND t.state = 'done' AND t.type IN (${HUMAN_TYPES_SQL}) AND ${inPeriod}
         AND (m.body IN (?, ?, ?, ?) OR m.body LIKE ? || '%' OR m.body LIKE ? || '%') ORDER BY m.id ASC`,
    )
    .all(...args, STARTED_LINE, PUT_BACK_LINE, PUT_BACK_TO_BACKLOG_LINE, REOPENED_LINE, CLOSED_LINE_START, HANDED_OVER_LINE_START) as unknown as { task_id: number; body: string; created_at: string }[];
  const tasks = rows.map((r): HumanTaskTimes => {
    const created = Date.parse(r.created_at);
    const done = Date.parse(r.state_since);
    const totalMs = Math.max(0, done - created);
    let firstStart: number | null = null;
    let since: number | null = null;
    let doingMs = 0;
    for (const line of lines.filter((l) => l.task_id === r.id)) {
      const time = Math.min(Date.parse(line.created_at), done);
      if (line.body === STARTED_LINE) {
        firstStart ??= time;
        since ??= time;
      } else if (since !== null && line.body !== REOPENED_LINE) {
        doingMs += Math.max(0, time - since);
        since = null;
      }
    }
    if (since !== null) doingMs += Math.max(0, done - since);
    const notStartedMs = firstStart === null ? totalMs : Math.min(totalMs, Math.max(0, firstStart - created));
    return { id: r.id, project: r.project, title: taskName(r), totalMs, notStartedMs, doingMs: Math.min(doingMs, totalMs) };
  });
  const sum = (f: (t: HumanTaskTimes) => number): number => tasks.reduce((a, t) => a + f(t), 0);
  return { tasks, total: { totalMs: sum((t) => t.totalMs), notStartedMs: sum((t) => t.notStartedMs), doingMs: sum((t) => t.doingMs) } };
}

/** A named group of tasks. Exactly one project is the default; it is never archived. */
export interface Project {
  id: number;
  name: string;
  createdAt: string;
  /** When it was archived; null while it is active. */
  archivedAt: string | null;
  isDefault: boolean;
  /** Its tasks that are not Done or Dropped. */
  openTasks: number;
}

interface ProjectRow {
  id: number;
  name: string;
  created_at: string;
  archived_at: string | null;
  is_default: number;
}

const PROJECT_COLUMNS = "id, name, created_at, archived_at, is_default";

/** A project's name: lowercase letters, digits and hyphens, 1 to 32 characters. The schema checks the same. */
const PROJECT_NAME = /^[a-z0-9-]{1,32}$/;

export class ProjectNameError extends Error {
  constructor(name: string) {
    super(`"${name}" is not a valid project name: use 1 to 32 lowercase letters, digits and hyphens.`);
    this.name = "ProjectNameError";
  }
}

export class ProjectExistsError extends Error {
  constructor(name: string) {
    super(`A project named ${name} already exists.`);
    this.name = "ProjectExistsError";
  }
}

export class UnknownProjectError extends Error {
  constructor(name: string) {
    super(`There is no project named ${name}.`);
    this.name = "UnknownProjectError";
  }
}

export class ProjectArchivedError extends Error {
  constructor(name: string) {
    super(`Project ${name} is archived; restore it first (sameboard project restore ${name}).`);
    this.name = "ProjectArchivedError";
  }
}

export class ProjectAlreadyArchivedError extends Error {
  constructor(name: string) {
    super(`Project ${name} is already archived.`);
    this.name = "ProjectAlreadyArchivedError";
  }
}

export class ProjectNotArchivedError extends Error {
  constructor(name: string) {
    super(`Project ${name} is not archived.`);
    this.name = "ProjectNotArchivedError";
  }
}

export class DefaultProjectError extends Error {
  constructor(name: string, action: "archived" | "removed") {
    super(`${name} is the default project; it cannot be ${action}.`);
    this.name = "DefaultProjectError";
  }
}

export class ProjectHasOpenTasksError extends Error {
  constructor(name: string, open: number) {
    super(
      `Project ${name} has ${open} open task${open === 1 ? "" : "s"}; close them or move them to another project first.`,
    );
    this.name = "ProjectHasOpenTasksError";
  }
}

export class ProjectHasTasksError extends Error {
  constructor(name: string) {
    super(`Project ${name} has tasks, so it cannot be removed; archive it instead.`);
    this.name = "ProjectHasTasksError";
  }
}

export class ProjectHasDocsError extends Error {
  constructor(name: string) {
    super(`Project ${name} has docs, so it cannot be removed; remove them (sameboard doc remove) or archive it instead.`);
    this.name = "ProjectHasDocsError";
  }
}

export class TaskAlreadyInProjectError extends Error {
  constructor(taskId: number, name: string) {
    super(`Task ${taskId} is already in ${name}.`);
    this.name = "TaskAlreadyInProjectError";
  }
}

function checkProjectName(name: string): void {
  if (!PROJECT_NAME.test(name)) throw new ProjectNameError(name);
}

function projectNamed(db: DatabaseSync, name: string): ProjectRow {
  const row = db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE name = ?`).get(name) as
    | ProjectRow
    | undefined;
  if (row === undefined) throw new UnknownProjectError(name);
  return row;
}

function defaultProject(db: DatabaseSync): ProjectRow {
  return db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE is_default = 1`)
    .get() as unknown as ProjectRow;
}

function openTaskCount(db: DatabaseSync, projectId: number): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM tasks WHERE project_id = ? AND state NOT IN ('done','dropped')")
    .get(projectId) as { n: number };
  return Number(row.n);
}

function toProject(db: DatabaseSync, r: ProjectRow): Project {
  return {
    id: r.id,
    name: r.name,
    createdAt: r.created_at,
    archivedAt: r.archived_at,
    isDefault: r.is_default === 1,
    openTasks: openTaskCount(db, r.id),
  };
}

// Run `body` in a write transaction: all of it or none.
function inTransaction<T>(db: DatabaseSync, body: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = body();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// One project by name, archived or not.
export function getProject(db: DatabaseSync, name: string): Project {
  return toProject(db, projectNamed(db, name));
}

// Create an empty, active project. Names are unique, archived projects included.
export function addProject(db: DatabaseSync, name: string): Project {
  checkProjectName(name);
  return inTransaction(db, () => {
    if (db.prepare("SELECT 1 FROM projects WHERE name = ?").get(name) !== undefined) {
      throw new ProjectExistsError(name);
    }
    const row = db
      .prepare(`INSERT INTO projects (name) VALUES (?) RETURNING ${PROJECT_COLUMNS}`)
      .get(name) as unknown as ProjectRow;
    return toProject(db, row);
  });
}

// Active projects in the order they were created; with `all`, archived ones too.
export function listProjects(db: DatabaseSync, options: { all?: boolean } = {}): Project[] {
  const where = options.all ? "" : "WHERE archived_at IS NULL";
  const rows = db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects ${where} ORDER BY id ASC`)
    .all() as unknown as ProjectRow[];
  return rows.map((r) => toProject(db, r));
}

// Give a project a new name; its tasks, and the default mark, stay with it.
export function renameProject(db: DatabaseSync, name: string, newName: string): Project {
  checkProjectName(newName);
  return inTransaction(db, () => {
    const project = projectNamed(db, name);
    if (db.prepare("SELECT 1 FROM projects WHERE name = ?").get(newName) !== undefined) {
      throw new ProjectExistsError(newName);
    }
    const row = db
      .prepare(`UPDATE projects SET name = ? WHERE id = ? RETURNING ${PROJECT_COLUMNS}`)
      .get(newName, project.id) as unknown as ProjectRow;
    return toProject(db, row);
  });
}

// Hide a project from lists, keeping it and its tasks. Refused for the default
// project and while the project has open tasks.
export function archiveProject(db: DatabaseSync, name: string): Project {
  return inTransaction(db, () => {
    const project = projectNamed(db, name);
    if (project.is_default === 1) throw new DefaultProjectError(name, "archived");
    if (project.archived_at !== null) throw new ProjectAlreadyArchivedError(name);
    const open = openTaskCount(db, project.id);
    if (open > 0) throw new ProjectHasOpenTasksError(name, open);
    const row = db
      .prepare(
        `UPDATE projects SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? RETURNING ${PROJECT_COLUMNS}`,
      )
      .get(project.id) as unknown as ProjectRow;
    return toProject(db, row);
  });
}

// Make an archived project active again.
export function restoreProject(db: DatabaseSync, name: string): Project {
  return inTransaction(db, () => {
    const project = projectNamed(db, name);
    if (project.archived_at === null) throw new ProjectNotArchivedError(name);
    const row = db
      .prepare(`UPDATE projects SET archived_at = NULL WHERE id = ? RETURNING ${PROJECT_COLUMNS}`)
      .get(project.id) as unknown as ProjectRow;
    return toProject(db, row);
  });
}

// Delete a project that has never had a task of any state or a doc (or has none
// left after moves and removals). The default project is never removed.
export function removeProject(db: DatabaseSync, name: string): void {
  inTransaction(db, () => {
    const project = projectNamed(db, name);
    if (project.is_default === 1) throw new DefaultProjectError(name, "removed");
    if (db.prepare("SELECT 1 FROM tasks WHERE project_id = ? LIMIT 1").get(project.id) !== undefined) {
      throw new ProjectHasTasksError(name);
    }
    if (db.prepare("SELECT 1 FROM docs WHERE project_id = ? LIMIT 1").get(project.id) !== undefined) {
      throw new ProjectHasDocsError(name);
    }
    db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
  });
}

// Move a task, in any state (an agent may be running on it), to another active
// project. Only its project changes: number, branch, worktree, log, asks and
// pull requests stay. Returns the task as moved and the project it left.
export function moveTask(db: DatabaseSync, taskId: number, name: string): { task: Task; from: string } {
  return inTransaction(db, () => {
    const current = db.prepare(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`).get(taskId) as
      | TaskRow
      | undefined;
    if (current === undefined) throw new UnknownTaskError(taskId);
    const target = projectNamed(db, name);
    if (current.project === target.name) throw new TaskAlreadyInProjectError(taskId, target.name);
    if (target.archived_at !== null) throw new ProjectArchivedError(target.name);
    const row = db
      .prepare(`UPDATE tasks SET project_id = ? WHERE id = ? RETURNING ${COLUMNS}`)
      .get(target.id, taskId) as unknown as TaskRow;
    return { task: toTask(row), from: current.project };
  });
}

/** Who last wrote a doc. */
export type DocAuthor = "developer" | "agent";

/** A titled Markdown text of a project; a task doc also names its task. */
export interface Doc {
  id: number;
  title: string;
  body: string;
  /** The name of the doc's project (for a task doc, its task's). */
  project: string;
  /** The task it is attached to; null for a project doc. */
  taskId: number | null;
  /** The folder of a project doc; null when it has none (always for a task doc). */
  folder: string | null;
  writtenBy: DocAuthor;
  createdAt: string;
  updatedAt: string;
}

/** A doc's name as every surface shows it: `<folder>/<title>`, or the title alone. */
export function docName(doc: { title: string; folder: string | null }): string {
  return doc.folder === null ? doc.title : `${doc.folder}/${doc.title}`;
}

interface DocRow {
  id: number;
  title: string;
  body: string;
  project: string;
  task_id: number | null;
  folder: string | null;
  written_by: DocAuthor;
  created_at: string;
  updated_at: string;
}

// As COLUMNS for tasks: the project's name through a subquery, for SELECT and RETURNING.
const DOC_COLUMNS =
  "id, title, body, task_id, folder, written_by, created_at, updated_at, " +
  "(SELECT p.name FROM projects p WHERE p.id = project_id) AS project";

function toDoc(r: DocRow): Doc {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    project: r.project,
    taskId: r.task_id,
    folder: r.folder,
    writtenBy: r.written_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** The longest title a doc can have, in characters. */
export const MAX_DOC_TITLE = 200;
/** The longest body a doc can have, in characters. */
export const MAX_DOC_BODY = 200_000;

export class DocTitleError extends Error {
  constructor(problem: "empty" | "multiline" | "long") {
    super(
      problem === "empty"
        ? "A doc title is required."
        : problem === "multiline"
          ? "A doc title is one line; it cannot contain a line break."
          : `A doc title is at most ${MAX_DOC_TITLE} characters.`,
    );
    this.name = "DocTitleError";
  }
}

export class DocBodyError extends Error {
  constructor(length?: number) {
    super(
      length === undefined
        ? "The doc is empty. Write its text."
        : `The doc is ${length} characters long; a doc is at most ${MAX_DOC_BODY} characters. Shorten it or split it into several docs.`,
    );
    this.name = "DocBodyError";
  }
}

export class DocEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocEditError";
  }
}

export class DocTitleTakenError extends Error {
  constructor(title: string, place: string, existing: number) {
    super(`${place} already has a doc titled "${title}" (doc ${existing}).`);
    this.name = "DocTitleTakenError";
  }
}

export class UnknownDocError extends Error {
  constructor(id: number | string) {
    super(`Doc ${id} does not exist.`);
    this.name = "UnknownDocError";
  }
}

export class DocChangedError extends Error {
  constructor(id: number, writtenBy: DocAuthor) {
    super(
      `Doc ${id} changed since you opened it (last written by ${writtenBy === "agent" ? "an agent" : "you, elsewhere"}); ` +
        "your text was not saved.",
    );
    this.name = "DocChangedError";
  }
}

/** The longest folder name, in characters. */
export const MAX_DOC_FOLDER = 32;

export class DocFolderError extends Error {
  constructor(folder: string) {
    super(
      `"${folder}" is not a folder name: use 1 to ${MAX_DOC_FOLDER} lower case letters, digits and dashes.`,
    );
    this.name = "DocFolderError";
  }
}

export class DocOtherProjectError extends Error {
  constructor(doc: number, docProject: string, task: number, taskProject: string) {
    super(`Task ${task} is in project ${taskProject}; doc ${doc} is in project ${docProject}. A doc moves only within its project.`);
    this.name = "DocOtherProjectError";
  }
}

export class HandBackDocMoveError extends Error {
  constructor(doc: number, title: string, task: number) {
    super(
      `Doc ${doc}, "${title}", is what task ${task} hands back; it stays on the task until the task is closed (Done or Dropped).`,
    );
    this.name = "HandBackDocMoveError";
  }
}

export class TaskDocFolderError extends Error {
  constructor() {
    super("A task doc has no folder; folders are for a project's own docs.");
    this.name = "TaskDocFolderError";
  }
}

function checkFolder(folder: string): string {
  if (folder.length < 1 || folder.length > MAX_DOC_FOLDER || /[^a-z0-9-]/.test(folder)) {
    throw new DocFolderError(folder);
  }
  return folder;
}

/** A doc's title checked and trimmed: the docs' rule, also a custom type's doc title's (src/core/custom-types.ts). */
export function checkDocTitle(title: string): string {
  const t = title.trim();
  if (t === "") throw new DocTitleError("empty");
  if (/[\r\n]/.test(t)) throw new DocTitleError("multiline");
  if (t.length > MAX_DOC_TITLE) throw new DocTitleError("long");
  return t;
}

function checkBody(body: string): string {
  const b = body.trim();
  if (b === "") throw new DocBodyError();
  if (b.length > MAX_DOC_BODY) throw new DocBodyError(b.length);
  return b;
}

/** Where a doc goes: a project's own docs, or one task's. */
interface Place {
  projectId: number;
  projectName: string;
  taskId: number | null;
}

function placeName(place: Place): string {
  return place.taskId === null ? `Project ${place.projectName}` : `Task ${place.taskId}`;
}

// The place for a new doc: the task's, or the project's (default: the default
// project). A new doc is refused in an archived project.
function placeFor(db: DatabaseSync, target: { project?: string; task?: number }): Place {
  let place: Place;
  if (target.task !== undefined) {
    const row = db
      .prepare("SELECT t.project_id, p.name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?")
      .get(target.task) as { project_id: number; name: string } | undefined;
    if (row === undefined) throw new UnknownTaskError(target.task);
    place = { projectId: row.project_id, projectName: row.name, taskId: target.task };
  } else {
    const project = target.project === undefined ? defaultProject(db) : projectNamed(db, target.project);
    place = { projectId: project.id, projectName: project.name, taskId: null };
  }
  const archived = db.prepare("SELECT archived_at FROM projects WHERE id = ?").get(place.projectId) as {
    archived_at: string | null;
  };
  if (archived.archived_at !== null) throw new ProjectArchivedError(place.projectName);
  return place;
}

function docIdTitled(db: DatabaseSync, place: Place, title: string): number | undefined {
  const row = (
    place.taskId === null
      ? db.prepare("SELECT id FROM docs WHERE project_id = ? AND task_id IS NULL AND title = ?").get(place.projectId, title)
      : db.prepare("SELECT id FROM docs WHERE task_id = ? AND title = ?").get(place.taskId, title)
  ) as { id: number } | undefined;
  return row?.id;
}

function insertDoc(
  db: DatabaseSync,
  place: Place,
  title: string,
  body: string,
  author: DocAuthor,
  folder: string | null,
): Doc {
  const row = db
    .prepare(
      `INSERT INTO docs (project_id, task_id, title, body, written_by, folder) VALUES (?, ?, ?, ?, ?, ?)
       RETURNING ${DOC_COLUMNS}`,
    )
    .get(place.projectId, place.taskId, title, body, author, folder) as unknown as DocRow;
  return toDoc(row);
}

// A doc's new `updated_at` on every write: now, but always later than before, by at
// least a millisecond, so two writes in the same millisecond still differ and
// `updated_at` serves as the doc's version (editDoc's `since`).
const NEXT_DOC_UPDATE =
  "MAX(strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))";

// A folder of undefined keeps the doc's own.
function replaceBody(db: DatabaseSync, id: number, body: string, author: DocAuthor, folder?: string): Doc {
  const row = db
    .prepare(
      `UPDATE docs SET body = ?, written_by = ?, folder = COALESCE(?, folder), updated_at = ${NEXT_DOC_UPDATE}
       WHERE id = ? RETURNING ${DOC_COLUMNS}`,
    )
    .get(body, author, folder ?? null, id) as unknown as DocRow;
  return toDoc(row);
}

// The developer adds a doc to a task (`task`) or to a project's own docs
// (`project`; neither: the default project), a project doc in `folder` if given.
// A title already taken in that place is refused.
export function addDoc(
  db: DatabaseSync,
  target: { project?: string; task?: number },
  title: string,
  body: string,
  folder?: string,
): Doc {
  const t = checkDocTitle(title);
  const b = checkBody(body);
  const f = folder === undefined ? null : checkFolder(folder);
  if (f !== null && target.task !== undefined) throw new TaskDocFolderError();
  return inTransaction(db, () => {
    const place = placeFor(db, target);
    const existing = docIdTitled(db, place, t);
    if (existing !== undefined) throw new DocTitleTakenError(t, placeName(place), existing);
    return insertDoc(db, place, t, b, "developer", f);
  });
}

// An agent writes a doc on its own task (`scope` task) or among its task's
// project's own docs (`scope` project). The same title in that place replaces the
// doc's body; `replaced` says which happened. A project doc goes in `folder` if
// given; a replaced doc without one keeps its folder.
export function writeAgentDoc(
  db: DatabaseSync,
  taskId: number,
  scope: "task" | "project",
  title: string,
  body: string,
  folder?: string,
): { doc: Doc; replaced: boolean } {
  const t = checkDocTitle(title);
  const b = checkBody(body);
  const f = folder === undefined ? undefined : checkFolder(folder);
  if (f !== undefined && scope === "task") throw new TaskDocFolderError();
  return inTransaction(db, () => {
    const place = placeFor(db, { task: taskId });
    if (scope === "project") place.taskId = null;
    const existing = docIdTitled(db, place, t);
    if (existing !== undefined) return { doc: replaceBody(db, existing, b, "agent", f), replaced: true };
    return { doc: insertDoc(db, place, t, b, "agent", f ?? null), replaced: false };
  });
}

// An agent replaces one exact text of a doc of its own task (`scope` task) or of its
// project's own docs (`scope` project), as Claude Code's Edit tool does in a file.
// Nothing changes, and DocEditError says why, when the doc is not there, `oldText` is
// not found exactly once, the texts are the same, or the result is not a valid body.
export function editAgentDoc(
  db: DatabaseSync,
  taskId: number,
  scope: "task" | "project",
  title: string,
  oldText: string,
  newText: string,
): Doc {
  const t = checkDocTitle(title);
  if (oldText === "") throw new DocEditError("old_text is empty. Give the exact text to replace.");
  if (oldText === newText) throw new DocEditError("old_text and new_text are the same: nothing to change.");
  return inTransaction(db, () => {
    const place = placeFor(db, { task: taskId });
    if (scope === "project") place.taskId = null;
    const id = docIdTitled(db, place, t);
    if (id === undefined) {
      const other = db
        .prepare(
          "SELECT id FROM docs WHERE project_id = ? AND title = ? AND task_id IS NOT NULL AND task_id IS NOT ?",
        )
        .get(place.projectId, t, taskId) as { id: number } | undefined;
      const where = scope === "project" ? "among the project's docs" : "on this task";
      throw new DocEditError(
        other !== undefined && scope === "task"
          ? `Doc ${other.id}, "${t}", belongs to another task and cannot be changed; no doc of that title is on this task.`
          : `There is no doc titled "${t}" ${where}. Use doc_list to see the docs, or doc_write to write it.`,
      );
    }
    const doc = getDoc(db, id);
    const parts = doc.body.split(oldText);
    if (parts.length === 1) {
      throw new DocEditError(`old_text is not in doc ${id}, "${t}". Read it with doc_read and give the exact text.`);
    }
    if (parts.length > 2) {
      throw new DocEditError(
        `old_text is found ${parts.length - 1} times in doc ${id}, "${t}". Give more of the text around it so that it is found once.`,
      );
    }
    const body = checkBody(parts[0]! + newText + parts[1]!);
    return replaceBody(db, id, body, "agent");
  });
}

// One doc by number.
export function getDoc(db: DatabaseSync, id: number): Doc {
  const row = db.prepare(`SELECT ${DOC_COLUMNS} FROM docs WHERE id = ?`).get(id) as DocRow | undefined;
  if (row === undefined) throw new UnknownDocError(id);
  return toDoc(row);
}

// Docs of a task (`task`), or of a project, its own and its tasks' (`project`), or,
// with neither, of every active project. `folder` keeps only the project docs in
// that folder. Ordered by project, then its own docs grouped by folder (none
// first, then folders A to Z), then its tasks' docs; in the order made within each.
export function listDocs(
  db: DatabaseSync,
  options: { project?: string; task?: number; folder?: string } = {},
): Doc[] {
  if (options.folder !== undefined && options.task !== undefined) throw new TaskDocFolderError();
  const folder = options.folder === undefined ? undefined : checkFolder(options.folder);
  let where: string;
  let arg: number | undefined;
  if (options.task !== undefined) {
    if (db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(options.task) === undefined) {
      throw new UnknownTaskError(options.task);
    }
    where = "task_id = ?";
    arg = options.task;
  } else if (options.project !== undefined) {
    where = "project_id = ?";
    arg = projectNamed(db, options.project).id;
  } else {
    where = "project_id IN (SELECT id FROM projects WHERE archived_at IS NULL)";
  }
  const args: (number | string)[] = arg === undefined ? [] : [arg];
  if (folder !== undefined) {
    where = `(${where}) AND folder = ?`;
    args.push(folder);
  }
  const rows = db
    .prepare(`SELECT ${DOC_COLUMNS} FROM docs WHERE ${where} ORDER BY ${DOC_ORDER}`)
    .all(...args) as unknown as DocRow[];
  return rows.map(toDoc);
}

// Project, then its own docs (no folder first, then by folder), then its tasks'; by number within.
const DOC_ORDER = "project, task_id IS NOT NULL, folder IS NOT NULL, folder, id";

// What an agent can read: every doc of its task's project, its own task's, the
// project's own and other tasks' alike.
// `folder` keeps only the project docs in that folder.
export function listAgentDocs(db: DatabaseSync, taskId: number, folder?: string): Doc[] {
  const f = folder === undefined ? undefined : checkFolder(folder);
  const rows = db
    .prepare(
      `SELECT ${DOC_COLUMNS} FROM docs
       WHERE project_id = (SELECT project_id FROM tasks WHERE id = ?)
       ${f === undefined ? "" : "AND folder = ?"} ORDER BY ${DOC_ORDER}`,
    )
    .all(...(f === undefined ? [taskId] : [taskId, f])) as unknown as DocRow[];
  return rows.map(toDoc);
}

// One doc an agent can read. A doc of another project is refused as unknown, so
// its existence is not revealed.
export function readAgentDoc(db: DatabaseSync, taskId: number, id: number): Doc {
  const row = db
    .prepare(
      `SELECT ${DOC_COLUMNS} FROM docs
       WHERE id = ? AND project_id = (SELECT project_id FROM tasks WHERE id = ?)`,
    )
    .get(id, taskId) as DocRow | undefined;
  if (row === undefined) throw new UnknownDocError(id);
  return toDoc(row);
}

// The developer changes a doc's title, its body, its folder, its place, or any of them. A
// `folder` of undefined keeps the doc's, null takes it out of its folder; a task doc
// has none. A `task` of undefined keeps the doc where it is, null makes it a project
// doc (in no folder), a number moves it onto that task of the doc's project (a project
// doc losing its folder). A title already taken in the doc's (new) place is refused. The doc
// its task's type hands back stays on its task while the task is open (HandBackDocMoveError).
// With `since` (the `updatedAt` read when the doc
// was opened), a doc written by anyone in between is refused instead of overwritten.
export function editDoc(
  db: DatabaseSync,
  id: number,
  change: { title?: string; body?: string; folder?: string | null; task?: number | null; since?: string },
): Doc {
  const t = change.title === undefined ? undefined : checkDocTitle(change.title);
  const b = change.body === undefined ? undefined : checkBody(change.body);
  const f = change.folder === undefined || change.folder === null ? change.folder : checkFolder(change.folder);
  if (typeof f === "string" && typeof change.task === "number") throw new TaskDocFolderError();
  return inTransaction(db, () => {
    const current = db
      .prepare(
        `SELECT d.project_id, d.task_id, d.updated_at, d.written_by, p.name
         FROM docs d JOIN projects p ON p.id = d.project_id WHERE d.id = ?`,
      )
      .get(id) as
      | { project_id: number; task_id: number | null; updated_at: string; written_by: DocAuthor; name: string }
      | undefined;
    if (current === undefined) throw new UnknownDocError(id);
    if (change.since !== undefined && change.since !== current.updated_at) {
      throw new DocChangedError(id, current.written_by);
    }
    const taskId = change.task === undefined ? current.task_id : change.task;
    const moved = taskId !== current.task_id;
    if (typeof f === "string" && taskId !== null) throw new TaskDocFolderError();
    if (moved && taskId !== null) {
      const task = db.prepare("SELECT project_id FROM tasks WHERE id = ?").get(taskId) as { project_id: number } | undefined;
      if (task === undefined) throw new UnknownTaskError(taskId);
      if (task.project_id !== current.project_id) {
        const other = db.prepare("SELECT name FROM projects WHERE id = ?").get(task.project_id) as { name: string };
        throw new DocOtherProjectError(id, current.name, taskId, other.name);
      }
    }
    const oldTitle = (db.prepare("SELECT title FROM docs WHERE id = ?").get(id) as { title: string }).title;
    if (moved && current.task_id !== null) {
      const from = db.prepare("SELECT type, state FROM tasks WHERE id = ?").get(current.task_id) as { type: string; state: TaskState };
      const rules = typeRules(db, from.type);
      if (from.state !== "done" && from.state !== "dropped" && rules !== undefined && isHandBackDoc(rules.handsBack, oldTitle)) {
        throw new HandBackDocMoveError(id, oldTitle, current.task_id);
      }
    }
    if (t !== undefined || moved) {
      const place = { projectId: current.project_id, projectName: current.name, taskId };
      const title = t ?? oldTitle;
      const existing = docIdTitled(db, place, title);
      if (existing !== undefined && existing !== id) throw new DocTitleTakenError(title, placeName(place), existing);
    }
    // A doc moved onto a task loses its folder; one moved to the project comes in none.
    const folder = moved ? null : f;
    const row = db
      .prepare(
        `UPDATE docs SET title = COALESCE(?, title), body = COALESCE(?, body), written_by = 'developer',
                folder = CASE WHEN ? THEN ? ELSE folder END, task_id = ?, updated_at = ${NEXT_DOC_UPDATE}
         WHERE id = ? RETURNING ${DOC_COLUMNS}`,
      )
      .get(t ?? null, b ?? null, folder === undefined ? 0 : 1, folder ?? null, taskId, id) as unknown as DocRow;
    return toDoc(row);
  });
}

// Delete a doc for good: there is no history to keep.
export function removeDoc(db: DatabaseSync, id: number): Doc {
  return inTransaction(db, () => {
    const doc = getDoc(db, id);
    db.prepare("DELETE FROM docs WHERE id = ?").run(id);
    return doc;
  });
}

/**
 * The limits of the Claude subscription sameboard knows by name, in the order they are
 * shown, by Claude Code's key for each. `seven_day_overage_included` is given by Fable
 * runs alone, which is why it is read as Fable's weekly limit (task 216): Claude Code
 * documents none of these keys. A limit with another key is shown under that key.
 */
export const CLAUDE_LIMITS: readonly { key: string; name: string }[] = [
  { key: "five_hour", name: "5-hour" },
  { key: "seven_day", name: "Weekly" },
  { key: "seven_day_overage_included", name: "Fable weekly" },
];

/** One limit of the Claude subscription, as it is shown. */
export interface ClaudeLimit {
  /** Claude Code's key for it. */
  key: string;
  /** Its name: one of `CLAUDE_LIMITS`, else the key. */
  name: string;
  /** The share of it used, 0 to 1 (more when over); 0 once `reset`; null when no agent ever reported it. */
  used: number | null;
  /** When it starts again, as an ISO timestamp, as last seen; null when never seen. */
  resetsAt: string | null;
  /** When an agent last reported it, as an ISO timestamp; null when never. */
  seenAt: string | null;
  /** True when `resetsAt` has passed: it started again since it was last seen, and nothing is known of it since. */
  reset: boolean;
}

/**
 * Keep the limits one line of an agent's output gave (read by src/daemon/channel.ts):
 * each replaces what was known of that limit, the others are left as they are.
 */
export function recordClaudeUsage(
  db: DatabaseSync,
  limits: readonly { key: string; used: number; resetsAt: number; status: string }[],
  now: Date = new Date(),
): void {
  const write = db.prepare(
    `INSERT INTO claude_usage (key, used, resets_at, status, seen_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET used = excluded.used, resets_at = excluded.resets_at, status = excluded.status, seen_at = excluded.seen_at`,
  );
  for (const l of limits) {
    const resets = new Date(l.resetsAt * 1000);
    if (l.key === "" || !Number.isFinite(l.used) || l.used < 0 || Number.isNaN(resets.getTime())) continue;
    write.run(l.key, l.used, resets.toISOString(), l.status, now.toISOString());
  }
}

/**
 * The limits of the Claude subscription as the agents last reported them: the named
 * ones first, seen or not, then any other seen, by key. It only reads.
 */
export function claudeUsage(db: DatabaseSync, now: Date = new Date()): ClaudeLimit[] {
  const rows = db.prepare("SELECT key, used, resets_at, seen_at FROM claude_usage ORDER BY key").all() as unknown as {
    key: string;
    used: number;
    resets_at: string;
    seen_at: string;
  }[];
  const seen = new Map(rows.map((r) => [r.key, r]));
  const named = new Set(CLAUDE_LIMITS.map((l) => l.key));
  const all = [...CLAUDE_LIMITS, ...rows.filter((r) => !named.has(r.key)).map((r) => ({ key: r.key, name: r.key }))];
  return all.map(({ key, name }) => {
    const row = seen.get(key);
    if (row === undefined) return { key, name, used: null, resetsAt: null, seenAt: null, reset: false };
    const reset = new Date(row.resets_at).getTime() <= now.getTime();
    return { key, name, used: reset ? 0 : row.used, resetsAt: row.resets_at, seenAt: row.seen_at, reset };
  });
}

/** What one model of a session consumed so far, as Claude Code's result line gives it (read by src/daemon/channel.ts). */
export interface ModelUsageSeen {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
}

// Costs are compared and stored to the billionth of a dollar, so that a sum of floats
// never makes a share a hair over or under what it is.
const COST_STEP = 1e9;
const roundCost = (usd: number) => Math.round(usd * COST_STEP) / COST_STEP;

/**
 * Record what one turn of a task's agent consumed, from its result line: for each model,
 * the session's cumulative figures less the sum of the rows already recorded for that
 * session and model (m2 of the Brief of cost-tracking#119). A row is written for a model
 * whose tokens grew and none went down; a figure that went down (an older Claude Code
 * starting again from zero) writes nothing. Growth is judged on the token counts, never
 * on the cost, a float. So the same line recorded twice adds nothing, and nothing is kept
 * in memory. The turn's count of turns and duration go on its first row only. `now` is
 * the time the turn ended: the reading of the line, or a time read from a log. Returns
 * how many rows were written.
 */
export function recordTurnUsage(
  db: DatabaseSync,
  taskId: number,
  sessionId: string,
  usage: { models: readonly ModelUsageSeen[]; turns?: number; durationMs?: number },
  now: Date = new Date(),
): number {
  if (sessionId === "") return 0;
  return inTransaction(db, () => {
    const sums = db.prepare(
      `SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
              COALESCE(SUM(cache_read_tokens), 0) AS cacheRead, COALESCE(SUM(cache_write_tokens), 0) AS cacheWrite,
              COALESCE(SUM(cost_usd), 0) AS costUsd
       FROM runs WHERE session_id = ? AND model = ?`,
    );
    const write = db.prepare(
      `INSERT INTO runs (task_id, session_id, ended_at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, num_turns, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let written = 0;
    for (const m of usage.models) {
      if (m.model === "") continue;
      const before = sums.get(sessionId, m.model) as unknown as UsageTotals;
      const tokens = [m.input - before.input, m.output - before.output, m.cacheRead - before.cacheRead, m.cacheWrite - before.cacheWrite];
      if (!tokens.every((n) => Number.isSafeInteger(n) && n >= 0) || tokens.every((n) => n === 0)) continue;
      const cost = Number.isFinite(m.costUsd) ? Math.max(0, roundCost(m.costUsd - before.costUsd)) : 0;
      const first = written === 0;
      write.run(
        taskId,
        sessionId,
        now.toISOString(),
        m.model,
        ...(tokens as [number, number, number, number]),
        cost,
        first && usage.turns !== undefined ? usage.turns : null,
        first && usage.durationMs !== undefined ? usage.durationMs : null,
      );
      written++;
    }
    return written;
  });
}

/** What a task consumed, summed over the rows of all its sessions. */
export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
}

/** The sum of a task's rows in `runs`, over all its sessions; undefined when it has none. It only reads. */
export function taskUsage(db: DatabaseSync, taskId: number): UsageTotals | undefined {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
              COALESCE(SUM(cache_read_tokens), 0) AS cacheRead, COALESCE(SUM(cache_write_tokens), 0) AS cacheWrite,
              COALESCE(SUM(cost_usd), 0) AS costUsd
       FROM runs WHERE task_id = ?`,
    )
    .get(taskId) as unknown as { n: number } & UsageTotals;
  if (row.n === 0) return undefined;
  return { input: row.input, output: row.output, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite, costUsd: roundCost(row.costUsd) };
}

/** A cost estimate in the one wording used everywhere: `≈ $4.69`. */
export function costText(usd: number): string {
  return `≈ $${usd.toFixed(2)}`;
}

/** What a task consumed on each model, the costliest first, each with its estimate worded `≈ $1.20`. */
export function taskUsageByModel(db: DatabaseSync, taskId: number): { model: string; estimate: string }[] {
  const rows = db
    .prepare(`SELECT model, SUM(cost_usd) AS costUsd FROM runs WHERE task_id = ? GROUP BY model ORDER BY costUsd DESC, model`)
    .all(taskId) as unknown as { model: string; costUsd: number }[];
  return rows.map((r) => ({ model: r.model, estimate: costText(roundCost(r.costUsd)) }));
}

const TOKEN_UNITS: readonly [number, string][] = [
  [1e3, "k"],
  [1e6, "M"],
  [1e9, "B"],
];

// A count of tokens, short: as it is under a thousand, then in k, M or B, with one decimal
// under ten (1.2M) and whole above (38k); a count that rounds up to a thousand of a unit
// is said in the next one, so that 999,950 is 1M, never 1000k.
export function tokenCount(n: number): string {
  if (Math.round(n) < 1000) return String(Math.round(n));
  for (let i = 0; i < TOKEN_UNITS.length; i++) {
    const [size, unit] = TOKEN_UNITS[i]!;
    const scaled = n / size;
    const text = scaled < 9.95 ? scaled.toFixed(1).replace(/\.0$/, "") : String(Math.round(scaled));
    if (Number(text) >= 1000 && i < TOKEN_UNITS.length - 1) continue;
    return `${text}${unit}`;
  }
  return String(Math.round(n));
}

/** The tokens of a sum of rows: `38k out · 1.2M in · 11M cached`, "in" being input plus cache write and "cached" cache read. */
export function tokensText(t: UsageTotals): string {
  return `${tokenCount(t.output)} out · ${tokenCount(t.input + t.cacheWrite)} in · ${tokenCount(t.cacheRead)} cached`;
}

/**
 * What a task (or any sum of rows of `runs`) consumed, in the one wording used everywhere
 * (m4 of the Brief of cost-tracking#119): `≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached`.
 */
export function usageText(t: UsageTotals): string {
  return `${costText(t.costUsd)} at API prices · ${tokensText(t)}`;
}

/** The days `usageSummary` shows, today included (m5). */
export const USAGE_DAYS = 14;

/** What the recorded usage came to, as `GET /api/usage/totals` and `sameboard stats` show it; every sum of `runs` is made here. */
export interface UsageSummary {
  /** Whether no row is recorded at all. */
  empty: boolean;
  total: UsageTotals;
  /** Today's local day, `YYYY-MM-DD`, and what it came to. */
  today: { day: string; totals: UsageTotals; text: string };
  byProject: ({ project: string } & UsageTotals)[];
  /** The last `USAGE_DAYS` local days that have a row, the latest first. */
  byDay: ({ day: string } & UsageTotals)[];
  byModel: ({ model: string } & UsageTotals)[];
  /** Per type of task: the tasks with a row, the median and the total of a task's estimate. */
  byType: { type: string; tasks: number; medianUsd: number; totalUsd: number }[];
}

const localDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Sums of the table `runs`: the store (or one project's tasks), per project, per local day (last 14), per model
 * and per type. A task counts under its current project and type. It only reads.
 */
export function usageSummary(db: DatabaseSync, options: { now?: Date; project?: string } = {}): UsageSummary {
  const now = options.now ?? new Date();
  const projectId = options.project === undefined ? null : projectNamed(db, options.project).id;
  const from = "FROM runs r JOIN tasks t ON t.id = r.task_id JOIN projects p ON p.id = t.project_id WHERE (? IS NULL OR t.project_id = ?)";
  const args = [projectId, projectId];
  const sums = `COALESCE(SUM(r.input_tokens), 0) AS input, COALESCE(SUM(r.output_tokens), 0) AS output,
    COALESCE(SUM(r.cache_read_tokens), 0) AS cacheRead, COALESCE(SUM(r.cache_write_tokens), 0) AS cacheWrite,
    COALESCE(SUM(r.cost_usd), 0) AS costUsd`;
  const fix = <T extends UsageTotals>(r: T): T => ({ ...r, costUsd: roundCost(r.costUsd) });
  const grouped = <K extends string>(key: K, select: string) =>
    (
      db
        .prepare(`SELECT ${select} AS ${key}, ${sums} ${from} GROUP BY 1 ORDER BY SUM(r.cost_usd) DESC, 1`)
        .all(...args) as unknown as ({ [P in K]: string } & UsageTotals)[]
    ).map(fix);
  const total = fix(
    db.prepare(`SELECT COUNT(*) AS n, ${sums} ${from}`).get(...args) as unknown as { n: number } & UsageTotals,
  );
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (USAGE_DAYS - 1));
  const days = (
    db
      .prepare(
        `SELECT date(r.ended_at, 'localtime') AS day, ${sums} ${from} AND date(r.ended_at, 'localtime') >= ?
         GROUP BY 1 ORDER BY 1 DESC`,
      )
      .all(...args, localDay(first)) as unknown as ({ day: string } & UsageTotals)[]
  ).map(fix);
  const today = localDay(now);
  const zero: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
  const perTask = db
    .prepare(`SELECT COALESCE(t.type, 'untyped') AS type, SUM(r.cost_usd) AS costUsd ${from} GROUP BY r.task_id`)
    .all(...args) as unknown as { type: string; costUsd: number }[];
  const types = new Map<string, number[]>();
  for (const t of perTask) types.set(t.type, [...(types.get(t.type) ?? []), roundCost(t.costUsd)]);
  const todayTotals = days.find((d) => d.day === today) ?? zero;
  const { n, ...totals } = total;
  return {
    empty: n === 0,
    total: totals,
    today: { day: today, totals: todayTotals, text: usageText(todayTotals) },
    byProject: grouped("project", "p.name"),
    byDay: days,
    byModel: grouped("model", "r.model"),
    byType: [...types.entries()]
      .map(([type, costs]) => ({
        type,
        tasks: costs.length,
        medianUsd: roundCost(median(costs)),
        totalUsd: roundCost(costs.reduce((a, b) => a + b, 0)),
      }))
      .sort((a, b) => b.totalUsd - a.totalUsd || a.type.localeCompare(b.type)),
  };
}

// ---- A lead's figures: how long its slices' asks wait with it and with the developer (task 351) ----

/** The spread of some waits: how many, their median, 90th percentile (nearest rank), longest and total, in milliseconds. */
export interface WaitFigures {
  asks: number;
  medianMs: number;
  p90Ms: number;
  longestMs: number;
  totalMs: number;
}

/** The figures of some waits; null when there is none, so that nothing looks measured that was not. */
function waitFigures(waits: number[]): WaitFigures | null {
  if (waits.length === 0) return null;
  const sorted = [...waits].sort((a, b) => a - b);
  return {
    asks: sorted.length,
    medianMs: median(sorted),
    p90Ms: sorted[Math.ceil(0.9 * sorted.length) - 1]!,
    longestMs: sorted[sorted.length - 1]!,
    totalMs: sorted.reduce((a, b) => a + b, 0),
  };
}

/** A slice's rounds in one phase: its asks of that kind, how many its lead sent back and how many the developer corrected. */
export interface PhaseRounds {
  rounds: number;
  sentBack: number;
  corrected: number;
}

/** One human task's time, in milliseconds; `notStartedMs + doingMs` is at most `totalMs` (the rest is time put back to Ready, Backlog after a reopen or Done). */
export interface HumanTaskTimes {
  id: number;
  project: string;
  title: string;
  /** Creation to Done. */
  totalMs: number;
  /** Creation to the first start; the whole total when it was never started. */
  notStartedMs: number;
  /** The sum of its times in Doing: each from a start to the put back or the close. */
  doingMs: number;
}

/** What `sameboard stats --lead` shows: every figure is made by `leadStats`, and nowhere else. */
export interface LeadStats {
  lead: { id: number; project: string; title: string };
  /**
   * The lead's scoping (task 430): its own asks (kind `waiting` left out) before its first slice
   * was created, or all of them so far when it has none, from its start to that slice, or to now.
   */
  scoping: {
    /** Its own asks in that time. */
    asks: number;
    /** Of them, still unanswered. */
    open: number;
    /** From its start (else its creation) to its first slice's creation; null while it has none. */
    toFirstSliceMs: number | null;
    /** The part of that time, or of the time so far, during which one of its asks waited for an answer. */
    waitingMs: number;
  };
  /**
   * Over the decisions of the lead's own asks the developer answered (task 430): the option they
   * picked was the recommended one, another one, or none (their own words); null when none had decisions.
   */
  recommendations: { decisions: number; recommended: number; another: number; ownWords: number } | null;
  /** The tasks it created, triage left out. */
  slices: number;
  /** Its slices' asks, of every kind. */
  asks: number;
  /** From a slice's ask to the lead's answer or its passing on; null when the slices never asked. */
  withLead: {
    /** Every ask the lead dealt with; null when it dealt with none yet. */
    all: WaitFigures | null;
    /** The part of `all.totalMs` inside a hold that stops runs (`limit`, `turns`, `stop`). */
    heldMs: number;
    /** The same asks, each less its time under a hold; null with `all`. */
    withoutHolds: WaitFigures | null;
    /** Per local day of the ask, the oldest first, each with its time under a hold. */
    byDay: ({ day: string; heldMs: number } & WaitFigures)[];
    /** Asks still with the lead now: neither answered nor passed on, their slice in Attention. */
    open: number;
    /** Asks neither answered nor passed on whose slice left Attention without an answer (task 484): not open, no wait figure. */
    closed: number;
    /** Asks the developer or sameboard answered before the lead acted. */
    answeredElsewhere: number;
  } | null;
  /** From the lead's passing an ask on to the developer's answer; null when neither the lead nor sameboard passed one. */
  withDeveloper: {
    passed: number;
    /** The asks passed on that the developer answered; null when none yet. */
    answered: WaitFigures | null;
    /** The asks passed on not answered yet, their slice in Attention. */
    open: number;
    /** The asks passed on whose slice left Attention without an answer, such as approved and merged (task 484): not open, no wait figure. */
    closed: number;
    /** Passed on, then answered by sameboard itself (`isAutomatic`): not counted. */
    automatic: number;
    /** Per kind of ask, the developer's answers and those that were `APPROVED` alone (task 430); kinds with none left out. */
    byKind: { kind: Exclude<AskKind, "waiting">; answered: number; approved: number }[];
    /** The asks sameboard passed on, the lead having left them after two send-backs (decision 7 of the doc `Decision` of kaizen#434): in none of the figures above. */
    bySameboard: number;
  } | null;
  /** Per slice, the lowest number first. */
  bySlice: {
    id: number;
    project: string;
    title: string;
    state: TaskState;
    plan: PhaseRounds;
    handback: PhaseRounds;
    questions: number;
    /** Its estimate; null when it has no row in `runs`. */
    costUsd: number | null;
  }[];
  /** The lead's usage beside its slices'; null when neither has a row in `runs`. */
  cost: {
    lead: UsageTotals | null;
    slices: UsageTotals | null;
    leadShare: number;
    /** The lead's cost divided by its slices' asks (task 430); null when the lead has no row in `runs` or no slice asked. */
    perAskUsd: number | null;
  } | null;
}

/** A task asked for the figures of a lead that is not one. */
export class NotALeadError extends Error {
  constructor(task: Task) {
    super(`${task.project}#${task.id} is not a lead task: only a lead has slices to measure.`);
    this.name = "NotALeadError";
  }
}

/**
 * The figures of lead `leadId` and its slices (the tasks it created, not filed as triage), over
 * their whole life. An ask is with the lead from its creation to the lead's answer (`answered_by`)
 * or its passing on (`passed_at`); the part of it inside a hold that stops runs (kinds `limit`,
 * `turns`, `stop`, to the earlier of `until` and `lifted_at`) is told apart. A passed ask is with the
 * developer from its passing to their answer; one sameboard answered (`isAutomatic`) is not counted. A
 * slice's round is one ask of a kind; the lead sent it back when it answered it and the slice asked
 * again in that phase; since task 430 the lead's answer records its verdict, read instead when it is
 * there. The developer corrected it when they answered with anything but `APPROVED`. It only reads.
 */
export function leadStats(
  db: DatabaseSync,
  leadId: number,
  options: { isAutomatic?: (answer: string) => boolean; now?: Date } = {},
): LeadStats {
  const isAutomatic = options.isAutomatic ?? (() => false);
  const now = (options.now ?? new Date()).getTime();
  const lead = getTask(db, leadId);
  if (!isLead(lead.type)) throw new NotALeadError(lead);
  const slices = db
    .prepare(
      `SELECT t.id, t.title, t.description, t.state, t.created_at, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.created_by = ? AND t.triage = 0 ORDER BY t.id`,
    )
    .all(leadId) as unknown as { id: number; title: string | null; description: string; state: TaskState; project: string; created_at: string }[];
  const asks = db
    .prepare(
      `SELECT q.task_id, s.state AS task_state, COALESCE(q.ask_kind, 'question') AS kind, q.created_at, q.passed_at, q.passed_by_sameboard,
              d.created_at AS answered_at, d.answered_by, d.body AS answer, d.verdict
       FROM messages q JOIN tasks s ON s.id = q.task_id LEFT JOIN messages d ON d.answers = q.id
       WHERE s.created_by = ? AND s.triage = 0 AND q.kind = 'question' AND COALESCE(q.ask_kind, 'question') <> 'waiting'
       ORDER BY q.id`,
    )
    .all(leadId) as unknown as {
    task_id: number;
    task_state: TaskState;
    kind: Exclude<AskKind, "waiting">;
    created_at: string;
    passed_at: string | null;
    passed_by_sameboard: number;
    answered_at: string | null;
    answered_by: number | null;
    answer: string | null;
    verdict: Verdict | null;
  }[];
  const holds = (
    db
      .prepare(`SELECT since, until, lifted_at FROM holds WHERE kind IN ('limit', 'turns', 'stop')`)
      .all() as unknown as { since: string; until: string; lifted_at: string | null }[]
  ).map((h): [number, number] => [Date.parse(h.since), Math.min(Date.parse(h.until), h.lifted_at === null ? Infinity : Date.parse(h.lifted_at))]);
  const heldIn = (span: [number, number]): number => span[1] - span[0] - coveredMs(without([span], holds));

  const dealt: { day: string; ms: number; held: number }[] = [];
  let open = 0;
  let closed = 0;
  let answeredElsewhere = 0;
  const developerWaits: number[] = [];
  let passed = 0;
  let passedOpen = 0;
  let passedClosed = 0;
  let automatic = 0;
  let bySameboard = 0;
  const passedByKind = new Map<Exclude<AskKind, "waiting">, { answered: number; approved: number }>();
  for (const q of asks) {
    // An unanswered ask is open only while its slice waits in Attention, as `listOpenAsks` says (task 484).
    const waiting = q.task_state === "attention";
    const asked = Date.parse(q.created_at);
    const leadEnd = q.passed_at ?? (q.answered_by === leadId ? q.answered_at : null);
    if (leadEnd !== null) {
      const span: [number, number] = [asked, Math.max(asked, Date.parse(leadEnd))];
      dealt.push({ day: localDay(new Date(asked)), ms: span[1] - span[0], held: heldIn(span) });
    } else if (q.answered_at === null) {
      if (waiting) open++;
      else closed++;
    } else answeredElsewhere++;
    // Passed on by sameboard, its lead having left it (task 499): apart, so that the figures below measure the lead's passes alone.
    if (q.passed_by_sameboard === 1) bySameboard++;
    else if (q.passed_at !== null) {
      passed++;
      if (q.answered_at === null) {
        if (waiting) passedOpen++;
        else passedClosed++;
      } else if (q.answer !== null && isAutomatic(q.answer)) automatic++;
      else {
        developerWaits.push(Math.max(0, Date.parse(q.answered_at) - Date.parse(q.passed_at)));
        const of = passedByKind.get(q.kind) ?? { answered: 0, approved: 0 };
        of.answered++;
        if (q.answer?.trim() === APPROVED) of.approved++;
        passedByKind.set(q.kind, of);
      }
    }
  }
  const days = [...new Set(dealt.map((d) => d.day))].sort();

  const corrected = (q: (typeof asks)[number]): boolean =>
    q.answered_by === null && q.answer !== null && !isAutomatic(q.answer) && q.answer.trim() !== APPROVED;
  const rounds = (sliceId: number, kind: "plan" | "handback"): PhaseRounds => {
    const of = asks.filter((q) => q.task_id === sliceId && q.kind === kind);
    return {
      rounds: of.length,
      // The lead's verdict where its answer recorded one; before task 430, a lead's answer followed by another round.
      sentBack: of.filter((q, i) => q.answered_by === leadId && (q.verdict === null ? i < of.length - 1 : q.verdict === "sent_back")).length,
      corrected: of.filter(corrected).length,
    };
  };

  const sliceIds = slices.map((s) => s.id);
  const sliceCosts = new Map(
    (
      db
        .prepare(`SELECT r.task_id, SUM(r.cost_usd) AS costUsd FROM runs r JOIN tasks t ON t.id = r.task_id WHERE t.created_by = ? AND t.triage = 0 GROUP BY r.task_id`)
        .all(leadId) as unknown as { task_id: number; costUsd: number }[]
    ).map((r) => [r.task_id, roundCost(r.costUsd)]),
  );
  const slicesRow = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(r.input_tokens), 0) AS input, COALESCE(SUM(r.output_tokens), 0) AS output,
              COALESCE(SUM(r.cache_read_tokens), 0) AS cacheRead, COALESCE(SUM(r.cache_write_tokens), 0) AS cacheWrite,
              COALESCE(SUM(r.cost_usd), 0) AS costUsd
       FROM runs r JOIN tasks t ON t.id = r.task_id WHERE t.created_by = ? AND t.triage = 0`,
    )
    .get(leadId) as unknown as { n: number } & UsageTotals;
  const leadUsage = taskUsage(db, leadId) ?? null;
  const { n: sliceRows, ...sliceSums } = slicesRow;
  const slicesUsage = sliceRows === 0 ? null : { ...sliceSums, costUsd: roundCost(sliceSums.costUsd) };
  const both = (leadUsage?.costUsd ?? 0) + (slicesUsage?.costUsd ?? 0);

  // The lead's own asks: its scoping, and the decisions the developer answered.
  const ownAsks = db
    .prepare(
      `SELECT q.created_at, q.decisions, d.created_at AS answered_at, d.body AS answer
       FROM messages q LEFT JOIN messages d ON d.answers = q.id
       WHERE q.task_id = ? AND q.kind = 'question' AND COALESCE(q.ask_kind, 'question') <> 'waiting' ORDER BY q.id`,
    )
    .all(leadId) as unknown as { created_at: string; decisions: string | null; answered_at: string | null; answer: string | null }[];
  const firstSlice = slices.length === 0 ? null : Math.min(...slices.map((s) => Date.parse(s.created_at)));
  const { started_at: startedAt } = db.prepare(`SELECT started_at FROM tasks WHERE id = ?`).get(leadId) as { started_at: string | null };
  const scopingStart = Date.parse(startedAt ?? lead.createdAt);
  const scopingEnd = firstSlice ?? now;
  const scopingAsks = ownAsks.filter((q) => Date.parse(q.created_at) < scopingEnd);
  const scopingWaits = scopingAsks.map((q): [number, number] => [
    Math.max(scopingStart, Date.parse(q.created_at)),
    Math.min(scopingEnd, q.answered_at === null ? now : Date.parse(q.answered_at)),
  ]);
  const picks = { decisions: 0, recommended: 0, another: 0, ownWords: 0 };
  for (const q of ownAsks) {
    const decisions = toDecisions(q.decisions);
    if (decisions.length === 0 || q.answer === null || isAutomatic(q.answer)) continue;
    readPicks(decisions, q.answer).forEach((pick, i) => {
      picks.decisions++;
      if (pick === null) picks.ownWords++;
      else if (pick === decisions[i]!.recommended) picks.recommended++;
      else picks.another++;
    });
  }

  return {
    lead: { id: lead.id, project: lead.project, title: taskName(lead) },
    scoping: {
      asks: scopingAsks.length,
      open: scopingAsks.filter((q) => q.answered_at === null).length,
      toFirstSliceMs: firstSlice === null ? null : Math.max(0, firstSlice - scopingStart),
      waitingMs: coveredMs(scopingWaits),
    },
    recommendations: picks.decisions === 0 ? null : picks,
    slices: sliceIds.length,
    asks: asks.length,
    withLead:
      asks.length === 0
        ? null
        : {
            all: waitFigures(dealt.map((d) => d.ms)),
            heldMs: dealt.reduce((a, d) => a + d.held, 0),
            withoutHolds: waitFigures(dealt.map((d) => d.ms - d.held)),
            byDay: days.map((day) => {
              const of = dealt.filter((d) => d.day === day);
              return { day, heldMs: of.reduce((a, d) => a + d.held, 0), ...waitFigures(of.map((d) => d.ms))! };
            }),
            open,
            closed,
            answeredElsewhere,
          },
    withDeveloper:
      passed === 0 && bySameboard === 0
        ? null
        : {
            passed,
            answered: waitFigures(developerWaits),
            open: passedOpen,
            closed: passedClosed,
            automatic,
            byKind: (["plan", "handback", "question"] as const).flatMap((kind) => {
              const of = passedByKind.get(kind);
              return of === undefined ? [] : [{ kind, ...of }];
            }),
            bySameboard,
          },
    bySlice: slices.map((s) => ({
      id: s.id,
      project: s.project,
      title: taskName(s),
      state: s.state,
      plan: rounds(s.id, "plan"),
      handback: rounds(s.id, "handback"),
      questions: asks.filter((q) => q.task_id === s.id && q.kind === "question").length,
      costUsd: sliceCosts.get(s.id) ?? null,
    })),
    cost:
      leadUsage === null && slicesUsage === null
        ? null
        : {
            lead: leadUsage,
            slices: slicesUsage,
            leadShare: both === 0 ? 0 : (leadUsage?.costUsd ?? 0) / both,
            perAskUsd: leadUsage === null || asks.length === 0 ? null : roundCost(leadUsage.costUsd / asks.length),
          },
  };
}

// ---- Holds on a limit of the Claude subscription (decision 5 of the Brief of cost-tracking#119, task 277) ----

/**
 * What a hold is: `limit`, every start held on a limit reached (task 277); the three levels of a
 * window's thresholds (task 278, task 345): `threshold`, tasks never started held; `turns`, every
 * start held, agents at work finishing their turn; `stop`, every start held and every agent at
 * work stopped at once.
 */
export type HoldKind = "limit" | "threshold" | "turns" | "stop";

/** A hold on a limit of the Claude subscription: a row of the table `holds`. */
export interface Hold {
  id: number;
  /** A limit reached, holding every start, or a level of a window's thresholds passed (`HoldKind`). */
  kind: HoldKind;
  /** Claude Code's key for the limit (`five_hour`, …), or `unknown` when the run's lines named none. */
  key: string;
  /** Its name: one of `CLAUDE_LIMITS`, else the key. */
  name: string;
  /** When it began, as an ISO timestamp. */
  since: string;
  /** When it ends by itself, the limit's reset time, as an ISO timestamp. */
  until: string;
  /** When the developer was told of it (its notification), or null. */
  toldAt: string | null;
  /** When the developer lifted it by hand, or null. */
  liftedAt: string | null;
}

/** The key a hold is recorded under when no line of the run named its limit. */
export const UNKNOWN_LIMIT = "unknown";

/** How long a hold lasts when no reset time can be read, from sameboard's own records or the run's lines (m6). */
export const HOLD_FALLBACK_MS = 60 * 60 * 1000;

/** The name a limit is shown under: one of `CLAUDE_LIMITS`, `Claude usage` for an unknown one, else its key. */
export function limitName(key: string): string {
  if (key === UNKNOWN_LIMIT) return "Claude usage";
  return CLAUDE_LIMITS.find((l) => l.key === key)?.name ?? key;
}

type HoldRow = { id: number; kind: HoldKind; limit_key: string; since: string; until: string; told_at: string | null; lifted_at: string | null };
const HOLD_COLUMNS = "id, kind, limit_key, since, until, told_at, lifted_at";
const toHold = (r: HoldRow): Hold => ({
  id: r.id,
  kind: r.kind,
  key: r.limit_key,
  name: limitName(r.limit_key),
  since: r.since,
  until: r.until,
  toldAt: r.told_at,
  liftedAt: r.lifted_at,
});

/** Every hold acting at `now` (not lifted, its `until` ahead), of either kind, the one ending last first. */
export function activeHolds(db: DatabaseSync, now: Date = new Date()): Hold[] {
  const rows = db
    .prepare(`SELECT ${HOLD_COLUMNS} FROM holds WHERE lifted_at IS NULL AND until > ? ORDER BY until DESC, id DESC`)
    .all(now.toISOString()) as unknown as HoldRow[];
  return rows.map(toHold);
}

/**
 * The hold of every start acting at `now`, or undefined: while there is one the daemon starts
 * and resumes no task. A limit's first (the one ending last when several limits are held), else
 * a `stop` level's, else a `turns` level's (`recordLevelHolds`). It rests on the hold's own reset
 * time, never on what `claude_usage` says of the limit now.
 */
export function activeHold(db: DatabaseSync, now: Date = new Date()): Hold | undefined {
  const holds = activeHolds(db, now);
  return holds.find((h) => h.kind === "limit") ?? holds.find((h) => h.kind === "stop") ?? holds.find((h) => h.kind === "turns");
}

/** The `stop` level's hold acting at `now`, or undefined: while there is one the daemon stops every agent at work (task 345). */
export function stopHold(db: DatabaseSync, now: Date = new Date()): Hold | undefined {
  return activeHolds(db, now).find((h) => h.kind === "stop");
}

/**
 * The threshold hold acting at `now`, the one ending last when several windows are held, or
 * undefined: while there is one the daemon starts no task never started (decision 6 of the
 * Brief of cost-tracking#119, task 278). It is written by `recordThresholdHolds`.
 */
export function thresholdHold(db: DatabaseSync, now: Date = new Date()): Hold | undefined {
  return activeHolds(db, now).find((h) => h.kind === "threshold");
}

/** The hold a place that says one shows: the one of every start (`activeHold`), else a threshold's. */
export function shownHold(db: DatabaseSync, now: Date = new Date()): Hold | undefined {
  return activeHold(db, now) ?? thresholdHold(db, now);
}

/**
 * The windows a threshold holds and the setting that gives each its thresholds (decisions 6 and
 * 7): the 5-hour window by `usage.hold-at`, the weekly ones by `usage.hold-at-weekly`. Each
 * setting holds three numbers, one per level (`HOLD_LEVEL_NAMES`, task 345): level 1 is this
 * kind, `threshold`; levels 2 and 3 are `HOLD_LEVELS`.
 */
export const HOLD_THRESHOLDS: readonly { key: string; setting: string }[] = [
  { key: "five_hour", setting: "usage.hold-at" },
  { key: "seven_day", setting: "usage.hold-at-weekly" },
  { key: "seven_day_overage_included", setting: "usage.hold-at-weekly" },
];

/** The levels 2 and 3 of the windows' thresholds (task 345), the strongest first, on the windows of `HOLD_THRESHOLDS`. Level 1 is `threshold`. */
export const HOLD_LEVELS: readonly ("stop" | "turns")[] = ["stop", "turns"];

// Which number of a window's setting gives each level's threshold.
const LEVEL_INDEX: Record<"threshold" | "turns" | "stop", number> = { threshold: 0, turns: 1, stop: 2 };

// The kinds of hold that leave a level with nothing to add on a window: those stronger than it.
const STRONGER: Record<"threshold" | "turns" | "stop", string> = {
  stop: "'limit'",
  turns: "'limit', 'stop'",
  threshold: "'limit', 'stop', 'turns'",
};

/** A window's share as a whole percent, rounded down so that it never reads under a threshold it reached. */
export function sharePercent(used: number): number {
  return Math.floor(used * 100 + 1e-9);
}

/** The share of a hold's window `claude_usage` gives now, as a whole percent (0 once its reset passed), or undefined when never seen. */
export function holdShare(db: DatabaseSync, hold: Hold, now: Date = new Date()): number | undefined {
  const used = claudeUsage(db, now).find((l) => l.key === hold.key)?.used;
  return used === undefined || used === null ? undefined : sharePercent(used);
}

/**
 * Hold tasks never started on each window whose share in `claude_usage` is at or over its
 * threshold, read live from the settings, while its reset time is ahead (decisions 6 and 7):
 * one hold per window, until its reset time, joined by later polls and extended when the
 * reset moved later. A threshold of 100 never holds: the limit itself is task 277's hold. No
 * hold is made for a window that a limit hold acts on (everything is held already) or that
 * is in `waiting`, the windows an agent still at work reported rejected (its run's end holds it
 * on the limit, or the next poll after it on the threshold), nor for one
 * whose hold was lifted by hand before its reset (m7: a lift lasts until the window's reset;
 * a lifted hold's `until` is that reset). An acting threshold hold whose window is no longer
 * over its threshold (the setting was raised) ends at `now`. Returns the acting threshold
 * holds, each with whether it is new (to be told once).
 */
// Whether a window's share in `claude_usage` is at or over its threshold, read live, with its
// reset ahead of `at`; a threshold of 100 is never passed before a rejection.
function windowOver(
  db: DatabaseSync,
  key: string,
  setting: string,
  at: string,
  kind: "threshold" | "turns" | "stop" = "threshold",
): { over: boolean; seen?: { used: number; resets_at: string } } {
  const threshold = (settingValue(db, setting, { level: "user" }).value as number[])[LEVEL_INDEX[kind]]!;
  const seen = db.prepare("SELECT used, resets_at FROM claude_usage WHERE key = ?").get(key) as { used: number; resets_at: string } | undefined;
  return { over: threshold < 100 && seen !== undefined && seen.resets_at > at && sharePercent(seen.used) >= threshold, seen };
}

/**
 * Whether one of the windows in `waiting` (reported rejected by an agent still at work, which
 * `recordThresholdHolds` leaves to that run's end) is at or over its threshold with its reset
 * ahead: the daemon then starts no task never started either, with no row and nothing told,
 * until the run's end records the limit's hold or the next poll the threshold's.
 */
export function waitingOverThreshold(db: DatabaseSync, waiting: ReadonlySet<string>, now: Date = new Date()): boolean {
  const at = now.toISOString();
  return HOLD_THRESHOLDS.some(({ key, setting }) => waiting.has(key) && windowOver(db, key, setting, at).over && !passedOver(db, "threshold", key, at));
}

// Whether a window is left alone by a level of its thresholds: a stronger hold acting on it (a
// limit's, or a stronger level's), or a hold of it lifted before its reset (m7); a limit hold
// under `unknown`, whose window is not known, counts for every window.
function passedOver(db: DatabaseSync, kind: "threshold" | "turns" | "stop", key: string, at: string): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM holds WHERE limit_key IN (?, ?) AND until > ? AND (lifted_at IS NOT NULL OR kind IN (${STRONGER[kind]})) LIMIT 1`)
      .get(key, UNKNOWN_LIMIT, at) !== undefined
  );
}

export function recordThresholdHolds(
  db: DatabaseSync,
  now: Date = new Date(),
  waiting: ReadonlySet<string> = new Set(),
): { hold: Hold; created: boolean }[] {
  return recordWindowHolds(db, "threshold", HOLD_THRESHOLDS, now, waiting);
}

/**
 * The levels 2 and 3 of the windows' thresholds (`HOLD_LEVELS`, task 345): while a window's share
 * in `claude_usage` is at or over that level's number of its setting, read live, every start is held until its
 * reset, answers and retries included; at `stop` the daemon also stops every agent at work. The
 * same rules as `recordThresholdHolds` (one hold per window and level, joined, extended, ended when
 * the setting is raised; none at 100, none under a stronger hold or after a lift before the reset),
 * except that a window an agent at work reported rejected is held all the same: these holds act on
 * resumes too, which a threshold's leaves to that run's end. Recorded strongest first, and called
 * before `recordThresholdHolds`, so a window gets only its strongest new hold. Returns the acting
 * holds of both levels, each with whether it is new (to be told once).
 */
export function recordLevelHolds(db: DatabaseSync, now: Date = new Date()): { hold: Hold; created: boolean }[] {
  return HOLD_LEVELS.flatMap((kind) => recordWindowHolds(db, kind, HOLD_THRESHOLDS, now, new Set()));
}

function recordWindowHolds(
  db: DatabaseSync,
  kind: "threshold" | "turns" | "stop",
  windows: readonly { key: string; setting: string }[],
  now: Date,
  waiting: ReadonlySet<string>,
): { hold: Hold; created: boolean }[] {
  return inTransaction(db, () => {
    const at = now.toISOString();
    const out: { hold: Hold; created: boolean }[] = [];
    for (const { key, setting } of windows) {
      const { over, seen } = windowOver(db, key, setting, at, kind);
      const acting = db
        .prepare(`SELECT ${HOLD_COLUMNS} FROM holds WHERE kind = ? AND limit_key = ? AND lifted_at IS NULL AND until > ? ORDER BY until DESC, id DESC LIMIT 1`)
        .get(kind, key, at) as unknown as HoldRow | undefined;
      if (!over || seen === undefined) {
        if (acting !== undefined) db.prepare("UPDATE holds SET until = ? WHERE id = ?").run(at, acting.id);
        continue;
      }
      if (acting !== undefined) {
        if (seen.resets_at > acting.until) {
          db.prepare("UPDATE holds SET until = ? WHERE id = ?").run(seen.resets_at, acting.id);
          acting.until = seen.resets_at;
        }
        out.push({ hold: toHold(acting), created: false });
        continue;
      }
      // A window an agent still at work reported rejected waits for that run's end, which
      // records the limit's hold when the run ends on it (`recordHold`): one hold, told once.
      if (waiting.has(key)) continue;
      // A stronger hold acting on the window holds as much already; a hold lifted before the
      // window's reset leaves it alone until then (m7). A limit hold under `unknown`, whose
      // window is not known, counts for every window.
      if (passedOver(db, kind, key, at)) continue;
      const row = db
        .prepare(`INSERT INTO holds (kind, limit_key, since, until) VALUES (?, ?, ?, ?) RETURNING ${HOLD_COLUMNS}`)
        .get(kind, key, at, seen.resets_at) as unknown as HoldRow;
      out.push({ hold: toHold(row), created: true });
    }
    return out;
  });
}

/**
 * Hold every start on a limit a run ended on (criterion 1 and m6 of S5): `reached` is what
 * the run's lines said, the limit's key and its reset time in seconds since 1970, each when
 * read. A reset time not ahead of `now` is unreadable. One acting hold per limit: a later run
 * ending on the same limit joins it, never adding a row, and extends it when its reset time
 * is later; with no reset time it keeps the hold's. A new hold's reset time, when none is read,
 * is the latest reset time ahead that `claude_usage` gives for a rejected limit, else an hour
 * from now. Returns the hold, and whether it is new (to be told once).
 */
export function recordHold(
  db: DatabaseSync,
  reached: { key?: string; resetsAt?: number },
  now: Date = new Date(),
): { hold: Hold; created: boolean } {
  return inTransaction(db, () => {
    const at = now.toISOString();
    const given = reached.resetsAt === undefined ? undefined : new Date(reached.resetsAt * 1000);
    const read = given !== undefined && !Number.isNaN(given.getTime()) && given.getTime() > now.getTime() ? given.toISOString() : undefined;
    const rejected = db
      .prepare("SELECT key, resets_at FROM claude_usage WHERE status = 'rejected' AND resets_at > ? ORDER BY resets_at DESC LIMIT 1")
      .get(at) as { key: string; resets_at: string } | undefined;
    const key = reached.key ?? rejected?.key ?? UNKNOWN_LIMIT;
    const acting = db
      .prepare(`SELECT ${HOLD_COLUMNS} FROM holds WHERE kind = 'limit' AND limit_key = ? AND lifted_at IS NULL AND until > ? ORDER BY until DESC, id DESC LIMIT 1`)
      .get(key, at) as unknown as HoldRow | undefined;
    if (acting !== undefined) {
      if (read !== undefined && read > acting.until) {
        db.prepare("UPDATE holds SET until = ? WHERE id = ?").run(read, acting.id);
        acting.until = read;
      }
      return { hold: toHold(acting), created: false };
    }
    const until = read ?? rejected?.resets_at ?? new Date(now.getTime() + HOLD_FALLBACK_MS).toISOString();
    const row = db
      .prepare(`INSERT INTO holds (limit_key, since, until) VALUES (?, ?, ?) RETURNING ${HOLD_COLUMNS}`)
      .get(key, at, until) as unknown as HoldRow;
    return { hold: toHold(row), created: true };
  });
}

/** Record that the developer was told of a hold (its one notification). */
export function markHoldTold(db: DatabaseSync, id: number, now: Date = new Date()): void {
  db.prepare("UPDATE holds SET told_at = COALESCE(told_at, ?) WHERE id = ?").run(now.toISOString(), id);
}

/**
 * Lift by hand every hold acting at `now`, of either kind (m7): each ends there, until a new
 * rejection holds again; a threshold does not hold that window again before its reset
 * (`recordThresholdHolds`). Returns the holds lifted, none when nothing was held.
 */
export function liftHold(db: DatabaseSync, now: Date = new Date()): Hold[] {
  return inTransaction(db, () => {
    const at = now.toISOString();
    const rows = db
      .prepare(`UPDATE holds SET lifted_at = ? WHERE lifted_at IS NULL AND until > ? RETURNING ${HOLD_COLUMNS}`)
      .all(at, at) as unknown as HoldRow[];
    return rows.map(toHold).sort((a, b) => b.until.localeCompare(a.until));
  });
}

/**
 * How the line sameboard writes in a task's conversation when its run ended on a limit begins;
 * the rest (the limit, the reset time) is `heldLine` in src/daemon/messages.ts. It is also
 * how such a line is recognised (`heldResumes`).
 */
export const HELD_LINE_START = "Held: ";

/**
 * How the line sameboard writes in the conversation of a task whose agent the `stop` level stopped
 * begins (`stoppedLine` in src/daemon/messages.ts); it begins with HELD_LINE_START too, and is
 * recognised first (`heldResumes`).
 */
export const STOP_HELD_LINE_START = `${HELD_LINE_START}stopped at `;

/** How the line sameboard writes when an agent stopped without asking while every start is held begins (`noAskHeldLine` in src/daemon/messages.ts). */
export const NO_ASK_HELD_LINE_START = "The agent stopped without asking while sameboard holds every start";

/** How that line began before the rename to sameboard: a task held then is still recognised (`heldResumes`). */
export const OLD_NO_ASK_HELD_LINE_START = "The agent stopped without asking while attn holds every start";

/** Why a task was put back to Ready by a hold, for its next run's prompt. */
export type HeldResume = "limit" | "no-ask" | "stop";

/**
 * Put a Doing task back to Ready on its session, its run having ended on a limit (`limit`)
 * or without asking while a hold acts (`no-ask`), with sameboard's line in its conversation
 * (`line`, starting with HELD_LINE_START or NO_ASK_HELD_LINE_START). Written after the state,
 * so that the line is not older than the task's `state_since`: that is how the next claim
 * knows it was held (`heldResumes`). Returns whether anything changed: a task that asked or
 * was paused is no longer Doing and stays as it is.
 */
export function holdTask(db: DatabaseSync, id: number, line: string, options: { forgetSession?: boolean } = {}): boolean {
  // With `forgetSession` the session id is cleared, for a first start whose agent never took its prompt.
  const session = options.forgetSession ? ", session_id = NULL" : "";
  return inTransaction(db, () => {
    const r = db
      .prepare(`UPDATE tasks SET ${setState("'ready'")}, failure_reason = NULL${session} WHERE id = ? AND state = 'doing'`)
      .run(id);
    if (Number(r.changes) === 0) return false;
    db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'system', ?)").run(id, line);
    return true;
  });
}

/**
 * The Ready tasks put back to Ready by a hold and not started since, each with why: a line of
 * `holdTask`'s written since the task last changed state. A task interrupted later, or started
 * and stopped, has changed state since and is no longer one.
 */
export function heldResumes(db: DatabaseSync): Map<number, HeldResume> {
  const rows = db
    .prepare(
      `SELECT m.task_id, m.body FROM messages m JOIN tasks t ON t.id = m.task_id
       WHERE t.state = 'ready' AND m.kind = 'system' AND m.created_at >= t.state_since
         AND (substr(m.body, 1, length(?)) = ? OR substr(m.body, 1, length(?)) = ? OR substr(m.body, 1, length(?)) = ?)
       ORDER BY m.id ASC`,
    )
    .all(HELD_LINE_START, HELD_LINE_START, NO_ASK_HELD_LINE_START, NO_ASK_HELD_LINE_START, OLD_NO_ASK_HELD_LINE_START, OLD_NO_ASK_HELD_LINE_START) as { task_id: number; body: string }[];
  return new Map(
    rows.map((r) => [r.task_id, r.body.startsWith(STOP_HELD_LINE_START) ? "stop" : r.body.startsWith(HELD_LINE_START) ? "limit" : "no-ask"]),
  );
}
