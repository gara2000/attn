import { mkdirSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { SETTING_VARIABLES } from "./src/core/settings.js";
import { makeRunDir } from "./test/daemons.js";

// Every test and every CLI process or daemon a test starts lands in this directory: `home` is the data directory
// unless the test names its own, `tmp` is where tmpdir() puts those. test/global-setup.ts removes it when the run
// ends. Never the developer's real ~/.sameboard.
// The config is evaluated more than once in a run (in the main process and in its children), so the first
// evaluation names the directory in the environment and the others reuse it.
const runDir = (process.env.SAMEBOARD_RUN_HOME ??= makeRunDir());
// The old names of the variables (ATTN_*) are not read, but each one set adds a line to the stderr of every
// CLI process (`ATTN_X is ignored`), which tests compare: none from the developer's shell may reach a test.
for (const name of Object.keys(process.env)) if (name.startsWith("ATTN_")) delete process.env[name];
// Nor one that replaces a stored setting (SAMEBOARD_MODEL, which an agent's shell has): the daemons tests start would
// use it. A test that wants one sets it itself.
for (const name of SETTING_VARIABLES) delete process.env[name];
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
    // The prerequisite checks of start and daemon run in every test, against the fakes: a logged-in claude and gh.
    SAMEBOARD_CLAUDE_BIN: join(import.meta.dirname, "test", "fixtures", "fake-agent.mjs"),
    SAMEBOARD_GH_BIN: join(import.meta.dirname, "test", "fixtures", "fake-gh.mjs"),
    // No test reaches the real Telegram: port 0 never accepts a connection. A test of the phone points it at
    // test/fixtures/fake-telegram.mjs.
    SAMEBOARD_TELEGRAM_API: "http://127.0.0.1:0",
    SAMEBOARD_NOTIFY: "off",
    SAMEBOARD_KEEP_AWAKE: "off",
    // The power source keep-awake's adapter reads is the fake's, AC unless a test says battery, never the test machine's.
    SAMEBOARD_KEEP_AWAKE_POWER_CMD: join(import.meta.dirname, "test", "fixtures", "fake-power.mjs"),
    SAMEBOARD_PORT: "0",
    SAMEBOARD_HOME: home,
    // Its daemons never enter the developer's list of them (sameboard status --all).
    SAMEBOARD_DAEMONS_DIR: join(runDir, "entries"),
    TMPDIR: tmp,
    // Claude Code's own configuration (its user-scope MCP servers, src/core/claude-servers.ts) is read from here, never the developer's ~/.claude.json.
    // test/setup.ts gives each test file a directory of its own inside it.
    CLAUDE_CONFIG_DIR: join(runDir, "claude"),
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
