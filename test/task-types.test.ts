// The type of a task (ADR 0008, decisions 1, 2, 5, 9): stored, set and changed with
// its refusals, and the check of a typed task's hand-back.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  editTask,
  fileTriageTask,
  getTask,
  HandBackMissingError,
  ImpossibleNotHandBackError,
  PullRequestNotExpectedError,
  RENAMED_TYPES,
  RenamedTaskTypeError,
  writeAgentDoc,
  inGitRepository,
  listOpenAsks,
  openDatabase,
  registerPullRequest,
  retryTask,
  failTask,
  TASK_TYPES,
  TaskAlreadyClosedError,
  TaskTypeFixedError,
  TaskTypeRequiredError,
  taskType,
  typeLabel,
  TypeNeedsRepositoryError,
  UnknownTaskTypeError,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_EVERY_TYPED, BEFORE_ROLE_NAMES, BEFORE_TYPES } from "./asks.js";

let home: string;
let repo: string;
let plain: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-types-"));
  process.env.SAMEBOARD_HOME = home;
  repo = join(home, "repo");
  plain = join(home, "plain");
  mkdirSync(join(repo, "sub"), { recursive: true });
  mkdirSync(plain);
  execFileSync("git", ["init", "-q", repo]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const PR = "https://github.com/o/r/pull/1";
const builder = (dir = repo) => createTask(db, "build it", dir, "builder", undefined, "ready");
const doing = (id: number) => {
  // Only the task given is Ready, so the claim takes it.
  expect(claimNextReadyTask(db)).toMatchObject({ id });
};

describe("the types", () => {
  it("are known to the code: builder, with the code routine, a pull request and a branch; fixer, as builder with its own routine; investigator, with a Findings doc and no branch; designer, with a decision doc and no branch; lead, with a Brief and no branch", () => {
    expect(TASK_TYPES.map((t) => t.name)).toEqual(["builder", "fixer", "investigator", "designer", "lead", "human"]);
    // The developer's own type (ADR 0018): no routine, hand-back or worktree.
    expect(taskType("human")).toEqual({ name: "human", icon: "🙋", developer: true });
    expect(taskType("lead")).toEqual({ name: "lead", routine: "lead", handsBack: "brief-doc", worktree: "detached", icon: "🧑‍✈️", leads: true });
    expect(taskType("designer")).toEqual({ name: "designer", routine: "design", handsBack: "decision-doc", worktree: "detached", icon: "🧙" });
    expect(taskType("fixer")).toEqual({ name: "fixer", routine: "bugfix", handsBack: "pull-request", worktree: "branch", icon: "🧑‍🚒" });
    expect(taskType("investigator")).toEqual({
      name: "investigator",
      routine: "investigation",
      handsBack: "findings-doc",
      worktree: "detached",
      icon: "🕵️",
    });
    expect(taskType("builder")).toEqual({ name: "builder", routine: "code", handsBack: "pull-request", worktree: "branch", icon: "👷" });
    expect(taskType("nonsense")).toBeUndefined();
  });

  it("put each type's emoji before its name, and leave a name not known as it is", () => {
    expect(TASK_TYPES.map((t) => typeLabel(t.name))).toEqual(["👷 builder", "🧑‍🚒 fixer", "🕵️ investigator", "🧙 designer", "🧑‍✈️ lead", "🙋 human"]);
    expect(typeLabel("nonsense")).toBe("nonsense");
  });

  it("tells a directory in a git repository, a subdirectory or a worktree's, from one in none", () => {
    expect(inGitRepository(repo)).toBe(true);
    expect(inGitRepository(join(repo, "sub"))).toBe(true);
    expect(inGitRepository(plain)).toBe(false);
  });
});

describe("setting the type", () => {
  it("stores the type given at creation", () => {
    expect(builder().type).toBe("builder");
    expect(getTask(db, 1).type).toBe("builder");
    expect(createTask(db, "why?", plain, "investigator").type).toBe("investigator");
    expect(builder(join(repo, "sub")).type).toBe("builder");
  });

  it("refuses a task with no type, naming the types, and creates nothing", () => {
    for (const none of [undefined, "", "  "]) {
      expect(() => createTask(db, "x", repo, none)).toThrow(TaskTypeRequiredError);
    }
    expect(() => createTask(db, "x", repo, undefined)).toThrow("A task needs a type. The types are: builder, fixer, investigator, designer, lead, human.");
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
  });

  it("is refused by the store itself when a row has no type", () => {
    const id = builder().id;
    expect(() => db.prepare("UPDATE tasks SET type = NULL WHERE id = ?").run(id)).toThrow("a task has a type");
    expect(() =>
      db.prepare("INSERT INTO tasks (description, dir, state, project_id) VALUES ('x', ?, 'ready', 1)").run(repo),
    ).toThrow("a task has a type");
  });

  it("refuses an unknown type, naming the types, and creates nothing", () => {
    expect(() => createTask(db, "x", repo, "nonsense", undefined, "ready")).toThrow(UnknownTaskTypeError);
    expect(() => createTask(db, "x", repo, "nonsense", undefined, "ready")).toThrow(
      '"nonsense" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.',
    );
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
  });

  it("refuses a builder task in a directory outside any git repository", () => {
    expect(() => builder(plain)).toThrow(TypeNeedsRepositoryError);
    expect(() => builder(plain)).toThrow(`${plain} is not in a git repository`);
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
  });

  it("makes an agent's create_task and file_triage give a type, with the same refusals", () => {
    const caller = createTask(db, "caller", repo, "builder").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "builder" }).type).toBe("builder");
    expect(() => createTaskForAgent(db, caller, { description: "untyped" })).toThrow(TaskTypeRequiredError);
    expect(() => createTaskForAgent(db, caller, { description: "x", type: "nonsense" })).toThrow(UnknownTaskTypeError);
    expect(() => createTaskForAgent(db, caller, { description: "x", dir: plain, type: "builder" })).toThrow(TypeNeedsRepositoryError);
    expect(fileTriageTask(db, caller, "a problem", "fixer").type).toBe("fixer");
    expect(() => fileTriageTask(db, caller, "a problem", undefined)).toThrow(TaskTypeRequiredError);
    expect(() => fileTriageTask(db, caller, "a problem", "nonsense")).toThrow(UnknownTaskTypeError);
  });
});

