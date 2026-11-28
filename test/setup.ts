import { afterEach } from "vitest";
import { RUN_HOME } from "./run-home.js";

// Whatever a test did to SWITCH_HOME, the next one starts on the run's throwaway directory.
afterEach(() => {
  process.env.SWITCH_HOME = RUN_HOME;
});
