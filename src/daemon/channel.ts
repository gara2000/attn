// The open channel to a running agent (ADR 0006, decision 9): everything that
// speaks Claude Code's stream-json input protocol is here and nowhere else. The
// protocol is not a documented contract: it was found by experiment, and
// `npm run check:claude` checks it again against the real `claude`.
//
// What it relies on (Claude Code 2.1.323):
// - started with CHANNEL_ARGS and no prompt argument, `claude -p` reads one JSON
//   object per line on standard input, a user message being one such line;
// - a line written while the agent is in the middle of an action is held and
//   given to the model with that action's result;
// - each line is echoed on standard output, marked `isReplay`, at the moment it is
//   given to the model, and the `uuid` put on the line comes back on its echo;
// - a turn ends with a `result` line, after which the process waits for more
//   input and exits once its input is closed;
// - a line not yet given to the model when the turn ends is not dropped: a new
//   turn starts with it, even with the input closed. Whoever holds the channel
//   must stop the process to prevent that turn (`pending` in `onResult`);
// - an interrupt request is acknowledged at once, cancels the action in progress (a
//   running command is killed) and ends the turn with a result line whose subtype is
//   `error_during_execution`; the same process then starts a new turn, its context
//   kept, with everything queued by then as one message, in the order written. So
//   the interrupt and what it is for are written back to back: a line written before
//   it could be taken by a turn it then cancels, and one written after its result
//   would come behind a whole turn started by any line already queued;
// - with nothing written behind the interrupt (a pause) the process is idle after that
//   result: it exits, with code 1, once its input is closed, and its session can be
//   resumed, its context kept;
// - a session whose background commands were killed with its last process (a pause
//   does that) first reports them when resumed, with a result line of no turn at all
//   (`num_turns` 0, its `origin` a task notification), and only then takes its prompt:
//   that line is not the end of anything and is passed over;
// - each reply of the model is an `assistant` line whose `message.usage` holds
//   `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens`, whose
//   sum is the size of the conversation the reply was given; a sub-agent's lines carry
//   its tool use's id in `parent_tool_use_id` (null on the main thread's), and a line
//   Claude Code writes itself (`/context`'s output) has the model `<synthetic>` and no
//   real usage (doc `Findings` of lead-optimization#218, section 4);
// - several times in a run, a `rate_limit_event` line gives the limits of the Claude
//   subscription the run counts against: its `rate_limit_info.unifiedWindows` holds one
//   entry per limit (`five_hour`, `seven_day`, and on a Fable run a third,
//   `seven_day_overage_included`), each with its `utilization` (the share used, 0 to 1),
//   its `resetsAt` (seconds since 1970) and its `status` (seen in 25 task logs, task 216);
// - an interrupt that arrives once the turn is over is acknowledged too, with no
//   interrupted result: only an acknowledged one explains such a result;
// - a line `/compact <instructions>` compacts the conversation, the summary following the
//   instructions, on the same session (Claude Code 2.1.332, doc `Findings` of
//   lead-optimization#218, and the doc `Plan` of #224): `system` lines (`status`
//   compacting, then `compact_boundary` with `compact_metadata.pre_tokens` and
//   `post_tokens`), a synthetic user line holding the summary, the line's echo, then a
//   result line of no turn (`num_turns` 0, `local_command` "compact"), which is not the end
//   of anything; the process then waits for input, and a line written after it takes a
//   normal turn, with the instruction text given at this start. A compaction that fails
//   (nothing to compact) writes an assistant line of the model `<synthetic>` with its
//   error, no `compact_boundary`, and the same result line;
// - a resumed session keeps the system prompt of its first run, ignoring a changed
//   `--append-system-prompt`, unless started with RESUME_ARGS, which works on sessions
//   created without it (Claude Code 2.1.332, doc `Findings` of task 225);
// - a user line's `content` may hold, after its text block, image blocks
//   (`{type:"image", source:{type:"base64", media_type, data}}`, PNG, JPEG, GIF or WebP):
//   the line is taken and echoed with its uuid as a text line is, and the model sees the
//   pictures, in each way a line is written (a run's first line, a resumed run's, during
//   an action, behind an interrupt); a large picture is re-encoded by Claude Code, not
//   refused, and the echo holds the encoded picture (Claude Code 2.1.332, doc `Findings`
//   of media-support#242). A PDF is never put in a line: during an action its block does
//   not reach the model, and above about 18.8 MB it is dropped without a word;
// - a result line carries `modelUsage`, one entry per model the session used (sub-agents
//   and Claude Code's own calls included), each with `inputTokens`, `outputTokens`,
//   `cacheReadInputTokens`, `cacheCreationInputTokens` (its 5-minute and 1-hour writes
//   together) and `costUSD`, Claude Code's estimate at list price. These are cumulative
//   for the whole session, across resumes: a turn's share is their growth since the
//   session's previous result line. `num_turns` and `duration_ms` are that turn's alone
//   (doc `Facts` of cost-tracking#119, section 2; task 272);
// - a run that reaches a limit of the Claude subscription ends with three lines: a
//   `rate_limit_event` whose `rate_limit_info.status` is `rejected` (with the limit's
//   `rateLimitType` and its `resetsAt` beside the windows), an assistant line of the model
//   `<synthetic>` with `error: "rate_limit"`, `api_error: "usage_limit_reached"` and
//   `api_error_params.rate_limit_info` (`rateLimitType`, `resetsAt` in seconds since 1970),
//   then a result line with `is_error: true`, `api_error: "usage_limit_reached"` and no
//   `rate_limit_info` of its own. The session is whole and can be resumed. The limit cannot
//   be provoked on demand, so `npm run check:claude` does not check this: it rests on the
//   real lines kept in `test/fixtures/limit/` (doc `Facts` of cost-tracking#119, section 3;
//   task 277).
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";
import type { Readable, Writable } from "node:stream";

