// The developer's own types of task (ADR 0016): their rules, their limits, and their rows
// in the store's table `custom_types`, here and nowhere else. The five built-in types stay
// in code (src/core/task-types.ts); a custom type never takes a built-in name, nor an old
// one (RENAMED_TYPES), and is never renamed, as tasks store a type's name.
//
// A custom type is the developer's text alone: it is defined from the CLI, the files given
// being read once when the command runs and their text copied here, and no agent tool
// creates, changes or removes one.

import type { DatabaseSync } from "node:sqlite";
import { checkDocTitle } from "./index.js";
import { deliverableName, handsBackText, RENAMED_TYPES, TASK_TYPES, taskType, typeLabel, type Deliverable, type WorktreeKind } from "./task-types.js";

/** The longest name of a custom type, in characters. */
export const MAX_TYPE_NAME = 30;
/** The longest summary of a custom type, in characters. */
export const MAX_TYPE_SUMMARY = 200;
/** The longest opening text of a custom type, in characters. */
export const MAX_OPENING = 10_000;
/** The most phases a custom type has (and it has one at least). */
export const MAX_PHASES = 20;
/** The longest title of a phase, in characters. */
export const MAX_PHASE_TITLE = 80;
/** The longest text of a phase, in characters. */
export const MAX_PHASE_TEXT = 10_000;
/** The icon of a custom type given none. */
export const DEFAULT_TYPE_ICON = "\u{1F9E9}";

/** What a custom type hands back: a pull request, or a doc titled as its `docTitle` says. */
export type CustomHandsBack = "pull-request" | "doc";
export const CUSTOM_HANDS_BACK: readonly CustomHandsBack[] = ["pull-request", "doc"];

/** One phase of a custom type: a title and the developer's text, as given. */
export interface Phase {
  title: string;
  text: string;
}

/** A custom type, as stored. */
export interface CustomType {
  name: string;
  icon: string;
  summary: string;
  handsBack: CustomHandsBack;
  /** The title of the doc a doc type hands back; null for a pull request type. */
  docTitle: string | null;
  /** The opening text, as given; "" when there is none. */
  opening: string;
  phases: Phase[];
  createdAt: string;
  updatedAt: string;
}

/** A custom type to add: everything but the dates; the icon and the opening text optional. */
export interface CustomTypeInput {
  icon?: string;
  summary: string;
  handsBack: string;
  docTitle?: string;
  opening?: string;
  phases: Phase[];
}

/** A change to a custom type: what is given is changed, the rest kept. */
export type CustomTypeChange = Partial<CustomTypeInput>;

/** A definition or a change of a custom type refused, with the reason. Nothing is stored. */
export class CustomTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomTypeError";
  }
}

/** A change refused because open tasks have the type (removal, or what it hands back): its message names them. */
export class CustomTypeInUseError extends CustomTypeError {
  constructor(message: string) {
    super(message);
    this.name = "CustomTypeInUseError";
  }
}

/** A name that names no custom type. */
export class UnknownCustomTypeError extends CustomTypeError {
  constructor(name: string) {
    super(`There is no type named "${name}".`);
    this.name = "UnknownCustomTypeError";
  }
}

const NAME = /^[a-z][a-z0-9-]*$/;
/** The name the page's form that adds a type takes its address from (`/types/new`): no type has it. */
const RESERVED_NAME = "new";

/**
 * Checks a new type's name: lower-case letters, digits and dashes, starting with a letter,
 * at most MAX_TYPE_NAME characters, neither a built-in type's name nor an old one.
 */
function checkName(name: string): string {
  if (taskType(name) !== undefined) throw new CustomTypeError(`"${name}" is built into sameboard: choose another name.`);
  if (Object.hasOwn(RENAMED_TYPES, name)) {
    throw new CustomTypeError(`"${name}" is an old name of the built-in type "${RENAMED_TYPES[name]}": choose another name.`);
  }
  if (name === RESERVED_NAME) throw new CustomTypeError(`"${name}" is kept for the page's form that adds a type: choose another name.`);
  if (name.length > MAX_TYPE_NAME) throw new CustomTypeError(`A type's name is at most ${MAX_TYPE_NAME} characters.`);
  if (!NAME.test(name)) {
    throw new CustomTypeError(`"${name}" is not a type's name: use lower-case letters, digits and dashes, starting with a letter.`);
  }
  return name;
}

