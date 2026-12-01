import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { switchHome } from "../src/core/index.js";
import { daemonsDir } from "../src/daemon/registry.js";

describe("the tests' store", () => {
  it("is the run's throwaway directory, never ~/.switch", () => {
    const home = process.env.SWITCH_HOME!;
    expect(home).toBeTruthy();
    expect(home).toBe(join(process.env.SWITCH_RUN_HOME!, "home"));
    expect(tmpdir()).toBe(join(process.env.SWITCH_RUN_HOME!, "tmp")); // where the tests that name their own make it
    expect(switchHome()).toBe(home);
    expect(switchHome()).not.toBe(join(homedir(), ".switch"));
  });

  it("keeps its daemons out of the developer's list of them", () => {
    expect(daemonsDir()).toBe(join(process.env.SWITCH_RUN_HOME!, "entries"));
  });

  it("is also what a CLI process started without a home uses", () => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "dist", "cli.js"), "status"], {
      env: process.env,
      encoding: "utf8",
    });
    expect(r.stdout).toContain(`Home: ${process.env.SWITCH_HOME}`);
  });
});
