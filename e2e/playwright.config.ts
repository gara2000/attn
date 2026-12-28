import { defineConfig, devices } from "@playwright/test";
import { SETTING_VARIABLES } from "../src/core/settings.js";
import { PAGE_KEY_HEADER } from "../src/daemon/control.js";
import { E2E_PAGE_KEY } from "./sameboard.js";

// Real-browser flows against a daemon run from dist/ (`npm run build` first).
// A variable of the shell that replaces a stored setting would reach those daemons: none does.
for (const name of SETTING_VARIABLES) delete process.env[name];
export default defineConfig({
  testDir: ".",
  globalSetup: "./global-setup.ts",
  // Generous, for a machine under load (several agents running tests): a slow run is not a failed one.
  timeout: 120_000,
  expect: { timeout: 30_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "github" : "list",
  // Every flow is a browser that was given the page's key; `key.spec.ts` alone goes without.
  // A failed flow keeps its trace in test-results/ at the checkout's root, for a flaky one seen once.
  use: { extraHTTPHeaders: { [PAGE_KEY_HEADER]: E2E_PAGE_KEY }, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
