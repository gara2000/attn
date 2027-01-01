import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The README names no release version: written by hand, it goes stale at the next `npm version`.
// `sameboard --version` says which build is installed.

const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");

describe("README.md", () => {
  it("names no release version", () => {
    const versions = readme.split("\n").flatMap((line, index) =>
      [...line.matchAll(/(?<![\d.])\d+\.\d+\.\d+(?![\d.])/g)].map((match) => `README.md:${index + 1}: ${match[0]}`),
    );
    expect(versions).toEqual([]);
  });
});
