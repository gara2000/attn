import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  listDependencies,
  MAX_TASK_TITLE,
  TaskTitleError,
  taskName,
  flowStats,
  listOpenTriage,
  readTriage,
  NoteLimitError,
  MAX_NOTES_PER_LEAD,
  MAX_NOTES_PER_TASK,
  MAX_NOTE,
  addNote,
  AskAlreadyOpenError,
  BackupFailedError,
  taskSituation,
  tellTask,
  markHandedOver,
  TaskIsClosedError,
  EmptyMessageError,
  listConversation,
  findAskId,
  askLabel,
  EmptyModelError,
  UnknownAskError,
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  countOpenTasks,
  EmptyQuestionError,
  TaskAlreadyClosedError,
  TaskDoingError,
  UnknownTaskError,
  listOpenAsks,
  openAskFor,
  TaskNotDoingError,
  createTask,
  failTask,
  interruptDoingTasks,
  interruptTask,
  listPaused,
  pauseRequested,
  pauseTask,
  requestPause,
  markDelivered,
  listTasks,
  listTaskDirs,
  openDatabase,
  recordWorktree,
  clearBranch,
  clearWorktree,
  closedTasksWithWorktree,
  readyTask,
  retryTask,
  renewSession,
  undeliveredContext,
  TaskNotInBacklogError,
  getTask,
  taskTitle,
  listAsksForTask,
  TaskNotFailedError,
  WorkingDirectoryError,
  listPullRequests,
  nudgeForFailedChecks,
  linkPullRequest,
  sendBackForConflict,
  ciNudgeLimit,
  repositoryOfPullRequest,
  setSetting,
  openPullRequestsOfOpenTasks,
  PullRequestUrlError,
  recordPullRequestStatus,
  registerPullRequest,
  TaskClosedError,
  tasksClosableByMerge,
  addProject,
  archiveProject,
  DefaultProjectError,
  getProject,
  listProjects,
  editTask,
  editTaskForAgent,
  readyTaskForAgent,
  closeTaskForAgent,
  OwnTaskError,
  readTaskForAgent,
  listTasksForAgent,
  NothingToEditError,
  TaskNotInProjectError,
  moveTask,
  ProjectAlreadyArchivedError,
  ProjectArchivedError,
  ProjectExistsError,
  ProjectHasOpenTasksError,
  ProjectHasTasksError,
  ProjectNameError,
  ProjectNotArchivedError,
  removeProject,
  renameProject,
  restoreProject,
  TaskAlreadyInProjectError,
  UnknownProjectError,
  addDoc,
  DocBodyError,
  DocChangedError,
  DocTitleError,
  DocTitleTakenError,
  DocFolderError,
  docName,
  TaskDocFolderError,
  editDoc,
  DocOtherProjectError,
  HandBackDocMoveError,
  getDoc,
  listAgentDocs,
  listDocs,
  MAX_DOC_BODY,
  ProjectHasDocsError,
  readAgentDoc,
  removeDoc,
  UnknownDocError,
  writeAgentDoc,
  countTasksCreatedBy,
  createTaskForAgent,
  fileTriageTask,
  EmptyDescriptionError,
  TaskLimitError,
  type AskKind,
  UnknownAskKindError,
  composeAnswer,
  AskNotWaitingError,
  type Decision,
  DecisionsError,
  PicksError,
} from "../src/core/index.js";
import { addCustomType } from "../src/core/custom-types.js";
import { RUN_HOME } from "./run-home.js";
import { answerQuestion, askRows, ASKS_TABLE, BACK_TO_ASKS, BEFORE_PAUSE, BEFORE_TITLE, BEFORE_URGENT, TWO_DECISIONS } from "./asks.js";

let home: string;
/** The default of `agents.tasks-per-task`. */
const DEFAULT_TASKS_PER_TASK = 20;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-test-"));
  // Marked as a git repository (a look at the file system is all the core makes), so
  // its tasks can be features, which open pull requests.
  mkdirSync(join(home, ".git"));
  process.env.SAMEBOARD_HOME = home;
});
afterEach(() => {
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const version = (db: ReturnType<typeof openDatabase>) =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

// Every task row with its project and creator columns left out, for comparing with
// a database from before projects (step 11), whose rows all land in the default
// project, id 1, record no creator (step 13), entered their state when they
// were created, for all the upgrade knows (step 14), are not triage (step 16), and
// have no first start recorded (step 20), no pause asked for (step 24), and a type
// given by step 34 (builder for a task on a branch, investigator otherwise), and no
// repository (step 37), no permission level (step 38), and no conversation size nor
// limit told (step 39), the limits of the Claude subscription (step 40), the attachments (step 41), Medium priority (step 42), never reopened (step 48).
const tasksWithoutProject = (db: ReturnType<typeof openDatabase>) => {
  const withPullRequest = new Set((db.prepare("SELECT task_id FROM pull_requests").all() as { task_id: number }[]).map((r) => r.task_id));
  return (db.prepare("SELECT * FROM tasks ORDER BY id").all() as Record<string, unknown>[]).map(
    ({ project_id, created_by, state_since, triage, started_at, pause_requested_at, type, title, repository, permissions, conversation_tokens, limit_told_at, priority, reopened_at, ...rest }) => {
      expect(priority).toBe(3);
      expect(reopened_at).toBeNull();
      expect(repository).toBeNull();
      expect(permissions).toBeNull();
      expect(conversation_tokens).toBeNull();
      expect(limit_told_at).toBeNull();
      expect(title).toBeNull();
      expect(type).toBe(rest.branch !== null || withPullRequest.has(rest.id as number) ? "builder" : "investigator");
      expect(pause_requested_at).toBeNull();
      expect(project_id).toBe(1);
      expect(started_at).toBeNull();
      expect(triage).toBe(0);
      expect(state_since).toBe(rest.created_at);
      expect(created_by).toBeNull();
      return rest;
    },
  );
};

describe("core", () => {
  it("creates the tables and sets user_version on a new database", () => {
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks'").get()).toBeTruthy();
    db.close();
  });

  it("does not re-apply steps when opened twice", () => {
    openDatabase().close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    db.close();
  });

  it("stores a ready task and returns it, trimmed", () => {
    const db = openDatabase();
    const task = createTask(db, "  fix the login bug  ", home, "builder");
    expect(task).toMatchObject({ id: 1, description: "fix the login bug", state: "ready" });
    expect(task.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    db.close();
  });

  it.each(["", "   ", "\n\t"])("refuses a blank description %j and stores nothing", (d) => {
    const db = openDatabase();
    expect(() => createTask(db, d, home, "builder")).toThrow(/description is required/);
    expect(listTasks(db)).toEqual([]);
    db.close();
  });

  it("stores the task's model as given, trimmed; a task without one has none", () => {
    const db = openDatabase();
    expect(createTask(db, "a", home, "builder", " claude-opus-4-1 ").model).toBe("claude-opus-4-1");
    expect(createTask(db, "b", home, "builder").model).toBeNull();
    expect(listTasks(db).map((t) => t.model)).toEqual(["claude-opus-4-1", null]);
    db.close();
  });

  it.each(["", "   ", "\n\t"])("refuses a blank model %j and stores nothing", (m) => {
    const db = openDatabase();
    expect(() => createTask(db, "a", home, "builder", m)).toThrow(EmptyModelError);
    expect(listTasks(db)).toEqual([]);
    db.close();
  });

  it("applies step 8 to a step-7 database: old tasks have no model", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'ready',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      session_id TEXT,
      failure_reason TEXT,
      dir TEXT,
      worktree TEXT,
      branch TEXT
    )`);
    old.exec(ASKS_TABLE);
    old.exec("INSERT INTO tasks (description) VALUES ('old task'); PRAGMA user_version = 7");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(listTasks(db)).toMatchObject([{ id: 1, description: "old task", model: null }]);
    db.close();
  });

  it("counts open tasks by state in a fixed order, backlog first, leaving out empty and closed states", () => {
    const db = openDatabase();
    expect(countOpenTasks(db)).toEqual([]);
    for (const d of ["a", "b", "c", "d", "e"]) createTask(db, d, home, "builder");
    db.exec("UPDATE tasks SET state = 'failed' WHERE id = 1; UPDATE tasks SET state = 'attention' WHERE id IN (2, 3)");
    db.exec("UPDATE tasks SET state = 'dropped' WHERE id = 4");
    createTask(db, "f", home, "builder", undefined, "backlog");
    expect(countOpenTasks(db)).toEqual([
      { state: "backlog", count: 1 },
      { state: "ready", count: 1 },
      { state: "attention", count: 2 },
      { state: "failed", count: 1 },
    ]);
    db.close();
  });

  it("stores the task's directory as an absolute path", () => {
    const db = openDatabase();
    expect(createTask(db, "x", home, "builder").dir).toBe(home);
    expect(createTask(db, "y", relative(process.cwd(), home), "builder").dir).toBe(home);
    expect(listTasks(db).map((t) => t.dir)).toEqual([home, home]);
    db.close();
  });

  it.each([
    ["a missing path", () => join(home, "nowhere"), /nowhere does not exist/],
    ["a file", () => (writeFileSync(join(home, "f"), ""), join(home, "f")), /f is not a directory/],
  ])("refuses %s as the directory and stores nothing", (_, path, message) => {
    const db = openDatabase();
    expect(() => createTask(db, "x", path(), "builder")).toThrow(WorkingDirectoryError);
    expect(() => createTask(db, "x", path(), "builder")).toThrow(message);
    expect(listTasks(db)).toEqual([]);
    db.close();
  });

  it("applies step 6 to a step-5 database: old tasks have no directory", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'ready',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      session_id TEXT,
      failure_reason TEXT
    )`);
    old.exec(ASKS_TABLE);
    old.exec("INSERT INTO tasks (description) VALUES ('old task'); PRAGMA user_version = 5");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(listTasks(db)).toMatchObject([
      { id: 1, description: "old task", dir: null, worktree: null, branch: null },
    ]);
    db.close();
  });

  it("records a task's worktree and branch, and clears the worktree but keeps the branch", () => {
    const db = openDatabase();
    const task = createTask(db, "x", home, "builder");
    expect(task).toMatchObject({ worktree: null, branch: null });
    recordWorktree(db, task.id, "/w/task-1", "switch/task-1");
    expect(listTasks(db)[0]).toMatchObject({ worktree: "/w/task-1", branch: "switch/task-1" });
    clearWorktree(db, task.id);
    expect(listTasks(db)[0]).toMatchObject({ worktree: null, branch: "switch/task-1" });
    clearBranch(db, task.id);
    expect(listTasks(db)[0]).toMatchObject({ worktree: null, branch: null });
    db.close();
  });

  it("lists only closed tasks that still have a worktree", () => {
    const db = openDatabase();
    for (const d of ["open", "done", "dropped", "done, removed", "done, none"]) createTask(db, d, home, "builder");
    for (const id of [1, 2, 3, 4]) recordWorktree(db, id, `/w/task-${id}`, `switch/task-${id}`);
    closeTask(db, 2, "done");
    closeTask(db, 3, "dropped");
    closeTask(db, 4, "done");
    closeTask(db, 5, "done");
    clearWorktree(db, 4);
    expect(closedTasksWithWorktree(db).map((t) => t.id)).toEqual([2, 3]);
    db.close();
  });

  it("lists tasks oldest first", () => {
    const db = openDatabase();
    createTask(db, "first", home, "builder");
    createTask(db, "second", home, "builder");
    expect(listTasks(db).map((t) => t.description)).toEqual(["first", "second"]);
    db.close();
  });

  it("lets a second connection see the first one's task", () => {
    const a = openDatabase();
    const b = openDatabase();
    createTask(a, "shared", home, "builder");
    expect(listTasks(b).map((t) => t.description)).toEqual(["shared"]);
    a.close();
    b.close();
  });

  it("applies step 2 to a step-1 database and keeps its rows", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("INSERT INTO tasks (description) VALUES ('old task')");
    old.exec("PRAGMA user_version = 1");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(listTasks(db)).toMatchObject([
      { id: 1, description: "old task", state: "ready", sessionId: null, failureReason: null },
    ]);
    db.close();
  });

  it("claims the oldest ready task, sets doing and a session id", () => {
    const db = openDatabase();
    createTask(db, "first", home, "builder");
    createTask(db, "second", home, "builder");
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: 1, state: "doing" });
    expect(claimed.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(listTasks(db)[0]).toMatchObject({ state: "doing", sessionId: claimed.sessionId });
    expect(claimNextReadyTask(db)).toMatchObject({ id: 2 });
    db.close();
  });

  it("returns undefined when nothing is ready", () => {
    const db = openDatabase();
    expect(claimNextReadyTask(db)).toBeUndefined();
    createTask(db, "x", home, "builder");
    claimNextReadyTask(db);
    expect(claimNextReadyTask(db)).toBeUndefined();
    db.close();
  });

  it("fails a doing task with a reason, and refuses one that is not doing", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    expect(failTask(db, 1, "nope")).toBe(false);
    claimNextReadyTask(db);
    expect(failTask(db, 1, "boom")).toBe(true);
    expect(listTasks(db)[0]).toMatchObject({ state: "failed", failureReason: "boom" });
    expect(failTask(db, 1, "again")).toBe(false);
    expect(listTasks(db)[0]!.failureReason).toBe("boom");
    db.close();
  });

  it("puts only doing tasks back to ready in interruptDoingTasks, sessions kept", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    createTask(db, "b", home, "builder");
    const session = claimNextReadyTask(db)!.sessionId;
    expect(interruptDoingTasks(db)).toBe(1);
    expect(listTasks(db).map((t) => [t.state, t.sessionId])).toEqual([
      ["ready", session],
      ["ready", null],
    ]);
    expect(interruptDoingTasks(db)).toBe(0);
    // The interrupted task is claimed again as a retry of its session.
    expect(claimNextReadyTask(db)).toMatchObject({ id: 1, retry: true, sessionId: session });
    db.close();
  });

  it("interrupts one doing task, optionally forgetting its session", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    claimNextReadyTask(db);
    expect(interruptTask(db, 1, { forgetSession: true })).toBe(true);
    expect(listTasks(db)[0]).toMatchObject({ state: "ready", sessionId: null });
    expect(interruptTask(db, 1)).toBe(false);
    claimNextReadyTask(db);
    failTask(db, 1, "boom");
    expect(interruptTask(db, 1)).toBe(false);
    expect(listTasks(db)[0]!.state).toBe("failed");
    db.close();
  });
});

describe("asks", () => {
  const asksRows = (db: DatabaseSync) => askRows(db);
  const doingTask = (db: DatabaseSync, description = "x") => {
    createTask(db, description, home, "builder");
    return claimNextReadyTask(db)!.id;
  };

  it("applies step 3 to a step-2 database and keeps its rows", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("ALTER TABLE tasks ADD COLUMN session_id TEXT");
    old.exec("ALTER TABLE tasks ADD COLUMN failure_reason TEXT");
    old.exec("INSERT INTO tasks (description, state, failure_reason) VALUES ('old', 'failed', 'boom')");
    old.exec("PRAGMA user_version = 2");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(listTasks(db)).toMatchObject([{ id: 1, description: "old", failureReason: "boom" }]);
    expect(asksRows(db)).toEqual([]);
    db.close();
  });

  it("stores the ask and sets the task to attention together", () => {
    const db = openDatabase();
    const id = doingTask(db);
    const ask = askDeveloper(db, id, "  apples or pears?\n  ");
    expect(ask).toMatchObject({ id: 1, taskId: id, question: "apples or pears?" });
    expect(ask.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(listTasks(db)[0]!.state).toBe("attention");
    expect(openAskFor(db, id)).toEqual(ask);
    db.close();
  });

  it.each(["", "   ", "\n"])("refuses an empty question %j, stores nothing, keeps doing", (q) => {
    const db = openDatabase();
    const id = doingTask(db);
    expect(() => askDeveloper(db, id, q)).toThrow(EmptyQuestionError);
    expect(asksRows(db)).toEqual([]);
    expect(listTasks(db)[0]!.state).toBe("doing");
    db.close();
  });

  it("refuses a task that is not doing, stores nothing, changes nothing", () => {
    const db = openDatabase();
    createTask(db, "ready one", home, "builder");
    expect(() => askDeveloper(db, 1, "q")).toThrow(TaskNotDoingError);
    expect(() => askDeveloper(db, 99, "q")).toThrow(TaskNotDoingError);
    expect(asksRows(db)).toEqual([]);
    expect(listTasks(db)[0]!.state).toBe("ready");
    db.close();
  });

  it("refuses a second ask while one is open, storing nothing more", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "first");
    expect(() => askDeveloper(db, id, "second")).toThrow(AskAlreadyOpenError);
    // Even with the task put back in doing, the open ask still stands in the way.
    db.exec("UPDATE tasks SET state = 'doing'");
    expect(() => askDeveloper(db, id, "second")).toThrow(AskAlreadyOpenError);
    expect(asksRows(db)).toHaveLength(1);
    expect(listTasks(db)[0]!.state).toBe("doing");
    db.close();
  });

  it("has a schema that rejects a second open question inserted directly", () => {
    const db = openDatabase();
    const id = doingTask(db);
    const other = doingTask(db, "other");
    const q = (task: number, body: string) =>
      db.prepare("INSERT INTO messages (task_id, kind, body) VALUES (?, 'question', ?)").run(task, body);
    q(id, "a");
    expect(() => q(id, "b")).toThrow(/at most one open question/);
    q(other, "of another task"); // one open question per task, not in all
    db.prepare("INSERT INTO messages (task_id, kind, body, answers) VALUES (?, 'developer', 'done', 1)").run(id);
    q(id, "c");
    expect(asksRows(db).map((a) => [a.task_id, a.question, a.answer])).toEqual([
      [id, "a", "done"],
      [other, "of another task", null],
      [id, "c", null],
    ]);
    db.close();
  });

  it("lists only open asks, oldest first, with their task", () => {
    const db = openDatabase();
    const a = doingTask(db, "task a");
    askDeveloper(db, a, "qa");
    const b = doingTask(db, "task b");
    askDeveloper(db, b, "qb");
    const c = doingTask(db, "task c");
    askDeveloper(db, c, "qc");
    db.prepare("INSERT INTO messages (task_id, kind, body, answers) VALUES (?, 'developer', 'x', 2)").run(b);
    expect(listOpenAsks(db)).toMatchObject([
      { id: 1, taskId: a, question: "qa", taskDescription: "task a" },
      { id: 3, taskId: c, seq: 1, question: "qc", taskDescription: "task c" },
    ]);
    db.close();
  });

  it("leaves a task in attention when its process exits: failTask refuses it", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "q");
    expect(failTask(db, id, "exited without asking")).toBe(false);
    expect(listTasks(db)[0]).toMatchObject({ state: "attention", failureReason: null });
    expect(interruptDoingTasks(db)).toBe(0);
    expect(interruptTask(db, id)).toBe(false);
    expect(listTasks(db)[0]!.state).toBe("attention");
    db.close();
  });
});

