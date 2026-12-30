import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// README.md, the pages of docs/guide/, ARCHITECTURE.md and CLAUDE.md hold one sentence per line, because git merges line by line:
// two pull requests that each add a sentence to one long line always conflict.
// Tables, code blocks and the closed Decisions list of ARCHITECTURE.md are left out.

const root = join(import.meta.dirname, "..");
const GUIDE = readdirSync(join(root, "docs", "guide")).filter((file) => file.endsWith(".md")).map((file) => `docs/guide/${file}`).sort();
const FILES = ["README.md", ...GUIDE, "ARCHITECTURE.md", "CLAUDE.md"];
const MAX_LENGTH = 500;
const ABBREVIATIONS = ["e.g.", "i.e.", "etc.", "vs.", "cf."];

/** The start of a second sentence in a line, or nothing. Code spans are not looked into. */
function secondSentence(line: string): string | undefined {
  // A code span keeps its opening backquote, so that a sentence starting with one is seen.
  const masked = line.replace(/(`+)(.+?)\1/g, (span) => "`" + "x".repeat(span.length - 1));
  for (const match of masked.matchAll(/[.?!][)"']* (?=[A-Z`[(*"])/g)) {
    const end = match.index + match[0].length - 1;
    if (ABBREVIATIONS.some((abbreviation) => line.slice(0, end).endsWith(abbreviation))) continue;
    return line.slice(end + 1, end + 31);
  }
  return undefined;
}

/** What is wrong with the lines of one of these files: one line each, naming the file and the line. */
function docLineProblems(name: string, text: string): string[] {
  const problems: string[] = [];
  let inCode = false;
  let inDecisions = false;
  text.split("\n").forEach((line, index) => {
    if (line.trimStart().startsWith("```")) inCode = !inCode;
    if (line.startsWith("## ")) inDecisions = line === "## Decisions";
    if (inCode || line.trimStart().startsWith("|")) return;
    if (inDecisions && /^- \d{4}-\d{2}-\d{2} /.test(line)) return;
    const at = `${name}:${index + 1}`;
    // The marker of a numbered item ("1. ") ends no sentence.
    const second = secondSentence(line.replace(/^\s*\d+\. /, (marker) => " ".repeat(marker.length)));
    if (second !== undefined) problems.push(`${at}: a second sentence starts at "${second}": put each sentence on a line of its own`);
    if (line.length > MAX_LENGTH)
      problems.push(`${at}: ${line.length} characters, more than ${MAX_LENGTH}: split the sentence, or make a list of what it enumerates`);
  });
  return problems;
}

describe("the lines of README.md, the guide, ARCHITECTURE.md and CLAUDE.md", () => {
  it.each(FILES)("hold one sentence each, of at most 500 characters, in %s", (name) => {
    expect(docLineProblems(name, readFileSync(join(root, name), "utf8"))).toEqual([]);
  });

  it("says what is wrong with a line", () => {
    expect(docLineProblems("X.md", "1. A numbered item.\n   Its second sentence.\n")).toEqual([]);
    expect(docLineProblems("X.md", "One sentence.\n- A bullet (e.g. this), with `a.b. C` in it.\n  Its second sentence.\n")).toEqual([]);
    expect(docLineProblems("X.md", "First.\nOne sentence. Then another one.\n")).toEqual([
      'X.md:2: a second sentence starts at "Then another one.": put each sentence on a line of its own',
    ]);
    expect(docLineProblems("X.md", "It prints `Done.`\nIs it so? `yes` it is.\n")).toEqual([
      'X.md:2: a second sentence starts at "`yes` it is.": put each sentence on a line of its own',
    ]);
    expect(docLineProblems("X.md", "x".repeat(501))).toEqual([
      "X.md:1: 501 characters, more than 500: split the sentence, or make a list of what it enumerates",
    ]);
  });

  it("leaves out tables, code blocks and the closed Decisions list", () => {
    const text = [
      "| A row. Of a table. |",
      "```",
      "A line. Of code.",
      "```",
      "## Decisions",
      "- 2026-11-25 — Chosen. Because.",
      "Prose there. Is checked.",
      "## After",
      "- 2026-11-25 — A dated bullet elsewhere. Is checked.",
    ].join("\n");
    expect(docLineProblems("X.md", text).map((problem) => problem.split(": ")[0])).toEqual(["X.md:7", "X.md:9"]);
  });
});
