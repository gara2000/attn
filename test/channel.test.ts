import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { CHANNEL_ARGS, isTransientError, compactLine, interruptLine, openChannel, readOutputLine, userLine, type Compaction, type Picture, type TurnResult, type TurnUsage } from "../src/daemon/channel.js";

let dir: string;
let logPath: string;
let logFd: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sameboard-channel-"));
  logPath = join(dir, "agent.log");
  logFd = openSync(logPath, "a");
});
afterEach(() => {
  closeSync(logFd);
  rmSync(dir, { recursive: true, force: true });
});

// A process seen from the daemon: what it reads, and what it writes.
function open(onInterrupted?: () => boolean) {
  const input = new PassThrough();
  const output = new PassThrough();
  const written: { text: string; uuid: string }[] = [];
  const raw: { type: string; uuid: string; message?: { content: { type: string }[] } }[] = [];
  let pending = "";
  input.on("data", (chunk: Buffer) => {
    pending += chunk.toString();
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      const m = JSON.parse(line) as { type: string; request_id: string; message: { content: { type: string; text: string }[] }; uuid: string };
      raw.push(m);
      if (m.type === "control_request") written.push({ text: "INTERRUPT", uuid: m.request_id });
      else written.push({ text: m.message.content[0]!.text, uuid: m.uuid });
    }
  });
  const results: TurnResult[] = [];
  const usages: TurnUsage[] = [];
  const channel = openChannel({ input, output }, logFd, (r) => results.push(r), onInterrupted, undefined, (u) => usages.push(u));
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const says = async (text: string) => {
    output.write(text);
    await tick();
  };
  const echo = (uuid: string) =>
    `${JSON.stringify({ type: "user", message: { role: "user", content: [] }, uuid, isReplay: true })}\n`;
  return { input, channel, written, raw, results, usages, says, echo, tick };
}

