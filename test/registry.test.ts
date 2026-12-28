// The list of running daemons: which files are believed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { env } from "../src/core/env.js";
import { join } from "node:path";
import { daemonsDir, type DaemonEntry, listEntries, readEntry, removeEntry, sameStore, writeEntry } from "../src/daemon/registry.js";
import { processInfo } from "../src/core/processes.js";

// The table of processes as the system gives it, unless a test says it cannot be read.
const table = vi.hoisted(() => ({ broken: false }));
vi.mock("../src/core/processes.js", async (original) => {
  const real = await original<typeof import("../src/core/processes.js")>();
  return {
    ...real,
    processInfo: (pid: number) => {
      if (table.broken) throw new Error("cannot look at running processes: refused");
      return real.processInfo(pid);
    },
  };
});

const RUN_DIR = process.env.SAMEBOARD_DAEMONS_DIR!;
const GONE = 2147483646;
let dir: string;
let children: ChildProcess[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sameboard-registry-"));
  process.env.SAMEBOARD_DAEMONS_DIR = join(dir, "list");
  children = [];
});
afterEach(() => {
  for (const c of children) c.kill("SIGKILL");
  process.env.SAMEBOARD_DAEMONS_DIR = RUN_DIR;
  rmSync(dir, { recursive: true, force: true });
});

function entry(pid = process.pid, over: Partial<DaemonEntry> = {}): DaemonEntry {
  const processStartedAt = processInfo(pid)?.startedAt ?? "2026-01-01T00:00:00.000Z";
  return { pid, processStartedAt, store: "/s", version: "sameboard 0.0.0 (x)", startedAt: "2026-12-01T10:00:00.000Z", agents: 0, ...over };
}
const file = (pid: number) => join(daemonsDir(), `${pid}.json`);

describe("the list of running daemons", () => {
  it("is in the user's own state directory unless SAMEBOARD_DAEMONS_DIR says otherwise", () => {
    expect(daemonsDir("/x")).toBe("/x");
    const user = mkdtempSync(join(tmpdir(), "sameboard-user-"));
    expect(daemonsDir("", user)).toBe(join(user, ".local", "state", "sameboard", "daemons"));
    // The list of a build from before the rename is used in place, until there is a sameboard one.
    mkdirSync(join(user, ".local", "state", "attn", "daemons"), { recursive: true });
    expect(daemonsDir("", user)).toBe(join(user, ".local", "state", "attn", "daemons"));
    mkdirSync(join(user, ".local", "state", "sameboard"));
    expect(daemonsDir("", user)).toBe(join(user, ".local", "state", "sameboard", "daemons"));
    rmSync(user, { recursive: true, force: true });
  });

  it("is never in ATTN_DAEMONS_DIR, the old name", () => {
    expect(env("DAEMONS_DIR", { ATTN_DAEMONS_DIR: "/old" })).toBeUndefined();
    expect(env("DAEMONS_DIR", { SAMEBOARD_DAEMONS_DIR: "/new", ATTN_DAEMONS_DIR: "/old" })).toBe("/new");
  });

  it("holds what is written, readable by the user alone, until removed", () => {
    expect(listEntries()).toEqual([]);
    writeEntry(entry());
    expect(listEntries()).toEqual([entry()]);
    expect(statSync(daemonsDir()).mode & 0o777).toBe(0o700);
    expect(statSync(file(process.pid)).mode & 0o777).toBe(0o600);
    expect(readdirSync(daemonsDir())).toEqual([`${process.pid}.json`]);
    removeEntry(process.pid);
    expect(listEntries()).toEqual([]);
  });

  it("is sorted by start", () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    children.push(child);
    writeEntry(entry(process.pid, { startedAt: "2026-12-01T11:00:00.000Z" }));
    writeEntry(entry(child.pid!));
    expect(listEntries().map((e) => e.pid)).toEqual([child.pid, process.pid]);
  });

  it("drops a dead pid, and a pid that now belongs to another process", () => {
    writeEntry(entry(GONE));
    writeEntry(entry(process.pid, { processStartedAt: "2026-01-01T00:00:00.000Z" }));
    expect(readEntry(process.pid)).toBeUndefined();
    expect(listEntries()).toEqual([]);
    expect(readdirSync(daemonsDir())).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("drops a process of another user", () => {
    writeEntry(entry(1)); // root's, with its true start time
    expect(processInfo(1)).toMatchObject({ uid: 0 });
    expect(readEntry(1)).toBeUndefined();
    expect(listEntries()).toEqual([]);
  });

  it("ignores what it cannot read, removing it only when its process is gone", () => {
    mkdirSync(daemonsDir());
    writeFileSync(file(process.pid), "{");
    writeFileSync(file(GONE), "{");
    writeFileSync(`${file(GONE)}.tmp`, "");
    writeFileSync(join(daemonsDir(), "note.txt"), "");
    expect(listEntries()).toEqual([]);
    expect(readdirSync(daemonsDir()).sort()).toEqual([`${process.pid}.json`, "note.txt"].sort());
  });

  it("refuses to judge, and removes nothing, when the table of processes cannot be read", () => {
    writeEntry(entry());
    table.broken = true;
    try {
      expect(() => listEntries()).toThrow(/cannot look at running processes/);
    } finally {
      table.broken = false;
    }
    expect(existsSync(file(process.pid))).toBe(true);
  });

  it("gives a process's start time whatever the shell's time zone and language", () => {
    const { TZ, LC_ALL } = process.env;
    const plain = processInfo(process.pid);
    process.env.TZ = "Asia/Tokyo";
    process.env.LC_ALL = "fr_FR.UTF-8";
    try {
      expect(processInfo(process.pid)).toEqual(plain);
    } finally {
      for (const [k, v] of Object.entries({ TZ, LC_ALL })) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
    expect(Math.abs(Date.parse(plain!.startedAt) - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
  });

  it("compares stores by their real place, deleted ones too", () => {
    mkdirSync(join(dir, "real"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
    expect(sameStore(join(dir, "real"), join(dir, "link"))).toBe(true);
    expect(sameStore(join(dir, "real", "gone"), join(dir, "link", "gone"))).toBe(true);
    expect(sameStore(join(dir, "real"), join(dir, "other"))).toBe(false);
  });
});