describe("answers", () => {
  const asksRows = (db: DatabaseSync) => askRows(db);
  const stateOf = (db: DatabaseSync, id: number) => listTasks(db).find((t) => t.id === id)!;
  // A task that has asked: Attention with one open ask. Returns the task and ask ids.
  const askedTask = (db: DatabaseSync, description = "x", question = "q?") => {
    createTask(db, description, home, "builder");
    const task = claimNextReadyTask(db)!;
    return { taskId: task.id, askId: askDeveloper(db, task.id, question).id };
  };

  it("applies step 4 to a step-3 database and keeps its rows", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("ALTER TABLE tasks ADD COLUMN session_id TEXT");
    old.exec("ALTER TABLE tasks ADD COLUMN failure_reason TEXT");
    old.exec(`CREATE TABLE asks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      question TEXT NOT NULL CHECK (length(trim(question)) > 0),
      answer TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      answered_at TEXT
    )`);
    old.exec("CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL");
    old.exec("INSERT INTO tasks (description, state, session_id) VALUES ('old', 'attention', 's-1')");
    old.exec("INSERT INTO asks (task_id, question) VALUES (1, 'old question')");
    old.exec("PRAGMA user_version = 3");
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(listTasks(db)).toMatchObject([{ id: 1, description: "old", state: "attention", sessionId: "s-1" }]);
    expect(asksRows(db)).toMatchObject([
      { id: 1, task_id: 1, question: "old question", answer: null, delivered_at: null },
    ]);
    expect(listOpenAsks(db)).toHaveLength(1);
    db.close();
  });

  it("tells a task waiting on a question: the trimmed text is its answer, the task Ready, together", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db, "x", "apples or pears?");
    const told = tellTask(db, taskId, "  pears \n");
    expect(told).toMatchObject({ outcome: "answered", label: `${taskId}-1`, task: { id: taskId, state: "ready" } });
    expect(stateOf(db, taskId).state).toBe("ready");
    expect(asksRows(db)).toMatchObject([{ id: askId, answer: "pears", delivered_at: null }]);
    expect(listOpenAsks(db)).toEqual([]);
    db.close();
  });

  it("refuses an unknown task and changes nothing", () => {
    const db = openDatabase();
    askedTask(db);
    const before = { tasks: listTasks(db), messages: listConversation(db, 1) };
    expect(() => tellTask(db, 99, "pears")).toThrow(UnknownTaskError);
    expect({ tasks: listTasks(db), messages: listConversation(db, 1) }).toEqual(before);
    db.close();
  });

  it.each(["", "   ", "\n\t"])("refuses an empty message %j and changes nothing", (text) => {
    const db = openDatabase();
    const { taskId } = askedTask(db);
    const before = { tasks: listTasks(db), messages: listConversation(db, taskId) };
    expect(() => tellTask(db, taskId, text)).toThrow(EmptyMessageError);
    expect({ tasks: listTasks(db), messages: listConversation(db, taskId) }).toEqual(before);
    db.close();
  });

  it.each(["done", "dropped"] as const)("refuses a %s task, saying it is closed, and changes nothing", (outcome) => {
    const db = openDatabase();
    const { taskId } = askedTask(db);
    closeTask(db, taskId, outcome);
    const before = { tasks: listTasks(db, { all: true }), messages: listConversation(db, taskId) };
    expect(() => tellTask(db, taskId, "too late")).toThrow(TaskIsClosedError);
    expect(() => tellTask(db, taskId, "too late")).toThrow(`default#${taskId} is closed.`);
    expect({ tasks: listTasks(db, { all: true }), messages: listConversation(db, taskId) }).toEqual(before);
    db.close();
  });

  it("keeps a message to a working task as context, the state unchanged", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    const { id } = claimNextReadyTask(db)!;
    expect(tellTask(db, id, " also this ")).toMatchObject({ outcome: "kept", running: true, task: { state: "doing" } });
    expect(stateOf(db, id).state).toBe("doing");
    expect(listConversation(db, id)).toMatchObject([{ kind: "developer", body: "also this", answers: null, deliveredAt: null }]);
    db.close();
  });

  it("names each task's situation, the one its next message is decided by", () => {
    const db = openDatabase();
    const situation = (id: number) => taskSituation(db, getTask(db, id));
    const backlog = createTask(db, "b", home, "builder", undefined, "backlog").id;
    expect(situation(backlog)).toBe("notRunning");
    const { taskId } = askedTask(db);
    expect(situation(taskId)).toBe("question");
    expect(tellTask(db, taskId, "tea").outcome).toBe("answered");
    expect(situation(taskId)).toBe("notRunning");
    claimNextReadyTask(db);
    expect(situation(taskId)).toBe("working");
    requestPause(db, taskId);
    expect(situation(taskId)).toBe("pausing");
    // Being paused, a message is context the agent at work will not take: it waits for the next run.
    expect(tellTask(db, taskId, "meanwhile")).toMatchObject({ outcome: "kept", running: true });
    pauseTask(db, taskId);
    expect(situation(taskId)).toBe("paused");
    expect(tellTask(db, taskId, "go on").outcome).toBe("resumed");
    claimNextReadyTask(db);
    failTask(db, taskId, "boom");
    expect(situation(taskId)).toBe("notRunning");
    closeTask(db, taskId, "dropped");
    expect(situation(taskId)).toBe("closed");
    db.close();
  });

  it("marks a message urgent only when asked to and only for a working task", () => {
    const db = openDatabase();
    const { taskId } = askedTask(db);
    expect(tellTask(db, taskId, "tea", { now: true })).toMatchObject({ outcome: "answered" });
    expect(tellTask(db, taskId, "ready", { now: true })).toMatchObject({ outcome: "kept", running: false, urgent: false });
    claimNextReadyTask(db);
    expect(tellTask(db, taskId, "plain")).toMatchObject({ running: true, urgent: false });
    expect(tellTask(db, taskId, "now", { now: true })).toMatchObject({ running: true, urgent: true, task: { state: "doing" } });
    failTask(db, taskId, "boom");
    expect(tellTask(db, taskId, "failed", { now: true })).toMatchObject({ running: false, urgent: false });
    const backlog = createTask(db, "b", home, "builder", undefined, "backlog").id;
    expect(tellTask(db, backlog, "later", { now: true })).toMatchObject({ running: false, urgent: false });
    closeTask(db, taskId, "done");
    expect(() => tellTask(db, taskId, "x", { now: true })).toThrow(TaskIsClosedError);
    expect(undeliveredContext(db, taskId).map((m) => [m.body, m.urgent])).toEqual([
      ["ready", false],
      ["plain", false],
      ["now", true],
      ["failed", false],
    ]);
    expect(listConversation(db, taskId).filter((m) => m.urgent).map((m) => m.body)).toEqual(["now"]);
    db.close();
  });

  it("keeps the urgent mark fixed, and gives it only to a developer's context message", () => {
    const db = openDatabase();
    const { taskId } = askedTask(db);
    tellTask(db, taskId, "tea");
    expect(() => db.exec("UPDATE messages SET urgent = 1 WHERE kind = 'developer'")).toThrow();
    expect(() => db.exec(`INSERT INTO messages (task_id, kind, body, urgent) VALUES (${taskId}, 'note', 'n', 1)`)).toThrow(/CHECK/);
    db.close();
  });

  it("upgrades a database from just before, its messages plain (step 23)", () => {
    let db = openDatabase();
    const { taskId } = askedTask(db);
    tellTask(db, taskId, "tea");
    tellTask(db, taskId, "with milk");
    db.exec(BEFORE_URGENT);
    const before = db.prepare("SELECT * FROM messages ORDER BY id").all();
    db.close();
    db = openDatabase();
    expect(version(db)).toBe(57);
    expect(db.prepare("SELECT * FROM messages ORDER BY id").all()).toEqual(before.map((r) => ({ ...r, urgent: 0, resumes: 0, seen_by: null, passed_at: null, recommendation: null, answered_by: null, verdict: null, sent_back: 0, passed_by_sameboard: 0 })));
    expect(() => db.exec("UPDATE messages SET urgent = 1 WHERE answers IS NULL AND kind = 'developer'")).toThrow(/keeps its task/);
    db.close();
  });

  describe("pause", () => {
    const requested = (db: ReturnType<typeof openDatabase>, id: number) =>
      (db.prepare("SELECT pause_requested_at AS at FROM tasks WHERE id = ?").get(id) as { at: string | null }).at;
    const working = (db: ReturnType<typeof openDatabase>) => {
      createTask(db, "x", home, "builder");
      return claimNextReadyTask(db)!.id;
    };
    const paused = (db: ReturnType<typeof openDatabase>) => {
      const id = working(db);
      requestPause(db, id);
      expect(pauseTask(db, id)).toBe(true);
      return id;
    };

    it("is asked for a working task only, once, and changes no state by itself", () => {
      const db = openDatabase();
      const id = working(db);
      expect(pauseRequested(db, id)).toBe(false);
      expect(pauseTask(db, id)).toBe(false);
      expect(requestPause(db, id)).toMatchObject({ id, state: "doing" });
      const at = requested(db, id);
      requestPause(db, id);
      expect(requested(db, id)).toBe(at);
      expect(pauseRequested(db, id)).toBe(true);
      expect(stateOf(db, id).state).toBe("doing");
      expect(() => requestPause(db, 99)).toThrow("Task 99 does not exist.");
      db.close();
    });

    it.each([
      ["backlog", "in backlog"],
      ["ready", "ready"],
      ["attention", "in attention"],
      ["failed", "failed"],
      ["done", "done"],
      ["dropped", "dropped"],
    ])("is refused for a %s task, nothing changed", (state, said) => {
      const db = openDatabase();
      const id = createTask(db, "x", home, "builder").id;
      db.prepare("UPDATE tasks SET state = ? WHERE id = ?").run(state, id);
      expect(() => requestPause(db, id)).toThrow(`default#${id} is ${said}, no agent is working.`);
      expect(requested(db, id)).toBeNull();
      expect(pauseTask(db, id)).toBe(false);
      expect(listConversation(db, id)).toEqual([]);
      db.close();
    });

    it("puts the task in Attention with sameboard's line, its session kept, and lists it as waiting", () => {
      const db = openDatabase();
      const id = working(db);
      const session = stateOf(db, id).sessionId;
      requestPause(db, id);
      pauseTask(db, id);
      expect(stateOf(db, id)).toMatchObject({ state: "attention", sessionId: session, failureReason: null });
      expect(requested(db, id)).toBeNull();
      expect(listConversation(db, id)).toMatchObject([{ kind: "system", body: "Paused by you" }]);
      expect(listPaused(db)).toMatchObject([{ taskId: id, taskProject: "default", taskDescription: "x", line: "Paused by you" }]);
      expect(listOpenAsks(db)).toEqual([]);
      // Nothing starts it, and it is not paused twice.
      expect(claimNextReadyTask(db)).toBeUndefined();
      expect(pauseTask(db, id)).toBe(false);
      db.close();
    });

    it("forgets the session when told to, and is then started over by a message", () => {
      const db = openDatabase();
      const id = working(db);
      requestPause(db, id);
      pauseTask(db, id, { forgetSession: true });
      expect(stateOf(db, id).sessionId).toBeNull();
      expect(tellTask(db, id, "go on")).toMatchObject({ outcome: "resumed" });
      const claimed = claimNextReadyTask(db)!;
      expect(claimed.retry).toBeUndefined();
      expect(claimed.kept).toMatchObject([{ body: "go on", resumes: true }]);
      db.close();
    });

    it("is dropped by whatever moves the task first", () => {
      const db = openDatabase();
      const id = working(db);
      requestPause(db, id);
      askDeveloper(db, id, "which?");
      expect(requested(db, id)).toBeNull();
      expect(pauseTask(db, id)).toBe(false);
      expect(listPaused(db)).toEqual([]);
      tellTask(db, id, "that one");
      claimNextReadyTask(db);
      expect(pauseRequested(db, id)).toBe(false);
      requestPause(db, id);
      failTask(db, id, "boom");
      expect(requested(db, id)).toBeNull();
      retryTask(db, id);
      claimNextReadyTask(db);
      requestPause(db, id);
      interruptTask(db, id);
      expect(requested(db, id)).toBeNull();
      // No pause line: only the failure's and the retry's.
      expect(listConversation(db, id).map((m) => m.kind)).toEqual(["question", "developer", "system", "system"]);
      expect(listConversation(db, id).map((m) => m.body).slice(2)).toEqual(["Failed: boom", "Retried by you"]);
      db.close();
    });

    it("is kept by the next start for a task found in Doing, which is paused instead of resumed", () => {
      const db = openDatabase();
      const id = working(db);
      createTask(db, "y", home, "builder");
      const other = claimNextReadyTask(db)!.id;
      requestPause(db, id);
      expect(interruptDoingTasks(db)).toBe(1);
      expect([stateOf(db, id).state, stateOf(db, other).state]).toEqual(["attention", "ready"]);
      expect(listConversation(db, id)).toMatchObject([{ kind: "system", body: "Paused by you" }]);
      // A paused task is not Doing: later starts leave it.
      interruptDoingTasks(db);
      expect(stateOf(db, id).state).toBe("attention");
      db.close();
    });

    it("ends with the next message, the same session, the message marked until it is handed over", () => {
      const db = openDatabase();
      const id = paused(db);
      const session = stateOf(db, id).sessionId;
      expect(() => tellTask(db, id, "  ")).toThrow(EmptyMessageError);
      expect(() => tellTask(db, id, { picks: [1] })).toThrow(PicksError);
      expect(tellTask(db, id, "go on", { now: true })).toMatchObject({ outcome: "resumed", task: { state: "ready" } });
      expect(tellTask(db, id, "and this")).toMatchObject({ outcome: "kept" });
      expect(listPaused(db)).toEqual([]);
      const claimed = claimNextReadyTask(db)!;
      expect(claimed).toMatchObject({ id, retry: true, sessionId: session });
      expect(claimed.kept).toMatchObject([
        { body: "go on", resumes: true, urgent: false },
        { body: "and this", resumes: false },
      ]);
      // Interrupted before it took them: given again. Handed over: an ordinary retry.
      interruptTask(db, id);
      expect(claimNextReadyTask(db)!.kept.map((m) => m.resumes)).toEqual([true, false]);
      markHandedOver(db, claimed.kept.map((m) => m.id));
      interruptTask(db, id);
      expect(claimNextReadyTask(db)).toMatchObject({ retry: true, kept: [] });
      db.close();
    });

    it("keeps the answer its stopped run had not taken for the next one", () => {
      const db = openDatabase();
      const { taskId } = askedTask(db);
      tellTask(db, taskId, "tea");
      claimNextReadyTask(db);
      requestPause(db, taskId);
      pauseTask(db, taskId);
      tellTask(db, taskId, "go on");
      expect(claimNextReadyTask(db)).toMatchObject({ resume: { answer: "tea" }, kept: [{ body: "go on", resumes: true }] });
      db.close();
    });

    it.each(["done", "dropped"] as const)("leaves a paused task closable as %s", (outcome) => {
      const db = openDatabase();
      const id = paused(db);
      expect(closeTask(db, id, outcome).state).toBe(outcome);
      expect(listPaused(db)).toEqual([]);
      db.close();
    });

    it("does not let a failed check wake a paused task", () => {
      const db = openDatabase();
      const id = paused(db);
      const { pullRequest } = registerPullRequest(db, id, "https://github.com/a/b/pull/1");
      expect(nudgeForFailedChecks(db, pullRequest.id, "abc", () => "fix")).toEqual({ nudged: false, reason: "not-waiting" });
      expect(stateOf(db, id).state).toBe("attention");
      db.close();
    });

    it("keeps the mark of the resuming message fixed, and only on a developer's plain context message", () => {
      const db = openDatabase();
      const id = paused(db);
      tellTask(db, id, "go on");
      expect(() => db.exec("UPDATE messages SET resumes = 0 WHERE resumes = 1")).toThrow(/keeps its task/);
      for (const [kind, urgent] of [["system", 0], ["developer", 1]] as const) {
        expect(() =>
          db.prepare("INSERT INTO messages (task_id, kind, body, urgent, resumes) VALUES (?, ?, 'b', ?, 1)").run(id, kind, urgent),
        ).toThrow(/CHECK/);
      }
      db.close();
    });

    it("upgrades a database from just before, nothing paused (step 24)", () => {
      let db = openDatabase();
      const { taskId } = askedTask(db);
      tellTask(db, taskId, "tea");
      db.exec(BEFORE_PAUSE);
      const messages = db.prepare("SELECT * FROM messages ORDER BY id").all();
      const tasks = db.prepare("SELECT * FROM tasks").all();
      db.close();
      db = openDatabase();
      expect(version(db)).toBe(57);
      expect(db.prepare("SELECT * FROM messages ORDER BY id").all()).toEqual(messages.map((r) => ({ ...r, resumes: 0, seen_by: null, passed_at: null, recommendation: null, answered_by: null, verdict: null, sent_back: 0, passed_by_sameboard: 0 })));
      expect(db.prepare("SELECT * FROM tasks").all()).toEqual(tasks.map((r) => ({ ...r, pause_requested_at: null, type: "investigator", title: null, repository: null, permissions: null, conversation_tokens: null, limit_told_at: null, priority: 3, reopened_at: null })));
      expect(readdirSync(join(home, "backups"))).toHaveLength(1);
      db.close();
    });
  });

  it("gives a working task a new session, and no other task", () => {
    const db = openDatabase();
    const id = createTask(db, "x", home, "builder").id;
    const old = claimNextReadyTask(db)!.sessionId;
    const session = renewSession(db, id);
    expect(session).not.toBe(old);
    expect(getTask(db, id).sessionId).toBe(session);
    failTask(db, id, "boom");
    renewSession(db, id);
    expect(getTask(db, id).sessionId).toBe(session);
    db.close();
  });

  it("keeps a message to a Backlog, Ready or Failed task and starts nothing", () => {
    const db = openDatabase();
    const failed = createTask(db, "failed", home, "builder").id;
    claimNextReadyTask(db);
    failTask(db, failed, "boom");
    const backlog = createTask(db, "backlog", home, "builder", undefined, "backlog").id;
    for (const id of [failed, backlog]) {
      const state = stateOf(db, id).state;
      expect(tellTask(db, id, "note")).toMatchObject({ outcome: "kept", running: false });
      expect(stateOf(db, id).state).toBe(state);
    }
    expect(claimNextReadyTask(db)).toBeUndefined();
    const ready = createTask(db, "ready", home, "builder").id;
    expect(tellTask(db, ready, "note")).toMatchObject({ outcome: "kept", running: false, task: { state: "ready" } });
    db.close();
  });

  it("takes only the first message after a question as its answer; the second is context", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db);
    expect(tellTask(db, taskId, "tea").outcome).toBe("answered");
    expect(tellTask(db, taskId, "with milk")).toMatchObject({ outcome: "kept", running: false });
    expect(listConversation(db, taskId)).toMatchObject([
      { kind: "question" },
      { kind: "developer", body: "tea", answers: askId },
      { kind: "developer", body: "with milk", answers: null },
    ]);
    // The resumed run carries both: the answer, and the message after it.
    const claimed = claimNextReadyTask(db)!;
    expect(claimed.resume).toMatchObject({ askId, answer: "tea" });
    expect(claimed.kept.map((m) => m.body)).toEqual(["with milk"]);
    db.close();
  });

  it("hands kept messages to a first start, a retry and a resume, each once, after markHandedOver", () => {
    const db = openDatabase();
    const id = createTask(db, "x", home, "builder", undefined, "backlog").id;
    tellTask(db, id, "one");
    tellTask(db, id, "two");
    readyTask(db, id);
    const first = claimNextReadyTask(db)!;
    expect(first.retry).toBeUndefined();
    expect(first.kept.map((m) => m.body)).toEqual(["one", "two"]);
    tellTask(db, id, "while working");
    markHandedOver(db, first.kept.map((m) => m.id));
    failTask(db, id, "boom");
    retryTask(db, id);
    const retried = claimNextReadyTask(db)!;
    expect(retried.retry).toBe(true);
    expect(retried.kept.map((m) => m.body)).toEqual(["while working"]);
    markHandedOver(db, retried.kept.map((m) => m.id));
    const q = askDeveloper(db, id, "q?");
    tellTask(db, id, "answer");
    const resumed = claimNextReadyTask(db)!;
    expect(resumed.resume?.askId).toBe(q.id);
    expect(resumed.kept).toEqual([]);
    expect(listConversation(db, id).filter((m) => m.answers === null && m.kind === "developer").every((m) => m.deliveredAt !== null)).toBe(true);
    db.close();
  });

  it("hands kept messages over again to a run interrupted before it was launched", () => {
    const db = openDatabase();
    const id = createTask(db, "x", home, "builder").id;
    claimNextReadyTask(db);
    tellTask(db, id, "keep me");
    interruptTask(db, id);
    expect(claimNextReadyTask(db)!.kept.map((m) => m.body)).toEqual(["keep me"]);
    interruptTask(db, id);
    expect(claimNextReadyTask(db)!.kept.map((m) => m.body)).toEqual(["keep me"]);
    db.close();
  });

  it("claims answered tasks first, oldest answer first, then tasks never started", () => {
    const db = openDatabase();
    const a = askedTask(db, "a");
    const b = askedTask(db, "b");
    createTask(db, "new c", home, "builder");
    answerQuestion(db, b.askId, "for b");
    answerQuestion(db, a.askId, "for a");
    // Give the answers distinct times, b answered first.
    db.prepare("UPDATE messages SET created_at = '2026-01-01T00:00:00.000Z' WHERE answers = ?").run(b.askId);
    db.prepare("UPDATE messages SET created_at = '2026-01-02T00:00:00.000Z' WHERE answers = ?").run(a.askId);
    createTask(db, "new d", home, "builder");
    const order = [claimNextReadyTask(db), claimNextReadyTask(db), claimNextReadyTask(db), claimNextReadyTask(db)];
    expect(order.map((t) => t?.description)).toEqual(["b", "a", "new c", "new d"]);
    expect(order.map((t) => t?.resume?.askId)).toEqual([b.askId, a.askId, undefined, undefined]);
    expect(claimNextReadyTask(db)).toBeUndefined();
    db.close();
  });

  it("keeps a resumed task's session id, returns its ask, and gives a new task a new one", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db, "x", "apples or pears?");
    const session = stateOf(db, taskId).sessionId;
    answerQuestion(db, askId, "pears");
    const resumed = claimNextReadyTask(db)!;
    expect(resumed).toMatchObject({
      id: taskId,
      state: "doing",
      sessionId: session,
      resume: { askId, question: "apples or pears?", answer: "pears" },
    });
    createTask(db, "new", home, "builder");
    const fresh = claimNextReadyTask(db)!;
    expect(fresh.resume).toBeUndefined();
    expect(fresh.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fresh.sessionId).not.toBe(session);
    db.close();
  });

  const deliveredAt = (db: DatabaseSync) => (asksRows(db)[0] as { delivered_at: string | null }).delivered_at;

  it("does not stamp delivered_at at claim: an interrupted run hands the answer over again", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db, "x", "apples or pears?");
    answerQuestion(db, askId, "pears");
    expect(claimNextReadyTask(db)!.resume?.askId).toBe(askId);
    expect(deliveredAt(db)).toBeNull();
    expect(claimNextReadyTask(db)).toBeUndefined(); // Doing: not claimed twice
    interruptTask(db, taskId);
    const answerId = (db.prepare("SELECT id FROM messages WHERE answers = ?").get(askId) as { id: number }).id;
    expect(claimNextReadyTask(db)!.resume).toEqual({
      askId,
      answerId,
      label: `${taskId}-1`,
      question: "apples or pears?",
      answer: "pears",
      answeredBy: null,
    });
    db.close();
  });

  it("stamps delivered_at with markDelivered: the answer is not handed out again", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db);
    answerQuestion(db, askId, "pears");
    claimNextReadyTask(db);
    markDelivered(db, askId);
    const stamp = deliveredAt(db);
    expect(stamp).toMatch(/^\d{4}-\d\d-\d\dT/);
    markDelivered(db, askId);
    expect(deliveredAt(db)).toBe(stamp);
    // Even if the task were Ready again, the delivered answer is not handed out again:
    // with its session id and no undelivered answer, it would be claimed as a retry.
    interruptTask(db, taskId);
    const again = claimNextReadyTask(db)!;
    expect(again.resume).toBeUndefined();
    expect(again.retry).toBe(true);
    db.close();
  });

  it("stamps the answer the run carried delivered when the agent asks again", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db);
    answerQuestion(db, askId, "pears");
    claimNextReadyTask(db);
    const next = askDeveloper(db, taskId, "and then?");
    expect(asksRows(db)).toMatchObject([
      { id: askId, delivered_at: expect.stringMatching(/^\d{4}-/) },
      { id: next.id, answer: null, delivered_at: null },
    ]);
    db.close();
  });
});

