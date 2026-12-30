import { execFile, spawn, type ChildProcess } from "node:child_process";
import { env } from "../core/env.js";
import type { KeepAwakeMode } from "../core/settings.js";

/** What `sameboard status` and the Status screen say about keeping the Mac awake. */
export interface AwakeState {
  /** Whether the daemon is keeping the Mac from sleep right now. */
  holding: boolean;
  /** For how many agents, while holding. */
  agents: number;
  /** The chosen value of keep-awake (task 389): while agents work, always on the adapter, always, or off. */
  mode: KeepAwakeMode;
  /** Why it does not hold, when it cannot or may not: "off" (the option keep-awake) or "unavailable". */
  unavailable?: "off" | "unavailable";
  /** With "off": what turned it off, as `sameboard status` says it: `SAMEBOARD_KEEP_AWAKE=off` or `keep-awake is off`. */
  offBy?: string;
  /** Only with `adapter`, while the Mac is on battery: it then holds as `agents` does (task 450). */
  onBattery?: true;
}

/** The value of the option keep-awake right now, and when it is off, what says so. */
export interface AwakeSetting {
  mode: KeepAwakeMode;
  offBy: string;
}

// The program and its arguments up to the flag. `caffeinate -i -w <pid>` prevents idle system
// sleep (never the display's); `-s` prevents system sleep, and only on AC power, so on battery
// the Mac still sleeps. `-w` makes it exit by itself when the pid is gone, so nothing outlives
// the daemon, however it ends. SAMEBOARD_KEEP_AWAKE_CMD replaces caffeinate in tests, given the same arguments.
function mechanism(): string | undefined {
  const custom = env("KEEP_AWAKE_CMD");
  if (custom) return custom;
  if (process.platform === "darwin") return "caffeinate";
  return undefined;
}

/** Where the Mac draws its power from, as `pmset -g batt` says; undefined when it cannot be read. */
export type PowerSource = "ac" | "battery" | undefined;

// The program that says the power source, given `-g batt`: pmset on macOS, SAMEBOARD_KEEP_AWAKE_POWER_CMD in tests.
function powerProgram(): string | undefined {
  const custom = env("KEEP_AWAKE_POWER_CMD");
  if (custom) return custom;
  if (process.platform === "darwin") return "pmset";
  return undefined;
}

/** The power source in the output of `pmset -g batt`: its first line says "Now drawing from 'AC Power'" or "'Battery Power'". */
export function parsePowerSource(output: string): PowerSource {
  const m = /drawing from '([^']+)'/.exec(output);
  if (m === null) return undefined;
  if (m[1] === "AC Power") return "ac";
  if (m[1] === "Battery Power") return "battery";
  return undefined;
}

/** The caffeinate flag a mode holds with, or undefined when it holds nothing with that many agents working. */
function wanted(mode: KeepAwakeMode, agents: number, power: PowerSource | "unread"): "-i" | "-s" | undefined {
  switch (mode) {
    case "agents":
      return agents > 0 ? "-i" : undefined;
    case "adapter":
      // caffeinate -s holds nothing on battery: there, adapter holds as agents does.
      if (power === "battery") return agents > 0 ? "-i" : undefined;
      // Its first read is a few milliseconds away, and runs update again: nothing until it says which.
      if (power === "unread") return undefined;
      return "-s";
    case "always":
      return "-i";
    case "off":
      return undefined;
  }
}

/**
 * Keeps the Mac awake as `setting` says: while `update` is last given a number above 0
 * (`agents`), or for the daemon's whole life (`adapter`, `always`); `adapter` on battery holds
 * as `agents` does, the power source being read again at each `update`. `setting` is read at each
 * `update`, so a change acts when it is next called; a child holding with another flag is
 * replaced. It never throws; a mechanism that cannot start is said once through `say` and the
 * state says unavailable.
 */
export function createKeepAwake(say: (message: string) => void, onChange: () => void, setting: () => AwakeSetting) {
  const program = mechanism();
  let now = setting();
  let child: { process: ChildProcess; flag: "-i" | "-s" } | undefined;
  let agents = 0;
  let broken = false;
  const powerCmd = powerProgram();
  // "unread" until the first read answers, when there is a program to read it with.
  let power: PowerSource | "unread" = powerCmd === undefined ? undefined : "unread";
  let reading = false;
  let closed = false;
  const unavailable = (): AwakeState["unavailable"] =>
    now.mode === "off" ? "off" : program === undefined || broken ? "unavailable" : undefined;

  const stop = () => {
    const c = child;
    child = undefined;
    c?.process.kill("SIGTERM");
  };

  const begin = (program: string, flag: "-i" | "-s") => {
    try {
      const c = spawn(program, [flag, "-w", String(process.pid)], { stdio: "ignore" });
      child = { process: c, flag };
      const gone = (why: string, fatal: boolean) => {
        if (child?.process !== c) return;
        child = undefined;
        if (fatal && !broken) {
          broken = true;
          say(`Keep awake: ${program} failed — ${why}`);
        }
        onChange();
      };
      c.on("error", (err) => gone(err.message, true));
      c.on("exit", (code, signal) => gone(code !== null ? `exit code ${code}` : `killed by ${signal}`, code !== 0 && signal === null));
      c.unref();
    } catch (err) {
      broken = true;
      say(`Keep awake: ${program} failed — ${(err as Error).message}`);
    }
  };

  // Reads the power source without blocking, one read at a time; a change runs `update` again
  // and is said through `onChange`, since the state already shows it when `update` compares.
  const readPower = (again: () => void) => {
    if (powerCmd === undefined || reading) return;
    reading = true;
    execFile(powerCmd, ["-g", "batt"], { timeout: 5000 }, (err, stdout) => {
      reading = false;
      if (closed) return;
      const read = err ? undefined : parsePowerSource(String(stdout));
      if (read === power) return;
      power = read;
      again();
      onChange();
    });
  };

  return {
    state(): AwakeState {
      return {
        holding: child !== undefined,
        agents: child !== undefined ? agents : 0,
        mode: now.mode,
        unavailable: unavailable(),
        ...(now.mode === "off" ? { offBy: now.offBy } : {}),
        ...(now.mode === "adapter" && power === "battery" ? { onBattery: true as const } : {}),
      };
    },
    update(count: number): void {
      const before = JSON.stringify(this.state());
      agents = count;
      now = setting();
      if (now.mode === "adapter") readPower(() => this.update(agents));
      const flag = wanted(now.mode, count, power);
      if (child !== undefined && child.flag !== flag) stop();
      if (flag !== undefined && child === undefined && program !== undefined && !broken) begin(program, flag);
      if (JSON.stringify(this.state()) !== before) onChange();
    },
    /** End the mechanism now; a power read still running then changes nothing. */
    close(): void {
      closed = true;
      stop();
    },
  };
}
