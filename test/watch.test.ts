import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activityPositionText,
  createRenderer,
  formatBlock,
  isRunStart,
  parseActivityPosition,
  readActivity,
  type ActivityPosition,
  type Block,
} from "../src/core/watch.js";

// Lines in the shape Claude Code writes them (trimmed of the fields the view never uses).
const INIT = `{"type":"system","subtype":"init","cwd":"/work","session_id":"s1","tools":["Bash"],"model":"claude-sonnet-5-5","permissionMode":"bypassPermissions"}`;
const THINKING = `{"type":"assistant","message":{"model":"claude-sonnet-5-5","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"abc"}]},"session_id":"s1"}`;
const TEXT = `{"type":"assistant","message":{"model":"claude-sonnet-5-5","role":"assistant","content":[{"type":"text","text":"Small, clear change.\\nImplementing directly."}],"usage":{"input_tokens":2,"output_tokens":45}},"session_id":"s1"}`;
const BASH = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"npm run build 2>&1 | tail -3","description":"Build"}}]},"session_id":"s1"}`;
const READ = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_2","name":"Read","input":{"file_path":"/work/src/cli.ts","limit":50}}]}}`;
const ASK = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_3","name":"mcp__sameboard__ask","input":{"question":"Approve the plan?"}}]}}`;
const DOC = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_4","name":"mcp__sameboard__doc_write","input":{"title":"Plan","body":"long body"}}]}}`;
const OK_RESULT = `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_2","content":"file contents"}]}}`;
const FAILED = `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"<tool_use_error>Blocked: sleep 60</tool_use_error>\\nl2\\nl3\\nl4\\nl5\\nl6\\nl7","is_error":true,"tool_use_id":"toolu_1"}]}}`;
const SUCCESS = `{"type":"result","subtype":"success","is_error":false,"duration_ms":152580,"num_turns":13,"result":"All done.","total_cost_usd":0.6219116,"usage":{"input_tokens":22}}`;
const ERROR = `{"type":"result","subtype":"error_during_execution","is_error":true,"duration_ms":0,"total_cost_usd":0}`;
// Claude Code acknowledging the daemon's interrupt, and the result of the turn it cancels.
const ACK = `{"type":"control_response","response":{"subtype":"success","request_id":"r1","response":{"still_queued":[]}}}`;
const INTERRUPTED = `{"type":"result","subtype":"error_during_execution","is_error":true,"duration_ms":12400,"total_cost_usd":0.1,"terminal_reason":"aborted_tools"}`;
const NOISE = [
  `{"type":"system","subtype":"thinking_tokens","estimated_tokens":50}`,
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}`,
  `{"type":"tool_progress","tool_use_id":"x","elapsed_time_seconds":30}`,
  `{"type":"system","subtype":"task_started","task_id":"b"}`,
  `{"type":"stream_event","event":{}}`,
];

function render(...lines: string[]) {
  const r = createRenderer();
  return lines.flatMap((l) => r.render(l));
}

describe("renderer", () => {
  it("shows where a run starts, with its model", () => {
    expect(render(INIT)).toEqual([{ kind: "run-start", text: "Run started on claude-sonnet-5-5" }]);
    expect(isRunStart(INIT)).toBe(true);
    expect(isRunStart(TEXT)).toBe(false);
  });

  it("shows the agent's text in full and leaves thinking out", () => {
    expect(render(THINKING, TEXT)).toEqual([{ kind: "text", text: "Small, clear change.\nImplementing directly." }]);
  });

  it("shows each action as one line with the part a person recognises", () => {
    expect(render(BASH, READ, ASK, DOC).map((b) => b.text)).toEqual([
      "Bash npm run build 2>&1 | tail -3",
      "Read /work/src/cli.ts",
      "ask Approve the plan?",
      "doc_write Plan",
    ]);
  });

  it("names sameboard's tools without their prefix, the old mcp__attn__ and mcp__switch__ ones of logs from before the renames too", () => {
    const attn = ASK.replace("mcp__sameboard__ask", "mcp__attn__ask");
    const old = ASK.replace("mcp__sameboard__ask", "mcp__switch__ask");
    expect(render(ASK, attn, old).map((b) => [b.tool, b.text])).toEqual([
      ["ask", "ask Approve the plan?"],
      ["ask", "ask Approve the plan?"],
      ["ask", "ask Approve the plan?"],
    ]);
  });

  it("cuts a long command", () => {
    const long = BASH.replace("npm run build 2>&1 | tail -3", "echo " + "x".repeat(400));
    const [block] = render(long);
    expect(block!.text.length).toBeLessThanOrEqual(130);
    expect(block!.text.endsWith("…")).toBe(true);
  });

  it("shows a result only when it failed, naming the action and cutting it", () => {
    expect(render(BASH, READ, OK_RESULT)).toHaveLength(2);
    const blocks = render(BASH, FAILED);
    expect(blocks[1]!.kind).toBe("failure");
    const lines = blocks[1]!.text.split("\n");
    expect(lines[0]).toBe("Failed: Bash npm run build 2>&1 | tail -3");
    expect(lines).toHaveLength(7); // head, five lines, the count of the rest
    expect(lines[6]).toBe("… (2 more lines)");
  });

  it("shows how a run ends: duration and cost", () => {
    expect(render(SUCCESS)).toEqual([{ kind: "run-end", text: "Run ended · 2m 33s · $0.62", ok: true }]);
    expect(render(ERROR)).toEqual([
      { kind: "run-end", text: "Run failed: error_during_execution · 0s · $0.00", ok: false },
    ]);
  });

  it("shows a turn ended by our own interrupt as interrupted, not failed", () => {
    const blocks = render(BASH, ACK, INTERRUPTED);
    expect(blocks[1]).toEqual({ kind: "interrupted", text: "Interrupted by you · 12s · $0.10" });
    expect(formatBlock(blocks[1]!, false)).toBe("⏸ Interrupted by you · 12s · $0.10");
    expect(formatBlock(blocks[1]!, true)).not.toContain("31m");
  });

  it("still shows a cancelled turn with no interrupt acknowledged as failed", () => {
    expect(render(INTERRUPTED)[0]).toMatchObject({ kind: "run-end", ok: false });
    // An interrupt acknowledged once its turn was over explains no later result.
    expect(render(ACK, SUCCESS, INTERRUPTED).map((b) => b.kind)).toEqual(["run-end", "run-end"]);
    expect(render(ACK, INIT, INTERRUPTED)[1]).toMatchObject({ kind: "run-end", ok: false });
  });

  it("leaves out bookkeeping and lines it does not understand", () => {
    expect(render(...NOISE, "", "not json", "{broken", "[1,2]", "null", `{"type":"assistant","message":5}`, `{"type":"assistant","message":{"content":[null,1,{"type":"tool_use"}]}}`)).toEqual([]);
  });

  it("formats with colour only when asked", () => {
    const [block] = render(BASH);
    expect(formatBlock(block!, false)).toBe("  → Bash npm run build 2>&1 | tail -3");
    expect(formatBlock(block!, true)).toContain("\u001b[");
  });
});

describe("readActivity", () => {
  let dir: string;
  let log: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sameboard-activity-"));
    log = join(dir, "task-1.log");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const write = (...lines: string[]) => writeFileSync(log, lines.map((l) => l + "\n").join(""));
  const add = (text: string) => appendFileSync(log, text);
  const INIT2 = INIT.replace("claude-sonnet-5-5", "claude-opus-5-5");

  it("is no run when the log is missing or holds no run start", () => {
    expect(readActivity(log)).toEqual({ run: null, position: null, blocks: [], size: 0 });
    write(TEXT, BASH, SUCCESS);
    expect(readActivity(log)).toMatchObject({ run: null, position: null, blocks: [] });
  });

  it("gives the last run from its start, as the renderer gives its lines, a failure naming its action", () => {
    write(INIT, TEXT, SUCCESS, "stderr noise", INIT2, BASH, ...NOISE, OK_RESULT, FAILED, SUCCESS);
    const r = readActivity(log);
    expect(r.run).toBe(Buffer.byteLength([INIT, TEXT, SUCCESS, "stderr noise"].join("\n") + "\n"));
    expect(r.blocks).toEqual(render(INIT2, BASH, ...NOISE, OK_RESULT, FAILED, SUCCESS));
    expect(r.blocks[2]?.text).toMatch(/^Failed: Bash npm run build/);
    expect(r.position).toEqual({ run: r.run, given: r.blocks.length });
  });

  it("gives only what follows a position, and leaves a line still being written for later", () => {
    write(INIT, TEXT);
    const first = readActivity(log);
    expect(first.blocks.map((b) => b.kind)).toEqual(["run-start", "text"]);
    add(BASH.slice(0, 30));
    expect(readActivity(log, first.position!).blocks).toEqual([]);
    add(BASH.slice(30) + "\n" + SUCCESS + "\n");
    const next = readActivity(log, first.position!);
    expect(next.blocks.map((b) => b.kind)).toEqual(["action", "run-end"]);
    expect(next.position).toEqual({ run: first.run, given: 4 });
  });

  it("gives a newer run from its start when the position names an older one", () => {
    write(INIT, TEXT, SUCCESS);
    const old = readActivity(log);
    add([INIT2, READ].join("\n") + "\n");
    const r = readActivity(log, old.position!);
    expect(r.run).not.toBe(old.run);
    expect(r.blocks).toEqual(render(INIT2, READ));
  });

  it("finds the last run start far back in a long run, read backwards in parts", () => {
    const filler = OK_RESULT.replace("file contents", "x".repeat(50_000));
    write(INIT, SUCCESS, INIT2, ...Array.from({ length: 10 }, () => filler), TEXT, SUCCESS);
    const r = readActivity(log);
    expect(r.blocks).toEqual(render(INIT2, TEXT, SUCCESS));
    expect(r.run).toBe(Buffer.byteLength([INIT, SUCCESS].join("\n") + "\n"));
  });

  it("gives a long run in parts of at most `max` blocks, none lost, none twice", () => {
    write(INIT, TEXT, BASH, READ, ASK, DOC, FAILED, SUCCESS);
    const all = readActivity(log).blocks;
    const parts: Block[][] = [];
    let position: ActivityPosition | undefined;
    for (;;) {
      const r = readActivity(log, position, 3);
      if (r.blocks.length === 0) break;
      expect(r.blocks.length).toBeLessThanOrEqual(3);
      parts.push(r.blocks);
      position = r.position!;
    }
    expect(parts.map((p) => p.length)).toEqual([3, 3, 2]);
    expect(parts.flat()).toEqual(all);
  });

  it("carries its position as opaque text and refuses text that is not one", () => {
    expect(parseActivityPosition(activityPositionText({ run: 1234, given: 7 }))).toEqual({ run: 1234, given: 7 });
    for (const bad of ["", "12", "a.b", "1.2.3", "-1.2", "1.-2"]) expect(parseActivityPosition(bad), bad).toBeUndefined();
  });
});
