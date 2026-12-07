import { describe, expect, it } from "vitest";
import { createRenderer, formatBlock, isRunStart } from "../src/core/watch.js";

// Lines in the shape Claude Code writes them (trimmed of the fields the view never uses).
const INIT = `{"type":"system","subtype":"init","cwd":"/work","session_id":"s1","tools":["Bash"],"model":"claude-sonnet-5-5","permissionMode":"bypassPermissions"}`;
const THINKING = `{"type":"assistant","message":{"model":"claude-sonnet-5-5","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"abc"}]},"session_id":"s1"}`;
const TEXT = `{"type":"assistant","message":{"model":"claude-sonnet-5-5","role":"assistant","content":[{"type":"text","text":"Small, clear change.\\nImplementing directly."}],"usage":{"input_tokens":2,"output_tokens":45}},"session_id":"s1"}`;
const BASH = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"npm run build 2>&1 | tail -3","description":"Build"}}]},"session_id":"s1"}`;
const READ = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_2","name":"Read","input":{"file_path":"/work/src/cli.ts","limit":50}}]}}`;
const ASK = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_3","name":"mcp__attn__ask","input":{"question":"Approve the plan?"}}]}}`;
const DOC = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_4","name":"mcp__attn__doc_write","input":{"title":"Plan","body":"long body"}}]}}`;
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

  it("names attn's tools without their prefix, the old mcp__switch__ one of logs from before the rename too", () => {
    const old = ASK.replace("mcp__attn__ask", "mcp__switch__ask");
    expect(render(ASK, old).map((b) => [b.tool, b.text])).toEqual([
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