/** The Claude Code this module was last checked against (`npm run check:claude`); an older one makes `sameboard doctor` warn. */
export const CHECKED_CLAUDE_VERSION = "2.1.332";

/** The arguments that make `claude -p` speak the protocol. No prompt argument goes with them. */
export const CHANNEL_ARGS: readonly string[] = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--replay-user-messages",
];

/** The arguments that go with `--resume`, so that the resumed agent reads the current appended text, not its first run's. */
export const RESUME_ARGS: readonly string[] = ["--system-prompt-snapshot", "off"];

/** A picture handed to the agent in a user message: its media type and its bytes. */
export interface Picture {
  kind: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: Uint8Array;
}

/**
 * What a user message holds: text alone, or parts in order, each a text or a picture.
 * Consecutive texts go in one text block; a message with no picture is one text block,
 * as text alone is.
 */
export type MessageContent = string | readonly (string | Picture)[];

// The blocks of a user message's content: texts joined, each picture a block of its own.
function contentBlocks(content: MessageContent): unknown[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  const blocks: unknown[] = [];
  let text: string | undefined;
  for (const part of content) {
    if (typeof part === "string") {
      text = text === undefined ? part : text + part;
      continue;
    }
    if (text !== undefined) blocks.push({ type: "text", text });
    text = undefined;
    blocks.push({ type: "image", source: { type: "base64", media_type: part.kind, data: Buffer.from(part.data).toString("base64") } });
  }
  if (text !== undefined || blocks.length === 0) blocks.push({ type: "text", text: text ?? "" });
  return blocks;
}

