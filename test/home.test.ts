import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attachmentPath, attnHome, databasePath, tellTask } from "../src/core/index.js";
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

  it("refuses a command that opens the store when SWITCH_HOME is set and ATTN_HOME is not, and runs the others", () => {
    const user = scratch();
    const run = asUser(user, { SWITCH_HOME: "/old/home", SWITCH_PORT: "1" });
    const refusal =
      `SWITCH_HOME is no longer read: this command would use ${join(user, ".attn")} instead of /old/home; set ATTN_HOME to the same value (export ATTN_HOME=/old/home).\n`;
    for (const args of [["status"], ["task", "list"], ["move-store"]]) {
      const r = run(...args);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr, args.join(" ")).toBe(`SWITCH_PORT is ignored; use ATTN_PORT.\n${refusal}`);
      expect(r.stdout, args.join(" ")).toBe("");
    }
    expect(existsSync(join(user, ".attn"))).toBe(false);
    for (const args of [["doctor"], ["--version"], ["--help"], ["status", "--all"]]) {
      const r = run(...args);
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stderr, args.join(" ")).toBe("SWITCH_PORT is ignored; use ATTN_PORT.\nSWITCH_HOME is ignored; use ATTN_HOME.\n");
      expect(r.stdout, args.join(" ")).not.toBe("");
    }
    expect(existsSync(join(user, ".attn"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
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
    expect(r.stderr).toContain(`  task 1 (ready): ${worktree}\n`);
    expect(r.stderr).toContain("An open task: finish or close it (attn task close <task-id>).\n");
    expect(r.stderr).not.toContain("A closed task");
    expect(r.stdout).toBe("");
    expect(existsSync(join(user, ".switch", "switch.db"))).toBe(true);
    expect(existsSync(join(user, ".attn"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("says how to clear the worktree a closed task still has in the old home", () => {
    const user = scratch();
    const run = oldStore(user);
    const worktree = join(user, ".switch", "worktrees", "task-1");
    const db = new DatabaseSync(join(user, ".switch", "switch.db"));
    // Closed, but its worktree is still recorded: the daemon kept it (uncommitted changes) or has not run since.
    db.prepare("UPDATE tasks SET state = 'done', worktree = ?, branch = 'switch/task-1'").run(worktree);
    db.close();
    const r = run("move-store");
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `Nothing was moved: a task has a worktree in ${join(user, ".switch")}, which git and their agents' sessions know by that path.\n` +
        `  task 1 (done): ${worktree}\n` +
        "A closed task: start the daemon once (attn start, then attn stop), which removes the worktrees of closed tasks.\n" +
        "  One it keeps has uncommitted changes: remove it in its repository with git worktree remove --force <path>, then start the daemon once more.\n" +
        "Then run attn move-store again.\n",
    );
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

  it("carries the attachments with the home it moves, each still found from its row", () => {
    const user = scratch();
    oldStore(user);
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const before = new DatabaseSync(join(user, ".switch", "switch.db"));
    tellTask(before, 1, "see the picture", { attachments: [{ name: "shot.png", content: png }] });
    before.close();
    expect(readdirSync(join(user, ".switch", "attachments"))).toEqual(["1"]);
    moveStore({ vars: {}, userHome: user, stateHome: user });
    expect(existsSync(join(user, ".switch"))).toBe(false);
    const after = new DatabaseSync(join(user, ".attn", "attn.db"));
    expect(attachmentPath(after, 1)).toBe(join(user, ".attn", "attachments", "1"));
    expect(readFileSync(attachmentPath(after, 1)).equals(png)).toBe(true);
    after.close();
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