describe("the fixer type", () => {
  it("is accepted wherever feature is: creation, an agent's create_task, edit before start; refused outside a repository", () => {
    const bugfix = (dir = repo) => createTask(db, "fix it", dir, "fixer", undefined, "backlog");
    expect(bugfix().type).toBe("fixer");
    expect(() => bugfix(plain)).toThrow(TypeNeedsRepositoryError);
    const caller = createTask(db, "caller", repo, "builder").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "fixer" }).type).toBe("fixer");
    const other = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    editTask(db, other, { type: "fixer" });
    expect(getTask(db, other).type).toBe("fixer");
  });
});

describe("changing the type", () => {
  it("changes it until the task first starts, and never removes it", () => {
    const id = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    expect(editTask(db, id, { type: "investigator" }).task.type).toBe("investigator");
    expect(() => editTask(db, id, { type: "" })).toThrow(TaskTypeRequiredError);
    expect(() => editTask(db, id, { type: null as unknown as string })).toThrow(TaskTypeRequiredError);
    expect(getTask(db, id).type).toBe("investigator");
    expect(editTask(db, id, { type: "builder" }).task.type).toBe("builder");
    // Other changes leave it alone.
    expect(editTask(db, id, { model: "opus" }).task.type).toBe("builder");
  });

  it("refuses an unknown type, and feature outside a repository", () => {
    const inRepo = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    const outside = createTask(db, "y", plain, "investigator", undefined, "backlog").id;
    expect(() => editTask(db, inRepo, { type: "nonsense" })).toThrow(UnknownTaskTypeError);
    expect(() => editTask(db, outside, { type: "builder" })).toThrow(TypeNeedsRepositoryError);
    expect(getTask(db, inRepo).type).toBe("builder");
  });

  it("refuses any change once the task has started, saying why, even after a fresh retry", () => {
    const id = builder().id;
    doing(id);
    expect(() => editTask(db, id, { type: "fixer" })).toThrow(TaskTypeFixedError);
    expect(() => editTask(db, id, { type: "fixer" })).toThrow(`Task ${id} has started, so its type can no longer change`);
    failTask(db, id, "boom");
    retryTask(db, id, { fresh: true });
    expect(() => editTask(db, id, { type: "fixer" })).toThrow(TaskTypeFixedError);
    expect(getTask(db, id).type).toBe("builder");
  });

  it("refuses a closed task, as any edit", () => {
    const id = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    closeTask(db, id, "dropped");
    expect(() => editTask(db, id, { type: "builder" })).toThrow(TaskAlreadyClosedError);
  });
});

