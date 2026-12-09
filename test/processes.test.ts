// The one reading of the table of processes: owner, start time and command line, without `ps`.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { processInfo } from "../src/daemon/processes.js";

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