describe("closing", () => {
  type Db = ReturnType<typeof openDatabase>;
  const asksRows = (db: Db) => askRows(db);
  const tasksRows = (db: Db) => db.prepare("SELECT * FROM tasks ORDER BY id").all();
  const snapshot = (db: Db) => ({ tasks: tasksRows(db), asks: asksRows(db) });
  const stateOf = (db: Db, id: number) => listTasks(db, { all: true }).find((t) => t.id === id)!;
  // A task in Attention with one open ask.
  const askedTask = (db: Db, description = "x") => {
    createTask(db, description, home, "builder");
    const task = claimNextReadyTask(db)!;
    return { taskId: task.id, askId: askDeveloper(db, task.id, "q?").id };
  };
  // One task in each closable state: 1 attention (open ask), 2 ready, 3 failed.
  const closable = (db: Db) => {
    askedTask(db, "in attention");
    createTask(db, "failed one", home, "builder");
    claimNextReadyTask(db);
    failTask(db, 2, "boom");
    createTask(db, "ready one", home, "builder");
    return { attention: 1, failed: 2, ready: 3 };
  };

  it("applies step 5 to a step-4 database: every row and id kept, foreign keys intact", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("ALTER TABLE tasks ADD COLUMN session_id TEXT");
    old.exec("ALTER TABLE tasks ADD COLUMN failure_reason TEXT");
    old.exec(`CREATE TABLE asks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      question TEXT NOT NULL CHECK (length(trim(question)) > 0),
      answer TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      answered_at TEXT
    )`);
    old.exec("CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL");
    old.exec("ALTER TABLE asks ADD COLUMN delivered_at TEXT");
    // Ids with gaps: 1, 2, 4, 5, 7; id 8 was used and deleted, so the next id is 9.
    old.exec(`INSERT INTO tasks (id, description, state, session_id, failure_reason) VALUES
      (1, 'ready one', 'ready', NULL, NULL),
      (2, 'doing one', 'doing', 's-2', NULL),
      (4, 'attention one', 'attention', 's-4', NULL),
      (5, 'done one', 'done', 's-5', NULL),
      (7, 'failed one', 'failed', 's-7', 'boom'),
      (8, 'deleted', 'ready', NULL, NULL)`);
    old.exec("DELETE FROM tasks WHERE id = 8");
    old.exec(`INSERT INTO asks (task_id, question, answer, answered_at, delivered_at) VALUES
      (4, 'open', NULL, NULL, NULL),
      (5, 'answered', 'yes', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z'),
      (7, 'answered, not delivered', 'no', '2026-01-02T00:00:00.000Z', NULL)`);
    old.exec("PRAGMA user_version = 4");
    const before = {
      // Steps 6 to 8 then add an empty directory, worktree, branch and model to every row.
      tasks: old
        .prepare("SELECT *, NULL AS dir, NULL AS worktree, NULL AS branch, NULL AS model FROM tasks ORDER BY id")
        .all(),
      asks: old.prepare("SELECT * FROM asks ORDER BY id").all(),
    };
    old.close();

    const db = openDatabase();
    expect(version(db)).toBe(57);
    // Step 18 moved the asks into messages, each question taking id 2·ask − 1.
    const moved = before.asks.map((a) => ({ ...a, id: 2 * (a.id as number) - 1 }));
    expect({ ...snapshot(db), tasks: tasksWithoutProject(db) }).toEqual({ ...before, asks: moved });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA foreign_key_list(messages)").all()).toEqual(
      expect.arrayContaining([expect.objectContaining({ table: "tasks", from: "task_id", to: "id" })]),
    );
    expect(createTask(db, "next", home, "builder").id).toBe(9);
    // The rebuilt tasks table still enforces the foreign key, and the open question stays unique.
    const question = (task: number) => `INSERT INTO messages (task_id, kind, body) VALUES (${task}, 'question', 'q')`;
    expect(() => db.exec(question(99))).toThrow(/FOREIGN KEY/);
    expect(() => db.exec(question(4))).toThrow(/at most one open question/);
    db.close();
  });

  it("refuses a state outside the seven at the database", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    db.exec("UPDATE tasks SET state = 'dropped'");
    expect(() => db.exec("UPDATE tasks SET state = 'closed'")).toThrow(/CHECK constraint failed/);
    expect(stateOf(db, 1).state).toBe("dropped");
    db.close();
  });

  for (const outcome of ["done", "dropped"] as const) {
    for (const from of ["attention", "ready", "failed"] as const) {
      it(`closes a task in ${from} as ${outcome}, changing only its state and when it entered it`, () => {
        const db = openDatabase();
        const ids = closable(db);
        const id = ids[from];
        const before = snapshot(db);
        const closed = closeTask(db, id, outcome);
        expect(closed).toMatchObject({ id, state: outcome });
        const expected = before.tasks.map((t) => {
          const row = t as { id: number };
          return row.id === id ? { ...row, state: outcome, state_since: closed.stateSince } : row;
        });
        expect(snapshot(db)).toEqual({ tasks: expected, asks: before.asks });
        db.close();
      });
    }
  }

  it("keeps the failure reason and session id of a closed failed task", () => {
    const db = openDatabase();
    closable(db);
    const session = stateOf(db, 2).sessionId;
    closeTask(db, 2, "dropped");
    expect(stateOf(db, 2)).toMatchObject({ state: "dropped", failureReason: "boom", sessionId: session });
    db.close();
  });

  it("leaves the open ask's row exactly as it was", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db);
    const before = db.prepare("SELECT * FROM messages WHERE id = ?").get(askId);
    closeTask(db, taskId, "done");
    expect(db.prepare("SELECT * FROM messages WHERE id = ?").get(askId)).toEqual(before);
    db.close();
  });

  it("refuses an unknown task and changes nothing", () => {
    const db = openDatabase();
    closable(db);
    const before = snapshot(db);
    expect(() => closeTask(db, 99, "done")).toThrow(UnknownTaskError);
    expect(() => closeTask(db, 99, "done")).toThrow("Task 99 does not exist.");
    expect(snapshot(db)).toEqual(before);
    db.close();
  });

  it("refuses a task an agent is working on and changes nothing", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    claimNextReadyTask(db);
    const before = snapshot(db);
    for (const outcome of ["done", "dropped"] as const) {
      expect(() => closeTask(db, 1, outcome)).toThrow(TaskDoingError);
    }
    expect(() => closeTask(db, 1, "done")).toThrow(
      "An agent is working on task 1; it can be closed once the agent hands it back.",
    );
    expect(snapshot(db)).toEqual(before);
    db.close();
  });

  for (const closedAs of ["done", "dropped"] as const) {
    it(`refuses a task already ${closedAs} and changes nothing`, () => {
      const db = openDatabase();
      askedTask(db);
      closeTask(db, 1, closedAs);
      const before = snapshot(db);
      for (const outcome of ["done", "dropped"] as const) {
        expect(() => closeTask(db, 1, outcome)).toThrow(TaskAlreadyClosedError);
      }
      expect(() => closeTask(db, 1, "done")).toThrow(`Task 1 is already closed (${closedAs}).`);
      expect(snapshot(db)).toEqual(before);
      db.close();
    });
  }

  it("hides the open ask of a closed task from listOpenAsks", () => {
    const db = openDatabase();
    askedTask(db, "a");
    askedTask(db, "b");
    closeTask(db, 1, "done");
    expect(listOpenAsks(db)).toMatchObject([{ id: 2, taskId: 2 }]);
    closeTask(db, 2, "dropped");
    expect(listOpenAsks(db)).toEqual([]);
    expect(asksRows(db)).toHaveLength(2);
    db.close();
  });

  it("lists open tasks by default and every task with all", () => {
    const db = openDatabase();
    closable(db);
    createTask(db, "to drop", home, "builder");
    closeTask(db, 1, "done");
    closeTask(db, 4, "dropped");
    expect(listTasks(db).map((t) => [t.id, t.state])).toEqual([
      [2, "failed"],
      [3, "ready"],
    ]);
    expect(listTasks(db, { all: true }).map((t) => [t.id, t.state])).toEqual([
      [1, "done"],
      [2, "failed"],
      [3, "ready"],
      [4, "dropped"],
    ]);
    db.close();
  });

  it("never claims a closed task, even one Ready with an answered, undelivered ask", () => {
    const db = openDatabase();
    const { taskId, askId } = askedTask(db);
    answerQuestion(db, askId, "pears");
    expect(stateOf(db, taskId).state).toBe("ready");
    closeTask(db, taskId, "done");
    createTask(db, "never started", home, "builder");
    closeTask(db, 2, "dropped");
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(asksRows(db)).toMatchObject([{ id: askId, answer: "pears", delivered_at: null }]);
    expect(listTasks(db, { all: true }).map((t) => t.state)).toEqual(["done", "dropped"]);
    db.close();
  });
});

describe("retrying", () => {
  type Db = ReturnType<typeof openDatabase>;
  const stateOf = (db: Db, id: number) => listTasks(db, { all: true }).find((t) => t.id === id)!;
  // A task whose run started and failed. Returns its id and session id.
  const failedTask = (db: Db, description = "x", reason = "daemon stopped") => {
    createTask(db, description, home, "builder");
    const task = claimNextReadyTask(db)!;
    failTask(db, task.id, reason);
    return { taskId: task.id, session: task.sessionId! };
  };
  

  it("sets a failed task ready, clears its reason and keeps its session id", () => {
    const db = openDatabase();
    const { taskId, session } = failedTask(db);
    expect(retryTask(db, taskId)).toMatchObject({
      id: taskId,
      state: "ready",
      failureReason: null,
      sessionId: session,
    });
    expect(stateOf(db, taskId)).toMatchObject({ state: "ready", failureReason: null, sessionId: session });
    db.close();
  });

  it("clears the session id too with fresh", () => {
    const db = openDatabase();
    const { taskId } = failedTask(db);
    expect(retryTask(db, taskId, { fresh: true })).toMatchObject({
      state: "ready",
      failureReason: null,
      sessionId: null,
    });
    db.close();
  });

  it("refuses an unknown task", () => {
    const db = openDatabase();
    expect(() => retryTask(db, 99)).toThrow(UnknownTaskError);
    db.close();
  });

  it.each(["ready", "doing", "attention", "done", "dropped"])(
    "refuses a %s task and changes nothing",
    (state) => {
      const db = openDatabase();
      const { taskId } = failedTask(db);
      db.prepare("UPDATE tasks SET state = ?, failure_reason = 'kept' WHERE id = ?").run(state, taskId);
      const before = stateOf(db, taskId);
      expect(() => retryTask(db, taskId)).toThrow(TaskNotFailedError);
      expect(() => retryTask(db, taskId, { fresh: true })).toThrow(
        `Task ${taskId} is ${state}, not failed; only a failed task can be retried.`,
      );
      expect(stateOf(db, taskId)).toEqual(before);
      db.close();
    },
  );

  it("claims a retried task with its session, marked as a retry", () => {
    const db = openDatabase();
    const { taskId, session } = failedTask(db);
    retryTask(db, taskId);
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: taskId, state: "doing", sessionId: session, retry: true });
    expect(claimed.resume).toBeUndefined();
    db.close();
  });

  it("claims a task retried with fresh as a first start, with a new session id", () => {
    const db = openDatabase();
    const { taskId, session } = failedTask(db);
    retryTask(db, taskId, { fresh: true });
    const claimed = claimNextReadyTask(db)!;
    expect(claimed.id).toBe(taskId);
    expect(claimed.retry).toBeUndefined();
    expect(claimed.resume).toBeUndefined();
    expect(claimed.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(claimed.sessionId).not.toBe(session);
    db.close();
  });

  it("claims answered tasks first, then retried tasks oldest first, then tasks never started", () => {
    const db = openDatabase();
    createTask(db, "new early", home, "builder"); // 1: never started, yet the oldest
    db.prepare("UPDATE tasks SET state = 'dropped' WHERE id = 1").run();
    const r1 = failedTask(db, "retried a"); // 2
    const r2 = failedTask(db, "retried b"); // 3
    createTask(db, "asked", home, "builder"); // 4
    const asked = claimNextReadyTask(db)!;
    const { id: askId } = askDeveloper(db, asked.id, "q?");
    db.prepare("UPDATE tasks SET state = 'ready' WHERE id = 1").run();
    retryTask(db, r2.taskId);
    retryTask(db, r1.taskId);
    answerQuestion(db, askId, "a");
    createTask(db, "new late", home, "builder"); // 5
    const order = Array.from({ length: 5 }, () => claimNextReadyTask(db));
    expect(order.map((t) => t?.description)).toEqual([
      "asked",
      "retried a",
      "retried b",
      "new early",
      "new late",
    ]);
    expect(order.map((t) => (t?.resume ? "answer" : t?.retry ? "retry" : "new"))).toEqual([
      "answer",
      "retry",
      "retry",
      "new",
      "new",
    ]);
    expect(claimNextReadyTask(db)).toBeUndefined();
    db.close();
  });

  it("keeps the ask history of a task that failed after its answers were delivered", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    const task = claimNextReadyTask(db)!;
    answerQuestion(db, askDeveloper(db, task.id, "first?").id, "one");
    claimNextReadyTask(db);
    answerQuestion(db, askDeveloper(db, task.id, "second?").id, "two");
    const resumed = claimNextReadyTask(db)!;
    // As the daemon does when a run ends by itself: its answer was read.
    markDelivered(db, resumed.resume!.askId);
    failTask(db, task.id, "exit code 1");
    const before = askRows(db);
    retryTask(db, task.id);
    const claimed = claimNextReadyTask(db)!;
    expect(claimed).toMatchObject({ id: task.id, retry: true, sessionId: task.sessionId });
    expect(claimed.resume).toBeUndefined();
    expect(askRows(db)).toEqual(before);
    expect(before).toHaveLength(2);
    db.close();
  });
});

describe("backup before a schema change", () => {
  // A database as the first version of Switch (before the rename to attn) made it, with one task in it.
  function makeV1Database(): void {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("INSERT INTO tasks (description) VALUES ('old task')");
    old.exec("PRAGMA user_version = 1");
    old.close();
  }
  const backups = () => {
    const dir = join(home, "backups");
    return existsSync(dir) ? readdirSync(dir).sort() : [];
  };

  it("copies an older database aside before upgrading it", () => {
    makeV1Database();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    db.close();
    const files = backups();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^sameboard-v1-\d{8}T\d{9}Z\.db$/);
    const copy = new DatabaseSync(join(home, "backups", files[0]!), { readOnly: true });
    expect(version(copy)).toBe(1);
    expect(copy.prepare("SELECT description FROM tasks").all()).toEqual([
      { description: "old task" },
    ]);
    copy.close();
  });

  it("makes no backup of a new database", () => {
    openDatabase().close();
    expect(backups()).toEqual([]);
  });

  it("makes no backup of an up-to-date database", () => {
    makeV1Database();
    openDatabase().close();
    openDatabase().close();
    expect(backups()).toHaveLength(1);
  });

  it("does not upgrade when the backup cannot be written", () => {
    makeV1Database();
    mkdirSync(join(home, "backups"));
    chmodSync(join(home, "backups"), 0o500);
    try {
      expect(() => openDatabase()).toThrow(BackupFailedError);
    } finally {
      chmodSync(join(home, "backups"), 0o700);
    }
    const db = new DatabaseSync(join(home, "sameboard.db"), { readOnly: true });
    expect(version(db)).toBe(1);
    db.close();
    expect(backups()).toEqual([]);
  });

  it("keeps only the five newest backups, counting those named before the rename to sameboard", () => {
    makeV1Database();
    mkdirSync(join(home, "backups"));
    // Older backups, some from a higher version, so name order is not age order.
    const old = [
      "attn-v4-20250101T000000000Z.db",
      "attn-v3-20250102T000000000Z.db",
      "attn-v2-20250103T000000000Z.db",
      "attn-v1-20250104T000000000Z.db",
      "attn-v1-20250105T000000000Z.db",
      "sameboard-v1-20250106T000000000Z.db",
    ];
    for (const f of old) writeFileSync(join(home, "backups", f), "");
    writeFileSync(join(home, "backups", "notes.txt"), "not a backup");
    openDatabase().close();
    const files = backups();
    expect(files).toHaveLength(6);
    expect(files).toContain("notes.txt");
    expect(files).toEqual(
      expect.arrayContaining([
        "attn-v1-20250105T000000000Z.db",
        "sameboard-v1-20250106T000000000Z.db",
        "attn-v2-20250103T000000000Z.db",
        "attn-v1-20250104T000000000Z.db",
      ]),
    );
    expect(files).not.toContain("attn-v4-20250101T000000000Z.db");
    expect(files).not.toContain("attn-v3-20250102T000000000Z.db");
  });
});

describe("one task and its asks", () => {
  it("returns a task by id in any state, with its recorded fields", () => {
    const db = openDatabase();
    createTask(db, "first", home, "builder");
    createTask(db, "second", home, "builder");
    const task = claimNextReadyTask(db)!;
    failTask(db, task.id, "boom");
    expect(getTask(db, 1)).toMatchObject({ id: 1, description: "first", state: "failed", failureReason: "boom", dir: home });
    expect(getTask(db, 2)).toMatchObject({ id: 2, description: "second", state: "ready", failureReason: null });
    db.close();
  });

  it("refuses an unknown task", () => {
    const db = openDatabase();
    expect(() => getTask(db, 9)).toThrow(UnknownTaskError);
    expect(() => listAsksForTask(db, 9)).toThrow(UnknownTaskError);
    expect(() => getTask(db, 9)).toThrow("Task 9 does not exist.");
    db.close();
  });

  it("lists no asks for a task that never asked", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    expect(listAsksForTask(db, 1)).toEqual([]);
    db.close();
  });

  it("lists a task's asks oldest first, answered and open, and only its own", () => {
    const db = openDatabase();
    createTask(db, "mine", home, "builder");
    createTask(db, "other", home, "builder");
    let claimed = claimNextReadyTask(db)!;
    const first = askDeveloper(db, claimed.id, "first?\nline two");
    answerQuestion(db, first.id, "yes\nand more");
    claimed = claimNextReadyTask(db)!; // resumes task 1
    const second = askDeveloper(db, claimed.id, "second?");
    claimed = claimNextReadyTask(db)!; // task 2
    const others = askDeveloper(db, claimed.id, "other's?");
    const asks = listAsksForTask(db, 1);
    expect(asks).toMatchObject([
      { id: first.id, taskId: 1, seq: 1, question: "first?\nline two", answer: "yes\nand more" },
      { id: second.id, taskId: 1, seq: 2, question: "second?", answer: null, answeredAt: null },
    ]);
    expect(asks[0]!.answeredAt).toMatch(/^\d{4}-/);
    expect(listAsksForTask(db, 2)).toMatchObject([{ id: others.id, seq: 1 }]);
    db.close();
  });
});

