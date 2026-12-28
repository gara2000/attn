// A daemon.json and daemon.pid left by a daemon that died without cleaning up, whose pid
// has since been given to another process.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

describe("a stale daemon.json whose pid was reused", () => {
  let home: string;
  let other: ChildProcess;
  const sameboard = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, SAMEBOARD_HOME: home } });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };
  // The files of a daemon that died an hour ago: the process holding its pid now started since.
  const leftBehind = (pid: number) => {
    const then = new Date(Date.now() - 3600_000);
    writeFileSync(join(home, "daemon.json"), JSON.stringify({ pid, version: "sameboard 0.0.9 (old)", startedAt: then.toISOString(), port: 1 }));
    writeFileSync(join(home, "daemon.pid"), `${pid}\n`);
    utimesSync(join(home, "daemon.pid"), then, then);
  };
  // A store at the first schema, as an old build left it: this build has steps to apply.
  const oldStore = () => {
    const db = new DatabaseSync(join(home, "sameboard.db"));
    db.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    db.exec("INSERT INTO tasks (description) VALUES ('an old task'); PRAGMA user_version = 1");
    db.close();
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "sameboard-stale-"));
    other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  });
  afterEach(() => {
    sameboard("stop");
    other.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ["another process of the user", () => other.pid!],
    ["a process of another user", () => 1],
  ])("is not a running daemon: %s", (_, pid) => {
    leftBehind(pid());
    expect(sameboard("status").out).toContain("Not running.\n");
    expect(sameboard("stop")).toEqual({ out: "Not running.\n", err: "", code: 0 });
    expect(other.exitCode ?? other.signalCode).toBeNull();
  });

  it.each([
    ["another process of the user", () => other.pid!],
    ["a process of another user", () => 1],
  ])("does not keep a daemon from starting: %s", (_, pid) => {
    leftBehind(pid());
    const started = sameboard("start", "--skip-checks");
    expect(started.out).toMatch(/^Started \(pid \d+\)/);
    expect(started.code).toBe(0);
    expect(other.signalCode).toBeNull();
  });

  it("does not keep restart from starting a daemon", () => {
    leftBehind(1);
    const restarted = sameboard("restart", "--skip-checks");
    expect(restarted.err).toBe("");
    expect(restarted.out).toMatch(/^Not running\.\nStarted \(pid \d+\)/);
  });

  it("does not keep a command from upgrading the store", () => {
    oldStore();
    leftBehind(1);
    const listed = sameboard("task", "list");
    expect(listed.err).toMatch(/Database upgraded/);
    expect(listed.code).toBe(0);
    expect(existsSync(join(home, "backups"))).toBe(true);
    expect(readFileSync(join(home, "daemon.json"), "utf8")).toContain('"pid":1');
  });
});
