import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attnHome, databasePath } from "../src/core/index.js";
import { env, ignoredOldVariables } from "../src/core/env.js";
import { moveStore, oldPaths, oldPathsWarning } from "../src/core/old-store.js";
import { DatabaseSync } from "node:sqlite";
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

// The old names, from before the rename to attn: the variables are no longer read; the
// paths are used in place where they exist, until `attn move-store` moves them.
describe("the old names", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "attn-old-"));
  const cli = join(import.meta.dirname, "..", "dist", "cli.js");
  /** The CLI as on a machine whose home is `user`, with no ATTN_HOME; `vars` added to its environment. */
  const asUser = (user: string, vars: NodeJS.ProcessEnv = {}) => {
    const { ATTN_HOME: _, ...rest } = process.env;
    return (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { env: { ...rest, HOME: user, ...vars }, encoding: "utf8" });
  };
  /** A store as the build before the rename left it: `~/.switch/switch.db`, holding one task. */
  const oldStore = (user: string) => {
    const run = asUser(user);
    mkdirSync(join(user, ".switch"));
    expect(run("task", "create", "--type", "investigator", "--dir", user, "Kept").status).toBe(0);
    renameSync(join(user, ".switch", "attn.db"), join(user, ".switch", "switch.db"));
    for (const f of ["attn.db-wal", "attn.db-shm"]) rmSync(join(user, ".switch", f), { force: true });
    return run;
  };

  it("reads ATTN_<name> only, never SWITCH_<name>", () => {
    expect(env("MODEL", { ATTN_MODEL: "opus", SWITCH_MODEL: "haiku" })).toBe("opus");
    expect(env("MODEL", { SWITCH_MODEL: "haiku" })).toBeUndefined();
    expect(attnHome({ SWITCH_HOME: "/old" }, "/user")).toBe("/user/.attn");
  });

  it("names each SWITCH_<name> set, its ATTN_<name> set or not: it is ignored", () => {
    expect(ignoredOldVariables({ SWITCH_PORT: "1", SWITCH_MODEL: "x", ATTN_MODEL: "y", PATH: "/bin" })).toEqual([
      "SWITCH_MODEL is ignored; use ATTN_MODEL.",
      "SWITCH_PORT is ignored; use ATTN_PORT.",
    ]);
    const home = scratch();
    const r = spawnSync(process.execPath, [cli, "status"], { env: { ...process.env, ATTN_HOME: home, SWITCH_HOME: "/tmp/x", SWITCH_PORT: "1" }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("SWITCH_HOME is ignored; use ATTN_HOME.\nSWITCH_PORT is ignored; use ATTN_PORT.\n");
    expect(r.stdout).toContain(`Home: ${home}\n`);
    rmSync(home, { recursive: true, force: true });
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

  it("finds no old path on a new machine", () => {
    const user = scratch();
    expect(oldPaths({ vars: {}, userHome: user, stateHome: user })).toEqual({});
    expect(oldPathsWarning({})).toBe("");
    const run = asUser(user);
    expect(run("status").stdout).not.toContain("Warning");
    expect(existsSync(join(user, ".attn", "attn.db"))).toBe(true);
    expect(existsSync(join(user, ".switch"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("works on an old store in place, and attn status warns until it is moved", () => {
    const user = scratch();
    const run = oldStore(user);
    const status = run("status");
    expect(status.stdout).toContain(`Home: ${join(user, ".switch")}\n`);
    expect(status.stdout).toContain(
      `Warning: attn still uses paths from when it was called Switch: ${join(user, ".switch")}, ${join(user, ".switch", "switch.db")}.\n` +
        "Move them: attn stop, then attn move-store.\n",
    );
    expect(run("task", "list").stdout).toContain("Kept");
    expect(existsSync(join(user, ".attn"))).toBe(false);

    const moved = run("move-store");
    expect(moved.status).toBe(0);
    expect(moved.stdout).toBe(
      `Moved ${join(user, ".switch")} to ${join(user, ".attn")}.\nMoved ${join(user, ".switch", "switch.db")} to ${join(user, ".attn", "attn.db")}.\n`,
    );
    expect(existsSync(join(user, ".switch"))).toBe(false);
    expect(existsSync(join(user, ".attn", "switch.db"))).toBe(false);
    const after = run("status");
    expect(after.stdout).toContain(`Home: ${join(user, ".attn")}\n`);
    expect(after.stdout).not.toContain("Warning");
    expect(run("task", "list").stdout).toContain("Kept");
    expect(run("move-store").stdout).toBe(`Nothing to move: attn uses ${join(user, ".attn")}.\n`);
    rmSync(user, { recursive: true, force: true });
  });

  it("moves nothing while a task has a worktree in the old home, naming it", () => {
    const user = scratch();
    const run = oldStore(user);
    const worktree = join(user, ".switch", "worktrees", "task-1");
    const db = new DatabaseSync(join(user, ".switch", "switch.db"));
    db.prepare("UPDATE tasks SET worktree = ?, branch = 'switch/task-1'").run(worktree);
    db.close();
    const r = run("move-store");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`Nothing was moved: a task has a worktree in ${join(user, ".switch")}`);
    expect(r.stderr).toContain(`  task 1: ${worktree}\n`);
    expect(r.stdout).toBe("");
    expect(existsSync(join(user, ".switch", "switch.db"))).toBe(true);
    expect(existsSync(join(user, ".attn"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("moves nothing while a daemon runs on the old home", () => {
    const user = scratch();
    const run = oldStore(user);
    // This test's own process stands for the daemon: it is alive, and not the CLI's.
    writeFileSync(join(user, ".switch", "daemon.json"), JSON.stringify({ pid: process.pid, version: "switch 0.1.0" }));
    const r = run("move-store");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`A daemon runs on ${join(user, ".switch")} (pid ${process.pid}): nothing was moved. Stop it first: attn stop\n`);
    expect(existsSync(join(user, ".attn"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("leaves no daemon.json of a stopped daemon in the moved home", () => {
    const user = scratch();
    oldStore(user);
    writeFileSync(join(user, ".switch", "daemon.json"), JSON.stringify({ pid: 999999999, version: "switch 0.1.0" }));
    writeFileSync(join(user, ".switch", "daemon.pid"), "999999999\n");
    moveStore({ vars: {}, userHome: user, stateHome: user });
    expect(existsSync(join(user, ".attn", "daemon.json"))).toBe(false);
    expect(existsSync(join(user, ".attn", "daemon.pid"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("moves the old list of daemons, unless ATTN_DAEMONS_DIR names one", () => {
    const user = scratch();
    mkdirSync(join(user, ".attn"));
    mkdirSync(join(user, ".local", "state", "switch", "daemons"), { recursive: true });
    expect(oldPaths({ vars: { ATTN_DAEMONS_DIR: "/d" }, userHome: user, stateHome: user })).toEqual({});
    const old = { from: join(user, ".local", "state", "switch"), to: join(user, ".local", "state", "attn") };
    expect(oldPaths({ vars: {}, userHome: user, stateHome: user })).toEqual({ daemons: old });
    expect(moveStore({ vars: {}, userHome: user, stateHome: user })).toEqual([old]);
    expect(existsSync(join(user, ".local", "state", "attn", "daemons"))).toBe(true);
    expect(existsSync(join(user, ".local", "state", "switch"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });
});
