import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTING_VARIABLES } from "../src/core/settings.js";

// A variable that replaces a stored setting, set in the shell that runs the tests (an agent's has SAMEBOARD_MODEL),
// would reach every daemon they start.
describe("the test configurations", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["../vitest.config.js", "../e2e/playwright.config.js"])("%s drops the shell's setting variables", async (config) => {
    for (const name of SETTING_VARIABLES) vi.stubEnv(name, "1");
    vi.resetModules();
    await import(config);
    expect(SETTING_VARIABLES.filter((name) => name in process.env)).toEqual([]);
  });
});
