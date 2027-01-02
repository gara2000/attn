// Settings (the Decision of task system-config#109, ADR to come): values the developer
// sets for themselves (the user level), for a repository or for a project, read
// whenever they are used, so a change acts with no restart. The options are built into
// sameboard, one entry each, as the task types are: the store records only the values
// set, a row each.
//
// A repository is its GitHub name, `owner/repo`, in lower case (decision 6). A task's
// is recorded by the daemon when it starts it, from origin's address
// (`repositoryFromRemote`); a pull request's is read from its link.

import type { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { statSync } from "node:fs";
import { posix } from "node:path";
import { AGENT_TYPES } from "./task-types.js";
import { env } from "./env.js";
import { UnknownProjectError } from "./index.js";
import { claudeConfigPath, namedServers, packageRunner, runnerRefusal } from "./claude-servers.js";

/** Where a value can be set: for the user, for a repository, for a project. */
export type SettingLevel = "user" | "repository" | "project";

/**
 * The kinds of value. `text`: one line, not blank, kept trimmed. `number`: a whole number
 * within the option's `range`. `onoff`: typed and shown `on` or `off`, stored as a boolean.
 * `choice`: one of the option's `choices`, kept as typed. `list`: entries of the option's
 * `entries` kind, stored as an array; `config set` adds one entry and `config unset` removes
 * one or clears the level's list, and the lists of every level that applies add up.
 * `multichoice`: one or more of the option's `choices`, typed and shown comma-separated, stored
 * as an array in their order.
 * `levels`: one whole number within the option's `range` for each of its `parts`, typed
 * comma-separated and shown `90 / 100 / 100`, stored as an array in that order; `config set
 * --level <n>` changes one alone (task 345).
 */
export type SettingKind = "text" | "number" | "onoff" | "choice" | "list" | "multichoice" | "levels";

/** What one entry of a `list` is: a host, a path, an MCP server's name, or one of the developer's rules for agents. */
export type EntryKind = "host" | "path" | "server" | "rule";

/** The longest rule the developer sets for agents, in characters (`rules`, m1 of the Brief of rules-support#482). */
export const MAX_RULE = 500;
/** How many rules one level holds at most (`rules`). */
export const MAX_RULES = 20;

/** A value as stored (as JSON): what `SettingKind` says. */
export type SettingStored = string | number | boolean | string[] | number[];

export interface SettingOption {
  /** The key typed in `sameboard config`, e.g. `model` or `model.builder`. */
  key: string;
  kind: SettingKind;
  /** For a `number`, and each number of a `levels`: its lowest and highest value. */
  range?: { min: number; max: number };
  /** For a `levels`: what each of its numbers is, in order (`--level 1` is the first). */
  parts?: readonly string[];
  /** For a `choice`: the values it takes, the default among them; for a `multichoice`: the values that can be listed, in the order they are stored and shown. */
  choices?: readonly string[];
  /** For a `list`: what one entry is (`checkEntry`), and whether the paths are written to (criterion 6 of business#175). */
  entries?: { kind: EntryKind; writable?: boolean };
  /** For a `choice` whose values changed: what an old typed value (`typed`, e.g. `on`) and an old stored value (`stored`, by its JSON text, e.g. `true`) mean now. */
  aliases?: { typed?: Readonly<Record<string, string>>; stored?: Readonly<Record<string, string>> };
  /** One line said each time a value or an entry is set, after it is stored (`config set` prints it). */
  notice?: string;
  /** For a `text`: the value is a directory, absolute or `~/…`, that must exist when it is set (`checkValue`); stored as its absolute path. */
  directory?: true;
  /** A value that is set only once its warning has been confirmed (`setSetting`'s `confirmed`). */
  confirm?: { value: SettingStored; warning: string };
  /** What acts when the value is set nowhere; null: nothing sameboard chooses (`defaultText` says what then). */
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
  /** The group the Settings screen shows it in; groups come in the order they first appear here. */
  group: string;
}

/** The events that can notify, in the order they are stored and shown. */
export const NOTIFY_EVENTS = ["ask", "failure", "dismissal", "merged", "quiet", "hold", "phone"] as const;
/** The events that notify unless the developer chooses: `merged` and `quiet` are off. */
export const DEFAULT_NOTIFY_EVENTS = ["ask", "failure", "dismissal", "hold", "phone"] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

const MODEL_DEFAULT = "Claude Code's default";

/** What is said before full permissions are set, and confirmed (ADR 0013, decision 14); the page shows the same words. */
export const FULL_PERMISSIONS_WARNING =
  "Full permissions: agents run Claude Code with every permission check off and no sandbox. An agent can read, change and delete any file your account can, run any command, reach any host, and use every credential on this machine (SSH keys, cloud logins, your GitHub login). A page or an issue it reads can make it do so. Set it only where that is acceptable.";

/** Said when an entry of `permissions.mcp-servers` is set (ADR 0013, decision 4). */
export const MCP_SERVER_NOTICE =
  "A named server runs outside the confinement, with your full access, for every confined agent it is given to.";

/** Said when `worktree.setup` is set (task 160): the daemon runs it, not an agent. */
export const WORKTREE_SETUP_NOTICE =
  "The command runs in each new worktree of the repository, unconfined, with your own permissions.";

/** The name of sameboard's own server in an agent's MCP configuration, which no entry may take. */
export const SAMEBOARD_SERVER = "sameboard";

/** The permission levels an agent runs at (ADR 0013, decision 10). */
export type PermissionLevel = "confined" | "full";

/** What each number of `usage.hold-at` and `usage.hold-at-weekly` holds, in order (task 345). */
export const HOLD_LEVEL_NAMES = ["new tasks", "turns", "stop"] as const;

/** When the Mac is kept awake (`keep-awake`, task 389): while agents work, always on the power adapter, always, never. */
export const KEEP_AWAKE_MODES = ["agents", "adapter", "always", "off"] as const;
export type KeepAwakeMode = (typeof KEEP_AWAKE_MODES)[number];

/** Every option, in the order lists show them. */
export const SETTING_OPTIONS: readonly SettingOption[] = [
  {
    key: "model",
    kind: "text",
    default: null,
    defaultText: MODEL_DEFAULT,
    levels: ["user", "repository", "project"],
    variable: "SAMEBOARD_MODEL",
    about: "The model of a task created without one",
    group: "Agents",
  },
  // One per agent's type: a human task has no model (ADR 0018).
  ...AGENT_TYPES.map(
    (t): SettingOption => ({
      key: `model.${t.name}`,
      kind: "text",
      default: null,
      defaultText: "the user's model",
      levels: ["user"],
      variantOf: { key: "model", type: t.name },
      about: `The model of ${t.name} tasks created without one, unless their repository or project has one`,
      group: "Agents",
    }),
  ),
  {
    key: "plan.approval",
    kind: "choice",
    choices: ["always", "when-needed", "never"],
    default: "when-needed",
    defaultText: "when-needed",
    levels: ["user", "repository", "project"],
    about: "Whether a builder's or fixer's plan waits for approval: always, when it calls for it, or never; read when a task first starts",
    group: "Agents",
  },
  {
    key: "lead.conversation-limit",
    kind: "number",
    range: { min: 50_000, max: 1_000_000 },
    default: 300_000,
    defaultText: "300000",
    levels: ["user", "project"],
    about: "The size in tokens past which a lead's conversation is renewed; the lead is told first, at a wake for its slices, to write down what is only in it",
    group: "Agents",
  },
  {
    key: "lead.wake-up",
    kind: "choice",
    choices: ["resume", "fresh-when-cold"],
    default: "resume",
    defaultText: "resume",
    levels: ["user", "project"],
    about: "How a lead is woken for its slices: resume (its session resumed, always) or fresh-when-cold (a new session that reads its doc Brief, when its last run ended more than 55 minutes before); read at each wake",
    group: "Agents",
  },
  {
    key: "lead.side-wake",
    kind: "onoff",
    default: false,
    defaultText: "off",
    levels: ["user", "project"],
    about: "Whether a lead waiting for you on a question or a plan of its own is woken for its slices, its ask left open; read at each poll",
    group: "Agents",
  },
  {
    key: "agents.tasks-per-task",
    kind: "number",
    range: { min: 1, max: 1000 },
    default: 20,
    defaultText: "20",
    levels: ["user", "project"],
    about: "How many tasks one task's agent may create with create_task and file_triage, closed and dropped ones counted; read at each call",
    group: "Agents",
  },
  {
    key: "rules",
    kind: "list",
    entries: { kind: "rule" },
    default: [],
    defaultText: "none",
    levels: ["user", "repository", "project"],
    about: "Rules every agent in scope is told at each run, one line each; config set adds one",
    group: "Agents",
  },
  {
    key: "agents.max",
    kind: "number",
    range: { min: 1, max: 1000 },
    default: 10,
    defaultText: "10",
    levels: ["user"],
    variable: "SAMEBOARD_MAX_AGENTS",
    flag: "--max-agents",
    about: "How many agents run at the same time",
    group: "Machine",
  },
  {
    key: "keep-awake",
    kind: "choice",
    choices: KEEP_AWAKE_MODES,
    // Before task 389 it was on or off.
    aliases: { typed: { on: "agents" }, stored: { true: "agents", false: "off" } },
    default: "agents",
    defaultText: "agents",
    levels: ["user"],
    variable: "SAMEBOARD_KEEP_AWAKE",
    about: "When the Mac is kept awake: while agents work, always on the power adapter, always, or never (off)",
    group: "Machine",
  },
  {
    key: "usage.hold-at",
    kind: "levels",
    range: { min: 1, max: 100 },
    parts: HOLD_LEVEL_NAMES,
    default: [90, 100, 100],
    defaultText: "90 / 100 / 100",
    levels: ["user"],
    about:
      "Three shares in percent of the 5-hour window, each acting until the window resets: from the first no task never started is started (answers and retries go on); from the second no task starts or resumes, agents at work finishing their turn; from the third every agent at work is also stopped at once, resumed after the reset; 100 holds nothing before the limit",
    group: "Claude usage",
  },
  {
    key: "usage.hold-at-weekly",
    kind: "levels",
    range: { min: 1, max: 100 },
    parts: HOLD_LEVEL_NAMES,
    default: [100, 100, 100],
    defaultText: "100 / 100 / 100",
    levels: ["user"],
    about: "The same three for the weekly windows (weekly and Fable weekly); 100 holds nothing before the limit",
    group: "Claude usage",
  },
  {
    key: "notify.enabled",
    group: "Notifications",
    kind: "onoff",
    default: true,
    defaultText: "on",
    levels: ["user"],
    variable: "SAMEBOARD_NOTIFY",
    about: "Send notifications",
  },
  {
    key: "notify.events",
    group: "Notifications",
    kind: "multichoice",
    choices: NOTIFY_EVENTS,
    default: [...DEFAULT_NOTIFY_EVENTS],
    defaultText: DEFAULT_NOTIFY_EVENTS.join(","),
    levels: ["user"],
    about: "Which events notify: ask (a task asks), failure (a task fails), dismissal (an approval is dismissed), merged (a pull request is merged), quiet (no agent runs and none can start), hold (a limit of the Claude subscription is reached: no task starts until it resets), phone (the paired phone stops working because Telegram refuses the bot's token, and works again)",
  },
  {
    key: "phone.asks",
    group: "Notifications",
    kind: "onoff",
    default: true,
    defaultText: "on",
    levels: ["user", "project"],
    about: "Send the asks that wait for you to the paired phone (no effect until a phone is paired with sameboard phone pair); notify.enabled and notify.events do not govern it",
  },
  {
    key: "notify.command",
    group: "Notifications",
    kind: "text",
    default: null,
    defaultText: "the system's notifier",
    levels: ["user"],
    variable: "SAMEBOARD_NOTIFY_CMD",
    about: "A program run with the title and the message instead of the system's notifier",
  },
  {
    key: "ci.nudges",
    kind: "number",
    range: { min: 0, max: 10 },
    default: 3,
    defaultText: "3",
    levels: ["user", "repository"],
    about: "How many times an agent is sent back for failed CI on one pull request, 0 never",
    group: "Pull requests",
  },
  {
    key: "review.comments",
    kind: "onoff",
    default: true,
    defaultText: "on",
    levels: ["user", "repository"],
    about: "Send new in-line and file comments on a task's pull request to its agent",
    group: "Pull requests",
  },
  {
    key: "review.conflicts",
    kind: "onoff",
    default: false,
    defaultText: "off",
    levels: ["user", "repository"],
    about: "Send a task's agent back to merge the base in when its pull request, not approved yet, conflicts with its base",
    group: "Pull requests",
  },
  {
    key: "review.handback-checks",
    kind: "onoff",
    default: false,
    defaultText: "off",
    levels: ["user", "repository"],
    about: "Refuse a hand-back whose pull request's head lacks its base branch's tip, or that does not name the head commit",
    group: "Pull requests",
  },
  {
    key: "merge.checks-time-limit",
    kind: "number",
    range: { min: 5, max: 240 },
    default: 30,
    defaultText: "30",
    levels: ["repository"],
    about: "Minutes checks may run on a pull request at the head of its queue before its approval is dismissed",
    group: "Pull requests",
  },
  {
    key: "merge.method",
    kind: "choice",
    choices: ["merge", "squash", "rebase"],
    default: "merge",
    defaultText: "merge",
    levels: ["repository"],
    about: "How an approved pull request is merged: a merge commit, squash or rebase",
    group: "Pull requests",
  },
  {
    key: "worktree.base",
    kind: "text",
    default: null,
    defaultText: "the remote's default branch",
    levels: ["repository"],
    about: "The branch of origin a task's worktree starts from, and its pull request targets",
    group: "Worktrees",
  },
  {
    key: "worktree.setup",
    kind: "text",
    default: null,
    defaultText: "none",
    levels: ["repository"],
    notice: WORKTREE_SETUP_NOTICE,
    about: "A command the daemon runs with sh at the top of each new worktree of the repository, before the agent starts; 10 minutes at most",
    group: "Worktrees",
  },
  {
    key: "page.conversation-order",
    kind: "choice",
    choices: ["newest", "oldest"],
    default: "newest",
    defaultText: "newest",
    levels: ["user"],
    about: "Which end of a task page's conversation comes first",
    group: "Page",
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
    group: "Permissions",
  },
  {
    key: "permissions.hosts",
    kind: "list",
    entries: { kind: "host" },
    default: [],
    defaultText: "none added",
    levels: ["user", "repository", "project"],
    about: "Hosts a confined agent's commands can reach, besides the built-in list; config set adds one",
    group: "Permissions",
  },
  {
    key: "permissions.read",
    kind: "list",
    entries: { kind: "path" },
    default: [],
    defaultText: "none added",
    levels: ["user", "repository", "project"],
    about: "Paths a confined agent can read outside its worktree, besides the built-in list; config set adds one",
    group: "Permissions",
  },
  {
    key: "permissions.write",
    kind: "list",
    entries: { kind: "path", writable: true },
    default: [],
    defaultText: "none added",
    levels: ["user", "repository", "project"],
    about: "Paths a confined agent can write (and read) outside its worktree, besides the built-in list; config set adds one",
    group: "Permissions",
  },
  {
    key: "permissions.mcp-servers",
    kind: "list",
    entries: { kind: "server" },
    default: [],
    defaultText: "none",
    levels: ["user", "repository", "project"],
    notice: MCP_SERVER_NOTICE,
    about: "Your own MCP servers (user scope of ~/.claude.json, by name) a confined agent gets beside sameboard's; config set adds one",
    group: "Permissions",
  },
  {
    key: "task.start",
    kind: "choice",
    choices: ["ready", "backlog"],
    default: "ready",
    defaultText: "ready",
    levels: ["user"],
    about: "The state a task you create starts in, unless you say: ready (an agent starts on it) or backlog",
    group: "New tasks",
  },
  {
    key: "project.dir",
    kind: "text",
    directory: true,
    default: null,
    defaultText: "none",
    levels: ["project"],
    about: "The directory the New task form fills in when the project is chosen; an existing directory",
    group: "New tasks",
  },
];

/** How the daemon merges a pull request (`merge.method`, decision 12 of the settings design). */
export type MergeMethod = "merge" | "squash" | "rebase";

/** The environment variables options read, by name. */
export const SETTING_VARIABLES: readonly string[] = SETTING_OPTIONS.flatMap((o) => (o.variable ? [o.variable] : []));

/** The option variables set (and not empty) in `env`: what a daemon started with that environment uses. */
export function settingVariables(vars: NodeJS.ProcessEnv): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of SETTING_VARIABLES) {
    const value = env(name.replace(/^SAMEBOARD_/, ""), vars);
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

/** What an old value means now, if it is one of `aliases` (own keys only). */
function aliasOf(aliases: Readonly<Record<string, string>> | undefined, value: string): string | undefined {
  return aliases !== undefined && Object.hasOwn(aliases, value) ? aliases[value] : undefined;
}

/** The value as stored, checked against its option's kind; throws SettingValueError. */
export function checkValue(option: SettingOption, text: string): SettingStored {
  // A rule is refused with its limit named, an empty one and one of several lines included.
  if (option.kind === "list" && option.entries?.kind === "rule") return [checkEntry(option, text)];
  const value = text.trim();
  if (value === "") throw new SettingValueError(option, "needs a value: give one, or unset it.");
  if (/[\r\n]/.test(value)) throw new SettingValueError(option, "takes one line.");
  switch (option.kind) {
    case "text":
      return option.directory === true ? checkDirectory(option, value) : value;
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
      const alias = aliasOf(option.aliases?.typed, value);
      if (alias !== undefined) return alias;
      if (!choices.includes(value)) throw new SettingValueError(option, `takes one of: ${choices.join(", ")}.`);
      return value;
    }
    case "list":
      return [checkEntry(option, value)];
    case "multichoice": {
      const given = value.split(",").map((c) => c.trim());
      const bad = given.find((c) => !option.choices!.includes(c));
      if (bad !== undefined) {
        throw new SettingValueError(option, `takes ${option.choices!.join(", ")}, separated by commas, not "${bad}".`);
      }
      return option.choices!.filter((c) => given.includes(c));
    }
    case "levels": {
      const { min, max } = option.range!;
      const parts = option.parts!;
      const given = value.split(",").map((n) => n.trim());
      const whole = (n: string) => /^\d+$/.test(n) && Number(n) >= min && Number(n) <= max;
      if (given.length !== parts.length || !given.every(whole)) {
        throw new SettingValueError(
          option,
          `takes ${parts.length} whole numbers from ${min} to ${max} separated by commas, one for each of ${parts.join(", ")} (e.g. ${valueTextOf(option.default as number[], ",")}), not "${value}"; to change one alone, add --level <1 to ${parts.length}>.`,
        );
      }
      return given.map(Number);
    }
  }
}

