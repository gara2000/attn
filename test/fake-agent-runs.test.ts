import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { expect, it } from "vitest";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");

// The fake agent's FAKE_AGENT_RUNS entry is chosen by its start's place in the record. Agents started
// at the same moment (two tasks claimed in one poll) must each get a place of their own.
it("gives agents started at the same moment each a run of its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sameboard-fake-runs-"));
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

/** Runs the fake agent on one prompt, sends `message` once its first action shows, and gives its output's lines. */
async function oneTurn(env: Record<string, string>, message?: string): Promise<string[]> {
  const child = spawn(process.execPath, [FAKE_AGENT], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  const userLine = (text: string, uuid: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, uuid }) + "\n";
  let out = "";
  let sent = false;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    out += chunk;
    if (message !== undefined && !sent && out.includes('"tool_use"')) {
      sent = true;
      child.stdin.write(userLine(message, "u2"));
    }
    if (out.includes('"type":"result"')) child.stdin.end();
  });
  child.stdin.write(userLine("Look around.", "u1"));
  await new Promise((resolve) => child.on("exit", resolve));
  return out.split("\n").filter((l) => l !== "");
}

it("with activity, writes a run start, text, tool calls and a failed result through its turn, and answers a line taken mid-turn", async () => {
  const lines = await oneTurn({ FAKE_AGENT_ACTIVITY: "1", FAKE_AGENT_SLEEP_MS: "600" }, "Mind the tests.");
  const parsed = lines.flatMap((l) => (l.startsWith("{") ? [JSON.parse(l) as Record<string, any>] : []));
  expect(parsed[0]).toMatchObject({ type: "system", subtype: "init", model: "fake-model" });
  const kinds = parsed.flatMap((o) =>
    o.type === "assistant" || o.type === "user"
      ? (o.message.content as Record<string, any>[]).map((p) => (p.type === "tool_result" ? (p.is_error ? "failed result" : "result") : p.type === "text" ? `${o.type} text` : p.type))
      : [o.type],
  );
  expect(kinds).toEqual([
    "system",
    "user text", // the prompt's echo
    "assistant text",
    "tool_use",
    "result",
    "user text", // the message's echo, taken when the first action ended
    "assistant text", // its answer
    "assistant text",
    "tool_use",
    "failed result",
    "assistant text",
    "tool_use",
    "result",
    "result",
  ]);
  const echo = parsed.findIndex((o) => o.isReplay === true && o.uuid === "u2");
  expect(parsed[echo + 1]?.message.content[0].text).toBe("Got your message: Mind the tests.");
  // What the daemon reads for sizes passes over them: no usage on any.
  expect(parsed.filter((o) => o.type === "assistant").every((o) => o.message.usage === undefined)).toBe(true);
}, 15_000);

it("without activity, writes what it wrote before: the echo, its output line and the result", async () => {
  const lines = await oneTurn({});
  expect(lines.map((l) => (l.startsWith("{") ? (JSON.parse(l) as { type: string }).type : l))).toEqual(["user", "fake agent output (run 1)", "result"]);
}, 15_000);
