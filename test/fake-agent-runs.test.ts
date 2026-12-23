import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { expect, it } from "vitest";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");

// The fake agent's FAKE_AGENT_RUNS entry is chosen by its start's place in the record. Agents started
// at the same moment (two tasks claimed in one poll) must each get a place of their own.
it("gives agents started at the same moment each a run of its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "attn-fake-runs-"));
  const record = join(dir, "record.jsonl");
  try {
    const count = 8;
    const children = Array.from({ length: count }, () =>
      spawn(process.execPath, [FAKE_AGENT], { env: { ...process.env, FAKE_AGENT_RECORD: record, FAKE_AGENT_RUNS: "[]" }, stdio: ["pipe", "ignore", "ignore"] }),
    );
    const deadline = Date.now() + 15_000;
    const starts = () =>
      readFileSync(record, "utf8")
        .split("\n")
        .filter((l) => l.includes('"event":"start"'))
        .map((l) => (JSON.parse(l) as { run: number }).run);
    while (Date.now() < deadline) {
      try {
        if (starts().length === count) break;
      } catch {
        // Not written yet.
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    const runs = starts().sort((a, b) => a - b);
    for (const c of children) c.kill();
    expect(runs).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
