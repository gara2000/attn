import { defineConfig, devices } from "@playwright/test";
import { SETTING_VARIABLES } from "../src/core/settings.js";

// Real-browser flows against a daemon run from dist/ (`npm run build` first).
// A variable of the shell that replaces a stored setting would reach those daemons: none does.
for (const name of SETTING_VARIABLES) delete process.env[name];
export default defineConfig({
  testDir: ".",
  globalSetup: "./global-setup.ts",
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "github" : "list",
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