describe("channel", () => {
  it("starts claude on stream-json in both directions, with its input echoed", () => {
    expect(CHANNEL_ARGS).toEqual([
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--replay-user-messages",
    ]);
  });

  it("builds a user message as one line, whatever the text holds", () => {
    const line = userLine('two\nlines and a "quote"', "u-1");
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: 'two\nlines and a "quote"' }] },
      uuid: "u-1",
    });
  });

  it("builds a message of parts with no picture byte for byte as its text alone", () => {
    expect(userLine(["one", "\n\n", "two"], "u-1")).toBe(userLine("one\n\ntwo", "u-1"));
    expect(userLine("plain", "u-1")).toBe(`${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "plain" }] }, uuid: "u-1" })}\n`);
  });

  it("puts each picture as an image block after the text before it, in order, its bytes in base64", () => {
    const png: Picture = { kind: "image/png", data: Buffer.from("png bytes") };
    const gif: Picture = { kind: "image/gif", data: Buffer.from("gif bytes") };
    const line = userLine(["first", png, gif, "second", "\nmore", png], "u-2");
    expect(line.slice(0, -1)).not.toContain("\n");
    const image = (p: Picture) => ({ type: "image", source: { type: "base64", media_type: p.kind, data: Buffer.from(p.data).toString("base64") } });
    expect(JSON.parse(line)).toEqual({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "first" }, image(png), image(gif), { type: "text", text: "second\nmore" }, image(png)] },
      uuid: "u-2",
    });
  });

  it("sends and cuts in with pictures, the echo matched by uuid as for text", async () => {
    const { channel, raw, echo, says, tick } = open();
    const taken: string[] = [];
    const png: Picture = { kind: "image/png", data: Buffer.from("x") };
    channel.send(["look", png], () => taken.push("sent"));
    channel.cutIn([{ text: ["urgent", png], taken: () => taken.push("cut") }]);
    await tick();
    const lines = raw.filter((m) => m.type === "user");
    expect(lines.map((m) => m.message!.content.map((b) => b.type))).toEqual([["text", "image"], ["text", "image"]]);
    await says(echo(lines[0]!.uuid) + echo(lines[1]!.uuid));
    expect(taken).toEqual(["sent", "cut"]);
  });

  it("reads an echo, a result and a result with an error, and nothing else", () => {
    expect(readOutputLine('{"type":"user","isReplay":true,"uuid":"u-1","message":{}}')).toEqual({ kind: "echo", uuid: "u-1" });
    // A tool result is a user line too, but not the echo of an input line.
    expect(readOutputLine('{"type":"user","uuid":"u-2","message":{}}')).toBeUndefined();
    expect(readOutputLine('{"type":"result","subtype":"success","is_error":false,"result":"done"}')).toEqual({ kind: "result" });
    expect(readOutputLine('{"type":"result","is_error":true,"result":"There is an issue\\n with the model."}')).toEqual({
      kind: "result",
      error: "There is an issue with the model.",
    });
    expect(readOutputLine('{"type":"result","is_error":true,"result":"  "}')).toEqual({ kind: "result" });
    expect(readOutputLine('{"type":"assistant","message":{}}')).toBeUndefined();
    expect(readOutputLine("not json")).toBeUndefined();
    expect(readOutputLine("12")).toBeUndefined();
  });

  it("reads the size of the conversation from a reply of the main thread, not a sub-agent's or a synthetic one", () => {
    const reply = (parent: string | null, model: string, usage: object | undefined) =>
      JSON.stringify({ type: "assistant", parent_tool_use_id: parent, message: { model, content: [], ...(usage && { usage }) } });
    const usage = { input_tokens: 3, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 1_500, output_tokens: 200 };
    expect(readOutputLine(reply(null, "claude-opus-5-5", usage))).toEqual({ kind: "size", tokens: 41_503 });
    expect(readOutputLine(reply("toolu_1", "claude-opus-5-5", usage))).toBeUndefined();
    expect(readOutputLine(reply(null, "<synthetic>", { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }))).toBeUndefined();
    expect(readOutputLine(reply(null, "claude-opus-5-5", undefined))).toBeUndefined();
    expect(readOutputLine(reply(null, "claude-opus-5-5", { input_tokens: "3" }))).toBeUndefined();
    // A line with no parent_tool_use_id at all is not known to be the main thread's.
    expect(readOutputLine(JSON.stringify({ type: "assistant", message: { model: "m", usage } }))).toBeUndefined();
  });

  it("reads the limits of the subscription from a rate_limit_event line, each alone, and nothing from one without any", () => {
    // A line of task 216's own log, its ids left out.
    const line =
      '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1797042600,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"out_of_credits","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.36,"resetsAt":1797042600,"status":"allowed"},"seven_day":{"utilization":0.08,"resetsAt":1797530400,"status":"allowed"},"seven_day_overage_included":{"utilization":0.07,"resetsAt":1797530400,"status":"allowed"}}},"uuid":"u","session_id":"s"}';
    expect(readOutputLine(line)).toEqual({
      kind: "limits",
      limits: [
        { key: "five_hour", used: 0.36, resetsAt: 1797042600, status: "allowed" },
        { key: "seven_day", used: 0.08, resetsAt: 1797530400, status: "allowed" },
        { key: "seven_day_overage_included", used: 0.07, resetsAt: 1797530400, status: "allowed" },
      ],
    });
    const event = (unifiedWindows: unknown) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: { unifiedWindows } });
    // One that cannot be read is left out, the others kept.
    expect(readOutputLine(event({ five_hour: { utilization: "0.3", resetsAt: 1 }, seven_day: { utilization: 1.2, resetsAt: 1797530400 }, other: null, late: { utilization: 0.1 } }))).toEqual({
      kind: "limits",
      limits: [{ key: "seven_day", used: 1.2, resetsAt: 1797530400, status: "" }],
    });
    expect(readOutputLine(event({}))).toBeUndefined();
    expect(readOutputLine(event(undefined))).toBeUndefined();
    expect(readOutputLine('{"type":"rate_limit_event"}')).toBeUndefined();
    expect(readOutputLine('{"type":"rate_limit_event","rate_limit_info":null}')).toBeUndefined();
  });

  it("gives the limits at each line that has them, after the result too, and none once released", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const seen: number[] = [];
    const channel = openChannel({ input, output }, logFd, () => undefined, undefined, (limits) => seen.push(...limits.map((l) => l.used)));
    const event = (used: number) =>
      JSON.stringify({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: used, resetsAt: 1797042600, status: "allowed" } } } }) + "\n";
    const says = async (text: string) => {
      output.write(text);
      await new Promise((r) => setTimeout(r, 5));
    };
    await says(event(0.1) + event(0.2));
    await says('{"type":"result","subtype":"success","is_error":false,"result":"done"}\n' + event(0.3));
    expect(seen).toEqual([0.1, 0.2, 0.3]);
    channel.release();
    await says(event(0.4));
    expect(seen).toEqual([0.1, 0.2, 0.3]);
  });

  it("keeps the size at the last reply of the main thread, even read after the result", async () => {
    const { channel, says } = open();
    const reply = (parent: string | null, model: string, tokens: number) =>
      JSON.stringify({ type: "assistant", parent_tool_use_id: parent, message: { model, usage: { input_tokens: tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) + "\n";
    expect(channel.size()).toBeUndefined();
    await says(reply(null, "m", 50_000) + reply(null, "m", 61_000) + reply("toolu_1", "m", 27_000) + reply(null, "<synthetic>", 0));
    expect(channel.size()).toBe(61_000);
    await says('{"type":"result","subtype":"success","is_error":false,"result":"done"}\n' + reply(null, "m", 62_000));
    expect(channel.size()).toBe(62_000);
  });

  it("writes each message as a line and reports it taken when its own echo arrives", async () => {
    const { channel, written, says, echo, tick } = open();
    const taken: string[] = [];
    expect(channel.send("the prompt")).toBe(true);
    expect(channel.send("first", () => taken.push("first"))).toBe(true);
    expect(channel.send("second", () => taken.push("second"))).toBe(true);
    await tick();
    expect(written.map((w) => w.text)).toEqual(["the prompt", "first", "second"]);
    expect(new Set(written.map((w) => w.uuid)).size).toBe(3);
    await says(echo("someone-else"));
    expect(taken).toEqual([]);
    await says(echo(written[2]!.uuid));
    expect(taken).toEqual(["second"]);
    await says(echo(written[1]!.uuid) + echo(written[1]!.uuid));
    expect(taken).toEqual(["second", "first"]); // once, even echoed twice
  });

  it("puts a line together across chunks", async () => {
    const { channel, written, says, echo, tick } = open();
    let taken = 0;
    channel.send("x", () => taken++);
    await tick();
    const line = echo(written[0]!.uuid);
    await says(line.slice(0, 20));
    expect(taken).toBe(0);
    await says(line.slice(20));
    expect(taken).toBe(1);
  });

  it("ends the turn at the result line: says how many lines were not taken, closes the input, ignores later echoes", async () => {
    const { input, channel, written, results, says, echo, tick } = open();
    const taken: string[] = [];
    channel.send("the prompt", () => taken.push("prompt"));
    channel.send("late", () => taken.push("late"));
    await tick();
    await says(echo(written[0]!.uuid));
    await says('{"type":"result","is_error":false,"result":"done"}\n');
    expect(results).toEqual([{ pending: 1 }]);
    expect(input.writableEnded).toBe(true);
    await says(echo(written[1]!.uuid) + '{"type":"result","is_error":true,"result":"second"}\n');
    expect(taken).toEqual(["prompt"]);
    expect(results).toHaveLength(1);
    expect(channel.send("too late")).toBe(false);
    expect(written).toHaveLength(2);
  });

  const CANCELLED = '{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["x"]}\n';
  const DONE = '{"type":"result","subtype":"success","is_error":false,"result":"done"}\n';
  const ack = (id: string) => `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response: {} } })}\n`;

  it("builds an interrupt, and reads its acknowledgement and the result it ends the turn with", () => {
    expect(JSON.parse(interruptLine("i-1"))).toEqual({ type: "control_request", request_id: "i-1", request: { subtype: "interrupt" } });
    expect(readOutputLine(ack("i-1"))).toEqual({ kind: "acknowledged", requestId: "i-1" });
    expect(readOutputLine('{"type":"control_response","response":{"subtype":"error","request_id":"i-1"}}')).toBeUndefined();
    expect(readOutputLine('{"type":"control_response"}')).toBeUndefined();
    expect(readOutputLine(CANCELLED)).toEqual({ kind: "result", cancelled: true });
  });

  it("cuts in: the interrupt, then the lines behind it; its own result does not end the run, the next one does", async () => {
    let interrupted = 0;
    const { input, channel, written, results, says, echo, tick } = open(() => (interrupted++, true));
    const taken: string[] = [];
    channel.send("plain", () => taken.push("plain"));
    expect(channel.cutIn([{ text: "one", taken: () => taken.push("one") }])).toBe(true);
    // In flight: no second interrupt.
    expect(channel.cutIn([{ text: "two", taken: () => taken.push("two") }])).toBe(true);
    await tick();
    expect(written.map((w) => w.text)).toEqual(["plain", "INTERRUPT", "one", "two"]);
    await says(ack(written[1]!.uuid) + CANCELLED);
    expect(interrupted).toBe(1);
    expect(results).toEqual([]);
    expect(input.writableEnded).toBe(false);
    await says(echo(written[0]!.uuid) + echo(written[2]!.uuid) + echo(written[3]!.uuid));
    expect(taken).toEqual(["plain", "one", "two"]);
    // Landed: the next one interrupts again.
    channel.cutIn([{ text: "three" }]);
    await tick();
    expect(written.slice(4).map((w) => w.text)).toEqual(["INTERRUPT", "three"]);
    await says(ack(written[4]!.uuid) + CANCELLED + echo(written[5]!.uuid) + DONE);
    expect(interrupted).toBe(2);
    expect(results).toEqual([{ pending: 0 }]);
    expect(channel.cutIn([{ text: "late" }])).toBe(false);
  });

  it("passes over the result line of a task notification that was no turn, and no other", () => {
    const orphans = { type: "result", subtype: "success", is_error: false, num_turns: 0, result: "", origin: { kind: "task-notification" } };
    expect(readOutputLine(JSON.stringify(orphans))).toBeUndefined();
    for (const other of [{ num_turns: 1 }, { origin: undefined }, { origin: null }, { origin: { kind: "user" } }]) {
      expect(readOutputLine(JSON.stringify({ ...orphans, ...other }))).toEqual({ kind: "result" });
    }
    expect(readOutputLine(JSON.stringify({ ...orphans, is_error: true, result: "no model" }))).toEqual({ kind: "result", error: "no model" });
  });

  it("ends the run at a result that is not of its own interrupt", async () => {
    // The turn ended by itself as the interrupt was written, acknowledged or not.
    for (const acknowledged of [false, true]) {
      const { channel, written, results, says, tick } = open(() => {
        throw new Error("not interrupted");
      });
      channel.cutIn([{ text: "one" }]);
      await tick();
      await says((acknowledged ? ack(written[0]!.uuid) : ack("another")) + DONE);
      expect(results).toEqual([{ pending: 1 }]);
    }
    // A cancelled result without an interrupt of ours acknowledged.
    const { results, says } = open(() => true);
    await says(CANCELLED);
    expect(results).toEqual([{ pending: 0 }]);
  });

  it("ends the run at its own interrupt when the caller says so", async () => {
    const { input, channel, written, results, says, tick } = open(() => false);
    channel.cutIn([{ text: "one" }]);
    await tick();
    await says(ack(written[0]!.uuid) + CANCELLED);
    expect(results).toEqual([{ pending: 1 }]);
    expect(input.writableEnded).toBe(true);
  });

  it("carries the error of a result marked as one", async () => {
    const { results, says } = open();
    await says('{"type":"result","is_error":true,"result":"no such model"}\n');
    expect(results).toEqual([{ error: "no such model", pending: 0 }]);
  });

  it("copies every byte of output to the log, unchanged, lines it does not understand included", async () => {
    const { says } = open();
    const out = 'plain text\n{"type":"assistant","message":{}}\n\n{"type":"result","is_error":false}\nafter the result, no newline';
    await says(out.slice(0, 30));
    await says(out.slice(30));
    expect(readFileSync(logPath, "utf8")).toBe(out);
  });

  it("writes and reads nothing once released", async () => {
    const { channel, results, says } = open();
    channel.release();
    expect(channel.send("x")).toBe(false);
    await says('{"type":"result","is_error":false}\n').catch(() => undefined);
    expect(results).toEqual([]);
    expect(readFileSync(logPath, "utf8")).toBe("");
  });

  // A compaction as Claude Code 2.1.332 writes it (doc `Plan` of #224): what the channel reads of its lines.
  const boundary = (pre: number, post: number) =>
    JSON.stringify({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: pre, post_tokens: post } });
  const compactResult = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 0, result: "", local_command: "compact" });
  const synthetic = (text: string) =>
    JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { model: "<synthetic>", content: [{ type: "text", text }], usage: { input_tokens: 0 } } });

  it("builds the compaction's line, and reads its boundary, its result and a synthetic reply's text", () => {
    expect(JSON.parse(compactLine("Keep A.", "u-1"))).toEqual({ type: "user", message: { role: "user", content: [{ type: "text", text: "/compact Keep A." }] }, uuid: "u-1" });
    expect(readOutputLine(boundary(62_000, 9_000))).toEqual({ kind: "compacted", pre: 62_000, post: 9_000 });
    expect(readOutputLine(compactResult)).toEqual({ kind: "compactEnd" });
    expect(readOutputLine(JSON.stringify({ type: "result", is_error: true, result: "Prompt too long", num_turns: 0, local_command: "compact" }))).toEqual({
      kind: "compactEnd",
      error: "Prompt too long",
    });
    expect(readOutputLine(synthetic("Error: No messages to compact"))).toEqual({ kind: "synthetic", text: "Error: No messages to compact" });
    expect(readOutputLine(JSON.stringify({ type: "system", subtype: "status", status: "compacting" }))).toBeUndefined();
  });

  it("compacts first: holds what is sent until the compaction's result, which does not end the turn, then writes it in order", async () => {
    const { channel, written, results, says, echo } = open();
    const outcomes: Compaction[] = [];
    expect(channel.compact("Keep A.", (o) => outcomes.push(o) && void channel.send("the wake"))).toBe(true);
    expect(channel.send("a message")).toBe(true);
    expect(channel.compact("again", () => undefined)).toBe(false); // one at a time
    await says("");
    expect(written.map((w) => w.text)).toEqual(["/compact Keep A."]);
    await says(`${JSON.stringify({ type: "system", subtype: "status", status: "compacting" })}\n${boundary(62_000, 9_000)}\n${echo(written[0]!.uuid)}${compactResult}\n`);
    expect(outcomes).toEqual([{ pre: 62_000, post: 9_000 }]);
    expect(results).toEqual([]);
    expect(written.map((w) => w.text)).toEqual(["/compact Keep A.", "the wake", "a message"]);
    // The turn's own result ends it, nothing pending: the compaction's line is not waited for.
    await says(echo(written[1]!.uuid) + echo(written[2]!.uuid) + '{"type":"result","subtype":"success","is_error":false,"result":"done"}\n');
    expect(results).toEqual([{ pending: 0 }]);
  });

  it("says why a compaction failed: the synthetic reply's text, with no boundary before its result", async () => {
    const { channel, says } = open();
    const outcomes: Compaction[] = [];
    channel.compact("Keep A.", (o) => void outcomes.push(o));
    await says(`${synthetic("Error: No messages to compact")}\n${compactResult}\n`);
    expect(outcomes).toEqual([{ error: "Error: No messages to compact" }]);
    // A compaction Claude Code does of itself, not asked for, is passed over.
    await says(`${boundary(90_000, 20_000)}\n${compactResult}\n`);
    expect(outcomes).toHaveLength(1);
  });

  it("holds a cut-in during a compaction, and writes the interrupt after it", async () => {
    const { channel, written, says } = open();
    channel.compact("Keep A.", () => void channel.send("the wake"));
    expect(channel.cutIn([{ text: "urgent" }])).toBe(true);
    await says("");
    expect(written.map((w) => w.text)).toEqual(["/compact Keep A."]);
    await says(`${boundary(1, 1)}\n${compactResult}\n`);
    expect(written.map((w) => w.text)).toEqual(["/compact Keep A.", "the wake", "INTERRUPT", "urgent"]);
  });

  it("opens on a process that could not be started, and sends nothing", () => {
    const channel = openChannel({ input: null, output: null }, logFd, () => undefined);
    expect(channel.send("x")).toBe(false);
    channel.release();
  });

  // A result line as Claude Code 2.1.332 writes it (doc `Facts` of cost-tracking#119, section 2): the session's
  // cumulative `modelUsage` per model, the turn's own `num_turns` and `duration_ms`.
  const HAIKU = { inputTokens: 12, outputTokens: 800, cacheReadInputTokens: 40_000, cacheCreationInputTokens: 9_000, costUSD: 0.0213, costBasis: "list", contextWindow: 200_000 };
  const FABLE = { inputTokens: 3, outputTokens: 5_000, cacheReadInputTokens: 1_100_000, cacheCreationInputTokens: 60_000, costUSD: 4.5 };
  const resultWith = (extra: object) =>
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 4.5213, usage: { input_tokens: 1 }, ...extra });

  it("reads from a result line the session's figures per model, and the turn's count of turns and duration", () => {
    expect(readOutputLine(resultWith({ num_turns: 7, duration_ms: 61_000, modelUsage: { "claude-haiku-4-5": HAIKU, "claude-fable-5-2": FABLE } }))).toEqual({
      kind: "result",
      usage: {
        models: [
          { model: "claude-haiku-4-5", input: 12, output: 800, cacheRead: 40_000, cacheWrite: 9_000, costUsd: 0.0213 },
          { model: "claude-fable-5-2", input: 3, output: 5_000, cacheRead: 1_100_000, cacheWrite: 60_000, costUsd: 4.5 },
        ],
        turns: 7,
        durationMs: 61_000,
      },
    });
    // Without them it is read as before; a model with a figure missing or not a number is left out.
    expect(readOutputLine(resultWith({ num_turns: 1 }))).toEqual({ kind: "result" });
    expect(readOutputLine(resultWith({ modelUsage: {} }))).toEqual({ kind: "result" });
    expect(readOutputLine(resultWith({ modelUsage: { a: { ...HAIKU, costUSD: "1" }, b: null, c: { ...HAIKU, outputTokens: -1 } } }))).toEqual({ kind: "result" });
    expect(readOutputLine(resultWith({ modelUsage: { a: { ...HAIKU, costUSD: undefined }, b: HAIKU } }))).toEqual({
      kind: "result",
      usage: { models: [{ model: "b", input: 12, output: 800, cacheRead: 40_000, cacheWrite: 9_000, costUsd: 0.0213 }] },
    });
  });

  it("reads the figures of an error result and an interrupted one, even with no turn; never of the compaction's or the killed commands' line", () => {
    const models = [{ model: "m", input: 12, output: 800, cacheRead: 40_000, cacheWrite: 9_000, costUsd: 0.0213 }];
    expect(readOutputLine(resultWith({ is_error: true, result: "API Error: 500", num_turns: 0, modelUsage: { m: HAIKU } }))).toEqual({
      kind: "result",
      error: "API Error: 500",
      usage: { models, turns: 0 },
    });
    expect(readOutputLine(resultWith({ subtype: "error_during_execution", num_turns: 2, modelUsage: { m: HAIKU } }))).toEqual({
      kind: "result",
      cancelled: true,
      usage: { models, turns: 2 },
    });
    expect(readOutputLine(resultWith({ num_turns: 0, local_command: "compact", modelUsage: { m: HAIKU } }))).toEqual({ kind: "compactEnd" });
    expect(readOutputLine(resultWith({ num_turns: 0, origin: { kind: "task-notification" }, modelUsage: { m: HAIKU } }))).toBeUndefined();
  });

  it("hands up what each result line of a turn consumed, the turn's end and a later turn's alike", async () => {
    const { channel, results, usages, says } = open();
    channel.send("go");
    await says(`${resultWith({ num_turns: 1, modelUsage: { m: HAIKU } })}\n`);
    // A turn Claude Code starts by itself after the first: the turn is over for the channel, its spend is not.
    await says(`${resultWith({ num_turns: 1, modelUsage: { m: { ...HAIKU, outputTokens: 900 } } })}\n${resultWith({ num_turns: 1 })}\n`);
    expect(results).toHaveLength(1);
    expect(usages.map((u) => u.models[0]!.output)).toEqual([800, 900]);
    channel.release();
  });
});

