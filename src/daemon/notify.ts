import { spawn } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { taskName } from "../core/index.js";
import { settingValue, type NotifyEvent } from "../core/settings.js";

const MESSAGE_MAX = 120;

// The script takes the text as arguments: it is the agent's text, never pasted into the script.
const OSASCRIPT_ARGS = ["-e", "on run {t, m}", "-e", "display notification m with title t", "-e", "end run"];

export type NotifyKind = "question" | "plan" | "handback";

const KIND_TEXT: Record<NotifyKind, string> = {
  question: "Question",
  plan: "Plan to approve",
  handback: "Hand-back to check",
};

/**
 * What one notification says: the texts for the system's notifier and the facts a
 * `notify.command` reads. Never holds the page's key.
 */
export interface Notification {
  event: NotifyEvent;
  title: string;
  message: string;
  /** `project#number`; empty for an event of no task. */
  task: string;
  taskName: string;
  /** Only for an ask; empty otherwise. */
  kind: NotifyKind | "";
  /** The page's address for it, without the key; empty when the daemon serves no page. */
  url: string;
}

/** A notification of a task: its title is the task, its message starts with what happened. */
export function taskNotification(
  task: { id: number; project: string; title: string | null; description: string },
  fields: { event: NotifyEvent; lead: string; text: string; kind?: NotifyKind; pageUrl?: string },
): Notification {
  const name = taskName(task);
  return {
    event: fields.event,
    title: `${task.project}#${task.id} ${name}`,
    message: `${fields.lead} — ${firstLine(fields.text)}`,
    task: `${task.project}#${task.id}`,
    taskName: name,
    kind: fields.kind ?? "",
    url: fields.pageUrl === undefined ? "" : `${fields.pageUrl}/tasks/${task.id}`,
  };
}

/** A notification of no task: its title, message and event, and the page's screen it links to (`/attention`). */
export function plainNotification(fields: {
  event: NotifyEvent;
  title: string;
  message: string;
  pageUrl?: string;
  screen?: string;
}): Notification {
  return {
    event: fields.event,
    title: fields.title,
    message: fields.message,
    task: "",
    taskName: "",
    kind: "",
    url: fields.pageUrl === undefined ? "" : `${fields.pageUrl}${fields.screen ?? ""}`,
  };
}

/** The notification of an ask recorded, or of one its lead passed on. */
export function askNotice(
  task: Parameters<typeof taskNotification>[0],
  kind: NotifyKind,
  text: string,
  passedOn: boolean,
  pageUrl: string | undefined,
): Notification {
  const said = KIND_TEXT[kind];
  const lead = passedOn ? `Passed on by its lead: ${said.toLowerCase()}` : said;
  return taskNotification(task, { event: "ask", lead, text, kind, pageUrl });
}

/** The first non-empty line of a text, cut at 120 characters. */
export function firstLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  return Array.from(line).slice(0, MESSAGE_MAX).join("");
}

/** What the options say about notifications, read at each notification. */
export interface NotifySettings {
  enabled: boolean;
  events: readonly NotifyEvent[];
  /** The program that replaces the system's notifier; undefined: the system's. */
  command: string | undefined;
}

// The program to run and the arguments before the title and the message, or undefined for none:
// the option notify.command replaces the notifier, macOS has one by default.
function notifier(command: string | undefined): { program: string; args: string[] } | undefined {
  if (command) return { program: command, args: [] };
  if (process.platform === "darwin") return { program: "osascript", args: OSASCRIPT_ARGS };
  return undefined;
}

/**
 * A function that shows a system notification: its title and message, and the facts in the
 * environment of the notifier, whichever it is (only `notify.command` is meant to read them). It never throws and never waits for the notifier; the first failure of a notifier
 * is said once through `say`, later ones are silent.
 */
export function createNotifier(
  say: (message: string) => void,
  settings: () => NotifySettings,
): (notification: Notification) => void {
  let told = false;
  return (n) => {
    const now = settings();
    if (!now.enabled || !now.events.includes(n.event)) return;
    const target = notifier(now.command);
    if (target === undefined) return;
    const failed = (why: string) => {
      if (told) return;
      told = true;
      say(`Notifications: ${target.program} failed — ${why}`);
    };
    try {
      const child = spawn(target.program, [...target.args, n.title, n.message], {
        stdio: "ignore",
        env: {
          ...process.env,
          ATTN_NOTIFY_EVENT: n.event,
          ATTN_NOTIFY_TASK: n.task,
          ATTN_NOTIFY_TASK_NAME: n.taskName,
          ATTN_NOTIFY_KIND: n.kind,
          ATTN_NOTIFY_URL: n.url,
        },
      });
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

/** The notification options as they act now: the daemon's variables over the stored values. */
export function notifySettings(db: DatabaseSync, variables: Record<string, string>): NotifySettings {
  const read = (key: string) => settingValue(db, key, { level: "user" }, variables).value;
  const command = read("notify.command");
  return {
    enabled: read("notify.enabled") !== false,
    events: read("notify.events") as NotifyEvent[],
    command: typeof command === "string" ? command : undefined,
  };
}
