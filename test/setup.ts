import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import type { Daemon } from "../src/daemon/index.js";
import { recordedDaemons, stopRecordedDaemons } from "./daemons.js";
import { RUN_HOME } from "./run-home.js";

const runDir = process.env.SWITCH_RUN_HOME!;

// Daemons that are processes: record-daemon.cjs records them in this worker's directory.
const records = join(runDir, "daemons", String(process.pid));
mkdirSync(records, { recursive: true });
process.env.SWITCH_TEST_DAEMONS = records;

// Daemons inside the test's process: every startDaemon a test calls is this one.
const inProcess: Daemon[] = [];
vi.mock("../src/daemon/index.js", async (original) => {
  const real = await original<typeof import("../src/daemon/index.js")>();
  const startDaemon: typeof real.startDaemon = async (...args) => {
    const started = await real.startDaemon(...args);
    if ("daemon" in started) inProcess.push(started.daemon);
    return started;
  };
  return { ...real, startDaemon };
});

// What was running before the test (started in a beforeAll) stays until the end of its file.
let before: { recorded: number[]; inProcess: number };
beforeEach(() => {
  before = { recorded: recordedDaemons(records), inProcess: inProcess.length };
});

async function stopDaemons(keep: typeof before): Promise<void> {
  const stopped = await Promise.allSettled(inProcess.splice(keep.inProcess).map((d) => d.stop()));
  await stopRecordedDaemons(runDir, records, keep.recorded);
  for (const s of stopped) if (s.status === "rejected") throw s.reason;
}

// Runs whatever the test did: passed, failed or timed out.
afterEach(() => stopDaemons(before));
afterAll(() => stopDaemons({ recorded: [], inProcess: 0 }));

// Whatever a test did to SWITCH_HOME, the next one starts on the run's throwaway directory.
afterEach(() => {
  process.env.SWITCH_HOME = RUN_HOME;
});
