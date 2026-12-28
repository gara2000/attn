import { beginRun } from "./daemons.js";

// When the run ends: no daemon of it may be left, and its directory (made in vitest.config.ts) is removed.
export default function setup() {
  return beginRun(process.env.SAMEBOARD_RUN_HOME!);
}
