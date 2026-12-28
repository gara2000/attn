import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Decisions are one file each in decisions/, so that two pull requests never write at the same place.
// The list in ARCHITECTURE.md is closed: it holds the decisions up to 1 Dec 2026.

const root = join(import.meta.dirname, "..");
const CLOSED_LIST_LINES = 153;

/** What is wrong with one decision file, or nothing. */
function decisionFileProblem(name: string, content: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})-[a-z0-9]+(-[a-z0-9]+)*\.md$/.exec(name);
  if (!match) return `decisions/${name}: the name must be YYYY-MM-DD-short-slug.md (lower case letters, digits, dashes)`;
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const start = `- ${match[1]} — `;
  if (lines.length !== 1 || !lines[0].startsWith(start) || lines[0].length === start.length)
    return `decisions/${name}: the file must hold exactly one line, starting with "${start}"`;
  return undefined;
}

describe("decisions", () => {
  it("has every file of decisions/ named by its date and holding its one line", () => {
    const names = readdirSync(join(root, "decisions"));
    expect(names.length).toBeGreaterThan(0);
    const problems = names.map((name) => decisionFileProblem(name, readFileSync(join(root, "decisions", name), "utf8")));
    expect(problems.filter(Boolean)).toEqual([]);
  });

  it("says what is wrong with a decision file", () => {
    const line = "- 2026-12-02 — Chosen, because.\n";
    expect(decisionFileProblem("2026-12-02-a-choice.md", line)).toBeUndefined();
    expect(decisionFileProblem("a-choice.md", line)).toMatch(/name must be YYYY-MM-DD-short-slug\.md/);
    expect(decisionFileProblem("2026-12-02-A_Choice.md", line)).toMatch(/name must be/);
    expect(decisionFileProblem("2026-12-02-a-choice.md", "- 2026-12-01 — Other date.\n")).toMatch(/exactly one line, starting with "- 2026-12-02 — "/);
    expect(decisionFileProblem("2026-12-02-a-choice.md", line + line)).toMatch(/exactly one line/);
    expect(decisionFileProblem("2026-12-02-a-choice.md", "")).toMatch(/exactly one line/);
  });

  it("keeps the Decisions list of ARCHITECTURE.md closed", () => {
    const text = readFileSync(join(root, "ARCHITECTURE.md"), "utf8");
    const list = text.slice(text.indexOf("\n## Decisions\n"));
    const count = list.split("\n").filter((line) => /^- \d{4}-\d{2}-\d{2} /.test(line)).length;
    expect(
      count,
      `The Decisions list in ARCHITECTURE.md is closed at ${CLOSED_LIST_LINES} lines and has ${count}. ` +
        "Record a decision as a new file decisions/YYYY-MM-DD-short-slug.md holding its one line, and take the line out of ARCHITECTURE.md.",
    ).toBe(CLOSED_LIST_LINES);
  });
});

describe("two branches that each record a decision", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sameboard-decisions-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("merge one after the other without a conflict", () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: dir, encoding: "utf8" });
    const decide = (branch: string, name: string) => {
      git("checkout", "-q", "-b", branch, "main");
      writeFileSync(join(dir, "decisions", name), `- 2026-12-02 — ${branch}.\n`);
      git("add", ".");
      git("commit", "-q", "-m", branch);
    };
    git("init", "-q", "-b", "main");
    mkdirSync(join(dir, "decisions"));
    writeFileSync(join(dir, "decisions", "2026-12-01-first.md"), "- 2026-12-01 — First.\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    decide("one", "2026-12-02-one.md");
    decide("two", "2026-12-02-two.md");
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge one", "one");
    git("merge", "-q", "--no-ff", "-m", "merge two", "two"); // throws on a conflict
    expect(git("status", "--porcelain")).toBe("");
    expect(readdirSync(join(dir, "decisions"))).toEqual(["2026-12-01-first.md", "2026-12-02-one.md", "2026-12-02-two.md"]);
  });
});
