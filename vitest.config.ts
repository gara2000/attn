import { mkdirSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { makeRunDir } from "./test/daemons.js";

// Every test and every CLI process or daemon a test starts lands in this directory: `home` is the data directory
// unless the test names its own, `tmp` is where tmpdir() puts those. test/global-setup.ts removes it when the run
// ends. Never the developer's real ~/.switch.
// The config is evaluated more than once in a run (in the main process and in its children), so the first
// evaluation names the directory in the environment and the others reuse it.
const runDir = (process.env.SWITCH_RUN_HOME ??= makeRunDir());
const home = join(runDir, "home");
const tmp = join(runDir, "tmp");
for (const dir of [home, tmp]) mkdirSync(dir, { recursive: true });
const recordDaemon = `--require ${JSON.stringify(join(import.meta.dirname, "test", "record-daemon.cjs"))}`;

// Of the tests that start daemons. test/fixtures/leaks runs with it too.
export const nodeTests = {
  // Many of these tests start a fresh CLI process per command, so their time follows the
  // machine's load, not the code: another suite running beside them can triple it.
  testTimeout: 30_000,
  // Running the tests never shows a notification; the notification tests set the variable themselves.
  // Every daemon a test starts serves its page on a free port, never on the developer's 4747, and records itself
  // (test/daemons.ts).
  env: {
    SWITCH_NOTIFY: "off",
    SWITCH_KEEP_AWAKE: "off",
    SWITCH_PORT: "0",
    SWITCH_HOME: home,
    // Its daemons never enter the developer's list of them (switch status --all).
    SWITCH_DAEMONS_DIR: join(runDir, "entries"),
    TMPDIR: tmp,
    NODE_OPTIONS: recordDaemon,
  },
  globalSetup: [join(import.meta.dirname, "test", "global-setup.ts")],
  setupFiles: [join(import.meta.dirname, "test", "setup.ts")],
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["test/**/*.test.ts"],
          ...nodeTests,
        },
      },
      {
        plugins: [react()],
        test: { name: "web", include: ["web/**/*.test.tsx"], environment: "jsdom" },
      },
    ],
  },
});
