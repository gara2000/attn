import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "./App.js";
import type { OpenAskSummary, PausedSummary, TaskDetail, WaitingSummary } from "./api.js";

/** Stands in for the browser's EventSource, which jsdom lacks; `changed()` is the daemon saying something changed. */
class FakeEventSource {
  static all: FakeEventSource[] = [];
  onerror: (() => void) | null = null;
  private listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  constructor() {
    FakeEventSource.all.push(this);
  }
  addEventListener(name: string, listener: (e: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close() {}
  emit(name: string, data = "") {
    act(() => this.listeners.get(name)?.forEach((l) => l(new MessageEvent(name, { data }))));
  }
}
const changed = () => FakeEventSource.all.at(-1)!.emit("changed");

const ask = (taskId: number, more: Partial<OpenAskSummary> = {}): OpenAskSummary => ({
  label: `${taskId}-1`,
  taskId,
  project: "demo",
  title: `Task ${taskId}`,
  passedBy: null,
  recommendation: null,
  kind: "question",
  question: `Question of task ${taskId}?`,
  decisions: [],
  attachments: [],
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  priority: "medium",
  dismissal: null,
  pullRequests: [],
  docs: [],
  ...more,
});

const paused = (taskId: number, more: Partial<PausedSummary> = {}): PausedSummary => ({
  label: null,
  taskId,
  project: "demo",
  title: `Task ${taskId}`,
  line: "Paused by you",
  createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  priority: "medium",
  dismissal: null,
  docs: [],
  ...more,
});

/** The daemon, as far as these screens know it: the queue, and the two addresses that change it. */
let asks: WaitingSummary[];
/** Every POST the page made: its address, its headers and its body. */
let posts: { path: string; contentType: string | null; body: unknown }[];
/** A refusal to answer the next POST with, once. */
let refuseNext: { status: number; error: string } | undefined;
/** Holds every POST back until called, to see the page while a request is on its way. */
let release: (() => void) | undefined;
let held = false;

const detail = (taskId: number): TaskDetail => {
  const waiting = asks.find((a) => a.taskId === taskId);
  const question = {
    id: 1,
    kind: "question" as const,
    attachments: [],
    label: `${taskId}-1`,
    askKind: "question" as const,
    text: `Question of task ${taskId}?`,
    decisions: waiting?.label != null ? waiting.decisions : [],
    createdAt: new Date().toISOString(),
    passedAt: null,
    recommendation: null,
  };
  return {
    id: taskId,
    project: "demo",
    state: waiting !== undefined ? "attention" : "ready",
    priority: "medium", stateSince: new Date().toISOString(),
    triage: false,
    type: "builder",
    filedBy: null, seen: 0,
    dependsOn: [], neededBy: [], heldBy: [], approved: false, withLead: null, leadWaiting: false, lead: null, slices: [],
    createdAt: new Date().toISOString(),
    title: `Task ${taskId}`,
    givenTitle: null,
    description: `Task ${taskId}`,
    dir: null,
    dirChangeable: false,
    worktree: null,
    branch: null,
    model: null, modelUsed: null, modelFrom: null,
    permissions: "confined",
    failureReason: null,
    limitHold: null,
    situation: waiting === undefined ? "notRunning" : waiting.label === null ? "paused" : "question",
    conversation:
      waiting !== undefined
        ? [{ ...question, status: "waiting" }]
        : [
            { ...question, status: "answered" },
            { id: 2, kind: "developer", text: "tea", attachments: [], createdAt: new Date().toISOString(), answers: `${taskId}-1`, answeredBy: null, automatic: false, urgent: false, handedOver: false, handedOverAt: null },
          ],
    docs: [],
    dismissal: null,
    usage: null,
    usageModels: [],
    pullRequests: [],
  };
};

beforeEach(() => {
  asks = [];
  posts = [];
  refuseNext = undefined;
  release = undefined;
  FakeEventSource.all = [];
  document.title = "Attn";
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const { pathname } = new URL(path, "http://127.0.0.1");
      if (init.method === "POST") {
        posts.push({
          path: pathname,
          contentType: new Headers(init.headers).get("Content-Type"),
          body: JSON.parse(init.body as string),
        });
        if (release === undefined && held) await new Promise<void>((resolve) => (release = resolve));
        if (refuseNext !== undefined) {
          const { status, error } = refuseNext;
          refuseNext = undefined;
          return Response.json({ error }, { status });
        }
        const told = /^\/api\/tasks\/(\d+)\/messages$/.exec(pathname);
        const closed = /^\/api\/tasks\/(\d+)\/close$/.exec(pathname);
        const approved = /^\/api\/tasks\/(\d+)\/approve$/.exec(pathname);
        if (told) asks = asks.filter((a) => a.taskId !== Number(told[1]));
        else if (closed) asks = asks.filter((a) => a.taskId !== Number(closed[1]));
        else if (approved) asks = asks.filter((a) => a.taskId !== Number(approved[1]));
        else return Response.json({ error: "Not found" }, { status: 404 });
        return Response.json({});
      }
      if (pathname === "/api/asks") return Response.json(asks);
      if (pathname === "/api/projects") return Response.json([]);
      if (pathname === "/api/tasks") return Response.json([]);
      if (pathname === "/api/status") return Response.json({ build: "b", installed: "b", startedAt: new Date().toISOString(), maxAgents: 1, awake: { holding: false, agents: 0 }, counts: [] });
      const task = /^\/api\/tasks\/(\d+)$/.exec(pathname);
      if (task) return Response.json(detail(Number(task[1])));
      return Response.json({ error: "Not found" }, { status: 404 });
    }),
  );
});
afterEach(() => {
  held = false;
  cleanup();
  vi.unstubAllGlobals();
});

