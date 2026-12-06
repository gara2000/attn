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
import { BEFORE_EVERY_TYPED, BEFORE_TYPES } from "./asks.js";

let home: string;
let repo: string;
let plain: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-types-"));
  process.env.SWITCH_HOME = home;
  repo = join(home, "repo");
  plain = join(home, "plain");
  mkdirSync(join(repo, "sub"), { recursive: true });
  mkdirSync(plain);
  execFileSync("git", ["init", "-q", repo]);
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SWITCH_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const PR = "https://github.com/o/r/pull/1";
const feature = (dir = repo) => createTask(db, "build it", dir, "feature", undefined, "ready");
const doing = (id: number) => {
  // Only the task given is Ready, so the claim takes it.
  expect(claimNextReadyTask(db)).toMatchObject({ id });
};

describe("the types", () => {
  it("are known to the code: feature, with the code routine, a pull request and a branch; bugfix, as feature with its own routine; investigation, with a Findings doc and no branch; design, with a decision doc and no branch", () => {
    expect(TASK_TYPES.map((t) => t.name)).toEqual(["feature", "bugfix", "investigation", "design"]);
    expect(taskType("design")).toEqual({ name: "design", routine: "design", handsBack: "decision-doc", worktree: "detached", icon: "🧙" });
    expect(taskType("bugfix")).toEqual({ name: "bugfix", routine: "bugfix", handsBack: "pull-request", worktree: "branch", icon: "🧑‍🚒" });
    expect(taskType("investigation")).toEqual({
      name: "investigation",
      routine: "investigation",
      handsBack: "findings-doc",
      worktree: "detached",
      icon: "🕵️",
    });
    expect(taskType("feature")).toEqual({ name: "feature", routine: "code", handsBack: "pull-request", worktree: "branch", icon: "👷" });
    expect(taskType("nonsense")).toBeUndefined();
  });

  it("put each type's emoji before its name, and leave a name not known as it is", () => {
    expect(TASK_TYPES.map((t) => typeLabel(t.name))).toEqual(["👷 feature", "🧑‍🚒 bugfix", "🕵️ investigation", "🧙 design"]);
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
    expect(feature().type).toBe("feature");
    expect(getTask(db, 1).type).toBe("feature");
    expect(createTask(db, "why?", plain, "investigation").type).toBe("investigation");
    expect(feature(join(repo, "sub")).type).toBe("feature");
  });

  it("refuses a task with no type, naming the types, and creates nothing", () => {
    for (const none of [undefined, "", "  "]) {
      expect(() => createTask(db, "x", repo, none)).toThrow(TaskTypeRequiredError);
    }
    expect(() => createTask(db, "x", repo, undefined)).toThrow("A task needs a type. The types are: feature, bugfix, investigation, design.");
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
  });

  it("is refused by the store itself when a row has no type", () => {
    const id = feature().id;
    expect(() => db.prepare("UPDATE tasks SET type = NULL WHERE id = ?").run(id)).toThrow("a task has a type");
    expect(() =>
      db.prepare("INSERT INTO tasks (description, dir, state, project_id) VALUES ('x', ?, 'ready', 1)").run(repo),
    ).toThrow("a task has a type");
  });

  it("refuses an unknown type, naming the types, and creates nothing", () => {
    expect(() => createTask(db, "x", repo, "nonsense", undefined, "ready")).toThrow(UnknownTaskTypeError);
    expect(() => createTask(db, "x", repo, "nonsense", undefined, "ready")).toThrow(
      '"nonsense" is not a type of task. The types are: feature, bugfix, investigation, design.',
    );
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
  });

  it("refuses a feature task in a directory outside any git repository", () => {
    expect(() => feature(plain)).toThrow(TypeNeedsRepositoryError);
    expect(() => feature(plain)).toThrow(`${plain} is not in a git repository`);
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 0 });
  });

  it("makes an agent's create_task and file_triage give a type, with the same refusals", () => {
    const caller = createTask(db, "caller", repo, "feature").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "feature" }).type).toBe("feature");
    expect(() => createTaskForAgent(db, caller, { description: "untyped" })).toThrow(TaskTypeRequiredError);
    expect(() => createTaskForAgent(db, caller, { description: "x", type: "nonsense" })).toThrow(UnknownTaskTypeError);
    expect(() => createTaskForAgent(db, caller, { description: "x", dir: plain, type: "feature" })).toThrow(TypeNeedsRepositoryError);
    expect(fileTriageTask(db, caller, "a problem", "bugfix").type).toBe("bugfix");
    expect(() => fileTriageTask(db, caller, "a problem", undefined)).toThrow(TaskTypeRequiredError);
    expect(() => fileTriageTask(db, caller, "a problem", "nonsense")).toThrow(UnknownTaskTypeError);
  });
});