/** The line that hands `content` to the agent as a user message; `uuid` comes back on its echo. */
export function userLine(content: MessageContent, uuid: string): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: contentBlocks(content) }, uuid })}\n`;
}

/** The line that asks for the action in progress to be cancelled; `requestId` comes back on its acknowledgement. */
export function interruptLine(requestId: string): string {
  return `${JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "interrupt" } })}\n`;
}

/**
 * What an output line says to the channel: the echo of an input line, the end of the
 * turn (`cancelled`: as an interrupt ends it), an interrupt acknowledged, or nothing.
 */
export type OutputEvent =
  | { kind: "echo"; uuid: string }
  | { kind: "result"; error?: string; cancelled?: true; usage?: TurnUsage; limit?: LimitReached }
  | { kind: "acknowledged"; requestId: string }
  | { kind: "size"; tokens: number }
  | { kind: "limits"; limits: LimitSeen[]; rejected?: LimitReached }
  | { kind: "limitReached"; limit: LimitReached }
  | { kind: "compacted"; pre: number; post: number }
  | { kind: "compactEnd"; error?: string }
  | { kind: "synthetic"; text: string }
  | undefined;

/** One limit of the Claude subscription, as a `rate_limit_event` line gives it. */
export interface LimitSeen {
  /** Claude Code's own name for it: `five_hour`, `seven_day`, … */
  key: string;
  /** The share of it used, 0 to 1. */
  used: number;
  /** When it starts again, in seconds since 1970. */
  resetsAt: number;
  /** Claude Code's word for it, `allowed` while it is not reached. */
  status: string;
}

/**
 * A limit of the Claude subscription a run ended on: its key (`five_hour`, …) and when it
 * starts again, in seconds since 1970, each when it could be read.
 */
export interface LimitReached {
  key?: string;
  resetsAt?: number;
}

/** The `api_error` of the lines that end a run on a limit of the subscription. */
export const LIMIT_REACHED_ERROR = "usage_limit_reached";

/** What one model of a session consumed, as a result line's `modelUsage` gives it: cumulative for the session. */
export interface ModelUsage {
  /** Claude Code's name for the model. */
  model: string;
  /** Input tokens read neither from nor into the cache. */
  input: number;
  output: number;
  /** Input tokens read from the cache. */
  cacheRead: number;
  /** Input tokens written to the cache, its 5-minute and 1-hour writes together. */
  cacheWrite: number;
  /** Claude Code's estimate of the cost at list price, in US dollars. */
  costUsd: number;
}

/** What a result line says of what was consumed: the session's cumulative figures per model, and the turn's own count of turns and duration. */
export interface TurnUsage {
  models: ModelUsage[];
  /** The turn's `num_turns`, when given. */
  turns?: number;
  /** The turn's `duration_ms`, when given. */
  durationMs?: number;
}

/** How a compaction asked for with `Channel.compact` ended: the sizes before and after it, or why it failed. */
export type Compaction = { pre: number; post: number } | { error: string };

/** The line that asks Claude Code to compact the conversation, the summary following `instructions`. */
export function compactLine(instructions: string, uuid: string): string {
  return userLine(`/compact ${instructions}`, uuid);
}

/**
 * Read one line of the agent's output. A reply of the model on the main thread
 * gives the size of the conversation, in tokens; a sub-agent's, or one of Claude
 * Code's own (`<synthetic>`), gives none. A result marked as an error carries Claude
 * Code's own account of it (a model it rejects, for one), on one line. A
 * `rate_limit_event` gives the subscription's limits it names, the unreadable ones left out.
 */
export function readOutputLine(line: string): OutputEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined; // not ours: the log still has it
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const m = parsed as { type?: unknown; isReplay?: unknown; uuid?: unknown; is_error?: unknown; result?: unknown; subtype?: unknown; response?: unknown; num_turns?: unknown; local_command?: unknown; compact_metadata?: unknown; origin?: { kind?: unknown } | null };
  if (m.type === "user" && m.isReplay === true && typeof m.uuid === "string") return { kind: "echo", uuid: m.uuid };
  if (m.type === "assistant" && (parsed as { api_error?: unknown }).api_error === LIMIT_REACHED_ERROR) {
    const params = (parsed as { api_error_params?: { rate_limit_info?: unknown } | null }).api_error_params;
    return { kind: "limitReached", limit: limitInfo(params?.rate_limit_info) };
  }
  if (m.type === "assistant") return syntheticText(parsed as { message?: unknown }) ?? sizeOf(parsed as { parent_tool_use_id?: unknown; message?: unknown });
  if (m.type === "rate_limit_event") return limitsOf(parsed as { rate_limit_info?: unknown });
  if (m.type === "system" && m.subtype === "compact_boundary") {
    const meta = m.compact_metadata as { pre_tokens?: unknown; post_tokens?: unknown } | null | undefined;
    const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : 0);
    return { kind: "compacted", pre: count(meta?.pre_tokens), post: count(meta?.post_tokens) };
  }
  if (m.type === "control_response") {
    const r = m.response as { subtype?: unknown; request_id?: unknown } | null | undefined;
    return r?.subtype === "success" && typeof r.request_id === "string" ? { kind: "acknowledged", requestId: r.request_id } : undefined;
  }
  if (m.type === "result") {
    if (m.local_command === "compact") return { kind: "compactEnd", ...errorOf(m) };
    if (m.num_turns === 0 && m.is_error !== true && m.origin?.kind === "task-notification") return undefined;
    const usage = usageOf(parsed as { modelUsage?: unknown; num_turns?: unknown; duration_ms?: unknown });
    // On the limit: what it was is on the lines before it (the channel puts it in).
    const limit = (parsed as { api_error?: unknown }).api_error === LIMIT_REACHED_ERROR ? { limit: {} } : {};
    const consumed = { ...(usage === undefined ? {} : { usage }), ...limit };
    if (m.subtype === "error_during_execution") return { kind: "result", cancelled: true, ...errorOf(m), ...consumed };
    return { kind: "result", ...errorOf(m), ...consumed };
  }
  return undefined;
}

// The text of a line Claude Code writes itself as a reply (`<synthetic>`): a failed compaction's error.
function syntheticText(m: { message?: unknown }): OutputEvent {
  const message = m.message as { model?: unknown; content?: unknown } | null | undefined;
  if (typeof message !== "object" || message === null || message.model !== "<synthetic>" || !Array.isArray(message.content)) return undefined;
  const text = (message.content as ({ type?: unknown; text?: unknown } | null)[])
    .map((b) => (b?.type === "text" && typeof b.text === "string" ? b.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text === "" ? undefined : { kind: "synthetic", text };
}

// The size of the conversation a main-thread reply was given: what it read, from the
// cache or not, and what it wrote to the cache.
function sizeOf(m: { parent_tool_use_id?: unknown; message?: unknown }): OutputEvent {
  if (m.parent_tool_use_id !== null) return undefined;
  const message = m.message as { model?: unknown; usage?: Record<string, unknown> | null } | null | undefined;
  if (typeof message !== "object" || message === null || message.model === "<synthetic>") return undefined;
  const usage = message.usage;
  if (typeof usage !== "object" || usage === null) return undefined;
  const parts = [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens];
  if (!parts.every((p) => p === undefined || (typeof p === "number" && Number.isFinite(p) && p >= 0))) return undefined;
  const tokens = parts.reduce<number>((sum, p) => sum + ((p as number | undefined) ?? 0), 0);
  return tokens > 0 ? { kind: "size", tokens: Math.round(tokens) } : undefined;
}

// The limit a `rate_limit_info` names and when it starts again, each left out when unreadable.
function limitInfo(info: unknown): LimitReached {
  if (typeof info !== "object" || info === null) return {};
  const { rateLimitType: key, resetsAt } = info as { rateLimitType?: unknown; resetsAt?: unknown };
  return {
    ...(typeof key === "string" && key !== "" ? { key } : {}),
    ...(typeof resetsAt === "number" && Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
  };
}

// The limits a `rate_limit_event` names, each read alone: one that is not a share and a
// time is left out, and a line with none says nothing. One whose own status is `rejected`
// also says which limit was reached, and when it starts again.
function limitsOf(m: { rate_limit_info?: unknown }): OutputEvent {
  const info = m.rate_limit_info as { unifiedWindows?: unknown; status?: unknown } | null | undefined;
  const rejected = info?.status === "rejected" ? { rejected: limitInfo(info) } : {};
  const windows = info?.unifiedWindows;
  if (typeof windows !== "object" || windows === null) return info?.status === "rejected" ? { kind: "limits", limits: [], ...rejected } : undefined;
  const limits: LimitSeen[] = [];
  for (const [key, value] of Object.entries(windows as Record<string, unknown>)) {
    const w = value as { utilization?: unknown; resetsAt?: unknown; status?: unknown } | null;
    if (typeof w !== "object" || w === null || key === "") continue;
    const { utilization: used, resetsAt } = w;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0) continue;
    if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || resetsAt <= 0) continue;
    limits.push({ key, used, resetsAt, status: typeof w.status === "string" ? w.status : "" });
  }
  return limits.length > 0 || info?.status === "rejected" ? { kind: "limits", limits, ...rejected } : undefined;
}

// What a result line says was consumed: each model of its `modelUsage` whose five figures
// are numbers, none negative, the others left out; nothing when no model is readable.
function usageOf(m: { modelUsage?: unknown; num_turns?: unknown; duration_ms?: unknown }): TurnUsage | undefined {
  if (typeof m.modelUsage !== "object" || m.modelUsage === null) return undefined;
  const count = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const models: ModelUsage[] = [];
  for (const [model, value] of Object.entries(m.modelUsage as Record<string, unknown>)) {
    const u = value as { inputTokens?: unknown; outputTokens?: unknown; cacheReadInputTokens?: unknown; cacheCreationInputTokens?: unknown; costUSD?: unknown } | null;
    if (model === "" || typeof u !== "object" || u === null) continue;
    const figures = [u.inputTokens, u.outputTokens, u.cacheReadInputTokens, u.cacheCreationInputTokens, u.costUSD];
    if (!figures.every(count)) continue;
    const [input, output, cacheRead, cacheWrite] = figures.slice(0, 4).map((n) => Math.round(n as number)) as [number, number, number, number];
    models.push({ model, input, output, cacheRead, cacheWrite, costUsd: u.costUSD as number });
  }
  if (models.length === 0) return undefined;
  return {
    models,
    ...(count(m.num_turns) ? { turns: Math.round(m.num_turns as number) } : {}),
    ...(count(m.duration_ms) ? { durationMs: Math.round(m.duration_ms as number) } : {}),
  };
}

// Whether Claude Code's account of a failed run is a network error of its request to the API: the
// API server could not be reached (its text, as in task 270's failures: `API Error: Can't reach the
// API server — check your internet or DNS (ENOTFOUND)`), or an `API Error` that names a network code.
// A code named by any other error (a command's, a tool's) does not count, nor an expired login or
// any other error: a new try would meet it again. Nothing else decides this.
const NETWORK_CODES = /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT)\b/;
export function isTransientError(text: string): boolean {
  return text.startsWith("API Error: Can't reach the API server") || (text.startsWith("API Error") && NETWORK_CODES.test(text));
}