/** Where the page is now: the path and what follows it. */
let address = "";
function Probe() {
  const { pathname, search } = useLocation();
  address = pathname + search;
  return null;
}

/** The whole application at `address`, as main.tsx sets it up. */
function open(address = "/attention") {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retryDelay: 1 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[address]}>
        <App />
        <Probe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const queue = () => screen.getByRole("list", { name: "Asks waiting for you" });
const shown = () => [...document.querySelectorAll("[data-ask]")].map((li) => li.getAttribute("data-ask"));
const item = (label: string) => document.querySelector<HTMLElement>(`[data-ask='${label}']`)!;
const type = (label: string, text: string) =>
  fireEvent.change(within(item(label)).getByRole("textbox"), { target: { value: text } });
const press = (label: string, name: string) => fireEvent.click(within(item(label)).getByRole("button", { name }));

describe("the Attention screen", () => {
  const HEAD = "abc1234def5678";
  const pr = (number: number, more: Partial<OpenAskSummary["pullRequests"][number]> = {}): OpenAskSummary["pullRequests"][number] => ({
    url: `https://github.com/acme/fruit/pull/${number}`,
    number,
    state: "open",
    head: HEAD,
    approvedHead: null,
    approvedAt: null,
    queue: null,
    ...more,
  });

  it("approves a hand-back's open pull request from the queue, and the task leaves it", async () => {
    asks = [ask(3, { kind: "handback", pullRequests: [pr(8)] }), ask(4)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1"]));
    const approve = within(item("3-1")).getByRole("button", { name: "Approve acme/fruit#8 at abc1234" });
    expect(approve.textContent).toBe("Approve PR at abc1234");
    expect(within(item("3-1")).getByRole("link", { name: "acme/fruit#8" }).getAttribute("href")).toBe("https://github.com/acme/fruit/pull/8");
    fireEvent.click(approve);
    await waitFor(() => expect(shown()).toEqual(["4-1"]));
    expect(posts).toEqual([{ path: "/api/tasks/3/approve", contentType: "application/json", body: { pr: 8 } }]);
  });

  it("says why an approval from the queue was refused, and keeps the ask", async () => {
    asks = [ask(3, { kind: "handback", pullRequests: [pr(8)] })];
    refuseNext = { status: 409, error: "The head of acme/fruit#8 moved." };
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    press("3-1", "Approve acme/fruit#8 at abc1234");
    await waitFor(() => expect(within(item("3-1")).getByRole("alert").textContent).toBe("The head of acme/fruit#8 moved."));
    expect(shown()).toEqual(["3-1"]);
  });

  it("offers no pull request approval on a question, a plan, or a hand-back with nothing to approve", async () => {
    asks = [
      ask(3, { pullRequests: [pr(8)] }),
      ask(4, { kind: "plan", pullRequests: [pr(9)] }),
      ask(5, { kind: "handback", pullRequests: [pr(10, { head: null }), pr(11, { approvedHead: HEAD }), pr(12, { state: "merged" })] }),
      ask(6, { kind: "handback" }),
    ];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1", "5-1", "6-1"]));
    expect(document.querySelector("[data-field=approvals]")).toBeNull();
  });

  it("labels each ask with its kind", async () => {
    asks = [ask(3), ask(4, { kind: "plan" }), ask(5, { kind: "handback" })];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1", "5-1"]));
    const kinds = [...queue().querySelectorAll("[data-ask] [data-field=ask-kind]")].map((b) => b.textContent);
    expect(kinds).toEqual(["question", "plan", "handback"]);
    // Approve stays on every ask, whatever its kind.
    for (const label of ["3-1", "4-1", "5-1"]) {
      expect(within(item(label)).getByRole("button", { name: "Approve" })).toBeTruthy();
      expect(item(label).querySelector("[data-field=hint]")?.textContent).toBe("Answers the question above");
    }
  });

  it("shows the files an agent attached to its ask under the question, and nothing on the others", async () => {
    asks = [
      ask(3, {
        kind: "handback",
        attachments: [
          { id: 7, name: "spec.pdf", kind: "application/pdf", size: 2_400_000, missing: false },
          { id: 8, name: "shot.png", kind: "image/png", size: 120_000, missing: true },
        ],
      }),
      ask(4),
    ];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1"]));
    const attached = within(item("3-1")).getByRole("list", { name: "Attached" });
    expect([...attached.querySelectorAll("[data-attachment]")].map((li) => li.getAttribute("data-attachment"))).toEqual(["7", "8"]);
    expect(within(attached).getByRole("link", { name: "spec.pdf" })).toBeTruthy();
    expect(within(attached).getByText("shot.png: the file is missing")).toBeTruthy();
    expect(within(item("3-1")).queryByRole("button", { name: /Download/ })).toBeNull();
    const question = within(item("3-1")).getByText("Question of task 3?");
    expect(question.compareDocumentPosition(attached) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(item("4-1")).queryByRole("list", { name: "Attached" })).toBeNull();
  });

  it("shows why an approval was dismissed above the ask it came back with, and nothing on the others", async () => {
    asks = [ask(3, { kind: "handback", dismissal: "the head of acme/fruit#8 moved" }), ask(4)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1"]));
    expect(item("3-1").querySelector("[data-field=dismissal]")?.textContent).toBe(
      "Approval dismissed: the head of acme/fruit#8 moved",
    );
    expect(item("4-1").querySelector("[data-field=dismissal]")).toBeNull();
  });

  it("shows the recommendation of the lead that passed an ask on above its question, a link to the lead, and nothing on the others (task 139)", async () => {
    asks = [ask(3, { kind: "plan", passedBy: { id: 2, project: "demo" }, recommendation: "Approve: it fits the contract." }), ask(4)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1"]));
    const rec = item("3-1").querySelector<HTMLElement>("[data-field=recommendation]")!;
    expect(rec.textContent).toBe("Recommendation of lead demo#2Approve: it fits the contract.");
    expect(within(rec).getByRole("link").getAttribute("href")).toBe("/tasks/2");
    const question = within(item("3-1")).getByText("Question of task 3?");
    expect(rec.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(item("4-1").querySelector("[data-field=recommendation]")).toBeNull();
  });

  it("lists every ask waiting, in the order given, each with its task, a link to it and the question from Markdown", async () => {
    asks = [
      ask(3, { project: "demo", title: "Drinks", question: "Tea or **coffee**?\n\n<script>alert(1)</script>" }),
      ask(7, { project: "default", title: "Pets", question: "- cats\n- dogs" }),
    ];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "7-1"]));
    const [first, second] = within(queue()).getAllByRole("listitem").filter((li) => li.hasAttribute("data-ask")) as [HTMLElement, HTMLElement];
    const link = within(first).getByRole("link", { name: "demo#3" });
    expect(link.getAttribute("href")).toBe("/tasks/3");
    expect(first.querySelector("[data-field=title]")?.textContent).toBe("Drinks");
    expect(first.querySelector("time")?.textContent).toBe("asked 5 min ago");
    expect(first.querySelector("strong")?.textContent).toBe("coffee");
    expect(first.querySelector("script")).toBeNull();
    expect(first.textContent).toContain("<script>alert(1)</script>");
    expect(within(second).getByRole("link", { name: "default#7" })).toBeTruthy();
    expect([...second.querySelectorAll(".markdown li")].map((li) => li.textContent)).toEqual(["cats", "dogs"]);
    for (const li of [first, second]) {
      expect(within(li).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Approve", "Send"]);
    }
  });

  it("marks the rows whose task is not Medium with its level, and leaves Medium ones bare", async () => {
    asks = [ask(3, { priority: "highest" }), ask(4), paused(5, { priority: "low" })];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1"]));
    expect(within(item("3-1")).getByText("Highest")).toBeTruthy();
    expect(item("4-1").querySelector("[data-field=priority]")).toBeNull();
    expect(document.querySelector("[data-paused='5'] [data-field=priority]")?.textContent).toBe("Low");
  });

  it("keeps the order the daemon gave, highest priority first, when narrowed to a kind", async () => {
    asks = [
      ask(3, { kind: "plan", priority: "highest" }),
      ask(4, { kind: "question", priority: "high" }),
      ask(5, { kind: "plan" }),
      ask(6, { kind: "plan", priority: "low" }),
    ];
    open("/attention?kind=plan");
    await waitFor(() => expect(shown()).toEqual(["3-1", "5-1", "6-1"]));
    expect(["3-1", "5-1", "6-1"].map((l) => item(l).querySelector("[data-field=priority]")?.textContent ?? null)).toEqual(["Highest", null, "Low"]);
  });

  it("shows a paused task among the asks, with its line and a box that resumes it, under no kind", async () => {
    asks = [ask(3), paused(8)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    const entry = document.querySelector<HTMLElement>("[data-paused='8']")!;
    expect(within(entry).getByRole("link", { name: "demo#8" }).getAttribute("href")).toBe("/tasks/8");
    expect(within(entry).getByText("Paused by you")).toBeTruthy();
    expect(entry.querySelector("time")?.textContent).toBe("paused 3 min ago");
    expect(entry.querySelector("[data-field=ask-kind]")).toBeNull();
    expect(within(entry).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Send"]);
    expect(entry.querySelector("[data-field=hint]")?.textContent).toBe("Resumes the paused agent");
    // Counted with what waits, and under no kind.
    expect(document.title).toBe("(2) Attn");
    expect(screen.getByRole("button", { name: "All (2)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Question (1)" }));
    expect(document.querySelector("[data-paused]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "All (2)" }));

    const box = () => within(document.querySelector<HTMLElement>("[data-paused='8']")!);
    expect((box().getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box().getByRole("textbox", { name: "Your message to demo#8" }), { target: { value: "go on" } });
    fireEvent.click(box().getByRole("button", { name: "Send" }));
    await waitFor(() => expect(document.querySelector("[data-paused]")).toBeNull());
    expect(posts).toMatchObject([{ path: "/api/tasks/8/messages", body: { text: "go on" } }]);
    expect(document.title).toBe("(1) Attn");
  });

  const doc = (id: number, title: string, body: string, minutesAgo: number, writtenBy: "agent" | "developer" = "agent") => ({
    id,
    title,
    body,
    writtenBy,
    updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  });
  const viewer = () => document.querySelector<HTMLDialogElement>("dialog[data-viewer]")!;

  it("names the task's docs under its ask, newest first, each opening in the viewer over the queue", async () => {
    asks = [
      ask(3, { kind: "plan", docs: [doc(11, "Plan", "## Acceptance criteria\n\n- It **works**", 10), doc(12, "Notes", "mine", 2, "developer")] }),
      ask(4),
      paused(5, { docs: [doc(13, "Findings", "Found *it*", 1)] }),
    ];
    open("/attention?kind=plan");
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    const docs = item("3-1").querySelector<HTMLElement>("[data-field=docs]")!;
    expect(docs.querySelector("details")).toBeNull();
    expect([...docs.querySelectorAll("[data-doc]")].map((d) => d.getAttribute("data-doc"))).toEqual(["12", "11"]);
    expect(docs.querySelector("[data-doc='12']")?.textContent).toBe("Notes you · 2 min ago");
    expect(docs.querySelector("[data-doc='11']")?.textContent).toBe("Plan an agent · 10 min ago");
    expect(viewer().open).toBe(false);
    type("3-1", "half an answer");

    fireEvent.click(within(docs).getByRole("link", { name: "Plan" }));
    await waitFor(() => expect(address).toBe("/attention?kind=plan&doc=11"));
    expect(viewer().open).toBe(true);
    const box = within(viewer());
    expect(box.getByRole("heading", { level: 2, name: "Plan" }).closest("header")).not.toBeNull();
    expect(viewer().querySelector("header [data-field=written-by]")?.textContent).toBe("an agent");
    const body = viewer().querySelector<HTMLElement>("[data-field=doc-body]")!;
    expect(within(body).getByRole("heading", { name: "Acceptance criteria" })).toBeTruthy();
    expect(body.querySelector("strong")?.textContent).toBe("works");
    expect(box.getByRole("link", { name: "Edit" }).getAttribute("href")).toBe("/docs/11/edit");
    expect(box.getByRole("button", { name: "Delete" })).toBeTruthy();

    // ✕, Escape and a click outside each close it, back to the queue as it was.
    const close: (() => void)[] = [
      () => fireEvent.click(box.getByRole("button", { name: "Close" })),
      () => fireEvent(viewer(), new Event("cancel", { cancelable: true })),
      () => fireEvent.click(viewer()),
    ];
    for (const how of close) {
      if (!viewer().open) {
        fireEvent.click(within(docs).getByRole("link", { name: "Notes" }));
        await waitFor(() => expect(viewer().open).toBe(true));
      }
      how();
      await waitFor(() => expect(viewer().open).toBe(false));
      expect(address).toBe("/attention?kind=plan");
    }
    expect((within(item("3-1")).getByRole("textbox") as HTMLTextAreaElement).value).toBe("half an answer");
    // A task without docs shows no part for them.
    fireEvent.click(screen.getByRole("button", { name: "All (3)" }));
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1"]));
    expect(item("4-1").querySelector("[data-field=docs]")).toBeNull();
  });

  it("opens a doc named in the address over the queue, a paused task's too, and none that waits nowhere", async () => {
    asks = [ask(3, { docs: [doc(11, "Plan", "plan", 10)] }), paused(5, { docs: [doc(13, "Findings", "Found *it*", 1)] })];
    open("/attention?doc=13");
    await waitFor(() => expect(viewer().open).toBe(true));
    expect(viewer().querySelector("em")?.textContent).toBe("it");
    fireEvent.click(within(viewer()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(address).toBe("/attention"));
    expect(viewer().open).toBe(false);
    cleanup();

    open("/attention?doc=99");
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    expect(viewer().open).toBe(false);
    expect(viewer().textContent).toBe("");
  });

  it("closes a paused task once confirmed", async () => {
    asks = [paused(8)];
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Close task" }));
    fireEvent.click(screen.getByRole("button", { name: "Close as Done" }));
    await waitFor(() => expect(screen.getByText("Nothing is waiting for you.")).toBeTruthy());
    expect(posts).toMatchObject([{ path: "/api/tasks/8/close", body: {} }]);
  });

  it("says plainly when nothing is waiting", async () => {
    open();
    expect(await screen.findByText("Nothing is waiting for you.")).toBeTruthy();
    // The screen has nothing to fill in (the sidebar's own button aside).
    expect(document.querySelector("main")!.querySelector("form, button, textarea")).toBeNull();
  });

  it("sends the typed answer as JSON; the ask leaves and the next one is in place", async () => {
    asks = [ask(3), ask(7)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "7-1"]));
    // Nothing to send yet.
    expect((within(item("3-1")).getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    type("3-1", "   ");
    expect((within(item("3-1")).getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    type("3-1", "tea");
    press("3-1", "Send");
    await waitFor(() => expect(shown()).toEqual(["7-1"]));
    expect(posts).toEqual([{ path: "/api/tasks/3/messages", contentType: "application/json", body: { text: "tea" } }]);
    // The box of the next ask starts empty.
    expect((within(item("7-1")).getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  it("sends the typed answer with Cmd+Enter or Ctrl+Enter; Enter alone and an empty box send nothing", async () => {
    asks = [ask(3), ask(7)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "7-1"]));
    const box = () => within(item("3-1")).getByRole("textbox");
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    type("3-1", "tea");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(posts).toEqual([]);
    fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    await waitFor(() => expect(shown()).toEqual(["7-1"]));
    type("7-1", "coffee");
    fireEvent.keyDown(within(item("7-1")).getByRole("textbox"), { key: "Enter", ctrlKey: true });
    expect(await screen.findByText("Nothing is waiting for you.")).toBeTruthy();
    expect(posts).toEqual([
      { path: "/api/tasks/3/messages", contentType: "application/json", body: { text: "tea" } },
      { path: "/api/tasks/7/messages", contentType: "application/json", body: { text: "coffee" } },
    ]);
  });

  it("sends the answer Approved. when Approve is pressed, whatever is typed", async () => {
    asks = [ask(3)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    type("3-1", "half a thought");
    press("3-1", "Approve");
    expect(await screen.findByText("Nothing is waiting for you.")).toBeTruthy();
    expect(posts).toEqual([{ path: "/api/tasks/3/messages", contentType: "application/json", body: { text: "Approved." } }]);
  });

  it("closes the task as Done only after a confirmation, which can be cancelled", async () => {
    asks = [ask(3), ask(7)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "7-1"]));
    press("3-1", "Close task");
    const confirm = within(item("3-1")).getByRole("group", { name: "Close demo#3" });
    expect(confirm.textContent).toContain("Close demo#3 as Done?");
    // The question replaces the other buttons of this ask, and only of this one.
    expect(within(item("3-1")).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(item("7-1")).getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(posts).toEqual([]);

    press("3-1", "Cancel");
    expect(within(item("3-1")).queryByRole("group")).toBeNull();
    expect(within(item("3-1")).getByRole("button", { name: "Close task" })).toBeTruthy();
    expect(posts).toEqual([]);

    press("3-1", "Close task");
    press("3-1", "Close as Done");
    await waitFor(() => expect(shown()).toEqual(["7-1"]));
    expect(posts).toEqual([{ path: "/api/tasks/3/close", contentType: "application/json", body: {} }]);
  });

  it("shows a refusal as the daemon said it, and keeps what was typed", async () => {
    asks = [ask(3)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    refuseNext = { status: 409, error: "default#3 is closed." };
    type("3-1", "tea, I think");
    press("3-1", "Send");
    expect((await within(item("3-1")).findByRole("alert")).textContent).toBe("default#3 is closed.");
    expect((within(item("3-1")).getByRole("textbox") as HTMLTextAreaElement).value).toBe("tea, I think");

    refuseNext = { status: 409, error: "An agent is working on task 3; it can be closed once the agent hands it back." };
    press("3-1", "Close task");
    press("3-1", "Close as Done");
    await waitFor(() =>
      expect(within(item("3-1")).getByRole("alert").textContent).toBe(
        "An agent is working on task 3; it can be closed once the agent hands it back.",
      ),
    );
    expect(shown()).toEqual(["3-1"]);
  });

  it("cannot send twice: the box and its buttons wait while a request is on its way", async () => {
    asks = [ask(3)];
    held = true;
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    type("3-1", "tea");
    press("3-1", "Send");
    await waitFor(() => expect(release).toBeDefined());
    const box = within(item("3-1"));
    expect((box.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
    for (const b of box.getAllByRole("button")) expect((b as HTMLButtonElement).disabled, b.textContent!).toBe(true);
    fireEvent.submit(box.getByRole("form"));
    release!();
    expect(await screen.findByText("Nothing is waiting for you.")).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  it("follows the daemon: a new ask appears and one answered elsewhere leaves, when it says something changed", async () => {
    asks = [ask(3)];
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
    asks = [ask(3), ask(7)];
    changed();
    await waitFor(() => expect(shown()).toEqual(["3-1", "7-1"]));
    type("7-1", "being typed");
    asks = [ask(7)]; // 3-1 answered from the command line
    changed();
    await waitFor(() => expect(shown()).toEqual(["7-1"]));
    // What was being typed under another ask is not lost.
    expect((within(item("7-1")).getByRole("textbox") as HTMLTextAreaElement).value).toBe("being typed");
    expect(posts).toEqual([]);
  });
});

describe("the number of asks waiting", () => {
  const entry = () => screen.getByRole("link", { name: /^Attention/ });
  // The count is a pill beside the name, in the link.
  const count = () => entry().querySelector("[data-field=waiting]")?.textContent ?? null;

  it("is in the sidebar and starts the tab's title, on every screen", async () => {
    asks = [ask(3), ask(7)];
    for (const address of ["/", "/status", "/attention", "/tasks/3", "/no/such/screen"]) {
      open(address);
      await waitFor(() => expect(count(), address).toBe("2"));
      // On a task's page the title names the task, the waiting count staying in front.
      if (address === "/tasks/3") await waitFor(() => expect(document.title).toMatch(/^\(2\) \S+#3 .+ · Attn$/));
      else expect(document.title, address).toBe("(2) Attn");
      expect(entry().getAttribute("href")).toBe("/attention");
      cleanup();
    }
  });

  it("is left out when nothing waits", async () => {
    open("/");
    await screen.findByText("No open tasks.");
    expect(count()).toBeNull();
    expect(entry().textContent).toBe("Attention");
    expect(document.title).toBe("Attn");
  });

  it("goes down as asks are answered and back up when one arrives, without a reload", async () => {
    asks = [ask(3), ask(7)];
    open();
    await waitFor(() => expect(document.title).toBe("(2) Attn"));
    press("3-1", "Approve");
    await waitFor(() => expect(document.title).toBe("(1) Attn"));
    expect(count()).toBe("1");
    press("7-1", "Approve");
    await waitFor(() => expect(document.title).toBe("Attn"));
    expect(count()).toBeNull();
    asks = [ask(9)];
    changed();
    await waitFor(() => expect(document.title).toBe("(1) Attn"));
  });
});

describe("the Attention screen's choice of kind", () => {
  const choices = () => within(screen.getByRole("group", { name: "Kind of ask" })).getAllByRole("button");
  const names = () => choices().map((b) => b.textContent);
  const pressed = () => choices().filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);
  const choose = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "Kind of ask" })).getByRole("button", { name }));
  const mixed = () => [ask(3), ask(4, { kind: "plan" }), ask(5, { kind: "handback" }), ask(6, { kind: "plan" })];

  it("counts the asks of each kind and shows only the chosen kind, oldest first, the choice kept in the address", async () => {
    asks = mixed();
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1", "5-1", "6-1"]));
    expect(names()).toEqual(["All (4)", "Question (1)", "Plan (2)", "Handback (1)"]);
    expect(pressed()).toEqual(["All (4)"]);
    expect(address).toBe("/attention");

    choose("Plan (2)");
    expect(shown()).toEqual(["4-1", "6-1"]);
    expect(pressed()).toEqual(["Plan (2)"]);
    expect(address).toBe("/attention?kind=plan");
    choose("Handback (1)");
    expect(shown()).toEqual(["5-1"]);
    expect(address).toBe("/attention?kind=handback");
    choose("Question (1)");
    expect(shown()).toEqual(["3-1"]);
    choose("All (4)");
    expect(shown()).toEqual(["3-1", "4-1", "5-1", "6-1"]);
    expect(address).toBe("/attention");
  });

  it("opens on the kind in the address; one that is not a kind shows all", async () => {
    asks = mixed();
    open("/attention?kind=plan");
    await waitFor(() => expect(shown()).toEqual(["4-1", "6-1"]));
    expect(pressed()).toEqual(["Plan (2)"]);
    cleanup();
    open("/attention?kind=review");
    await waitFor(() => expect(shown()).toEqual(["3-1", "4-1", "5-1", "6-1"]));
    expect(pressed()).toEqual(["All (4)"]);
  });

  it("says when no ask of the chosen kind waits, the choices staying in place", async () => {
    asks = [ask(3), ask(5, { kind: "handback" })];
    open("/attention?kind=plan");
    expect(await screen.findByText("No plan is waiting for you.")).toBeTruthy();
    expect(shown()).toEqual([]);
    expect(names()).toEqual(["All (2)", "Question (1)", "Plan (0)", "Handback (1)"]);
    choose("All (2)");
    expect(shown()).toEqual(["3-1", "5-1"]);
  });

  it("keeps the choice when an ask is answered; the counts follow and the sidebar counts the whole queue", async () => {
    asks = mixed();
    open("/attention?kind=plan");
    await waitFor(() => expect(shown()).toEqual(["4-1", "6-1"]));
    press("4-1", "Approve");
    await waitFor(() => expect(shown()).toEqual(["6-1"]));
    expect(names()).toEqual(["All (3)", "Question (1)", "Plan (1)", "Handback (1)"]);
    expect(pressed()).toEqual(["Plan (1)"]);
    expect(address).toBe("/attention?kind=plan");
    expect(screen.getByRole("link", { name: /^Attention/ }).querySelector("[data-field=waiting]")?.textContent).toBe("3");
    expect(document.title).toBe("(3) Attn");
    // The last plan answered: the kind is empty, the rest still waits.
    press("6-1", "Approve");
    expect(await screen.findByText("No plan is waiting for you.")).toBeTruthy();
    expect(names()).toEqual(["All (2)", "Question (1)", "Plan (0)", "Handback (1)"]);
    // A new plan arrives by itself.
    asks = [...asks, ask(9, { kind: "plan" })];
    changed();
    await waitFor(() => expect(shown()).toEqual(["9-1"]));
  });

  it("offers no choice when nothing waits at all", async () => {
    open("/attention?kind=plan");
    expect(await screen.findByText("Nothing is waiting for you.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Kind of ask" })).toBeNull();
  });
});

describe("the task page's answer box", () => {
  it("answers the open ask from the task page; the answer then shows in the conversation", async () => {
    asks = [ask(3)];
    open("/tasks/3");
    const box = await screen.findByRole("form", { name: "Message to demo#3" });
    expect(box.closest("[data-callout=attention]")).not.toBeNull();
    expect(box.querySelector("[data-field=hint]")?.textContent).toBe("Answers the question above");
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "tea" } });
    fireEvent.click(within(box).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(document.querySelector("[data-answer='3-1']")?.textContent).toContain("tea"));
    expect(posts).toEqual([{ path: "/api/tasks/3/messages", contentType: "application/json", body: { text: "tea" } }]);
    // The box stays, for what comes next, empty and saying so: above the conversation now, the question answered.
    const next = () => screen.getByRole("form", { name: "Message to demo#3" });
    await waitFor(() => expect(next().querySelector("[data-field=hint]")?.textContent).toBe("Kept until the agent next runs"));
    expect(next().closest("[data-callout]")).toBeNull();
    expect((within(next()).getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    expect(document.title).toMatch(/^\S+#3 .+ · Attn$/);
  });

  it("approves and closes from the task page too", async () => {
    asks = [ask(3), ask(7)];
    open("/tasks/3");
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    cleanup();
    open("/tasks/7");
    fireEvent.click(await screen.findByRole("button", { name: "Close task" }));
    fireEvent.click(screen.getByRole("button", { name: "Close as Done" }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((p) => [p.path, p.body])).toEqual([
      ["/api/tasks/3/messages", { text: "Approved." }],
      ["/api/tasks/7/close", {}],
    ]);
  });
});

describe("an ask with decisions", () => {
  const DECISIONS: OpenAskSummary["decisions"] = [
    {
      title: "How the agent is nudged",
      options: [{ label: "Attn answers the ask itself", detail: "No schema change.\nReuses the answer path." }, { label: "A new nudge concept" }],
      recommended: 1,
    },
    { title: "When CI counts as failed", options: [{ label: "Any check fails" }, { label: "All are done" }, { label: "Never" }], recommended: 2 },
  ];
  const group = (label: string, n: number) => item(label).querySelector<HTMLElement>(`[data-decision='${n}']`)!;
  const radio = (label: string, n: number, option: string) => within(group(label, n)).getByRole("radio", { name: new RegExp(`^${option}`) }) as HTMLInputElement;
  const button = (label: string, name: string) => within(item(label)).getByRole("button", { name }) as HTMLButtonElement;
  const ready = async () => {
    open();
    await waitFor(() => expect(shown()).toEqual(["3-1"]));
  };

  it("shows each decision as a group of its options with their detail, the recommended one marked, nothing chosen", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    expect(within(item("3-1")).getAllByRole("group").map((g) => g.querySelector("legend")?.textContent)).toEqual([
      "1. How the agent is nudged",
      "2. When CI counts as failed",
    ]);
    expect([...group("3-1", 2).querySelectorAll("[data-field=label]")].map((o) => o.textContent)).toEqual(["Any check fails", "All are done", "Never"]);
    expect(group("3-1", 1).querySelector("[data-field=detail]")?.textContent).toBe("No schema change.\nReuses the answer path.");
    expect([...item("3-1").querySelectorAll("[data-recommended]")].map((m) => m.closest("label")?.getAttribute("data-option"))).toEqual(["1", "2"]);
    expect(within(item("3-1")).getAllByRole("radio").filter((r) => (r as HTMLInputElement).checked)).toEqual([]);
    // The box below is a comment; Approve gives way to the choices.
    expect(within(item("3-1")).getByRole("textbox", { name: "Your comment on ask 3-1" }).getAttribute("placeholder")).toBe("Comment (optional)");
    expect(within(item("3-1")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Accept all recommended"]);
  });

  it("enables Send once every decision has a choice, and sends the picks with the ask's label for the daemon to compose", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    // Nothing chosen or typed: no Send, which could send nothing; Accept all recommended is the primary.
    expect(within(item("3-1")).queryByRole("button", { name: "Send" })).toBeNull();
    expect(button("3-1", "Accept all recommended").classList.contains("btn-primary")).toBe(true);
    fireEvent.click(radio("3-1", 1, "A new nudge concept"));
    expect(button("3-1", "Send").disabled).toBe(true);
    expect(button("3-1", "Send").classList.contains("btn-primary")).toBe(true);
    expect(button("3-1", "Accept all recommended").classList.contains("btn-primary")).toBe(false);
    // Cmd+Enter follows Send: nothing goes while a decision is open and the comment empty.
    fireEvent.keyDown(within(item("3-1")).getByRole("textbox"), { key: "Enter", metaKey: true });
    expect(posts).toEqual([]);
    fireEvent.click(radio("3-1", 2, "Never"));
    expect(button("3-1", "Send").disabled).toBe(false);
    // A chosen option clicked again is unchosen.
    fireEvent.click(radio("3-1", 2, "Never"));
    expect(button("3-1", "Send").disabled).toBe(true);
    fireEvent.click(radio("3-1", 2, "Any check fails"));
    press("3-1", "Send");
    expect(await screen.findByText("Nothing is waiting for you.")).toBeTruthy();
    expect(posts).toEqual([{ path: "/api/tasks/3/messages", contentType: "application/json", body: { picks: [2, 1], ask: "3-1" } }]);
  });

  it("gives the primary back to Accept all recommended, with no Send, once the last choice is taken back", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    fireEvent.click(radio("3-1", 2, "Never"));
    expect(within(item("3-1")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Accept all recommended", "Send"]);
    expect(item("3-1").querySelector("[data-field=chosen]")?.textContent).toBe("1 of 2 chosen");
    fireEvent.click(radio("3-1", 2, "Never"));
    expect(within(item("3-1")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Accept all recommended"]);
    expect(button("3-1", "Accept all recommended").classList.contains("btn-primary")).toBe(true);
    expect(item("3-1").querySelector("[data-field=chosen]")?.textContent).toBe("0 of 2 chosen");
    // Cmd+Enter sends only what Send would: nothing, never the recommendation.
    fireEvent.keyDown(within(item("3-1")).getByRole("textbox"), { key: "Enter", metaKey: true });
    expect(posts).toEqual([]);
  });

  it("sends the choices and the comment with Cmd+Enter", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    fireEvent.click(radio("3-1", 1, "Attn answers the ask itself"));
    fireEvent.click(radio("3-1", 2, "Never"));
    type("3-1", "and also this");
    fireEvent.keyDown(within(item("3-1")).getByRole("textbox"), { key: "Enter", metaKey: true });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ picks: [1, 3], ask: "3-1", text: "and also this" });
  });

  it("sends every recommended option with Accept all recommended, whatever is chosen, with the comment", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    fireEvent.click(radio("3-1", 1, "A new nudge concept"));
    type("3-1", "go");
    press("3-1", "Accept all recommended");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ picks: "recommended", ask: "3-1", text: "go" });
  });

  it("does not offer Accept all recommended when a decision recommends none", async () => {
    asks = [ask(3, { decisions: [DECISIONS[0]!, { ...DECISIONS[1]!, recommended: undefined }] })];
    await ready();
    expect(within(item("3-1")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Send"]);
  });

  it("accepts free text alone, as a plain answer", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    type("3-1", "none of these");
    expect(button("3-1", "Send").disabled).toBe(false);
    press("3-1", "Send");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ text: "none of these" });
  });

  it("sends some choices beside a comment, the decision left open as null", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    fireEvent.click(radio("3-1", 2, "All are done"));
    type("3-1", "for the first: neither");
    press("3-1", "Send");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ picks: [null, 2], ask: "3-1", text: "for the first: neither" });
  });

  it("shows the daemon's refusal and keeps the choices", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    await ready();
    refuseNext = { status: 409, error: "Ask 3-1 is no longer waiting for an answer, so nothing was sent." };
    press("3-1", "Accept all recommended");
    expect((await within(item("3-1")).findByRole("alert")).textContent).toContain("no longer waiting");
    fireEvent.click(radio("3-1", 1, "A new nudge concept"));
    expect(radio("3-1", 1, "A new nudge concept").checked).toBe(true);
  });

  it("shows the groups on the task page too", async () => {
    asks = [ask(3, { decisions: DECISIONS })];
    open("/tasks/3");
    const box = await screen.findByRole("form", { name: "Message to demo#3" });
    expect(within(box).getAllByRole("group")).toHaveLength(2);
    fireEvent.click(within(box).getByRole("button", { name: "Accept all recommended" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ picks: "recommended", ask: "3-1" });
  });
});