describe("the hand-back check", () => {
  it("refuses a builder task's hand-back with no pull request registered, naming what is missing", () => {
    const id = builder().id;
    doing(id);
    expect(() => askDeveloper(db, id, "done, please check", "handback")).toThrow(HandBackMissingError);
    expect(() => askDeveloper(db, id, "done, please check", "handback")).toThrow(
      "this is a builder task, and its hand-back needs a pull request, registered with the pull_request tool, and none is",
    );
    // Refused: nothing recorded, the task still Doing.
    expect(listOpenAsks(db)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("lets it through once a pull request is registered", () => {
    const id = builder().id;
    doing(id);
    registerPullRequest(db, id, PR);
    expect(askDeveloper(db, id, "done, please check", "handback").question).toBe("done, please check");
    expect(getTask(db, id).state).toBe("attention");
  });

  it("lets it through without one when impossible says why, and shows the reason with it", () => {
    const id = builder().id;
    doing(id);
    const ask = askDeveloper(db, id, "I could not finish", "handback", [], "  the repository has no remote  ");
    expect(ask.question).toBe("I could not finish\n\nHanded back without a pull request: the repository has no remote");
    expect(getTask(db, id).state).toBe("attention");
  });

  it("does not take a blank impossible as a reason", () => {
    const id = builder().id;
    doing(id);
    expect(() => askDeveloper(db, id, "done", "handback", [], "   ")).toThrow(HandBackMissingError);
  });

  it("never refuses a question or a plan, and refuses impossible on them", () => {
    const id = builder().id;
    doing(id);
    expect(() => askDeveloper(db, id, "which?", "question", [], "why")).toThrow(ImpossibleNotHandBackError);
    expect(() => askDeveloper(db, id, "plan", "plan", [], "why")).toThrow(ImpossibleNotHandBackError);
    expect(askDeveloper(db, id, "which?", "question").kind).toBe("question");
    const other = builder().id;
    closeTask(db, id, "done");
    doing(other);
    expect(askDeveloper(db, other, "the plan", "plan").kind).toBe("plan");
  });

});

describe("an investigator", () => {
  const investigator = (dir = repo) => createTask(db, "why?", dir, "investigator", undefined, "ready");

  it("is accepted in a directory outside any git repository, as at creation by an agent and on edit", () => {
    expect(investigator(plain).type).toBe("investigator");
    const caller = createTask(db, "caller", plain, "investigator", undefined, "backlog").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "investigator" }).type).toBe("investigator");
    expect(editTask(db, caller, { type: "investigator" }).task.type).toBe("investigator");
  });

  it("refuses a hand-back with no doc Findings on the task, naming what is missing", () => {
    const id = investigator().id;
    doing(id);
    expect(() => askDeveloper(db, id, "here is what I found", "handback")).toThrow(HandBackMissingError);
    expect(() => askDeveloper(db, id, "here is what I found", "handback")).toThrow(
      "this is an investigator task, and its hand-back needs a doc titled Findings on the task, written with doc_write, and there is none. Write it, then hand back again.",
    );
    // A doc with another title, or a project doc titled Findings, is not it.
    writeAgentDoc(db, id, "task", "Notes", "x");
    writeAgentDoc(db, id, "project", "Findings", "x");
    expect(() => askDeveloper(db, id, "here is what I found", "handback")).toThrow(HandBackMissingError);
    expect(listOpenAsks(db)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("lets the hand-back through once the task has a doc Findings, and never checks a plan", () => {
    const id = investigator().id;
    doing(id);
    expect(askDeveloper(db, id, "findings, with two tasks to approve", "plan").kind).toBe("plan");
    closeTask(db, id, "done");
    const other = investigator().id;
    doing(other);
    writeAgentDoc(db, other, "task", "Findings", "the answer");
    expect(askDeveloper(db, other, "done, see Findings", "handback").kind).toBe("handback");
    expect(getTask(db, other).state).toBe("attention");
  });

  it("lets it through without the doc when impossible says why", () => {
    const id = investigator().id;
    doing(id);
    const ask = askDeveloper(db, id, "I could not", "handback", [], "the repository is gone");
    expect(ask.question).toBe("I could not\n\nHanded back without a doc titled Findings: the repository is gone");
  });

  it("refuses a pull request at registration, registering nothing", () => {
    const id = investigator().id;
    doing(id);
    expect(() => registerPullRequest(db, id, PR)).toThrow(PullRequestNotExpectedError);
    expect(() => registerPullRequest(db, id, PR)).toThrow(
      "Not registered: this is an investigator task, which hands back a doc titled Findings, not a pull request.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM pull_requests").get()).toEqual({ n: 0 });
  });
});

describe("a designer", () => {
  const designer = (dir = repo) => createTask(db, "design tags", dir, "designer", undefined, "ready");

  it("is accepted in a directory outside any git repository, as at creation by an agent and on edit", () => {
    expect(designer(plain).type).toBe("designer");
    const caller = createTask(db, "caller", plain, "investigator", undefined, "backlog").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "designer" }).type).toBe("designer");
    expect(editTask(db, caller, { type: "designer" }).task.type).toBe("designer");
  });

  it("refuses a hand-back with no decision doc on the task, naming what is missing", () => {
    const id = designer().id;
    doing(id);
    expect(() => askDeveloper(db, id, "decided", "handback")).toThrow(
      "this is a designer task, and its hand-back needs a doc titled Decision (or one whose title starts with ADR) on the task, written with doc_write, and there is none. Write it, then hand back again.",
    );
    // Another title, a title only containing ADR or in another case, or a project doc, is not it.
    writeAgentDoc(db, id, "task", "Plan", "x");
    writeAgentDoc(db, id, "task", "My ADR", "x");
    writeAgentDoc(db, id, "task", "adr 0009 tags", "x");
    writeAgentDoc(db, id, "task", "Decisions", "x");
    writeAgentDoc(db, id, "project", "Decision", "x");
    writeAgentDoc(db, id, "project", "ADR 0010 tags", "x");
    expect(() => askDeveloper(db, id, "decided", "handback")).toThrow(HandBackMissingError);
    expect(listOpenAsks(db)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it.each(["Decision", "ADR 0009 Tags"])("lets the hand-back through once the task has a doc %s, and never checks a plan", (title) => {
    const id = designer().id;
    doing(id);
    expect(askDeveloper(db, id, "the slices, to approve", "plan").kind).toBe("plan");
    closeTask(db, id, "done");
    const other = designer().id;
    doing(other);
    writeAgentDoc(db, other, "task", title, "the decisions");
    expect(askDeveloper(db, other, "decided, see the doc", "handback").kind).toBe("handback");
    expect(getTask(db, other).state).toBe("attention");
  });

  it("lets it through without the doc when impossible says why", () => {
    const id = designer().id;
    doing(id);
    const ask = askDeveloper(db, id, "I could not", "handback", [], "the developer stopped it");
    expect(ask.question).toBe(
      "I could not\n\nHanded back without a doc titled Decision (or one whose title starts with ADR): the developer stopped it",
    );
  });

  it("refuses a pull request at registration, registering nothing", () => {
    const id = designer().id;
    doing(id);
    expect(() => registerPullRequest(db, id, PR)).toThrow(
      "Not registered: this is a designer task, which hands back a doc titled Decision (or one whose title starts with ADR), not a pull request.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM pull_requests").get()).toEqual({ n: 0 });
  });
});

describe("the schema step giving every task a type", () => {
  it("gives a task with none builder when it worked on a branch or registered a pull request, investigator otherwise", () => {
    const onBranch = createTask(db, "on a branch", repo, "builder").id;
    const withPr = createTask(db, "with a pull request", repo, "builder").id;
    const plainTask = createTask(db, "no branch", plain, "investigator").id;
    const typed = createTask(db, "already typed", plain, "designer").id;
    db.prepare("UPDATE tasks SET branch = 'switch/task-1' WHERE id = ?").run(onBranch);
    db.prepare("INSERT INTO pull_requests (task_id, url) VALUES (?, ?)").run(withPr, PR);
    db.exec(BEFORE_EVERY_TYPED);
    db.prepare("UPDATE tasks SET type = NULL WHERE id IN (?, ?, ?)").run(onBranch, withPr, plainTask);
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect([onBranch, withPr, plainTask, typed].map((id) => getTask(db, id).type)).toEqual(["builder", "builder", "investigator", "designer"]);
    expect(() => db.prepare("UPDATE tasks SET type = NULL WHERE id = ?").run(typed)).toThrow("a task has a type");
  });
});

describe("a lead", () => {
  const lead = (dir = repo) => createTask(db, "lead tags", dir, "lead", undefined, "ready");

  it("is accepted in a directory outside any git repository, as at creation by an agent and on edit", () => {
    expect(lead(plain).type).toBe("lead");
    const caller = createTask(db, "caller", plain, "investigator", undefined, "backlog").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "lead" }).type).toBe("lead");
    expect(editTask(db, caller, { type: "lead" }).task.type).toBe("lead");
  });

  it("refuses a hand-back with no doc Brief on the task, naming it, and never checks a plan", () => {
    const id = lead().id;
    doing(id);
    expect(askDeveloper(db, id, "the Brief, to approve", "plan").kind).toBe("plan");
    closeTask(db, id, "done");
    const other = lead().id;
    doing(other);
    expect(() => askDeveloper(db, other, "scoped", "handback")).toThrow(
      "this is a lead task, and its hand-back needs a doc titled Brief on the task, written with doc_write, and there is none. Write it, then hand back again.",
    );
    // Another title, another case, or a project doc, is not it.
    writeAgentDoc(db, other, "task", "Decision", "x");
    writeAgentDoc(db, other, "task", "brief", "x");
    writeAgentDoc(db, other, "project", "Brief", "x");
    expect(() => askDeveloper(db, other, "scoped", "handback")).toThrow(HandBackMissingError);
    expect(getTask(db, other).state).toBe("doing");
    writeAgentDoc(db, other, "task", "Brief", "the scope");
    expect(askDeveloper(db, other, "scoped, see the doc", "handback").kind).toBe("handback");
    expect(getTask(db, other).state).toBe("attention");
  });

  it("refuses a pull request at registration, registering nothing", () => {
    const id = lead().id;
    doing(id);
    expect(() => registerPullRequest(db, id, PR)).toThrow(
      "Not registered: this is a lead task, which hands back a doc titled Brief, not a pull request.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM pull_requests").get()).toEqual({ n: 0 });
  });
});

