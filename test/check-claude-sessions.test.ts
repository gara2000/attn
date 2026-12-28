import { mkdirSync, mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
// @ts-expect-error a plain script, no types
import { removeSessions } from "../scripts/check-claude-confinement.mjs";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

test("removeSessions removes the sessions of a scratch directory and nothing else", () => {
  const home = mkdtempSync(join(tmpdir(), "sameboard-sessions-"));
  made.push(home);
  const projects = join(home, ".claude", "projects");
  const scratch = "/private/var/T/sameboard-check-claude-AbC123";
  const mine = "-private-var-T-sameboard-check-claude-AbC123";
  for (const name of [mine, `${mine}-wt`, "-private-var-T-sameboard-check-claude-Other", "-Users-me-work"]) mkdirSync(join(projects, name), { recursive: true });
  removeSessions(scratch, home);
  expect(existsSync(join(projects, mine))).toBe(false);
  expect(existsSync(join(projects, `${mine}-wt`))).toBe(false);
  expect(existsSync(join(projects, "-private-var-T-sameboard-check-claude-Other"))).toBe(true);
  expect(existsSync(join(projects, "-Users-me-work"))).toBe(true);
});
