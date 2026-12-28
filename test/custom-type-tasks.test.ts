// A task of a custom type (slice B of custom-agents#281, task 300; ADR 0016): accepted on
// a task, its hand-back checked, the pull_request tool refused on a doc type, the guards on
// removing a type and changing what it hands back, and the refusal to reopen a task whose
// type was removed (decision 6a).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  editTask,
  getTask,
  HandBackMissingError,
  listConversation,
  listOpenAsks,
  openDatabase,
  PullRequestNotExpectedError,
  registerPullRequest,
  reopenPreview,
  recordPullRequestStatus,
  reopenTask,
  tasksClosableByMerge,
  TypeGoneError,
  TypeNeedsRepositoryError,
  UnknownTaskTypeError,
  writeAgentDoc,
} from "../src/core/index.js";
import { addCustomType, CustomTypeError, editCustomType, removeCustomType } from "../src/core/custom-types.js";
import { addReleaser, addReviewer } from "./custom-type-samples.js";
import { RUN_HOME } from "./run-home.js";

let home: string;
let repo: string;
let plain: string;
let db: DatabaseSync;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-custom-tasks-"));
  process.env.SAMEBOARD_HOME = home;
  repo = join(home, "repo");
  plain = join(home, "plain");
  mkdirSync(repo);
  mkdirSync(plain);
  execFileSync("git", ["init", "-q", repo]);
  db = openDatabase();
  addReviewer(db);
  addReleaser(db);
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const PR = "https://github.com/o/r/pull/1";
const doing = (id: number) => {
  expect(claimNextReadyTask(db)).toMatchObject({ id });
};
const reviewer = (dir = repo) => createTask(db, "review it", dir, "reviewer", undefined, "ready");
const releaser = (dir = repo) => createTask(db, "release it", dir, "releaser", undefined, "ready");

describe("a custom type on a task", () => {
  it("is accepted at creation and on edit, from a repository or, for a doc type, any directory", () => {
    expect(reviewer().type).toBe("reviewer");
    expect(reviewer(plain).type).toBe("reviewer");
    expect(releaser().type).toBe("releaser");
    const id = createTask(db, "x", repo, "builder", undefined, "backlog").id;
    expect(editTask(db, id, { type: "releaser" }).task.type).toBe("releaser");
    expect(editTask(db, id, { type: "reviewer" }).task.type).toBe("reviewer");
  });

  it("refuses a pull request type outside a git repository, as builder, at creation and on edit", () => {
    expect(() => releaser(plain)).toThrow(TypeNeedsRepositoryError);
    expect(() => releaser(plain)).toThrow("A releaser task works in a git worktree on its own branch");
    const id = createTask(db, "x", plain, "investigator", undefined, "backlog").id;
    expect(() => editTask(db, id, { type: "releaser" })).toThrow(TypeNeedsRepositoryError);
    expect(getTask(db, id).type).toBe("investigator");
  });

  it("refuses a name no type has", () => {
    expect(() => createTask(db, "x", repo, "nosuch")).toThrow(UnknownTaskTypeError);
  });

  it("is accepted from an agent's create_task too", () => {
    const caller = createTask(db, "caller", repo, "builder", undefined, "backlog").id;
    expect(createTaskForAgent(db, caller, { description: "typed", type: "reviewer", title: "R" }).type).toBe("reviewer");
  });
});

