import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The secret scan: scripts/check-secrets.mjs and the allow-list of .gitleaks.toml.
// gitleaks itself is never run here: `npm test` needs no tool beyond Node.

const root = join(import.meta.dirname, "..");
const script = join(root, "scripts", "check-secrets.mjs");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe("the secret scan's allow-list", () => {
  it("names every fake Telegram token of the tests by its exact text", () => {
    const config = readFileSync(join(root, ".gitleaks.toml"), "utf8");
    const tokens = new Set<string>();
    for (const file of filesUnder(join(root, "test"))) {
      for (const match of readFileSync(file, "utf8").matchAll(/\b\d{5,}:[A-Za-z0-9_-]*not-real\b/g)) tokens.add(match[0]);
    }
    expect(tokens.size).toBeGreaterThan(0);
    for (const token of tokens) expect(config).toContain(`'''^${token}$'''`);
  });

  it("allows no path", () => {
    const config = readFileSync(join(root, ".gitleaks.toml"), "utf8");
    expect(config).not.toMatch(/^\s*paths\s*=/m);
  });
});

describe("the secrets workflow", () => {
  // Its trigger was left commented out while the repository was private (task 445).
  it("runs on every pull request, edits of the description included, and by hand", () => {
    const workflow = readFileSync(join(root, ".github", "workflows", "secrets.yml"), "utf8");
    const on = workflow.match(/^on:\n((?:[ \t]+.*\n|\n)*)/m)?.[1] ?? "";
    expect(on).toMatch(/^  pull_request:\n    types: \[opened, synchronize, reopened, edited\]$/m);
    expect(on).toMatch(/^  workflow_dispatch:$/m);
    expect(workflow).not.toMatch(/^\s*pull_request_target:/m);
  });
});

describe("check-secrets", () => {
  it("refuses a call without a base", () => {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage: check-secrets <base> [<head>]");
  });

  it("names how to install gitleaks when it is missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "sameboard-secrets-"));
    try {
      const result = spawnSync(process.execPath, [script, "main"], { encoding: "utf8", env: { ...process.env, PATH: empty } });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("gitleaks is not installed");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
