// The Node version sameboard needs. This file imports nothing, and the entry file (bin.ts)
// loads it before the CLI, which needs `node:sqlite` (Node 24).
export const MIN_NODE_MAJOR = 24;

/** What to say of a Node `version` (as `process.versions.node`) that is too old; undefined when it is enough. */
export function nodeProblem(version: string): string | undefined {
  const major = Number(version.split(".")[0]);
  if (major >= MIN_NODE_MAJOR) return undefined;
  const [maj, min] = version.split(".");
  return `sameboard needs Node ${MIN_NODE_MAJOR} or newer; this is Node ${maj}.${min}. On macOS: brew install node`;
}
