import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { actionsFor, RailActions, TaskActions } from "./TaskActions.js";
import { Board } from "./BoardView.js";
import type { ProjectSummary, TaskCard, TaskState } from "./api.js";

let projects: ProjectSummary[];
/** Every POST the page made: its address and its body. */
let posts: { path: string; contentType: string | null; body: unknown }[];
/** A refusal to answer the next POST with, once. */
const TYPES = [
  { name: "builder", icon: "👷", handsBack: "a pull request" },
  { name: "fixer", icon: "🔧", handsBack: "a pull request" },
  { name: "investigator", icon: "🕵️", handsBack: "a doc" },
];
const HELD_AGAIN = [{ id: 9, project: "demo", title: "Next step" }];
let refuseNext: { status: number; error: string } | undefined;

beforeEach(() => {
  projects = [
    { name: "default", isDefault: true, openTasks: 1 },
    { name: "demo", isDefault: false, openTasks: 1 },
    { name: "other", isDefault: false, openTasks: 0 },
  ];
  posts = [];
  refuseNext = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({
        path,
        contentType: new Headers(init.headers).get("Content-Type"),
        body: JSON.parse(String(init.body)),
      });
      const refusal = refuseNext;
      refuseNext = undefined;
      if (refusal !== undefined) return Response.json({ error: refusal.error }, { status: refusal.status });
      if (path === "/api/tasks/7/reopen") return Response.json({ id: 7, project: "demo", state: "attention", heldAgain: HELD_AGAIN });
      return Response.json({ id: 7, project: "demo", state: "ready" });
    }
    if (path === "/api/tasks/7/reopen-preview") return Response.json({ heldAgain: HELD_AGAIN });
    if (path === "/api/projects") return Response.json(projects);
    if (path === "/api/types") return Response.json(TYPES);
    return Response.json([]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
/** A client whose queries never go stale by themselves, as the page's (`web/src/main.tsx`). */
const pageClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

function renderActions(state: TaskState, project = "demo", model: string | null = null) {
  return render(
    <QueryClientProvider client={client()}>
      <TaskActions task={{ id: 7, project, state, model, type: "builder" }} />
    </QueryClientProvider>,
  );
}

const buttons = () => screen.getAllByRole("button").map((b) => b.textContent);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("actionsFor", () => {
  it("offers only what the core allows in each state", () => {
    expect(actionsFor("backlog")).toEqual(["ready", "done", "drop", "move", "model", "type"]);
    expect(actionsFor("ready")).toEqual(["done", "drop", "move", "model"]);
    expect(actionsFor("attention")).toEqual(["done", "drop", "move", "model"]);
    expect(actionsFor("failed")).toEqual(["retry", "fresh", "done", "drop", "move", "model"]);
    // An agent at work: it cannot be closed, its model can change for the next run.
    expect(actionsFor("doing")).toEqual(["move", "model"]);
    // A closed task cannot be closed again, and runs no more.
    for (const state of ["done", "dropped"] as const) expect(actionsFor(state), state).toEqual(["move"]);
  });

  // Task 477 (S1 of dragging-tasks#476): Put back to Backlog where the core takes it, Start from the Backlog for a human task.
  it("offers Put back to Backlog on a Ready agent's task never started, and nowhere else for an agent's", () => {
    expect(actionsFor("ready", false, true)).toEqual(["backlog", "done", "drop", "move", "model"]);
    expect(actionsFor("ready", false, false)).toEqual(["done", "drop", "move", "model"]);
    for (const state of ["backlog", "doing", "attention", "failed", "done", "dropped"] as const) {
      expect(actionsFor(state, false, true).includes("backlog"), state).toBe(false);
    }
  });

  it("offers a human task Start from the Backlog, and Put back to Backlog from Ready and Doing", () => {
    expect(actionsFor("backlog", true)).toEqual(["ready", "start", "done", "drop", "move", "type"]);
    expect(actionsFor("ready", true)).toEqual(["start", "backlog", "done", "drop", "move"]);
    expect(actionsFor("doing", true)).toEqual(["putback", "backlog", "done", "drop", "move"]);
    for (const state of ["done", "dropped"] as const) expect(actionsFor(state, true), state).toEqual(["move"]);
  });
});

describe("TaskActions", () => {
  it.each([
    ["backlog", ["Make ready", "Close as done", "Drop", "Move to project…", "Change model…", "Change type…"]],
    ["ready", ["Close as done", "Drop", "Move to project…", "Change model…"]],
    ["doing", ["Move to project…", "Change model…"]],
    ["attention", ["Close as done", "Drop", "Move to project…", "Change model…"]],
    ["failed", ["Retry", "Retry from scratch", "Close as done", "Drop", "Move to project…", "Change model…"]],
    ["done", ["Move to project…"]],
    ["dropped", ["Move to project…"]],
  ] as const)("in %s offers %j", async (state, offered) => {
    renderActions(state);
    await screen.findByRole("button", { name: "Move to project…" });
    expect(buttons()).toEqual(offered);
  });

  it("offers no move when there is no other active project", async () => {
    projects = [{ name: "default", isDefault: true, openTasks: 1 }];
    renderActions("backlog", "default");
    await screen.findByRole("button", { name: "Make ready" });
    await new Promise((r) => setTimeout(r, 20)); // the projects have been read
    expect(buttons()).toEqual(["Make ready", "Close as done", "Drop", "Change model…", "Change type…"]);
  });

  it("makes ready, retries and retries from scratch at once, each a JSON POST to its address", async () => {
    renderActions("backlog");
    click("Make ready");
    await waitFor(() => expect(posts).toHaveLength(1));
    cleanup();
    renderActions("failed");
    click("Retry");
    await waitFor(() => expect(posts).toHaveLength(2));
    click("Retry from scratch");
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts).toEqual([
      { path: "/api/tasks/7/ready", contentType: "application/json", body: {} },
      { path: "/api/tasks/7/retry", contentType: "application/json", body: {} },
      { path: "/api/tasks/7/retry", contentType: "application/json", body: { fresh: true } },
    ]);
  });

  it("closes as Done and drops only after a confirmation, which can be cancelled", async () => {
    renderActions("attention");
    click("Close as done");
    expect(screen.getByText("Close demo#7 as Done?")).toBeTruthy();
    click("Cancel");
    expect(posts).toEqual([]);
    click("Close as done");
    click("Yes, close as Done");
    await waitFor(() => expect(posts).toHaveLength(1));

    click("Drop");
    expect(screen.getByText("Drop demo#7? It closes as Dropped.")).toBeTruthy();
    click("Yes, drop");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((p) => [p.path, p.body])).toEqual([
      ["/api/tasks/7/close", {}],
      ["/api/tasks/7/close", { drop: true }],
    ]);
  });

  it("moves to the project chosen among the other active ones", async () => {
    renderActions("doing");
    fireEvent.click(await screen.findByRole("button", { name: "Move to project…" }));
    const select = screen.getByRole("combobox", { name: "Project to move to" });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["default", "other"]);
    fireEvent.change(select, { target: { value: "other" } });
    click("Move");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/7/move", contentType: "application/json", body: { project: "other" } }]));
  });

  it("changes the model to the name typed, starting from the current one; emptied, to the default", async () => {
    renderActions("attention", "demo", "sonnet");
    click("Change model…");
    const field = screen.getByRole("textbox", { name: "Model" }) as HTMLInputElement;
    expect(field.value).toBe("sonnet");
    expect(screen.getByText("Used from the next run. Empty: the default model.")).toBeTruthy();
    click("Cancel");
    expect(posts).toEqual([]);
    click("Change model…");
    fireEvent.change(screen.getByRole("textbox", { name: "Model" }), { target: { value: " opus " } });
    click("Save");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/7/edit", contentType: "application/json", body: { model: "opus" } }]));
    await screen.findByRole("button", { name: "Change model…" });
    click("Change model…");
    fireEvent.change(screen.getByRole("textbox", { name: "Model" }), { target: { value: "" } });
    click("Save");
    await waitFor(() => expect(posts.map((p) => p.body)).toEqual([{ model: "opus" }, { model: null }]));
  });

  it("changes the type of a Backlog task to one of the types, starting from the current one", async () => {
    renderActions("backlog");
    click("Change type…");
    const field = (await screen.findByRole("combobox", { name: "Type" })) as HTMLSelectElement;
    await waitFor(() => expect([...field.options].map((o) => o.textContent)).toEqual(["👷 builder", "🔧 fixer", "🕵️ investigator"]));
    expect(field.value).toBe("builder");
    click("Cancel");
    expect(posts).toEqual([]);
    click("Change type…");
    fireEvent.change(await screen.findByRole("combobox", { name: "Type" }), { target: { value: "fixer" } });
    click("Save");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/7/edit", contentType: "application/json", body: { type: "fixer" } }]));
  });

  it("shows the daemon's refusal of a type change as it said it", async () => {
    refuseNext = { status: 409, error: "Task 7 has started, so its type can no longer change: its agent follows the routine the type chose." };
    renderActions("backlog");
    click("Change type…");
    fireEvent.change(await screen.findByRole("combobox", { name: "Type" }), { target: { value: "fixer" } });
    click("Save");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Task 7 has started, so its type can no longer change: its agent follows the routine the type chose.",
    );
  });

  it("says, for a task an agent works on, that the model changes from the next run", () => {
    renderActions("doing");
    click("Change model…");
    expect(screen.getByText("The agent at work keeps its model; the new one applies from the next run.")).toBeTruthy();
  });

  it("shows a refusal as the daemon said it", async () => {
    refuseNext = { status: 409, error: "Task 7 is ready, not in the backlog; only a backlog task can be made ready." };
    renderActions("backlog");
    click("Make ready");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Task 7 is ready, not in the backlog; only a backlog task can be made ready.",
    );
  });
});

