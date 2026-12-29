import { useEffect, useRef, useSyncExternalStore } from "react";
import { ApiError, isNoKey, nextNotifications } from "./api.js";

/** The icon of every notification the page shows (`web/public`). */
export const NOTIFICATION_ICON = "/notification-icon.png";

/** The name of the Web Lock held by the one tab of this browser that shows notifications. */
export const LOCK_NAME = "sameboard-notifications";

/** Fired on the window when the Settings screen got an answer to its permission request. */
export const PERMISSION_EVENT = "sameboard-notification-permission";

/** The browser's state for this page's notifications, in the words of the Settings screen. */
export type PermissionState = "allowed" | "blocked" | "not asked" | "not supported";

export function permissionState(): PermissionState {
  if (typeof Notification === "undefined") return "not supported";
  switch (Notification.permission) {
    case "granted":
      return "allowed";
    case "denied":
      return "blocked";
    default:
      return "not asked";
  }
}

/**
 * Whether this browser is listening to the daemon for notifications, as the tab's hook knows it:
 * this tab holds the request open, another tab of this browser does (this one waits for the lock),
 * or why none can.
 */
export type Listening =
  | { state: "listening" }
  | { state: "other tab" }
  | { state: "not allowed" }
  | { state: "not supported" }
  | { state: "no key" }
  | { state: "failing"; status: number | undefined; reason: string }
  | { state: "starting" };

let listening: Listening = { state: "starting" };
const listeners = new Set<() => void>();

/** Says how this browser listens now; the hook's to call, and tests'. */
export function setListening(next: Listening): void {
  if (JSON.stringify(next) === JSON.stringify(listening)) return;
  listening = next;
  for (const listener of listeners) listener();
}

/** The listening state of this tab's hook, for the Settings screen. */
export function useListening(): Listening {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => listening,
  );
}

/** Puts the listening state back to its start: for tests. */
export function resetListening(): void {
  setListening({ state: "starting" });
}

/**
 * Shows one notification and resolves true once the browser fired its `show` event; false on
 * `error`, on a throw, or when `show` has not come within `ms`. Only `show` says the browser
 * showed it: construction alone may come to nothing.
 */
function showOne(title: string, options: NotificationOptions, ms: number, onclick: (n: Notification) => void): Promise<boolean> {
  return new Promise((resolve) => {
    let notification: Notification;
    try {
      notification = new Notification(title, options);
    } catch {
      return resolve(false);
    }
    const timer = setTimeout(() => settle(false), Math.max(0, ms));
    function settle(shown: boolean) {
      clearTimeout(timer);
      notification.removeEventListener("show", onShow);
      notification.removeEventListener("error", onError);
      resolve(shown);
    }
    const onShow = () => settle(true);
    const onError = () => settle(false);
    notification.addEventListener("show", onShow);
    notification.addEventListener("error", onError);
    notification.onclick = () => onclick(notification);
  });
}

const granted = () => typeof Notification !== "undefined" && Notification.permission === "granted";

const RETRY_MS = 2000;
const PERMISSION_CHECK_MS = 3000;
const NO_KEY_RETRY_MS = 60_000;

// Resolves after `ms`, or at once when `signal` aborts.
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

// Resolves once the permission is allowed, checked when the Settings screen asked for it, when the browser says it changed, and every few seconds.
function untilGranted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (granted() || signal.aborted) return resolve();
    const check = () => {
      if (!granted() && !signal.aborted) return;
      clearInterval(timer);
      window.removeEventListener(PERMISSION_EVENT, check);
      signal.removeEventListener("abort", check);
      resolve();
    };
    const timer = setInterval(check, PERMISSION_CHECK_MS);
    window.addEventListener(PERMISSION_EVENT, check);
    signal.addEventListener("abort", check);
    void navigator.permissions
      ?.query({ name: "notifications" })
      .then((status) => status.addEventListener("change", check))
      .catch(() => {});
  });
}

const newTabId = () => (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : String(Math.random()).slice(2));