describe("backlog", () => {
  it("creates a task in the backlog only when asked, Ready otherwise", () => {
    const db = openDatabase();
    expect(createTask(db, "a", home, "builder")).toMatchObject({ id: 1, state: "ready" });
    expect(createTask(db, "b", home, "builder", undefined, "backlog")).toMatchObject({ id: 2, state: "backlog" });
    expect(listTasks(db).map((t) => t.state)).toEqual(["ready", "backlog"]);
    db.close();
  });

  it("never claims a backlog task, until it is made ready", () => {
    const db = openDatabase();
    createTask(db, "waiting", home, "builder", undefined, "backlog");
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(getTask(db, 1).state).toBe("backlog");
    readyTask(db, 1);
    expect(claimNextReadyTask(db)).toMatchObject({ id: 1, state: "doing" });
    db.close();
  });

  it("makes a backlog task ready, changing only its state and when it entered it", () => {
    const db = openDatabase();
    createTask(db, "waiting", home, "builder", undefined, "backlog");
    const before = getTask(db, 1);
    const ready = readyTask(db, 1);
    expect(ready).toEqual({ ...before, state: "ready", stateSince: ready.stateSince });
    expect(getTask(db, 1)).toEqual(ready);
    db.close();
  });

  it("refuses to ready a task in any other state, and changes nothing", () => {
    const db = openDatabase();
    createTask(db, "ready", home, "builder");
    createTask(db, "will be doing", home, "builder");
    createTask(db, "will ask", home, "builder");
    createTask(db, "will fail", home, "builder");
    createTask(db, "will be done", home, "builder");
    createTask(db, "will be dropped", home, "builder");
    claimNextReadyTask(db); // 1 doing
    failTask(db, 1, "boom"); // 1 failed
    claimNextReadyTask(db); // 2 doing
    claimNextReadyTask(db); // 3 doing
    askDeveloper(db, 3, "q?"); // 3 attention
    closeTask(db, 5, "done");
    closeTask(db, 6, "dropped");
    const expected: Record<number, string> = {
      1: "failed", 2: "doing", 3: "attention", 4: "ready", 5: "done", 6: "dropped",
    };
    for (const [id, state] of Object.entries(expected)) {
      expect(() => readyTask(db, Number(id))).toThrow(TaskNotInBacklogError);
      expect(() => readyTask(db, Number(id))).toThrow(
        `Task ${id} is ${state}, not in the backlog; only a backlog task can be made ready.`,
      );
      expect(getTask(db, Number(id)).state).toBe(state);
    }
    db.close();
  });

  it("refuses an unknown id", () => {
    const db = openDatabase();
    expect(() => readyTask(db, 9)).toThrow(UnknownTaskError);
    db.close();
  });

  for (const outcome of ["done", "dropped"] as const) {
    it(`closes a backlog task as ${outcome}`, () => {
      const db = openDatabase();
      createTask(db, "waiting", home, "builder", undefined, "backlog");
      expect(closeTask(db, 1, outcome)).toMatchObject({ id: 1, state: outcome });
      expect(listTasks(db)).toEqual([]);
      db.close();
    });
  }

  it("applies step 9 to a step-8 database: every row, column and id kept", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec("PRAGMA foreign_keys = ON");
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
            CHECK (state IN ('ready','doing','attention','done','failed','dropped')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      session_id TEXT,
      failure_reason TEXT,
      dir TEXT,
      worktree TEXT,
      branch TEXT,
      model TEXT
    )`);
    old.exec(`CREATE TABLE asks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      question TEXT NOT NULL CHECK (length(trim(question)) > 0),
      answer TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      answered_at TEXT,
      delivered_at TEXT
    )`);
    old.exec("CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL");
    old.exec(`INSERT INTO tasks (id, description, state, session_id, failure_reason, dir, worktree, branch, model) VALUES
      (1, 'ready one', 'ready', NULL, NULL, '/d/1', NULL, NULL, NULL),
      (2, 'doing one', 'doing', 's-2', NULL, '/d/2', '/w/2', 'switch/task-2', 'opus'),
      (3, 'attention one', 'attention', 's-3', NULL, NULL, NULL, NULL, NULL),
      (4, 'done one', 'done', 's-4', NULL, '/d/4', NULL, 'switch/task-4', 'haiku'),
      (5, 'failed one', 'failed', 's-5', 'boom', '/d/5', NULL, NULL, NULL),
      (6, 'dropped one', 'dropped', NULL, NULL, '/d/6', NULL, NULL, NULL),
      (8, 'deleted', 'ready', NULL, NULL, NULL, NULL, NULL, NULL)`);
    old.exec("DELETE FROM tasks WHERE id = 8");
    old.exec("INSERT INTO asks (task_id, question) VALUES (3, 'open q')");
    old.exec("PRAGMA user_version = 8");
    const before = {
      tasks: old.prepare("SELECT * FROM tasks ORDER BY id").all(),
      asks: old.prepare("SELECT * FROM asks ORDER BY id").all(),
    };
    old.close();

    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(tasksWithoutProject(db)).toEqual(before.tasks);
    expect(askRows(db)).toEqual(before.asks); // one ask, id 1: its question keeps id 1
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(createTask(db, "next", home, "builder", undefined, "backlog")).toMatchObject({ id: 9, state: "backlog" });
    expect(() => db.exec("UPDATE tasks SET state = 'closed'")).toThrow(/CHECK constraint failed/);
    const question = (task: number) => `INSERT INTO messages (task_id, kind, body) VALUES (${task}, 'question', 'q')`;
    expect(() => db.exec(question(99))).toThrow(/FOREIGN KEY/);
    expect(() => db.exec(question(3))).toThrow(/at most one open question/);
    db.close();
  });
});

describe("pull requests", () => {
  const ONE = "https://github.com/acme/widgets/pull/1";
  const TWO = "https://github.com/acme/widgets/pull/2";

  it("adds the table to an existing database, leaving tasks alone", () => {
    const first = new DatabaseSync(join(home, "sameboard.db"));
    first.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'ready',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      session_id TEXT, failure_reason TEXT, dir TEXT, worktree TEXT, branch TEXT, model TEXT
    )`);
    first.exec(ASKS_TABLE);
    first.exec("INSERT INTO tasks (description) VALUES ('kept'); PRAGMA user_version = 9");
    first.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(listTasks(db).map((t) => t.description)).toEqual(["kept"]);
    expect(listPullRequests(db, 1)).toEqual([]);
    db.close();
  });

  it("registers a pull request on a task as open, and lists a task's own in order", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    createTask(db, "b", home, "builder");
    expect(registerPullRequest(db, 1, ` ${ONE}\n`)).toMatchObject({
      added: true,
      pullRequest: { id: 1, taskId: 1, url: ONE, state: "open" },
    });
    registerPullRequest(db, 2, ONE);
    registerPullRequest(db, 1, TWO);
    expect(listPullRequests(db, 1).map((p) => p.url)).toEqual([ONE, TWO]);
    expect(listPullRequests(db, 2).map((p) => p.url)).toEqual([ONE]);
    db.close();
  });

  it("takes the same link twice without an error or a second row, keeping its state", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    const { pullRequest } = registerPullRequest(db, 1, ONE);
    recordPullRequestStatus(db, pullRequest.id, { state: "merged" });
    expect(registerPullRequest(db, 1, ONE)).toMatchObject({
      added: false,
      pullRequest: { id: pullRequest.id, state: "merged" },
    });
    expect(listPullRequests(db, 1)).toHaveLength(1);
    db.close();
  });

  it("refuses anything but a GitHub pull request link", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    for (const bad of [
      "",
      "42",
      "acme/widgets#1",
      "http://github.com/acme/widgets/pull/1",
      "https://gitlab.com/acme/widgets/pull/1",
      "https://github.com/acme/widgets/issues/1",
      "https://github.com/acme/widgets/pull/0",
      "https://github.com/acme/widgets/pull/1/files",
      "https://github.com/acme/widgets/pull/1/",
      `see ${ONE}`,
    ]) {
      expect(() => registerPullRequest(db, 1, bad), bad).toThrow(PullRequestUrlError);
    }
    expect(() => registerPullRequest(db, 1, "x")).toThrow(
      /https:\/\/github\.com\/<owner>\/<repo>\/pull\/<number>/,
    );
    expect(listPullRequests(db, 1)).toEqual([]);
    db.close();
  });

  it("refuses a task that does not exist or is closed", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    closeTask(db, 1, "done");
    expect(() => registerPullRequest(db, 1, ONE)).toThrow(TaskClosedError);
    expect(() => registerPullRequest(db, 9, ONE)).toThrow(UnknownTaskError);
    db.close();
  });

  it("lists to watch only open pull requests of tasks that are not closed", () => {
    const db = openDatabase();
    for (const d of ["a", "b", "c"]) createTask(db, d, home, "builder");
    registerPullRequest(db, 1, ONE);
    const merged = registerPullRequest(db, 1, TWO).pullRequest;
    registerPullRequest(db, 2, ONE);
    registerPullRequest(db, 3, ONE);
    recordPullRequestStatus(db, merged.id, { state: "merged" });
    closeTask(db, 3, "dropped");
    expect(openPullRequestsOfOpenTasks(db).map((p) => [p.taskId, p.url])).toEqual([
      [1, ONE],
      [2, ONE],
    ]);
    db.close();
  });

  it("finds a task closable when one pull request is merged, none is open and no agent runs", () => {
    const db = openDatabase();
    const set = (id: number, state: "open" | "merged" | "closed") => recordPullRequestStatus(db, id, { state });
    createTask(db, "a", home, "builder");
    expect(tasksClosableByMerge(db)).toEqual([]); // no pull request
    const one = registerPullRequest(db, 1, ONE).pullRequest.id;
    const two = registerPullRequest(db, 1, TWO).pullRequest.id;
    expect(tasksClosableByMerge(db)).toEqual([]); // both open
    set(two, "merged");
    expect(tasksClosableByMerge(db)).toEqual([]); // one still open
    set(one, "closed");
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: 1, url: TWO }]); // merged + closed
    set(two, "closed");
    expect(tasksClosableByMerge(db)).toEqual([]); // only closed ones
    set(two, "merged");

    db.exec("UPDATE tasks SET state = 'doing'");
    expect(tasksClosableByMerge(db)).toEqual([]);
    for (const state of ["attention", "ready", "failed", "backlog"]) {
      db.exec(`UPDATE tasks SET state = '${state}'`);
      expect(tasksClosableByMerge(db), state).toHaveLength(1);
    }
    closeTask(db, 1, "done");
    expect(tasksClosableByMerge(db)).toEqual([]);
    db.close();
  });

  it("adds the nudge columns to a step-16 database, leaving its pull requests as they were", () => {
    const made = openDatabase();
    createTask(made, "a", home, "builder");
    registerPullRequest(made, 1, ONE);
    made.close();
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(BACK_TO_ASKS);
    old.exec("ALTER TABLE tasks DROP COLUMN started_at"); // step 20
    old.exec("ALTER TABLE pull_requests DROP COLUMN nudged_head; ALTER TABLE pull_requests DROP COLUMN nudges; PRAGMA user_version = 16");
    const before = old.prepare("SELECT * FROM pull_requests").all();
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(db.prepare("SELECT * FROM pull_requests").all()).toEqual(
      before.map((row) => ({ ...row, nudged_head: null, nudges: 0, head: null, base: null, approved_head: null, approved_at: null, merge_refused: null, resolution_from: null, resolution_asked_at: null, merge_wait: null, checks_wait_from: null, comments_read_at: null, conflict_sent_head: null })),
    );
    db.close();
  });

  describe("sending back for a conflict (review.conflicts, task 412)", () => {
    const waitingWithPullRequest = (db: ReturnType<typeof openDatabase>, type = "builder"): number => {
      createTask(db, "a", home, type);
      if (type !== "human") claimNextReadyTask(db);
      const id = (type === "human" ? linkPullRequest(db, 1, ONE) : registerPullRequest(db, 1, ONE)).pullRequest.id;
      if (type !== "human") askDeveloper(db, 1, "ready to check");
      return id;
    };

    it("answers the open ask once per head, and makes the task ready", () => {
      const db = openDatabase();
      const pr = waitingWithPullRequest(db);
      expect(sendBackForConflict(db, pr, "aaa", "merge it in")).toEqual({ sent: true, taskId: 1, label: "1-1" });
      expect(getTask(db, 1).state).toBe("ready");
      expect(listAsksForTask(db, 1)[0]).toMatchObject({ answer: "merge it in" });
      claimNextReadyTask(db);
      askDeveloper(db, 1, "again");
      expect(sendBackForConflict(db, pr, "aaa", "merge it in")).toEqual({ sent: false, reason: "already-sent" });
      expect(getTask(db, 1).state).toBe("attention");
      expect(sendBackForConflict(db, pr, "bbb", "merge it in")).toMatchObject({ sent: true, label: "1-2" });
      db.close();
    });

    it("leaves an approved pull request to the resolution at the head of its queue", () => {
      const db = openDatabase();
      const pr = waitingWithPullRequest(db);
      db.prepare("UPDATE pull_requests SET head = 'aaa', approved_head = 'aaa' WHERE id = ?").run(pr);
      expect(sendBackForConflict(db, pr, "aaa", "merge it in")).toEqual({ sent: false, reason: "approved" });
      expect(getTask(db, 1).state).toBe("attention");
      db.close();
    });

    it("sends nobody back for a task that is not waiting with an open ask", () => {
      const db = openDatabase();
      createTask(db, "a", home, "builder");
      claimNextReadyTask(db);
      const pr = registerPullRequest(db, 1, ONE).pullRequest.id;
      expect(sendBackForConflict(db, pr, "aaa", "merge it in")).toEqual({ sent: false, reason: "not-waiting" });
      db.close();
    });

    it("sends nobody back for the developer's own task", () => {
      const db = openDatabase();
      const pr = waitingWithPullRequest(db, "human");
      expect(sendBackForConflict(db, pr, "aaa", "merge it in")).toEqual({ sent: false, reason: "human" });
      db.close();
    });
  });

  describe("nudging for failed checks", () => {
    const text = (n: number) => `nudge ${n}`;
    // Task 1 in Attention with an open ask and one open pull request; returns the pull request's id.
    const waitingWithPullRequest = (db: ReturnType<typeof openDatabase>): number => {
      createTask(db, "a", home, "builder");
      claimNextReadyTask(db);
      const id = registerPullRequest(db, 1, ONE).pullRequest.id;
      askDeveloper(db, 1, "ready to check");
      return id;
    };
    // The agent takes the answer and hands back again.
    const handBackAgain = (db: ReturnType<typeof openDatabase>) => {
      claimNextReadyTask(db);
      askDeveloper(db, 1, "again");
    };

    it("answers the open ask, makes the task ready, and the claim carries the answer", () => {
      const db = openDatabase();
      const pr = waitingWithPullRequest(db);
      expect(nudgeForFailedChecks(db, pr, "aaa", text)).toEqual({ nudged: true, taskId: 1, label: "1-1", nudge: 1 });
      expect(getTask(db, 1).state).toBe("ready");
      expect(openAskFor(db, 1)).toBeUndefined();
      expect(listAsksForTask(db, 1)[0]).toMatchObject({ answer: "nudge 1" });
      expect(claimNextReadyTask(db)).toMatchObject({
        id: 1,
        resume: { label: "1-1", question: "ready to check", answer: "nudge 1" },
      });
      db.close();
    });

    it("nudges once for a commit, again for a new one, and never more than the limit", () => {
      const db = openDatabase();
      const pr = waitingWithPullRequest(db);
      expect(nudgeForFailedChecks(db, pr, "aaa", text)).toMatchObject({ nudged: true, nudge: 1 });
      handBackAgain(db);
      expect(nudgeForFailedChecks(db, pr, "aaa", text)).toEqual({ nudged: false, reason: "already-nudged" });
      expect(getTask(db, 1).state).toBe("attention");
      expect(nudgeForFailedChecks(db, pr, "bbb", text)).toMatchObject({ nudged: true, label: "1-2", nudge: 2 });
      handBackAgain(db);
      expect(nudgeForFailedChecks(db, pr, "ccc", text)).toMatchObject({ nudged: true, nudge: 3 });
      handBackAgain(db);
      expect(nudgeForFailedChecks(db, pr, "ccc", text)).toEqual({ nudged: false, reason: "already-nudged" });
      expect(nudgeForFailedChecks(db, pr, "ddd", text)).toEqual({ nudged: false, reason: "limit-reached" });
      expect(getTask(db, 1).state).toBe("attention");
      expect(openAskFor(db, 1)).toMatchObject({ seq: 4 });
      db.close();
    });

    it("follows ci.nudges: the repository's, 0 never, and a lowered limit stops further nudges", () => {
      const db = openDatabase();
      const pr = waitingWithPullRequest(db);
      const repository = repositoryOfPullRequest(ONE)!;
      expect(ciNudgeLimit(db, ONE)).toBe(3);
      setSetting(db, "ci.nudges", "1", { level: "repository", repository });
      expect(ciNudgeLimit(db, ONE)).toBe(1);
      expect(nudgeForFailedChecks(db, pr, "aaa", text)).toMatchObject({ nudged: true, nudge: 1 });
      handBackAgain(db);
      expect(nudgeForFailedChecks(db, pr, "bbb", text)).toEqual({ nudged: false, reason: "limit-reached" });
      setSetting(db, "ci.nudges", "0", { level: "repository", repository });
      expect(nudgeForFailedChecks(db, pr, "ccc", text)).toEqual({ nudged: false, reason: "limit-reached" });
      setSetting(db, "ci.nudges", "5", { level: "repository", repository });
      expect(nudgeForFailedChecks(db, pr, "ddd", text)).toMatchObject({ nudged: true, nudge: 2 });
      expect(() => setSetting(db, "ci.nudges", "11", { level: "user" })).toThrow();
      expect(() => setSetting(db, "merge.checks-time-limit", "4", { level: "repository", repository })).toThrow();
      expect(() => setSetting(db, "merge.checks-time-limit", "30", { level: "user" })).toThrow();
      db.close();
    });

    it("counts each pull request of a task on its own", () => {
      const db = openDatabase();
      const one = waitingWithPullRequest(db);
      const two = registerPullRequest(db, 1, TWO).pullRequest.id;
      expect(nudgeForFailedChecks(db, one, "aaa", text)).toMatchObject({ nudged: true, nudge: 1 });
      handBackAgain(db);
      expect(nudgeForFailedChecks(db, two, "aaa", text)).toMatchObject({ nudged: true, nudge: 1 });
      db.close();
    });

    it("does nothing unless the task waits in attention with an open ask, and records nothing", () => {
      const db = openDatabase();
      createTask(db, "a", home, "builder");
      const pr = registerPullRequest(db, 1, ONE).pullRequest.id;
      const untouched = { nudged: false, reason: "not-waiting" };
      for (const state of ["backlog", "ready", "doing", "failed"]) {
        db.exec(`UPDATE tasks SET state = '${state}'`);
        expect(nudgeForFailedChecks(db, pr, "aaa", text), state).toEqual(untouched);
        expect(getTask(db, 1).state).toBe(state);
      }
      // In Attention, its only ask already answered by hand in the database: nothing to answer.
      db.exec("UPDATE tasks SET state = 'doing'");
      askDeveloper(db, 1, "q");
      db.exec("INSERT INTO messages (task_id, kind, body, answers) VALUES (1, 'developer', 'x', 1)");
      expect(nudgeForFailedChecks(db, pr, "aaa", text)).toEqual(untouched);
      expect(nudgeForFailedChecks(db, 99, "aaa", text)).toEqual(untouched);
      // Not counted: the same commit nudges once the task waits.
      db.exec("DELETE FROM messages WHERE kind = 'developer'");
      expect(nudgeForFailedChecks(db, pr, "aaa", text)).toMatchObject({ nudged: true, nudge: 1 });
      // A pull request no longer open is left alone.
      handBackAgain(db);
      recordPullRequestStatus(db, pr, { state: "closed" });
      expect(nudgeForFailedChecks(db, pr, "bbb", text)).toEqual(untouched);
      db.close();
    });
  });
});

describe("claiming around busy directories", () => {
  let a: string;
  let b: string;
  beforeEach(() => {
    a = join(home, "a");
    b = join(home, "b");
    mkdirSync(a);
    mkdirSync(b);
  });

  it("claims as before when no directory is busy", () => {
    const db = openDatabase();
    createTask(db, "one", a, "builder");
    createTask(db, "two", a, "builder");
    expect(claimNextReadyTask(db, { dirs: [] })).toMatchObject({ id: 1 });
    expect(claimNextReadyTask(db)).toMatchObject({ id: 2 });
    db.close();
  });

  it("passes over a new task whose directory is busy and takes the next one", () => {
    const db = openDatabase();
    createTask(db, "one", a, "builder");
    createTask(db, "two", b, "builder");
    expect(claimNextReadyTask(db, { dirs: [a] })).toMatchObject({ id: 2, state: "doing" });
    expect(claimNextReadyTask(db, { dirs: [a, b] })).toBeUndefined();
    expect(getTask(db, 1)).toMatchObject({ state: "ready", sessionId: null });
    // Free again: it is first, as it would have been.
    expect(claimNextReadyTask(db, { dirs: [b] })).toMatchObject({ id: 1 });
    db.close();
  });

  it("passes over an answered task whose directory is busy, for the next answered one, then lower ranks", () => {
    const db = openDatabase();
    createTask(db, "answered in a", a, "builder");
    createTask(db, "answered in b", b, "builder");
    createTask(db, "retried in b", b, "builder");
    createTask(db, "new in b", b, "builder");
    for (let n = 0; n < 3; n++) claimNextReadyTask(db);
    for (const id of [1, 2]) answerQuestion(db, askDeveloper(db, id, "q").id, "yes");
    failTask(db, 3, "boom");
    retryTask(db, 3);
    const first = claimNextReadyTask(db, { dirs: [a] })!;
    expect(first).toMatchObject({ id: 2 });
    expect(first.resume).toMatchObject({ answer: "yes" });
    failTask(db, 2, "x");
    expect(claimNextReadyTask(db, { dirs: [a] })).toMatchObject({ id: 3, retry: true });
    failTask(db, 3, "x");
    expect(claimNextReadyTask(db, { dirs: [a] })).toMatchObject({ id: 4 });
    failTask(db, 4, "x");
    expect(claimNextReadyTask(db, { dirs: [a] })).toBeUndefined();
    expect(claimNextReadyTask(db, { dirs: [] })!.resume).toMatchObject({ askId: 1 });
    db.close();
  });

  it("passes over a retried task whose directory is busy", () => {
    const db = openDatabase();
    createTask(db, "retried in a", a, "builder");
    createTask(db, "new in b", b, "builder");
    claimNextReadyTask(db);
    failTask(db, 1, "boom");
    retryTask(db, 1);
    expect(claimNextReadyTask(db, { dirs: [a] })).toMatchObject({ id: 2 });
    expect(claimNextReadyTask(db, { dirs: [] })).toMatchObject({ id: 1, retry: true });
    db.close();
  });

  it("still claims a task with a worktree when its directory is busy", () => {
    const db = openDatabase();
    createTask(db, "x", a, "builder");
    claimNextReadyTask(db);
    recordWorktree(db, 1, join(home, "wt"), "switch/task-1");
    interruptTask(db, 1);
    expect(claimNextReadyTask(db, { dirs: [a] })).toMatchObject({ id: 1, retry: true });
    db.close();
  });

  it("passes over a running task, worktree or not, at every rank, and takes the next one", () => {
    const db = openDatabase();
    createTask(db, "answered, worktree", a, "builder");
    createTask(db, "retried", b, "builder");
    createTask(db, "new", a, "builder");
    createTask(db, "new too", b, "builder");
    claimNextReadyTask(db);
    claimNextReadyTask(db);
    recordWorktree(db, 1, join(home, "wt"), "switch/task-1");
    answerQuestion(db, askDeveloper(db, 1, "q").id, "yes");
    interruptTask(db, 2);
    // Answered and retried while their agents still run: not claimed.
    expect(claimNextReadyTask(db, { dirs: [], running: [1, 2] })).toMatchObject({ id: 3 });
    expect(claimNextReadyTask(db, { dirs: [], running: [1, 2, 3, 4] })).toBeUndefined();
    expect(claimNextReadyTask(db, { dirs: [], running: [2, 3] })).toMatchObject({ id: 1, resume: { answer: "yes" } });
    expect(claimNextReadyTask(db, { dirs: [], running: [1, 3] })).toMatchObject({ id: 2, retry: true });
    expect(claimNextReadyTask(db, { dirs: [] })).toMatchObject({ id: 4 });
    db.close();
  });

  it("counts a task with no recorded directory as the default directory", () => {
    const db = openDatabase();
    createTask(db, "old", a, "builder");
    db.exec("UPDATE tasks SET dir = NULL");
    expect(claimNextReadyTask(db, { dirs: [a], defaultDir: a })).toBeUndefined();
    expect(claimNextReadyTask(db, { dirs: [a] })).toMatchObject({ id: 1 });
    db.close();
  });
});

