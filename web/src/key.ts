// The page's key: what says to the daemon that a request comes from a browser the developer
// opened the page in, and not from another program of this machine. It arrives once, in the
// address `sameboard status` prints (`#key=…`, which the browser sends to no server), and is kept
// in this origin's localStorage, which no page of another port reads.

import type { QueryClient } from "@tanstack/react-query";

/** The header the key travels in (`PAGE_KEY_HEADER` in the daemon). */
const HEADER = "X-Sameboard-Key";
const STORED = "sameboard.key";

/** The key this browser was given; undefined when it was given none. */
function pageKey(): string | undefined {
  try {
    return localStorage.getItem(STORED) ?? undefined;
  } catch {
    return undefined; // storage refused by the browser: every request is then refused, and the page says how to get the key
  }
}

/** The header that carries the key, to spread into a request's headers; nothing without a key. */
export function keyHeader(): Record<string, string> {
  const key = pageKey();
  return key === undefined ? {} : { [HEADER]: key };
}

/**
 * Take the key out of the address when it holds one: keep it, and leave the address as it
 * is without it, so that it is neither shown nor copied with a link. True when one was taken.
 */
export function takeKeyFromAddress(): boolean {
  const key = /^#key=([A-Za-z0-9_-]+)$/.exec(window.location.hash)?.[1];
  if (key === undefined) return false;
  try {
    localStorage.setItem(STORED, key);
  } catch {
    // kept nowhere: the page stays locked
  }
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  return true;
}

/**
 * When the address `sameboard status` prints is pasted into a tab already open, take its key and
 * forget everything asked without it: the screens showing ask again, with it, and the others
 * when they show. Invalidating would not do: a screen behind the lock whose request without
 * the key is still on its way would, shown again, wait for that request and its refusal (task 438).
 */
export function listenForKey(queryClient: QueryClient): void {
  window.addEventListener("hashchange", () => {
    if (takeKeyFromAddress()) void queryClient.resetQueries();
  });
}
