import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Every test and every CLI process or daemon a test starts lands in this directory unless it names its own home;
// test/global-setup.ts removes it when the run ends. Never the developer's real ~/.switch.
// The config is evaluated more than once in a run (in the main process and in its children), so the first
// evaluation names the directory in the environment and the others reuse it.
const runHome = (process.env.SWITCH_RUN_HOME ??= mkdtempSync(join(tmpdir(), "switch-run-")));

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["test/**/*.test.ts"],
          // Many of these tests start a fresh CLI process per command, so their time follows the
          // machine's load, not the code: another suite running beside them can triple it.
          testTimeout: 30_000,
          // Running the tests never shows a notification; the notification tests set the variable themselves.
          // Every daemon a test starts serves its page on a free port, never on the developer's 4747.
          env: { SWITCH_NOTIFY: "off", SWITCH_KEEP_AWAKE: "off", SWITCH_PORT: "0", SWITCH_HOME: runHome },
          globalSetup: ["test/global-setup.ts"],
          setupFiles: ["test/setup.ts"],
        },
      },
      {
        plugins: [react()],
        test: { name: "web", include: ["web/**/*.test.tsx"], environment: "jsdom" },
      },
    ],
  },
});
