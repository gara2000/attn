// Settings (the Decision of task system-config#109, ADR to come): values the developer
// sets for themselves (the user level), for a repository or for a project, read
// whenever they are used, so a change acts with no restart. The options are built into
// attn, one entry each, as the task types are: the store records only the values
// set, a row each.
//
// A repository is its GitHub name, `owner/repo`, in lower case (decision 6). A task's
// is recorded by the daemon when it starts it, from origin's address
// (`repositoryFromRemote`); a pull request's is read from its link.

import type { DatabaseSync } from "node:sqlite";
import { TASK_TYPES } from "./task-types.js";
import { env } from "./env.js";
import { UnknownProjectError } from "./index.js";

/** Where a value can be set: for the user, for a repository, for a project. */
export type SettingLevel = "user" | "repository" | "project";

/**
 * The kinds of value. `text`: one line, not blank, kept trimmed. `number`: a whole number
 * within the option's `range`. `onoff`: typed and shown `on` or `off`, stored as a boolean.
 * `choice`: one of the option's `choices`, kept as typed.
 */
export type SettingKind = "text" | "number" | "onoff" | "choice";

/** A value as stored (as JSON): what `SettingKind` says. */
export type SettingStored = string | number | boolean;

export interface SettingOption {
  /** The key typed in `attn config`, e.g. `model` or `model.builder`. */
  key: string;
  kind: SettingKind;
  /** For a `number`: its lowest and highest value. */
  range?: { min: number; max: number };
  /** For a `choice`: the values it takes, the default among them. */
  choices?: readonly string[];
  /** A value that is set only once its warning has been confirmed (`setSetting`'s `confirmed`). */
  confirm?: { value: SettingStored; warning: string };
  /** What acts when the value is set nowhere; null: nothing attn chooses (`defaultText` says what then). */
  default: SettingStored | null;
  /** How the default is shown when it is null. */
  defaultText: string;
  /** The levels it can be set at, the user's first. */
  levels: readonly SettingLevel[];
  /** The environment variable that replaces the user's stored value in the daemon that has it. */
  variable?: string;
  /** The option of a command that replaces the variable and the stored value in the daemon given it (`--max-agents`). */
  flag?: string;
  /** For a per-type variant (`model.<type>`): the option it refines and the type it is for. */
  variantOf?: { key: string; type: string };
  /** One line saying what it chooses. */
  about: string;
}

const MODEL_DEFAULT = "Claude Code's default";

/** What is said before full permissions are set, and confirmed (ADR 0013, decision 14); the page shows the same words. */
export const FULL_PERMISSIONS_WARNING =
  "Full permissions: agents run Claude Code with every permission check off and no sandbox. An agent can read, change and delete any file your account can, run any command, reach any host, and use every credential on this machine (SSH keys, cloud logins, your GitHub login). A page or an issue it reads can make it do so. Set it only where that is acceptable.";

/** The permission levels an agent runs at (ADR 0013, decision 10). */
export type PermissionLevel = "confined" | "full";