/**
 * Shows the daemon's notifications through the browser's Notifications API while this tab
 * is open, on every screen, hidden or not; a click brings the tab forward on the
 * notification's path (`go`). Only while the permission is allowed, and only in the tab that
 * holds the Web Lock `sameboard-notifications`, so that a browser with several tabs shows each once.
 * The tab holds a keyed request open (`POST /api/notify/next`), the next one sent from the
 * previous one's answer, carrying what it showed; a failed one is retried after a pause.
 */
export function useBrowserNotifications(go: (path: string) => void): void {
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (typeof Notification === "undefined") {
      setListening({ state: "not supported" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;

    const serve = async () => {
      let tab = newTabId();
      let shown: number[] = [];
      // A permission withdrawn drops the request held now, so that the daemon stops counting this tab at once.
      let current: AbortController | undefined;
      const withdrawn = () => {
        if (!granted()) current?.abort();
      };
      const status = await navigator.permissions?.query({ name: "notifications" }).catch(() => undefined);
      status?.addEventListener("change", withdrawn);
      window.addEventListener(PERMISSION_EVENT, withdrawn);
      try {
        while (!signal.aborted && granted()) {
          current = new AbortController();
          const sentAt = performance.now();
          let answer;
          // Listening from the moment the request is sent; a failure says otherwise.
          if (listening.state !== "failing" && listening.state !== "no key") setListening({ state: "listening" });
          try {
            answer = await nextNotifications({ tab, shown }, AbortSignal.any([signal, current.signal]));
          } catch (err) {
            if (signal.aborted || !granted()) return;
            setListening(
              isNoKey(err)
                ? { state: "no key" }
                : { state: "failing", status: err instanceof ApiError ? err.status : undefined, reason: err instanceof Error ? err.message : String(err) },
            );
            // Without the page's key nothing will change until the page is opened with it: ask rarely.
            if (isNoKey(err)) await pause(NO_KEY_RETRY_MS, signal);
            // A tab back after a failure is a new one: it shows nothing older than its return.
            tab = newTabId();
            shown = [];
            await pause(RETRY_MS, signal);
            continue;
          }
          setListening({ state: "listening" });
          shown = [];
          const showing: Promise<void>[] = [];
          for (const n of answer.notifications) {
            // Too late (counted from when the request was sent, so never later than the daemon's own limit):
            // the daemon may have handed it to the system's notifier.
            if (performance.now() - sentAt > n.showWithinMs || !granted()) continue;
            const options: NotificationOptions & { renotify?: boolean } = {
              body: n.message,
              tag: n.tag,
              icon: NOTIFICATION_ICON,
              // A second notification of the same task replaces the first and is news.
              renotify: true,
            };
            // Acknowledged only on the browser's `show`, within the time it may still be shown:
            // otherwise the daemon falls back to the system's notifier.
            showing.push(
              showOne(n.title, options, n.showWithinMs - (performance.now() - sentAt), (notification) => {
                window.focus();
                goRef.current(n.path);
                notification.close();
              }).then((ok) => {
                if (ok) shown.push(n.id);
              }),
            );
          }
          await Promise.all(showing);
        }
      } finally {
        status?.removeEventListener("change", withdrawn);
        window.removeEventListener(PERMISSION_EVENT, withdrawn);
      }
    };

    void (async () => {
      while (!signal.aborted) {
        if (!granted()) setListening({ state: "not allowed" });
        await untilGranted(signal);
        if (signal.aborted) return;
        try {
          if (navigator.locks !== undefined) {
            // Another tab of this browser holds the lock: it is the one listening.
            const held = await navigator.locks.query?.().catch(() => undefined);
            if (held?.held?.some((l) => l.name === LOCK_NAME)) setListening({ state: "other tab" });
            await navigator.locks.request(LOCK_NAME, { signal }, serve);
          } else await serve();
        } catch {
          // Aborted while waiting for the lock: the tab is going.
        }
        if (!granted()) {
          setListening({ state: "not allowed" });
          continue;
        }
        await pause(RETRY_MS, signal);
      }
    })();
    return () => controller.abort();
  }, []);
}