/** Whether `text` is one emoji: one grapheme, a pictograph, a flag or a keycap. */
function isOneEmoji(text: string): boolean {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)];
  if (graphemes.length !== 1) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(text);
}

function checkIcon(icon: string): string {
  if (!isOneEmoji(icon)) throw new CustomTypeError(`The icon is one emoji; "${icon}" is not.`);
  return icon;
}

function checkSummary(summary: string): string {
  const s = summary.trim();
  if (s === "") throw new CustomTypeError("A type needs a summary: one line saying what it is for.");
  if (/[\r\n]/.test(s)) throw new CustomTypeError("The summary is one line; it cannot contain a line break.");
  if (s.length > MAX_TYPE_SUMMARY) throw new CustomTypeError(`The summary is at most ${MAX_TYPE_SUMMARY} characters.`);
  return s;
}

function checkHandsBack(handsBack: string): CustomHandsBack {
  if (!(CUSTOM_HANDS_BACK as readonly string[]).includes(handsBack)) {
    throw new CustomTypeError(`A type hands back ${CUSTOM_HANDS_BACK.join(" or ")}, not "${handsBack}".`);
  }
  return handsBack as CustomHandsBack;
}

function checkOpening(opening: string): string {
  if (opening.length > MAX_OPENING) {
    throw new CustomTypeError(`The opening text is ${opening.length} characters; it is at most ${MAX_OPENING}.`);
  }
  return opening;
}

function checkPhases(phases: readonly Phase[]): Phase[] {
  if (phases.length === 0) throw new CustomTypeError("A type needs one phase at least.");
  if (phases.length > MAX_PHASES) throw new CustomTypeError(`A type has at most ${MAX_PHASES} phases; ${phases.length} were given.`);
  return phases.map((phase, i) => {
    const n = i + 1;
    const title = phase.title.trim();
    if (title === "") throw new CustomTypeError(`Phase ${n} needs a title.`);
    if (/[\r\n]/.test(title)) throw new CustomTypeError(`The title of phase ${n} is one line; it cannot contain a line break.`);
    if (title.length > MAX_PHASE_TITLE) throw new CustomTypeError(`The title of phase ${n} is at most ${MAX_PHASE_TITLE} characters.`);
    if (phase.text.trim() === "") throw new CustomTypeError(`Phase ${n} ("${title}") has no text.`);
    if (phase.text.length > MAX_PHASE_TEXT) {
      throw new CustomTypeError(`The text of phase ${n} ("${title}") is ${phase.text.length} characters; it is at most ${MAX_PHASE_TEXT}.`);
    }
    return { title, text: phase.text };
  });
}

/** A doc type's title (the docs' rule), required; a pull request type takes none. */
function checkDocTitleFor(handsBack: CustomHandsBack, docTitle: string | null | undefined): string | null {
  if (handsBack === "pull-request") {
    if (docTitle !== undefined && docTitle !== null) throw new CustomTypeError("A type that hands back a pull request takes no doc title.");
    return null;
  }
  if (docTitle === undefined || docTitle === null) throw new CustomTypeError("A type that hands back a doc needs the doc's title.");
  try {
    return checkDocTitle(docTitle);
  } catch (err) {
    throw new CustomTypeError(`The doc title: ${(err as Error).message}`);
  }
}

