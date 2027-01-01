// The developer's rules in the agents' text (S1 of rules-support#482): after the base and the
// routine, under the heading the developer approved, and nothing at all with no rule.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentInstructions, previewInstructions } from "../src/daemon/instructions.js";
import { RULES_HEADING, withRules } from "../src/daemon/instructions/rules.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const FIXTURE = readFileSync(join(import.meta.dirname, "fixtures", "instructions", "rules.txt"), "utf8");
const RULES = ["Never mention sameboard in anything you write outside it", "Write pull requests in English"];

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-rules-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function sameboard(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: home, env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

describe("the developer's rules in the agents' text", () => {
  it("adds nothing to the instructions when no rule is in scope", () => {
    for (const text of [agentInstructions("builder", "sameboard/task-1"), agentInstructions("investigator", null, false), agentInstructions("lead", null, true)]) {
      expect(withRules(text, [])).toBe(text);
    }
  });

  it("puts the rules after the instructions, under the heading, one per line, exactly as test/fixtures/instructions/rules.txt", () => {
    const instructions = agentInstructions("builder", "sameboard/task-1");
    const text = withRules(instructions, RULES);
    expect(text).toBe(`${instructions}\n\n${FIXTURE}`);
    expect(Buffer.from(text.slice(instructions.length + 2), "utf8").equals(readFileSync(join(import.meta.dirname, "fixtures", "instructions", "rules.txt")))).toBe(true);
    expect(FIXTURE.startsWith(`${RULES_HEADING}\n\n`)).toBe(true);
  });

  it("previews a type's instructions without the rules set", () => {
    expect(sameboard("config", "set", "rules", RULES[0]!).code).toBe(0);
    const preview = previewInstructions("builder", undefined)!;
    expect(preview).not.toContain(RULES_HEADING);
    const shown = sameboard("type", "show", "builder", "--instructions");
    expect(shown.code).toBe(0);
    expect(shown.out).not.toContain("The developer's rules");
    expect(shown.out).not.toContain(RULES[0]);
  });
});
