import { defineConfig } from "vitest/config";
import { nodeTests } from "../../../vitest.config.js";

// Run by test/daemons.test.ts only: tests that leave a daemon behind on purpose, with the suite's own set-up.
export default defineConfig({ test: { ...nodeTests, include: ["test/fixtures/leaks/*.leak.ts"] } });
