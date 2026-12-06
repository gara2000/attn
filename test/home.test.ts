import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attnHome, databasePath } from "../src/core/index.js";
import { env } from "../src/core/env.js";
import { daemonsDir } from "../src/daemon/registry.js";

describe("the tests' store", () => {
  it("is the run's throwaway directory, never ~/.attn or ~/.switch", () => {
    const home = process.env.ATTN_HOME!;
    expect(home).toBeTruthy();
    expect(home).toBe(join(process.env.ATTN_RUN_HOME!, "home"));
    expect(tmpdir()).toBe(join(process.env.ATTN_RUN_HOME!, "tmp")); // where the tests that name their own make it
    expect(attnHome()).toBe(home);
    expect(attnHome()).not.toBe(join(homedir(), ".attn"));
    expect(attnHome()).not.toBe(join(homedir(), ".switch"));
  });

  it("keeps its daemons out of the developer's list of them", () => {
    expect(daemonsDir()).toBe(join(process.env.ATTN_RUN_HOME!, "entries"));
  });

  it("is also what a CLI process started without a home uses", () => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "dist", "cli.js"), "status"], {
      env: process.env,
      encoding: "utf8",
    });
    expect(r.stdout).toContain(`Home: ${process.env.ATTN_HOME}`);
  });
});

// The old names, from before the rename to attn: each still works when the new one is not there.
describe("the old names", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "attn-old-"));

  it("reads ATTN_<name>, else SWITCH_<name>", () => {
    expect(env("MODEL", { ATTN_MODEL: "opus", SWITCH_MODEL: "haiku" })).toBe("opus");
    expect(env("MODEL", { SWITCH_MODEL: "haiku" })).toBe("haiku");
    expect(env("MODEL", {})).toBeUndefined();
  });

  it("takes the home from ATTN_HOME, else SWITCH_HOME", () => {
    expect(attnHome({ ATTN_HOME: "/new", SWITCH_HOME: "/old" })).toBe("/new");
    expect(attnHome({ SWITCH_HOME: "/old" })).toBe("/old");
  });

  it("uses ~/.attn, else an existing ~/.switch in place, else a new ~/.attn", () => {
    const user = scratch();
    expect(attnHome({}, user)).toBe(join(user, ".attn"));
    mkdirSync(join(user, ".switch"));
    expect(attnHome({}, user)).toBe(join(user, ".switch"));
    mkdirSync(join(user, ".attn"));
    expect(attnHome({}, user)).toBe(join(user, ".attn"));
    rmSync(user, { recursive: true, force: true });
  });

  it("opens attn.db, else an existing switch.db in place", () => {
    const home = scratch();
    expect(databasePath(home)).toBe(join(home, "attn.db"));
    writeFileSync(join(home, "switch.db"), "");
    expect(databasePath(home)).toBe(join(home, "switch.db"));
    writeFileSync(join(home, "attn.db"), "");
    expect(databasePath(home)).toBe(join(home, "attn.db"));
    rmSync(home, { recursive: true, force: true });
  });

  it("lets a command given only SWITCH_HOME work on that store, its tasks intact", () => {
    const home = scratch();
    const cli = join(import.meta.dirname, "..", "dist", "cli.js");
    const { ATTN_HOME: _, ...rest } = process.env;
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env: { ...rest, SWITCH_HOME: home }, encoding: "utf8" });
    // A store as the build before the rename left it: its database is switch.db.
    expect(run("task", "create", "--type", "builder", "Kept").status).toBe(0);
    renameSync(join(home, "attn.db"), join(home, "switch.db"));
    for (const f of ["attn.db-wal", "attn.db-shm"]) rmSync(join(home, f), { force: true });
    expect(run("status").stdout).toContain(`Home: ${home}\n`);
    expect(run("task", "list").stdout).toContain("Kept");
    expect(existsSync(join(home, "attn.db"))).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });
});
