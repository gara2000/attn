// Started by beginRun (daemons.ts), with the run's directory. Waits for the process that runs the tests to end, then
// stops the daemons of that run, if any, and removes its directory. After a run that ended normally it finds nothing.
import { rmSync } from "node:fs";
import { runProcesses, stopProcesses } from "./daemons.ts";

const runDir = process.argv[2];
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => {});

process.stdin.on("error", () => {});
process.stdin.on("close", async () => {
  // A worker of the run can outlive it for a moment and start one more daemon: look until nothing of the run is left.
  const deadline = Date.now() + 30_000;
  for (;;) {
    const left = runProcesses(runDir);
    await stopProcesses(left.filter((p) => p.daemon).map((p) => p.pid));
    if (left.length === 0 || Date.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  rmSync(runDir, { recursive: true, force: true });
  process.exit(0);
});
process.stdin.resume();
