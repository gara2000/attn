import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { MAX_DOC_TITLE, openDatabase } from "../src/core/index.js";
import {
  addCustomType,
  customType,
  customTypes,
  CustomTypeError,
  DEFAULT_TYPE_ICON,
  editCustomType,
  MAX_OPENING,
  MAX_PHASE_TEXT,
  MAX_PHASE_TITLE,
  MAX_PHASES,
  MAX_TYPE_NAME,
  MAX_TYPE_SUMMARY,
  removeCustomType,
  UnknownCustomTypeError,
  type CustomTypeInput,
} from "../src/core/custom-types.js";
import { RENAMED_TYPES, TASK_TYPES } from "../src/core/task-types.js";
import { BEFORE_CUSTOM_TYPES } from "./asks.js";
import { RUN_HOME } from "./run-home.js";

// The developer's own types of task (slice A of custom-agents#281, task 299).
let home: string;
let db: DatabaseSync;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-custom-types-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const NOW = new Date("2026-12-18T09:00:00.000Z");
const LATER = new Date("2026-12-18T10:00:00.000Z");

const REVIEWER: CustomTypeInput = {
  icon: "\u{1F50E}",
  summary: "Reviews a pull request",
  handsBack: "doc",
  docTitle: "Review",
  opening: "You review a pull request and change no code.\n",
  phases: [
    { title: "Read the change", text: "Read the diff.\n\n  Indented, kept.\n" },
    { title: "Write the review", text: "Write the review in a doc titled Review." },
  ],
};

const rows = () => db.prepare("SELECT * FROM custom_types").all();

/** Expects `define` to be refused with a message containing `reason`, and nothing stored. */
function refused(define: () => unknown, reason: string | RegExp): void {
  const before = rows();
  expect(define).toThrow(CustomTypeError);
  expect(define).toThrow(reason);
  expect(rows()).toEqual(before);
}