// Claude Code's own account of a failure, on one line; nothing when there is none.
function errorOf(m: { is_error?: unknown; result?: unknown }): { error?: string } {
  const text = m.is_error === true && typeof m.result === "string" ? m.result.replace(/\s+/g, " ").trim() : "";
  return text === "" ? {} : { error: text };
}

/** A result line of a log that carries usage, with the session it belongs to and when it was written. */
export interface LoggedTurn {
  sessionId: string;
  usage: TurnUsage;
  /** The last timestamp read before the line (assistant lines carry one, result lines none); undefined when none was. */
  at?: Date;
}

/**
 * Read a task's log (the raw output of its runs, appended) for what each turn consumed:
 * the result lines with usage, in order, each with its session and the last timestamp
 * read before it. Reads through `readOutputLine`; a line that is not JSON is counted, not read.
 */
export function readLog(text: string): { turns: LoggedTurn[]; unreadable: number } {
  const turns: LoggedTurn[] = [];
  let unreadable = 0;
  let at: Date | undefined;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      unreadable++;
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) {
      unreadable++;
      continue;
    }
    const m = parsed as { timestamp?: unknown; session_id?: unknown };
    if (typeof m.timestamp === "string") {
      const t = new Date(m.timestamp);
      if (!Number.isNaN(t.getTime())) at = t;
    }
    const event = readOutputLine(line);
    if (event?.kind === "result" && event.usage !== undefined && typeof m.session_id === "string" && m.session_id !== "") {
      turns.push({ sessionId: m.session_id, usage: event.usage, ...(at === undefined ? {} : { at }) });
    }
  }
  return { turns, unreadable };
}

