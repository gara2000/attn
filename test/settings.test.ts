import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProject,
  createTask,
  getTask,
  listRepositories,
  listSettings,
  recordRepository,
  repositoryFromRemote,
  repositoryName,
  RepositoryNameError,
  repositoryOfPullRequest,
  openDatabase,
  originText,
  removeProject,
  renameProject,
  SETTING_OPTIONS,
  SettingLevelError,
  settingOption,
  settingValue,
  settingVariables,
  valueText,
  SettingValueError,
  setSetting,
  TASK_TYPES,
  UnknownProjectError,
  UnknownSettingError,
  unsetSetting,
  ConfirmationNeededError,
  confirmationFor,
  FULL_PERMISSIONS_WARNING,
  permissionsText,
  recordPermissions,
  taskPermissions,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_PERMISSIONS, BEFORE_REPOSITORY, BEFORE_SETTINGS } from "./asks.js";

let home: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "attn-settings-"));
  process.env.ATTN_HOME = home;
  db = openDatabase();
  addProject(db, "demo");
});
afterEach(() => {
  db.close();
  process.env.ATTN_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const USER = { level: "user" } as const;
const DEMO = { level: "project", project: "demo" } as const;
const ACME = { level: "repository", repository: "acme/demo" } as const;
const task = (type = "builder", model: string | null = null, project = "demo", repository: string | null = null) => ({
  model,
  project,
  type,
  repository,
});

describe("the list of options", () => {
  it("has model and permissions at the user, repository and project levels, model with ATTN_MODEL, model.<type> for each type, agents.max, keep-awake and page.conversation-order at the user level", () => {
    expect(SETTING_OPTIONS.map((o) => o.key)).toEqual(["model", ...TASK_TYPES.map((t) => `model.${t.name}`), "agents.max", "keep-awake", "ci.nudges", "merge.checks-time-limit", "page.conversation-order", "permissions"]);
    expect(SETTING_OPTIONS[0]).toMatchObject({ levels: ["user", "repository", "project"], variable: "ATTN_MODEL", default: null });
    for (const o of SETTING_OPTIONS.slice(1, -1)) {
      if (o.key === "ci.nudges") expect(o.levels).toEqual(["user", "repository"]);
      else if (o.key === "merge.checks-time-limit") expect(o.levels).toEqual(["repository"]);
      else expect(o.levels).toEqual(["user"]);
    }
    expect(settingOption("ci.nudges")).toMatchObject({ kind: "number", range: { min: 0, max: 10 }, default: 3 });
    expect(settingOption("merge.checks-time-limit")).toMatchObject({ kind: "number", range: { min: 5, max: 240 }, default: 30 });
    expect(settingOption("permissions")).toMatchObject({ kind: "choice", choices: ["confined", "full"], default: "confined", levels: ["user", "repository", "project"] });
    expect(settingOption("permissions").variable).toBeUndefined();
    expect(settingOption("agents.max")).toMatchObject({ kind: "number", range: { min: 1, max: 1000 }, default: 10, variable: "ATTN_MAX_AGENTS", flag: "--max-agents" });
    expect(settingOption("keep-awake")).toMatchObject({ kind: "onoff", default: true, variable: "ATTN_KEEP_AWAKE" });
  });

  it("checks an option of the kind choice against its choices, whatever the option", () => {
    expect(SETTING_OPTIONS.find((o) => o.key === "page.conversation-order")).toMatchObject({ kind: "choice", choices: ["newest", "oldest"], default: "newest" });
    expect(settingValue(db, "page.conversation-order", USER)).toEqual({ value: "newest", origin: { kind: "default" } });
    expect(setSetting(db, "page.conversation-order", " oldest ", USER)).toBe("oldest");
    expect(settingValue(db, "page.conversation-order", USER).value).toBe("oldest");
    expect(() => setSetting(db, "page.conversation-order", "sideways", USER)).toThrow("page.conversation-order takes one of: newest, oldest.");
    expect(() => setSetting(db, "page.conversation-order", "Oldest", USER)).toThrow(SettingValueError);
    expect(settingValue(db, "page.conversation-order", USER).value).toBe("oldest");
    expect(unsetSetting(db, "page.conversation-order", USER)).toBe(true);
  });

  it("takes from an environment the option variables that are set and not blank", () => {
    expect(settingVariables({ ATTN_MODEL: " haiku ", ATTN_HOME: "/x" })).toEqual({ ATTN_MODEL: "haiku" });
    expect(settingVariables({ ATTN_MODEL: "" })).toEqual({});
    expect(settingVariables({ SWITCH_MODEL: "opus" })).toEqual({ ATTN_MODEL: "opus" }); // the old name, when the new one is not set
  });
});

describe("the kinds of value", () => {
  it("a number is a whole number in the option's range, stored as a number", () => {
    expect(setSetting(db, "agents.max", " 3 ", USER)).toBe(3);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'agents.max'").get()).toEqual({ value: "3" });
    expect(settingValue(db, "agents.max", USER)).toEqual({ value: 3, origin: { kind: "user", key: "agents.max" } });
    for (const bad of ["0", "-1", "2.5", "two", "1001", "1e2", "0x10"]) {
      expect(() => setSetting(db, "agents.max", bad, USER), bad).toThrow(
        new SettingValueError(settingOption("agents.max"), `must be a whole number from 1 to 1000, not "${bad}".`),
      );
    }
    expect(settingValue(db, "agents.max", USER).value).toBe(3);
  });

  it("on or off is typed on or off, stored as a boolean, shown the same way", () => {
    expect(settingValue(db, "keep-awake", USER)).toEqual({ value: true, origin: { kind: "default" } });
    expect(setSetting(db, "keep-awake", "off", USER)).toBe(false);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'keep-awake'").get()).toEqual({ value: "false" });
    expect(valueText(settingOption("keep-awake"), settingValue(db, "keep-awake", USER).value)).toBe("off");
    expect(valueText(settingOption("agents.max"), 4)).toBe("4");
    expect(() => setSetting(db, "keep-awake", "maybe", USER)).toThrow('keep-awake must be on or off, not "maybe".');
    expect(() => setSetting(db, "keep-awake", "true", USER)).toThrow(SettingValueError);
  });

  it("a variable replaces the stored value, the command's option replaces the variable; one of the wrong kind is ignored", () => {
    setSetting(db, "agents.max", "3", USER);
    expect(settingValue(db, "agents.max", USER, { ATTN_MAX_AGENTS: "5" })).toEqual({
      value: 5,
      origin: { kind: "variable", name: "ATTN_MAX_AGENTS" },
    });
    expect(settingValue(db, "agents.max", USER, { ATTN_MAX_AGENTS: "5", "--max-agents": "2" })).toEqual({
      value: 2,
      origin: { kind: "variable", name: "--max-agents" },
    });
    expect(settingValue(db, "agents.max", USER, { ATTN_MAX_AGENTS: "x" }).origin).toEqual({ kind: "user", key: "agents.max" });
    expect(settingValue(db, "keep-awake", USER, { ATTN_KEEP_AWAKE: "off" })).toEqual({
      value: false,
      origin: { kind: "variable", name: "ATTN_KEEP_AWAKE" },
    });
    expect(originText({ kind: "variable", name: "--max-agents" })).toBe("set by --max-agents for this daemon");
  });

  it("a stored value of the wrong kind (written by hand) is as if not set", () => {
    db.prepare("INSERT INTO settings (level, key, value) VALUES ('user', 'agents.max', '\"many\"')").run();
    expect(settingValue(db, "agents.max", USER)).toEqual({ value: 10, origin: { kind: "default" } });
    // At a repository too: the row is read through the same check.
    db.prepare("INSERT INTO settings (level, repository, key, value) VALUES ('repository', 'acme/demo', 'model', '7')").run();
    expect(settingValue(db, "model", ACME)).toEqual({ value: null, origin: { kind: "default" } });
  });
});

describe("setting and unsetting", () => {
  it("stores one value per level and target, the last one written, trimmed", () => {
    expect(setSetting(db, "model", " sonnet ", USER)).toBe("sonnet");
    setSetting(db, "model", "opus", USER);
    setSetting(db, "model", "haiku", DEMO);
    const rows = db.prepare("SELECT level, project_id, key, value FROM settings ORDER BY id").all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { level: "user", project_id: null, key: "model", value: '"opus"' },
      { level: "project", project_id: 2, key: "model", value: '"haiku"' },
    ]);
  });

  it("refuses an unknown key, a level the option does not have, a blank or multi-line value, an unknown project", () => {
    expect(() => setSetting(db, "colour", "blue", USER)).toThrow(UnknownSettingError);
    expect(() => setSetting(db, "model.feature", "opus", USER)).toThrow(UnknownSettingError);
    expect(() => setSetting(db, "model.designer", "opus", DEMO)).toThrow(SettingLevelError);
    expect(() => setSetting(db, "model", "  ", USER)).toThrow(SettingValueError);
    expect(() => setSetting(db, "model", "a\nb", USER)).toThrow(SettingValueError);
    expect(() => setSetting(db, "model", "opus", { level: "project", project: "nope" })).toThrow(UnknownProjectError);
    expect(() => unsetSetting(db, "model.designer", DEMO)).toThrow(SettingLevelError);
    expect(db.prepare("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });

  it("unsets a value, saying whether one was set", () => {
    setSetting(db, "model", "opus", DEMO);
    expect(unsetSetting(db, "model", DEMO)).toBe(true);
    expect(unsetSetting(db, "model", DEMO)).toBe(false);
  });

  it("keeps a project's values on rename and removes them with the project", () => {
    setSetting(db, "model", "opus", DEMO);
    renameProject(db, "demo", "demo2");
    expect(settingValue(db, "model", { level: "project", project: "demo2" })).toEqual({
      value: "opus",
      origin: { kind: "project", project: "demo2" },
    });
    removeProject(db, "demo2");
    expect(db.prepare("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });
});

describe("the value that acts", () => {
  it("for a task: its own, the project's, the user's for its type, the user's (or ATTN_MODEL), the default", () => {
    const vars = { ATTN_MODEL: "fable" };
    expect(settingValue(db, "model", { task: task() })).toEqual({ value: null, origin: { kind: "default" } });
    expect(settingValue(db, "model", { task: task() }, vars)).toEqual({
      value: "fable",
      origin: { kind: "variable", name: "ATTN_MODEL" },
    });
    setSetting(db, "model", "sonnet", USER);
    expect(settingValue(db, "model", { task: task() })).toEqual({ value: "sonnet", origin: { kind: "user", key: "model" } });
    expect(settingValue(db, "model", { task: task() }, vars).value).toBe("fable");
    setSetting(db, "model.builder", "haiku", USER);
    expect(settingValue(db, "model", { task: task() }, vars)).toEqual({
      value: "haiku",
      origin: { kind: "user", key: "model.builder" },
    });
    expect(settingValue(db, "model", { task: task("designer") }).value).toBe("sonnet");
    setSetting(db, "model", "opus", DEMO);
    expect(settingValue(db, "model", { task: task() }, vars)).toEqual({ value: "opus", origin: { kind: "project", project: "demo" } });
    expect(settingValue(db, "model", { task: task("builder", null, "default") }).value).toBe("haiku");
    expect(settingValue(db, "model", { task: task("builder", "mine") }, vars)).toEqual({ value: "mine", origin: { kind: "task" } });
  });

  it("works for a stored task", () => {
    setSetting(db, "model", "opus", DEMO);
    const t = createTask(db, "x", home, "investigator", undefined, "ready", "demo");
    expect(settingValue(db, "model", { task: t }).value).toBe("opus");
  });

  it("at a level: the project's, else the user's, else the default", () => {
    expect(settingValue(db, "model", DEMO)).toEqual({ value: null, origin: { kind: "default" } });
    setSetting(db, "model", "sonnet", USER);
    expect(settingValue(db, "model", DEMO)).toEqual({ value: "sonnet", origin: { kind: "user", key: "model" } });
    setSetting(db, "model", "opus", DEMO);
    expect(settingValue(db, "model", DEMO).value).toBe("opus");
    expect(settingValue(db, "model", USER, { ATTN_MODEL: "haiku" }).origin).toEqual({ kind: "variable", name: "ATTN_MODEL" });
    expect(() => settingValue(db, "model.builder", DEMO)).toThrow(SettingLevelError);
  });

  it("lists every option of a level", () => {
    expect(listSettings(db, USER).map((s) => s.option.key)).toEqual(SETTING_OPTIONS.filter((o) => o.levels.includes("user")).map((o) => o.key));
    expect(listSettings(db, DEMO).map((s) => s.option.key)).toEqual(["model", "permissions"]);
    expect(() => listSettings(db, { level: "project", project: "nope" })).toThrow(UnknownProjectError);
  });
});

describe("repositories", () => {
  it("names a repository owner/repo, in lower case, refusing anything else", () => {
    expect(repositoryName(" Acme/Demo.JS ")).toBe("acme/demo.js");
    expect(repositoryName("a-b/c_d")).toBe("a-b/c_d");
    for (const bad of ["acme", "acme/", "/demo", "acme/demo/x", "acme demo/x", "-acme/demo", "acme-/demo", "acme/..", "acme/.", "a_b/c"]) {
      expect(() => repositoryName(bad), bad).toThrow(RepositoryNameError);
    }
  });

  it("reads the repository of a GitHub remote in its three forms, with or without .git, and nothing else", () => {
    for (const url of [
      "git@github.com:acme/demo.git",
      "git@github.com:acme/demo",
      "https://github.com/acme/demo.git",
      "https://github.com/Acme/Demo",
      "https://github.com/acme/demo/",
      "ssh://git@github.com/acme/demo.git",
      "ssh://git@github.com/acme/demo",
    ]) {
      expect(repositoryFromRemote(url), url).toBe("acme/demo");
    }
    for (const url of [
      "https://gitlab.com/acme/demo.git",
      "git@gitlab.com:acme/demo.git",
      "http://github.com/acme/demo",
      "https://github.com/acme",
      "https://github.com/acme/demo/tree/main",
      "/srv/git/demo.git",
      "file:///srv/git/demo.git",
      "",
    ]) {
      expect(repositoryFromRemote(url), url).toBeUndefined();
    }
  });

  it("reads a pull request's repository from its link", () => {
    expect(repositoryOfPullRequest("https://github.com/Acme/Demo/pull/12")).toBe("acme/demo");
    expect(repositoryOfPullRequest("https://example.com/acme/demo/pull/12")).toBeUndefined();
  });

  it("sets, reads, lists and unsets a value for a repository by its name, in lower case", () => {
    expect(setSetting(db, "model", "opus", { level: "repository", repository: "Acme/Demo" })).toBe("opus");
    expect(settingValue(db, "model", ACME)).toEqual({ value: "opus", origin: { kind: "repository", repository: "acme/demo" } });
    expect(listSettings(db, ACME).map((s) => [s.option.key, s.setting.value])).toEqual([["model", "opus"], ["ci.nudges", 3], ["merge.checks-time-limit", 30], ["permissions", "confined"]]);
    expect(settingValue(db, "model", USER)).toEqual({ value: null, origin: { kind: "default" } });
    expect(settingValue(db, "model", DEMO).value).toBe(null);
    expect(unsetSetting(db, "model", ACME)).toBe(true);
    expect(unsetSetting(db, "model", ACME)).toBe(false);
  });

  it("refuses a repository that is no name, and an option that has no repository level", () => {
    expect(() => setSetting(db, "model", "opus", { level: "repository", repository: "not-a-name" })).toThrow(RepositoryNameError);
    expect(() => settingValue(db, "model", { level: "repository", repository: "x" })).toThrow(RepositoryNameError);
    expect(() => setSetting(db, "model.builder", "opus", ACME)).toThrow(SettingLevelError);
    expect(db.prepare("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });

  it("at a repository alone: its value, else the user's (never a project's), else the default", () => {
    setSetting(db, "model", "sonnet", DEMO);
    expect(settingValue(db, "model", ACME)).toEqual({ value: null, origin: { kind: "default" } });
    setSetting(db, "model", "haiku", USER);
    expect(settingValue(db, "model", ACME)).toEqual({ value: "haiku", origin: { kind: "user", key: "model" } });
    expect(settingValue(db, "model", ACME, { ATTN_MODEL: "fable" }).origin).toEqual({ kind: "variable", name: "ATTN_MODEL" });
    setSetting(db, "model", "opus", ACME);
    expect(settingValue(db, "model", ACME, { ATTN_MODEL: "fable" }).value).toBe("opus");
  });

  it("for a task: its own, then its repository's, then its project's, then the user's (decision 7)", () => {
    setSetting(db, "model.builder", "haiku", USER);
    setSetting(db, "model", "sonnet", DEMO);
    setSetting(db, "model", "opus", ACME);
    expect(settingValue(db, "model", { task: task("builder", null, "demo", "acme/demo") })).toEqual({
      value: "opus",
      origin: { kind: "repository", repository: "acme/demo" },
    });
    expect(settingValue(db, "model", { task: task("builder", "mine", "demo", "acme/demo") }).origin).toEqual({ kind: "task" });
    // Unknown (before its first start), or another repository: the project's.
    expect(settingValue(db, "model", { task: task("builder", null, "demo", null) }).value).toBe("sonnet");
    expect(settingValue(db, "model", { task: task("builder", null, "demo", "acme/other") }).value).toBe("sonnet");
    expect(settingValue(db, "model", { task: task("builder", null, "default", "acme/demo") }).value).toBe("opus");
  });

  it("records a task's repository, read with the task", () => {
    setSetting(db, "model", "opus", ACME);
    const t = createTask(db, "x", home, "investigator", undefined, "ready", "demo");
    expect(t.repository).toBe(null);
    recordRepository(db, t.id, "acme/demo");
    const stored = getTask(db, t.id);
    expect(stored.repository).toBe("acme/demo");
    expect(settingValue(db, "model", { task: stored }).value).toBe("opus");
    expect(() => recordRepository(db, t.id, "Acme/Demo")).toThrow();
  });

  it("lists the repositories seen: on tasks, on pull requests through their link, with a setting", () => {
    expect(listRepositories(db)).toEqual([]);
    const t = createTask(db, "x", home, "investigator");
    recordRepository(db, t.id, "zed/one");
    // An investigator registers none: the rows are written as a builder's would be.
    const pr = db.prepare("INSERT INTO pull_requests (task_id, url) VALUES (?, ?)");
    pr.run(t.id, "https://github.com/Acme/Demo/pull/3");
    pr.run(t.id, "https://github.com/zed/one/pull/4");
    setSetting(db, "model", "opus", { level: "repository", repository: "beta/two" });
    expect(listRepositories(db)).toEqual(["acme/demo", "beta/two", "zed/one"]);
  });
});

describe("the schema step", () => {
  it("adds the repository of a task to an existing store, unknown for every task", () => {
    createTask(db, "kept", home, "investigator");
    db.exec(BEFORE_REPOSITORY);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 38 });
    expect(db.prepare("SELECT repository FROM tasks").all().map((r) => ({ ...r }))).toEqual([{ repository: null }]);
  });

  it("adds an empty table of settings to an existing store, with a backup", () => {
    createTask(db, "kept", home, "investigator");
    db.exec(BEFORE_SETTINGS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 38 });
    expect(db.prepare("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 1 });
  });

  it("refuses a row whose target does not match its level, or a value that is not JSON", () => {
    expect(() => db.prepare("INSERT INTO settings (level, key, value) VALUES ('project', 'model', '\"x\"')").run()).toThrow();
    expect(() => db.prepare("INSERT INTO settings (level, project_id, key, value) VALUES ('user', 1, 'model', '\"x\"')").run()).toThrow();
    expect(() => db.prepare("INSERT INTO settings (level, repository, key, value) VALUES ('repository', 'A/b', 'model', '\"x\"')").run()).toThrow();
    expect(() => db.prepare("INSERT INTO settings (level, key, value) VALUES ('user', 'model', 'x')").run()).toThrow();
    db.prepare("INSERT INTO settings (level, repository, key, value) VALUES ('repository', 'a/b', 'model', '\"x\"')").run();
  });
});

describe("permissions (ADR 0013, slice C)", () => {
  const ALL = [USER, DEMO, ACME] as const;

  it("is confined by default, at every level and for a task", () => {
    for (const place of ALL) expect(settingValue(db, "permissions", place)).toEqual({ value: "confined", origin: { kind: "default" } });
    expect(settingValue(db, "permissions", { task: task() }).value).toBe("confined");
  });

  it("takes confined or full, and refuses anything else naming the two", () => {
    expect(setSetting(db, "permissions", " confined ", USER)).toBe("confined");
    for (const bad of ["Full", "none", "on", "sandbox"]) {
      expect(() => setSetting(db, "permissions", bad, USER), bad).toThrow(
        new SettingValueError(settingOption("permissions"), "takes one of: confined, full."),
      );
    }
    expect(valueText(settingOption("permissions"), "full")).toBe("full");
  });

  it("refuses full without a confirmation from its caller, at every level, and sets it with one", () => {
    for (const place of ALL) {
      expect(() => setSetting(db, "permissions", "full", place)).toThrow(ConfirmationNeededError);
      expect(() => setSetting(db, "permissions", "full", place, { confirmed: false })).toThrow(ConfirmationNeededError);
      expect(settingValue(db, "permissions", place).value).toBe("confined");
      expect(setSetting(db, "permissions", "full", place, { confirmed: true })).toBe("full");
      expect(settingValue(db, "permissions", place).value).toBe("full");
      unsetSetting(db, "permissions", place);
    }
    expect(confirmationFor("permissions", "full")).toBe(FULL_PERMISSIONS_WARNING);
    expect(confirmationFor("permissions", "confined")).toBeUndefined();
    expect(confirmationFor("model", "opus")).toBeUndefined();
  });

  it("has decision 14's warning, word for word", () => {
    expect(FULL_PERMISSIONS_WARNING).toBe(
      "Full permissions: agents run Claude Code with every permission check off and no sandbox. An agent can read, change and delete any file your account can, run any command, reach any host, and use every credential on this machine (SSH keys, cloud logins, your GitHub login). A page or an issue it reads can make it do so. Set it only where that is acceptable.",
    );
  });

  it("acts for a task at the most specific level: repository, then project, then user", () => {
    const t = task("builder", null, "demo", "acme/demo");
    setSetting(db, "permissions", "full", USER, { confirmed: true });
    expect(settingValue(db, "permissions", { task: t })).toEqual({ value: "full", origin: { kind: "user", key: "permissions" } });
    setSetting(db, "permissions", "confined", DEMO);
    expect(settingValue(db, "permissions", { task: t })).toEqual({ value: "confined", origin: { kind: "project", project: "demo" } });
    setSetting(db, "permissions", "full", ACME, { confirmed: true });
    expect(settingValue(db, "permissions", { task: t })).toEqual({ value: "full", origin: { kind: "repository", repository: "acme/demo" } });
    unsetSetting(db, "permissions", ACME);
    expect(settingValue(db, "permissions", { task: t }).value).toBe("confined");
  });

  it("gives a task the level recorded at its first start, full for one started before, else the setting it would start with", () => {
    const created = createTask(db, "x", home, "investigator", undefined, "ready", "demo");
    let t = getTask(db, created.id);
    expect(t).toMatchObject({ permissions: null, started: false });
    expect(taskPermissions(db, t)).toEqual({ level: "confined", source: { kind: "setting", origin: { kind: "default" } } });
    expect(permissionsText(taskPermissions(db, t))).toBe("confined");
    setSetting(db, "permissions", "full", DEMO, { confirmed: true });
    expect(permissionsText(taskPermissions(db, t))).toBe("full (project demo)");
    // Started before levels were recorded: a session, nothing recorded.
    db.prepare("UPDATE tasks SET session_id = 'old', started_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(t.id);
    t = getTask(db, t.id);
    expect(taskPermissions(db, t)).toEqual({ level: "full", source: { kind: "before" } });
    expect(permissionsText(taskPermissions(db, t))).toBe("full (started before confinement)");
    // Recorded: kept whatever the setting says since, and never changed.
    recordPermissions(db, t.id, "confined");
    recordPermissions(db, t.id, "full");
    t = getTask(db, t.id);
    expect(t.permissions).toBe("confined");
    expect(permissionsText(taskPermissions(db, t))).toBe("confined");
  });

  it("refuses a stored level that is not one by the table's check", () => {
    const { id } = createTask(db, "x", home, "investigator");
    expect(() => db.prepare("UPDATE tasks SET permissions = 'none' WHERE id = ?").run(id)).toThrow();
  });

  it("adds the level a task started with to an existing store, none recorded", () => {
    createTask(db, "kept", home, "investigator");
    db.exec(BEFORE_PERMISSIONS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 38 });
    expect(db.prepare("SELECT permissions FROM tasks").all().map((r) => ({ ...r }))).toEqual([{ permissions: null }]);
  });
});