describe("the schema step", () => {
  it("upgrades an existing store with a backup, its tasks kept and given a type", () => {
    createTask(db, "an old task", plain, "investigator");
    const before = db.prepare("SELECT * FROM tasks").all();
    db.exec(BEFORE_TYPES);
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT * FROM tasks").all()).toEqual(before);
    expect(getTask(db, 1).type).toBe("investigator");
    const backups = readdirSync(join(home, "backups"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^sameboard-v24-\d{8}T\d{9}Z\.db$/);
  });
});

describe("the types named after roles (task 136)", () => {
  it("renames each old name, keeping each type's routine", () => {
    expect(RENAMED_TYPES).toEqual({ feature: "builder", bugfix: "fixer", investigation: "investigator", design: "designer" });
    expect(Object.values(RENAMED_TYPES).map((name) => taskType(name)?.routine)).toEqual(["code", "bugfix", "investigation", "design"]);
    for (const old of Object.keys(RENAMED_TYPES)) expect(taskType(old)).toBeUndefined();
  });

  it.each(Object.entries(RENAMED_TYPES))("refuses the old name %s everywhere a type is given, naming %s", (old, renamed) => {
    const message = `"${old}" is no longer a type of task: it was renamed "${renamed}". The types are: builder, fixer, investigator, designer, lead, human.`;
    // file_triage is not offered the developer's own type (ADR 0018, m10); create_task is (slice H).
    const toAgent = `"${old}" is no longer a type of task: it was renamed "${renamed}". The types are: builder, fixer, investigator, designer, lead.`;
    expect(() => createTask(db, "x", repo, old, undefined, "backlog")).toThrow(RenamedTaskTypeError);
    expect(() => createTask(db, "x", repo, old, undefined, "backlog")).toThrow(message);
    const caller = createTask(db, "caller", repo, "builder", undefined, "backlog").id;
    expect(() => createTaskForAgent(db, caller, { description: "x", type: old })).toThrow(message);
    expect(() => fileTriageTask(db, caller, "x", old)).toThrow(toAgent);
    expect(() => editTask(db, caller, { type: old })).toThrow(message);
    // Still an unknown type to every place that catches one.
    expect(() => editTask(db, caller, { type: old })).toThrow(UnknownTaskTypeError);
    expect(getTask(db, caller).type).toBe("builder");
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 1 });
  });

  it("migrates a store with tasks of the old names, open and closed, in one step with a backup", () => {
    const names = ["builder", "fixer", "investigator", "designer"];
    for (const name of names) createTask(db, `open ${name}`, repo, name, undefined, "backlog");
    for (const name of names) closeTask(db, createTask(db, `closed ${name}`, repo, name, undefined, "backlog").id, "dropped");
    createTask(db, "untyped", plain, "investigator", undefined, "backlog");
    db.exec(BEFORE_ROLE_NAMES);
    // A task from before types: step 34 gives it one.
    db.exec("UPDATE tasks SET type = NULL WHERE description = 'untyped'");
    const old = (db.prepare("SELECT type FROM tasks ORDER BY id").all() as { type: string | null }[]).map((r) => r.type);
    expect(old).toEqual(["feature", "bugfix", "investigation", "design", "feature", "bugfix", "investigation", "design", null]);
    const before = db.prepare("SELECT id, state, description FROM tasks ORDER BY id").all();
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT id, state, description FROM tasks ORDER BY id").all()).toEqual(before);
    expect([...Array(9).keys()].map((i) => getTask(db, i + 1).type)).toEqual([...names, ...names, "investigator"]);
    const backups = readdirSync(join(home, "backups"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^sameboard-v32-\d{8}T\d{9}Z\.db$/);
  });
});
