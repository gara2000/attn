import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  newTaskState,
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
  AGENT_TYPES,
  UnknownProjectError,
  UnknownSettingError,
  unsetSetting,
  ConfirmationNeededError,
  confirmationFor,
  FULL_PERMISSIONS_WARNING,
  permissionsText,
  recordPermissions,
  taskPermissions,
  listEntries,
  addedPermissions,
  entriesText,
  EntryPresentError,
  EntryAbsentError,
  MCP_SERVER_NOTICE,
  WORKTREE_SETUP_NOTICE,
  taskMcpServers,
  taskRules,
  MAX_RULE,
  MAX_RULES,
  type SettingPlace,
} from "../src/core/index.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_HOLD_LEVELS, BEFORE_PERMISSIONS, BEFORE_REPOSITORY, BEFORE_SETTINGS } from "./asks.js";

let home: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-settings-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
  addProject(db, "demo");
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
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
  it("has merge.method for a repository alone: merge, squash or rebase, merge by default", () => {
    const repo = { level: "repository", repository: "acme/demo" } as const;
    expect(settingOption("merge.method")).toMatchObject({ kind: "choice", choices: ["merge", "squash", "rebase"], default: "merge", levels: ["repository"] });
    expect(settingValue(db, "merge.method", repo)).toEqual({ value: "merge", origin: { kind: "default" } });
    expect(() => setSetting(db, "merge.method", "fast", repo)).toThrow("merge.method takes one of: merge, squash, rebase.");
    expect(() => setSetting(db, "merge.method", "squash", USER)).toThrow("merge.method cannot be set for a user: only for a repository.");
    expect(() => setSetting(db, "merge.method", "squash", { level: "project", project: "default" })).toThrow(
      "merge.method cannot be set for a project: only for a repository.",
    );
    expect(setSetting(db, "merge.method", "squash", repo)).toBe("squash");
    expect(settingValue(db, "merge.method", repo)).toEqual({ value: "squash", origin: { kind: "repository", repository: "acme/demo" } });
    expect(settingValue(db, "merge.method", { level: "repository", repository: "acme/other" }).value).toBe("merge");
  });

  it("has lead.wake-up, resume by default, set to fresh-when-cold for one project or for the user, never for a repository", () => {
    expect(settingOption("lead.wake-up")).toMatchObject({ kind: "choice", choices: ["resume", "fresh-when-cold"], default: "resume", levels: ["user", "project"], group: "Agents" });
    expect(settingValue(db, "lead.wake-up", DEMO)).toEqual({ value: "resume", origin: { kind: "default" } });
    expect(setSetting(db, "lead.wake-up", "fresh-when-cold", DEMO)).toBe("fresh-when-cold");
    expect(settingValue(db, "lead.wake-up", DEMO)).toEqual({ value: "fresh-when-cold", origin: { kind: "project", project: "demo" } });
    // The other projects, and the user, keep the default.
    expect(settingValue(db, "lead.wake-up", USER).value).toBe("resume");
    expect(() => setSetting(db, "lead.wake-up", "fresh", DEMO)).toThrow();
    expect(() => setSetting(db, "lead.wake-up", "fresh-when-cold", { level: "repository", repository: "acme/demo" })).toThrow(SettingLevelError);
    expect(setSetting(db, "lead.wake-up", "fresh-when-cold", USER)).toBe("fresh-when-cold");
  });

  it("has model and permissions at the user, repository and project levels, model with SAMEBOARD_MODEL, model.<type> for each type, agents.max, keep-awake and page.conversation-order at the user level", () => {
    expect(SETTING_OPTIONS.map((o) => o.key)).toEqual(["model", ...AGENT_TYPES.map((t) => `model.${t.name}`), "plan.approval", "lead.conversation-limit", "lead.wake-up", "lead.side-wake", "agents.tasks-per-task", "rules", "agents.max", "keep-awake", "usage.hold-at", "usage.hold-at-weekly", "notify.enabled", "notify.events", "phone.asks", "notify.command", "ci.nudges", "review.comments", "review.conflicts", "review.handback-checks", "merge.checks-time-limit", "merge.method", "worktree.base", "worktree.setup", "page.conversation-order", "permissions", "permissions.hosts", "permissions.read", "permissions.write", "permissions.mcp-servers", "task.start", "project.dir"]);
    expect(SETTING_OPTIONS[0]).toMatchObject({ levels: ["user", "repository", "project"], variable: "SAMEBOARD_MODEL", default: null });
    for (const o of SETTING_OPTIONS.slice(1, SETTING_OPTIONS.findIndex((o) => o.key === "permissions"))) {
      if (o.key === "ci.nudges" || o.key === "review.comments" || o.key === "review.conflicts" || o.key === "review.handback-checks") expect(o.levels).toEqual(["user", "repository"]);
      else if (o.key === "merge.checks-time-limit" || o.key === "merge.method" || o.key === "worktree.base" || o.key === "worktree.setup") expect(o.levels).toEqual(["repository"]);
      else if (o.key === "lead.conversation-limit" || o.key === "lead.wake-up" || o.key === "lead.side-wake" || o.key === "agents.tasks-per-task" || o.key === "phone.asks") expect(o.levels).toEqual(["user", "project"]);
      else if (o.key !== "plan.approval" && o.key !== "rules") expect(o.levels).toEqual(["user"]);
    }
    expect(settingOption("ci.nudges")).toMatchObject({ kind: "number", range: { min: 0, max: 10 }, default: 3 });
    expect(settingOption("lead.conversation-limit")).toMatchObject({ kind: "number", range: { min: 50_000, max: 1_000_000 }, default: 300_000, group: "Agents" });
    expect(() => setSetting(db, "lead.conversation-limit", "49999", USER)).toThrow("must be a whole number from 50000 to 1000000");
    expect(() => setSetting(db, "lead.conversation-limit", "50000", { level: "repository", repository: "acme/demo" })).toThrow(SettingLevelError);
    expect(setSetting(db, "lead.conversation-limit", "1000000", DEMO)).toBe(1_000_000);
    expect(settingOption("agents.tasks-per-task")).toMatchObject({ kind: "number", range: { min: 1, max: 1000 }, default: 20, group: "Agents" });
    expect(() => setSetting(db, "agents.tasks-per-task", "0", USER)).toThrow("must be a whole number from 1 to 1000");
    expect(() => setSetting(db, "agents.tasks-per-task", "1001", DEMO)).toThrow("must be a whole number from 1 to 1000");
    expect(() => setSetting(db, "agents.tasks-per-task", "40", { level: "repository", repository: "acme/demo" })).toThrow(SettingLevelError);
    expect(setSetting(db, "agents.tasks-per-task", "40", DEMO)).toBe(40);
    expect(settingOption("merge.checks-time-limit")).toMatchObject({ kind: "number", range: { min: 5, max: 240 }, default: 30 });
    expect(settingOption("worktree.base")).toMatchObject({ kind: "text", default: null, defaultText: "the remote's default branch" });
    expect(settingOption("worktree.setup")).toMatchObject({ kind: "text", default: null, defaultText: "none", notice: WORKTREE_SETUP_NOTICE });
    expect(settingOption("permissions")).toMatchObject({ kind: "choice", choices: ["confined", "full"], default: "confined", levels: ["user", "repository", "project"] });
    expect(settingOption("permissions").variable).toBeUndefined();
    expect(settingOption("agents.max")).toMatchObject({ kind: "number", range: { min: 1, max: 1000 }, default: 10, variable: "SAMEBOARD_MAX_AGENTS", flag: "--max-agents" });
    expect(settingOption("keep-awake")).toMatchObject({ kind: "choice", choices: ["agents", "adapter", "always", "off"], default: "agents", variable: "SAMEBOARD_KEEP_AWAKE" });
  });

  it("has usage.hold-at (90 / 100 / 100) and usage.hold-at-weekly (100 / 100 / 100), three shares from 1 to 100, at the user level only, under Claude usage (task 278, task 345)", () => {
    expect(settingOption("usage.hold-at")).toMatchObject({ kind: "levels", range: { min: 1, max: 100 }, parts: ["new tasks", "turns", "stop"], default: [90, 100, 100], levels: ["user"], group: "Claude usage" });
    expect(settingOption("usage.hold-at-weekly")).toMatchObject({ kind: "levels", default: [100, 100, 100], levels: ["user"], group: "Claude usage" });
    expect(settingValue(db, "usage.hold-at", USER)).toEqual({ value: [90, 100, 100], origin: { kind: "default" } });
    expect(valueText(settingOption("usage.hold-at"), [90, 100, 100])).toBe("90 / 100 / 100");
    expect(() => setSetting(db, "usage.hold-at", "0,100,100", USER)).toThrow("takes 3 whole numbers from 1 to 100 separated by commas");
    expect(() => setSetting(db, "usage.hold-at", "80,90", USER)).toThrow("takes 3 whole numbers");
    expect(() => setSetting(db, "usage.hold-at", "80,90,101", USER)).toThrow("takes 3 whole numbers");
    expect(() => setSetting(db, "usage.hold-at-weekly", "80,90,95", DEMO)).toThrow(SettingLevelError);
    // In any order: the strongest level reached acts.
    expect(setSetting(db, "usage.hold-at", " 80, 95 ,90", USER)).toEqual([80, 95, 90]);
    expect(settingValue(db, "usage.hold-at", USER).value).toEqual([80, 95, 90]);
    // One level alone, the others kept; from the default when nothing is stored.
    expect(setSetting(db, "usage.hold-at", "70", USER, { part: 1 })).toEqual([70, 95, 90]);
    expect(setSetting(db, "usage.hold-at-weekly", "85", USER, { part: 2 })).toEqual([100, 85, 100]);
    expect(() => setSetting(db, "usage.hold-at", "0", USER, { part: 2 })).toThrow("must be a whole number from 1 to 100");
    expect(() => setSetting(db, "usage.hold-at", "50", USER, { part: 0 })).toThrow("has levels 1 to 3 (new tasks, turns, stop), not 0.");
    expect(() => setSetting(db, "agents.max", "5", USER, { part: 1 })).toThrow("is one value: set it without --level.");
    // A row of another shape (written by hand) is not taken: the default acts.
    db.prepare("UPDATE settings SET value = '80' WHERE key = 'usage.hold-at'").run();
    expect(settingValue(db, "usage.hold-at", USER).value).toEqual([90, 100, 100]);
    for (const key of ["usage.hold-all-at", "usage.hold-at.turns", "usage.hold-at.stop"]) expect(() => settingOption(key)).toThrow(UnknownSettingError);
  });

  it("rewrites a single number stored for usage.hold-at before its levels as level 1, the others 100 (schema step 52)", () => {
    setSetting(db, "usage.hold-at", "80,90,95", USER);
    setSetting(db, "usage.hold-at-weekly", "70,90,95", USER);
    db.exec(BEFORE_HOLD_LEVELS);
    db.prepare("UPDATE settings SET value = '80' WHERE key = 'usage.hold-at'").run();
    db.close();
    db = openDatabase();
    expect(settingValue(db, "usage.hold-at", USER).value).toEqual([80, 100, 100]);
    expect(settingValue(db, "usage.hold-at-weekly", USER).value).toEqual([70, 100, 100]);
  });

  it("puts every option under a heading of the Settings screen, and the MCP servers under Permissions", () => {
    expect(SETTING_OPTIONS.filter((o) => !o.group).map((o) => o.key)).toEqual([]);
    expect(settingOption("permissions.mcp-servers").group).toBe("Permissions");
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

  it("has plan.approval, always, when-needed or never, at every level, the repository's winning for a task, then the project's, then the user's", () => {
    expect(settingOption("plan.approval")).toMatchObject({ kind: "choice", choices: ["always", "when-needed", "never"], default: "when-needed", levels: ["user", "repository", "project"], group: "Agents" });
    expect(() => setSetting(db, "plan.approval", "sometimes", USER)).toThrow("plan.approval takes one of: always, when-needed, never.");
    const task = { model: null, project: "demo", type: "builder", repository: "acme/demo" };
    expect(settingValue(db, "plan.approval", { task })).toEqual({ value: "when-needed", origin: { kind: "default" } });
    setSetting(db, "plan.approval", "never", USER);
    expect(settingValue(db, "plan.approval", { task })).toEqual({ value: "never", origin: { kind: "user", key: "plan.approval" } });
    setSetting(db, "plan.approval", "when-needed", { level: "project", project: "demo" });
    expect(settingValue(db, "plan.approval", { task })).toEqual({ value: "when-needed", origin: { kind: "project", project: "demo" } });
    setSetting(db, "plan.approval", "always", { level: "repository", repository: "acme/demo" });
    expect(settingValue(db, "plan.approval", { task })).toEqual({ value: "always", origin: { kind: "repository", repository: "acme/demo" } });
    expect(settingValue(db, "plan.approval", { task: { ...task, repository: null } }).value).toBe("when-needed");
  });

  it("has task.start, ready or backlog, for the user, which newTaskState follows", () => {
    expect(settingOption("task.start")).toMatchObject({ kind: "choice", choices: ["ready", "backlog"], default: "ready", levels: ["user"] });
    expect(newTaskState(db)).toBe("ready");
    expect(() => setSetting(db, "task.start", "later", USER)).toThrow("task.start takes one of: ready, backlog.");
    expect(() => setSetting(db, "task.start", "backlog", DEMO)).toThrow(SettingLevelError);
    setSetting(db, "task.start", "backlog", USER);
    expect(newTaskState(db)).toBe("backlog");
    setSetting(db, "task.start", "ready", USER);
    expect(newTaskState(db)).toBe("ready");
  });

  it("has project.dir for a project only, an existing directory, kept as its absolute path, and still shown once gone", () => {
    expect(settingOption("project.dir")).toMatchObject({ kind: "text", directory: true, default: null, defaultText: "none", levels: ["project"] });
    expect(settingValue(db, "project.dir", DEMO)).toEqual({ value: null, origin: { kind: "default" } });
    const dir = join(home, "scratch");
    mkdirSync(dir);
    writeFileSync(join(home, "file"), "x");
    expect(() => setSetting(db, "project.dir", dir, USER)).toThrow(SettingLevelError);
    expect(() => setSetting(db, "project.dir", dir, ACME)).toThrow(SettingLevelError);
    expect(() => setSetting(db, "project.dir", join(home, "nope"), DEMO)).toThrow(`project.dir must be an existing directory, not "${join(home, "nope")}".`);
    expect(() => setSetting(db, "project.dir", join(home, "file"), DEMO)).toThrow(SettingValueError);
    expect(() => setSetting(db, "project.dir", "scratch", DEMO)).toThrow('project.dir takes a directory that is absolute or starts with ~/, not "scratch".');
    expect(setSetting(db, "project.dir", `${dir}/./`, DEMO)).toBe(dir);
    expect(setSetting(db, "project.dir", "~", DEMO)).toBe(homedir());
    setSetting(db, "project.dir", dir, DEMO);
    rmSync(dir, { recursive: true });
    expect(settingValue(db, "project.dir", DEMO)).toEqual({ value: dir, origin: { kind: "project", project: "demo" } });
  });

  it("takes from an environment the option variables that are set and not blank", () => {
    expect(settingVariables({ SAMEBOARD_MODEL: " haiku ", SAMEBOARD_HOME: "/x" })).toEqual({ SAMEBOARD_MODEL: "haiku" });
    expect(settingVariables({ SAMEBOARD_MODEL: "" })).toEqual({});
    expect(settingVariables({ SWITCH_MODEL: "opus" })).toEqual({}); // the old name is not read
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
    expect(settingValue(db, "notify.enabled", USER)).toEqual({ value: true, origin: { kind: "default" } });
    expect(setSetting(db, "notify.enabled", "off", USER)).toBe(false);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'notify.enabled'").get()).toEqual({ value: "false" });
    expect(valueText(settingOption("notify.enabled"), settingValue(db, "notify.enabled", USER).value)).toBe("off");
    expect(valueText(settingOption("agents.max"), 4)).toBe("4");
    expect(() => setSetting(db, "notify.enabled", "maybe", USER)).toThrow('notify.enabled must be on or off, not "maybe".');
    expect(() => setSetting(db, "notify.enabled", "true", USER)).toThrow(SettingValueError);
  });

  it("keep-awake chooses when the Mac is kept awake, reading the old on and off (task 389)", () => {
    expect(settingValue(db, "keep-awake", USER)).toEqual({ value: "agents", origin: { kind: "default" } });
    for (const mode of ["adapter", "always", "off", "agents"]) {
      setSetting(db, "keep-awake", mode, USER);
      expect(settingValue(db, "keep-awake", USER).value).toBe(mode);
    }
    expect(() => setSetting(db, "keep-awake", "maybe", USER)).toThrow("keep-awake takes one of: agents, adapter, always, off.");
    // The old typed on is agents, and stored as such.
    setSetting(db, "keep-awake", "on", USER);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'keep-awake'").get()).toEqual({ value: '"agents"' });
    // The old stored booleans, rows left as they are.
    db.prepare("UPDATE settings SET value = 'true' WHERE key = 'keep-awake'").run();
    expect(settingValue(db, "keep-awake", USER)).toEqual({ value: "agents", origin: { kind: "user", key: "keep-awake" } });
    db.prepare("UPDATE settings SET value = 'false' WHERE key = 'keep-awake'").run();
    expect(settingValue(db, "keep-awake", USER)).toEqual({ value: "off", origin: { kind: "user", key: "keep-awake" } });
    expect(valueText(settingOption("keep-awake"), settingValue(db, "keep-awake", USER).value)).toBe("off");
    // The variable takes the four and the old on.
    expect(settingValue(db, "keep-awake", USER, { SAMEBOARD_KEEP_AWAKE: "adapter" }).value).toBe("adapter");
    expect(settingValue(db, "keep-awake", USER, { SAMEBOARD_KEEP_AWAKE: "on" }).value).toBe("agents");
    // Only the aliases' own keys: nothing of Object's prototype.
    expect(() => setSetting(db, "keep-awake", "constructor", USER)).toThrow(SettingValueError);
  });

  it("several of a list: typed comma-separated, stored in the list's order, an unknown one and an empty list refused", () => {
    const events = settingOption("notify.events");
    expect(settingValue(db, "notify.events", USER)).toEqual({ value: ["ask", "failure", "dismissal", "hold", "phone"], origin: { kind: "default" } });
    expect(setSetting(db, "notify.events", " failure , ask,ask", USER)).toEqual(["ask", "failure"]);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'notify.events'").get()).toEqual({ value: '["ask","failure"]' });
    expect(valueText(events, settingValue(db, "notify.events", USER).value)).toBe("ask,failure");
    expect(() => setSetting(db, "notify.events", "ask,party", USER)).toThrow(
      'notify.events takes ask, failure, dismissal, merged, quiet, hold, phone, separated by commas, not "party".',
    );
    expect(() => setSetting(db, "notify.events", "ask,", USER)).toThrow(SettingValueError);
    expect(() => setSetting(db, "notify.events", "  ", USER)).toThrow("needs a value");
    expect(settingValue(db, "notify.events", USER).value).toEqual(["ask", "failure"]);
    db.prepare("UPDATE settings SET value = '[]' WHERE key = 'notify.events'").run();
    expect(settingValue(db, "notify.events", USER).origin).toEqual({ kind: "default" });
  });

  it("SAMEBOARD_NOTIFY replaces notify.enabled when it is on or off, and does nothing otherwise; SAMEBOARD_NOTIFY_CMD replaces notify.command", () => {
    setSetting(db, "notify.enabled", "off", USER);
    expect(settingValue(db, "notify.enabled", USER, { SAMEBOARD_NOTIFY: "on" })).toEqual({
      value: true,
      origin: { kind: "variable", name: "SAMEBOARD_NOTIFY" },
    });
    expect(settingValue(db, "notify.enabled", USER, { SAMEBOARD_NOTIFY: "perhaps" }).origin).toEqual({ kind: "user", key: "notify.enabled" });
    expect(settingValue(db, "notify.command", USER, { SAMEBOARD_NOTIFY_CMD: "/bin/x" }).value).toBe("/bin/x");
  });

  it("a variable replaces the stored value, the command's option replaces the variable; one of the wrong kind is ignored", () => {
    setSetting(db, "agents.max", "3", USER);
    expect(settingValue(db, "agents.max", USER, { SAMEBOARD_MAX_AGENTS: "5" })).toEqual({
      value: 5,
      origin: { kind: "variable", name: "SAMEBOARD_MAX_AGENTS" },
    });
    expect(settingValue(db, "agents.max", USER, { SAMEBOARD_MAX_AGENTS: "5", "--max-agents": "2" })).toEqual({
      value: 2,
      origin: { kind: "variable", name: "--max-agents" },
    });
    expect(settingValue(db, "agents.max", USER, { SAMEBOARD_MAX_AGENTS: "x" }).origin).toEqual({ kind: "user", key: "agents.max" });
    expect(settingValue(db, "keep-awake", USER, { SAMEBOARD_KEEP_AWAKE: "off" })).toEqual({
      value: "off",
      origin: { kind: "variable", name: "SAMEBOARD_KEEP_AWAKE" },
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
  it("for a task: its own, the project's, the user's for its type, the user's (or SAMEBOARD_MODEL), the default", () => {
    const vars = { SAMEBOARD_MODEL: "fable" };
    expect(settingValue(db, "model", { task: task() })).toEqual({ value: null, origin: { kind: "default" } });
    expect(settingValue(db, "model", { task: task() }, vars)).toEqual({
      value: "fable",
      origin: { kind: "variable", name: "SAMEBOARD_MODEL" },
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
    expect(settingValue(db, "model", USER, { SAMEBOARD_MODEL: "haiku" }).origin).toEqual({ kind: "variable", name: "SAMEBOARD_MODEL" });
    expect(() => settingValue(db, "model.builder", DEMO)).toThrow(SettingLevelError);
  });

  it("lists every option of a level", () => {
    expect(listSettings(db, USER).map((s) => s.option.key)).toEqual(SETTING_OPTIONS.filter((o) => o.levels.includes("user")).map((o) => o.key));
    expect(listSettings(db, DEMO).map((s) => s.option.key)).toEqual(["model", "plan.approval", "lead.conversation-limit", "lead.wake-up", "lead.side-wake", "agents.tasks-per-task", "rules", "phone.asks", "permissions", "permissions.hosts", "permissions.read", "permissions.write", "permissions.mcp-servers", "project.dir"]);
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
    expect(listSettings(db, ACME).map((s) => [s.option.key, s.setting.value])).toEqual([
      ["model", "opus"],
      ["plan.approval", "when-needed"],
      ["rules", []],
      ["ci.nudges", 3],
      ["review.comments", true],
      ["review.conflicts", false],
      ["review.handback-checks", false],
      ["merge.checks-time-limit", 30],
      ["merge.method", "merge"],
      ["worktree.base", null],
      ["worktree.setup", null],
      ["permissions", "confined"],
      ["permissions.hosts", []],
      ["permissions.read", []],
      ["permissions.write", []],
      ["permissions.mcp-servers", []],
    ]);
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
    expect(settingValue(db, "model", ACME, { SAMEBOARD_MODEL: "fable" }).origin).toEqual({ kind: "variable", name: "SAMEBOARD_MODEL" });
    setSetting(db, "model", "opus", ACME);
    expect(settingValue(db, "model", ACME, { SAMEBOARD_MODEL: "fable" }).value).toBe("opus");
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
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT repository FROM tasks").all().map((r) => ({ ...r }))).toEqual([{ repository: null }]);
  });

  it("adds an empty table of settings to an existing store, with a backup", () => {
    createTask(db, "kept", home, "investigator");
    db.exec(BEFORE_SETTINGS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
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
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(db.prepare("SELECT permissions FROM tasks").all().map((r) => ({ ...r }))).toEqual([{ permissions: null }]);
  });
});

describe("the lists of hosts and paths (ADR 0013, decisions 5, 6, 11; business#175)", () => {
  const HOSTS = "permissions.hosts";
  const READ = "permissions.read";
  const WRITE = "permissions.write";
  const refusal = (key: string, text: string) => {
    try {
      setSetting(db, key, text, USER);
    } catch (err) {
      expect(err).toBeInstanceOf(SettingValueError);
      return (err as Error).message;
    }
    throw new Error(`${text} was not refused`);
  };

  it("are three list options at the user, repository and project levels, empty by default", () => {
    for (const key of [HOSTS, READ, WRITE]) {
      expect(settingOption(key)).toMatchObject({ kind: "list", default: [], levels: ["user", "repository", "project"] });
      expect(settingValue(db, key, USER)).toEqual({ value: [], origin: { kind: "default" } });
      expect(valueText(settingOption(key), [])).toBe("none added");
    }
  });

  it("add one entry with each set, keeping the others, and refuse one already there", () => {
    expect(setSetting(db, HOSTS, "example.com", USER)).toEqual(["example.com"]);
    expect(setSetting(db, HOSTS, " API.Example.org:8443 ", USER)).toEqual(["example.com", "api.example.org:8443"]);
    expect(() => setSetting(db, HOSTS, "EXAMPLE.com", USER)).toThrow(EntryPresentError);
    expect(settingValue(db, HOSTS, USER).value).toEqual(["example.com", "api.example.org:8443"]);
    expect(valueText(settingOption(HOSTS), ["example.com", "api.example.org:8443"])).toBe("example.com, api.example.org:8443");
  });

  it("remove one entry with unset <key> <entry>, the whole level's list without one", () => {
    setSetting(db, HOSTS, "a.dev", USER);
    setSetting(db, HOSTS, "b.dev", USER);
    expect(unsetSetting(db, HOSTS, USER, "A.dev")).toBe(true);
    expect(settingValue(db, HOSTS, USER).value).toEqual(["b.dev"]);
    expect(() => unsetSetting(db, HOSTS, USER, "c.dev")).toThrow(EntryAbsentError);
    // The last entry takes its row with it.
    expect(unsetSetting(db, HOSTS, USER, "b.dev")).toBe(true);
    expect(db.prepare("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 0 });
    setSetting(db, READ, "~/x", USER);
    setSetting(db, READ, "~/y/", USER);
    expect(unsetSetting(db, READ, USER, "~/y")).toBe(true);
    expect(unsetSetting(db, READ, USER)).toBe(true);
    expect(settingValue(db, READ, USER).value).toEqual([]);
    expect(() => unsetSetting(db, "permissions", USER, "full")).toThrow(SettingValueError);
  });

  it("add up across levels for a task, each entry with its level: repository, project, user (decision 11)", () => {
    setSetting(db, HOSTS, "user.dev", USER);
    setSetting(db, HOSTS, "shared.dev", USER);
    setSetting(db, HOSTS, "project.dev", DEMO);
    setSetting(db, HOSTS, "repo.dev", ACME);
    setSetting(db, HOSTS, "shared.dev", ACME);
    const t = task("builder", null, "demo", "acme/demo");
    expect(listEntries(db, HOSTS, { task: t })).toEqual([
      { entry: "repo.dev", origin: { kind: "repository", repository: "acme/demo" } },
      { entry: "shared.dev", origin: { kind: "repository", repository: "acme/demo" } },
      { entry: "project.dev", origin: { kind: "project", project: "demo" } },
      { entry: "user.dev", origin: { kind: "user", key: HOSTS } },
    ]);
    expect(settingValue(db, HOSTS, { task: t }).value).toEqual(["repo.dev", "shared.dev", "project.dev", "user.dev"]);
    // At a level: its own, then the user's; a repository's never replaces the user's.
    expect(listEntries(db, HOSTS, DEMO).map((e) => e.entry)).toEqual(["project.dev", "user.dev", "shared.dev"]);
    expect(listEntries(db, HOSTS, ACME).map((e) => e.entry)).toEqual(["repo.dev", "shared.dev", "user.dev"]);
    expect(listEntries(db, HOSTS, USER).map((e) => e.entry)).toEqual(["user.dev", "shared.dev"]);
    expect(entriesText(listEntries(db, HOSTS, DEMO))).toBe("project.dev (project demo), user.dev (user), shared.dev (user)");
    expect(addedPermissions(db, t)).toEqual({ hosts: listEntries(db, HOSTS, { task: t }), read: [], write: [] });
  });

  it("take a host as a name or *.name, optionally with a port, and refuse anything else with one line", () => {
    for (const host of ["example.com", "*.example.com", "example.com:443", "*.example.com:8443", "localhost", "127.0.0.1:3000", "my-host.internal"]) {
      expect(setSetting(db, HOSTS, host, USER).at(-1)).toBe(host);
    }
    for (const bad of ["https://example.com", "example.com/path", "bad host", "*", "*.", "a.*.com", "example.com:0", "example.com:70000", "-x.com", "x_y.com", "example.com:"]) {
      const message = refusal(HOSTS, bad);
      expect(message).toBe(`permissions.hosts takes a host name, *.name, or either with :port (e.g. example.com, *.example.com, example.com:8443), not "${bad}".`);
    }
  });

  it("take a path absolute or under the home as ~/, kept without a trailing / , and refuse anything else with one line", () => {
    expect(setSetting(db, READ, "~/.ssh/id_ed25519", USER)).toEqual(["~/.ssh/id_ed25519"]);
    expect(setSetting(db, READ, "/srv/data/", USER).at(-1)).toBe("/srv/data");
    expect(setSetting(db, WRITE, "~/.cache/pnpm//store", USER)).toEqual(["~/.cache/pnpm/store"]);
    expect(refusal(READ, "relative/path")).toBe('permissions.read takes a path that is absolute or starts with ~/, not "relative/path".');
    expect(refusal(READ, "~user/x")).toBe('permissions.read takes a path that is absolute or starts with ~/, not "~user/x".');
    expect(refusal(READ, "~/a/../b")).toBe('permissions.read takes a path without .., not "~/a/../b".');
    expect(refusal(WRITE, "~/")).toBe('permissions.write takes a path below the home, not "~/": it would open all of it.');
    expect(refusal(WRITE, "/")).toBe('permissions.write takes a path below /, not "/": it would open all of it.');
  });

  it("refuse the keychain to read or write, saying why (decision 17)", () => {
    for (const [key, path] of [
      [READ, "~/Library/Keychains"],
      [WRITE, "~/Library/Keychains/login.keychain-db"],
      [READ, "/Library/Keychains/System.keychain"],
    ] as const) {
      expect(refusal(key, path)).toBe(
        `${key} cannot hold the keychain (${path}): it is never opened to a confined agent, since it holds Claude Code's own login (ADR 0013, decision 17).`,
      );
    }
  });

  it("refuse to write a path Claude Code keeps protected whatever is allowed, saying so; reading it is the person's choice", () => {
    const home = homedir();
    for (const path of [
      "~/.claude",
      "~/.claude/settings.json",
      "~/.claude.json",
      `${home}/.claude/projects`,
      "~/code/app/.mcp.json",
      "~/code/app/.claude/settings.json",
      "~/code/app/.claude/settings.local.json",
      "~/code/app/.claude/hooks",
      "/srv/repo/.git/hooks",
      "/srv/repo/.git/config",
    ]) {
      expect(refusal(WRITE, path)).toMatch(/^permissions\.write cannot hold .+: Claude Code keeps it unwritable whatever is allowed \(its own settings and \.claude directories, \.mcp\.json, a repository's \.git\/hooks and \.git\/config\)\.$/);
    }
    expect(setSetting(db, READ, "~/.claude/settings.json", USER)).toEqual(["~/.claude/settings.json"]);
    expect(setSetting(db, WRITE, "/srv/repo/.git/objects", USER)).toEqual(["/srv/repo/.git/objects"]);
    expect(setSetting(db, WRITE, "~/code/.claude-notes", USER)).toEqual(["/srv/repo/.git/objects", "~/code/.claude-notes"]);
  });

  it("are read as if unset from a row written by hand that is not a list of strings", () => {
    db.prepare("INSERT INTO settings (level, project_id, repository, key, value) VALUES ('user', NULL, NULL, ?, ?)").run(HOSTS, JSON.stringify("example.com"));
    expect(listEntries(db, HOSTS, USER)).toEqual([]);
  });
});

describe("the MCP servers named for confined agents (ADR 0013, decision 4; business#176)", () => {
  const SERVERS = "permissions.mcp-servers";
  const config = (servers: Record<string, unknown>) => {
    const dir = process.env.CLAUDE_CONFIG_DIR!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ mcpServers: servers }));
  };
  afterEach(() => rmSync(join(process.env.CLAUDE_CONFIG_DIR!, ".claude.json"), { force: true }));
  const refusal = (text: string) => {
    try {
      setSetting(db, SERVERS, text, USER);
    } catch (err) {
      expect(err).toBeInstanceOf(SettingValueError);
      return (err as Error).message;
    }
    throw new Error(`${text} was not refused`);
  };

  it("is a list at the user, repository and project levels, empty by default, with a notice and no confirmation", () => {
    expect(settingOption(SERVERS)).toMatchObject({ kind: "list", default: [], levels: ["user", "repository", "project"], notice: MCP_SERVER_NOTICE });
    expect(settingOption(SERVERS).confirm).toBeUndefined();
    expect(settingValue(db, SERVERS, USER)).toEqual({ value: [], origin: { kind: "default" } });
  });

  it("takes the name of a user-scope server of Claude Code's configuration, never sameboard's own, and nothing else", () => {
    config({ docs: { type: "http", url: "https://x.dev/mcp" }, SAMEBOARD: { command: "x" }, attn: { command: "x" } });
    expect(setSetting(db, SERVERS, " docs ", USER)).toEqual(["docs"]);
    expect(refusal("sameboard")).toBe("permissions.mcp-servers cannot hold sameboard: it is sameboard's own server, which every agent gets.");
    expect(refusal("SAMEBOARD")).toBe("permissions.mcp-servers cannot hold SAMEBOARD: it is sameboard's own server, which every agent gets.");
    expect(setSetting(db, SERVERS, "attn", USER)).toEqual(["docs", "attn"]);
    expect(refusal("my server")).toBe('permissions.mcp-servers takes the name of an MCP server (letters, digits, - and _), not "my server".');
    expect(refusal("../x")).toMatch(/^permissions\.mcp-servers takes the name of an MCP server/);
    expect(refusal("other")).toBe(
      `permissions.mcp-servers cannot hold other: no user-scope server of that name in ${join(process.env.CLAUDE_CONFIG_DIR!, ".claude.json")} (add it with claude mcp add --scope user, then set it again).`,
    );
    // A server started by a package runner is refused, saying what to do instead.
    config({ docs: { type: "http", url: "https://x.dev/mcp" }, gh: { command: "npx", args: ["-y", "@scope/server-github"] } });
    expect(refusal("gh")).toBe(
      "permissions.mcp-servers cannot hold gh: it is started by npx, which runs code from a cache or a line of shell that a confined agent could change; install the server at a fixed place and name that command (claude mcp add --scope user <name> -- <command>).",
    );
    // Removed even once it is gone from Claude Code's configuration.
    config({});
    expect(unsetSetting(db, SERVERS, USER, "docs")).toBe(true);
  });

  it("add up across levels for a task, each with its level", () => {
    config({ a: { command: "/bin/a" }, b: { command: "/bin/b" } });
    setSetting(db, SERVERS, "a", USER);
    setSetting(db, SERVERS, "b", DEMO);
    const t = task("builder", null, "demo", "acme/demo");
    expect(taskMcpServers(db, t)).toEqual([
      { entry: "b", origin: { kind: "project", project: "demo" } },
      { entry: "a", origin: { kind: "user", key: SERVERS } },
    ]);
  });
});

describe("the developer's rules for agents (rules-support#482)", () => {
  const RULES = "rules";
  const refusal = (text: string, place: SettingPlace = USER) => {
    try {
      setSetting(db, RULES, text, place);
    } catch (err) {
      expect(err).toBeInstanceOf(SettingValueError);
      return (err as Error).message;
    }
    throw new Error(`${text} was not refused`);
  };

  it("is a list of rules at the user, repository and project levels, under Agents, with no variable", () => {
    expect(settingOption(RULES)).toMatchObject({ kind: "list", entries: { kind: "rule" }, default: [], levels: ["user", "repository", "project"], group: "Agents" });
    expect(settingOption(RULES).variable).toBeUndefined();
    expect(settingValue(db, RULES, USER)).toEqual({ value: [], origin: { kind: "default" } });
    expect(valueText(settingOption(RULES), [])).toBe("none");
  });

  it("adds and removes one rule at each level, trimmed, keeping its words and case", () => {
    expect(setSetting(db, RULES, "  Never mention sameboard outside it  ", USER)).toEqual(["Never mention sameboard outside it"]);
    expect(setSetting(db, RULES, "Write pull requests in English", DEMO)).toEqual(["Write pull requests in English"]);
    expect(setSetting(db, RULES, "Use conventional commits", ACME)).toEqual(["Use conventional commits"]);
    expect(() => setSetting(db, RULES, "Write pull requests in English", DEMO)).toThrow(EntryPresentError);
    expect(unsetSetting(db, RULES, DEMO, "Write pull requests in English")).toBe(true);
    expect(listEntries(db, RULES, DEMO)).toEqual([{ entry: "Never mention sameboard outside it", origin: { kind: "user", key: RULES } }]);
    expect(() => unsetSetting(db, RULES, DEMO, "Write pull requests in English")).toThrow(EntryAbsentError);
  });

  it("refuses a rule of several lines, an empty one and one over 500 characters, naming the limit", () => {
    const limit = `rules takes a rule of one line, of 1 to ${MAX_RULE} characters: this one`;
    expect(MAX_RULE).toBe(500);
    expect(refusal("first line\nsecond line")).toBe(`${limit} has several lines.`);
    expect(refusal("   ")).toBe(`${limit} is empty.`);
    expect(refusal("x".repeat(501))).toBe(`${limit} has 501.`);
    expect(setSetting(db, RULES, "x".repeat(500), USER)).toEqual(["x".repeat(500)]);
  });

  it("refuses a 21st rule at one level, counted at the level written, naming the limit", () => {
    expect(MAX_RULES).toBe(20);
    for (let i = 1; i <= 20; i++) setSetting(db, RULES, `rule ${i}`, USER);
    expect(refusal("rule 21")).toBe("rules holds at most 20 rules at one level: remove one before adding another.");
    // Another level has its own twenty.
    expect(setSetting(db, RULES, "rule 21", DEMO)).toEqual(["rule 21"]);
    // Other lists have no count.
    for (let i = 1; i <= 21; i++) setSetting(db, "permissions.hosts", `h${i}.dev`, USER);
    expect(settingValue(db, "permissions.hosts", USER).value).toHaveLength(21);
  });

  it("reads rules user, then project, then repository, a rule at two levels once at its first level", () => {
    setSetting(db, RULES, "repo rule", ACME);
    setSetting(db, RULES, "project rule", DEMO);
    setSetting(db, RULES, "shared rule", DEMO);
    setSetting(db, RULES, "user rule", USER);
    setSetting(db, RULES, "shared rule", ACME);
    setSetting(db, RULES, "user second", USER);
    expect(taskRules(db, task("builder", null, "demo", "acme/demo"))).toEqual([
      { entry: "user rule", origin: { kind: "user", key: RULES } },
      { entry: "user second", origin: { kind: "user", key: RULES } },
      { entry: "project rule", origin: { kind: "project", project: "demo" } },
      { entry: "shared rule", origin: { kind: "project", project: "demo" } },
      { entry: "repo rule", origin: { kind: "repository", repository: "acme/demo" } },
    ]);
    // A task outside the project and the repository: the user's alone.
    expect(taskRules(db, task("builder", null, "default", null)).map((r) => r.entry)).toEqual(["user rule", "user second"]);
    // At a place: the user's first, then the place's own.
    expect(listEntries(db, RULES, DEMO).map((r) => r.entry)).toEqual(["user rule", "user second", "project rule", "shared rule"]);
    expect(listEntries(db, RULES, ACME).map((r) => r.entry)).toEqual(["user rule", "user second", "repo rule", "shared rule"]);
  });

  it("keeps permissions.hosts read repository, then project, then user, with their origins", () => {
    setSetting(db, "permissions.hosts", "user.dev", USER);
    setSetting(db, "permissions.hosts", "project.dev", DEMO);
    setSetting(db, "permissions.hosts", "repo.dev", ACME);
    setSetting(db, "permissions.hosts", "user.dev", ACME);
    expect(listEntries(db, "permissions.hosts", { task: task("builder", null, "demo", "acme/demo") })).toEqual([
      { entry: "repo.dev", origin: { kind: "repository", repository: "acme/demo" } },
      { entry: "user.dev", origin: { kind: "repository", repository: "acme/demo" } },
      { entry: "project.dev", origin: { kind: "project", project: "demo" } },
    ]);
    expect(listEntries(db, "permissions.hosts", DEMO).map((e) => e.entry)).toEqual(["project.dev", "user.dev"]);
  });
});
