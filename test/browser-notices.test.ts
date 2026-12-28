import { describe, expect, it } from "vitest";
import { BrowserNotices, pathOf } from "../src/daemon/browser-notices.js";
import { plainNotification, taskNotification } from "../src/daemon/notify.js";

const task = { id: 12, project: "demo", title: "Fruit", description: "Pick a fruit" };
const ask = (text = "Tea or coffee?") => taskNotification(task, { event: "ask", lead: "Question", text, kind: "question", pageUrl: "http://127.0.0.1:4747" });

// A clock the test moves by hand; the timers are real but short.
function clock() {
  let t = 1_000_000;
  return { now: () => t, add: (ms: number) => (t += ms) };
}

describe("BrowserNotices", () => {
  it("is connected while a tab holds a request open and for the grace after, then not", async () => {
    const c = clock();
    const notices = new BrowserNotices({ now: c.now, holdMs: 20, graceMs: 1000 });
    expect(notices.connected()).toBe(false);
    const held = notices.next("a", []);
    expect(notices.connected()).toBe(true);
    expect(await held).toEqual([]);
    c.add(999);
    expect(notices.connected()).toBe(true);
    c.add(1);
    expect(notices.connected()).toBe(false);
  });

  it("offers nothing when no tab is connected or the notification has no page address", async () => {
    const notices = new BrowserNotices();
    expect(await notices.offer(ask())).toBe(false);
    const held = notices.next("a", [], AbortSignal.timeout(50));
    expect(await notices.offer(taskNotification(task, { event: "ask", lead: "Question", text: "x" }))).toBe(false);
    await held;
  });

  it("hands a notification to the held request, with its path, tag and time limit, and resolves true once the tab says it showed it", async () => {
    const c = clock();
    const notices = new BrowserNotices({ now: c.now, ackMs: 4000 });
    const held = notices.next("a", []);
    const offered = notices.offer(ask());
    const [n] = await held;
    expect(n).toEqual({ id: n!.id, title: "demo#12 Fruit", message: "Question — Tea or coffee?", path: "/tasks/12", tag: "demo#12", showWithinMs: 4000 - 1500 });
    const again = notices.next("a", [n!.id], AbortSignal.timeout(50));
    expect(await offered).toBe(true);
    await again;
  });

  it("gives up a notification no tab said it showed within the limit, and does not hand it out after", async () => {
    const notices = new BrowserNotices({ ackMs: 30 });
    const held = notices.next("a", []);
    const offered = notices.offer(ask());
    const [n] = await held;
    expect(await offered).toBe(false);
    // Its acknowledgement too late changes nothing, and nothing else is handed out.
    expect(await notices.next("a", [n!.id], AbortSignal.timeout(20))).toEqual([]);
  });

  it("hands each notification to one tab only", async () => {
    const notices = new BrowserNotices({ ackMs: 200 });
    const a = notices.next("a", []);
    const b = notices.next("b", [], AbortSignal.timeout(80));
    void notices.offer(ask());
    expect((await a).length).toBe(1);
    expect(await b).toEqual([]);
  });

  it("gives a tab nothing queued before it connected, nor before its return after a silence", async () => {
    const c = clock();
    const notices = new BrowserNotices({ now: c.now, graceMs: 1000, ackMs: 200 });
    // Tab a is connected (its last request just ended), so the notification is queued for it.
    await notices.next("a", [], AbortSignal.abort());
    const offered = notices.offer(ask());
    c.add(10);
    expect(await notices.next("b", [], AbortSignal.timeout(30))).toEqual([]);
    c.add(2000);
    expect(await notices.next("a", [], AbortSignal.timeout(30))).toEqual([]);
    expect(await offered).toBe(false);
  });

  it("links a notification of no task by its screen, tagged by its event", async () => {
    const notices = new BrowserNotices();
    const held = notices.next("a", []);
    void notices.offer(plainNotification({ event: "quiet", title: "sameboard — all quiet", message: "2 wait", pageUrl: "http://localhost:9", screen: "/attention" }));
    const [n] = await held;
    expect({ path: n!.path, tag: n!.tag }).toEqual({ path: "/attention", tag: "quiet" });
    notices.close();
  });

  it("keeps a bounded list, giving up the oldest beyond it", async () => {
    const notices = new BrowserNotices({ keep: 2, ackMs: 1000 });
    const held = notices.next("a", []);
    const first = notices.offer(ask("1"));
    await held;
    void notices.offer(ask("2"));
    void notices.offer(ask("3"));
    expect(await first).toBe(false);
    notices.close();
  });

  it("counts from the request's arrival the time a notification may still be shown", async () => {
    const c = clock();
    const notices = new BrowserNotices({ now: c.now, ackMs: 4000, graceMs: 5000 });
    await notices.next("a", [], AbortSignal.abort());
    const offered = notices.offer(ask());
    c.add(1000);
    const [n] = await notices.next("a", []);
    expect(n!.showWithinMs).toBe(4000 - 1500 - 1000);
    notices.close();
    expect(await offered).toBe(false);
  });

  it("stops counting a tab whose held request is dropped at once, without the grace, and gives up what no tab took", async () => {
    const notices = new BrowserNotices({ graceMs: 60_000, ackMs: 60_000 });
    const controller = new AbortController();
    const held = notices.next("a", [], controller.signal);
    expect(notices.connected()).toBe(true);
    controller.abort();
    expect(await held).toEqual([]);
    expect(notices.connected()).toBe(false);
    expect(await notices.offer(ask())).toBe(false);
  });

  it("drops the tabs gone silent when another comes, so the list of tabs cannot grow", async () => {
    const c = clock();
    const notices = new BrowserNotices({ now: c.now, graceMs: 1000 });
    for (let i = 0; i < 50; i++) {
      await notices.next(`t${i}`, [], AbortSignal.abort());
      c.add(2000);
    }
    expect((notices as unknown as { tabs: Map<string, unknown> }).tabs.size).toBe(1);
  });

  it("answers held requests and gives up what waits on close", async () => {
    const notices = new BrowserNotices();
    const held = notices.next("a", []);
    notices.close();
    expect(await held).toEqual([]);
  });
});

describe("pathOf", () => {
  it("keeps the path of a link, never its origin", () => {
    expect(pathOf("http://127.0.0.1:4747/tasks/3")).toBe("/tasks/3");
    expect(pathOf("")).toBeUndefined();
  });
});
