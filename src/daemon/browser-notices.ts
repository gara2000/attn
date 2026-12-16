import type { Notification } from "./notify.js";

/** What a tab of the page is given to show: the notifier's texts, the path within the page, and the tag that replaces the same task's earlier one. */
export interface BrowserNotice {
  id: number;
  title: string;
  message: string;
  /** The link's path (`/tasks/12`, `/attention`, `/settings`), never its origin: a tab goes there within itself. */
  path: string;
  /** `project#number` for a task's event, else the event's name. */
  tag: string;
  /**
   * How long, in milliseconds counted from when the daemon received the request that carries it, the tab may still show it:
   * past that the daemon may have handed it to `osascript`. The tab counts from when it sent that request, which is earlier, so it errs on the side of dropping; no clock is compared.
   */
  showWithinMs: number;
}

/** How long a tab counts as connected after its last request ended. */
export const GRACE_MS = 5_000;
/** How long the daemon waits for a tab to say it showed a notification before it gives up on it. */
export const ACK_MS = 5_000;
/** How long before the daemon gives up a tab must have shown it: room for its acknowledgement to arrive. */
export const SHOW_MARGIN_MS = 1_500;
/** How long a request of a tab is held open when nothing is to be shown. */
export const HOLD_MS = 25_000;
/** How many notifications are kept, the oldest settled ones dropped first. */
export const KEEP = 20;

interface Tab {
  /** When this tab was first heard of, since its last silence: it is given nothing queued before. */
  since: number;
  /** When its last request started or ended. */
  lastSeen: number;
  /** How many of its requests are held open now. */
  open: number;
}

interface Entry {
  notice: Omit<BrowserNotice, "showWithinMs">;
  /** The daemon's time past which the tab must not show it. */
  showBy: number;
  queuedAt: number;
  takenBy?: string;
  state: "waiting" | "shown" | "given-up";
  settle(shown: boolean): void;
}

interface Waiter {
  tab: string;
  /** When the daemon received the request. */
  at: number;
  give(notices: BrowserNotice[]): void;
}

export interface BrowserNoticesOptions {
  now?: () => number;
  graceMs?: number;
  ackMs?: number;
  holdMs?: number;
  keep?: number;
}

/**
 * The tabs of the page that can show notifications, and what they are to show, in memory
 * only. A tab says it can show them by holding a keyed request open (`next`); it counts as
 * connected while one is open and for `graceMs` after. Each notification is handed to one
 * tab, which says on its next request that it showed it; one not acknowledged within `ackMs`
 * is given up, and the caller falls back to the system's notifier.
 */
export class BrowserNotices {
  private readonly now: () => number;
  private readonly graceMs: number;
  private readonly ackMs: number;
  private readonly holdMs: number;
  private readonly keep: number;
  private readonly tabs = new Map<string, Tab>();
  private entries: Entry[] = [];
  private waiters: Waiter[] = [];
  private lastId = 0;

  constructor(options: BrowserNoticesOptions = {}) {
    this.now = options.now ?? Date.now;
    this.graceMs = options.graceMs ?? GRACE_MS;
    this.ackMs = options.ackMs ?? ACK_MS;
    this.holdMs = options.holdMs ?? HOLD_MS;
    this.keep = options.keep ?? KEEP;
  }

  private live(tab: Tab): boolean {
    return tab.open > 0 || this.now() - tab.lastSeen < this.graceMs;
  }

  /** Whether a tab that can show notifications is connected now. */
  connected(): boolean {
    for (const [id, tab] of this.tabs) {
      if (this.live(tab)) return true;
      this.tabs.delete(id);
    }
    return false;
  }

  /**
   * Hands a notification to a connected tab. Resolves true once a tab said it showed it, false
   * when none is connected, the notification has no page address, or none showed it within
   * `ackMs`. Never rejects.
   */
  offer(n: Notification): Promise<boolean> {
    const path = pathOf(n.url);
    if (path === undefined || !this.connected()) return Promise.resolve(false);
    const queuedAt = this.now();
    return new Promise<boolean>((resolve) => {
      const entry: Entry = {
        notice: {
          id: ++this.lastId,
          title: n.title,
          message: n.message,
          path,
          tag: n.task || n.event,
        },
        showBy: queuedAt + this.ackMs - Math.min(SHOW_MARGIN_MS, this.ackMs / 2),
        queuedAt,
        state: "waiting",
        settle: (shown) => {
          clearTimeout(timer);
          resolve(shown);
        },
      };
      const timer = setTimeout(() => {
        if (entry.state !== "waiting") return;
        entry.state = "given-up";
        entry.settle(false);
      }, this.ackMs);
      timer.unref?.();
      this.entries.push(entry);
      this.trim();
      this.wake();
    });
  }