/** Every option, in the order lists show them. */
export const SETTING_OPTIONS: readonly SettingOption[] = [
  {
    key: "model",
    kind: "text",
    default: null,
    defaultText: MODEL_DEFAULT,
    levels: ["user", "repository", "project"],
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
      about: `The model of ${t.name} tasks created without one, unless their repository or project has one`,
    }),
  ),
  {
    key: "agents.max",
    kind: "number",
    range: { min: 1, max: 1000 },
    default: 10,
    defaultText: "10",
    levels: ["user"],
    variable: "ATTN_MAX_AGENTS",
    flag: "--max-agents",
    about: "How many agents run at the same time",
  },
  {
    key: "keep-awake",
    kind: "onoff",
    default: true,
    defaultText: "on",
    levels: ["user"],
    variable: "ATTN_KEEP_AWAKE",
    about: "Keep the Mac awake while agents run",
  },
  {
    key: "ci.nudges",
    kind: "number",
    range: { min: 0, max: 10 },
    default: 3,
    defaultText: "3",
    levels: ["user", "repository"],
    about: "How many times an agent is sent back for failed CI on one pull request, 0 never",
  },
  {
    key: "merge.checks-time-limit",
    kind: "number",
    range: { min: 5, max: 240 },
    default: 30,
    defaultText: "30",
    levels: ["repository"],
    about: "Minutes checks may run on a pull request at the head of its queue before its approval is dismissed",
  },
  {
    key: "page.conversation-order",
    kind: "choice",
    choices: ["newest", "oldest"],
    default: "newest",
    defaultText: "newest",
    levels: ["user"],
    about: "Which end of a task page's conversation comes first",
  },
  {
    key: "permissions",
    kind: "choice",
    choices: ["confined", "full"],
    default: "confined",
    defaultText: "confined",
    levels: ["user", "repository", "project"],
    confirm: { value: "full", warning: FULL_PERMISSIONS_WARNING },
    about: "How agents run: confined to their task's worktree, or with full permissions",
  },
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
export function checkValue(option: SettingOption, text: string): SettingStored {
  const value = text.trim();
  if (value === "") throw new SettingValueError(option, "needs a value: give one, or unset it.");
  if (/[\r\n]/.test(value)) throw new SettingValueError(option, "takes one line.");
  switch (option.kind) {
    case "text":
      return value;
    case "number": {
      const { min, max } = option.range!;
      const n = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
        throw new SettingValueError(option, `must be a whole number from ${min} to ${max}, not "${value}".`);
      }
      return n;
    }
    case "onoff":
      if (value !== "on" && value !== "off") throw new SettingValueError(option, `must be on or off, not "${value}".`);
      return value === "on";
    case "choice": {
      const choices = option.choices ?? [];
      if (!choices.includes(value)) throw new SettingValueError(option, `takes one of: ${choices.join(", ")}.`);
      return value;
    }
  }
}

/** Whether a value read from the store is of the option's kind (a row written by hand may not be). */
function fits(option: SettingOption, value: unknown): value is SettingStored {
  switch (option.kind) {
    case "text":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isInteger(value) && value >= option.range!.min && value <= option.range!.max;
    case "onoff":
      return typeof value === "boolean";
    case "choice":
      return typeof value === "string" && (option.choices ?? []).includes(value);
  }
}

export class RepositoryNameError extends Error {
  constructor(name: string) {
    super(`"${name}" is not a GitHub repository: give it as owner/repo, e.g. acme/demo.`);
    this.name = "RepositoryNameError";
  }
}

// GitHub's rules: an owner is letters, digits and single dashes inside; a repository is
// letters, digits, `.`, `-` and `_`, other than `.` and `..`.
const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const REPO = "[A-Za-z0-9._-]{1,100}";
const NAME = new RegExp(`^(${OWNER})/(${REPO})$`);

/** `owner/repo` checked and in lower case, as the store records it; throws RepositoryNameError. */
export function repositoryName(text: string): string {
  const name = text.trim();
  const m = NAME.exec(name);
  if (m === null || m[2] === "." || m[2] === ".." || m[1]!.endsWith("-")) throw new RepositoryNameError(text);
  return name.toLowerCase();
}

/** The name, or undefined when `owner` and `repo` do not make one. */
function nameOf(owner: string, repo: string): string | undefined {
  try {
    return repositoryName(`${owner}/${repo}`);
  } catch {
    return undefined;
  }
}

// A remote on GitHub: https://github.com/o/r, git@github.com:o/r or
// ssh://git@github.com/o/r, each with or without `.git`.
const REMOTES = [
  /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
];

/** The repository of a git remote's address; undefined for anything not on GitHub in an accepted form. */
export function repositoryFromRemote(url: string): string | undefined {
  for (const form of REMOTES) {
    const m = form.exec(url.trim());
    if (m !== null) return nameOf(m[1]!, m[2]!);
  }
  return undefined;
}

