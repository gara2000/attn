// Turns the lines of an agent's log (`logs/task-<id>.log`: Claude Code's stream-json, one JSON
// object per line) into short readable blocks. No terminal and no file access here, so the
// page can show the same view later. The format belongs to Claude Code and changes between its
// versions: a line that is not understood gives no block, never an error.

export type BlockKind = "run-start" | "text" | "action" | "failure" | "run-end" | "interrupted";

export interface Block {
  kind: BlockKind;
  /** What to show. An `action` is one line; a `text`, `failure` or run marker may have several. */
  text: string;
  /** For an `action`: the tool's name, without the `mcp__attn__` prefix (`mcp__switch__` in logs from before the rename). */
  tool?: string;
  /** For a `run-end`: false when the run ended in an error. An `interrupted` block is a turn our own interrupt ended. */
  ok?: boolean;
}

const ACTION_WIDTH = 120;
const FAILURE_LINES = 5;
const FAILURE_WIDTH = 200;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cut(text: string, width: number): string {
  return text.length > width ? text.slice(0, width - 1) + "…" : text;
}

function oneLine(text: string, width = ACTION_WIDTH): string {
  return cut(text.replace(/\s+/g, " ").trim(), width);
}

// The input key that says what an action is about, per tool; other tools fall back to the first short string.
const KEYS: Record<string, string> = {
  Bash: "command",
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
  Glob: "pattern",
  Grep: "pattern",
  WebFetch: "url",
  WebSearch: "query",
  ToolSearch: "query",
  Skill: "skill",
  Agent: "description",
  Task: "description",
  ask: "question",
  doc_write: "title",
  doc_edit: "title",
  doc_read: "doc",
  pull_request: "url",
  create_task: "description",
  reply_comment: "text",
};

function shortName(name: string): string {
  return name.replace(/^mcp__(?:attn|switch)__/, "");
}

function describeInput(tool: string, input: unknown): string {
  if (!isObject(input)) return "";
  const key = KEYS[tool];
  const preferred = key === undefined ? undefined : input[key];
  if (typeof preferred === "string" || typeof preferred === "number") return oneLine(String(preferred));
  for (const value of Object.values(input)) {
    if (typeof value === "string" && value.trim() !== "") return oneLine(value);
  }
  return "";
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (isObject(part) && typeof part.text === "string" ? part.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function parse(line: string): Json | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** True for the line where a run starts (Claude Code's `system` / `init`). */
export function isRunStart(line: string): boolean {
  const o = parse(line);
  return o !== undefined && o.type === "system" && o.subtype === "init";
}

function content(o: Json): unknown[] {
  const message = o.message;
  return isObject(message) && Array.isArray(message.content) ? message.content : [];
}

/**
 * One reader of a log: feed it the lines in order, it gives the blocks of each. It remembers the
 * actions it has shown, so a failed result can say which action failed, and whether an interrupt
 * was just acknowledged: only the daemon writes interrupts to an agent, for a pause or an urgent
 * message, so the cancelled turn that follows one was ended by the developer, not by a failure.
 */
export function createRenderer(): { render(line: string): Block[] } {
  const actions = new Map<string, string>();
  let acknowledged = false;

  function render(line: string): Block[] {
    const o = parse(line);
    if (o === undefined) return [];
    try {
      if (o.type === "system") {
        if (o.subtype !== "init") return [];
        acknowledged = false;
        const model = typeof o.model === "string" && o.model !== "" ? ` on ${o.model}` : "";
        return [{ kind: "run-start", text: `Run started${model}` }];
      }
      if (o.type === "assistant") {
        const blocks: Block[] = [];
        for (const part of content(o)) {
          if (!isObject(part)) continue;
          if (part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") {
            blocks.push({ kind: "text", text: part.text.trim() });
          } else if (part.type === "tool_use" && typeof part.name === "string") {
            const tool = shortName(part.name);
            const text = `${tool} ${describeInput(tool, part.input)}`.trim();
            if (typeof part.id === "string") actions.set(part.id, text);
            blocks.push({ kind: "action", text, tool });
          }
        }
        return blocks;
      }
      if (o.type === "user") {
        const blocks: Block[] = [];
        for (const part of content(o)) {
          if (!isObject(part) || part.type !== "tool_result" || part.is_error !== true) continue;
          const lines = resultText(part.content)
            .split("\n")
            .map((l) => l.trimEnd())
            .filter((l) => l.trim() !== "");
          const shown = lines.slice(0, FAILURE_LINES).map((l) => cut(l, FAILURE_WIDTH));
          if (lines.length > FAILURE_LINES) shown.push(`… (${lines.length - FAILURE_LINES} more lines)`);
          const id = typeof part.tool_use_id === "string" ? part.tool_use_id : "";
          const head = `Failed: ${actions.get(id) ?? "an action"}`;
          blocks.push({ kind: "failure", text: [head, ...shown].join("\n") });
        }
        return blocks;
      }
      if (o.type === "control_response") {
        if (isObject(o.response) && o.response.subtype === "success") acknowledged = true;
        return [];
      }
      if (o.type === "result") {
        const interrupted = acknowledged && o.subtype === "error_during_execution";
        acknowledged = false;
        const failed = o.is_error === true || (typeof o.subtype === "string" && o.subtype !== "success");
        const facts: string[] = [];
        if (typeof o.duration_ms === "number") facts.push(duration(o.duration_ms));
        if (typeof o.total_cost_usd === "number") facts.push(`$${o.total_cost_usd.toFixed(2)}`);
        let head = "Run ended";
        if (interrupted) return [{ kind: "interrupted", text: ["Interrupted by you", ...facts].join(" · ") }];
        if (failed) {
          const why = typeof o.result === "string" && o.result.trim() !== "" ? oneLine(o.result, 200) : "";
          const kind = typeof o.subtype === "string" && o.subtype !== "success" ? o.subtype : "error";
          head = `Run failed: ${kind}${why === "" ? "" : ` (${why})`}`;
        }
        return [{ kind: "run-end", text: [head, ...facts].join(" · "), ok: !failed }];
      }
    } catch {
      return [];
    }
    return [];
  }

  return { render };
}

const COLOURS: Record<BlockKind, string> = {
  "run-start": "1;36",
  text: "",
  action: "2",
  failure: "31",
  "run-end": "1;36",
  interrupted: "1;36",
};

/** A block as the terminal shows it, with colour codes only when `colour` is true. */
export function formatBlock(block: Block, colour: boolean): string {
  let text: string;
  switch (block.kind) {
    case "run-start":
      text = `▶ ${block.text}`;
      break;
    case "run-end":
      text = `${block.ok === false ? "✗" : "■"} ${block.text}`;
      break;
    case "interrupted":
      text = `⏸ ${block.text}`;
      break;
    case "action":
      text = `  → ${block.text}`;
      break;
    case "failure":
      text = block.text
        .split("\n")
        .map((l, i) => (i === 0 ? `  ✗ ${l}` : `      ${l}`))
        .join("\n");
      break;
    default:
      text = block.text;
  }
  const code = block.kind === "run-end" && block.ok === false ? "1;31" : COLOURS[block.kind];
  return colour && code !== "" ? `\u001b[${code}m${text}\u001b[0m` : text;
}