describe("the table custom_types", () => {
  it("is a schema step that upgrades a store from before it", () => {
    db.exec(BEFORE_CUSTOM_TYPES);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 57 });
    expect(rows()).toEqual([]);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("adding a custom type", () => {
  it("stores its definition, the texts exactly as given and the phases in order", () => {
    const type = addCustomType(db, "reviewer", REVIEWER, NOW);
    expect(type).toEqual({
      name: "reviewer",
      icon: "\u{1F50E}",
      summary: "Reviews a pull request",
      handsBack: "doc",
      docTitle: "Review",
      opening: REVIEWER.opening,
      phases: REVIEWER.phases,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    expect(customTypes(db)).toEqual([type]);
  });

  it("gives the default icon when none is given, and no opening text when none is given", () => {
    const type = addCustomType(db, "release", { summary: "Cuts a release", handsBack: "pull-request", phases: [{ title: "Tag", text: "Tag it." }] });
    expect(type.icon).toBe(DEFAULT_TYPE_ICON);
    expect(type.opening).toBe("");
    expect(type.docTitle).toBeNull();
  });

  it("takes a name of lower-case letters, digits and dashes starting with a letter, up to the limit", () => {
    const name = "a" + "-1".repeat((MAX_TYPE_NAME - 1) / 2) + (MAX_TYPE_NAME % 2 === 0 ? "b" : "");
    expect(name).toHaveLength(MAX_TYPE_NAME);
    expect(addCustomType(db, name, REVIEWER).name).toBe(name);
  });

  it("refuses a built-in type's name, saying it is built into sameboard", () => {
    for (const t of TASK_TYPES) refused(() => addCustomType(db, t.name, REVIEWER), `"${t.name}" is built into sameboard`);
  });

  it("refuses the name `new`, which is the page's form that adds a type, with a message of its own", () => {
    refused(() => addCustomType(db, "new", REVIEWER), `"new" is kept for the page's form that adds a type`);
    expect(customTypes(db)).toEqual([]);
  });

  it("refuses an old name of a built-in type, naming the new one", () => {
    for (const [old, renamed] of Object.entries(RENAMED_TYPES)) {
      refused(() => addCustomType(db, old, REVIEWER), `"${old}" is an old name of the built-in type "${renamed}"`);
    }
  });

  it("refuses a name outside the rule", () => {
    for (const name of ["Reviewer", "1st", "-x", "re_view", "re view", "", "rév"]) {
      refused(() => addCustomType(db, name, REVIEWER), "lower-case letters, digits and dashes, starting with a letter");
    }
    refused(() => addCustomType(db, "a".repeat(MAX_TYPE_NAME + 1), REVIEWER), `at most ${MAX_TYPE_NAME} characters`);
  });

  it("refuses a name already taken", () => {
    addCustomType(db, "reviewer", REVIEWER);
    refused(() => addCustomType(db, "reviewer", { ...REVIEWER, summary: "Another" }), `A type named "reviewer" already exists.`);
  });

  it("refuses an icon that is not one emoji", () => {
    for (const icon of ["", "a", "ab", "\u{1F50E}\u{1F50E}", "1"]) refused(() => addCustomType(db, "x", { ...REVIEWER, icon }), "The icon is one emoji");
    for (const icon of ["\u{1F9D1}‍\u{1F692}", "\u{1F1EB}\u{1F1F7}", "1️⃣", "☕"]) {
      expect(addCustomType(db, `x${[...icon].length}${icon.length}`, { ...REVIEWER, icon }).icon).toBe(icon);
    }
  });

  it("requires a summary of one line, up to the limit", () => {
    refused(() => addCustomType(db, "x", { ...REVIEWER, summary: "  " }), "A type needs a summary");
    refused(() => addCustomType(db, "x", { ...REVIEWER, summary: "one\ntwo" }), "The summary is one line");
    refused(() => addCustomType(db, "x", { ...REVIEWER, summary: "s".repeat(MAX_TYPE_SUMMARY + 1) }), `at most ${MAX_TYPE_SUMMARY} characters`);
    expect(addCustomType(db, "x", { ...REVIEWER, summary: "s".repeat(MAX_TYPE_SUMMARY) }).summary).toHaveLength(MAX_TYPE_SUMMARY);
  });

  it("hands back a pull request or a doc, a doc with its title and a pull request without one", () => {
    refused(() => addCustomType(db, "x", { ...REVIEWER, handsBack: "findings-doc" }), "A type hands back pull-request or doc");
    refused(() => addCustomType(db, "x", { ...REVIEWER, docTitle: undefined }), "A type that hands back a doc needs the doc's title.");
    refused(() => addCustomType(db, "x", { ...REVIEWER, handsBack: "pull-request" }), "A type that hands back a pull request takes no doc title.");
    refused(() => addCustomType(db, "x", { ...REVIEWER, docTitle: "t".repeat(MAX_DOC_TITLE + 1) }), `at most ${MAX_DOC_TITLE} characters`);
    refused(() => addCustomType(db, "x", { ...REVIEWER, docTitle: "a\nb" }), "one line");
  });

  it("refuses an opening text over the limit", () => {
    refused(() => addCustomType(db, "x", { ...REVIEWER, opening: "o".repeat(MAX_OPENING + 1) }), `it is at most ${MAX_OPENING}`);
    expect(addCustomType(db, "x", { ...REVIEWER, opening: "o".repeat(MAX_OPENING) }).opening).toHaveLength(MAX_OPENING);
  });

  it("needs 1 to the limit of phases, each a title of one line and a text, within their limits", () => {
    const phase = { title: "P", text: "T" };
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: [] }), "A type needs one phase at least.");
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: Array(MAX_PHASES + 1).fill(phase) }), `at most ${MAX_PHASES} phases`);
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: [phase, { title: " ", text: "T" }] }), "Phase 2 needs a title.");
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: [{ title: "a\nb", text: "T" }] }), "The title of phase 1 is one line");
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: [{ title: "t".repeat(MAX_PHASE_TITLE + 1), text: "T" }] }), `at most ${MAX_PHASE_TITLE} characters`);
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: [{ title: "P", text: "\n" }] }), `Phase 1 ("P") has no text.`);
    refused(() => addCustomType(db, "x", { ...REVIEWER, phases: [{ title: "P", text: "t".repeat(MAX_PHASE_TEXT + 1) }] }), `it is at most ${MAX_PHASE_TEXT}`);
    const most = addCustomType(db, "x", {
      ...REVIEWER,
      phases: Array.from({ length: MAX_PHASES }, (_, i) => ({ title: `${i}`.padEnd(MAX_PHASE_TITLE, "t"), text: "t".repeat(MAX_PHASE_TEXT) })),
    });
    expect(most.phases).toHaveLength(MAX_PHASES);
  });
});