/** The repository of a pull request, read from its link; undefined when it is not a GitHub pull request's. */
export function repositoryOfPullRequest(url: string): string | undefined {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/\d+$/.exec(url);
  return m === null ? undefined : nameOf(m[1]!, m[2]!);
}

/** A level and its target: the user, a repository by its name (`owner/repo`), or a project by name. */
export type SettingPlace =
  | { level: "user" }
  | { level: "repository"; repository: string }
  | { level: "project"; project: string };

/** Where a value that acts comes from. */
export type SettingOrigin =
  | { kind: "task" }
  | { kind: "repository"; repository: string }
  | { kind: "project"; project: string }
  | { kind: "user"; key: string }
  | { kind: "variable"; name: string }
  | { kind: "default" };

export interface SettingValue {
  /** The value that acts; null: the option's default is nothing attn chooses. */
  value: SettingStored | null;
  origin: SettingOrigin;
}

/** How an origin is shown: `repository acme/demo`, `project demo`, `user`, `user's model.designer`, `set by ATTN_MODEL for this daemon`. */
export function originText(origin: SettingOrigin, key?: string): string {
  switch (origin.kind) {
    case "task":
      return "the task's own";
    case "repository":
      return `repository ${origin.repository}`;
    case "project":
      return `project ${origin.project}`;
    case "user":
      return origin.key === key || key === undefined ? "user" : `user's ${origin.key}`;
    case "variable":
      return `set by ${origin.name} for this daemon`; // a variable, or the option of the command that started it
    case "default":
      return "default";
  }
}

/** How a value is shown: itself, or what its default means. */
export function valueText(option: SettingOption, value: SettingStored | null): string {
  if (value === null) return option.defaultText;
  return option.kind === "onoff" ? (value ? "on" : "off") : String(value);
}

function projectId(db: DatabaseSync, name: string): number {
  const row = db.prepare("SELECT id FROM projects WHERE name = ?").get(name) as { id: number } | undefined;
  if (row === undefined) throw new UnknownProjectError(name);
  return Number(row.id);
}

function checkLevel(option: SettingOption, level: SettingLevel): void {
  if (!option.levels.includes(level)) throw new SettingLevelError(option, level);
}

/** A place's target as the table holds it: a project's id, a repository's name, or neither. */
interface Target {
  level: SettingLevel;
  projectId: number | null;
  repository: string | null;
}

/** The target of a place; refuses an unknown project and a repository that is no name. */
function target(db: DatabaseSync, place: SettingPlace): Target {
  switch (place.level) {
    case "user":
      return { level: "user", projectId: null, repository: null };
    case "repository":
      return { level: "repository", projectId: null, repository: repositoryName(place.repository) };
    case "project":
      return { level: "project", projectId: projectId(db, place.project), repository: null };
  }
}

const USER: Target = { level: "user", projectId: null, repository: null };

/** The stored value of `key` at a target, or undefined when none is set there. */
function stored(db: DatabaseSync, key: string, at: Target): SettingStored | undefined {
  const row = db
    .prepare("SELECT value FROM settings WHERE level = ? AND key = ? AND project_id IS ? AND repository IS ?")
    .get(at.level, key, at.projectId, at.repository) as { value: string } | undefined;
  if (row === undefined) return undefined;
  const value: unknown = JSON.parse(row.value);
  return fits(settingOption(key), value) ? value : undefined;
}

/** A value that needs its warning confirmed was set without the confirmation (ADR 0013, m8). */
export class ConfirmationNeededError extends Error {
  constructor(
    readonly option: SettingOption,
    readonly warning: string,
  ) {
    super(`${option.key} ${valueText(option, option.confirm!.value)} needs a confirmation: ${warning}`);
    this.name = "ConfirmationNeededError";
  }
}

