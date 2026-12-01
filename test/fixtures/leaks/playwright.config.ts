import { defineConfig } from "@playwright/test";
import e2e from "../../../e2e/playwright.config.js";

// Run by test/daemons.test.ts only: a spec, without a browser, that leaves a daemon behind on purpose.
export default defineConfig({
  ...e2e,
  testDir: ".",
  testMatch: "*.leak-spec.ts",
  globalSetup: "../../../e2e/global-setup.ts",
  outputDir: process.env.LEAK_OUTPUT,
  reporter: "list",
  projects: [{ name: "leaks" }],
});