describe("changing a custom type", () => {
  beforeEach(() => {
    addCustomType(db, "reviewer", REVIEWER, NOW);
  });

  it("changes only what is given and keeps the rest", () => {
    const type = editCustomType(db, "reviewer", { summary: "Reviews a change" }, LATER);
    expect(type).toEqual({ ...customTypeAt(NOW), summary: "Reviews a change", updatedAt: LATER.toISOString() });
    expect(editCustomType(db, "reviewer", { icon: "\u{1F9D0}" }).icon).toBe("\u{1F9D0}");
    expect(editCustomType(db, "reviewer", { opening: "New opening." }).opening).toBe("New opening.");
    expect(editCustomType(db, "reviewer", { docTitle: "Report" }).docTitle).toBe("Report");
    expect(customType(db, "reviewer")!.phases).toEqual(REVIEWER.phases);
  });

  it("replaces the whole list of phases with the ones given, in their order", () => {
    const phases = [{ title: "Only", text: "One phase now." }];
    expect(editCustomType(db, "reviewer", { phases }).phases).toEqual(phases);
  });

  it("drops the doc title on a change to a pull request, and needs one on a change to a doc", () => {
    const pr = editCustomType(db, "reviewer", { handsBack: "pull-request" });
    expect(pr).toMatchObject({ handsBack: "pull-request", docTitle: null });
    refused(() => editCustomType(db, "reviewer", { docTitle: "Review" }), "takes no doc title");
    refused(() => editCustomType(db, "reviewer", { handsBack: "doc" }), "needs the doc's title");
    expect(editCustomType(db, "reviewer", { handsBack: "doc", docTitle: "Notes" })).toMatchObject({ handsBack: "doc", docTitle: "Notes" });
  });

  it("refuses what add refuses, storing nothing", () => {
    refused(() => editCustomType(db, "reviewer", { summary: "a\nb" }), "The summary is one line");
    refused(() => editCustomType(db, "reviewer", { phases: [] }), "A type needs one phase at least.");
    refused(() => editCustomType(db, "reviewer", { icon: "x" }), "The icon is one emoji");
    refused(() => editCustomType(db, "reviewer", { opening: "o".repeat(MAX_OPENING + 1) }), `at most ${MAX_OPENING}`);
  });

  it("refuses a change with nothing to change", () => {
    refused(() => editCustomType(db, "reviewer", {}), "Nothing to change");
  });

  it("refuses a built-in type, saying it is built into sameboard, and a type that does not exist", () => {
    refused(() => editCustomType(db, "builder", { summary: "x" }), `"builder" is built into sameboard: it cannot be changed.`);
    expect(() => editCustomType(db, "nosuch", { summary: "x" })).toThrow(UnknownCustomTypeError);
  });
});

function customTypeAt(at: Date) {
  return {
    name: "reviewer",
    icon: REVIEWER.icon,
    summary: REVIEWER.summary,
    handsBack: "doc",
    docTitle: "Review",
    opening: REVIEWER.opening,
    phases: REVIEWER.phases,
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
  };
}

describe("removing a custom type", () => {
  it("removes it", () => {
    addCustomType(db, "reviewer", REVIEWER);
    removeCustomType(db, "reviewer");
    expect(customType(db, "reviewer")).toBeUndefined();
    expect(customTypes(db)).toEqual([]);
  });

  it("refuses a built-in type, saying it is built into sameboard, and a type that does not exist", () => {
    refused(() => removeCustomType(db, "lead"), `"lead" is built into sameboard: it cannot be removed.`);
    expect(() => removeCustomType(db, "nosuch")).toThrow(`There is no type named "nosuch".`);
  });
});