interface Row {
  name: string;
  icon: string;
  summary: string;
  hands_back: CustomHandsBack;
  doc_title: string | null;
  opening: string;
  phases: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS = "name, icon, summary, hands_back, doc_title, opening, phases, created_at, updated_at";

function fromRow(r: Row): CustomType {
  return {
    name: r.name,
    icon: r.icon,
    summary: r.summary,
    handsBack: r.hands_back,
    docTitle: r.doc_title,
    opening: r.opening,
    phases: JSON.parse(r.phases) as Phase[],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Every custom type, by name. */
export function customTypes(db: DatabaseSync): CustomType[] {
  return (db.prepare(`SELECT ${COLUMNS} FROM custom_types ORDER BY name`).all() as unknown as Row[]).map(fromRow);
}

/** The custom type named `name`, or undefined. */
export function customType(db: DatabaseSync, name: string): CustomType | undefined {
  const row = db.prepare(`SELECT ${COLUMNS} FROM custom_types WHERE name = ?`).get(name) as unknown as Row | undefined;
  return row === undefined ? undefined : fromRow(row);
}

/** Adds a custom type, every rule checked first; refused with a CustomTypeError, nothing stored. */
export function addCustomType(db: DatabaseSync, name: string, input: CustomTypeInput, now: Date = new Date()): CustomType {
  checkName(name);
  if (customType(db, name) !== undefined) throw new CustomTypeError(`A type named "${name}" already exists.`);
  const icon = input.icon === undefined ? DEFAULT_TYPE_ICON : checkIcon(input.icon);
  const summary = checkSummary(input.summary);
  const handsBack = checkHandsBack(input.handsBack);
  const docTitle = checkDocTitleFor(handsBack, input.docTitle);
  const opening = checkOpening(input.opening ?? "");
  const phases = checkPhases(input.phases);
  const at = now.toISOString();
  db.prepare(`INSERT INTO custom_types (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    name, icon, summary, handsBack, docTitle, opening, JSON.stringify(phases), at, at,
  );
  return customType(db, name)!;
}

/** The custom type named `name`, refused for a built-in type and for a name no type has. */
function existing(db: DatabaseSync, name: string, verb: string): CustomType {
  if (taskType(name) !== undefined) throw new CustomTypeError(`"${name}" is built into sameboard: it cannot be ${verb}.`);
  const type = customType(db, name);
  if (type === undefined) throw new UnknownCustomTypeError(name);
  return type;
}

/**
 * Changes what `change` gives of a custom type and keeps the rest; given phases replace the
 * whole list. A change to a pull request hand-back drops the doc title. The name never changes.
 */
export function editCustomType(db: DatabaseSync, name: string, change: CustomTypeChange, now: Date = new Date()): CustomType {
  const old = existing(db, name, "changed");
  if (Object.values(change).every((v) => v === undefined)) throw new CustomTypeError("Nothing to change: give what to change.");
  const icon = change.icon === undefined ? old.icon : checkIcon(change.icon);
  const summary = change.summary === undefined ? old.summary : checkSummary(change.summary);
  const handsBack = change.handsBack === undefined ? old.handsBack : checkHandsBack(change.handsBack);
  const docTitle = checkDocTitleFor(
    handsBack,
    change.docTitle !== undefined ? change.docTitle : handsBack === "pull-request" ? null : old.docTitle,
  );
  const opening = change.opening === undefined ? old.opening : checkOpening(change.opening);
  const phases = change.phases === undefined ? old.phases : checkPhases(change.phases);
  // What it hands back is what sameboard checks of a task's hand-back: fixed while a task of it works (decision 6).
  if (handsBack !== old.handsBack || docTitle !== old.docTitle) {
    const started = openTasksOf(db, name, { started: true });
    if (started.length > 0) {
      throw new CustomTypeInUseError(
        `What "${name}" hands back cannot change: open tasks of it have started (${started.join(", ")}). Change it once they are closed.`,
      );
    }
  }
  db.prepare(
    "UPDATE custom_types SET icon = ?, summary = ?, hands_back = ?, doc_title = ?, opening = ?, phases = ?, updated_at = ? WHERE name = ?",
  ).run(icon, summary, handsBack, docTitle, opening, JSON.stringify(phases), now.toISOString(), name);
  return customType(db, name)!;
}

/** The open tasks of type `name` (`project#id`), those started alone with `started`, by id. */
function openTasksOf(db: DatabaseSync, name: string, { started = false }: { started?: boolean } = {}): string[] {
  const rows = db
    .prepare(
      `SELECT t.id, p.name AS project FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.type = ? AND t.state NOT IN ('done', 'dropped')${started ? " AND t.started_at IS NOT NULL" : ""} ORDER BY t.id`,
    )
    .all(name) as { id: number; project: string }[];
  return rows.map((r) => `${r.project}#${r.id}`);
}

/** Removes a custom type; refused for a built-in type, for a name no type has, and while an open task has it (decision 6). */
export function removeCustomType(db: DatabaseSync, name: string): void {
  existing(db, name, "removed");
  const open = openTasksOf(db, name);
  if (open.length > 0) {
    throw new CustomTypeInUseError(`The type "${name}" cannot be removed: open tasks have it (${open.join(", ")}). Close them first.`);
  }
  db.prepare("DELETE FROM custom_types WHERE name = ?").run(name);
}

/** What a custom type hands back, in words: "a pull request", "a doc titled Review". */
export function customHandsBackText(type: Pick<CustomType, "handsBack" | "docTitle">): string {
  return type.handsBack === "pull-request" ? "a pull request" : `a doc titled ${type.docTitle}`;
}

/**
 * What a task's type decides that the core and the daemon check, whether the type is built
 * in or the developer's: what its task hands back, in words and as sameboard checks it, and its
 * kind of worktree (a custom pull request type on a branch, a doc type with none).
 */
export interface TypeRules {
  name: string;
  /** Null for a human type (ADR 0018): its tasks never get a worktree. */
  worktree: WorktreeKind | null;
  /** A built-in deliverable, or a custom type's doc; null for a human type, which hands back nothing. */
  handsBack: Deliverable | { doc: string } | null;
  /** The custom type, when it is one. */
  custom?: CustomType;
}

/** The rules of the type named `name`, built in or custom; undefined for a name no type has. */
export function typeRules(db: DatabaseSync, name: string): TypeRules | undefined {
  const builtIn = taskType(name);
  if (builtIn?.developer === true) return { name, worktree: null, handsBack: null };
  if (builtIn !== undefined) return { name, worktree: builtIn.worktree, handsBack: builtIn.handsBack };
  const custom = customType(db, name);
  if (custom === undefined) return undefined;
  return custom.handsBack === "pull-request"
    ? { name, worktree: "branch", handsBack: "pull-request", custom }
    : { name, worktree: "detached", handsBack: { doc: custom.docTitle! }, custom };
}

/** What a type's task hands back, in words. */
export function handsBackName(rules: TypeRules): string {
  if (rules.handsBack === null) return "nothing";
  return typeof rules.handsBack === "string" ? deliverableName(rules.handsBack) : `a doc titled ${rules.handsBack.doc}`;
}

/** One type a task can have, built in or the developer's, as every list of types shows it. */
export interface TypeEntry {
  name: string;
  icon: string;
  /** What its task hands back, in words: "a pull request", "a doc titled Review". */
  handsBack: string;
  /** What it is for, in one line: a custom type's; a built-in type has none. */
  summary: string | null;
  custom: boolean;
}

/** Every type, the built-in ones in their order, then the developer's by name: the one list the page, the CLI and the agent tools share. */
export function listTypes(db: DatabaseSync): TypeEntry[] {
  return [
    ...TASK_TYPES.map((t) => ({ name: t.name, icon: t.icon, handsBack: handsBackText(t), summary: null, custom: false })),
    ...customTypes(db).map((t) => ({ name: t.name, icon: t.icon, handsBack: customHandsBackText(t), summary: t.summary, custom: true })),
  ];
}

/** The names of every type, built in then custom. */
export function typeNames(db: DatabaseSync): string[] {
  return listTypes(db).map((t) => t.name);
}

/** A type's name with its icon before it ("🔎 reviewer"); the name alone for a type no one has (a custom type removed). */
export function typeLabelFor(db: DatabaseSync, name: string): string {
  const custom = customType(db, name);
  return custom === undefined ? typeLabel(name) : `${custom.icon} ${name}`;
}
