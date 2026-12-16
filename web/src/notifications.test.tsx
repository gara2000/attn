import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { BrowserNotice } from "./api.js";
import { PERMISSION_EVENT, resetListening, useBrowserNotifications, useListening, type Listening } from "./notifications.js";

/** What the page shows, through a stand-in for the browser's Notification, which jsdom lacks. */
let shown: { title: string; options: NotificationOptions & { renotify?: boolean }; onclick: (() => void) | null }[];
let permission: NotificationPermission;
/** Every request the hook sent: its body. */
let requests: { tab: string; shown: number[] }[];
/** The answers to give, one per request; past the list, a request is held until aborted. */
let answers: BrowserNotice[][];
/** How many held requests were aborted. */
let aborted: number;
/** What the browser does with each notification after its construction: fire `show`, fire `error`, or nothing. */
let outcome: "show" | "error" | "none";

const notice = (id: number, more: Partial<BrowserNotice> = {}): BrowserNotice => ({
  id,
  title: "demo#1 Fruit",
  message: "Question — tea?",
  path: "/tasks/1",
  tag: "demo#1",
  showWithinMs: 3500,
  ...more,
});

beforeEach(() => {
  shown = [];
  permission = "granted";
  requests = [];
  answers = [];
  aborted = 0;
  outcome = "show";
  resetListening();
  vi.spyOn(window, "focus").mockImplementation(() => {});
  vi.stubGlobal(
    "Notification",
    class extends EventTarget {
      static get permission() {
        return permission;
      }
      onclick: (() => void) | null = null;
      constructor(title: string, options: NotificationOptions) {
        super();
        shown.push({ title, options, onclick: null });
        const entry = shown.at(-1)!;
        Object.defineProperty(this, "onclick", { set: (f: () => void) => (entry.onclick = f), get: () => entry.onclick });
        // As a browser does, the event comes after the constructor returned.
        const happens = outcome;
        if (happens !== "none") setTimeout(() => this.dispatchEvent(new Event(happens)), 5);
      }
      close() {}
    },
  );
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    expect(path).toBe("/api/notify/next");
    requests.push(JSON.parse(init.body as string));
    const answer = answers[requests.length - 1];
    if (answer !== undefined) return Promise.resolve(Response.json({ notifications: answer }));
    return new Promise((_, reject) => init.signal!.addEventListener("abort", () => (aborted++, reject(new DOMException("aborted", "AbortError")))));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The listening state the Settings screen would read, as last rendered. */
let heard: Listening;
function Tab({ go }: { go: (path: string) => void }) {
  useBrowserNotifications(go);
  heard = useListening();
  return null;
}

describe("useBrowserNotifications", () => {
  it("shows what the daemon hands it with its tag, icon and renotify, says so on its next request, and a click goes to its path", async () => {
    answers = [[notice(1)], [notice(2, { message: "Question — coffee?" }), notice(3, { tag: "demo#2", title: "demo#2 Veg", path: "/tasks/2" })]];
    const go = vi.fn();
    render(<Tab go={go} />);
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(requests.map((r) => r.shown)).toEqual([[], [1], [2, 3]]);
    expect(new Set(requests.map((r) => r.tab)).size).toBe(1);
    // The same task's second notification has the same tag, so it replaces the first, and renotify, so it is news.
    expect(shown.map((s) => [s.title, s.options.body, s.options.tag, s.options.icon, s.options.renotify])).toEqual([
      ["demo#1 Fruit", "Question — tea?", "demo#1", "/notification-icon.png", true],
      ["demo#1 Fruit", "Question — coffee?", "demo#1", "/notification-icon.png", true],
      ["demo#2 Veg", "Question — tea?", "demo#2", "/notification-icon.png", true],
    ]);
    shown[2]!.onclick!();
    expect(go).toHaveBeenCalledWith("/tasks/2");
    expect(window.focus).toHaveBeenCalled();
  });

  it("neither shows nor acknowledges a notification past the time it may be shown", async () => {
    answers = [[notice(1, { showWithinMs: -1 }), notice(2)]];
    render(<Tab go={() => {}} />);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(shown.map((s) => s.options.body)).toEqual(["Question — tea?"]);
    expect(shown).toHaveLength(1);
    expect(requests[1]!.shown).toEqual([2]);
  });

  it("acknowledges a notification only once the browser fired its show event: not on error, not when none comes in time", async () => {
    outcome = "error";
    answers = [[notice(1)]];
    render(<Tab go={() => {}} />);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(shown).toHaveLength(1);
    expect(requests[1]!.shown).toEqual([]);
    cleanup();

    outcome = "none";
    requests = [];
    answers = [[notice(2, { showWithinMs: 200 })]];
    render(<Tab go={() => {}} />);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.shown).toEqual([]);
  });

  it("sends no request while the permission is not allowed, and drops its held request and sends no more once it is withdrawn", async () => {
    permission = "default";
    render(<Tab go={() => {}} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(requests).toHaveLength(0);
    permission = "granted";
    window.dispatchEvent(new Event(PERMISSION_EVENT));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    permission = "denied";
    window.dispatchEvent(new Event(PERMISSION_EVENT));
    await vi.waitFor(() => expect(aborted).toBe(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(requests).toHaveLength(1);
  });

  it("says whether it is listening: not while the permission is not allowed, then listening once its request is sent", async () => {
    permission = "default";
    render(<Tab go={() => {}} />);
    await vi.waitFor(() => expect(heard).toEqual({ state: "not allowed" }));
    permission = "granted";
    window.dispatchEvent(new Event(PERMISSION_EVENT));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(heard).toEqual({ state: "listening" });
  });

  it("says why it is not listening: no page key, or the request failing with its status", async () => {
    let status = 401;
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ error: "no" }, { status })));
    render(<Tab go={() => {}} />);
    await vi.waitFor(() => expect(heard).toEqual({ state: "no key" }));
    cleanup();
    status = 500;
    resetListening();
    render(<Tab go={() => {}} />);
    await vi.waitFor(() => expect(heard).toMatchObject({ state: "failing", status: 500 }));
  });
});
