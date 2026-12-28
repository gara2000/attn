// The throwaway SAMEBOARD_HOME that vitest.config.ts makes for the run. A test that sets its own home puts this back
// afterwards, never deletes the variable: deleting it would fall back to the developer's real ~/.sameboard (or ~/.switch).
export const RUN_HOME = process.env.SAMEBOARD_HOME!;