describe("the bugfix type", () => {
  it("is accepted wherever feature is: creation, an agent's create_task, edit before start; refused outside a repository", () => {
    const bugfix = (dir = repo) => createTask(db, "fix it", dir, "bugfix", undefined, "backlog");
    expect(bugfix().type).toBe("bugfix");
    expect(() => bugfix(plain)).toThrow(TypeNeedsRepositoryError);
    const caller = createTask(db, "caller", repo, "feature").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "bugfix" }).type).toBe("bugfix");
    const other = createTask(db, "x", repo, "feature", undefined, "backlog").id;
    editTask(db, other, { type: "bugfix" });
    expect(getTask(db, other).type).toBe("bugfix");
  });
});

describe("changing the type", () => {
  it("changes it until the task first starts, and never removes it", () => {
    const id = createTask(db, "x", repo, "feature", undefined, "backlog").id;
    expect(editTask(db, id, { type: "investigation" }).task.type).toBe("investigation");
    expect(() => editTask(db, id, { type: "" })).toThrow(TaskTypeRequiredError);
    expect(() => editTask(db, id, { type: null as unknown as string })).toThrow(TaskTypeRequiredError);
    expect(getTask(db, id).type).toBe("investigation");
    expect(editTask(db, id, { type: "feature" }).task.type).toBe("feature");
    // Other changes leave it alone.
    expect(editTask(db, id, { model: "opus" }).task.type).toBe("feature");
  });

  it("refuses an unknown type, and feature outside a repository", () => {
    const inRepo = createTask(db, "x", repo, "feature", undefined, "backlog").id;
    const outside = createTask(db, "y", plain, "investigation", undefined, "backlog").id;
    expect(() => editTask(db, inRepo, { type: "nonsense" })).toThrow(UnknownTaskTypeError);
    expect(() => editTask(db, outside, { type: "feature" })).toThrow(TypeNeedsRepositoryError);
    expect(getTask(db, inRepo).type).toBe("feature");
  });

  it("refuses any change once the task has started, saying why, even after a fresh retry", () => {
    const id = feature().id;
    doing(id);
    expect(() => editTask(db, id, { type: "bugfix" })).toThrow(TaskTypeFixedError);
    expect(() => editTask(db, id, { type: "bugfix" })).toThrow(`Task ${id} has started, so its type can no longer change`);
    failTask(db, id, "boom");
    retryTask(db, id, { fresh: true });
    expect(() => editTask(db, id, { type: "bugfix" })).toThrow(TaskTypeFixedError);
    expect(getTask(db, id).type).toBe("feature");
  });

  it("refuses a closed task, as any edit", () => {
    const id = createTask(db, "x", repo, "feature", undefined, "backlog").id;
    closeTask(db, id, "dropped");
    expect(() => editTask(db, id, { type: "feature" })).toThrow(TaskAlreadyClosedError);
  });
});

