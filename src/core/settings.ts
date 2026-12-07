// Settings (the Decision of task system-config#109, ADR to come): values the developer
// sets for themselves (the user level) or for a project, read whenever they are used,
// so a change acts with no restart. The options are built into attn, one entry each,
// as the task types are: the store records only the values set, a row each.
//
// The repository level is in the table already and in the types below, but no option
// has it yet: it comes with the daemon learning a task's repository.

import type { DatabaseSync } from "node:sqlite";
import { TASK_TYPES } from "./task-types.js";
import { env } from "./env.js";
import { UnknownProjectError } from "./index.js";

/** Where a value can be set: for the user, for a repository (none yet), for a project. */
export type SettingLevel = "user" | "repository" | "project";

/** The kinds of value. `text`: one line, not blank, kept trimmed. */
export type SettingKind = "text";

export interface SettingOption {
  /** The key typed in `attn config`, e.g. `model` or `model.builder`. */
  key: string;
  kind: SettingKind;
  /** What acts when the value is set nowhere; null: nothing attn chooses (`defaultText` says what then). */
  default: string | null;
  /** How the default is shown when it is null. */
  defaultText: string;
  /** The levels it can be set at, the user's first. */
  levels: readonly SettingLevel[];
  /** The environment variable that replaces the user's stored value in the daemon that has it. */
  variable?: string;
  /** For a per-type variant (`model.<type>`): the option it refines and the type it is for. */
  variantOf?: { key: string; type: string };
  /** One line saying what it chooses. */
  about: string;
}

const MODEL_DEFAULT = "Claude Code's default";

/** Every option, in the order lists show them. */
export const SETTING_OPTIONS: readonly SettingOption[] = [
  {
    key: "model",
    kind: "text",
    default: null,
    defaultText: MODEL_DEFAULT,
    levels: ["user", "project"],
    variable: "ATTN_MODEL",
    about: "The model of a task created without one",
  },
  ...TASK_TYPES.map(
    (t): SettingOption => ({
      key: `model.${t.name}`,
      kind: "text",
      default: null,
      defaultText: "the user's model",
      levels: ["user"],
      variantOf: { key: "model", type: t.name },
      about: `The model of ${t.name} tasks created without one, unless their project has one`,
    }),
  ),
];

/** The environment variables options read, by name. */
export const SETTING_VARIABLES: readonly string[] = SETTING_OPTIONS.flatMap((o) => (o.variable ? [o.variable] : []));

/** The option variables set (and not empty) in `env`: what a daemon started with that environment uses. */
export function settingVariables(vars: NodeJS.ProcessEnv): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of SETTING_VARIABLES) {
    // ATTN_<x>, else the old SWITCH_<x> (src/core/env.ts).
    const value = env(name.replace(/^ATTN_/, ""), vars);
    if (value !== undefined && value.trim() !== "") found[name] = value.trim();
  }
  return found;
}

export class UnknownSettingError extends Error {
  constructor(key: string) {
    super(`There is no option ${key}. The options are: ${SETTING_OPTIONS.map((o) => o.key).join(", ")}.`);
    this.name = "UnknownSettingError";
  }
}

export class SettingLevelError extends Error {
  constructor(option: SettingOption, level: SettingLevel) {
    const where = option.levels.map((l) => (l === "user" ? "for the user" : `for a ${l}`)).join(" or ");
    super(`${option.key} cannot be set for a ${level}: only ${where}.`);
    this.name = "SettingLevelError";
  }
}

export class SettingValueError extends Error {
  constructor(option: SettingOption, why: string) {
    super(`${option.key} ${why}`);
    this.name = "SettingValueError";
  }
}

export function settingOption(key: string): SettingOption {
  const option = SETTING_OPTIONS.find((o) => o.key === key);
  if (option === undefined) throw new UnknownSettingError(key);
  return option;
}

/** The value as stored, checked against its option's kind; throws SettingValueError. */
function checkValue(option: SettingOption, text: string): string {
  const value = text.trim();
  if (value === "") throw new SettingValueError(option, "needs a value: give one, or unset it.");
  if (/[\r\n]/.test(value)) throw new SettingValueError(option, "takes one line.");
  return value;
}

/** A level and its target: the user, or a project by name. */
export type SettingPlace = { level: "user" } | { level: "project"; project: string };

/** Where a value that acts comes from. */
export type SettingOrigin =
  | { kind: "task" }
  | { kind: "project"; project: string }
  | { kind: "user"; key: string }
  | { kind: "variable"; name: string }
  | { kind: "default" };

export interface SettingValue {
  /** The value that acts; null: the option's default is nothing attn chooses. */
  value: string | null;
  origin: SettingOrigin;
}

/** How an origin is shown: `project demo`, `user`, `user's model.designer`, `set by ATTN_MODEL for this daemon`. */
export function originText(origin: SettingOrigin, key?: string): string {
  switch (origin.kind) {
    case "task":
      return "the task's own";
    case "project":
      return `project ${origin.project}`;
    case "user":
      return origin.key === key || key === undefined ? "user" : `user's ${origin.key}`;
    case "variable":
      return `set by ${origin.name} for this daemon`;
    case "default":
      return "default";
  }
}

