import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TASK_TYPES } from "../src/core/task-types.js";

// `attn type add|list|show|edit|remove` (slice A of custom-agents#281, task 299), through dist/cli.js.
const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
let home: string;
let files: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "attn-type-")));
  files = join(home, "files");
  mkdirSync(files);
  write("opening.txt", "You review a pull request and change no code.\n");
  write("read.txt", "Read the diff of the pull request the task names.\n\n  - an indented line, kept\n");
  write("write.txt", "Write the review in a doc titled Review."); // no final line break
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function write(name: string, text: string): string {
  writeFileSync(join(files, name), text);
  return join(files, name);
}

function attn(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: files, env: { ...process.env, ATTN_HOME: home }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

const ADD_REVIEWER = [
  "type", "add", "reviewer",
  "--instructions", "opening.txt",
  "--phase", "Read the change", "read.txt",
  "--phase", "Write the review", "write.txt",
  "--hands-back", "doc", "--doc-title", "Review",
  "--summary", "Reviews a pull request",
  "--icon", "\u{1F50E}",
];

/** The rows of the store's table, read directly: what a refusal must leave unchanged. */
function stored(): unknown[] {
  const db = new DatabaseSync(join(home, "attn.db"));
  try {
    return db.prepare("SELECT * FROM custom_types ORDER BY name").all();
  } finally {
    db.close();
  }
}

describe("attn type add and list", () => {
  it("stores the type; list shows the built-in types, marked, then the custom one with its icon, summary and hand-back", () => {
    const added = attn(...ADD_REVIEWER);
    expect(added).toMatchObject({ code: 0, out: "Added the type \u{1F50E} reviewer.\n" });
    const list = attn("type", "list");
    expect(list.code).toBe(0);
    const lines = list.out.trimEnd().split("\n");
    expect(lines).toHaveLength(TASK_TYPES.length + 1);
    TASK_TYPES.forEach((t, i) => {
      expect(lines[i]).toMatch(new RegExp(`^${t.icon} ${t.name} .* built in$`, "u"));
    });
    expect(lines.at(-1)).toMatch(/^\u{1F50E} reviewer +a doc titled Review +Reviews a pull request$/u);
  });

  it("takes no --instructions, and gives the default icon", () => {
    const r = attn("type", "add", "release", "--phase", "Tag", "read.txt", "--hands-back", "pull-request", "--summary", "Cuts a release");
    expect(r).toMatchObject({ code: 0, out: "Added the type \u{1F9E9} release.\n" });
    expect(attn("type", "list").out).toMatch(/\u{1F9E9} release +a pull request +Cuts a release\n$/u);
  });
});

describe("attn type show", () => {
  it("prints the icon, summary, hand-back, and the opening and phases in order, numbered, each text in full as given", () => {
    attn(...ADD_REVIEWER);
    const r = attn("type", "show", "reviewer");
    expect(r.code).toBe(0);
    const head = r.out.split("\n\n")[0];
    expect(head).toMatch(/^\u{1F50E} reviewer\nSummary: Reviews a pull request\nHands back: a doc titled Review\nPhases: 2\nAdded: .+$/u);
    const opening = r.out.indexOf("── Opening text ");
    const one = r.out.indexOf("── Phase 1: Read the change ");
    const two = r.out.indexOf("── Phase 2: Write the review ");
    expect(opening).toBeGreaterThan(0);
    expect(one).toBeGreaterThan(opening);
    expect(two).toBeGreaterThan(one);
    // Each text, between its rule's line and the blank line before the next rule, is the file's text.
    const section = (from: number, to: number) => r.out.slice(r.out.indexOf("\n", from) + 1, to);
    expect(section(opening, one)).toBe(readFileSync(join(files, "opening.txt"), "utf8") + "\n");
    expect(section(one, two)).toBe(readFileSync(join(files, "read.txt"), "utf8") + "\n");
    expect(section(two, r.out.length)).toBe(readFileSync(join(files, "write.txt"), "utf8") + "\n");
  });

  it("a text copied back from it and given again is stored the same", () => {
    attn(...ADD_REVIEWER);
    const before = stored() as { phases: string }[];
    const out = attn("type", "show", "reviewer").out;
    const one = out.indexOf("── Phase 1: Read the change ");
    const two = out.indexOf("── Phase 2: ");
    const copied = write("copied.txt", out.slice(out.indexOf("\n", one) + 1, two - 1));
    expect(attn("type", "edit", "reviewer", "--phase", "Read the change", copied, "--phase", "Write the review", "write.txt").code).toBe(0);
    expect((stored() as { phases: string }[])[0]!.phases).toBe(before[0]!.phases);
  });

  it("says a type has no opening text, and a built-in type is built into attn", () => {
    attn("type", "add", "release", "--phase", "Tag", "read.txt", "--hands-back", "pull-request", "--summary", "Cuts a release");
    expect(attn("type", "show", "release").out).toContain("Opening text: none\n");
    expect(attn("type", "show", "builder")).toMatchObject({ code: 0, out: expect.stringContaining("Built into attn") });
    expect(attn("type", "show", "nosuch")).toMatchObject({ code: 1, err: `There is no type named "nosuch".\n` });
  });
});

describe("attn type edit", () => {
  it("changes only what is given and leaves the rest", () => {
    attn(...ADD_REVIEWER);
    const [before] = stored() as Record<string, unknown>[];
    expect(attn("type", "edit", "reviewer", "--summary", "Reviews a change")).toMatchObject({ code: 0, out: "Changed the type \u{1F50E} reviewer.\n" });
    const [after] = stored() as Record<string, unknown>[];
    expect(after).toEqual({ ...before, summary: "Reviews a change", updated_at: after!.updated_at });
  });

  it("replaces the whole list of phases with the ones given, in the order of the options", () => {
    attn(...ADD_REVIEWER);
    expect(attn("type", "edit", "reviewer", "--phase", "Second", "write.txt", "--phase", "First", "opening.txt").code).toBe(0);
    const out = attn("type", "show", "reviewer").out;
    expect(out).toContain("── Phase 1: Second ");
    expect(out).toContain("── Phase 2: First ");
    expect(out).not.toContain("Read the change");
  });

  it("refuses with nothing to change, naming the options", () => {
    attn(...ADD_REVIEWER);
    expect(attn("type", "edit", "reviewer")).toMatchObject({ code: 1, err: expect.stringContaining("Nothing to change: give --icon") });
  });
});

describe("attn type remove", () => {
  it("removes it; list no longer shows it", () => {
    attn(...ADD_REVIEWER);
    expect(attn("type", "remove", "reviewer")).toMatchObject({ code: 0, out: "Removed the type reviewer.\n" });
    expect(attn("type", "list").out).not.toContain("reviewer");
    expect(stored()).toEqual([]);
  });
});

describe("what is refused, with the reason, storing nothing", () => {
  const PR = ["--phase", "Read", "read.txt", "--hands-back", "pull-request", "--summary", "x"];
  const cases: [string, string[], string][] = [
    ["a built-in type's name", ["type", "add", "builder", "--instructions", "opening.txt", ...PR], `"builder" is built into attn`],
    ["an old name", ["type", "add", "feature", ...PR], `"feature" is an old name of the built-in type "builder"`],
    ["a name outside the rule", ["type", "add", "Re_viewer", ...PR], "lower-case letters, digits and dashes"],
    ["a name too long", ["type", "add", "a".repeat(31), ...PR], "at most 30 characters"],
    ["a name taken", ["type", "add", "reviewer", ...PR], `A type named "reviewer" already exists.`],
    ["no phase", ["type", "add", "x", "--hands-back", "pull-request", "--summary", "x"], "A type needs one phase at least."],
    ["no summary", ["type", "add", "x", "--phase", "Read", "read.txt", "--hands-back", "pull-request"], "A type needs a summary"],
    ["a summary over its limit", ["type", "add", "x", "--phase", "Read", "read.txt", "--hands-back", "pull-request", "--summary", "s".repeat(201)], "at most 200 characters"],
    ["no hand-back", ["type", "add", "x", "--phase", "Read", "read.txt", "--summary", "x"], "--hands-back pull-request|doc"],
    ["an unknown hand-back", ["type", "add", "x", "--phase", "Read", "read.txt", "--hands-back", "findings-doc", "--summary", "x"], "A type hands back pull-request or doc"],
    ["a doc hand-back without a title", ["type", "add", "x", "--phase", "Read", "read.txt", "--hands-back", "doc", "--summary", "x"], "needs the doc's title"],
    ["a title with a pull request hand-back", ["type", "add", "x", ...PR, "--doc-title", "T"], "takes no doc title"],
    ["a phase's title over its limit", ["type", "add", "x", "--phase", "t".repeat(81), "read.txt", "--hands-back", "pull-request", "--summary", "x"], "at most 80 characters"],
    ["a phase's title on two lines", ["type", "add", "x", "--phase", "a\nb", "read.txt", "--hands-back", "pull-request", "--summary", "x"], "is one line"],
    ["an icon that is not one emoji", ["type", "add", "x", ...PR, "--icon", "ab"], "The icon is one emoji"],
    ["a missing phase file", ["type", "add", "x", "--phase", "Read", "missing.txt", "--hands-back", "pull-request", "--summary", "x"], "Cannot read missing.txt: ENOENT"],
    ["a missing opening file", ["type", "add", "x", "--instructions", "missing.txt", ...PR], "Cannot read missing.txt: ENOENT"],
    ["an unreadable file", ["type", "add", "x", "--phase", "Read", ".", "--hands-back", "pull-request", "--summary", "x"], "Cannot read .: EISDIR"],
    ["edit on a built-in type", ["type", "edit", "builder", "--summary", "y"], `"builder" is built into attn: it cannot be changed.`],
    ["remove on a built-in type", ["type", "remove", "investigator"], `"investigator" is built into attn: it cannot be removed.`],
    ["edit over a limit", ["type", "edit", "reviewer", "--summary", "a".repeat(201)], "at most 200 characters"],
    ["edit with a missing file", ["type", "edit", "reviewer", "--phase", "Read", "missing.txt"], "Cannot read missing.txt: ENOENT"],
    ["a phase with no file", ["type", "add", "x", "--hands-back", "pull-request", "--summary", "x", "--phase", "Read"], "--phase takes a title and a file"],
    ["an option of another command", ["type", "add", "x", ...PR, "--type", "builder"], "Unknown option '--type'"],
  ];
  for (const [what, args, reason] of cases) {
    it(`refuses ${what}`, () => {
      attn(...ADD_REVIEWER);
      const before = stored();
      const r = attn(...args);
      expect(r.code).toBe(1);
      expect(r.err).toContain(reason);
      expect(r.out).toBe("");
      expect(stored()).toEqual(before);
    });
  }

  it("refuses an opening text over its limit", () => {
    attn(...ADD_REVIEWER);
    const long = write("long.txt", "o".repeat(10_001));
    const r = attn("type", "add", "x", "--instructions", long, "--phase", "Read", "read.txt", "--hands-back", "pull-request", "--summary", "x");
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining("it is at most 10000") });
    expect(stored()).toHaveLength(1);
  });
});

