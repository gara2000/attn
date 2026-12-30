// The one reading of the table of processes: owner, start time and command line, without `ps`.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { isAlive } from "../src/core/index.js";
import { isDaemonProcess, processInfo } from "../src/core/processes.js";

const GONE = 2147483646;
let children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children) c.kill("SIGKILL");
  children = [];
});

/** `ps`'s own reading, where it can run (not in a confined agent's sandbox): what processInfo must agree with. */
function fromPs(pid: number): { uid: number; startedAt: number; command: string } | undefined {
  const r = spawnSync("ps", ["-ww", "-p", String(pid), "-o", "uid=,lstart=,args="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const match = /^\s*(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*\S)\s*$/.exec(r.stdout ?? "");
  return match === null ? undefined : { uid: Number(match[1]), startedAt: Date.parse(`${match[2]} UTC`), command: match[3]! };
}

describe("processInfo", () => {
  it("gives this process's owner, start time and command line", () => {
    const info = processInfo(process.pid)!;
    expect(info.uid).toBe(process.getuid!());
    expect(info.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
    expect(Math.abs(Date.parse(info.startedAt) - (Date.now() - process.uptime() * 1000))).toBeLessThan(3000);
    expect(info.command).toContain(process.argv[1]!.split("/").pop()!);
  });

  it("gives a child's arguments as it was started", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "an argument"], { stdio: "ignore" });
    children.push(child);
    await new Promise((resolve) => child.on("spawn", resolve));
    // Task 446: on Linux, `spawn` fires once exec has closed the close-on-exec fds, a moment before the kernel
    // sets the new program's arguments, so /proc/<pid>/cmdline may still read as empty: wait for them.
    const deadline = Date.now() + 5000;
    while (processInfo(child.pid!)?.command === "" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(processInfo(child.pid!)?.command).toBe(`${process.execPath} -e setTimeout(() => {}, 60000) an argument`);
  });

  it.skipIf(process.getuid?.() === 0)("gives another user's process its owner", () => {
    expect(processInfo(1)).toMatchObject({ uid: 0 });
  });

  it("gives nothing for a pid no process has", () => {
    expect(processInfo(GONE)).toBeUndefined();
    expect(processInfo(0)).toBeUndefined();
    expect(processInfo(-1)).toBeUndefined();
  });

  it("gives a process gone since as nothing", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await new Promise((resolve) => child.on("exit", resolve));
    expect(processInfo(child.pid!)).toBeUndefined();
  });

  // Skipped where `ps` cannot run, as in a confined agent's sandbox: there is nothing to compare with.
  it.skipIf(fromPs(process.pid) === undefined)("agrees with ps where ps can run", () => {
    for (const pid of [process.pid, 1]) {
      const info = processInfo(pid)!;
      const ps = fromPs(pid)!;
      expect(info.uid).toBe(ps.uid);
      expect(Math.abs(Date.parse(info.startedAt) - ps.startedAt)).toBeLessThanOrEqual(1000); // Linux: ps rounds its own way
    }
    expect(processInfo(process.pid)!.command).toBe(fromPs(process.pid)!.command);
  });
});

describe("isDaemonProcess", () => {
  const started = Date.parse("2026-12-01T10:00:00.000Z");
  const mine = () => ({ uid: process.getuid!(), startedAt: new Date(started).toISOString(), command: "node" });

  it("takes a process of this user started no later than the file, give or take a minute", () => {
    expect(isDaemonProcess(42, started + 3600_000, mine)).toBe(true);
    expect(isDaemonProcess(42, started - 59_000, mine)).toBe(true);
    expect(isDaemonProcess(42, started - 61_000, mine)).toBe(false);
  });

  it("takes no process of another user, and none that is gone", () => {
    expect(isDaemonProcess(42, started, () => ({ ...mine(), uid: process.getuid!() + 1 }))).toBe(false);
    expect(isDaemonProcess(42, started, () => undefined)).toBe(false);
  });

  it("checks only the owner when the file says no time", () => {
    expect(isDaemonProcess(42, NaN, mine)).toBe(true);
  });

  it("believes the file when the table of processes cannot be read", () => {
    const unreadable = () => {
      throw new Error("cannot look at running processes");
    };
    expect(isDaemonProcess(42, started, unreadable)).toBe(true);
  });
});

// Task 405: in a container without an init, a stopped daemon stays a zombie, which `kill(pid, 0)` still reaches.
// Linux only: there /proc tells a zombie, and only there does a daemon outlive its reaper (macOS's launchd reaps).
describe("isAlive", () => {
  it("takes a running process as alive and a pid no process has as gone", () => {
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(GONE)).toBe(false);
  });

  it.runIf(process.platform === "linux")("takes a zombie, ended but not reaped, as gone", async () => {
    // perl does not reap its child: once the child exits it stays a zombie until perl does.
    const parent = spawn("perl", ["-e", '$| = 1; my $p = fork; exit 0 unless $p; print "$p\\n"; sleep 60'], { stdio: ["ignore", "pipe", "ignore"] });
    children.push(parent);
    const pid = await new Promise<number>((resolve) => parent.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
    const deadline = Date.now() + 5000;
    while (!/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(readFileSync(`/proc/${pid}/stat`, "utf8")).toMatch(/\) Z /);
    expect(isAlive(pid)).toBe(false);
  });
});
