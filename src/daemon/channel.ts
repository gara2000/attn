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
// - an interrupt that arrives once the turn is over is acknowledged too, with no
//   interrupted result: only an acknowledged one explains such a result.
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";
import type { Readable, Writable } from "node:stream";

/** The Claude Code this module was last checked against (`npm run check:claude`); an older one makes `attn doctor` warn. */
export const CHECKED_CLAUDE_VERSION = "2.1.323";

/** The arguments that make `claude -p` speak the protocol. No prompt argument goes with them. */
export const CHANNEL_ARGS: readonly string[] = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--replay-user-messages",
];

/** The line that hands `text` to the agent as a user message; `uuid` comes back on its echo. */
export function userLine(text: string, uuid: string): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, uuid })}\n`;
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
  | { kind: "result"; error?: string; cancelled?: true }
  | { kind: "acknowledged"; requestId: string }
  | undefined;

/**
 * Read one line of the agent's output. A result marked as an error carries Claude
 * Code's own account of it (a model it rejects, for one), on one line.
 */
export function readOutputLine(line: string): OutputEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined; // not ours: the log still has it
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const m = parsed as { type?: unknown; isReplay?: unknown; uuid?: unknown; is_error?: unknown; result?: unknown; subtype?: unknown; response?: unknown; num_turns?: unknown; origin?: { kind?: unknown } | null };
  if (m.type === "user" && m.isReplay === true && typeof m.uuid === "string") return { kind: "echo", uuid: m.uuid };
  if (m.type === "control_response") {
    const r = m.response as { subtype?: unknown; request_id?: unknown } | null | undefined;
    return r?.subtype === "success" && typeof r.request_id === "string" ? { kind: "acknowledged", requestId: r.request_id } : undefined;
  }
  if (m.type === "result") {
    if (m.num_turns === 0 && m.is_error !== true && m.origin?.kind === "task-notification") return undefined;
    if (m.subtype === "error_during_execution") return { kind: "result", cancelled: true, ...errorOf(m) };
    return { kind: "result", ...errorOf(m) };
  }
  return undefined;
}

// Claude Code's own account of a failure, on one line; nothing when there is none.
function errorOf(m: { is_error?: unknown; result?: unknown }): { error?: string } {
  const text = m.is_error === true && typeof m.result === "string" ? m.result.replace(/\s+/g, " ").trim() : "";
  return text === "" ? {} : { error: text };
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
}

export interface Channel {
  /**
   * Write `text` to the agent as a user message; `taken` is called when Claude Code
   * echoes it, which is when the model gets it. False, and nothing written, once the
   * turn is over or the channel released.
   */
  send(text: string, taken?: () => void): boolean;
  /**
   * Cancel the action in progress and write each text after it, back to back, so that
   * the agent's next turn starts with them (behind any line it has not taken yet).
   * While an interrupt is still in flight, no second one is written. False, and
   * nothing written, as for `send`. The turn not ending is for the caller to notice.
   */
  cutIn(texts: readonly { text: string; taken?: () => void }[]): boolean;
  /** Stop reading and writing: the process is gone. Lines read so far are in the log. */
  release(): void;
}

/**
 * Open the channel on an agent process just started with CHANNEL_ARGS: `input` is
 * its standard input, `output` its standard output. Every byte of output goes to
 * the file `logFd`, unchanged. `onResult` is called once, at the first result line:
 * the turn is over, the input has been closed, and later echoes are ignored. The
 * result of our own interrupt is not that one: `onInterrupted` is called instead, and
 * says whether the agent carries on with what was written; false ends the run there.
 */
export function openChannel(
  io: { input: Writable | null; output: Readable | null },
  logFd: number,
  onResult: (result: TurnResult) => void,
  onInterrupted: () => boolean = () => true,
): Channel {
  const { input, output } = io;
  const waiting = new Map<string, (() => void) | undefined>();
  let open = input !== null;
  let reading = true;
  let rest = "";
  // The interrupt written and not yet seen to end the turn.
  let interrupt: { id: string; acknowledged: boolean } | undefined;

  // A process that died leaves a broken pipe: the exit says what happened.
  input?.on("error", () => undefined);

  const onLine = (line: string) => {
    if (!open) return;
    const event = readOutputLine(line);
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
    const ours = event.cancelled === true && interrupt?.acknowledged === true;
    if (ours) interrupt = undefined;
    if (ours && onInterrupted()) return;
    open = false;
    input?.end();
    onResult(event.error === undefined ? { pending: waiting.size } : { error: event.error, pending: waiting.size });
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

  const write = (to: Writable, text: string, taken?: () => void) => {
    const uuid = randomUUID();
    waiting.set(uuid, taken);
    to.write(userLine(text, uuid));
  };

  return {
    send(text, taken) {
      if (!open || input === null || !input.writable) return false;
      write(input, text, taken);
      return true;
    },
    cutIn(texts) {
      if (!open || input === null || !input.writable) return false;
      if (interrupt === undefined) {
        interrupt = { id: randomUUID(), acknowledged: false };
        input.write(interruptLine(interrupt.id));
      }
      for (const { text, taken } of texts) write(input, text, taken);
      return true;
    },
    release() {
      open = false;
      reading = false;
      input?.destroy();
      output?.destroy();
    },
  };
}
