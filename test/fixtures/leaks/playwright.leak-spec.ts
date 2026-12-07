import { test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startAttn, type Attn } from "../../../e2e/attn.js";

const LEAK = process.env.LEAK;
let daemon: Attn | undefined;

test.beforeAll(async () => {
  writeFileSync(process.env.LEAK_REPORT!, JSON.stringify({ runDir: process.env.ATTN_RUN_HOME }));
  const hang = `--require ${JSON.stringify(join(import.meta.dirname, "hang.cjs"))}`;
  daemon = await startAttn(LEAK === "never up" ? { NODE_OPTIONS: hang } : {});
  const pid = Number(/pid (\d+)/.exec(daemon.sw("status"))![1]);
  writeFileSync(process.env.LEAK_REPORT!, JSON.stringify({ runDir: process.env.ATTN_RUN_HOME, pid }));
});
test.afterAll(async () => {
  if (LEAK !== "pass") await daemon?.stop();
});

test("leaks", async () => {
  if (LEAK === "throw") throw new Error("x");
  if (LEAK === "interrupt") await new Promise((resolve) => setTimeout(resolve, 60_000));
});