describe("the hand-back check", () => {
  it("refuses a feature task's hand-back with no pull request registered, naming what is missing", () => {
    const id = feature().id;
    doing(id);
    expect(() => askDeveloper(db, id, "done, please check", "handback")).toThrow(HandBackMissingError);
    expect(() => askDeveloper(db, id, "done, please check", "handback")).toThrow(
      "this is a feature task, and its hand-back needs a pull request, registered with the pull_request tool, and none is",
    );
    // Refused: nothing recorded, the task still Doing.
    expect(listOpenAsks(db)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("lets it through once a pull request is registered", () => {
    const id = feature().id;
    doing(id);
    registerPullRequest(db, id, PR);
    expect(askDeveloper(db, id, "done, please check", "handback").question).toBe("done, please check");
    expect(getTask(db, id).state).toBe("attention");
  });

  it("lets it through without one when impossible says why, and shows the reason with it", () => {
    const id = feature().id;
    doing(id);
    const ask = askDeveloper(db, id, "I could not finish", "handback", [], "  the repository has no remote  ");
    expect(ask.question).toBe("I could not finish\n\nHanded back without a pull request: the repository has no remote");
    expect(getTask(db, id).state).toBe("attention");
  });

  it("does not take a blank impossible as a reason", () => {
    const id = feature().id;
    doing(id);
    expect(() => askDeveloper(db, id, "done", "handback", [], "   ")).toThrow(HandBackMissingError);
  });

  it("never refuses a question or a plan, and refuses impossible on them", () => {
    const id = feature().id;
    doing(id);
    expect(() => askDeveloper(db, id, "which?", "question", [], "why")).toThrow(ImpossibleNotHandBackError);
    expect(() => askDeveloper(db, id, "plan", "plan", [], "why")).toThrow(ImpossibleNotHandBackError);
    expect(askDeveloper(db, id, "which?", "question").kind).toBe("question");
    const other = feature().id;
    closeTask(db, id, "done");
    doing(other);
    expect(askDeveloper(db, other, "the plan", "plan").kind).toBe("plan");
  });

});

describe("an investigation", () => {
  const investigation = (dir = repo) => createTask(db, "why?", dir, "investigation", undefined, "ready");

  it("is accepted in a directory outside any git repository, as at creation by an agent and on edit", () => {
    expect(investigation(plain).type).toBe("investigation");
    const caller = createTask(db, "caller", plain, "investigation", undefined, "backlog").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "investigation" }).type).toBe("investigation");
    expect(editTask(db, caller, { type: "investigation" }).task.type).toBe("investigation");
  });

  it("refuses a hand-back with no doc Findings on the task, naming what is missing", () => {
    const id = investigation().id;
    doing(id);
    expect(() => askDeveloper(db, id, "here is what I found", "handback")).toThrow(HandBackMissingError);
    expect(() => askDeveloper(db, id, "here is what I found", "handback")).toThrow(
      "this is an investigation task, and its hand-back needs a doc titled Findings on the task, written with doc_write, and there is none. Write it, then hand back again.",
    );
    // A doc with another title, or a project doc titled Findings, is not it.
    writeAgentDoc(db, id, "task", "Notes", "x");
    writeAgentDoc(db, id, "project", "Findings", "x");
    expect(() => askDeveloper(db, id, "here is what I found", "handback")).toThrow(HandBackMissingError);
    expect(listOpenAsks(db)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("lets the hand-back through once the task has a doc Findings, and never checks a plan", () => {
    const id = investigation().id;
    doing(id);
    expect(askDeveloper(db, id, "findings, with two tasks to approve", "plan").kind).toBe("plan");
    closeTask(db, id, "done");
    const other = investigation().id;
    doing(other);
    writeAgentDoc(db, other, "task", "Findings", "the answer");
    expect(askDeveloper(db, other, "done, see Findings", "handback").kind).toBe("handback");
    expect(getTask(db, other).state).toBe("attention");
  });

  it("lets it through without the doc when impossible says why", () => {
    const id = investigation().id;
    doing(id);
    const ask = askDeveloper(db, id, "I could not", "handback", [], "the repository is gone");
    expect(ask.question).toBe("I could not\n\nHanded back without a doc titled Findings: the repository is gone");
  });

  it("refuses a pull request at registration, registering nothing", () => {
    const id = investigation().id;
    doing(id);
    expect(() => registerPullRequest(db, id, PR)).toThrow(PullRequestNotExpectedError);
    expect(() => registerPullRequest(db, id, PR)).toThrow(
      "Not registered: this is an investigation task, which hands back a doc titled Findings, not a pull request.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM pull_requests").get()).toEqual({ n: 0 });
  });
});

describe("a design", () => {
  const design = (dir = repo) => createTask(db, "design tags", dir, "design", undefined, "ready");

  it("is accepted in a directory outside any git repository, as at creation by an agent and on edit", () => {
    expect(design(plain).type).toBe("design");
    const caller = createTask(db, "caller", plain, "investigation", undefined, "backlog").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "design" }).type).toBe("design");
    expect(editTask(db, caller, { type: "design" }).task.type).toBe("design");
  });

  it("refuses a hand-back with no decision doc on the task, naming what is missing", () => {
    const id = design().id;
    doing(id);
    expect(() => askDeveloper(db, id, "decided", "handback")).toThrow(
      "this is a design task, and its hand-back needs a doc titled Decision (or one whose title starts with ADR) on the task, written with doc_write, and there is none. Write it, then hand back again.",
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
    const id = design().id;
    doing(id);
    expect(askDeveloper(db, id, "the slices, to approve", "plan").kind).toBe("plan");
    closeTask(db, id, "done");
    const other = design().id;
    doing(other);
    writeAgentDoc(db, other, "task", title, "the decisions");
    expect(askDeveloper(db, other, "decided, see the doc", "handback").kind).toBe("handback");
    expect(getTask(db, other).state).toBe("attention");
  });

  it("lets it through without the doc when impossible says why", () => {
    const id = design().id;
    doing(id);
    const ask = askDeveloper(db, id, "I could not", "handback", [], "the developer stopped it");
    expect(ask.question).toBe(
      "I could not\n\nHanded back without a doc titled Decision (or one whose title starts with ADR): the developer stopped it",
    );
  });

  it("refuses a pull request at registration, registering nothing", () => {
    const id = design().id;
    doing(id);
    expect(() => registerPullRequest(db, id, PR)).toThrow(
      "Not registered: this is a design task, which hands back a doc titled Decision (or one whose title starts with ADR), not a pull request.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM pull_requests").get()).toEqual({ n: 0 });
  });
});