/** How a value is shown: itself, or what its default means. */
export function valueText(option: SettingOption, value: string | null): string {
  return value ?? option.defaultText;
}

function projectId(db: DatabaseSync, name: string): number {
  const row = db.prepare("SELECT id FROM projects WHERE name = ?").get(name) as { id: number } | undefined;
  if (row === undefined) throw new UnknownProjectError(name);
  return Number(row.id);
}

function checkLevel(option: SettingOption, level: SettingLevel): void {
  if (!option.levels.includes(level)) throw new SettingLevelError(option, level);
}

/** The stored value of `key` at a level, or undefined when none is set there. */
function stored(db: DatabaseSync, key: string, level: SettingLevel, projectIdOrNull: number | null): string | undefined {
  const row = db
    .prepare("SELECT value FROM settings WHERE level = ? AND key = ? AND project_id IS ? AND repository IS NULL")
    .get(level, key, projectIdOrNull) as { value: string } | undefined;
  return row === undefined ? undefined : (JSON.parse(row.value) as string);
}

/**
 * Set an option's value at a place. Refuses an unknown key (UnknownSettingError), a
 * level the option does not have (SettingLevelError), a value of the wrong kind
 * (SettingValueError) and an unknown project (UnknownProjectError). Returns the value stored.
 */
export function setSetting(db: DatabaseSync, key: string, text: string, place: SettingPlace): string {
  const option = settingOption(key);
  checkLevel(option, place.level);
  const value = checkValue(option, text);
  const pid = place.level === "project" ? projectId(db, place.project) : null;
  db.prepare(
    `INSERT INTO settings (level, project_id, key, value) VALUES (?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(place.level, pid, key, JSON.stringify(value));
  return value;
}

/** Remove an option's value at a place; false when none was set there. Refuses as `setSetting` does. */
export function unsetSetting(db: DatabaseSync, key: string, place: SettingPlace): boolean {
  const option = settingOption(key);
  checkLevel(option, place.level);
  const pid = place.level === "project" ? projectId(db, place.project) : null;
  const result = db
    .prepare("DELETE FROM settings WHERE level = ? AND key = ? AND project_id IS ? AND repository IS NULL")
    .run(place.level, key, pid);
  return Number(result.changes) > 0;
}

/** The value at the user level: the variable when the daemon has it, else the stored value, else the default. */
function userValue(db: DatabaseSync, option: SettingOption, variables: Record<string, string>): SettingValue | undefined {
  if (option.variable !== undefined && variables[option.variable] !== undefined) {
    return { value: variables[option.variable]!, origin: { kind: "variable", name: option.variable } };
  }
  const value = stored(db, option.key, "user", null);
  return value === undefined ? undefined : { value, origin: { kind: "user", key: option.key } };
}

const DEFAULT_ORIGIN: SettingOrigin = { kind: "default" };

/** What a task needs to have its settings worked out. */
export interface SettingTask {
  model: string | null;
  project: string;
  type: string;
}

/**
 * The value of an option that acts, and where it comes from: at a place (the user, a
 * project), or for a task. `variables` are those the daemon was started with (see
 * `settingVariables`): the core never reads the environment itself.
 *
 * The order, most specific first: the task's own (only `model` has one), the project's,
 * the user's per-type variant (`model.<type>`), the user's (replaced by its variable),
 * the default. A per-type key asked for itself is read at the user level only.
 */
export function settingValue(
  db: DatabaseSync,
  key: string,
  at: SettingPlace | { task: SettingTask },
  variables: Record<string, string> = {},
): SettingValue {
  const option = settingOption(key);
  if ("task" in at) {
    const { task } = at;
    if (key === "model" && task.model !== null) return { value: task.model, origin: { kind: "task" } };
    if (option.levels.includes("project")) {
      const value = stored(db, key, "project", projectId(db, task.project));
      if (value !== undefined) return { value, origin: { kind: "project", project: task.project } };
    }
    const variant = SETTING_OPTIONS.find((o) => o.variantOf?.key === key && o.variantOf.type === task.type);
    if (variant !== undefined) {
      const value = stored(db, variant.key, "user", null);
      if (value !== undefined) return { value, origin: { kind: "user", key: variant.key } };
    }
    return userValue(db, option, variables) ?? { value: option.default, origin: DEFAULT_ORIGIN };
  }
  checkLevel(option, at.level);
  if (at.level === "project") {
    const value = stored(db, key, "project", projectId(db, at.project));
    if (value !== undefined) return { value, origin: { kind: "project", project: at.project } };
  }
  return userValue(db, option, variables) ?? { value: option.default, origin: DEFAULT_ORIGIN };
}

/** Every option of a level, with the value that acts there and where it comes from. */
export function listSettings(
  db: DatabaseSync,
  place: SettingPlace,
  variables: Record<string, string> = {},
): { option: SettingOption; setting: SettingValue }[] {
  if (place.level === "project") projectId(db, place.project);
  return SETTING_OPTIONS.filter((o) => o.levels.includes(place.level)).map((option) => ({
    option,
    setting: settingValue(db, option.key, place, variables),
  }));
}
