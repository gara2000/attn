#!/usr/bin/env node
// The program `sameboard` runs. It checks the Node version before loading anything that needs
// Node 24 (the store uses `node:sqlite`), so an older Node says what to do, not a stack trace.
import { nodeProblem } from "./node-check.js";

const problem = nodeProblem(process.versions.node);
if (problem !== undefined) {
  process.stderr.write(`${problem}\n`);
  process.exit(1);
}
await import("./cli.js");
