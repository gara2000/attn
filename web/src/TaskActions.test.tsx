import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { actionsFor, TaskActions } from "./TaskActions.js";
import { Board } from "./BoardView.js";
import type { ProjectSummary, TaskCard, TaskState } from "./api.js";

let projects: ProjectSummary[];
/** Every POST the page made: its address and its body. */
let posts: { path: string; contentType: string | null; body: unknown }[];
/** A refusal to answer the next POST with, once. */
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
      return Response.json({ id: 7, project: "demo", state: "ready" });
    }
    if (path === "/api/projects") return Response.json(projects);
    return Response.json([]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderActions(state: TaskState, project = "demo") {
  return render(
    <QueryClientProvider client={client()}>
      <TaskActions task={{ id: 7, project, state }} />
    </QueryClientProvider>,
  );
}

const buttons = () => screen.getAllByRole("button").map((b) => b.textContent);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("actionsFor", () => {
  it("offers only what the core allows in each state", () => {
    expect(actionsFor("backlog")).toEqual(["ready", "done", "drop", "move"]);
    expect(actionsFor("ready")).toEqual(["done", "drop", "move"]);
    expect(actionsFor("attention")).toEqual(["done", "drop", "move"]);
    expect(actionsFor("failed")).toEqual(["retry", "fresh", "done", "drop", "move"]);
    // An agent at work: it cannot be closed; a closed task cannot be closed again.
    for (const state of ["doing", "done", "dropped"] as const) expect(actionsFor(state), state).toEqual(["move"]);
  });
});

describe("TaskActions", () => {
  it.each([
    ["backlog", ["Make ready", "Close as done", "Drop", "Move to project…"]],
    ["ready", ["Close as done", "Drop", "Move to project…"]],
    ["doing", ["Move to project…"]],
    ["attention", ["Close as done", "Drop", "Move to project…"]],
    ["failed", ["Retry", "Retry from scratch", "Close as done", "Drop", "Move to project…"]],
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
    expect(buttons()).toEqual(["Make ready", "Close as done", "Drop"]);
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

  it("shows a refusal as the daemon said it", async () => {
    refuseNext = { status: 409, error: "Task 7 is ready, not in the backlog; only a backlog task can be made ready." };
    renderActions("backlog");
    click("Make ready");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Task 7 is ready, not in the backlog; only a backlog task can be made ready.",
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
    model: null,
    stateSince: new Date().toISOString(),
    triage: false,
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
    ]);
    expect(document.querySelector("[data-task='1'] [data-menu]")).toBeNull();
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