// The end of a run on a limit of the subscription, read from the real lines (test/fixtures/limit/; task 277).
describe("a run that ends on a limit of the subscription", () => {
  const real = readFileSync(join(import.meta.dirname, "fixtures", "limit", "five-hour.jsonl"), "utf8").split("\n").filter((l) => l !== "");

  it("reads the limit and its reset time from the synthetic reply, and marks the result line", () => {
    expect(real).toHaveLength(3);
    expect(readOutputLine(real[0]!)).toMatchObject({ kind: "limits", rejected: { key: "five_hour", resetsAt: 1797397200 } });
    expect(readOutputLine(real[1]!)).toEqual({ kind: "limitReached", limit: { key: "five_hour", resetsAt: 1797397200 } });
    const result = readOutputLine(real[2]!);
    expect(result).toMatchObject({ kind: "result", limit: {}, error: "You've hit your 5-hour limit · resets 6am (Europe/Paris) · out of usage credits" });
    expect(result?.kind === "result" && result.usage?.models[0]?.model).toBe("claude-opus-5-5");
  });

  it("ends the turn with the limit the lines before the result gave", async () => {
    const { results, says } = open();
    for (const line of real) await says(`${line}\n`);
    expect(results).toEqual([
      { error: "You've hit your 5-hour limit · resets 6am (Europe/Paris) · out of usage credits", pending: 0, limit: { key: "five_hour", resetsAt: 1797397200 } },
    ]);
  });

  it("takes the rejected rate_limit_event's when there is no synthetic reply, and nothing when neither came", async () => {
    const one = open();
    await one.says(`${real[0]}\n${real[2]}\n`);
    expect(one.results[0]?.limit).toEqual({ key: "five_hour", resetsAt: 1797397200 });
    const two = open();
    await two.says(`${real[2]}\n`);
    expect(two.results[0]?.limit).toEqual({});
  });

  it("leaves out what cannot be read: a reset time that is no number, a limit that is no name", () => {
    const line = JSON.parse(real[1]!) as { api_error_params: { rate_limit_info: Record<string, unknown> } };
    line.api_error_params.rate_limit_info = { resetsAt: "soon", rateLimitType: "" };
    expect(readOutputLine(JSON.stringify(line))).toEqual({ kind: "limitReached", limit: {} });
  });

  it("marks no other error ending", async () => {
    const { results, says } = open();
    await says(`${JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 529, api_error: "overloaded", result: "Overloaded" })}\n`);
    expect(results).toEqual([{ error: "Overloaded", pending: 0 }]);
  });
});

describe("isTransientError (task 435)", () => {
  it.each([
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    "API Error: request failed: read ECONNRESET",
    "API Error: connect ETIMEDOUT 1.2.3.4:443",
  ])("is a network error: %s", (text) => expect(isTransientError(text)).toBe(true));
  it.each([
    "OAuth token has expired. Please run /login",
    "There's an issue with the selected model (nope).",
    "exit code 1",
    "Bash failed: connect ECONNREFUSED 127.0.0.1:5432",
    "getaddrinfo ENOTFOUND registry.npmjs.org",
  ])("is not: %s", (text) => expect(isTransientError(text)).toBe(false));
});
