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
  const attn = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ATTN_HOME: home } });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };
  // The files of a daemon that died an hour ago: the process holding its pid now started since.
  const leftBehind = (pid: number) => {
    const then = new Date(Date.now() - 3600_000);
    writeFileSync(join(home, "daemon.json"), JSON.stringify({ pid, version: "attn 0.0.9 (old)", startedAt: then.toISOString(), port: 1 }));
    writeFileSync(join(home, "daemon.pid"), `${pid}\n`);
    utimesSync(join(home, "daemon.pid"), then, then);
  };
  const behind = () => {
    const db = new DatabaseSync(join(home, "attn.db"));
    const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    db.exec(`PRAGMA user_version = ${user_version - 1}`);
    db.close();
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "attn-stale-"));
    other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  });
  afterEach(() => {
    attn("stop");
    other.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ["another process of the user", () => other.pid!],
    ["a process of another user", () => 1],
  ])("is not a running daemon: %s", (_, pid) => {
    leftBehind(pid());
    expect(attn("status").out).toContain("Not running.\n");
    expect(attn("stop")).toEqual({ out: "Not running.\n", err: "", code: 0 });
    expect(other.exitCode ?? other.signalCode).toBeNull();
  });

  it.each([
    ["another process of the user", () => other.pid!],
    ["a process of another user", () => 1],
  ])("does not keep a daemon from starting: %s", (_, pid) => {
    leftBehind(pid());
    const started = attn("start", "--skip-checks");
    expect(started.out).toMatch(/^Started \(pid \d+\)/);
    expect(started.code).toBe(0);
    expect(other.signalCode).toBeNull();
  });

  it("does not keep a command from upgrading the store", () => {
    expect(attn("task", "list").code).toBe(0);
    behind();
    leftBehind(1);
    const listed = attn("task", "list");
    expect(listed.err).toMatch(/Database upgraded/);
    expect(listed.code).toBe(0);
    expect(existsSync(join(home, "backups"))).toBe(true);
    expect(readFileSync(join(home, "daemon.json"), "utf8")).toContain('"pid":1');
  });
});
