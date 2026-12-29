import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isNoKey, statusQuery, tellTask } from "./api.js";
import { keyHeader, listenForKey, takeKeyFromAddress } from "./key.js";

afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

describe("the page's key", () => {
  it("is taken from the address sameboard status prints, kept, and gone from the address", () => {
    window.history.replaceState(null, "", "/tasks/3?x=1#key=abc_DEF-123");
    expect(takeKeyFromAddress()).toBe(true);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/tasks/3?x=1");
    expect(keyHeader()).toEqual({ "X-Sameboard-Key": "abc_DEF-123" });
    // Kept for the next load, which has no key in its address.
    expect(takeKeyFromAddress()).toBe(false);
    expect(keyHeader()).toEqual({ "X-Sameboard-Key": "abc_DEF-123" });
  });

  it("leaves any other fragment alone, and sends no header without a key", () => {
    window.history.replaceState(null, "", "/docs/2#heading");
    expect(takeKeyFromAddress()).toBe(false);
    expect(window.location.hash).toBe("#heading");
    expect(keyHeader()).toEqual({});
  });

  it("goes with every request, read or write", async () => {
    localStorage.setItem("sameboard.key", "k1");
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await statusQuery.queryFn();
    await tellTask(1, "hello");
    expect(fetch.mock.calls.map(([path, init]) => [path, (init!.headers as Record<string, string>)["X-Sameboard-Key"]])).toEqual([
      ["/api/status", "k1"],
      ["/api/tasks/1/messages", "k1"],
    ]);
  });

  it("says a refusal for want of the key apart from any other", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "no key" }, { status: 401 }));
    expect(isNoKey(await statusQuery.queryFn().catch((e: unknown) => e))).toBe(true);
    vi.stubGlobal("fetch", async () => Response.json({ error: "no" }, { status: 403 }));
    expect(isNoKey(await statusQuery.queryFn().catch((e: unknown) => e))).toBe(false);
  });

  it("pasted into a tab already open, is used for a screen whose request without it was still on its way (task 438)", async () => {
    // At load the screen behind the lock asks without the key; its refusal is slow to come, and the lock shows meanwhile.
    let refuse!: () => void;
    const refused = new Promise<Response>((resolve) => (refuse = () => resolve(Response.json({ error: "no key" }, { status: 401 }))));
    vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) =>
      (init!.headers as Record<string, string>)["X-Sameboard-Key"] === undefined ? refused : Response.json({ daemon: "up" }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    listenForKey(queryClient);
    void queryClient.prefetchQuery(statusQuery);

    // The address with the key arrives, then the screen shows again and asks for its data.
    window.history.replaceState(null, "", "/#key=k1");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    const observer = new QueryObserver(queryClient, statusQuery);
    const unsubscribe = observer.subscribe(() => {});
    refuse();
    await vi.waitFor(() => expect(observer.getCurrentResult().status).not.toBe("pending"));
    unsubscribe();
    expect(observer.getCurrentResult().data).toEqual({ daemon: "up" });
  });
});

describe("the names a browser sees", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("does not read a key stored under attn.key", async () => {
    localStorage.setItem("attn.key", "old");
    expect(keyHeader()).toEqual({});
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await statusQuery.queryFn();
    expect(Object.keys((fetch.mock.calls[0]![1]!.headers ?? {}) as Record<string, string>)).not.toContain("X-Attn-Key");
  });

  it("names the lock and the event of the notifications sameboard-…", async () => {
    const { LOCK_NAME, PERMISSION_EVENT } = await import("./notifications.js");
    expect([LOCK_NAME, PERMISSION_EVENT]).toEqual(["sameboard-notifications", "sameboard-notification-permission"]);
  });
});
