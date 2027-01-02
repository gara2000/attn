import { spawn } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { taskName } from "../core/index.js";
import { settingValue, type NotifyEvent } from "../core/settings.js";
import type { BrowserNotices } from "./browser-notices.js";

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
  /** The ask's entry id, for an ask only: what the phone's outbox needs. Never passed to `notify.command`. */
  askId?: number;
}

/** A notification of a task: its title is the task, its message starts with what happened. */
export function taskNotification(
  task: { id: number; project: string; title: string | null; description: string },
  fields: { event: NotifyEvent; lead: string; text: string; kind?: NotifyKind; pageUrl?: string; askId?: number },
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
    ...(fields.askId === undefined ? {} : { askId: fields.askId }),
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
  passedOn: boolean | "sameboard",
  pageUrl: string | undefined,
  askId?: number,
): Notification {
  const said = KIND_TEXT[kind];
  // `sameboard`: passed on by sameboard, its lead having left it after two send-backs (task 499).
  const lead = passedOn === "sameboard" ? `Passed on by sameboard: ${said.toLowerCase()}` : passedOn ? `Passed on by its lead: ${said.toLowerCase()}` : said;
  return taskNotification(task, { event: "ask", lead, text, kind, pageUrl, askId });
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

/** Where a notification can go besides a `notify.command`: an open tab of the page, and the system's notifier (`osascript` on macOS), which tests replace. */
export interface Channels {
  browser?: BrowserNotices;
  /** The phone's outbox: told the id of an ask chosen for it (the core decides whether a phone is paired and `phone.asks` is on). */
  phone?: { queue(askId: number): void };
  platform?: string;
  system?: string;
}

type Target = { program: string; args: string[] };

// The system's notifier, or undefined: macOS has one by default. Used only when no notify.command is set.
function systemNotifier({ platform = process.platform, system = "osascript" }: Channels): Target | undefined {
  return platform === "darwin" ? { program: system, args: OSASCRIPT_ARGS } : undefined;
}

/**
 * Which notifiers a notification goes to (decision 6): the phone, for an ask; a `notify.command` always runs when set;
 * an open tab that can show them is offered it; the system's notifier runs only with no
 * command, and only when no tab showed it.
 */
function choose(settings: NotifySettings, n: Notification, channels: Channels): { command?: Target; tab: boolean; system?: Target; phone: boolean } {
  return {
    // The phone is the ask's destination whatever `notify.enabled` and `notify.events` say (ADR 0017, decision 6): only `phone.asks` governs it.
    phone: n.event === "ask" && n.askId !== undefined && channels.phone !== undefined,
    command: settings.command ? { program: settings.command, args: [] } : undefined,
    tab: channels.browser !== undefined && n.url !== "" && channels.browser.connected(),
    system: settings.command ? undefined : systemNotifier(channels),
  };
}

// Starts the notifier with the notification's texts and facts; `failed` is told why it did not work, `done` when it exited well.
function run(
  target: Target,
  n: Notification,
  failed: (why: string) => void,
  done: () => void,
): void {
  try {
    const child = spawn(target.program, [...target.args, n.title, n.message], {
      stdio: "ignore",
      env: {
        ...process.env,
        SAMEBOARD_NOTIFY_EVENT: n.event,
        SAMEBOARD_NOTIFY_TASK: n.task,
        SAMEBOARD_NOTIFY_TASK_NAME: n.taskName,
        SAMEBOARD_NOTIFY_KIND: n.kind,
        SAMEBOARD_NOTIFY_URL: n.url,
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

// Runs a notifier and waits (at most `waitMs`) for it to exit: whether it worked, and in what words.
function runAndWait(target: Target, n: Notification, name: string, waitMs: number, worked: string): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    let over = false;
    const finish = (result: { ok: boolean; text: string }) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, text: `${name} did not exit within ${Math.round(waitMs / 1000)} seconds, so it is not known whether it worked.` }),
      waitMs,
    );
    run(target, n, (why) => finish({ ok: false, text: `${name} failed — ${why}` }), () => finish({ ok: true, text: worked }));
  });
}

/** How long a test notification waits for the notifier to exit. */
export const TEST_WAIT_MS = 5000;

/** What to look at when a browser's notification does not appear: the browser's confirmation does not prove a banner. */
export const BROWSER_CHECK =
  "If no banner appeared, allow this browser in macOS System Settings › Notifications and check that no Focus mode is on: the browser confirms a notification it hands to the system, not that the system showed it.";
/** The test's words when an open tab showed it. */
export const TAB_SHOWN = `Shown by an open tab of this page: the browser confirmed it. ${BROWSER_CHECK}`;
/** The test's words when the system's notifier was not used because a tab showed it. */
export const TAB_SHOWN_NO_SYSTEM = `Shown by an open tab of this page: the browser confirmed it, so osascript was not used. ${BROWSER_CHECK}`;
/** The test's words when a tab was connected but the browser did not confirm it in time. */
export const TAB_SILENT =
  "An open tab of this page was given it, but the browser did not confirm showing it within 5 seconds. Check that this browser is allowed in macOS System Settings › Notifications and that no Focus mode is on.";