/** How a turn ended, read from its result line. */
export interface TurnResult {
  /** Claude Code's account of the failure, when the result is marked as an error and has one. */
  error?: string;
  /**
   * How many lines were written and not echoed when the result arrived. Claude Code
   * would start a new turn with them: stop the process if that turn must not run.
   */
  pending: number;
  /**
   * Present when the run ended on a limit of the Claude subscription (`usage_limit_reached`):
   * the limit and its reset time, as the lines before the result gave them, each when read.
   */
  limit?: LimitReached;
  /** Present when the run ended on an error that is a network one (`isTransientError`), which a later try may not meet. */
  transient?: true;
}

export interface Channel {
  /**
   * Write `text` (with its pictures, if any) to the agent as a user message; `taken` is
   * called when Claude Code echoes it, which is when the model gets it. False, and nothing
   * written, once the turn is over or the channel released.
   */
  send(text: MessageContent, taken?: () => void): boolean;
  /**
   * Cancel the action in progress and write each text after it, back to back, so that
   * the agent's next turn starts with them (behind any line it has not taken yet).
   * While an interrupt is still in flight, no second one is written. False, and
   * nothing written, as for `send`. The turn not ending is for the caller to notice.
   */
  cutIn(texts: readonly { text: MessageContent; taken?: () => void }[]): boolean;
  /** Stop reading and writing: the process is gone. Lines read so far are in the log. */
  release(): void;
  /** The size of the conversation, in tokens, at the last reply of the model on the main thread read so far; undefined before any. */
  size(): number | undefined;
  /**
   * Ask Claude Code to compact the conversation, the summary following `instructions`.
   * Until the compaction's result line is read, what `send` and `cutIn` are given is held,
   * in order; at that line `done` is called with how it ended, then what was held is
   * written. The compaction's result does not end the turn. False, and nothing written,
   * as for `send`.
   */
  compact(instructions: string, done: (outcome: Compaction) => void): boolean;
}