const valueTextOf = (numbers: readonly number[], separator: string) => numbers.join(separator);

/** A directory that exists, given absolute or as `~/…`, as its absolute path; throws SettingValueError. */
function checkDirectory(option: SettingOption, value: string): string {
  const path = value === "~" || value.startsWith("~/") ? posix.join(homedir(), value.slice(1)) : value;
  if (!path.startsWith("/")) throw new SettingValueError(option, `takes a directory that is absolute or starts with ~/, not "${value}".`);
  const absolute = posix.normalize(path).replace(/(.)\/$/, "$1");
  let isDirectory = false;
  try {
    isDirectory = statSync(absolute).isDirectory();
  } catch {
    // Missing or unreadable: not a directory it can use.
  }
  if (!isDirectory) throw new SettingValueError(option, `must be an existing directory, not "${value}".`);
  return absolute;
}

// A host as Claude Code's allowedDomains takes it: a name of letters, digits and dashes
// in dot-separated labels, or `*.` before one, optionally with a port.
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(\\*\\.)?${LABEL}(?:\\.${LABEL})*(?::(\\d{1,5}))?$`);

/**
 * Paths Claude Code keeps unwritable whatever `allowWrite` says (doc 158, section 9;
 * Claude Code's sandboxing docs, "Protected paths"), each as a test on the path's
 * segments: its own configuration, a repository's hooks and configuration.
 */
const PROTECTED: readonly ((segments: readonly string[], home: boolean) => boolean)[] = [
  (s, home) => home && (s[0] === ".claude" || s[0] === ".claude.json"),
  (s) => s.includes(".mcp.json"),
  (s) => s.some((x, i) => x === ".claude" && /^(settings(\.local)?\.json|skills|agents|commands|hooks)$/.test(s[i + 1] ?? "")),
  (s) => s.some((x, i) => x === ".git" && (s[i + 1] === "hooks" || s[i + 1] === "config")),
];

/** The macOS keychain: never opened to a confined agent, whatever is set (ADR 0013, decision 17). */
export const KEYCHAIN = /(^|\/)Library\/Keychains(\/|$)/;

/**
 * One entry of a list, checked and as stored. A host: a name or `*.name`, optionally
 * with `:port`, in lower case. A path: absolute or under the home as `~/…`, without `..`,
 * without a trailing `/`; never the keychain, and, to write, never a path Claude Code
 * keeps protected. Throws SettingValueError with one line.
 */
export function checkEntry(option: SettingOption, text: string): string {
  const value = text.trim();
  if (option.entries?.kind === "rule") {
    const why = value === "" ? "is empty" : /[\r\n]/.test(value) ? "has several lines" : value.length > MAX_RULE ? `has ${value.length}` : undefined;
    if (why !== undefined) throw new SettingValueError(option, `takes a rule of one line, of 1 to ${MAX_RULE} characters: this one ${why}.`);
    return value;
  }
  if (option.entries?.kind === "server") {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
      throw new SettingValueError(option, `takes the name of an MCP server (letters, digits, - and _), not "${value}".`);
    }
    if (value.toLowerCase() === SAMEBOARD_SERVER) throw new SettingValueError(option, `cannot hold ${value}: it is sameboard's own server, which every agent gets.`);
    return value;
  }
  if (option.entries?.kind === "host") {
    const host = value.toLowerCase();
    const m = HOST.exec(host);
    const port = m?.[2] === undefined ? undefined : Number(m[2]);
    if (m === null || (port !== undefined && (port < 1 || port > 65535))) {
      throw new SettingValueError(option, `takes a host name, *.name, or either with :port (e.g. example.com, *.example.com, example.com:8443), not "${value}".`);
    }
    return host;
  }
  const home = value.startsWith("~/");
  if (!home && !value.startsWith("/")) {
    throw new SettingValueError(option, `takes a path that is absolute or starts with ~/, not "${value}".`);
  }
  const rest = home ? value.slice(2) : value;
  const segments = rest.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.includes("..")) throw new SettingValueError(option, `takes a path without .., not "${value}".`);
  if (segments.length === 0) throw new SettingValueError(option, `takes a path below ${home ? "the home" : "/"}, not "${value}": it would open all of it.`);
  const path = home ? `~/${segments.join("/")}` : posix.join("/", ...segments);
  // The same path seen from the home, for the protections that hold there.
  const homeSegments = homedir().split("/").filter((s) => s !== "");
  const underHome = home || (homeSegments.length > 0 && homeSegments.every((s, i) => segments[i] === s));
  const fromHome = home ? segments : underHome ? segments.slice(homeSegments.length) : segments;
  if (KEYCHAIN.test(path)) {
    throw new SettingValueError(option, `cannot hold the keychain (${path}): it is never opened to a confined agent, since it holds Claude Code's own login (ADR 0013, decision 17).`);
  }
  if (option.entries?.writable === true && PROTECTED.some((test) => test(fromHome, underHome))) {
    throw new SettingValueError(option, `cannot hold ${path}: Claude Code keeps it unwritable whatever is allowed (its own settings and .claude directories, .mcp.json, a repository's .git/hooks and .git/config).`);
  }
  return path;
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
    case "list":
      return Array.isArray(value) && value.every((e) => typeof e === "string");
    case "levels":
      return (
        Array.isArray(value) &&
        value.length === option.parts!.length &&
        value.every((n) => typeof n === "number" && Number.isInteger(n) && n >= option.range!.min && n <= option.range!.max)
      );
    case "multichoice":
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((c) => typeof c === "string" && option.choices!.includes(c)) &&
        new Set(value).size === value.length
      );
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
  /** The value that acts; null: the option's default is nothing sameboard chooses. */
  value: SettingStored | null;
  origin: SettingOrigin;
}

