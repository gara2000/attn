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
//   must stop the process to prevent that turn (`pending` in `onResult`).
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";
import type { Readable, Writable } from "node:stream";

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

/** What an output line says to the channel: the echo of an input line, the end of the turn, or nothing. */
export type OutputEvent = { kind: "echo"; uuid: string } | { kind: "result"; error?: string } | undefined;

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
  const m = parsed as { type?: unknown; isReplay?: unknown; uuid?: unknown; is_error?: unknown; result?: unknown };
  if (m.type === "user" && m.isReplay === true && typeof m.uuid === "string") return { kind: "echo", uuid: m.uuid };
  if (m.type === "result") {
    const text = m.is_error === true && typeof m.result === "string" ? m.result.replace(/\s+/g, " ").trim() : "";
    return text === "" ? { kind: "result" } : { kind: "result", error: text };
  }
  return undefined;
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
  /** Stop reading and writing: the process is gone. Lines read so far are in the log. */
  release(): void;
}

/**
 * Open the channel on an agent process just started with CHANNEL_ARGS: `input` is
 * its standard input, `output` its standard output. Every byte of output goes to
 * the file `logFd`, unchanged. `onResult` is called once, at the first result line:
 * the turn is over, the input has been closed, and later echoes are ignored.
 */
export function openChannel(
  io: { input: Writable | null; output: Readable | null },
  logFd: number,
  onResult: (result: TurnResult) => void,
): Channel {
  const { input, output } = io;
  const waiting = new Map<string, (() => void) | undefined>();
  let open = input !== null;
  let reading = true;
  let rest = "";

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

  return {
    send(text, taken) {
      if (!open || input === null || !input.writable) return false;
      const uuid = randomUUID();
      waiting.set(uuid, taken);
      input.write(userLine(text, uuid));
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