  /**
   * A tab's request: it says which notifications it showed since its last one, and is
   * answered with what it is to show, at once when there is something, else when something
   * comes or after `holdMs`, or empty when `signal` aborts.
   */
  next(tabId: string, shown: readonly number[], signal?: AbortSignal): Promise<BrowserNotice[]> {
    const at = this.now();
    let tab = this.tabs.get(tabId);
    // A tab back after a silence is a new one: nothing queued before its return.
    if (tab === undefined || !this.live(tab)) {
      this.connected(); // drops the tabs gone silent, so that the map cannot grow
      tab = { since: at, lastSeen: at, open: 0 };
      this.tabs.set(tabId, tab);
    }
    tab.lastSeen = at;
    for (const id of shown) {
      const entry = this.entries.find((e) => e.notice.id === id && e.takenBy === tabId);
      if (entry !== undefined && entry.state === "waiting") {
        entry.state = "shown";
        entry.settle(true);
      }
    }
    const ready = this.take(tabId, tab, at);
    if (ready.length > 0 || signal?.aborted) return Promise.resolve(ready);
    const held = tab;
    held.open++;
    return new Promise<BrowserNotice[]>((resolve) => {
      let over = false;
      const finish = (notices: BrowserNotice[]) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.waiters = this.waiters.filter((w) => w !== waiter);
        held.open--;
        held.lastSeen = this.now();
        resolve(notices);
      };
      const waiter: Waiter = { tab: tabId, at, give: finish };
      // The request was dropped (the tab closed, or stopped asking): it no longer counts, with no grace,
      // and what waits for a tab is given up at once when none is left.
      const onAbort = () => {
        finish([]);
        if (held.open === 0 && this.tabs.get(tabId) === held) this.tabs.delete(tabId);
        if (!this.connected()) this.giveUpUntaken();
      };
      const timer = setTimeout(() => finish([]), this.holdMs);
      timer.unref?.();
      signal?.addEventListener("abort", onAbort);
      this.waiters.push(waiter);
    });
  }

  /** Answers every held request, empty, and gives up every notification not yet shown. */
  close(): void {
    for (const waiter of [...this.waiters]) waiter.give([]);
    for (const entry of this.entries) {
      if (entry.state === "waiting") {
        entry.state = "given-up";
        entry.settle(false);
      }
    }
  }

  // What a tab takes: the notifications waiting, taken by no tab, queued since it connected; `at` is when its request came.
  private take(tabId: string, tab: Tab, at: number): BrowserNotice[] {
    const taken = this.entries.filter((e) => e.state === "waiting" && e.takenBy === undefined && e.queuedAt >= tab.since);
    for (const entry of taken) entry.takenBy = tabId;
    return taken.map((e) => ({ ...e.notice, showWithinMs: e.showBy - at }));
  }

  // Gives up the notifications no tab took: none is left to take them.
  private giveUpUntaken(): void {
    for (const entry of this.entries) {
      if (entry.state === "waiting" && entry.takenBy === undefined) {
        entry.state = "given-up";
        entry.settle(false);
      }
    }
  }

  // Gives what waits to one held request, the oldest first.
  private wake(): void {
    for (const waiter of [...this.waiters]) {
      const tab = this.tabs.get(waiter.tab);
      if (tab === undefined) continue;
      const notices = this.take(waiter.tab, tab, waiter.at);
      if (notices.length > 0) {
        waiter.give(notices);
        return;
      }
    }
  }

  // Keeps at most `keep`: the settled ones go first, then the oldest, given up.
  private trim(): void {
    while (this.entries.length > this.keep) {
      const settled = this.entries.findIndex((e) => e.state !== "waiting");
      const [dropped] = this.entries.splice(settled >= 0 ? settled : 0, 1);
      if (dropped !== undefined && dropped.state === "waiting") {
        dropped.state = "given-up";
        dropped.settle(false);
      }
    }
  }
}

/** The path of a notification's link, its origin left out; undefined when it has none. */
export function pathOf(url: string): string | undefined {
  if (url === "") return undefined;
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return undefined;
  }
}
