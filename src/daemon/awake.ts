import { spawn, type ChildProcess } from "node:child_process";
import { env } from "../core/env.js";

/** What `attn status` and the Status screen say about keeping the Mac awake. */
export interface AwakeState {
  /** Whether the daemon is keeping the Mac from idle sleep right now. */
  holding: boolean;
  /** For how many agents, while holding. */
  agents: number;
  /** Why it never holds, when it cannot or may not: "off" (ATTN_KEEP_AWAKE=off) or "unavailable". */
  unavailable?: "off" | "unavailable";
}

// The program and its arguments up to the daemon's pid. `caffeinate -i -w <pid>` prevents idle
// system sleep (never the display's) and exits by itself when the pid is gone, so nothing
// outlives the daemon, however it ends. ATTN_KEEP_AWAKE_CMD replaces it in tests.
function mechanism(): { program: string; args: string[] } | "off" | undefined {
  if (env("KEEP_AWAKE") === "off") return "off";
  const custom = env("KEEP_AWAKE_CMD");
  if (custom) return { program: custom, args: [] };
  if (process.platform === "darwin") return { program: "caffeinate", args: ["-i", "-w"] };
  return undefined;
}

/**
 * Keeps the Mac awake while `update` is last given a number above 0. It never throws; a
 * mechanism that cannot start is said once through `say` and the state says unavailable.
 */
export function createKeepAwake(say: (message: string) => void, onChange: () => void) {
  const how = mechanism();
  let child: ChildProcess | undefined;
  let agents = 0;
  let broken = false;
  const unavailable = (): AwakeState["unavailable"] =>
    how === "off" ? "off" : how === undefined || broken ? "unavailable" : undefined;

  const stop = () => {
    const c = child;
    child = undefined;
    c?.kill("SIGTERM");
  };

  return {
    state(): AwakeState {
      return { holding: child !== undefined, agents: child !== undefined ? agents : 0, unavailable: unavailable() };
    },
    update(count: number): void {
      const before = JSON.stringify(this.state());
      agents = count;
      if (count === 0) stop();
      else if (child === undefined && how !== undefined && how !== "off" && !broken) {
        try {
          const c = spawn(how.program, [...how.args, String(process.pid)], { stdio: "ignore" });
          child = c;
          const gone = (why: string, fatal: boolean) => {
            if (child !== c) return;
            child = undefined;
            if (fatal && !broken) {
              broken = true;
              say(`Keep awake: ${how.program} failed — ${why}`);
            }
            onChange();
          };
          c.on("error", (err) => gone(err.message, true));
          c.on("exit", (code, signal) => gone(code !== null ? `exit code ${code}` : `killed by ${signal}`, code !== 0 && signal === null));
          c.unref();
        } catch (err) {
          broken = true;
          say(`Keep awake: ${how.program} failed — ${(err as Error).message}`);
        }
      }
      if (JSON.stringify(this.state()) !== before) onChange();
    },
    /** End the mechanism now. */
    close: stop,
  };
}