describe("projects", () => {
  // A database as step 10 left it: tasks in every state, asks, pull requests, and a
  // gap in the ids (task 8 was deleted), so the sequence must be carried over.
  function makeV10Database(): void {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('backlog','ready','doing','attention','done','failed','dropped')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      session_id TEXT, failure_reason TEXT, dir TEXT, worktree TEXT, branch TEXT, model TEXT
    )`);
    old.exec(`CREATE TABLE asks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      question TEXT NOT NULL CHECK (length(trim(question)) > 0),
      answer TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      answered_at TEXT,
      delivered_at TEXT
    );
    CREATE UNIQUE INDEX asks_one_open_per_task ON asks(task_id) WHERE answer IS NULL`);
    old.exec(`CREATE TABLE pull_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      url TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','merged','closed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE (task_id, url)
    )`);
    old.exec(`INSERT INTO tasks (id, description, state, session_id, failure_reason, dir, worktree, branch, model) VALUES
      (1, 'backlog one', 'backlog', NULL, NULL, '/d/1', NULL, NULL, NULL),
      (2, 'doing one', 'doing', 's-2', NULL, '/d/2', '/w/2', 'switch/task-2', 'opus'),
      (3, 'attention one', 'attention', 's-3', NULL, NULL, NULL, NULL, NULL),
      (4, 'done one', 'done', 's-4', NULL, '/d/4', NULL, 'switch/task-4', 'haiku'),
      (5, 'failed one', 'failed', 's-5', 'boom', '/d/5', NULL, NULL, NULL),
      (6, 'dropped one', 'dropped', NULL, NULL, '/d/6', NULL, NULL, NULL),
      (8, 'deleted', 'ready', NULL, NULL, NULL, NULL, NULL, NULL)`);
    old.exec("DELETE FROM tasks WHERE id = 8");
    old.exec("INSERT INTO asks (task_id, question) VALUES (3, 'open q')");
    old.exec("INSERT INTO pull_requests (task_id, url) VALUES (2, 'https://github.com/a/b/pull/1')");
    old.exec("PRAGMA user_version = 10");
    old.close();
  }

  it("upgrades a step-10 database: every task lands in default, nothing lost, a backup taken", () => {
    makeV10Database();
    const old = new DatabaseSync(join(home, "sameboard.db"), { readOnly: true });
    const before = {
      tasks: old.prepare("SELECT * FROM tasks ORDER BY id").all(),
      asks: old.prepare("SELECT * FROM asks ORDER BY id").all(),
      pullRequests: old.prepare("SELECT * FROM pull_requests ORDER BY id").all(),
    };
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(tasksWithoutProject(db)).toEqual(before.tasks);
    expect(askRows(db)).toEqual(before.asks); // one ask, id 1: its question keeps id 1
    expect(db.prepare("SELECT * FROM pull_requests ORDER BY id").all()).toEqual(
      before.pullRequests.map((row) => ({ ...row, nudged_head: null, nudges: 0, head: null, base: null, approved_head: null, approved_at: null, merge_refused: null, resolution_from: null, resolution_asked_at: null, merge_wait: null, checks_wait_from: null, comments_read_at: null, conflict_sent_head: null })),
    );
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(listTasks(db, { all: true }).map((t) => t.project)).toEqual(Array(6).fill("default"));
    expect(listProjects(db)).toMatchObject([{ name: "default", isDefault: true, archivedAt: null, openTasks: 4 }]);
    expect(createTask(db, "next", home, "builder").id).toBe(9);
    db.close();
    expect(readdirSync(join(home, "backups"))).toEqual([expect.stringMatching(/^sameboard-v10-.*\.db$/)]);
  });

  it("makes a new database with one project, default, marked as the default", () => {
    const db = openDatabase();
    expect(listProjects(db, { all: true })).toMatchObject([
      { name: "default", isDefault: true, archivedAt: null, openTasks: 0 },
    ]);
    db.close();
  });

  it("enforces a project on every task, and a known one, at the database", () => {
    const db = openDatabase();
    expect(() => db.exec("INSERT INTO tasks (description, type) VALUES ('x', 'builder')")).toThrow(/NOT NULL/);
    expect(() => db.exec("INSERT INTO tasks (description, project_id, type) VALUES ('x', 99, 'builder')")).toThrow(/FOREIGN KEY/);
    expect(() => db.exec("INSERT INTO projects (name) VALUES ('Bad')")).toThrow(/CHECK/);
    expect(() => db.exec("INSERT INTO projects (name, is_default) VALUES ('two', 1)")).toThrow(/UNIQUE/);
    db.close();
  });

  it("adds a project, and creates a task in it", () => {
    const db = openDatabase();
    expect(addProject(db, "switch")).toMatchObject({ name: "switch", isDefault: false, archivedAt: null, openTasks: 0 });
    expect(createTask(db, "a", home, "builder", undefined, "ready", "switch")).toMatchObject({ id: 1, project: "switch" });
    expect(createTask(db, "b", home, "builder").project).toBe("default");
    expect(getTask(db, 1).project).toBe("switch");
    db.close();
  });

  it.each(["", "Bad", "a_b", "with space", "x".repeat(33), "é"])("refuses the project name %j", (name) => {
    const db = openDatabase();
    expect(() => addProject(db, name)).toThrow(ProjectNameError);
    expect(() => renameProject(db, "default", name)).toThrow(ProjectNameError);
    expect(listProjects(db).map((p) => p.name)).toEqual(["default"]);
    db.close();
  });

  it("accepts 32 characters of lowercase letters, digits and hyphens", () => {
    const db = openDatabase();
    const name = "a-1".repeat(10) + "zz";
    expect(addProject(db, name).name).toBe(name);
    db.close();
  });

  it("refuses a duplicate name, an archived project's included", () => {
    const db = openDatabase();
    addProject(db, "old");
    archiveProject(db, "old");
    expect(() => addProject(db, "old")).toThrow(ProjectExistsError);
    expect(() => addProject(db, "default")).toThrow(ProjectExistsError);
    addProject(db, "new");
    expect(() => renameProject(db, "new", "old")).toThrow(ProjectExistsError);
    expect(() => renameProject(db, "new", "new")).toThrow(ProjectExistsError);
    db.close();
  });

  it("refuses an unknown project everywhere", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    expect(() => createTask(db, "b", home, "builder", undefined, "ready", "nope")).toThrow(UnknownProjectError);
    expect(() => listTasks(db, { project: "nope" })).toThrow(UnknownProjectError);
    expect(() => getProject(db, "nope")).toThrow(UnknownProjectError);
    expect(() => renameProject(db, "nope", "yes")).toThrow(UnknownProjectError);
    expect(() => archiveProject(db, "nope")).toThrow(UnknownProjectError);
    expect(() => restoreProject(db, "nope")).toThrow(UnknownProjectError);
    expect(() => removeProject(db, "nope")).toThrow(UnknownProjectError);
    expect(() => moveTask(db, 1, "nope")).toThrow(UnknownProjectError);
    expect(listTasks(db, { all: true })).toHaveLength(1);
    db.close();
  });

  it("lists one project's tasks; counts open tasks, Backlog included, closed ones not", () => {
    const db = openDatabase();
    addProject(db, "switch");
    createTask(db, "a", home, "builder", undefined, "backlog", "switch");
    createTask(db, "b", home, "builder", undefined, "ready", "switch");
    createTask(db, "c", home, "builder");
    closeTask(db, 2, "done");
    expect(listTasks(db, { project: "switch" }).map((t) => t.id)).toEqual([1]);
    expect(listTasks(db, { project: "switch", all: true }).map((t) => t.id)).toEqual([1, 2]);
    expect(listTasks(db).map((t) => t.id)).toEqual([1, 3]);
    expect(listProjects(db).map((p) => [p.name, p.openTasks])).toEqual([
      ["default", 1],
      ["switch", 1],
    ]);
    db.close();
  });

  it("renames the default project and keeps its role: create without a project goes to it", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    expect(renameProject(db, "default", "inbox")).toMatchObject({ name: "inbox", isDefault: true });
    expect(getTask(db, 1).project).toBe("inbox");
    expect(createTask(db, "b", home, "builder").project).toBe("inbox");
    expect(() => archiveProject(db, "inbox")).toThrow(DefaultProjectError);
    db.close();
  });

  it("archives a project with only closed tasks, hides it, and restores it", () => {
    const db = openDatabase();
    addProject(db, "switch");
    createTask(db, "a", home, "builder", undefined, "ready", "switch");
    closeTask(db, 1, "dropped");
    expect(archiveProject(db, "switch").archivedAt).toMatch(/^\d{4}-/);
    expect(listProjects(db).map((p) => p.name)).toEqual(["default"]);
    expect(listProjects(db, { all: true }).map((p) => p.name)).toEqual(["default", "switch"]);
    expect(listTasks(db, { all: true }).map((t) => t.id)).toEqual([1]);
    expect(listTasks(db, { project: "switch", all: true }).map((t) => t.id)).toEqual([1]);
    expect(() => archiveProject(db, "switch")).toThrow(ProjectAlreadyArchivedError);
    expect(restoreProject(db, "switch").archivedAt).toBeNull();
    expect(() => restoreProject(db, "switch")).toThrow(ProjectNotArchivedError);
    expect(listProjects(db).map((p) => p.name)).toEqual(["default", "switch"]);
    db.close();
  });

  it("refuses to archive a project with an open task, saying how many", () => {
    const db = openDatabase();
    addProject(db, "switch");
    createTask(db, "a", home, "builder", undefined, "backlog", "switch");
    createTask(db, "b", home, "builder", undefined, "ready", "switch");
    expect(() => archiveProject(db, "switch")).toThrow(new ProjectHasOpenTasksError("switch", 2));
    expect(getProject(db, "switch").archivedAt).toBeNull();
    db.close();
  });

  it("refuses to archive or remove the default project", () => {
    const db = openDatabase();
    expect(() => archiveProject(db, "default")).toThrow(DefaultProjectError);
    expect(() => removeProject(db, "default")).toThrow(DefaultProjectError);
    expect(listProjects(db).map((p) => p.name)).toEqual(["default"]);
    db.close();
  });

  it("removes an empty project, and refuses one with a closed task", () => {
    const db = openDatabase();
    addProject(db, "scratch");
    removeProject(db, "scratch");
    expect(listProjects(db, { all: true }).map((p) => p.name)).toEqual(["default"]);
    addProject(db, "switch");
    createTask(db, "a", home, "builder", undefined, "ready", "switch");
    closeTask(db, 1, "done");
    expect(() => removeProject(db, "switch")).toThrow(ProjectHasTasksError);
    archiveProject(db, "switch");
    expect(() => removeProject(db, "switch")).toThrow(ProjectHasTasksError);
    expect(getTask(db, 1).project).toBe("switch");
    db.close();
  });

  it("refuses to create a task in, or move one into, an archived project", () => {
    const db = openDatabase();
    addProject(db, "old");
    archiveProject(db, "old");
    createTask(db, "a", home, "builder");
    expect(() => createTask(db, "b", home, "builder", undefined, "ready", "old")).toThrow(ProjectArchivedError);
    expect(() => moveTask(db, 1, "old")).toThrow(ProjectArchivedError);
    expect(listTasks(db, { all: true }).map((t) => [t.id, t.project])).toEqual([[1, "default"]]);
    db.close();
  });

  it("moves a Doing task: only its project changes, its asks and pull requests stay", () => {
    const db = openDatabase();
    addProject(db, "switch");
    createTask(db, "a", home, "builder");
    claimNextReadyTask(db);
    recordWorktree(db, 1, "/w/task-1", "switch/task-1");
    registerPullRequest(db, 1, "https://github.com/a/b/pull/1");
    const before = getTask(db, 1);
    expect(before.state).toBe("doing");
    const asksBefore = askRows(db);
    const { task, from } = moveTask(db, 1, "switch");
    expect(from).toBe("default");
    expect(task).toEqual({ ...before, project: "switch" });
    expect(getTask(db, 1)).toEqual({ ...before, project: "switch" });
    expect(askRows(db)).toEqual(asksBefore);
    expect(listPullRequests(db, 1)).toHaveLength(1);
    // The agent can still ask: the task is still Doing.
    askDeveloper(db, 1, "q?");
    expect(listOpenAsks(db)).toMatchObject([{ taskId: 1, taskProject: "switch" }]);
    db.close();
  });

  it("changes the model of a task in every open state, and nothing else", () => {
    const db = openDatabase();
    const states = ["backlog", "ready", "doing", "attention", "failed"] as const;
    for (const state of states) {
      const { id } = createTask(db, state, home, "builder", "sonnet");
      db.prepare("UPDATE tasks SET state = ?, session_id = ? WHERE id = ?").run(state, `s-${id}`, id);
      const before = getTask(db, id);
      const { task, previousModel } = editTask(db, id, { model: "  opus " });
      expect(previousModel, state).toBe("sonnet");
      expect(task, state).toEqual({ ...before, model: "opus" });
      expect(getTask(db, id), state).toEqual({ ...before, model: "opus" });
    }
    db.close();
  });

  it("clears a task's model with null, and leaves it alone when none is given", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder", "sonnet");
    expect(editTask(db, 1, {})).toMatchObject({ task: { model: "sonnet" }, previousModel: "sonnet" });
    expect(editTask(db, 1, { model: null })).toMatchObject({ task: { model: null }, previousModel: "sonnet" });
    expect(getTask(db, 1).model).toBeNull();
    expect(editTask(db, 1, { model: "haiku" })).toMatchObject({ task: { model: "haiku" }, previousModel: null });
    db.close();
  });

  it("refuses to change the model of a closed or unknown task, or to a blank name", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder", "sonnet");
    createTask(db, "b", home, "builder", "sonnet");
    createTask(db, "c", home, "builder", "sonnet");
    closeTask(db, 1, "done");
    closeTask(db, 2, "dropped");
    expect(() => editTask(db, 1, { model: "opus" })).toThrow(TaskAlreadyClosedError);
    expect(() => editTask(db, 2, { model: null })).toThrow(TaskAlreadyClosedError);
    expect(() => editTask(db, 99, { model: "opus" })).toThrow(UnknownTaskError);
    expect(() => editTask(db, 3, { model: "  " })).toThrow(EmptyModelError);
    expect([1, 2, 3].map((id) => getTask(db, id).model)).toEqual(["sonnet", "sonnet", "sonnet"]);
    db.close();
  });

  it("changes the description of a task in every open state, trimmed, alone or with its model", () => {
    const db = openDatabase();
    const states = ["backlog", "ready", "doing", "attention", "failed"] as const;
    for (const state of states) {
      const { id } = createTask(db, `old ${state}`, home, "builder", "sonnet");
      db.prepare("UPDATE tasks SET state = ?, session_id = ? WHERE id = ?").run(state, `s-${id}`, id);
      const before = getTask(db, id);
      const { task, previousDescription } = editTask(db, id, { description: "  new\n" });
      expect(previousDescription, state).toBe(`old ${state}`);
      expect(task, state).toEqual({ ...before, description: "new" });
      expect(getTask(db, id), state).toEqual({ ...before, description: "new" });
    }
    expect(editTask(db, 1, { description: "both", model: "opus" }).task).toMatchObject({ description: "both", model: "opus" });
    db.close();
  });

  it("refuses a blank description, and a closed task's", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    createTask(db, "b", home, "builder");
    closeTask(db, 2, "dropped");
    expect(() => editTask(db, 1, { description: " \n " })).toThrow(EmptyDescriptionError);
    expect(() => editTask(db, 1, { description: " ", model: "opus" })).toThrow(EmptyDescriptionError);
    expect(() => editTask(db, 2, { description: "c" })).toThrow(TaskAlreadyClosedError);
    expect(getTask(db, 1)).toMatchObject({ description: "a", model: null });
    expect(getTask(db, 2).description).toBe("b");
    db.close();
  });

  it("lets an agent change a task of its own project only, and refuses an edit that changes nothing", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "caller", home, "builder", undefined, "ready", "demo");
    createTask(db, "sibling", home, "builder", undefined, "backlog", "demo");
    createTask(db, "elsewhere", home, "builder", undefined, "backlog");
    expect(editTaskForAgent(db, 1, 2, { description: " clearer " })).toMatchObject({ task: { description: "clearer" }, previousDescription: "sibling" });
    expect(editTaskForAgent(db, 1, 1, { description: "me" }).task.description).toBe("me");
    expect(editTaskForAgent(db, 1, 2, { title: "Sib", model: "haiku", type: "builder", dependsOn: [1] }).task).toMatchObject({
      title: "Sib",
      model: "haiku",
      type: "builder",
    });
    expect(listDependencies(db, 2).map((d) => d.id)).toEqual([1]);
    expect(() => editTaskForAgent(db, 1, 2, {})).toThrow(NothingToEditError);
    expect(() => editTaskForAgent(db, 1, 3, { description: "x" })).toThrow(TaskNotInProjectError);
    expect(() => editTaskForAgent(db, 1, 99, { description: "x" })).toThrow(UnknownTaskError);
    expect(getTask(db, 3).description).toBe("elsewhere");
    db.close();
  });

  it("writes a system line in the conversation for each close, saying by whom", () => {
    const db = openDatabase();
    const dir = mkdtempSync(join(tmpdir(), "sameboard-lead-"));
    const lead = createTask(db, "lead it", dir, "lead", undefined, "ready").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "slice", description: "s", type: "investigator" }).id;
    const other = createTask(db, "other", dir, "investigator", undefined, "backlog").id;
    const merged = createTask(db, "merged", dir, "investigator", undefined, "backlog").id;
    const dropped = createTask(db, "dropped", dir, "investigator", undefined, "backlog").id;
    const lines = (id: number) => listConversation(db, id).map((m) => [m.kind, m.body]);
    closeTaskForAgent(db, lead, slice, "done");
    expect(lines(slice)).toEqual([["system", "Closed as Done by its lead default#1"]]);
    closeTaskForAgent(db, lead, other, "dropped");
    expect(lines(other)).toEqual([["system", "Closed as Dropped by default#1"]]);
    closeTask(db, merged, "done", { merged: true });
    expect(lines(merged)).toEqual([["system", "Closed as Done: pull request merged"]]);
    closeTask(db, dropped, "dropped");
    expect(lines(dropped)).toEqual([["system", "Closed as Dropped by you"]]);
    expect(() => closeTask(db, dropped, "done")).toThrow(TaskAlreadyClosedError);
    expect(lines(dropped)).toHaveLength(1);
    db.close();
  });

  it("lets an agent make Ready and close a task of its own project only, never its own", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "caller", home, "builder", undefined, "backlog", "demo");
    createTask(db, "sibling", home, "builder", undefined, "backlog", "demo");
    createTask(db, "elsewhere", home, "builder", undefined, "backlog");
    createTask(db, "another", home, "builder", undefined, "backlog", "demo");
    expect(readyTaskForAgent(db, 1, 2).state).toBe("ready");
    expect(() => readyTaskForAgent(db, 1, 2)).toThrow(TaskNotInBacklogError);
    expect(() => readyTaskForAgent(db, 1, 3)).toThrow(TaskNotInProjectError);
    expect(() => readyTaskForAgent(db, 1, 1)).toThrow(OwnTaskError);
    expect(() => readyTaskForAgent(db, 1, 99)).toThrow(UnknownTaskError);
    expect(closeTaskForAgent(db, 1, 2, "done").state).toBe("done");
    expect(closeTaskForAgent(db, 1, 4, "dropped").state).toBe("dropped");
    expect(listConversation(db, 2).map((m) => [m.kind, m.body])).toEqual([["system", "Closed as Done by demo#1"]]);
    expect(listConversation(db, 4).map((m) => m.body)).toEqual(["Closed as Dropped by demo#1"]);
    expect(() => closeTaskForAgent(db, 1, 4, "done")).toThrow(TaskAlreadyClosedError);
    expect(() => closeTaskForAgent(db, 1, 3, "done")).toThrow(/an agent can only close tasks of its own project/);
    // Its own task is refused even when it is not Doing.
    expect(() => closeTaskForAgent(db, 1, 1, "dropped")).toThrow(OwnTaskError);
    expect(getTask(db, 1).state).toBe("backlog");
    expect(getTask(db, 3).state).toBe("backlog");
    db.close();
  });

  it("lets an agent read and list the tasks of its own project only", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "caller", home, "builder", undefined, "ready", "demo");
    createTask(db, "sibling", home, "builder", undefined, "backlog", "demo");
    createTask(db, "elsewhere", home, "builder", undefined, "backlog");
    createTask(db, "closed", home, "builder", undefined, "backlog", "demo");
    closeTask(db, 4, "done");
    expect(readTaskForAgent(db, 1, 4)).toMatchObject({ id: 4, state: "done" });
    expect(() => readTaskForAgent(db, 1, 3)).toThrow(/an agent can only read tasks of its own project/);
    expect(() => readTaskForAgent(db, 1, 99)).toThrow(UnknownTaskError);
    expect(listTasksForAgent(db, 1).map((t) => t.id)).toEqual([1, 2]);
    expect(listTasksForAgent(db, 1, true).map((t) => t.id)).toEqual([1, 2, 4]);
    db.close();
  });

  it("refuses to move an unknown task, or a task into its own project", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    expect(() => moveTask(db, 99, "default")).toThrow(UnknownTaskError);
    expect(() => moveTask(db, 1, "default")).toThrow(TaskAlreadyInProjectError);
    db.close();
  });
});

describe("docs", () => {
  it("adds a project doc and a task doc, numbered globally, written by the developer", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    const rules = addDoc(db, { project: "demo" }, "  House rules ", "\n# Goal\n\nEnd with END.\n");
    expect(rules).toMatchObject({ id: 1, title: "House rules", body: "# Goal\n\nEnd with END.", project: "demo", taskId: null, writtenBy: "developer" });
    expect(rules.updatedAt).toBe(rules.createdAt);
    expect(addDoc(db, { task: 1 }, "Notes", "n")).toMatchObject({ id: 2, project: "demo", taskId: 1 });
    expect(addDoc(db, {}, "Elsewhere", "e")).toMatchObject({ id: 3, project: "default", taskId: null });
    expect(getDoc(db, 2).title).toBe("Notes");
    db.close();
  });

  it("keeps titles unique within their place only", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    createTask(db, "b", home, "builder", undefined, "ready", "demo");
    addDoc(db, { project: "demo" }, "Plan", "p");
    // The same title is free in another project, on a task, and on another task.
    addDoc(db, {}, "Plan", "p");
    addDoc(db, { task: 1 }, "Plan", "p");
    addDoc(db, { task: 2 }, "Plan", "p");
    expect(() => addDoc(db, { project: "demo" }, "Plan", "again")).toThrow(
      new DocTitleTakenError("Plan", "Project demo", 1),
    );
    expect(() => addDoc(db, { task: 1 }, "Plan", "again")).toThrow(/Task 1 already has a doc titled "Plan" \(doc 3\)/);
    // The database guarantees it too.
    expect(() => db.exec("INSERT INTO docs (project_id, task_id, title, body, written_by) VALUES (2, 1, 'Plan', 'x', 'agent')")).toThrow(/UNIQUE/);
    expect(listDocs(db, { project: "demo" })).toHaveLength(3);
    db.close();
  });

  it.each([
    ["", "body", DocTitleError, /title is required/],
    ["two\nlines", "body", DocTitleError, /one line/],
    ["x".repeat(201), "body", DocTitleError, /at most 200/],
    ["T", "  \n ", DocBodyError, /empty/],
    ["T", "x".repeat(MAX_DOC_BODY + 1), DocBodyError, /200001 characters long; a doc is at most 200000/],
  ])("refuses the title %j with that body and stores nothing", (title, body, type, message) => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    expect(() => addDoc(db, {}, title, body)).toThrow(type);
    expect(() => addDoc(db, {}, title, body)).toThrow(message);
    expect(() => writeAgentDoc(db, 1, "task", title, body)).toThrow(type);
    expect(listDocs(db)).toEqual([]);
    db.close();
  });

  it("accepts a body of exactly the limit", () => {
    const db = openDatabase();
    expect(addDoc(db, {}, "Big", "x".repeat(MAX_DOC_BODY)).body).toHaveLength(MAX_DOC_BODY);
    db.close();
  });

  it("refuses an unknown project or task, and a new doc in an archived project", () => {
    const db = openDatabase();
    addProject(db, "old");
    archiveProject(db, "old");
    expect(() => addDoc(db, { project: "nope" }, "T", "b")).toThrow(UnknownProjectError);
    expect(() => addDoc(db, { task: 9 }, "T", "b")).toThrow(UnknownTaskError);
    expect(() => addDoc(db, { project: "old" }, "T", "b")).toThrow(ProjectArchivedError);
    expect(() => listDocs(db, { project: "nope" })).toThrow(UnknownProjectError);
    expect(() => listDocs(db, { task: 9 })).toThrow(UnknownTaskError);
    expect(() => getDoc(db, 1)).toThrow(UnknownDocError);
    db.close();
  });

  it("lists by task, by project (its tasks' docs included), or every active project's", () => {
    const db = openDatabase();
    addProject(db, "demo");
    addProject(db, "old");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    addDoc(db, { project: "demo" }, "Rules", "r");
    addDoc(db, { task: 1 }, "Plan", "p");
    addDoc(db, {}, "Inbox", "i");
    addDoc(db, { project: "old" }, "Old", "o");
    archiveProject(db, "old");
    expect(listDocs(db, { task: 1 }).map((d) => d.id)).toEqual([2]);
    expect(listDocs(db, { project: "demo" }).map((d) => d.id)).toEqual([1, 2]);
    expect(listDocs(db).map((d) => d.id)).toEqual([3, 1, 2]); // by project name: default, then demo
    expect(listDocs(db, { project: "old" }).map((d) => d.id)).toEqual([4]);
    db.close();
  });

  it("edits a title, a body or both; refuses a title taken in the same place", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    addDoc(db, {}, "One", "1");
    addDoc(db, {}, "Two", "2");
    writeAgentDoc(db, 1, "task", "Plan", "agent wrote");
    expect(editDoc(db, 1, { title: "Uno" })).toMatchObject({ title: "Uno", body: "1" });
    expect(editDoc(db, 1, { body: " new \n" })).toMatchObject({ title: "Uno", body: "new" });
    expect(editDoc(db, 3, { title: "Plan", body: "mine" })).toMatchObject({ title: "Plan", body: "mine", writtenBy: "developer" });
    expect(() => editDoc(db, 1, { title: "Two" })).toThrow(DocTitleTakenError);
    expect(() => editDoc(db, 1, { body: "" })).toThrow(DocBodyError);
    expect(() => editDoc(db, 9, { body: "x" })).toThrow(UnknownDocError);
    db.close();
  });

  it("edits only the doc that was opened when `since` is given: a write in between refuses, changing nothing", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    const opened = addDoc(db, {}, "One", "1");
    const saved = editDoc(db, 1, { title: "Uno", body: "mine", since: opened.updatedAt });
    expect(saved).toMatchObject({ title: "Uno", body: "mine" });
    // Opened again, then written by an agent before saving.
    writeAgentDoc(db, 1, "project", "Uno", "the agent's");
    expect(() => editDoc(db, 1, { body: "stale", since: saved.updatedAt })).toThrow(
      new DocChangedError(1, "agent"),
    );
    expect(getDoc(db, 1)).toMatchObject({ body: "the agent's", writtenBy: "agent" });
    // Written from the command line (no `since`) between opening and saving.
    const reopened = getDoc(db, 1);
    editDoc(db, 1, { body: "from the CLI" });
    expect(() => editDoc(db, 1, { body: "stale", since: reopened.updatedAt })).toThrow(/Doc 1 changed since you opened it/);
    expect(getDoc(db, 1).body).toBe("from the CLI");
    expect(() => editDoc(db, 9, { body: "x", since: reopened.updatedAt })).toThrow(UnknownDocError);
    db.close();
  });

  it("moves a doc's updatedAt forward on every write, even several in one millisecond", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    const times = [addDoc(db, {}, "One", "0").updatedAt];
    for (let i = 1; i <= 5; i++) {
      times.push((i % 2 === 0 ? editDoc(db, 1, { body: String(i) }) : writeAgentDoc(db, 1, "project", "One", String(i)).doc).updatedAt);
    }
    expect(new Set(times).size).toBe(times.length);
    expect([...times].sort()).toEqual(times);
    db.close();
  });

  it("removes a doc", () => {
    const db = openDatabase();
    addDoc(db, {}, "One", "1");
    expect(removeDoc(db, 1).title).toBe("One");
    expect(() => getDoc(db, 1)).toThrow(UnknownDocError);
    expect(() => removeDoc(db, 1)).toThrow(UnknownDocError);
    db.close();
  });

  it("upgrades a step-14 database: its docs are unchanged and have no folder", () => {
    const made = openDatabase();
    addProject(made, "demo");
    createTask(made, "a", home, "builder", undefined, "ready", "demo");
    addDoc(made, { project: "demo" }, "Rules", "r");
    addDoc(made, { task: 1 }, "Plan", "p");
    made.close();
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(BACK_TO_ASKS);
    old.exec("ALTER TABLE tasks DROP COLUMN started_at"); // step 20
    old.exec(
      "ALTER TABLE pull_requests DROP COLUMN nudged_head; ALTER TABLE pull_requests DROP COLUMN nudges; " +
        "ALTER TABLE docs DROP COLUMN folder; ALTER TABLE tasks DROP COLUMN triage; PRAGMA user_version = 14",
    );
    const before = old.prepare("SELECT * FROM docs ORDER BY id").all();
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    const after = db.prepare("SELECT * FROM docs ORDER BY id").all() as Record<string, unknown>[];
    expect(after.map(({ folder, ...rest }) => (expect(folder).toBeNull(), rest))).toEqual(before);
    expect(listDocs(db, { project: "demo" }).map((d) => [d.title, d.folder])).toEqual([["Rules", null], ["Plan", null]]);
    db.close();
  });

  it("puts a project doc in a folder, moves it, takes it out; shows it as folder/title", () => {
    const db = openDatabase();
    const doc = addDoc(db, {}, "0001 Stack", "s", "adr");
    expect(doc).toMatchObject({ folder: "adr", title: "0001 Stack" });
    expect(docName(doc)).toBe("adr/0001 Stack");
    expect(editDoc(db, doc.id, { folder: "roadmap" })).toMatchObject({ folder: "roadmap", body: "s" });
    expect(editDoc(db, doc.id, { title: "Stack" })).toMatchObject({ folder: "roadmap", title: "Stack" });
    expect(editDoc(db, doc.id, { folder: null })).toMatchObject({ folder: null });
    expect(docName(getDoc(db, doc.id))).toBe("Stack");
    db.close();
  });

  it("refuses a bad folder name and a folder on a task doc, in the core and in the database", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    for (const bad of ["", "ADR", "a/b", "a b", "x".repeat(33)]) {
      expect(() => addDoc(db, {}, "T", "b", bad), bad).toThrow(DocFolderError);
    }
    expect(addDoc(db, {}, "Long", "b", "x".repeat(32)).folder).toHaveLength(32);
    expect(() => addDoc(db, { task: 1 }, "T", "b", "adr")).toThrow(TaskDocFolderError);
    const plan = addDoc(db, { task: 1 }, "Plan", "p");
    expect(() => editDoc(db, plan.id, { folder: "adr" })).toThrow(TaskDocFolderError);
    expect(editDoc(db, plan.id, { folder: null }).folder).toBeNull();
    expect(() => db.prepare("UPDATE docs SET folder = 'adr' WHERE id = ?").run(plan.id)).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE docs SET folder = 'A' WHERE task_id IS NULL").run()).toThrow(/CHECK/);
    expect(() => writeAgentDoc(db, 1, "task", "T", "b", "adr")).toThrow(TaskDocFolderError);
    expect(() => listDocs(db, { task: 1, folder: "adr" })).toThrow(TaskDocFolderError);
    db.close();
  });

  it("keeps titles unique per project, not per folder", () => {
    const db = openDatabase();
    addDoc(db, {}, "Notes", "n", "adr");
    expect(() => addDoc(db, {}, "Notes", "n", "roadmap")).toThrow(DocTitleTakenError);
    expect(() => addDoc(db, {}, "Notes", "n")).toThrow(DocTitleTakenError);
    db.close();
  });

  it("lists a project's own docs with no folder first, then by folder A to Z, then its tasks'; --folder keeps one", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    addDoc(db, { project: "demo" }, "Stages", "s", "roadmap"); // 1
    addDoc(db, { task: 1 }, "Plan", "p"); // 2
    addDoc(db, { project: "demo" }, "0001 Stack", "s", "adr"); // 3
    addDoc(db, { project: "demo" }, "No folder", "n"); // 4
    addDoc(db, { project: "demo" }, "0002 Data", "d", "adr"); // 5
    expect(listDocs(db, { project: "demo" }).map(docName)).toEqual([
      "No folder",
      "adr/0001 Stack",
      "adr/0002 Data",
      "roadmap/Stages",
      "Plan",
    ]);
    expect(listDocs(db, { project: "demo", folder: "adr" }).map((d) => d.id)).toEqual([3, 5]);
    expect(listDocs(db, { folder: "roadmap" }).map((d) => d.id)).toEqual([1]);
    expect(listDocs(db, { project: "demo", folder: "none-here" })).toEqual([]);
    expect(listAgentDocs(db, 1).map((d) => d.id)).toEqual([4, 3, 5, 1, 2]);
    expect(listAgentDocs(db, 1, "adr").map((d) => d.id)).toEqual([3, 5]);
    db.close();
  });

  it("lets an agent put a project doc in a folder; replacing without a folder keeps it, with one moves it", () => {
    const db = openDatabase();
    createTask(db, "a", home, "builder");
    expect(writeAgentDoc(db, 1, "project", "0001 Stack", "v1", "adr").doc.folder).toBe("adr");
    expect(writeAgentDoc(db, 1, "project", "0001 Stack", "v2")).toMatchObject({ replaced: true, doc: { folder: "adr", body: "v2" } });
    expect(writeAgentDoc(db, 1, "project", "0001 Stack", "v3", "old")).toMatchObject({ replaced: true, doc: { folder: "old" } });
    expect(() => writeAgentDoc(db, 1, "project", "X", "b", "Bad")).toThrow(DocFolderError);
    db.close();
  });

  it("lets an agent write on its task or its project, replacing the same title", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    const first = writeAgentDoc(db, 1, "task", "Plan", "v1");
    expect(first).toMatchObject({ replaced: false, doc: { id: 1, taskId: 1, project: "demo", writtenBy: "agent" } });
    editDoc(db, 1, { body: "developer's" });
    const again = writeAgentDoc(db, 1, "task", "Plan", "v2");
    expect(again).toMatchObject({ replaced: true, doc: { id: 1, body: "v2", writtenBy: "agent" } });
    expect(writeAgentDoc(db, 1, "project", "Plan", "shared")).toMatchObject({
      replaced: false,
      doc: { id: 2, taskId: null, project: "demo" },
    });
    expect(listDocs(db).map((d) => [d.id, d.body])).toEqual([[2, "shared"], [1, "v2"]]); // project docs before task docs
    db.close();
  });

  it("lets an agent read every doc of its project, and nothing outside it", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "mine", home, "builder", undefined, "ready", "demo");
    createTask(db, "sibling", home, "builder", undefined, "ready", "demo");
    createTask(db, "other", home, "builder");
    addDoc(db, { project: "demo" }, "Rules", "r");
    addDoc(db, { task: 2 }, "Sibling notes", "s");
    addDoc(db, {}, "Default rules", "d");
    addDoc(db, { task: 3 }, "Other notes", "o");
    expect(listAgentDocs(db, 1).map((d) => d.id)).toEqual([1, 2]);
    expect(readAgentDoc(db, 1, 2).title).toBe("Sibling notes");
    expect(() => readAgentDoc(db, 1, 3)).toThrow(new UnknownDocError(3));
    expect(() => readAgentDoc(db, 1, 4)).toThrow(UnknownDocError);
    db.close();
  });

  it("moves a task's docs with it, and keeps a task doc in its task's project at the database", () => {
    const db = openDatabase();
    addProject(db, "demo");
    addProject(db, "other");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    addDoc(db, { project: "demo" }, "Rules", "r");
    addDoc(db, { task: 1 }, "Plan", "p");
    moveTask(db, 1, "other");
    expect(listDocs(db, { project: "other" }).map((d) => [d.id, d.taskId])).toEqual([[2, 1]]);
    expect(listDocs(db, { project: "demo" }).map((d) => d.id)).toEqual([1]);
    expect(() => db.exec("UPDATE docs SET project_id = 2 WHERE id = 2")).toThrow(/its task's project/);
    expect(() =>
      db.exec("INSERT INTO docs (project_id, task_id, title, body, written_by) VALUES (2, 1, 'X', 'x', 'agent')"),
    ).toThrow(/its task's project/);
    db.close();
  });

  it("moves a doc onto a task of its project, onto another task, and back, its folder dropped (task 374)", () => {
    const db = openDatabase();
    addProject(db, "demo");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    createTask(db, "b", home, "builder", undefined, "ready", "demo");
    const doc = addDoc(db, { project: "demo" }, "Notes", "n", "adr");
    const onTask = editDoc(db, doc.id, { task: 1 });
    expect(onTask).toMatchObject({ taskId: 1, folder: null, title: "Notes", body: "n", project: "demo", writtenBy: "developer" });
    expect(listDocs(db, { task: 1 }).map((d) => d.id)).toEqual([doc.id]);
    expect(editDoc(db, doc.id, { task: 2 })).toMatchObject({ taskId: 2 });
    expect(listDocs(db, { task: 1 })).toEqual([]);
    expect(editDoc(db, doc.id, { task: null })).toMatchObject({ taskId: null, folder: null });
    // Moving and retitling at once; a folder is refused with a task.
    expect(editDoc(db, doc.id, { task: 1, title: "Notes 2" })).toMatchObject({ taskId: 1, title: "Notes 2" });
    expect(() => editDoc(db, doc.id, { task: 2, folder: "adr" })).toThrow(TaskDocFolderError);
    db.close();
  });

  it("refuses a move onto a task of another project, an unknown task, or where the title is taken (task 374)", () => {
    const db = openDatabase();
    addProject(db, "demo");
    addProject(db, "other");
    createTask(db, "a", home, "builder", undefined, "ready", "demo");
    createTask(db, "b", home, "builder", undefined, "ready", "other");
    const doc = addDoc(db, { project: "demo" }, "Notes", "n");
    expect(() => editDoc(db, doc.id, { task: 2 })).toThrow(
      new DocOtherProjectError(doc.id, "demo", 2, "other"),
    );
    expect(() => editDoc(db, doc.id, { task: 2 })).toThrow(
      `Task 2 is in project other; doc ${doc.id} is in project demo. A doc moves only within its project.`,
    );
    expect(() => editDoc(db, doc.id, { task: 99 })).toThrow(UnknownTaskError);
    const taken = addDoc(db, { task: 1 }, "Notes", "other text");
    expect(() => editDoc(db, doc.id, { task: 1 })).toThrow(new DocTitleTakenError("Notes", "Task 1", taken.id));
    // And back: the project already has a doc of that title.
    expect(() => editDoc(db, taken.id, { task: null })).toThrow(new DocTitleTakenError("Notes", "Project demo", doc.id));
    expect(getDoc(db, doc.id).taskId).toBeNull();
    expect(getDoc(db, taken.id).taskId).toBe(1);
    db.close();
  });

  it("keeps on its open task the doc its type hands back; once the task is closed it moves (task 374, criterion 5)", () => {
    const db = openDatabase();
    createTask(db, "i", home, "investigator");
    createTask(db, "d", home, "designer");
    createTask(db, "l", home, "lead");
    createTask(db, "b", home, "builder");
    addCustomType(db, "reviewer", { summary: "x", handsBack: "doc", docTitle: "Review", phases: [{ title: "Do", text: "it" }] });
    createTask(db, "r", home, "reviewer");
    const findings = addDoc(db, { task: 1 }, "Findings", "f");
    const decision = addDoc(db, { task: 2 }, "Decision", "d");
    const adr = addDoc(db, { task: 2 }, "ADR 0018 Human tasks", "a");
    const brief = addDoc(db, { task: 3 }, "Brief", "b");
    const review = addDoc(db, { task: 5 }, "Review", "r");
    for (const [doc, task] of [[findings, 1], [decision, 2], [adr, 2], [brief, 3], [review, 5]] as const) {
      expect(() => editDoc(db, doc.id, { task: null }), doc.title).toThrow(new HandBackDocMoveError(doc.id, doc.title, task));
      expect(() => editDoc(db, doc.id, { task: 4 }), doc.title).toThrow(HandBackDocMoveError);
      expect(getDoc(db, doc.id).taskId).toBe(task);
    }
    expect(new HandBackDocMoveError(findings.id, "Findings", 1).message).toBe(
      `Doc ${findings.id}, "Findings", is what task 1 hands back; it stays on the task until the task is closed (Done or Dropped).`,
    );
    // A doc the type does not hand back moves: the Plan, a Findings on a builder.
    const plan = addDoc(db, { task: 1 }, "Plan", "p");
    expect(editDoc(db, plan.id, { task: null }).taskId).toBeNull();
    const builderFindings = addDoc(db, { task: 4 }, "Findings", "f");
    expect(editDoc(db, builderFindings.id, { task: 3 }).taskId).toBe(3);
    // Closed, Done or Dropped, the hand-back's doc moves.
    closeTask(db, 1, "done");
    closeTask(db, 2, "dropped");
    expect(editDoc(db, findings.id, { task: null }).taskId).toBeNull();
    expect(editDoc(db, decision.id, { task: 4 }).taskId).toBe(4);
    // Moving a doc onto a task is never refused by the guard.
    expect(editDoc(db, findings.id, { task: 2 }).taskId).toBe(2);
    db.close();
  });

  it("moves a doc off an open human task, which hands back nothing (task 382)", () => {
    const db = openDatabase();
    createTask(db, "h", home, "human");
    createTask(db, "b", home, "builder");
    const notes = addDoc(db, { task: 1 }, "Findings", "n");
    expect(editDoc(db, notes.id, { task: 2 }).taskId).toBe(2);
    const other = addDoc(db, { task: 1 }, "Notes", "o");
    expect(editDoc(db, other.id, { task: null }).taskId).toBeNull();
    db.close();
  });

  it("refuses to remove a project with docs, and removes it once they are gone", () => {
    const db = openDatabase();
    addProject(db, "demo");
    addDoc(db, { project: "demo" }, "Rules", "r");
    expect(() => removeProject(db, "demo")).toThrow(ProjectHasDocsError);
    expect(() => removeProject(db, "demo")).toThrow(/Project demo has docs/);
    removeDoc(db, 1);
    removeProject(db, "demo");
    expect(listProjects(db, { all: true }).map((p) => p.name)).toEqual(["default"]);
    db.close();
  });
});

describe("tasks created by agents", () => {
  // Task 1, the caller, in project demo, working in `home/repo`, with a model of its own; it is Doing.
  function setUp() {
    const db = openDatabase();
    mkdirSync(join(home, "repo"));
    addProject(db, "demo");
    createTask(db, "caller", join(home, "repo"), "builder", "opus", "ready", "demo");
    claimNextReadyTask(db);
    return db;
  }

  it("records no creator on a task the developer creates", () => {
    const db = openDatabase();
    expect(createTask(db, "mine", home, "builder").createdBy).toBeNull();
    db.close();
  });

  it("takes what is left out from the caller: its project and directory, and no model; always in the backlog", () => {
    const db = setUp();
    const task = createTaskForAgent(db, 1, { type: "builder", description: "  follow-up  " });
    expect(task).toMatchObject({
      id: 2,
      description: "follow-up",
      state: "backlog",
      project: "demo",
      dir: join(home, "repo"),
      model: null,
      createdBy: 1,
    });
    expect(getTask(db, 2)).toEqual(task);
    db.close();
  });

  it("takes each optional argument when given", () => {
    const db = setUp();
    mkdirSync(join(home, "other"));
    addProject(db, "elsewhere");
    expect(createTaskForAgent(db, 1, { type: "builder", description: "p", project: "elsewhere" })).toMatchObject({
      project: "elsewhere",
      dir: join(home, "repo"),
      model: null,
    });
    expect(createTaskForAgent(db, 1, { type: "builder", description: "d", dir: join(home, "other") }).dir).toBe(join(home, "other"));
    expect(createTaskForAgent(db, 1, { type: "builder", description: "m", model: " sonnet " }).model).toBe("sonnet");
    expect(createTaskForAgent(db, 1, { type: "builder", description: "default", project: "default" }).project).toBe("default");
    db.close();
  });

  it("takes a relative directory from the caller's directory, not the process's", () => {
    const db = setUp();
    mkdirSync(join(home, "repo", "sub"));
    expect(createTaskForAgent(db, 1, { type: "builder", description: "x", dir: "sub" }).dir).toBe(join(home, "repo", "sub"));
    expect(createTaskForAgent(db, 1, { type: "builder", description: "y", dir: ".." }).dir).toBe(home);
    db.close();
  });

  it("gives a task created from a worktree task the caller's directory, not its worktree", () => {
    const db = setUp();
    mkdirSync(join(home, "worktrees", "task-1"), { recursive: true });
    recordWorktree(db, 1, join(home, "worktrees", "task-1"), "switch/task-1");
    expect(createTaskForAgent(db, 1, { type: "builder", description: "x" }).dir).toBe(join(home, "repo"));
    db.close();
  });

  it.each([
    ["a blank description", { type: "builder", description: "  " }, EmptyDescriptionError, /description is required/],
    ["a blank model", { type: "builder", description: "x", model: " " }, EmptyModelError, /model name is required/],
    ["an unknown project", { type: "builder", description: "x", project: "nope" }, UnknownProjectError, /no project named nope/],
    ["a missing directory", { type: "builder", description: "x", dir: "nowhere" }, WorkingDirectoryError, /repo\/nowhere does not exist/],
  ])("refuses %s and creates nothing", (_, request, error, message) => {
    const db = setUp();
    expect(() => createTaskForAgent(db, 1, request)).toThrow(error);
    expect(() => createTaskForAgent(db, 1, request)).toThrow(message);
    expect(listTasks(db, { all: true })).toHaveLength(1);
    db.close();
  });

  it("refuses an archived project, named or the caller's own", () => {
    const db = setUp();
    addProject(db, "old");
    archiveProject(db, "old");
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "x", project: "old" })).toThrow(ProjectArchivedError);
    // The caller's project archived under it (moved to an archived project is refused, so archive directly).
    db.exec("UPDATE projects SET archived_at = 'now' WHERE name = 'demo'");
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "x" })).toThrow(ProjectArchivedError);
    expect(listTasks(db, { all: true })).toHaveLength(1);
    db.close();
  });

  it(`allows ${DEFAULT_TASKS_PER_TASK} tasks per caller, closed ones counted, and refuses the next`, () => {
    const db = setUp();
    for (let i = 0; i < DEFAULT_TASKS_PER_TASK; i++) createTaskForAgent(db, 1, { type: "builder", description: `t${i}` });
    closeTask(db, 2, "dropped");
    expect(countTasksCreatedBy(db, 1)).toBe(DEFAULT_TASKS_PER_TASK);
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "one more" })).toThrow(TaskLimitError);
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "one more" })).toThrow(
      `Task 1 has already created ${DEFAULT_TASKS_PER_TASK} tasks, the most one task may create (agents.tasks-per-task); no task was created.`,
    );
    expect(countTasksCreatedBy(db, 1)).toBe(DEFAULT_TASKS_PER_TASK);
    // The limit is per caller: a task created by the caller can create its own.
    expect(createTaskForAgent(db, 3, { type: "builder", description: "grandchild" }).createdBy).toBe(3);
    db.close();
  });

  it("lets a caller create as many tasks as agents.tasks-per-task set for the user says, read at each call", () => {
    const db = setUp();
    for (let i = 0; i < DEFAULT_TASKS_PER_TASK; i++) createTaskForAgent(db, 1, { type: "builder", description: `t${i}` });
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "21st" })).toThrow(TaskLimitError);
    setSetting(db, "agents.tasks-per-task", "25", { level: "user" });
    for (let i = DEFAULT_TASKS_PER_TASK; i < 24; i++) createTaskForAgent(db, 1, { type: "builder", description: `t${i}` });
    fileTriageTask(db, 1, "the 25th, a triage task", "builder");
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "26th" })).toThrow(
      "Task 1 has already created 25 tasks, the most one task may create (agents.tasks-per-task); no task was created.",
    );
    expect(() => fileTriageTask(db, 1, "26th", "builder")).toThrow(TaskLimitError);
    expect(countTasksCreatedBy(db, 1)).toBe(25);
    db.close();
  });

  it("reads agents.tasks-per-task set for a project for that project's tasks only, over the user's", () => {
    const db = setUp();
    addProject(db, "other");
    createTask(db, "other caller", join(home, "repo"), "builder", "opus", "ready", "other");
    setSetting(db, "agents.tasks-per-task", "22", { level: "project", project: "demo" });
    setSetting(db, "agents.tasks-per-task", "5", { level: "user" });
    for (let i = 0; i < 22; i++) createTaskForAgent(db, 1, { type: "builder", description: `t${i}` });
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "23rd" })).toThrow(
      "Task 1 has already created 22 tasks, the most one task may create (agents.tasks-per-task); no task was created.",
    );
    for (let i = 0; i < 5; i++) createTaskForAgent(db, 2, { type: "builder", description: `o${i}` });
    expect(() => fileTriageTask(db, 2, "6th", "builder")).toThrow(
      "Task 2 has already created 5 tasks, the most one task may create (agents.tasks-per-task); no task was created.",
    );
    db.close();
  });

  it("never claims a created task until it is made ready", () => {
    const db = setUp();
    createTaskForAgent(db, 1, { type: "builder", description: "waits" });
    expect(claimNextReadyTask(db)).toBeUndefined();
    expect(getTask(db, 2).state).toBe("backlog");
    readyTask(db, 2);
    expect(claimNextReadyTask(db)).toMatchObject({ id: 2, state: "doing", createdBy: 1 });
    db.close();
  });

  it("files a triage task from a description alone: backlog, marked, the caller's project and directory, no model", () => {
    const db = setUp();
    recordWorktree(db, 1, join(home, "worktrees", "task-1"), "switch/task-1");
    const task = fileTriageTask(db, 1, "  README has a typo  ", "builder");
    expect(task).toMatchObject({
      id: 2,
      description: "README has a typo",
      state: "backlog",
      triage: true,
      createdBy: 1,
      project: "demo",
      dir: join(home, "repo"),
      model: null,
    });
    expect(getTask(db, 2)).toEqual(task);
    expect(claimNextReadyTask(db)).toBeUndefined();
    db.close();
  });

  it("files a triage task on the model the agent chose, trimmed, and refuses a blank one", () => {
    const db = setUp();
    expect(fileTriageTask(db, 1, "README has a typo", "builder", "  haiku ")).toMatchObject({ id: 2, triage: true, model: "haiku" });
    expect(() => fileTriageTask(db, 1, "x", "builder", "  ")).toThrow(EmptyModelError);
    expect(listTasks(db, { all: true })).toHaveLength(2);
    db.close();
  });

  it("marks no other task as triage: the developer's, and one made with create_task", () => {
    const db = setUp();
    expect(getTask(db, 1).triage).toBe(false);
    expect(createTaskForAgent(db, 1, { type: "builder", description: "follow-up" }).triage).toBe(false);
    expect(createTask(db, "mine", home, "builder", undefined, "backlog").triage).toBe(false);
    db.close();
  });

  it("keeps the triage mark when the task is made ready, moved and closed", () => {
    const db = setUp();
    fileTriageTask(db, 1, "noticed", "builder");
    readyTask(db, 2);
    moveTask(db, 2, "default");
    expect(getTask(db, 2)).toMatchObject({ state: "ready", project: "default", triage: true, createdBy: 1 });
    closeTask(db, 2, "done");
    expect(getTask(db, 2).triage).toBe(true);
    db.close();
  });

  it("refuses a triage task with a blank description, or from a task of an archived project", () => {
    const db = setUp();
    expect(() => fileTriageTask(db, 1, " \n ", "builder")).toThrow(EmptyDescriptionError);
    failTask(db, 1, "stopped");
    closeTask(db, 1, "dropped");
    archiveProject(db, "demo");
    expect(() => fileTriageTask(db, 1, "x", "builder")).toThrow(ProjectArchivedError);
    expect(listTasks(db, { all: true })).toHaveLength(1);
    db.close();
  });

  it(`counts triage tasks and created tasks together towards the ${DEFAULT_TASKS_PER_TASK} of one caller`, () => {
    const db = setUp();
    for (let i = 0; i < DEFAULT_TASKS_PER_TASK - 1; i++) createTaskForAgent(db, 1, { type: "builder", description: `t${i}` });
    fileTriageTask(db, 1, "the last one", "builder");
    expect(() => fileTriageTask(db, 1, "one more", "builder")).toThrow(TaskLimitError);
    expect(() => createTaskForAgent(db, 1, { type: "builder", description: "one more" })).toThrow(TaskLimitError);
    expect(countTasksCreatedBy(db, 1)).toBe(DEFAULT_TASKS_PER_TASK);
    db.close();
  });

  it("upgrades a step-15 database: every task is kept and none is triage", () => {
    const made = setUp();
    createTaskForAgent(made, 1, { type: "builder", description: "follow-up" });
    made.close();
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(BACK_TO_ASKS);
    old.exec("ALTER TABLE tasks DROP COLUMN started_at"); // step 20
    old.exec(
      "ALTER TABLE pull_requests DROP COLUMN nudged_head; ALTER TABLE pull_requests DROP COLUMN nudges; " +
        "ALTER TABLE tasks DROP COLUMN triage; PRAGMA user_version = 15",
    );
    const before = old.prepare("SELECT * FROM tasks ORDER BY id").all();
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    const after = db.prepare("SELECT * FROM tasks ORDER BY id").all() as Record<string, unknown>[];
    expect(after.map(({ triage, started_at, pause_requested_at, type, title, repository, permissions, conversation_tokens, limit_told_at, priority, reopened_at, ...rest }) => (expect(priority).toBe(3), expect(reopened_at).toBeNull(), expect(permissions).toBeNull(), expect(conversation_tokens).toBeNull(), expect(limit_told_at).toBeNull(), expect(repository).toBeNull(), expect(title).toBeNull(), expect(type).toBe("investigator"), expect(pause_requested_at).toBeNull(), expect(triage).toBe(0), expect(started_at).toBeNull(), rest))).toEqual(before);
    expect(listTasks(db).map((t) => t.triage)).toEqual([false, false]);
    expect(() => db.exec("UPDATE tasks SET triage = 2 WHERE id = 1")).toThrow();
    db.close();
  });
});

describe("the time a task entered its state", () => {
  const LONG_AGO = "2020-01-01T00:00:00.000Z";
  let db: ReturnType<typeof openDatabase>;
  beforeEach(() => {
    db = openDatabase();
  });
  afterEach(() => db.close());

  /** Runs `change` on a task whose state looks old, and says whether its state time moved to now. */
  function moves(id: number, change: () => unknown): boolean {
    db.prepare("UPDATE tasks SET state_since = ? WHERE id = ?").run(LONG_AGO, id);
    const before = Date.now();
    change();
    const since = getTask(db, id).stateSince;
    if (since === LONG_AGO) return false;
    expect(Date.parse(since)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(since)).toBeLessThanOrEqual(Date.now() + 1000);
    return true;
  }

  it("is the creation time for a new task, Ready or Backlog", () => {
    for (const state of ["ready", "backlog"] as const) {
      const task = createTask(db, "new", home, "builder", undefined, state);
      expect(task.stateSince).toBe(task.createdAt);
      expect(task.stateSince).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    }
  });

  it("moves at every change of state, and the task returned carries it", () => {
    const { id } = createTask(db, "walk", home, "builder", undefined, "backlog");
    expect(moves(id, () => expect(readyTask(db, id).stateSince).not.toBe(LONG_AGO))).toBe(true);
    // A first start.
    expect(moves(id, () => expect(claimNextReadyTask(db)!.stateSince).not.toBe(LONG_AGO))).toBe(true);
    const ask = { id: 0 };
    expect(moves(id, () => (ask.id = askDeveloper(db, id, "tea or coffee?").id))).toBe(true);
    expect(getTask(db, id).state).toBe("attention");
    expect(moves(id, () => answerQuestion(db, ask.id, "tea"))).toBe(true);
    // A resume with the answer.
    expect(moves(id, () => expect(claimNextReadyTask(db)!.stateSince).not.toBe(LONG_AGO))).toBe(true);
    expect(moves(id, () => failTask(db, id, "boom"))).toBe(true);
    expect(moves(id, () => expect(retryTask(db, id).stateSince).not.toBe(LONG_AGO))).toBe(true);
    // A run after a retry.
    expect(moves(id, () => expect(claimNextReadyTask(db)).toMatchObject({ id, state: "doing" }))).toBe(true);
    expect(moves(id, () => interruptTask(db, id))).toBe(true);
    claimNextReadyTask(db);
    expect(moves(id, () => interruptDoingTasks(db))).toBe(true);
    expect(getTask(db, id).state).toBe("ready");
    expect(moves(id, () => expect(closeTask(db, id, "done").stateSince).not.toBe(LONG_AGO))).toBe(true);
  });

  it("stays when something else about the task changes", () => {
    const { id } = createTask(db, "stay", home, "builder");
    addProject(db, "demo");
    expect(moves(id, () => moveTask(db, id, "demo"))).toBe(false);
    expect(moves(id, () => recordWorktree(db, id, "/w/1", "switch/task-1"))).toBe(false);
    expect(moves(id, () => clearWorktree(db, id))).toBe(false);
    // A change refused leaves it too.
    expect(moves(id, () => expect(failTask(db, id, "not doing")).toBe(false))).toBe(false);
  });
});

describe("listTasks with closed", () => {
  it("adds Done and Dropped, and still hides the tasks of archived projects, unlike all", () => {
    const db = openDatabase();
    addProject(db, "old");
    const open = createTask(db, "open", home, "builder");
    const done = createTask(db, "done", home, "builder");
    closeTask(db, done.id, "done");
    const archived = createTask(db, "in an archived project", home, "builder", undefined, "ready", "old");
    closeTask(db, archived.id, "dropped");
    archiveProject(db, "old");
    expect(listTasks(db).map((t) => t.id)).toEqual([open.id]);
    expect(listTasks(db, { closed: true }).map((t) => t.id)).toEqual([open.id, done.id]);
    expect(listTasks(db, { all: true }).map((t) => t.id)).toEqual([open.id, done.id, archived.id]);
    expect(listTasks(db, { closed: true, project: "old" }).map((t) => t.id)).toEqual([archived.id]);
    db.close();
  });
});

describe("listTaskDirs", () => {
  it("lists a project's directories once each, the most recently used first, closed tasks included", () => {
    const db = openDatabase();
    addProject(db, "demo");
    const a = join(home, "a");
    const b = join(home, "b");
    mkdirSync(a);
    mkdirSync(b);
    createTask(db, "one", a, "builder", undefined, "backlog", "demo");
    const two = createTask(db, "two", b, "builder", undefined, "backlog", "demo");
    closeTask(db, two.id, "dropped");
    createTask(db, "elsewhere", home, "builder");
    expect(listTaskDirs(db, "demo")).toEqual([b, a]);
    createTask(db, "three", a, "builder", undefined, "backlog", "demo");
    expect(listTaskDirs(db, "demo")).toEqual([a, b]);
    expect(listTaskDirs(db, "default")).toEqual([home]);
    addProject(db, "empty");
    expect(listTaskDirs(db, "empty")).toEqual([]);
    expect(() => listTaskDirs(db, "nope")).toThrow(UnknownProjectError);
    db.close();
  });
});

describe("the title of a task", () => {
  const LONG = "A sentence that goes on well past the eighty characters a title may hold, and then some more.";
  let db: ReturnType<typeof openDatabase>;
  beforeEach(() => {
    db = openDatabase();
  });
  afterEach(() => db.close());

  it("is kept as given, trimmed, and names the task; without one the first line of the description does, cut at 80", () => {
    const titled = createTask(db, `${LONG}\n\nmore`, home, "builder", undefined, "ready", undefined, [], "  Short name ");
    const untitled = createTask(db, `# ${LONG}\n\nmore`, home, "builder");
    const short = createTask(db, "Fix the build\nmore", home, "builder");
    expect(titled.title).toBe("Short name");
    expect(titled.description).toBe(`${LONG}\n\nmore`);
    expect(untitled.title).toBeNull();
    expect(taskName(titled)).toBe("Short name");
    expect(taskName(untitled)).toBe(`${LONG.slice(0, 79)}…`);
    expect(taskName(untitled)).toHaveLength(MAX_TASK_TITLE);
    expect(taskName(short)).toBe("Fix the build");
    expect(getTask(db, titled.id).title).toBe("Short name");
    expect(listTasks(db).map((t) => t.title)).toEqual(["Short name", null, null]);
  });

  it("takes exactly 80 characters, and refuses a blank one, one over 80 and one with a line break, creating nothing", () => {
    const make = (title: string) => createTask(db, "d", home, "builder", undefined, "ready", undefined, [], title);
    expect(make("x".repeat(80)).title).toHaveLength(80);
    expect(() => make("   ")).toThrow(new TaskTitleError("The title is blank."));
    expect(() => make("x".repeat(81))).toThrow("The title has 81 characters. A task's title is one line of at most 80 characters.");
    expect(() => make("two\nlines")).toThrow("The title holds a line break. A task's title is one line of at most 80 characters.");
    expect(listTasks(db)).toHaveLength(1);
    // The store refuses what the check would let through.
    expect(() => db.prepare("UPDATE tasks SET title = ? WHERE id = 1").run("x".repeat(81))).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE tasks SET title = ' ' WHERE id = 1").run()).toThrow(/CHECK/);
  });

  it("names the task in dependency lists, the open asks, the paused tasks and the stats", () => {
    const a = createTask(db, LONG, home, "builder", undefined, "ready", undefined, [], "First");
    const b = createTask(db, "second", home, "builder", undefined, "ready", undefined, [a.id]);
    expect(listDependencies(db, b.id).map((d) => d.title)).toEqual(["First"]);
    claimNextReadyTask(db);
    askDeveloper(db, a.id, "q?");
    expect(listOpenAsks(db).map((q) => q.taskName)).toEqual(["First"]);
    closeTask(db, a.id, "done");
    const c = createTask(db, LONG, home, "builder", undefined, "ready", undefined, [], "Third");
    expect(claimNextReadyTask(db)?.id).toBe(b.id);
    expect(claimNextReadyTask(db)?.id).toBe(c.id);
    requestPause(db, c.id);
    pauseTask(db, c.id);
    expect(listPaused(db).map((p) => p.taskName)).toEqual(["Third"]);
    expect(flowStats(db).tasks.map((t) => t.title)).toEqual(["First"]);
  });

  it("changes at any time while the task is open, the description and the agent untouched; null removes it", () => {
    const task = createTask(db, "First line\nrest", home, "builder");
    claimNextReadyTask(db);
    const named = editTask(db, task.id, { title: " Named " }).task;
    expect(named).toMatchObject({ title: "Named", description: "First line\nrest", state: "doing", sessionId: getTask(db, task.id).sessionId });
    expect(() => editTask(db, task.id, { title: "x".repeat(81) })).toThrow(TaskTitleError);
    expect(() => editTask(db, task.id, { title: "" })).toThrow(TaskTitleError);
    expect(getTask(db, task.id).title).toBe("Named");
    // Another change leaves it as it is.
    expect(editTask(db, task.id, { model: "haiku" }).task.title).toBe("Named");
    expect(editTask(db, task.id, { title: null }).task.title).toBeNull();
    expect(taskName(getTask(db, task.id))).toBe("First line");
    failTask(db, task.id, "x");
    closeTask(db, task.id, "dropped");
    expect(() => editTask(db, task.id, { title: "Late" })).toThrow(TaskAlreadyClosedError);
  });

  it("is given by an agent creating a task or filing a triage task, and listed with the open triage tasks", () => {
    const caller = createTask(db, "caller", home, "builder");
    const made = createTaskForAgent(db, caller.id, { type: "builder", title: "Made", description: LONG });
    const filed = fileTriageTask(db, caller.id, LONG, "builder", undefined, "Filed");
    expect(made.title).toBe("Made");
    expect(filed).toMatchObject({ title: "Filed", triage: true });
    expect(listOpenTriage(db).map((t) => t.title)).toEqual(["Filed"]);
    expect(readTriage(db, filed.id)).toMatchObject({ title: "Filed", description: LONG });
    expect(() => createTaskForAgent(db, caller.id, { type: "builder", title: "x".repeat(81), description: "d" })).toThrow(TaskTitleError);
    expect(() => fileTriageTask(db, caller.id, "d", "builder", undefined, "x".repeat(81))).toThrow(TaskTitleError);
    expect(listTasks(db)).toHaveLength(3);
  });

  it("is added to an existing store by step 31: every task kept, none titled, a backup taken", () => {
    createTask(db, "old one", home, "builder");
    createTask(db, LONG, home, "builder");
    db.exec(BEFORE_TITLE);
    const before = db.prepare("SELECT * FROM tasks ORDER BY id").all();
    db.close();
    db = openDatabase();
    expect(version(db)).toBe(57);
    expect(db.prepare("SELECT * FROM tasks ORDER BY id").all()).toEqual(before.map((r) => ({ ...r, title: null, type: "builder", repository: null, permissions: null, conversation_tokens: null, limit_told_at: null, priority: 3, reopened_at: null })));
    expect(listTasks(db).map(taskName)).toEqual(["old one", `${LONG.slice(0, 79)}…`]);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("taskTitle", () => {
  it("is the first non-empty line, without a leading #, on one line", () => {
    expect(taskTitle("Fix the build")).toBe("Fix the build");
    expect(taskTitle("\n\n  ## Fix   the\tbuild  \nmore\n")).toBe("Fix the build");
    expect(taskTitle("C# is a language")).toBe("C# is a language");
  });
});

describe("the conversation", () => {
  type Db = ReturnType<typeof openDatabase>;
  const T = (n: number) => `2026-11-2${n}T10:00:00.000Z`;

  // A database at step 17 with asks interleaved across tasks:
  // 1 Done, two asks answered and delivered; 2 Ready, its answer not yet delivered;
  // 3 Attention, an answered ask then an open one; 4 Done with an open ask; 5 no ask.
  function makeV17Database(): void {
    const made = openDatabase();
    for (const d of ["delivered twice", "waiting to resume", "asking again", "closed while asking", "silent"]) {
      createTask(made, d, home, "builder");
    }
    made.close();
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(BACK_TO_ASKS);
    old.exec("ALTER TABLE tasks DROP COLUMN started_at"); // step 20
    old.exec(`UPDATE tasks SET state = 'done' WHERE id IN (1, 4);
      UPDATE tasks SET state = 'attention' WHERE id = 3;
      UPDATE tasks SET session_id = 's-' || id WHERE id < 5`);
    const ask = old.prepare(
      "INSERT INTO asks (task_id, question, created_at, answer, answered_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    ask.run(1, "first of 1?", T(0), "yes, 1", T(1), T(2)); //   ask 1
    ask.run(3, "first of 3?", T(0), "go on, 3", T(1), T(3)); // ask 2
    ask.run(1, "second of 1?\nwith a second line", T(3), "no, 1", T(4), T(5)); // ask 3
    ask.run(2, "only of 2?", T(4), "later, 2", T(5), null); // ask 4: answered, not delivered
    ask.run(4, "open of 4?", T(5), null, null, null); //       ask 5: its task closed
    ask.run(3, "open of 3?", T(6), null, null, null); //       ask 6
    old.exec("PRAGMA user_version = 17");
    old.close();
  }

  it("upgrades a step-17 database: every question, answer, time and delivery kept in order, labels unchanged, a backup taken", () => {
    makeV17Database();
    const old = new DatabaseSync(join(home, "sameboard.db"), { readOnly: true });
    const before = old.prepare("SELECT * FROM asks ORDER BY id").all() as Record<string, unknown>[];
    old.close();
    const db = openDatabase();
    expect(version(db)).toBe(57);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'asks'").get()).toBeUndefined();
    // Every ask is there, as its question and its answer, the question's id 2·ask − 1.
    expect(askRows(db)).toEqual(before.map((a) => ({ ...a, id: 2 * (a.id as number) - 1 })));
    // Each task's conversation, in order: question, answer, question…
    const said = (task: number) =>
      listConversation(db, task).map((m) => [m.kind, m.label, m.body, m.createdAt, m.deliveredAt]);
    expect(said(1)).toEqual([
      ["question", "1-1", "first of 1?", T(0), null],
      ["developer", null, "yes, 1", T(1), T(2)],
      ["question", "1-2", "second of 1?\nwith a second line", T(3), null],
      ["developer", null, "no, 1", T(4), T(5)],
    ]);
    expect(said(2)).toEqual([
      ["question", "2-1", "only of 2?", T(4), null],
      ["developer", null, "later, 2", T(5), null],
    ]);
    expect(said(3)).toEqual([
      ["question", "3-1", "first of 3?", T(0), null],
      ["developer", null, "go on, 3", T(1), T(3)],
      ["question", "3-2", "open of 3?", T(6), null],
    ]);
    expect(said(4)).toEqual([["question", "4-1", "open of 4?", T(5), null]]);
    expect(said(5)).toEqual([]);
    // Each answer answers its own question.
    for (const task of [1, 2, 3]) {
      const c = listConversation(db, task);
      for (let i = 1; i < c.length; i += 2) expect(c[i]!.answers).toBe(c[i - 1]!.id);
    }
    // The reads mean what the asks meant.
    expect(listAsksForTask(db, 1).map((a) => [askLabel(a), a.question, a.answer, a.answeredAt])).toEqual([
      ["1-1", "first of 1?", "yes, 1", T(1)],
      ["1-2", "second of 1?\nwith a second line", "no, 1", T(4)],
    ]);
    expect(listOpenAsks(db).map(askLabel)).toEqual(["3-2"]); // 4-1's task is closed
    expect(openAskFor(db, 4)).toMatchObject({ seq: 1, question: "open of 4?" });
    expect(findAskId(db, { taskId: 3, seq: 2 })).toBe(openAskFor(db, 3)!.id);
    db.exec("UPDATE tasks SET state = 'ready' WHERE id = 2"); // already Ready: the answer waits
    expect(claimNextReadyTask(db)).toMatchObject({
      id: 2,
      sessionId: "s-2",
      resume: { label: "2-1", question: "only of 2?", answer: "later, 2" },
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.close();
    const files = readdirSync(join(home, "backups"));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^sameboard-v17-\d{8}T\d{9}Z\.db$/);
    const copy = new DatabaseSync(join(home, "backups", files[0]!), { readOnly: true });
    expect(copy.prepare("SELECT * FROM asks ORDER BY id").all()).toEqual(before);
    copy.close();
  });

  it("answers a migrated open question and asks again, labels counting on", () => {
    makeV17Database();
    const db = openDatabase();
    answerQuestion(db, openAskFor(db, 3)!.id, "done, 3");
    expect(claimNextReadyTask(db)!.id).toBe(2); // the older answer first
    expect(claimNextReadyTask(db)!.resume?.label).toBe("3-2");
    expect(askLabel(askDeveloper(db, 3, "third of 3?"))).toBe("3-3");
    expect(listConversation(db, 3).map((m) => m.body)).toEqual([
      "first of 3?",
      "go on, 3",
      "open of 3?",
      "done, 3",
      "third of 3?",
    ]);
    db.close();
  });

  describe("the schema", () => {
    let db: Db;
    beforeEach(() => {
      db = openDatabase();
      createTask(db, "one", home, "builder");
      createTask(db, "two", home, "builder");
    });
    afterEach(() => db.close());
    const insert = (cols: string, values: string) => () => db.exec(`INSERT INTO messages (${cols}) VALUES (${values})`);

    it("refuses a second open question of one task, and allows one once the first is answered", () => {
      insert("task_id, kind, body", "1, 'question', 'a'")();
      expect(insert("task_id, kind, body", "1, 'question', 'b'")).toThrow(/at most one open question/);
      insert("task_id, kind, body", "1, 'note', 'notes do not count'")();
      insert("task_id, kind, body", "1, 'developer', 'neither does context'")();
      expect(insert("task_id, kind, body", "1, 'question', 'b'")).toThrow(/at most one open question/);
      insert("task_id, kind, body, answers", "1, 'developer', 'answer', 1")();
      insert("task_id, kind, body", "1, 'question', 'b'")();
    });

    it("refuses an answer to a question of another task, to no question, or a second answer", () => {
      insert("task_id, kind, body", "1, 'question', 'a'")();
      insert("task_id, kind, body", "1, 'note', 'n'")();
      expect(insert("task_id, kind, body, answers", "2, 'developer', 'x', 1")).toThrow(/its own task/);
      expect(insert("task_id, kind, body, answers", "1, 'developer', 'x', 2")).toThrow(/its own task/);
      expect(insert("task_id, kind, body, answers", "1, 'developer', 'x', 99")).toThrow(/its own task/);
      insert("task_id, kind, body, answers", "1, 'developer', 'x', 1")();
      expect(insert("task_id, kind, body, answers", "1, 'developer', 'y', 1")).toThrow(/UNIQUE/);
    });

    it("refuses an unknown kind, an empty body, an unknown task, and an answer or delivery on anything but a developer message", () => {
      expect(insert("task_id, kind, body", "1, 'shout', 'x'")).toThrow(/CHECK/);
      expect(insert("task_id, kind, body", "1, 'note', '  '")).toThrow(/CHECK/);
      expect(insert("task_id, kind, body", "99, 'note', 'x'")).toThrow(/FOREIGN KEY/);
      insert("task_id, kind, body", "1, 'question', 'a'")();
      expect(insert("task_id, kind, body, answers", "1, 'note', 'x', 1")).toThrow(/CHECK/);
      expect(insert("task_id, kind, body, delivered_at", "1, 'system', 'x', 'now'")).toThrow(/CHECK/);
      insert("task_id, kind, body, delivered_at", "1, 'developer', 'context, handed over', 'now'")();
    });

    it("refuses to change a message's task, kind or question, which would undo the rules", () => {
      insert("task_id, kind, body", "1, 'question', 'a'")();
      insert("task_id, kind, body, answers", "1, 'developer', 'x', 1")();
      expect(() => db.exec("UPDATE messages SET answers = NULL WHERE id = 2")).toThrow(/keeps its task/);
      expect(() => db.exec("UPDATE messages SET kind = 'question' WHERE id = 2")).toThrow(/keeps its task/);
      expect(() => db.exec("UPDATE messages SET task_id = 2 WHERE id = 1")).toThrow(/keeps its task/);
      db.exec("UPDATE messages SET delivered_at = 'now' WHERE id = 2");
    });
  });

  it("lists every message of a task in order, each kind as stored, and refuses an unknown task", () => {
    const db = openDatabase();
    createTask(db, "x", home, "builder");
    claimNextReadyTask(db);
    db.exec(`INSERT INTO messages (task_id, kind, body) VALUES (1, 'note', 'started'), (1, 'system', 'Paused by you')`);
    db.exec("INSERT INTO messages (task_id, kind, body) VALUES (1, 'developer', 'some context')");
    const q = askDeveloper(db, 1, "which?");
    answerQuestion(db, q.id, "that one");
    expect(listConversation(db, 1)).toMatchObject([
      { kind: "note", body: "started", label: null, answers: null, deliveredAt: null },
      { kind: "system", body: "Paused by you", label: null },
      { kind: "developer", body: "some context", answers: null, deliveredAt: null }, // asking stamps answers only
      { id: q.id, kind: "question", body: "which?", label: "1-1" },
      { kind: "developer", body: "that one", answers: q.id, deliveredAt: null },
    ]);
    expect(() => listConversation(db, 99)).toThrow(UnknownTaskError);
    db.close();
  });
});

describe("ask kinds", () => {
  const doingTask = (db: DatabaseSync) => {
    createTask(db, "x", home, "builder");
    return claimNextReadyTask(db)!.id;
  };

  it("stores the kind given, defaults to question, and every read carries it", () => {
    const db = openDatabase();
    const id = doingTask(db);
    expect(askDeveloper(db, id, "which?").kind).toBe("question");
    answerQuestion(db, openAskFor(db, id)!.id, "that");
    claimNextReadyTask(db);
    const plan = askDeveloper(db, id, "see the Plan", "plan");
    expect(plan.kind).toBe("plan");
    expect(openAskFor(db, id)?.kind).toBe("plan");
    expect(listOpenAsks(db).map((a) => a.kind)).toEqual(["plan"]);
    answerQuestion(db, plan.id, "Approved.");
    claimNextReadyTask(db);
    registerPullRequest(db, id, "https://github.com/o/r/pull/1");
    askDeveloper(db, id, "done, see the PR", "handback");
    expect(listAsksForTask(db, id).map((a) => a.kind)).toEqual(["question", "plan", "handback"]);
    expect(listConversation(db, id).map((m) => [m.kind, m.askKind])).toEqual([
      ["question", "question"],
      ["developer", null],
      ["question", "plan"],
      ["developer", null],
      ["question", "handback"],
    ]);
    db.close();
  });

  it("refuses an unknown kind and records nothing", () => {
    const db = openDatabase();
    const id = doingTask(db);
    expect(() => askDeveloper(db, id, "q", "review" as AskKind)).toThrow(UnknownAskKindError);
    expect(openAskFor(db, id)).toBeUndefined();
    expect(listTasks(db)[0]!.state).toBe("doing");
    db.close();
  });

  it("reads a question recorded before kinds existed as a question", () => {
    const db = openDatabase();
    const id = doingTask(db);
    db.exec(`INSERT INTO messages (task_id, kind, body) VALUES (${id}, 'question', 'old one')`);
    expect(db.prepare("SELECT ask_kind FROM messages").get()).toEqual({ ask_kind: null });
    expect(openAskFor(db, id)?.kind).toBe("question");
    expect(listConversation(db, id)[0]!.askKind).toBe("question");
    db.close();
  });

  it("lists the open asks of one kind, an ask from before kinds as a question, and refuses an unknown kind", () => {
    const db = openDatabase();
    askDeveloper(db, doingTask(db), "which?");
    askDeveloper(db, doingTask(db), "see the Plan", "plan");
    const handingBack = doingTask(db);
    registerPullRequest(db, handingBack, "https://github.com/o/r/pull/1");
    askDeveloper(db, handingBack, "done", "handback");
    const old = doingTask(db);
    db.exec(`INSERT INTO messages (task_id, kind, body) VALUES (${old}, 'question', 'old one')`);
    db.exec(`UPDATE tasks SET state = 'attention' WHERE id = ${old}`);
    askDeveloper(db, doingTask(db), "another Plan", "plan");
    const of = (kind?: AskKind) => listOpenAsks(db, kind).map((a) => a.question);
    expect(of()).toEqual(["which?", "see the Plan", "done", "old one", "another Plan"]);
    expect(of("question")).toEqual(["which?", "old one"]);
    expect(of("plan")).toEqual(["see the Plan", "another Plan"]);
    expect(of("handback")).toEqual(["done"]);
    expect(listOpenAsks(db, "question").map((a) => a.kind)).toEqual(["question", "question"]);
    expect(() => listOpenAsks(db, "review" as AskKind)).toThrow(UnknownAskKindError);
    db.close();
  });

  it("keeps a kind fixed, and gives one only to a question", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "see the Plan", "plan");
    expect(() => db.exec("UPDATE messages SET ask_kind = 'handback'")).toThrow(/keeps its task/);
    expect(() =>
      db.exec(`INSERT INTO messages (task_id, kind, body, ask_kind) VALUES (${id}, 'note', 'n', 'plan')`),
    ).toThrow(/CHECK/);
    expect(() =>
      db.exec(`INSERT INTO messages (task_id, kind, body, ask_kind) VALUES (${doingTask(db)}, 'question', 'q', 'review')`),
    ).toThrow(/CHECK/);
    db.close();
  });
});

describe("decisions on an ask", () => {
  const doingTask = (db: DatabaseSync) => {
    createTask(db, "x", home, "builder");
    return claimNextReadyTask(db)!.id;
  };
  const decision = (over: Partial<Decision> = {}): Decision => ({
    title: "Fruit",
    options: [{ label: "Apples" }, { label: "Pears" }],
    ...over,
  });

  it("stores them with the ask, and every read carries them", () => {
    const db = openDatabase();
    const id = doingTask(db);
    expect(askDeveloper(db, id, "two choices", "plan", TWO_DECISIONS).decisions).toEqual(TWO_DECISIONS);
    expect(openAskFor(db, id)?.decisions).toEqual(TWO_DECISIONS);
    expect(listOpenAsks(db)[0]!.decisions).toEqual(TWO_DECISIONS);
    tellTask(db, id, "in words");
    expect(listAsksForTask(db, id)[0]!.decisions).toEqual(TWO_DECISIONS);
    expect(listConversation(db, id).map((m) => m.decisions)).toEqual([TWO_DECISIONS, []]);
    db.close();
  });

  it("stores none for an ask without them, or with an empty list", () => {
    const db = openDatabase();
    for (const given of [undefined, []]) {
      expect(askDeveloper(db, doingTask(db), "q", "question", given).decisions).toEqual([]);
    }
    expect(db.prepare("SELECT DISTINCT decisions FROM messages").all()).toEqual([{ decisions: null }]);
    db.close();
  });

  it("accepts exactly the limits, and trims", () => {
    const db = openDatabase();
    const four = ["a", "b", "c", "d"].map((label) => ({ label, detail: "1\n2\n3\n4\n5" }));
    const most = Array.from({ length: 5 }, () => decision({ options: four, recommended: 4 }));
    expect(askDeveloper(db, doingTask(db), "q", "question", most).decisions).toEqual(most);
    const spaced = decision({ title: " Fruit ", options: [{ label: " Apples\n", detail: "  " }, { label: "Pears", detail: " ripe " }] });
    expect(askDeveloper(db, doingTask(db), "q", "question", [spaced]).decisions).toEqual([
      decision({ options: [{ label: "Apples" }, { label: "Pears", detail: "ripe" }] }),
    ]);
    db.close();
  });

  it.each<[string, Decision[], RegExp]>([
    ["six decisions", Array.from({ length: 6 }, () => decision()), /^6 decisions: an ask takes at most 5/],
    ["a blank title", [decision(), decision({ title: " " })], /^Decision 2: the title is empty/],
    ["a title of two lines", [decision({ title: "a\nb" })], /^Decision 1: the title has several lines/],
    ["one option", [decision({ options: [{ label: "a" }] })], /^Decision 1 has 1 option: give 2 to 4/],
    ["no option", [decision({ options: [] })], /^Decision 1 has 0 options: give 2 to 4/],
    ["five options", [decision({ options: ["a", "b", "c", "d", "e"].map((label) => ({ label })) })], /has 5 options/],
    ["a blank label", [decision({ options: [{ label: "a" }, { label: "" }] })], /^Decision 1, option 2: the label is empty/],
    ["a label of two lines", [decision({ options: [{ label: "a\r\nb" }, { label: "c" }] })], /option 1: the label has several lines/],
    ["the same label twice", [decision({ options: [{ label: "a" }, { label: " a " }] })], /option 2: the label is the same/],
    ["a detail of six lines", [decision({ options: [{ label: "a", detail: "1\n2\n3\n4\n5\n6" }, { label: "b" }] })], /6 lines, at most 5/],
    ["recommended 0", [decision({ recommended: 0 })], /recommended is 0, but it is an option's number, 1 to 2/],
    ["recommended 3 of 2", [decision({ recommended: 3 })], /recommended is 3/],
    ["recommended 1.5", [decision({ recommended: 1.5 })], /recommended is 1.5/],
  ])("refuses %s and records nothing", (_, decisions, message) => {
    const db = openDatabase();
    const id = doingTask(db);
    const call = () => askDeveloper(db, id, "q", "question", decisions);
    expect(call).toThrow(DecisionsError);
    expect(call).toThrow(message);
    expect(listConversation(db, id)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
    db.close();
  });

  it("keeps decisions fixed, and gives them only to a question", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "q", "question", TWO_DECISIONS);
    expect(() => db.exec("UPDATE messages SET decisions = NULL")).toThrow(/keeps its task/);
    expect(() => db.exec("UPDATE messages SET ask_kind = 'plan'")).toThrow(/keeps its task/);
    expect(() =>
      db.exec(`INSERT INTO messages (task_id, kind, body, decisions) VALUES (${id}, 'note', 'n', '[]')`),
    ).toThrow(/CHECK/);
    expect(() =>
      db.exec(`INSERT INTO messages (task_id, kind, body, decisions) VALUES (${doingTask(db)}, 'question', 'q', 'not json')`),
    ).toThrow(/CHECK/);
    db.close();
  });

  it("upgrades a database from just before, keeping its asks, with no decisions", () => {
    let db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "see the Plan", "plan");
    tellTask(db, id, "Approved.");
    claimNextReadyTask(db);
    registerPullRequest(db, id, "https://github.com/o/r/pull/1");
    askDeveloper(db, id, "done", "handback");
    db.exec(`${BEFORE_URGENT} DROP TRIGGER messages_fixed;
      ALTER TABLE messages DROP COLUMN decisions;
      CREATE TRIGGER messages_fixed BEFORE UPDATE OF task_id, kind, answers, ask_kind ON messages
      BEGIN SELECT RAISE(ABORT, 'a message keeps its task, kind and question'); END;
      DROP TABLE task_dependencies; PRAGMA user_version = 20`);
    const before = db.prepare("SELECT * FROM messages ORDER BY id").all();
    db.close();
    db = openDatabase();
    expect(version(db)).toBe(57);
    expect(db.prepare("SELECT * FROM messages ORDER BY id").all()).toEqual(before.map((r) => ({ ...r, decisions: null, urgent: 0, resumes: 0, seen_by: null, passed_at: null, recommendation: null, answered_by: null, verdict: null, sent_back: 0, passed_by_sameboard: 0 })));
    expect(listAsksForTask(db, id)).toMatchObject([
      { kind: "plan", question: "see the Plan", answer: "Approved.", decisions: [] },
      { kind: "handback", question: "done", answer: null, decisions: [] },
    ]);
    expect(() => db.exec("UPDATE messages SET decisions = '[]' WHERE kind = 'question'")).toThrow(/keeps its task/);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
    db.close();
  });

  describe("composeAnswer", () => {
    it("writes a sentence per decision, then the comment if there is one", () => {
      const sentences =
        "1. How the agent is nudged: A new nudge concept\n2. When CI counts as failed: As soon as any one check fails";
      expect(composeAnswer(TWO_DECISIONS, [2, 1])).toBe(sentences);
      expect(composeAnswer(TWO_DECISIONS, [2, 1], " \n")).toBe(sentences);
      expect(composeAnswer(TWO_DECISIONS, [2, 1], " and\nalso ")).toBe(`${sentences}\n\nComment: and\nalso`);
    });

    it("takes every recommended option, when every decision has one", () => {
      expect(composeAnswer(TWO_DECISIONS, "recommended")).toBe(
        "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: When all are done",
      );
      expect(() => composeAnswer([TWO_DECISIONS[0]!, decision()], "recommended")).toThrow(
        "Decision 2 (Fruit) has no recommended option.",
      );
    });
  });

  it("answers the open question with the picked options, and the task is ready", () => {
    const db = openDatabase();
    const id = doingTask(db);
    const ask = askDeveloper(db, id, "q", "question", TWO_DECISIONS);
    const answer = "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: Never\n\nComment: go";
    expect(tellTask(db, id, { picks: [1, 3], comment: "go" })).toMatchObject({
      outcome: "answered",
      label: `${id}-1`,
      answer,
      task: { state: "ready" },
    });
    expect(listConversation(db, id).at(-1)).toMatchObject({ kind: "developer", body: answer, answers: ask.id });
    db.close();
  });

  it("leaves out a decision without a choice when a comment speaks for it, and refuses it without one", () => {
    expect(composeAnswer(TWO_DECISIONS, [null, 3], "the first: neither")).toBe(
      "2. When CI counts as failed: Never\n\nComment: the first: neither",
    );
    expect(() => composeAnswer(TWO_DECISIONS, [null, 3])).toThrow(/Decision 1 \(How the agent is nudged\) has no choice/);
    expect(() => composeAnswer(TWO_DECISIONS, [null, null], "words")).toThrow(/No option is picked/);
    expect(() => composeAnswer(TWO_DECISIONS, [null], "words")).toThrow(/2 decisions, but 1 was picked/);
  });

  it("refuses picks made for a question that is no longer the one waiting, and takes them for the one that is", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "q", "question", TWO_DECISIONS);
    const stale = () => tellTask(db, id, { picks: [1, 1], ask: `${id}-2` });
    expect(stale).toThrow(AskNotWaitingError);
    expect(stale).toThrow(`Ask ${id}-2 is no longer waiting`);
    expect(listConversation(db, id)).toHaveLength(1);
    expect(tellTask(db, id, { picks: [1, 1], ask: `${id}-1` })).toMatchObject({ outcome: "answered" });
    // Answered: the task waits on nothing, and the same picks are now out of date.
    expect(() => tellTask(db, id, { picks: [1, 1], ask: `${id}-1` })).toThrow(AskNotWaitingError);
    expect(listConversation(db, id)).toHaveLength(2);
    db.close();
  });

  it("still takes any text as the answer, the options trapping nobody", () => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "q", "question", TWO_DECISIONS);
    expect(tellTask(db, id, "none of these")).toMatchObject({ outcome: "answered", answer: "none of these" });
    db.close();
  });

  it.each([
    ["too few picks", [1], /2 decisions, but 1 was picked/],
    ["too many picks", [1, 1, 1], /2 decisions, but 3 were picked/],
    ["an option that does not exist", [1, 4], /Decision 2 \(When CI counts as failed\) has no option 4: its options are 1 to 3/],
    ["option 0", [0, 1], /has no option 0/],
  ])("refuses %s and leaves the question open", (_, picks, message) => {
    const db = openDatabase();
    const id = doingTask(db);
    askDeveloper(db, id, "q", "question", TWO_DECISIONS);
    expect(() => tellTask(db, id, { picks, comment: "c" })).toThrow(message);
    expect(listConversation(db, id)).toHaveLength(1);
    expect(getTask(db, id).state).toBe("attention");
    db.close();
  });

  it("refuses picks on an ask without decisions and on a task that is not waiting, keeping nothing", () => {
    const db = openDatabase();
    const asking = doingTask(db);
    askDeveloper(db, asking, "q");
    expect(() => tellTask(db, asking, { picks: "recommended" })).toThrow(/no options to pick from/);
    expect(listConversation(db, asking)).toHaveLength(1);
    const working = doingTask(db);
    const call = () => tellTask(db, working, { picks: [1], comment: "c" });
    expect(call).toThrow(PicksError);
    expect(call).toThrow(`default#${working} is not waiting on a question`);
    expect(listConversation(db, working)).toEqual([]);
    db.close();
  });
});