/** How an origin is shown: `repository acme/demo`, `project demo`, `user`, `user's model.designer`, `set by SAMEBOARD_MODEL for this daemon`. */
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
  if (Array.isArray(value)) {
    if (option.kind === "levels") return valueTextOf(value as number[], " / ");
    if (option.kind === "multichoice") return value.join(",");
    return value.length === 0 ? option.defaultText : value.join(", ");
  }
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
  const option = settingOption(key);
  const alias = aliasOf(option.aliases?.stored, row.value);
  const value: unknown = alias ?? JSON.parse(row.value);
  return fits(option, value) ? value : undefined;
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
  options: { confirmed?: boolean; part?: number } = {},
): SettingStored {
  const option = settingOption(key);
  checkLevel(option, place.level);
  const at = target(db, place);
  if (options.part !== undefined) {
    // One number of a `levels` alone: the others kept as they act at this level.
    if (option.kind !== "levels") throw new SettingValueError(option, "is one value: set it without --level.");
    const parts = option.parts!;
    if (!Number.isInteger(options.part) || options.part < 1 || options.part > parts.length) {
      throw new SettingValueError(option, `has levels 1 to ${parts.length} (${parts.join(", ")}), not ${options.part}.`);
    }
    const one = checkValue({ ...option, kind: "number" }, text) as number;
    const levels = [...((stored(db, key, at) as number[] | undefined) ?? (option.default as number[]))];
    levels[options.part - 1] = one;
    write(db, at, key, levels);
    return levels;
  }
  const value = checkValue(option, text);
  if (option.confirm !== undefined && value === option.confirm.value && options.confirmed !== true) {
    throw new ConfirmationNeededError(option, option.confirm.warning);
  }
  if (option.kind === "list") {
    // A list's `set` adds its one entry to the level's list, which keeps the others.
    const entry = (value as string[])[0]!;
    if (option.entries?.kind === "server") {
      const { found, missing } = namedServers([entry]);
      if (missing.length > 0) {
        throw new SettingValueError(
          option,
          `cannot hold ${entry}: no user-scope server of that name in ${claudeConfigPath()} (add it with claude mcp add --scope user, then set it again).`,
        );
      }
      const runner = packageRunner(found[entry]!);
      if (runner !== undefined) throw new SettingValueError(option, `cannot hold ${entry}: it ${runnerRefusal(runner)}.`);
    }
    const list = (stored(db, key, at) as string[] | undefined) ?? [];
    if (list.includes(entry)) throw new EntryPresentError(option, entry);
    if (option.entries?.kind === "rule" && list.length >= MAX_RULES) {
      throw new SettingValueError(option, `holds at most ${MAX_RULES} rules at one level: remove one before adding another.`);
    }
    write(db, at, key, [...list, entry]);
    return [...list, entry];
  }
  write(db, at, key, value);
  return value;
}