/** Whether setting `text` for `key` needs its warning confirmed: the warning, or undefined. Throws as `setSetting` does for an unknown key or a bad value. */
export function confirmationFor(key: string, text: string): string | undefined {
  const option = settingOption(key);
  if (option.confirm === undefined) return undefined;
  return checkValue(option, text) === option.confirm.value ? option.confirm.warning : undefined;
}

/**
 * Set an option's value at a place. Refuses an unknown key (UnknownSettingError), a
 * level the option does not have (SettingLevelError), a value of the wrong kind
 * (SettingValueError), an unknown project (UnknownProjectError) and a repository that
 * is no `owner/repo` (RepositoryNameError). A value whose warning must be confirmed
 * (full permissions) is refused unless the caller says it was (`confirmed`), with
 * ConfirmationNeededError: each caller asks in its own way, and none can skip it.
 * Returns the value stored.
 */
export function setSetting(
  db: DatabaseSync,
  key: string,
  text: string,
  place: SettingPlace,
  options: { confirmed?: boolean } = {},
): SettingStored {
  const option = settingOption(key);
  checkLevel(option, place.level);
  const value = checkValue(option, text);
  const at = target(db, place);
  if (option.confirm !== undefined && value === option.confirm.value && options.confirmed !== true) {
    throw new ConfirmationNeededError(option, option.confirm.warning);
  }
  db.prepare(
    `INSERT INTO settings (level, project_id, repository, key, value) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(at.level, at.projectId, at.repository, key, JSON.stringify(value));
  return value;
}

/** Remove an option's value at a place; false when none was set there. Refuses as `setSetting` does. */
export function unsetSetting(db: DatabaseSync, key: string, place: SettingPlace): boolean {
  const option = settingOption(key);
  checkLevel(option, place.level);
  const at = target(db, place);
  const result = db
    .prepare("DELETE FROM settings WHERE level = ? AND key = ? AND project_id IS ? AND repository IS ?")
    .run(at.level, key, at.projectId, at.repository);
  return Number(result.changes) > 0;
}

/** The value at the user level: the variable when the daemon has it, else the stored value, else the default. */
function userValue(db: DatabaseSync, option: SettingOption, variables: Record<string, string>): SettingValue | undefined {
  // The command's option, then the variable; one that is not of the kind is ignored (the CLI refuses it before a daemon starts).
  for (const name of [option.flag, option.variable]) {
    const text = name === undefined ? undefined : variables[name];
    if (name === undefined || text === undefined) continue;
    try {
      return { value: checkValue(option, text), origin: { kind: "variable", name } };
    } catch (err) {
      if (!(err instanceof SettingValueError)) throw err;
    }
  }
  const value = stored(db, option.key, USER);
  return value === undefined ? undefined : { value, origin: { kind: "user", key: option.key } };
}

const DEFAULT_ORIGIN: SettingOrigin = { kind: "default" };

/** What a task needs to have its settings worked out. */
export interface SettingTask {
  model: string | null;
  project: string;
  type: string;
  /** Its repository's name, once the daemon has recorded it; null: unknown, or none. */
  repository: string | null;
}

/**
 * The value of an option that acts, and where it comes from: at a place (the user, a
 * repository by its name alone, a project), or for a task. `variables` are those the
 * daemon was started with (see `settingVariables`): the core never reads the
 * environment itself.
 *
 * The order for a task, most specific first (decision 7): the task's own (only `model`
 * has one), its repository's, its project's, the user's per-type variant
 * (`model.<type>`), the user's (replaced by its variable), the default. At a repository
 * or a project: its value, else the user's, else the default. A per-type key asked for
 * itself is read at the user level only.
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
    if (option.levels.includes("repository") && task.repository !== null) {
      const value = stored(db, key, { level: "repository", projectId: null, repository: task.repository });
      if (value !== undefined) return { value, origin: { kind: "repository", repository: task.repository } };
    }
    if (option.levels.includes("project")) {
      const value = stored(db, key, { level: "project", projectId: projectId(db, task.project), repository: null });
      if (value !== undefined) return { value, origin: { kind: "project", project: task.project } };
    }
    const variant = SETTING_OPTIONS.find((o) => o.variantOf?.key === key && o.variantOf.type === task.type);
    if (variant !== undefined) {
      const value = stored(db, variant.key, USER);
      if (value !== undefined) return { value, origin: { kind: "user", key: variant.key } };
    }
    return userValue(db, option, variables) ?? { value: option.default, origin: DEFAULT_ORIGIN };
  }
  checkLevel(option, at.level);
  const place = target(db, at);
  if (place.repository !== null) {
    const value = stored(db, key, place);
    if (value !== undefined) return { value, origin: { kind: "repository", repository: place.repository } };
  }
  if (at.level === "project") {
    const value = stored(db, key, place);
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
  target(db, place);
  return SETTING_OPTIONS.filter((o) => o.levels.includes(place.level)).map((option) => ({
    option,
    setting: settingValue(db, option.key, place, variables),
  }));
}

/**
 * The repositories Switch has seen, sorted by name: recorded on a task, in a GitHub pull
 * request's link, or with a setting. For the Settings screen's level picker.
 */
export function listRepositories(db: DatabaseSync): string[] {
  const names = new Set<string>();
  const rows = db
    .prepare(
      `SELECT repository AS name FROM tasks WHERE repository IS NOT NULL
       UNION SELECT repository FROM settings WHERE repository IS NOT NULL`,
    )
    .all() as { name: string }[];
  for (const r of rows) names.add(r.name);
  for (const r of db.prepare("SELECT DISTINCT url FROM pull_requests").all() as { url: string }[]) {
    const name = repositoryOfPullRequest(r.url);
    if (name !== undefined) names.add(name);
  }
  return [...names].sort();
}

/** How many times the agent of a pull request may be sent back for failed CI: its repository's `ci.nudges`, else the user's. */
export function ciNudgeLimit(db: DatabaseSync, pullRequestUrl: string): number {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  const at: SettingPlace = repository === undefined ? { level: "user" } : { level: "repository", repository };
  return settingValue(db, "ci.nudges", at).value as number;
}

/** The minutes checks may run at the head of a pull request's queue: its repository's `merge.checks-time-limit`, else the default. */
export function checksTimeLimitMinutes(db: DatabaseSync, pullRequestUrl: string): number {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  if (repository === undefined) return settingOption("merge.checks-time-limit").default as number;
  return settingValue(db, "merge.checks-time-limit", { level: "repository", repository }).value as number;
}

/** The level a task runs at, and why: recorded at its first start, kept from before levels were recorded, or the setting it would start with. */
export interface TaskPermissions {
  level: PermissionLevel;
  /** `recorded`: its first start's; `before`: it started before confinement, so full; else where the setting comes from. */
  source: { kind: "recorded" } | { kind: "before" } | { kind: "setting"; origin: SettingOrigin };
}

/**
 * The permission level of a task (ADR 0013, decision 7 and m4, m6), the one rule: the
 * level recorded at its first start; full for a task that started before levels were
 * recorded; else, not started yet, the setting it would start with (settingValue's order).
 */
export function taskPermissions(
  db: DatabaseSync,
  task: SettingTask & { permissions: PermissionLevel | null; started: boolean },
  variables: Record<string, string> = {},
): TaskPermissions {
  if (task.permissions !== null) return { level: task.permissions, source: { kind: "recorded" } };
  if (task.started) return { level: "full", source: { kind: "before" } };
  const setting = settingValue(db, "permissions", { task }, variables);
  return { level: setting.value as PermissionLevel, source: { kind: "setting", origin: setting.origin } };
}

/** How `task show` says it: `confined`, `full (started before confinement)`, `full (project demo)`. */
export function permissionsText(p: TaskPermissions): string {
  if (p.source.kind === "before") return `${p.level} (started before confinement)`;
  if (p.source.kind === "setting" && p.source.origin.kind !== "default") return `${p.level} (${originText(p.source.origin, "permissions")})`;
  return p.level;
}
