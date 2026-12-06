import { spawn } from "node:child_process";
import { env } from "../core/env.js";

const MESSAGE_MAX = 120;

// The script takes the text as arguments: it is the agent's text, never pasted into the script.
const OSASCRIPT_ARGS = ["-e", "on run {t, m}", "-e", "display notification m with title t", "-e", "end run"];

// The ask's id is the label `attn ask show` takes.
export const askTitle = (taskId: number, label: string) => `Attn — task ${taskId} needs you (ask ${label})`;
export const failureTitle = (taskId: number) => `Attn — task ${taskId} failed`;
export const dismissalTitle = (taskId: number) => `Attn — task ${taskId}: approval dismissed`;

/** The first non-empty line of a text, cut at 120 characters. */
export function firstLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  return Array.from(line).slice(0, MESSAGE_MAX).join("");
}

// The program to run and the arguments before the title and the message, or undefined for none:
// ATTN_NOTIFY=off disables, ATTN_NOTIFY_CMD replaces the notifier, macOS has one by default.
function notifier(): { program: string; args: string[] } | undefined {
  if (env("NOTIFY") === "off") return undefined;
  const custom = env("NOTIFY_CMD");
  if (custom) return { program: custom, args: [] };
  if (process.platform === "darwin") return { program: "osascript", args: OSASCRIPT_ARGS };
  return undefined;
}

/**
 * A function that shows a system notification: a title, and the first line of a text as the
 * message. It never throws and never waits for the notifier; the first failure of a notifier
 * is said once through `say`, later ones are silent.
 */
export function createNotifier(say: (message: string) => void): (title: string, text: string) => void {
  let told = false;
  return (title, text) => {
    const target = notifier();
    if (target === undefined) return;
    const failed = (why: string) => {
      if (told) return;
      told = true;
      say(`Notifications: ${target.program} failed — ${why}`);
    };
    try {
      const child = spawn(target.program, [...target.args, title, firstLine(text)], { stdio: "ignore" });
      child.on("error", (err) => failed(err.message));
      child.on("exit", (code, signal) => {
        if (code !== 0) failed(code !== null ? `exit code ${code}` : `killed by ${signal}`);
      });
      child.unref();
    } catch (err) {
      failed((err as Error).message);
    }
  };
}
