import { spawn } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { taskName } from "../core/index.js";
import { settingValue, type NotifyEvent } from "../core/settings.js";

const MESSAGE_MAX = 120;

// The script takes the text as arguments: it is the agent's text, never pasted into the script.
const OSASCRIPT_ARGS = ["-e", "on run {t, m}", "-e", "display notification m with title t", "-e", "end run"];

/** What a notification is of: an event of `notify.events`, or `test`, which is no choice of that option. */
export type NotificationEvent = NotifyEvent | "test";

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
  event: NotificationEvent;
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
  event: NotificationEvent;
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
function notifier(
  command: string | undefined,
  platform: string = process.platform,
  system: string = "osascript",
): { program: string; args: string[] } | undefined {
  if (command) return { program: command, args: [] };
  if (platform === "darwin") return { program: system, args: OSASCRIPT_ARGS };
  return undefined;
}

// Starts the notifier with the notification's texts and facts; `failed` is told why it did not work, `done` when it exited well.
function run(
  target: { program: string; args: string[] },
  n: Notification,
  failed: (why: string) => void,
  done: () => void,
): void {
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
      if (code === 0) done();
      else failed(code !== null ? `exit code ${code}` : `killed by ${signal}`);
    });
    child.unref();
  } catch (err) {
    failed((err as Error).message);
  }
}

/** How long a test notification waits for the notifier to exit. */
export const TEST_WAIT_MS = 5000;

/** What a test notification came to, in words for the Settings screen. */
export interface TestResult {
  /** True when the notifier ran and exited with 0. */
  sent: boolean;
  /** One line: which notifier was used, or why nothing was sent or what failed. */
  message: string;
}

/**
 * Sends one notification through the notifier a real event would use and waits (at most
 * `waitMs`) for it to exit, to say what happened. It skips `notify.events`, not `notify.enabled`.
 */
export function sendTest(
  settings: NotifySettings,
  n: Notification,
  /** `waitMs`: the time limit; `platform` and `system`: the platform and the program standing for `osascript`, which tests replace. */
  { waitMs = TEST_WAIT_MS, platform, system }: { waitMs?: number; platform?: string; system?: string } = {},
): Promise<TestResult> {
  if (!settings.enabled) {
    return Promise.resolve({
      sent: false,
      message: "Notifications are off, so nothing was sent. Turn them on with `attn config set notify.enabled on` (and unset ATTN_NOTIFY=off in the daemon's environment if it is set).",
    });
  }
  const target = notifier(settings.command, platform, system);
  if (target === undefined) {
    return Promise.resolve({
      sent: false,
      message: "Nothing can be sent: this system has no built-in notifier (only macOS has one) and no notify.command is set. Set one with `attn config set notify.command <program>`.",
    });
  }
  const name = settings.command ? target.program : "osascript";
  return new Promise((resolve) => {
    let over = false;
    const finish = (result: TestResult) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ sent: false, message: `${name} did not exit within ${Math.round(waitMs / 1000)} seconds, so it is not known whether it worked.` }),
      waitMs,
    );
    run(
      target,
      n,
      (why) => finish({ sent: false, message: `${name} failed — ${why}` }),
      () =>
        finish({
          sent: true,
          message: settings.command
            ? `Sent through ${name} (your notify.command), which exited with 0.`
            : "Handed to the system's notifier (osascript), which exited with 0. attn cannot tell whether the banner was shown: macOS may need to allow notifications from Script Editor.",
        }),
    );
  });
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
    if (!now.enabled || !(now.events as readonly string[]).includes(n.event)) return;
    const target = notifier(now.command);
    if (target === undefined) return;
    const failed = (why: string) => {
      if (told) return;
      told = true;
      say(`Notifications: ${target.program} failed — ${why}`);
    };
    run(target, n, failed, () => {});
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
