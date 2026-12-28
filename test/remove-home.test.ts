import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { removeHome } from "./remove-home.js";

// Stands for the notifier the daemon starts and never waits for (src/daemon/notify.ts): it may still
// be writing into the home when the test that started it removes the home.
const LATE_WRITER = `
const { appendFileSync } = require("node:fs");
const [file, ms] = process.argv.slice(1);
process.stdout.write("started\\n");
const end = Date.now() + Number(ms);
while (Date.now() < end) {
  try {
    appendFileSync(file, "x\\n");
  } catch {
    process.exit(0); // the directory is gone
  }
}
`;

describe("removeHome", () => {
  it("removes a home that a process is still writing into", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-remove-home-")));
    for (let i = 0; i < 200; i++) writeFileSync(join(home, `file-${i}`), "x");
    mkdirSync(join(home, "runs"));
    const writer = spawn(process.execPath, ["-e", LATE_WRITER, join(home, "notified.jsonl"), "500"], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => writer.stdout!.once("data", resolve));
    const exited = new Promise((resolve) => writer.on("exit", resolve));
    try {
      expect(() => removeHome(home)).not.toThrow();
      expect(existsSync(home)).toBe(false);
    } finally {
      await exited;
    }
  });
});