describe("a custom type on a task (slice B, task 300)", () => {
  const repo = () => {
    const dir = join(home, "repo");
    mkdirSync(join(dir, ".git"), { recursive: true });
    return dir;
  };

  it("is accepted by task create and task edit; a pull request type is refused outside a repository", () => {
    attn(...ADD_REVIEWER);
    const dir = repo();
    expect(attn("task", "create", "--dir", dir, "--type", "reviewer", "--title", "Review X", "Review it")).toMatchObject({
      code: 0,
      out: `Created task default#1 (ready, reviewer) in ${dir}\n`,
    });
    expect(attn("task", "create", "--dir", files, "--backlog", "--type", "builder", "x").code).toBe(1);
    expect(attn("task", "create", "--dir", dir, "--backlog", "--type", "builder", "x").code).toBe(0);
    expect(attn("task", "edit", "2", "--type", "reviewer")).toMatchObject({ code: 0 });
    expect(attn("type", "add", "releaser", "--phase", "Do", "read.txt", "--hands-back", "pull-request", "--summary", "x").code).toBe(0);
    expect(attn("task", "create", "--dir", files, "--type", "releaser", "x")).toMatchObject({
      code: 1,
      err: expect.stringContaining("A releaser task works in a git worktree on its own branch"),
    });
  });

  it("type show --instructions prints the instructions its agent gets, exactly; on add and edit --instructions is still the file", () => {
    attn(...ADD_REVIEWER);
    const r = attn("type", "show", "reviewer", "--instructions");
    expect(r.code).toBe(0);
    expect(r.out).toContain("**A task of the type `reviewer`.** It hands back a doc titled `Review`");
    expect(r.out).toContain("2. **Read the change.** Read the diff of the pull request the task names.\n\n     - an indented line, kept\n3.");
    expect(r.out.startsWith(readFileSync(join(import.meta.dirname, "fixtures", "instructions", "base.txt"), "utf8"))).toBe(true);
    write("other.txt", "Be brief.\n");
    expect(attn("type", "edit", "reviewer", "--instructions", "other.txt").code).toBe(0);
    expect(attn("type", "show", "reviewer", "--instructions").out).toContain("in order.\n\nBe brief.\n\n1. **Read the rules.**");
    expect(attn("type", "show", "nosuch", "--instructions")).toMatchObject({ code: 1, err: 'There is no type named "nosuch".\n' });
  });

  it("type remove is refused while the task is open; closed, the type goes, and task reopen is refused naming it", () => {
    attn(...ADD_REVIEWER);
    attn("task", "create", "--dir", repo(), "--type", "reviewer", "Review it");
    expect(attn("type", "remove", "reviewer")).toMatchObject({
      code: 1,
      err: expect.stringContaining('The type "reviewer" cannot be removed: open tasks have it (default#1).'),
    });
    expect(attn("task", "close", "1").code).toBe(0);
    expect(attn("type", "remove", "reviewer").code).toBe(0);
    expect(attn("task", "reopen", "1")).toMatchObject({
      code: 1,
      out: "",
      err: 'Task 1 cannot be reopened: its type "reviewer" no longer exists. Add it again with attn type add, then reopen the task.\n',
    });
    expect(attn("task", "show", "1").out).toContain("Type: reviewer\n");
    expect(attn(...ADD_REVIEWER).code).toBe(0);
    expect(attn("task", "reopen", "1").code).toBe(0);
  });
});

describe("custom types wherever a type is listed (slice C)", () => {
  it("shows the icon and name in task list and task show, and names the type in the refusal and the help", () => {
    expect(attn(...ADD_REVIEWER).code).toBe(0);
    expect(attn("task", "create", "--type", "reviewer", "--title", "Review X", "Look").code).toBe(0);
    expect(attn("task", "list").out).toContain("[\u{1F50E} reviewer] ");
    expect(attn("task", "show", "1").out).toContain("Type: \u{1F50E} reviewer\n");
    const refused = attn("task", "create", "--type", "nosuch", "x");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("The types are: builder, fixer, investigator, designer, lead, human, reviewer.");
    expect(attn("task", "create", "x").err).toContain("lead, human, reviewer.");
    expect(attn("--help").out).toContain("(builder, fixer, investigator, designer, lead, human, reviewer; builder");
    // Removed, the type is gone from the help, and a closed task shows its name alone.
    expect(attn("task", "close", "1").code).toBe(0);
    expect(attn("type", "remove", "reviewer").code).toBe(0);
    expect(attn("--help").out).toContain("(builder, fixer, investigator, designer, lead, human; builder");
    expect(attn("task", "show", "1").out).toContain("Type: reviewer\n");
  });
});