describe("notes", () => {
  const notesOf = (db: ReturnType<typeof openDatabase>, id: number) =>
    listConversation(db, id).filter((m) => m.kind === "note").map((m) => m.body);
  const doing = (db: ReturnType<typeof openDatabase>) => {
    createTask(db, "x", home, "builder");
    return claimNextReadyTask(db)!.id;
  };

  it("adds a trimmed note at its place in the conversation, and changes nothing else", () => {
    const db = openDatabase();
    const id = doing(db);
    tellTask(db, id, "also this");
    expect(pauseTask(db, id)).toBeDefined();
    const before = db.prepare("SELECT * FROM tasks").all();
    addNote(db, id, "  Will do both.\n");
    expect(db.prepare("SELECT * FROM tasks").all()).toEqual(before);
    expect(undeliveredContext(db, id).map((m) => m.body)).toEqual(["also this"]);
    expect(listOpenAsks(db)).toEqual([]);
    askDeveloper(db, id, "Done?");
    expect(listConversation(db, id).map((m) => [m.kind, m.body, m.label, m.deliveredAt])).toEqual([
      ["developer", "also this", null, null],
      ["note", "Will do both.", null, null],
      ["question", "Done?", `${id}-1`, null],
    ]);
    db.close();
  });

  it(`takes a note of ${MAX_NOTE} characters once trimmed, and refuses a longer or an empty one`, () => {
    const db = openDatabase();
    const id = doing(db);
    addNote(db, id, ` ${"a".repeat(MAX_NOTE)} `);
    expect(() => addNote(db, id, "a".repeat(MAX_NOTE + 1))).toThrow(`The note is ${MAX_NOTE + 1} characters long; a note is at most ${MAX_NOTE} characters.`);
    expect(() => addNote(db, id, " \n ")).toThrow("The note is empty.");
    expect(notesOf(db, id)).toHaveLength(1);
    db.close();
  });

  it(`refuses the note after the ${MAX_NOTES_PER_TASK}th of a task, over its whole life, and not another task's`, () => {
    const db = openDatabase();
    const id = doing(db);
    for (let i = 0; i < MAX_NOTES_PER_TASK; i++) addNote(db, id, `n${i}`);
    expect(() => addNote(db, id, "one more")).toThrow(`already has ${MAX_NOTES_PER_TASK} notes`);
    failTask(db, id, "boom");
    retryTask(db, id, { fresh: true });
    expect(claimNextReadyTask(db)?.id).toBe(id);
    expect(() => addNote(db, id, "one more")).toThrow(NoteLimitError);
    expect(notesOf(db, id)).toHaveLength(MAX_NOTES_PER_TASK);
    addNote(db, doing(db), "mine");
    db.close();
  });

  it(`lets a lead write ${MAX_NOTES_PER_LEAD} notes, not one more, while another type still stops at ${MAX_NOTES_PER_TASK}`, () => {
    const db = openDatabase();
    const dir = mkdtempSync(join(tmpdir(), "sameboard-lead-"));
    const lead = createTask(db, "lead it", dir, "lead", undefined, "ready").id;
    expect(claimNextReadyTask(db)?.id).toBe(lead);
    for (let i = 0; i < MAX_NOTES_PER_TASK; i++) addNote(db, lead, `n${i}`);
    addNote(db, lead, "the 51st");
    for (let i = MAX_NOTES_PER_TASK + 1; i < MAX_NOTES_PER_LEAD; i++) addNote(db, lead, `n${i}`);
    expect(() => addNote(db, lead, "one more")).toThrow(`already has ${MAX_NOTES_PER_LEAD} notes`);
    expect(notesOf(db, lead)).toHaveLength(MAX_NOTES_PER_LEAD);
    const design = createTask(db, "design it", dir, "designer", undefined, "ready").id;
    expect(claimNextReadyTask(db)?.id).toBe(design);
    for (let i = 0; i < MAX_NOTES_PER_TASK; i++) addNote(db, design, `n${i}`);
    expect(() => addNote(db, design, "the 51st")).toThrow(`already has ${MAX_NOTES_PER_TASK} notes`);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is refused unless the task is doing", () => {
    const db = openDatabase();
    const refused = (id: number, state: string) =>
      expect(() => addNote(db, id, "n")).toThrow(`Task ${id} is ${state}, not doing, so its agent cannot add a note.`);
    const backlog = createTask(db, "b", home, "builder", undefined, "backlog").id;
    refused(backlog, "backlog");
    const taskId = doing(db);
    askDeveloper(db, taskId, "q");
    refused(taskId, "attention");
    tellTask(db, taskId, "go on");
    refused(taskId, "ready");
    claimNextReadyTask(db);
    failTask(db, taskId, "boom");
    refused(taskId, "failed");
    closeTask(db, taskId, "done");
    refused(taskId, "done");
    closeTask(db, backlog, "dropped");
    refused(backlog, "dropped");
    expect(() => addNote(db, 99, "n")).toThrow(UnknownTaskError);
    expect(notesOf(db, taskId)).toEqual([]);
    db.close();
  });
});