/**
 * Open the channel on an agent process just started with CHANNEL_ARGS: `input` is
 * its standard input, `output` its standard output. Every byte of output goes to
 * the file `logFd`, unchanged. `onResult` is called once, at the first result line:
 * the turn is over, the input has been closed, and later echoes are ignored. The
 * result of our own interrupt is not that one: `onInterrupted` is called instead, and
 * says whether the agent carries on with what was written; false ends the run there.
 * `onLimits` is called at each line that gives the subscription's limits, until released.
 * `onUsage` is called at each result line of a turn that says what was consumed (an
 * interrupted turn's, and a turn's after the first, included), until released.
 */
export function openChannel(
  io: { input: Writable | null; output: Readable | null },
  logFd: number,
  onResult: (result: TurnResult) => void,
  onInterrupted: () => boolean = () => true,
  onLimits: (limits: LimitSeen[]) => void = () => undefined,
  onUsage: (usage: TurnUsage) => void = () => undefined,
): Channel {
  const { input, output } = io;
  const waiting = new Map<string, (() => void) | undefined>();
  let open = input !== null;
  let reading = true;
  let rest = "";
  // The interrupt written and not yet seen to end the turn.
  let interrupt: { id: string; acknowledged: boolean } | undefined;
  // The size at the last main-thread reply, read even after the turn is over.
  let size: number | undefined;
  // The compaction asked for and not yet ended: what it said so far, and what waits for its end.
  // The limit a line of this run said was reached, for a result that ends on it: the
  // synthetic assistant line's, else the rejected `rate_limit_event`'s.
  let reached: LimitReached | undefined;
  let rejected: LimitReached | undefined;
  let compaction: { done: (outcome: Compaction) => void; sizes?: { pre: number; post: number }; synthetic?: string; held: (() => void)[] } | undefined;

  // A process that died leaves a broken pipe: the exit says what happened.
  input?.on("error", () => undefined);

  const onLine = (line: string) => {
    const event = readOutputLine(line);
    if (event?.kind === "size") {
      size = event.tokens;
      return;
    }
    if (event?.kind === "limits") {
      if (event.rejected !== undefined) rejected = event.rejected;
      if (event.limits.length > 0) onLimits(event.limits);
      return;
    }
    if (event?.kind === "limitReached") {
      reached = event.limit;
      return;
    }
    if (event?.kind === "result" && event.usage !== undefined) onUsage(event.usage);
    if (!open) return;
    if (event === undefined) return;
    if (event.kind === "echo") {
      if (!waiting.has(event.uuid)) return;
      const taken = waiting.get(event.uuid);
      waiting.delete(event.uuid);
      taken?.();
      return;
    }
    if (event.kind === "acknowledged") {
      if (interrupt?.id === event.requestId) interrupt.acknowledged = true;
      return;
    }
    // Claude Code's own compaction, asked for or not, is not the end of anything.
    if (event.kind === "compacted") {
      if (compaction !== undefined) compaction.sizes = { pre: event.pre, post: event.post };
      return;
    }
    if (event.kind === "synthetic") {
      if (compaction !== undefined) compaction.synthetic = event.text;
      return;
    }
    if (event.kind === "compactEnd") {
      const ended = compaction;
      if (ended === undefined) return;
      compaction = undefined;
      ended.done(ended.sizes ?? { error: event.error ?? ended.synthetic ?? "no compact_boundary line before its result" });
      for (const write of ended.held) write();
      return;
    }
    const ours = event.cancelled === true && interrupt?.acknowledged === true;
    if (ours) interrupt = undefined;
    if (ours && onInterrupted()) return;
    open = false;
    input?.end();
    const limit = event.limit === undefined ? {} : { limit: { ...rejected, ...reached } };
    const transient = event.error !== undefined && isTransientError(event.error) ? { transient: true as const } : {};
    onResult({ ...(event.error === undefined ? {} : { error: event.error }), pending: waiting.size, ...limit, ...transient });
  };

  output?.setEncoding("utf8");
  output?.on("data", (chunk: string) => {
    if (!reading) return;
    writeSync(logFd, chunk);
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line.trim() !== "") onLine(line);
  });
  output?.on("error", () => undefined);

  const write = (to: Writable, text: MessageContent, taken?: () => void) => {
    const uuid = randomUUID();
    waiting.set(uuid, taken);
    to.write(userLine(text, uuid));
  };

  const writable = () => open && input !== null && input.writable;
  // Written now, or once the compaction in progress has ended.
  const whenFree = (act: () => void) => {
    if (compaction !== undefined) compaction.held.push(() => writable() && act());
    else act();
  };

  return {
    send(text, taken) {
      if (!writable()) return false;
      whenFree(() => write(input!, text, taken));
      return true;
    },
    cutIn(texts) {
      if (!writable()) return false;
      whenFree(() => {
        if (interrupt === undefined) {
          interrupt = { id: randomUUID(), acknowledged: false };
          input!.write(interruptLine(interrupt.id));
        }
        for (const { text, taken } of texts) write(input!, text, taken);
      });
      return true;
    },
    compact(instructions, done) {
      if (!writable() || compaction !== undefined) return false;
      compaction = { done, held: [] };
      input!.write(compactLine(instructions, randomUUID()));
      return true;
    },
    release() {
      open = false;
      reading = false;
      input?.destroy();
      output?.destroy();
    },
    size: () => size,
  };
}
