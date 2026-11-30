import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { TaskView } from "./TaskView.js";
import type { TaskDetail } from "./api.js";

const SINCE = "2026-11-27T12:00:00.000Z";
type Ref = TaskDetail["dependsOn"][number];
const ref = (id: number, state: Ref["state"], project = "default"): Ref => ({ id, project, state, title: `Task ${id}` });

const detail = (id: number, more: Partial<TaskDetail> = {}): TaskDetail => ({
  id,
  project: "default",
  state: "backlog",
  stateSince: SINCE,
  triage: false,
  filedBy: null,
  dependsOn: [], neededBy: [], heldBy: [],
  createdAt: SINCE,
  title: `Task ${id}`,
  description: `Task ${id}`,
  dir: null,
  worktree: null,
  branch: null,
  model: null,
  failureReason: null,
  asks: [],
  docs: [],
  pullRequests: [],
  ...more,
});

let tasks: Record<string, TaskDetail>;
let posts: { path: string; body: unknown }[];
let refuse: string | undefined;

beforeEach(() => {
  tasks = {};
  posts = [];
  refuse = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      if (refuse !== undefined) return Response.json({ error: refuse }, { status: 409 });
      return Response.json({ id: 1, project: "default", state: "backlog" });
    }
    if (path === "/api/projects") return Response.json([]);
    return Response.json(tasks[path.replace("/api/tasks/", "")]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(task: TaskDetail, search = "") {
  tasks[task.id] = task;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/tasks/${task.id}${search}`]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskView />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 1, name: `default#${task.id}` });
  return client;
}

const row = (name: string) => [...document.querySelectorAll("dt")].find((dt) => dt.textContent === name)?.nextElementSibling;
const button = (name: string) => screen.getByRole("button", { name });
const startAdding = (text: string) => {
  fireEvent.click(button("Add dependency"));
  fireEvent.change(screen.getByLabelText("Depends on"), { target: { value: text } });
};

describe("a task's dependencies", () => {
  it("lists what it depends on and what needs it, each a link with its state, keeping the board's choices", async () => {
    await open(
      detail(1, { dependsOn: [ref(2, "doing"), ref(3, "done", "demo")], neededBy: [ref(4, "ready")] }),
      "?project=demo",
    );
    expect([...row("Depends on")!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "default#2 (doing)Remove",
      "demo#3 (done)Remove",
    ]);
    expect(row("Needed by")!.textContent).toBe("default#4 (ready)");
    expect(screen.getByRole("link", { name: "demo#3" }).getAttribute("href")).toBe("/tasks/3?project=demo");
    expect(screen.getByRole("link", { name: "default#4" }).getAttribute("href")).toBe("/tasks/4?project=demo");
  });

  it("has neither list when it has none, and still offers to add", async () => {
    await open(detail(1));
    expect(row("Depends on")).toBeUndefined();
    expect(row("Needed by")).toBeUndefined();
    expect(button("Add dependency")).toBeTruthy();
  });

  it.each(["done", "dropped"] as const)("can only be read on a %s task", async (state) => {
    await open(detail(1, { state, dependsOn: [ref(2, "dropped")] }));
    expect(row("Depends on")!.textContent).toBe("default#2 (dropped)");
    expect(screen.queryByRole("button", { name: /dependency/ })).toBeNull();
  });

  it("warns of a dropped dependency when it holds the task or will, and not once the task has started", async () => {
    const warning = () => document.querySelector("[data-field=dropped-dependency]")?.textContent;
    const dependsOn = [ref(2, "dropped"), ref(3, "doing")];
    await open(detail(1, { state: "ready", dependsOn, heldBy: dependsOn }));
    expect(warning()).toBe("⚠ Held by a dropped task: default#2. Remove the dependency or drop this task.");
    cleanup();
    await open(detail(1, { dependsOn }));
    expect(warning()).toBe(
      "⚠ Depends on a dropped task: default#2, so this task will not start when made Ready. Remove the dependency or drop this task.",
    );
    cleanup();
    await open(detail(1, { state: "doing", dependsOn }));
    expect(warning()).toBeUndefined();
  });

  it("adds the tasks typed, then shows the list as read again", async () => {
    await open(detail(1));
    startAdding("2, demo#3");
    tasks[1] = detail(1, { dependsOn: [ref(2, "backlog"), ref(3, "backlog", "demo")] });
    fireEvent.click(button("Add"));
    await waitFor(() => expect(row("Depends on")?.querySelectorAll("li")).toHaveLength(2));
    expect(posts).toEqual([{ path: "/api/tasks/1/dependencies", body: { add: ["2", "demo#3"] } }]);
    expect(screen.queryByLabelText("Depends on")).toBeNull();
  });

  it("sends nothing for an empty field, nor on Cancel", async () => {
    await open(detail(1));
    startAdding(" , ");
    expect((button("Add") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Add a dependency to default#1" }));
    fireEvent.click(button("Cancel"));
    expect(screen.queryByLabelText("Depends on")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("shows a refusal as the daemon said it and keeps what was typed", async () => {
    await open(detail(1));
    refuse = "That would close a circle: default#1 depends on default#2, which depends on default#1. Nothing was changed.";
    startAdding("2");
    fireEvent.click(button("Add"));
    expect((await screen.findByRole("alert")).textContent).toBe(refuse);
    expect((screen.getByLabelText("Depends on") as HTMLInputElement).value).toBe("2");
  });

  it("removes one by its button, the list going with its last, and shows a refusal", async () => {
    await open(detail(1, { dependsOn: [ref(2, "doing")] }));
    refuse = "Task 1 is already closed (done).";
    fireEvent.click(button("Remove the dependency on default#2"));
    expect((await within(row("Depends on") as HTMLElement).findByRole("alert")).textContent).toBe(refuse);
    refuse = undefined;
    tasks[1] = detail(1);
    fireEvent.click(button("Remove the dependency on default#2"));
    await waitFor(() => expect(row("Depends on")).toBeUndefined());
    expect(posts.at(-1)).toEqual({ path: "/api/tasks/1/dependencies", body: { remove: [2] } });
  });

  it("follows the tasks it names when the daemon says something changed", async () => {
    const client = await open(detail(1, { dependsOn: [ref(2, "doing")] }));
    tasks[1] = detail(1, { dependsOn: [ref(2, "done")] });
    void client.invalidateQueries(); // what the "changed" event does (events.test.tsx)
    await waitFor(() => expect(row("Depends on")!.textContent).toContain("default#2 (done)"));
  });

  it("carries nothing typed over to a task opened from a link, even one already read", async () => {
    tasks[2] = detail(2, { neededBy: [ref(1, "backlog")] });
    await open(detail(1, { dependsOn: [ref(2, "backlog")] }));
    fireEvent.click(screen.getByRole("link", { name: "default#2" }));
    await screen.findByRole("heading", { level: 1, name: "default#2" });
    fireEvent.click(screen.getByRole("link", { name: "default#1" }));
    await screen.findByRole("heading", { level: 1, name: "default#1" });
    // Both tasks are known now, so the next link changes the task without a "Loading…" in between.
    fireEvent.click(button("Edit description"));
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Meant for task 1" } });
    startAdding("99");
    fireEvent.click(screen.getByRole("link", { name: "default#2" }));
    await screen.findByRole("heading", { level: 1, name: "default#2" });
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
    expect(screen.queryByLabelText("Depends on")).toBeNull();
  });
});
