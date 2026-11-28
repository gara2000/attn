import { rmSync } from "node:fs";
import type { TestProject } from "vitest/node";

// Removes the run's throwaway SWITCH_HOME (made in vitest.config.ts) when the run ends.
export default function setup(project: TestProject) {
  const home = project.config.env.SWITCH_HOME;
  return () => rmSync(home, { recursive: true, force: true });
}
