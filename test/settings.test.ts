import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProject,
  createTask,
  listSettings,
  openDatabase,
  removeProject,
  renameProject,
  SETTING_OPTIONS,
  SettingLevelError,
  settingValue,
  settingVariables,
  SettingValueError,
  setSetting,
  TASK_TYPES,
  UnknownProjectError,
  UnknownSettingError,
  unsetSetting,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { BEFORE_SETTINGS } from "./asks.js";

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
const task = (type = "builder", model: string | null = null, project = "demo") => ({ model, project, type });

describe("the list of options", () => {
  it("has model, at the user and project levels with ATTN_MODEL, and model.<type> for each type, at the user level", () => {
    expect(SETTING_OPTIONS.map((o) => o.key)).toEqual(["model", ...TASK_TYPES.map((t) => `model.${t.name}`)]);
    expect(SETTING_OPTIONS[0]).toMatchObject({ levels: ["user", "project"], variable: "ATTN_MODEL", default: null });
    for (const o of SETTING_OPTIONS.slice(1)) expect(o.levels).toEqual(["user"]);
  });

  it("takes from an environment the option variables that are set and not blank", () => {
    expect(settingVariables({ ATTN_MODEL: " haiku ", ATTN_HOME: "/x" })).toEqual({ ATTN_MODEL: "haiku" });
    expect(settingVariables({ ATTN_MODEL: "" })).toEqual({});
    expect(settingVariables({ SWITCH_MODEL: "opus" })).toEqual({ ATTN_MODEL: "opus" }); // the old name, when the new one is not set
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
    expect(listSettings(db, USER).map((s) => s.option.key)).toEqual(SETTING_OPTIONS.map((o) => o.key));
    expect(listSettings(db, DEMO).map((s) => s.option.key)).toEqual(["model"]);
    expect(() => listSettings(db, { level: "project", project: "nope" })).toThrow(UnknownProjectError);
  });
});

describe("the schema step", () => {
  it("adds an empty table of settings to an existing store, with a backup", () => {
    createTask(db, "kept", home, "investigator");
    db.exec(BEFORE_SETTINGS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 36 });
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