function write(db: DatabaseSync, at: Target, key: string, value: SettingStored): void {
  db.prepare(
    `INSERT INTO settings (level, project_id, repository, key, value) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).run(at.level, at.projectId, at.repository, key, JSON.stringify(value));
}

/** A list's entry set again where it already is: nothing is added. */
export class EntryPresentError extends Error {
  constructor(
    readonly option: SettingOption,
    readonly entry: string,
  ) {
    super(`${option.key} already holds ${entry} at this level: nothing added.`);
    this.name = "EntryPresentError";
  }
}

/** A list's entry to remove that the level's list does not hold. */
export class EntryAbsentError extends Error {
  constructor(
    readonly option: SettingOption,
    readonly entry: string,
  ) {
    super(`${option.key} does not hold ${entry} at this level: nothing removed.`);
    this.name = "EntryAbsentError";
  }
}

/**
 * Remove an option's value at a place; false when none was set there. Refuses as
 * `setSetting` does. For a list, `entry` removes that one entry (EntryAbsentError when
 * the level's list does not hold it), the row going with the last one; without it, the
 * level's whole list goes. Only a list takes an entry (SettingValueError).
 */
export function unsetSetting(db: DatabaseSync, key: string, place: SettingPlace, entry?: string): boolean {
  const option = settingOption(key);
  checkLevel(option, place.level);
  const at = target(db, place);
  if (entry !== undefined) {
    if (option.kind !== "list") throw new SettingValueError(option, "is one value: unset it without naming an entry.");
    // Read back as it was stored: a host in lower case, a path as checkEntry writes it.
    let wanted = entry.trim();
    try {
      wanted = checkEntry({ ...option, entries: option.entries && { kind: option.entries.kind } }, entry);
    } catch {
      // Not a valid entry: compared as typed, so a row written by hand can still be removed.
    }
    const list = (stored(db, key, at) as string[] | undefined) ?? [];
    if (!list.includes(wanted)) throw new EntryAbsentError(option, wanted);
    const left = list.filter((e) => e !== wanted);
    if (left.length > 0) {
      write(db, at, key, left);
      return true;
    }
  }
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

/** The state a task the developer creates starts in when they do not say (`task.start`); agents' tasks start in the Backlog whatever it says. */
export function newTaskState(db: DatabaseSync): "ready" | "backlog" {
  return settingValue(db, "task.start", { level: "user" }).value === "backlog" ? "backlog" : "ready";
}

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
  if (option.kind === "list") {
    const entries = listEntries(db, key, at);
    return { value: entries.map((e) => e.entry), origin: entries[0]?.origin ?? DEFAULT_ORIGIN };
  }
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

/** One entry of a list that acts, and the level it comes from. */
export interface ListEntry {
  entry: string;
  origin: SettingOrigin;
}

/**
 * The entries of a list option that act, each with the level it comes from (ADR 0013,
 * decision 11: lists add up, a repository's never replacing the user's). For a task:
 * its repository's, its project's, the user's, in that order, without repeats; at a
 * repository or a project: its own, then the user's; for the user: the user's. `rules`
 * reads the same levels the other way, the user's first (m2 of rules-support#482). The
 * built-in lists are not among them: they are the daemon's (`src/daemon/confinement.ts`).
 */
export function listEntries(db: DatabaseSync, key: string, at: SettingPlace | { task: SettingTask }): ListEntry[] {
  const option = settingOption(key);
  if (option.kind !== "list") throw new SettingValueError(option, "is not a list.");
  const levels: { target: Target; origin: SettingOrigin }[] = [];
  if ("task" in at) {
    const { task } = at;
    if (task.repository !== null) {
      levels.push({ target: { level: "repository", projectId: null, repository: task.repository }, origin: { kind: "repository", repository: task.repository } });
    }
    levels.push({ target: { level: "project", projectId: projectId(db, task.project), repository: null }, origin: { kind: "project", project: task.project } });
  } else {
    checkLevel(option, at.level);
    const place = target(db, at);
    if (at.level === "repository") levels.push({ target: place, origin: { kind: "repository", repository: place.repository! } });
    if (at.level === "project") levels.push({ target: place, origin: { kind: "project", project: at.project } });
  }
  levels.push({ target: USER, origin: { kind: "user", key } });
  // Rules are told and shown the user's first, then the project's, then the repository's (m2).
  if (option.entries?.kind === "rule") levels.reverse();
  const found: ListEntry[] = [];
  for (const { target: t, origin } of levels) {
    for (const entry of (stored(db, key, t) as string[] | undefined) ?? []) {
      if (!found.some((f) => f.entry === entry)) found.push({ entry, origin });
    }
  }
  return found;
}

/** What a task's confined run adds to the built-in lists: each list's entries, with where each comes from. */
export interface AddedPermissions {
  hosts: ListEntry[];
  read: ListEntry[];
  write: ListEntry[];
}

/** The entries of `permissions.hosts`, `permissions.read` and `permissions.write` that act for a task, read at each run (ADR 0013, m4). */
export function addedPermissions(db: DatabaseSync, task: SettingTask): AddedPermissions {
  return {
    hosts: listEntries(db, "permissions.hosts", { task }),
    read: listEntries(db, "permissions.read", { task }),
    write: listEntries(db, "permissions.write", { task }),
  };
}

/**
 * The developer's rules that reach a task's agent, each with the level it comes from: the
 * user's, then its project's, then its repository's, each level in the order set, a rule at
 * two levels once at its first (D2, m2 and m7 of the Brief of rules-support#482). The one
 * reading of a task's rules: the daemon's launch and, later, `task show` and the page.
 */
export function taskRules(db: DatabaseSync, task: SettingTask): ListEntry[] {
  return listEntries(db, "rules", { task });
}

/** The MCP servers a task's confined run gets besides sameboard's, read at each run (ADR 0013, m4). */
export function taskMcpServers(db: DatabaseSync, task: SettingTask): ListEntry[] {
  return listEntries(db, "permissions.mcp-servers", { task });
}

/** How `task show` and `config get` show entries: `example.com (user), x.dev (project demo)`. */
export function entriesText(entries: readonly ListEntry[]): string {
  return entries.map((e) => `${e.entry} (${originText(e.origin)})`).join(", ");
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
 * The repositories sameboard has seen, sorted by name: recorded on a task, in a GitHub pull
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

/** Whether the agent of a pull request not approved is sent back when it conflicts with its base: its repository's `review.conflicts`, else the user's (task 412). */
export function conflictsSentBack(db: DatabaseSync, pullRequestUrl: string): boolean {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  const at: SettingPlace = repository === undefined ? { level: "user" } : { level: "repository", repository };
  return settingValue(db, "review.conflicts", at).value as boolean;
}

/** Whether a hand-back is checked against its pull request's head and base: its repository's `review.handback-checks`, else the user's (task 432). */
export function handBackChecked(db: DatabaseSync, pullRequestUrl: string): boolean {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  const at: SettingPlace = repository === undefined ? { level: "user" } : { level: "repository", repository };
  return settingValue(db, "review.handback-checks", at).value as boolean;
}

/** Whether new comments on the lines and files of a pull request are sent to its task's agent: its repository's `review.comments`, else the user's. */
export function reviewCommentsOn(db: DatabaseSync, pullRequestUrl: string): boolean {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  const at: SettingPlace = repository === undefined ? { level: "user" } : { level: "repository", repository };
  return settingValue(db, "review.comments", at).value as boolean;
}

/** The minutes checks may run at the head of a pull request's queue: its repository's `merge.checks-time-limit`, else the default. */
export function checksTimeLimitMinutes(db: DatabaseSync, pullRequestUrl: string): number {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  if (repository === undefined) return settingOption("merge.checks-time-limit").default as number;
  return settingValue(db, "merge.checks-time-limit", { level: "repository", repository }).value as number;
}

/** How a pull request is merged: its repository's `merge.method`, else the default. */
export function mergeMethod(db: DatabaseSync, pullRequestUrl: string): MergeMethod {
  const repository = repositoryOfPullRequest(pullRequestUrl);
  if (repository === undefined) return settingOption("merge.method").default as MergeMethod;
  return settingValue(db, "merge.method", { level: "repository", repository }).value as MergeMethod;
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