const SYSTEM_SENT =
  "Handed to the system's notifier (osascript), which exited with 0. sameboard cannot tell whether the banner was shown: macOS may need to allow notifications from Script Editor.";

/** What a test notification came to, in words for the Settings screen. */
export interface TestResult {
  /** True when a notifier took it: a command exited with 0, a tab showed it, or the system's notifier exited with 0. */
  sent: boolean;
  /** True when an open tab of the page showed it. */
  tab: boolean;
  /** One line: which notifiers were used, or why nothing was sent or what failed. */
  message: string;
}

/**
 * Sends one notification the way a real event goes and waits to say what happened: the
 * command (at most `waitMs` for its exit), the tab's acknowledgement (at most `ACK_MS` of
 * `browser-notices.ts`), and the system's notifier when no tab showed it (at most `waitMs`).
 * It skips `notify.events`, not `notify.enabled`.
 */
export async function sendTest(
  settings: NotifySettings,
  n: Notification,
  /** `waitMs`: the time limit of a notifier's exit; the channels as `createNotifier` takes them. */
  { waitMs = TEST_WAIT_MS, ...channels }: { waitMs?: number } & Channels = {},
): Promise<TestResult> {
  if (!settings.enabled) {
    return {
      sent: false,
      tab: false,
      message: "Notifications are off, so nothing was sent. Turn them on with `sameboard config set notify.enabled on` (and unset SAMEBOARD_NOTIFY=off in the daemon's environment if it is set).",
    };
  }
  const chosen = choose(settings, n, channels);
  if (chosen.command === undefined && chosen.system === undefined && !chosen.tab) {
    return {
      sent: false,
      tab: false,
      message:
        "Nothing can be sent: this system has no built-in notifier (only macOS has one), no notify.command is set, and no tab of the page can show notifications. Allow notifications in this browser above, or set a command with `sameboard config set notify.command <program>`.",
    };
  }
  const command = chosen.command
    ? runAndWait(chosen.command, n, chosen.command.program, waitMs, `Sent through ${chosen.command.program} (your notify.command), which exited with 0.`)
    : undefined;
  const tab = chosen.tab && channels.browser !== undefined ? await channels.browser.offer(n) : false;
  const parts: { ok: boolean; text: string }[] = [];
  if (command !== undefined) parts.push(await command);
  if (tab) parts.push({ ok: true, text: chosen.system !== undefined ? TAB_SHOWN_NO_SYSTEM : TAB_SHOWN });
  else if (chosen.tab && chosen.system === undefined) parts.push({ ok: false, text: TAB_SILENT });
  if (!tab && chosen.system !== undefined) {
    const sent = await runAndWait(chosen.system, n, "osascript", waitMs, SYSTEM_SENT);
    parts.push(chosen.tab ? { ...sent, text: `${TAB_SILENT} ${sent.text}` } : sent);
  }
  // Sent when any notifier took it: red is for nothing having been sent.
  return { sent: parts.some((p) => p.ok), tab, message: parts.map((p) => p.text).join(" ") };
}

/**
 * A function that sends a notification: its title and message, and the facts in the
 * environment of the notifier, whichever it is (only `notify.command` is meant to read them).
 * A command runs when set; an open tab is offered it; the system's notifier runs with no
 * command when no tab showed it (at most `ACK_MS` later when a tab was connected). It never
 * throws and never waits; the first failure of a notifier is said once through `say`, later ones are silent.
 */
export function createNotifier(
  say: (message: string) => void,
  settings: () => NotifySettings,
  channels: Channels = {},
): (notification: Notification) => void {
  let told = false;
  return (n) => {
    const now = settings();
    const chosen = choose(now, n, channels);
    // Before the filters of `notify.enabled` and `notify.events`, which act on the other destinations only; a failure never reaches them.
    if (chosen.phone && n.askId !== undefined) {
      try {
        channels.phone?.queue(n.askId);
      } catch (err) {
        say(`Telegram: an ask could not be queued for the phone — ${(err as Error).message}`);
      }
    }
    if (!now.enabled || !(now.events as readonly string[]).includes(n.event)) return;
    const start = (target: Target) =>
      run(
        target,
        n,
        (why) => {
          if (told) return;
          told = true;
          say(`Notifications: ${target.program} failed — ${why}`);
        },
        () => {},
      );
    if (chosen.command !== undefined) start(chosen.command);
    const system = chosen.system;
    if (chosen.tab && channels.browser !== undefined) {
      void channels.browser
        .offer(n)
        .catch(() => false)
        .then((shown) => {
          if (!shown && system !== undefined) start(system);
        });
    } else if (system !== undefined) start(system);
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