function renderRail(state: TaskState, queryClient = client()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <RailActions task={{ id: 7, project: "demo", state, model: null, type: "builder" }} />
    </QueryClientProvider>,
  );
}

describe("RailActions", () => {
  const filled = () => [...document.querySelectorAll("[data-next]")].map((b) => b.textContent);

  it.each([
    ["backlog", ["Make ready"], ["Make ready", "Close as done", "Drop"]],
    ["ready", [], ["Close as done", "Drop"]],
    ["doing", [], []],
    ["attention", [], ["Close as done", "Drop"]],
    ["failed", ["Retry"], ["Retry", "Retry from scratch", "Close as done", "Drop"]],
    ["done", [], ["Reopen"]],
    ["dropped", [], ["Reopen"]],
  ] as const)("in %s shows the filled %j, among %j", (state, next, all) => {
    renderRail(state);
    expect(filled()).toEqual(next);
    expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(all);
  });

  // Task 477: the task page's new moves.
  it.each([
    ["an agent's Ready task never started", { state: "ready", dirChangeable: true }, [], ["Put back to Backlog", "Make it mine", "Close as done", "Drop"]],
    ["a human task in the Backlog", { state: "backlog", type: "human", developer: true }, ["Make ready"], ["Make ready", "Start", "Close as done", "Drop"]],
    ["a human task Ready", { state: "ready", type: "human", developer: true }, ["Start"], ["Start", "Put back to Backlog", "Close as done", "Drop"]],
    ["a human task in Doing", { state: "doing", type: "human", developer: true }, [], ["Put back to Ready", "Put back to Backlog", "Close as done", "Drop"]],
  ] as const)("on %s shows the filled %j, among %j", (_, more, next, all) => {
    render(
      <QueryClientProvider client={client()}>
        <RailActions task={{ id: 7, project: "demo", model: null, type: "builder", ...more }} />
      </QueryClientProvider>,
    );
    expect(filled()).toEqual(next);
    expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(all);
  });

  it("puts back to the Backlog and starts from it at once", async () => {
    render(
      <QueryClientProvider client={client()}>
        <RailActions task={{ id: 7, project: "demo", state: "backlog", model: null, type: "human", developer: true }} />
      </QueryClientProvider>,
    );
    click("Start");
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual(["/api/tasks/7/start"]));
    cleanup();
    render(
      <QueryClientProvider client={client()}>
        <RailActions task={{ id: 7, project: "demo", state: "doing", model: null, type: "human", developer: true }} />
      </QueryClientProvider>,
    );
    click("Put back to Backlog");
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual(["/api/tasks/7/start", "/api/tasks/7/backlog"]));
  });

  it("shows Drop in red text, and Close as done quiet", () => {
    renderRail("ready");
    expect(screen.getByRole("button", { name: "Drop" }).className).toContain("btn-danger");
    expect(screen.getByRole("button", { name: "Close as done" }).className).not.toContain("bg-red");
  });

  it("makes ready, retries and retries from scratch at once", async () => {
    renderRail("backlog");
    click("Make ready");
    await waitFor(() => expect(posts).toHaveLength(1));
    cleanup();
    renderRail("failed");
    click("Retry");
    await waitFor(() => expect(posts).toHaveLength(2));
    click("Retry from scratch");
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts.map((p) => [p.path, p.body])).toEqual([
      ["/api/tasks/7/ready", {}],
      ["/api/tasks/7/retry", {}],
      ["/api/tasks/7/retry", { fresh: true }],
    ]);
  });

  it("reopens a closed task only after a confirmation naming the tasks held again, then says so once", async () => {
    renderRail("done");
    click("Reopen");
    const confirm = await screen.findByRole("group", { name: "Confirm reopen" });
    await waitFor(() => expect(within(confirm).getByText(/demo#9 Next step/)).toBeTruthy());
    expect(posts).toEqual([]);
    click("Yes, reopen");
    const status = await screen.findByRole("status");
    expect(posts.map((p) => [p.path, p.body])).toEqual([["/api/tasks/7/reopen", {}]]);
    expect(status.textContent).toBe("Reopened demo#7. Held again until it is Done: demo#9 Next step.");
  });

  it("confirms a reopen only once the preview is read again, never sending the reopen while it is on its way (task 413)", async () => {
    // Every request in order, and the preview's answer held while `held` is set.
    const order: string[] = [];
    let held: (() => void) | undefined;
    const stub = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      order.push(`${init?.method ?? "GET"} ${path}`);
      if (path === "/api/tasks/7/reopen-preview" && init?.method !== "POST") {
        await new Promise<void>((resolve) => (held = resolve));
      }
      return stub(path, init);
    });
    renderRail("done", pageClient());
    click("Reopen");
    held!();
    const first = await screen.findByRole("group", { name: "Confirm reopen" });
    await waitFor(() => expect(within(first).getByText(/demo#9 Next step/)).toBeTruthy());
    click("Cancel");
    held = undefined;
    click("Reopen");
    // Opened again, the preview kept from the first opening is read again: until it answers, the reopen waits.
    await waitFor(() => expect(held).toBeDefined());
    const yes = screen.getByRole("button", { name: "Yes, reopen" }) as HTMLButtonElement;
    expect(yes.disabled).toBe(true);
    click("Yes, reopen");
    expect(posts).toEqual([]);
    held!();
    await waitFor(() => expect(yes.disabled).toBe(false));
    click("Yes, reopen");
    await screen.findByRole("status");
    const sent = order.indexOf("POST /api/tasks/7/reopen");
    expect(sent).toBeGreaterThan(-1);
    expect(order.slice(sent).filter((r) => r.includes("reopen-preview"))).toEqual([]);
  });

  it("keeps a reopen confirmed while a change elsewhere reads the preview again, and sends it once the read answers (task 489)", async () => {
    // Every request in order, and the preview's answer held while `held` is set.
    const order: string[] = [];
    let held: (() => void) | undefined;
    const stub = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      order.push(`${init?.method ?? "GET"} ${path}`);
      // The first read answers at once; the one after it, the read again, is held.
      if (path === "/api/tasks/7/reopen-preview" && init?.method !== "POST" && order.filter((r) => r === `GET ${path}`).length > 1) {
        await new Promise<void>((resolve) => (held = resolve));
      }
      return stub(path, init);
    });
    const queryClient = pageClient();
    renderRail("done", queryClient);
    click("Reopen");
    const confirm = await screen.findByRole("group", { name: "Confirm reopen" });
    await waitFor(() => expect(within(confirm).getByText(/demo#9 Next step/)).toBeTruthy());
    const yes = screen.getByRole("button", { name: "Yes, reopen" }) as HTMLButtonElement;
    await waitFor(() => expect(yes.disabled).toBe(false));
    // The daemon says something changed (the page's event stream): every query is read again, the preview too.
    void queryClient.invalidateQueries();
    await waitFor(() => expect(held).toBeDefined());
    // The developer's click on the confirm shown meanwhile is not lost...
    click("Yes, reopen");
    // ...nor sent while the read is on its way.
    expect(posts).toEqual([]);
    held!();
    await screen.findByRole("status");
    expect(posts.map((p) => [p.path, p.body])).toEqual([["/api/tasks/7/reopen", {}]]);
    const sent = order.indexOf("POST /api/tasks/7/reopen");
    expect(order.slice(sent).filter((r) => r.includes("reopen-preview"))).toEqual([]);
  });

  it("offers no Reopen on an open task", () => {
    renderRail("attention");
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });

  it("puts the actions in a grid of two columns, Make ready across it", () => {
    renderRail("backlog");
    expect(screen.getByRole("group", { name: "Next step for demo#7" }).className).toContain("grid-cols-2");
    expect(screen.getByRole("button", { name: "Make ready" }).className).toContain("col-span-2");
    expect(screen.getByRole("group", { name: "Close demo#7" }).className).toContain("grid-cols-2");
  });

  it("confirms closing under the grid, across it, the buttons staying in place", async () => {
    renderRail("attention");
    click("Drop");
    const drop = document.querySelector("[data-closing=drop]") as HTMLElement;
    expect(within(drop).getByText("Drop demo#7? It closes as Dropped.")).toBeTruthy();
    // The confirmation is a row of the grid after both buttons, so neither button moves.
    const row = within(drop).getByRole("group", { name: "Confirm drop" }).parentElement!.parentElement!;
    expect(row.className).toContain("col-span-2");
    expect(row.className).toContain("order-last");
    expect(screen.getByRole("button", { name: "Close as done" })).toBeTruthy();
    expect(within(document.querySelector("[data-closing=done]") as HTMLElement).queryByRole("group")).toBeNull();
    click("Cancel");
    expect(posts).toEqual([]);
    click("Close as done");
    const done = document.querySelector("[data-closing=done]") as HTMLElement;
    expect(within(done).getByText("Close demo#7 as Done?")).toBeTruthy();
    click("Yes, close as Done");
    await waitFor(() => expect(posts.map((p) => [p.path, p.body])).toEqual([["/api/tasks/7/close", {}]]));
  });

  it("shows a refusal beside what was attempted", async () => {
    refuseNext = { status: 409, error: "An agent is working on task 7; it can be closed once the agent hands it back." };
    renderRail("ready");
    click("Close as done");
    click("Yes, close as Done");
    const done = document.querySelector("[data-closing=done]") as HTMLElement;
    expect((await within(done).findByRole("alert")).textContent).toBe(
      "An agent is working on task 7; it can be closed once the agent hands it back.",
    );
  });
});

describe("a card's menu", () => {
  const card = (id: number, state: TaskState): TaskCard => ({
    id,
    project: "demo",
    state,
    title: `Task ${id}`,
    folder: null,
    model: null, modelUsed: null, modelFrom: null,
    priority: "medium", stateSince: new Date().toISOString(),
    triage: false, type: "builder", developer: false, waitedForBy: [],
    filedBy: null, seen: 0,
    heldBy: [], dirChangeable: false, dropLanes: [], approved: false, withLead: null, leadWaiting: false, lead: null, slicesDone: null, mergeQueue: null, mergePlace: null, permissions: "confined",
  });
  function renderBoard(tasks: TaskCard[]) {
    let location = "";
    function Address() {
      location = useLocation().pathname;
      return null;
    }
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<Board tasks={tasks} showClosed={false} now={Date.now()} />} />
            <Route path="/tasks/:id" element={<p>task page</p>} />
          </Routes>
          <Address />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { address: () => location };
  }

  it("opens in the card with the actions of its state, without opening the task", async () => {
    const view = renderBoard([card(1, "backlog"), card(2, "failed")]);
    fireEvent.click(screen.getByRole("button", { name: "Menu of demo#2" }));
    expect(view.address()).toBe("/");
    const menu = document.querySelector("[data-task='2'] [data-menu]") as HTMLElement;
    await within(menu).findByRole("button", { name: "Move to project…" });
    expect(within(menu).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Retry",
      "Retry from scratch",
      "Close as done",
      "Drop",
      "Move to project…",
      "Change model…",
    ]);
    expect(document.querySelector("[data-task='1'] [data-menu]")).toBeNull();
  });

  describe("of a human task (ADR 0018)", () => {
    const human = (id: number, state: TaskState, heldBy: TaskCard["heldBy"] = []): TaskCard => ({ ...card(id, state), type: "human", developer: true, heldBy });
    const menuOf = async (id: number) => {
      fireEvent.click(screen.getByRole("button", { name: `Menu of demo#${id}` }));
      const menu = document.querySelector(`[data-task='${id}'] [data-menu]`) as HTMLElement;
      await within(menu).findByRole("button", { name: "Move to project…" });
      return menu;
    };
    const labels = (menu: HTMLElement) => within(menu).getAllByRole("button").map((b) => b.textContent);

    it.each([
      ["backlog", ["Make ready", "Start", "Close as done", "Drop", "Move to project…", "Hand to an agent…"]],
      ["ready", ["Start", "Put back to Backlog", "Close as done", "Drop", "Move to project…"]],
      ["doing", ["Put back to Ready", "Put back to Backlog", "Close as done", "Drop", "Move to project…"]],
    ] as const)("offers in %s what its page offers, and never the model", async (state, expected) => {
      renderBoard([human(1, state)]);
      expect(labels(await menuOf(1))).toEqual(expected);
    });

    it("hands a Backlog one over from its menu with the page's form: the type and the model", async () => {
      renderBoard([human(1, "backlog")]);
      fireEvent.click(within(await menuOf(1)).getByRole("button", { name: "Hand to an agent…" }));
      const form = await screen.findByRole("form", { name: "Hand demo#1 to an agent" });
      expect(within(form).getAllByRole("button").map((b) => b.textContent)).toEqual(["Hand over", "Cancel"]);
      expect(within(form).queryByRole("combobox", { name: "Type" })).not.toBeNull();
      fireEvent.change(await within(form).findByRole("combobox", { name: "Type" }), { target: { value: "fixer" } });
      fireEvent.change(within(form).getByRole("textbox", { name: "Model" }), { target: { value: "haiku" } });
      fireEvent.click(within(form).getByRole("button", { name: "Hand over" }));
      await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/1/edit", contentType: "application/json", body: { type: "fixer", model: "haiku" } }]));
    });

    it("starts and puts back like the page's buttons", async () => {
      renderBoard([human(1, "ready"), human(2, "doing")]);
      fireEvent.click(within(await menuOf(1)).getByRole("button", { name: "Start" }));
      await waitFor(() => expect(posts.map((p) => p.path)).toEqual(["/api/tasks/1/start"]));
      fireEvent.click(within(await menuOf(2)).getByRole("button", { name: "Put back to Ready" }));
      await waitFor(() => expect(posts.map((p) => p.path)).toEqual(["/api/tasks/1/start", "/api/tasks/2/ready"]));
    });

    // Task 477: the new moves from the menu.
    it("starts one from the Backlog and puts one back to the Backlog from Doing", async () => {
      renderBoard([human(1, "backlog"), human(2, "doing")]);
      fireEvent.click(within(await menuOf(1)).getByRole("button", { name: "Start" }));
      await waitFor(() => expect(posts.map((p) => p.path)).toEqual(["/api/tasks/1/start"]));
      fireEvent.click(within(await menuOf(2)).getByRole("button", { name: "Put back to Backlog" }));
      await waitFor(() => expect(posts.map((p) => [p.path, p.body])).toEqual([["/api/tasks/1/start", {}], ["/api/tasks/2/backlog", {}]]));
    });

    it("does not start a held one, as on its page", async () => {
      renderBoard([human(1, "ready", [{ id: 5, project: "demo", state: "doing", title: "Base" }])]);
      const start = within(await menuOf(1)).getByRole("button", { name: "Start" });
      expect((start as HTMLButtonElement).disabled).toBe(true);
      expect(start.getAttribute("title")).toBe("Waits for demo#5 to be Done");
    });
  });

  // Task 477: an agent's Ready task goes back to the Backlog only while it never started.
  it("offers Put back to Backlog on a Ready agent's card never started, not on one that started, and sends it", async () => {
    renderBoard([{ ...card(1, "ready"), dirChangeable: true }, card(2, "ready")]);
    fireEvent.click(screen.getByRole("button", { name: "Menu of demo#2" }));
    const started = document.querySelector("[data-task='2'] [data-menu]") as HTMLElement;
    await within(started).findByRole("button", { name: "Move to project…" });
    expect(within(started).queryByRole("button", { name: "Put back to Backlog" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Menu of demo#1" }));
    const menu = document.querySelector("[data-task='1'] [data-menu]") as HTMLElement;
    await within(menu).findByRole("button", { name: "Move to project…" });
    expect(within(menu).getAllByRole("button").map((b) => b.textContent)).toEqual(["Put back to Backlog", "Close as done", "Drop", "Move to project…", "Change model…"]);
    fireEvent.click(within(menu).getByRole("button", { name: "Put back to Backlog" }));
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual(["/api/tasks/1/backlog"]));
  });

  it("closes on Escape, on a click elsewhere, and after an action", async () => {
    renderBoard([card(1, "backlog")]);
    const toggle = screen.getByRole("button", { name: "Menu of demo#1" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector("[data-menu]")).toBeNull();
    fireEvent.click(toggle);
    fireEvent.mouseDown(document.body);
    expect(document.querySelector("[data-menu]")).toBeNull();
    fireEvent.click(toggle);
    click("Make ready");
    await waitFor(() => expect(document.querySelector("[data-menu]")).toBeNull());
    expect(posts.map((p) => p.path)).toEqual(["/api/tasks/1/ready"]);
  });
});
