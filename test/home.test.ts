import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attachmentPath, sameboardHome, databasePath, tellTask } from "../src/core/index.js";
import { env, ignoredOldVariables } from "../src/core/env.js";
import { DatabaseSync } from "node:sqlite";
import { daemonsDir } from "../src/daemon/registry.js";

describe("the tests' store", () => {
  it("is the run's throwaway directory, never ~/.sameboard", () => {
    const home = process.env.SAMEBOARD_HOME!;
    expect(home).toBeTruthy();
    expect(home).toBe(join(process.env.SAMEBOARD_RUN_HOME!, "home"));
    expect(tmpdir()).toBe(join(process.env.SAMEBOARD_RUN_HOME!, "tmp")); // where the tests that name their own make it
    expect(sameboardHome()).toBe(home);
    expect(sameboardHome()).not.toBe(join(homedir(), ".sameboard"));
  });

  it("keeps its daemons out of the developer's list of them", () => {
    expect(daemonsDir()).toBe(join(process.env.SAMEBOARD_RUN_HOME!, "entries"));
  });

  it("is also what a CLI process started without a home uses", () => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "dist", "cli.js"), "status"], {
      env: process.env,
      encoding: "utf8",
    });
    expect(r.stdout).toContain(`Home: ${process.env.SAMEBOARD_HOME}`);
  });
});

describe("a new store", () => {
  it("is sameboard.db in an empty SAMEBOARD_HOME, and task list works on it", () => {
    const home = mkdtempSync(join(tmpdir(), "sameboard-new-"));
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "dist", "cli.js"), "task", "list"], {
      env: { ...process.env, SAMEBOARD_HOME: home },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(readdirSync(home)).toContain("sameboard.db");
    expect(readdirSync(home)).not.toContain("attn.db");
    rmSync(home, { recursive: true, force: true });
  });
});

// The old names, from before the rename to sameboard: the variables are no longer read, and nor are the old paths.
describe("the old names", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "sameboard-old-"));
  const cli = join(import.meta.dirname, "..", "dist", "cli.js");
  /** The CLI as on a machine whose home is `user`, with no SAMEBOARD_HOME; `vars` added to its environment. */
  const asUser = (user: string, vars: NodeJS.ProcessEnv = {}) => {
    const { SAMEBOARD_HOME: _, ...rest } = process.env;
    return (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { env: { ...rest, HOME: user, ...vars }, encoding: "utf8" });
  };
  it("reads SAMEBOARD_<name> only, never ATTN_<name>", () => {
    expect(env("MODEL", { SAMEBOARD_MODEL: "opus", ATTN_MODEL: "haiku" })).toBe("opus");
    expect(env("MODEL", { ATTN_MODEL: "haiku" })).toBeUndefined();
    expect(sameboardHome({ ATTN_HOME: "/old" }, "/user")).toBe("/user/.sameboard");
  });

  it("names each ATTN_<name> set, its SAMEBOARD_<name> set or not: it is ignored", () => {
    expect(ignoredOldVariables({ ATTN_PORT: "1", ATTN_MODEL: "x", SAMEBOARD_MODEL: "y", PATH: "/bin" })).toEqual([
      "ATTN_MODEL is ignored; use SAMEBOARD_MODEL.",
      "ATTN_PORT is ignored; use SAMEBOARD_PORT.",
    ]);
    const home = scratch();
    const r = spawnSync(process.execPath, [cli, "status"], { env: { ...process.env, SAMEBOARD_HOME: home, ATTN_HOME: "/tmp/x", ATTN_PORT: "1" }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("ATTN_HOME is ignored; use SAMEBOARD_HOME.\nATTN_PORT is ignored; use SAMEBOARD_PORT.\n");
    expect(r.stdout).toContain(`Home: ${home}\n`);
    rmSync(home, { recursive: true, force: true });
  });

  it("refuses a command that opens the store when ATTN_HOME is set and SAMEBOARD_HOME is not, and runs the others", () => {
    const user = scratch();
    const run = asUser(user, { ATTN_HOME: "/old/home", ATTN_PORT: "1" });
    const refusal =
      `ATTN_HOME is no longer read: this command would use ${join(user, ".sameboard")} instead of /old/home; set SAMEBOARD_HOME to the same value (export SAMEBOARD_HOME=/old/home).\n`;
    for (const args of [["status"], ["task", "list"]]) {
      const r = run(...args);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr, args.join(" ")).toBe(`ATTN_PORT is ignored; use SAMEBOARD_PORT.\n${refusal}`);
      expect(r.stdout, args.join(" ")).toBe("");
    }
    expect(existsSync(join(user, ".sameboard"))).toBe(false);
    for (const args of [["doctor"], ["--version"], ["--help"], ["status", "--all"]]) {
      const r = run(...args);
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stderr, args.join(" ")).toBe("ATTN_PORT is ignored; use SAMEBOARD_PORT.\nATTN_HOME is ignored; use SAMEBOARD_HOME.\n");
      expect(r.stdout, args.join(" ")).not.toBe("");
    }
    expect(existsSync(join(user, ".sameboard"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("does not use an existing ~/.attn or attn.db in place: a home with attn.db and no sameboard.db is a new store", () => {
    const user = scratch();
    mkdirSync(join(user, ".attn"));
    expect(sameboardHome({}, user)).toBe(join(user, ".sameboard"));
    const home = scratch();
    writeFileSync(join(home, "attn.db"), "");
    expect(databasePath(home)).toBe(join(home, "sameboard.db"));
    const r = asUser(user, { SAMEBOARD_HOME: home })("task", "list");
    expect(r.status).toBe(0);
    expect(existsSync(join(home, "sameboard.db"))).toBe(true);
    rmSync(user, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("has no move-store: it is an unknown command, and status warns of no old path", () => {
    const user = scratch();
    const run = asUser(user);
    mkdirSync(join(user, ".attn"));
    const r = run("move-store");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Unknown command");
    expect(run("status").stdout).not.toContain("Warning");
    rmSync(user, { recursive: true, force: true });
  });
});
