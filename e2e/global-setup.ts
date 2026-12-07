import { beginRun, makeRunDir } from "../test/daemons.js";

// The stores of the run's daemons are made in this directory (attn.ts); the workers inherit the variable.
// When the run ends, no daemon of it may be left.
export default function setup() {
  // The old names of the variables (SWITCH_*) are still read when the new one is not set: none from the shell reaches a daemon.
  for (const name of Object.keys(process.env)) if (name.startsWith("SWITCH_")) delete process.env[name];
  return beginRun((process.env.ATTN_RUN_HOME = makeRunDir()));
}
