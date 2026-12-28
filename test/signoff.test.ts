import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The DCO check of CONTRIBUTING.md: scripts/check-signoff.mjs, on a throwaway repository.

const script = join(import.meta.dirname, "..", "scripts", "check-signoff.mjs");
let repo: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function check(base: string) {
  return spawnSync(process.execPath, [script, base], { cwd: repo, encoding: "utf8" });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "sameboard-signoff-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "A Contributor");
  git("config", "user.email", "contributor@example.com");
  git("config", "commit.gpgsign", "false");
  git("commit", "-q", "--allow-empty", "-m", "base");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("check-signoff", () => {
  it("fails on an unsigned commit, naming it", () => {
    git("commit", "-q", "--allow-empty", "-m", "unsigned");
    const sha = git("rev-parse", "--short=12", "HEAD");
    git("commit", "-q", "--allow-empty", "-s", "-m", "signed");
    const result = check("main~2");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${sha} unsigned`);
    expect(result.stderr).not.toContain(" signed\n");
  });

  it("passes when every commit is signed off", () => {
    git("commit", "-q", "--allow-empty", "-s", "-m", "signed");
    const result = check("main~1");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 commit(s) signed off");
  });

  it("leaves merge commits out", () => {
    git("checkout", "-q", "-b", "side");
    git("commit", "-q", "--allow-empty", "-s", "-m", "signed on side");
    git("checkout", "-q", "main");
    git("commit", "-q", "--allow-empty", "-s", "-m", "signed on main");
    git("merge", "-q", "--no-ff", "--no-edit", "side");
    const result = check("main~1~1");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("2 commit(s) signed off");
  });

  it("refuses to run without a base", () => {
    expect(check("").status).toBe(2);
  });
});