describe("a doc type's hand-back", () => {
  it("is refused while the task has no doc titled exactly as the type says, naming it; a project doc or another case is not it", () => {
    const id = reviewer().id;
    doing(id);
    expect(() => askDeveloper(db, id, "reviewed", "handback")).toThrow(HandBackMissingError);
    expect(() => askDeveloper(db, id, "reviewed", "handback")).toThrow(
      "this is a reviewer task, and its hand-back needs a doc titled Review on the task, written with doc_write, and there is none.",
    );
    writeAgentDoc(db, id, "task", "review", "x");
    writeAgentDoc(db, id, "project", "Review", "x");
    expect(() => askDeveloper(db, id, "reviewed", "handback")).toThrow(HandBackMissingError);
    expect(listOpenAsks(db)).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("is accepted with the doc", () => {
    const id = reviewer().id;
    doing(id);
    writeAgentDoc(db, id, "task", "Review", "looks good");
    expect(askDeveloper(db, id, "reviewed, see Review", "handback").kind).toBe("handback");
    expect(getTask(db, id).state).toBe("attention");
  });

  it("is let through without the doc when impossible says why", () => {
    const id = reviewer().id;
    doing(id);
    const ask = askDeveloper(db, id, "could not", "handback", [], "the pull request is gone");
    expect(ask.question).toBe("could not\n\nHanded back without a doc titled Review: the pull request is gone");
  });

  it("refuses a pull request at registration, registering nothing", () => {
    const id = reviewer().id;
    doing(id);
    expect(() => registerPullRequest(db, id, PR)).toThrow(PullRequestNotExpectedError);
    expect(() => registerPullRequest(db, id, PR)).toThrow(
      "Not registered: this is a reviewer task, which hands back a doc titled Review, not a pull request.",
    );
    expect(db.prepare("SELECT count(*) AS n FROM pull_requests").get()).toEqual({ n: 0 });
  });
});

describe("a pull request type's hand-back", () => {
  it("is refused while no pull request is registered, and accepted once one is", () => {
    const id = releaser().id;
    doing(id);
    expect(() => askDeveloper(db, id, "done", "handback")).toThrow(
      "this is a releaser task, and its hand-back needs a pull request, registered with the pull_request tool, and none is.",
    );
    registerPullRequest(db, id, PR);
    expect(askDeveloper(db, id, "done", "handback").kind).toBe("handback");
  });

  it("is followed as a builder's: its merge makes the task closable", () => {
    const id = releaser().id;
    doing(id);
    const { pullRequest } = registerPullRequest(db, id, PR);
    askDeveloper(db, id, "done", "handback");
    recordPullRequestStatus(db, pullRequest.id, { state: "merged", head: "a".repeat(40), base: "main" });
    expect(tasksClosableByMerge(db)).toEqual([{ taskId: id, url: PR }]);
  });
});

describe("the guards of decision 6", () => {
  it("refuse to remove a type while an open task has it, naming the tasks; once they are closed it goes, and they keep its name", () => {
    const one = reviewer().id;
    const two = createTask(db, "later", plain, "reviewer", undefined, "backlog").id;
    expect(() => removeCustomType(db, "reviewer")).toThrow(CustomTypeError);
    expect(() => removeCustomType(db, "reviewer")).toThrow(`open tasks have it (default#${one}, default#${two})`);
    closeTask(db, one, "done");
    expect(() => removeCustomType(db, "reviewer")).toThrow(`(default#${two})`);
    closeTask(db, two, "dropped");
    removeCustomType(db, "reviewer");
    expect(getTask(db, one).type).toBe("reviewer");
  });

  it("refuse to change what a type hands back, its doc title included, while an open task of it has started; the rest changes", () => {
    const id = reviewer().id;
    // Not started yet: the change is allowed, and undone.
    editCustomType(db, "reviewer", { docTitle: "Notes" });
    editCustomType(db, "reviewer", { docTitle: "Review" });
    doing(id);
    expect(() => editCustomType(db, "reviewer", { docTitle: "Notes" })).toThrow(`open tasks of it have started (default#${id})`);
    expect(() => editCustomType(db, "reviewer", { handsBack: "pull-request" })).toThrow(CustomTypeError);
    // The same title, the text and the phases still change.
    editCustomType(db, "reviewer", { docTitle: "Review", opening: "Be brief.", summary: "Reviews" });
    askDeveloper(db, id, "stuck", "question");
    closeTask(db, id, "done");
    expect(editCustomType(db, "reviewer", { docTitle: "Notes" }).docTitle).toBe("Notes");
  });
});

describe("reopening a task whose custom type was removed (decision 6a)", () => {
  it("is refused, from the reopen and its preview, naming the type; the task stays closed", () => {
    const id = reviewer().id;
    closeTask(db, id, "dropped");
    removeCustomType(db, "reviewer");
    const before = listConversation(db, id).length;
    expect(() => reopenTask(db, id)).toThrow(TypeGoneError);
    expect(() => reopenTask(db, id)).toThrow(
      `Task ${id} cannot be reopened: its type "reviewer" no longer exists. Add it again with sameboard type add, then reopen the task.`,
    );
    expect(() => reopenPreview(db, id)).toThrow(TypeGoneError);
    expect(getTask(db, id).state).toBe("dropped");
    expect(listConversation(db, id)).toHaveLength(before);
  });

  it("reopens as before once the type is added again, and a task of a type that exists reopens", () => {
    const id = reviewer().id;
    const other = releaser().id;
    closeTask(db, id, "dropped");
    closeTask(db, other, "dropped");
    removeCustomType(db, "reviewer");
    addCustomType(db, "reviewer", { summary: "x", handsBack: "doc", docTitle: "Review", phases: [{ title: "Do", text: "it" }] });
    expect(reopenTask(db, id).task.state).toBe("backlog");
    expect(reopenTask(db, other).task.state).toBe("backlog");
  });
});