describe("the schema step giving every task a type", () => {
  it("gives a task with none feature when it worked on a branch or registered a pull request, investigation otherwise", () => {
    const onBranch = createTask(db, "on a branch", repo, "feature").id;
    const withPr = createTask(db, "with a pull request", repo, "feature").id;
    const plainTask = createTask(db, "no branch", plain, "investigation").id;
    const typed = createTask(db, "already typed", plain, "design").id;
    db.prepare("UPDATE tasks SET branch = 'switch/task-1' WHERE id = ?").run(onBranch);
    db.prepare("INSERT INTO pull_requests (task_id, url) VALUES (?, ?)").run(withPr, PR);
    db.exec(BEFORE_EVERY_TYPED);
    db.prepare("UPDATE tasks SET type = NULL WHERE id IN (?, ?, ?)").run(onBranch, withPr, plainTask);
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 33 });
    expect([onBranch, withPr, plainTask, typed].map((id) => getTask(db, id).type)).toEqual(["feature", "feature", "investigation", "design"]);
    expect(() => db.prepare("UPDATE tasks SET type = NULL WHERE id = ?").run(typed)).toThrow("a task has a type");
  });
});

describe("the schema step", () => {
  it("upgrades an existing store with a backup, its tasks kept and given a type", () => {
    createTask(db, "an old task", plain, "investigation");
    const before = db.prepare("SELECT * FROM tasks").all();
    db.exec(BEFORE_TYPES);
    db.close();

    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 33 });
    expect(db.prepare("SELECT * FROM tasks").all()).toEqual(before);
    expect(getTask(db, 1).type).toBe("investigation");
    const backups = readdirSync(join(home, "backups"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^switch-v24-\d{8}T\d{9}Z\.db$/);
  });
});
