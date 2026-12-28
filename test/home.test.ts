import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attachmentPath, sameboardHome, databasePath, tellTask } from "../src/core/index.js";
import { env, ignoredOldVariables } from "../src/core/env.js";
import { moveStore, oldPaths, oldPathsWarning } from "../src/core/old-store.js";
import { DatabaseSync } from "node:sqlite";
import { daemonsDir } from "../src/daemon/registry.js";

describe("the tests' store", () => {
  it("is the run's throwaway directory, never ~/.sameboard or ~/.attn", () => {
    const home = process.env.SAMEBOARD_HOME!;
    expect(home).toBeTruthy();
    expect(home).toBe(join(process.env.SAMEBOARD_RUN_HOME!, "home"));
    expect(tmpdir()).toBe(join(process.env.SAMEBOARD_RUN_HOME!, "tmp")); // where the tests that name their own make it
    expect(sameboardHome()).toBe(home);
    expect(sameboardHome()).not.toBe(join(homedir(), ".sameboard"));
    expect(sameboardHome()).not.toBe(join(homedir(), ".attn"));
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

// The old names, from before the rename to sameboard: the variables are no longer read; the
// paths are used in place where they exist, until `sameboard move-store` moves them.
describe("the old names", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "sameboard-old-"));
  const cli = join(import.meta.dirname, "..", "dist", "cli.js");
  /** The CLI as on a machine whose home is `user`, with no SAMEBOARD_HOME; `vars` added to its environment. */
  const asUser = (user: string, vars: NodeJS.ProcessEnv = {}) => {
    const { SAMEBOARD_HOME: _, ...rest } = process.env;
    return (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { env: { ...rest, HOME: user, ...vars }, encoding: "utf8" });
  };
  /** A store as the build before the rename left it: `~/.attn/attn.db`, holding one task. */
  const oldStore = (user: string) => {
    const run = asUser(user);
    mkdirSync(join(user, ".attn"));
    expect(run("task", "create", "--type", "investigator", "--dir", user, "Kept").status).toBe(0);
    renameSync(join(user, ".attn", "sameboard.db"), join(user, ".attn", "attn.db"));
    for (const f of ["sameboard.db-wal", "sameboard.db-shm"]) rmSync(join(user, ".attn", f), { force: true });
    return run;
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
    for (const args of [["status"], ["task", "list"], ["move-store"]]) {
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

  it("uses ~/.sameboard, else an existing ~/.attn in place, else a new ~/.sameboard", () => {
    const user = scratch();
    expect(sameboardHome({}, user)).toBe(join(user, ".sameboard"));
    mkdirSync(join(user, ".attn"));
    expect(sameboardHome({}, user)).toBe(join(user, ".attn"));
    mkdirSync(join(user, ".sameboard"));
    expect(sameboardHome({}, user)).toBe(join(user, ".sameboard"));
    rmSync(user, { recursive: true, force: true });
  });

  it("opens sameboard.db, else an existing attn.db in place", () => {
    const home = scratch();
    expect(databasePath(home)).toBe(join(home, "sameboard.db"));
    writeFileSync(join(home, "attn.db"), "");
    expect(databasePath(home)).toBe(join(home, "attn.db"));
    writeFileSync(join(home, "sameboard.db"), "");
    expect(databasePath(home)).toBe(join(home, "sameboard.db"));
    rmSync(home, { recursive: true, force: true });
  });

  it("finds no old path on a new machine", () => {
    const user = scratch();
    expect(oldPaths({ vars: {}, userHome: user, stateHome: user })).toEqual({});
    expect(oldPathsWarning({})).toBe("");
    const run = asUser(user);
    expect(run("status").stdout).not.toContain("Warning");
    expect(existsSync(join(user, ".sameboard", "sameboard.db"))).toBe(true);
    expect(existsSync(join(user, ".attn"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("works on an old store in place, and sameboard status warns until it is moved", () => {
    const user = scratch();
    const run = oldStore(user);
    const status = run("status");
    expect(status.stdout).toContain(`Home: ${join(user, ".attn")}\n`);
    expect(status.stdout).toContain(
      `Warning: sameboard still uses paths from when it was called attn: ${join(user, ".attn")}, ${join(user, ".attn", "attn.db")}.\n` +
        "Move them: sameboard stop, then sameboard move-store.\n",
    );
    expect(run("task", "list").stdout).toContain("Kept");
    expect(existsSync(join(user, ".sameboard"))).toBe(false);

    const moved = run("move-store");
    expect(moved.status).toBe(0);
    expect(moved.stdout).toBe(
      `Moved ${join(user, ".attn")} to ${join(user, ".sameboard")}.\nMoved ${join(user, ".attn", "attn.db")} to ${join(user, ".sameboard", "sameboard.db")}.\n`,
    );
    expect(existsSync(join(user, ".attn"))).toBe(false);
    expect(existsSync(join(user, ".sameboard", "attn.db"))).toBe(false);
    const after = run("status");
    expect(after.stdout).toContain(`Home: ${join(user, ".sameboard")}\n`);
    expect(after.stdout).not.toContain("Warning");
    expect(run("task", "list").stdout).toContain("Kept");
    expect(run("move-store").stdout).toBe(`Nothing to move: sameboard uses ${join(user, ".sameboard")}.\n`);
    rmSync(user, { recursive: true, force: true });
  });

  it("moves nothing while a task has a worktree in the old home, naming it", () => {
    const user = scratch();
    const run = oldStore(user);
    const worktree = join(user, ".attn", "worktrees", "task-1");
    const db = new DatabaseSync(join(user, ".attn", "attn.db"));
    db.prepare("UPDATE tasks SET worktree = ?, branch = 'switch/task-1'").run(worktree);
    db.close();
    const r = run("move-store");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`Nothing was moved: a task has a worktree in ${join(user, ".attn")}`);
    expect(r.stderr).toContain(`  task 1 (ready): ${worktree}\n`);
    expect(r.stderr).toContain("An open task: finish or close it (sameboard task close <task-id>).\n");
    expect(r.stderr).not.toContain("A closed task");
    expect(r.stdout).toBe("");
    expect(existsSync(join(user, ".attn", "attn.db"))).toBe(true);
    expect(existsSync(join(user, ".sameboard"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("says how to clear the worktree a closed task still has in the old home", () => {
    const user = scratch();
    const run = oldStore(user);
    const worktree = join(user, ".attn", "worktrees", "task-1");
    const db = new DatabaseSync(join(user, ".attn", "attn.db"));
    // Closed, but its worktree is still recorded: the daemon kept it (uncommitted changes) or has not run since.
    db.prepare("UPDATE tasks SET state = 'done', worktree = ?, branch = 'switch/task-1'").run(worktree);
    db.close();
    const r = run("move-store");
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `Nothing was moved: a task has a worktree in ${join(user, ".attn")}, which git and their agents' sessions know by that path.\n` +
        `  task 1 (done): ${worktree}\n` +
        "A closed task: start the daemon once (sameboard start, then sameboard stop), which removes the worktrees of closed tasks.\n" +
        "  One it keeps has uncommitted changes: remove it in its repository with git worktree remove --force <path>, then start the daemon once more.\n" +
        "Then run sameboard move-store again.\n",
    );
    expect(existsSync(join(user, ".attn", "attn.db"))).toBe(true);
    expect(existsSync(join(user, ".sameboard"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("moves attn.db with its -wal and -shm to sameboard.db in a home SAMEBOARD_HOME names", () => {
    const user = scratch();
    oldStore(user);
    const home = join(user, ".attn");
    for (const suffix of ["-wal", "-shm"]) writeFileSync(join(home, `attn.db${suffix}`), "");
    const vars = { SAMEBOARD_HOME: home };
    expect(oldPaths({ vars, userHome: user, stateHome: user })).toEqual({ database: { from: join(home, "attn.db"), to: join(home, "sameboard.db") } });
    expect(moveStore({ vars, userHome: user, stateHome: user })).toEqual([{ from: join(home, "attn.db"), to: join(home, "sameboard.db") }]);
    expect(readdirSync(home).filter((f) => f.includes(".db")).sort()).toEqual(["sameboard.db", "sameboard.db-shm", "sameboard.db-wal"]);
    const db = new DatabaseSync(join(home, "sameboard.db"));
    expect(db.prepare("SELECT description FROM tasks").all()).toEqual([{ description: "Kept" }]);
    db.close();
    rmSync(user, { recursive: true, force: true });
  });

  it("moves nothing while a daemon runs on the old home", () => {
    const user = scratch();
    const run = oldStore(user);
    // This test's own process stands for the daemon: it is alive, and not the CLI's.
    writeFileSync(join(user, ".attn", "daemon.json"), JSON.stringify({ pid: process.pid, version: "attn 0.1.0" }));
    const r = run("move-store");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`A daemon runs on ${join(user, ".attn")} (pid ${process.pid}): nothing was moved. Stop it first: sameboard stop\n`);
    expect(existsSync(join(user, ".sameboard"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("leaves no daemon.json of a stopped daemon in the moved home", () => {
    const user = scratch();
    oldStore(user);
    writeFileSync(join(user, ".attn", "daemon.json"), JSON.stringify({ pid: 999999999, version: "attn 0.1.0" }));
    writeFileSync(join(user, ".attn", "daemon.pid"), "999999999\n");
    moveStore({ vars: {}, userHome: user, stateHome: user });
    expect(existsSync(join(user, ".sameboard", "daemon.json"))).toBe(false);
    expect(existsSync(join(user, ".sameboard", "daemon.pid"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });

  it("carries the attachments with the home it moves, each still found from its row", () => {
    const user = scratch();
    oldStore(user);
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const before = new DatabaseSync(join(user, ".attn", "attn.db"));
    tellTask(before, 1, "see the picture", { attachments: [{ name: "shot.png", content: png }] });
    before.close();
    expect(readdirSync(join(user, ".attn", "attachments"))).toEqual(["1"]);
    moveStore({ vars: {}, userHome: user, stateHome: user });
    expect(existsSync(join(user, ".attn"))).toBe(false);
    const after = new DatabaseSync(join(user, ".sameboard", "sameboard.db"));
    expect(attachmentPath(after, 1)).toBe(join(user, ".sameboard", "attachments", "1"));
    expect(readFileSync(attachmentPath(after, 1)).equals(png)).toBe(true);
    after.close();
    rmSync(user, { recursive: true, force: true });
  });

  it("moves the old list of daemons, unless SAMEBOARD_DAEMONS_DIR names one", () => {
    const user = scratch();
    mkdirSync(join(user, ".sameboard"));
    mkdirSync(join(user, ".local", "state", "attn", "daemons"), { recursive: true });
    expect(oldPaths({ vars: { SAMEBOARD_DAEMONS_DIR: "/d" }, userHome: user, stateHome: user })).toEqual({});
    const old = { from: join(user, ".local", "state", "attn"), to: join(user, ".local", "state", "sameboard") };
    expect(oldPaths({ vars: {}, userHome: user, stateHome: user })).toEqual({ daemons: old });
    expect(moveStore({ vars: {}, userHome: user, stateHome: user })).toEqual([old]);
    expect(existsSync(join(user, ".local", "state", "sameboard", "daemons"))).toBe(true);
    expect(existsSync(join(user, ".local", "state", "attn"))).toBe(false);
    rmSync(user, { recursive: true, force: true });
  });
});
