import { useEffect, useRef } from "react";
import { isNoKey, nextNotifications } from "./api.js";

/** The icon of every notification the page shows (`web/public`). */
export const NOTIFICATION_ICON = "/notification-icon.png";

/** The name of the Web Lock held by the one tab of this browser that shows notifications. */
export const LOCK_NAME = "attn-notifications";

/** Fired on the window when the Settings screen got an answer to its permission request. */
export const PERMISSION_EVENT = "attn-notification-permission";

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
 * holds the Web Lock `attn-notifications`, so that a browser with several tabs shows each once.
 * The tab holds a keyed request open (`POST /api/notify/next`), the next one sent from the
 * previous one's answer, carrying what it showed; a failed one is retried after a pause.
 */
export function useBrowserNotifications(go: (path: string) => void): void {
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (typeof Notification === "undefined") return;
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
          try {
            answer = await nextNotifications({ tab, shown }, AbortSignal.any([signal, current.signal]));
          } catch (err) {
            if (signal.aborted || !granted()) return;
            // Without the page's key nothing will change until the page is opened with it: ask rarely.
            if (isNoKey(err)) await pause(NO_KEY_RETRY_MS, signal);
            // A tab back after a failure is a new one: it shows nothing older than its return.
            tab = newTabId();
            shown = [];
            await pause(RETRY_MS, signal);
            continue;
          }
          shown = [];
          for (const n of answer.notifications) {
            // Too late (counted from when the request was sent, so never later than the daemon's own limit):
            // the daemon may have handed it to the system's notifier.
            if (performance.now() - sentAt > n.showWithinMs || !granted()) continue;
            try {
              const options: NotificationOptions & { renotify?: boolean } = {
                body: n.message,
                tag: n.tag,
                icon: NOTIFICATION_ICON,
                // A second notification of the same task replaces the first and is news.
                renotify: true,
              };
              const notification = new Notification(n.title, options);
              notification.onclick = () => {
                window.focus();
                goRef.current(n.path);
                notification.close();
              };
              shown.push(n.id);
            } catch {
              // Not shown: not acknowledged, so the daemon falls back to the system's notifier.
            }
          }
        }
      } finally {
        status?.removeEventListener("change", withdrawn);
        window.removeEventListener(PERMISSION_EVENT, withdrawn);
      }
    };

    void (async () => {
      while (!signal.aborted) {
        await untilGranted(signal);
        if (signal.aborted) return;
        try {
          if (navigator.locks !== undefined) await navigator.locks.request(LOCK_NAME, { signal }, serve);
          else await serve();
        } catch {
          // Aborted while waiting for the lock: the tab is going.
        }
        if (!granted()) continue;
        await pause(RETRY_MS, signal);
      }
    })();
    return () => controller.abort();
  }, []);
}
