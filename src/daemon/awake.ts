import { spawn, type ChildProcess } from "node:child_process";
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

/** The caffeinate flag a mode holds with, or undefined when it holds nothing with that many agents working. */
function wanted(mode: KeepAwakeMode, agents: number): "-i" | "-s" | undefined {
  switch (mode) {
    case "agents":
      return agents > 0 ? "-i" : undefined;
    case "adapter":
      return "-s";
    case "always":
      return "-i";
    case "off":
      return undefined;
  }
}

/**
 * Keeps the Mac awake as `setting` says: while `update` is last given a number above 0
 * (`agents`), or for the daemon's whole life (`adapter`, `always`). `setting` is read at each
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

  return {
    state(): AwakeState {
      return {
        holding: child !== undefined,
        agents: child !== undefined ? agents : 0,
        mode: now.mode,
        unavailable: unavailable(),
        ...(now.mode === "off" ? { offBy: now.offBy } : {}),
      };
    },
    update(count: number): void {
      const before = JSON.stringify(this.state());
      agents = count;
      now = setting();
      const flag = wanted(now.mode, count);
      if (child !== undefined && child.flag !== flag) stop();
      if (flag !== undefined && child === undefined && program !== undefined && !broken) begin(program, flag);
      if (JSON.stringify(this.state()) !== before) onChange();
    },
    /** End the mechanism now. */
    close: stop,
  };
}
