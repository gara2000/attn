import { beginRun, makeRunDir } from "../test/daemons.js";

// The stores of the run's daemons are made in this directory (switch.ts); the workers inherit the variable.
// When the run ends, no daemon of it may be left.
export default function setup() {
  return beginRun((process.env.SWITCH_RUN_HOME = makeRunDir()));
}
