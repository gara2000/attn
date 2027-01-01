import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { TaskView } from "./TaskView.js";
import type { TaskCard, TaskDetail } from "./api.js";
import { typeInto } from "./typing.js";

const SINCE = "2026-11-27T12:00:00.000Z";
type Ref = TaskDetail["dependsOn"][number];
const ref = (id: number, state: Ref["state"], project = "default"): Ref => ({ id, project, state, title: `Task ${id}` });

/** The situation a task in this state is in, with no question open and no pause asked for. */
const situationIn = (state: TaskDetail["state"]): TaskDetail["situation"] =>
  state === "done" || state === "dropped" ? "closed" : state === "doing" ? "working" : state === "attention" ? "paused" : "notRunning";

const detail = (id: number, more: Partial<TaskDetail> = {}): TaskDetail => {
  const task: TaskDetail = {
  id,
  project: "default",
  state: "backlog",
  priority: "medium", stateSince: SINCE,
  triage: false, type: "builder", developer: false,
  filedBy: null, seen: 0,
  dependsOn: [], neededBy: [], heldBy: [], approved: false, withLead: null, leadWaiting: false, lead: null, slices: [], situation: "notRunning", conversation: [],
  createdAt: SINCE,
  title: `Task ${id}`,
  givenTitle: null,
  description: `Task ${id}`,
  dir: null,
  dirChangeable: false,
  worktree: null,
  branch: null,
  model: null, modelUsed: null, modelFrom: null,
  permissions: "confined",
  rules: [],
  failureReason: null,
  limitHold: null,
  docs: [],
  dismissal: null,
  usage: null,
  usageModels: [],
  pullRequests: [],
  ...more,
  };
  return { ...task, situation: more.situation ?? situationIn(task.state) };
};

let tasks: Record<string, TaskDetail>;
let cards: TaskCard[] | undefined;
let posts: { path: string; body: unknown }[];
let refuse: string | undefined;

beforeEach(() => {
  tasks = {};
  cards = undefined;
  posts = [];
  refuse = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      if (refuse !== undefined) return Response.json({ error: refuse }, { status: 409 });
      return Response.json({ id: 1, project: "default", state: "backlog" });
    }
    if (path === "/api/projects") return Response.json([]);
    if (path === "/api/tasks") return cards === undefined ? Response.json({ error: "no" }, { status: 500 }) : Response.json(cards);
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

/** The list under the subheading `name` ("Depends on" or "Needed by"). */
const row = (name: string) => [...document.querySelectorAll("h3")].find((h) => h.textContent === name)?.nextElementSibling;
const button = (name: string) => screen.getByRole("button", { name });
const startAdding = (text: string) => {
  fireEvent.click(button("Add dependency"));
  fireEvent.change(screen.getByLabelText("Depends on"), { target: { value: text } });
};

describe("a task's dependencies", () => {
  it("shows an icon of the state's colour beside each dependency's state", async () => {
    await open(detail(1, { dependsOn: [ref(3, "done")] }));
    const icon = document.querySelector("[data-depends-on='3'] [data-state-icon='done']")!;
    expect(icon.getAttribute("class")).toContain("text-state-done");
  });

  it("shows each Remove (×) with its row's hover or keyboard focus, and none beside what needs the task", async () => {
    await open(detail(1, { dependsOn: [ref(2, "doing")], neededBy: [ref(4, "ready")] }));
    const remove = button("Remove the dependency on default#2");
    expect(remove.className).toContain("reveal");
    expect(remove.closest(".group\\/row")).not.toBeNull();
    expect(row("Depends on")!.querySelectorAll("li")).toHaveLength(1);
    expect(document.querySelector("[data-needed-by='4'] button")).toBeNull();
    expect(screen.queryByText("None yet.")).toBeNull();
  });

  it("lists what it depends on and what needs it, each a link with its state, keeping the board's choices", async () => {
    await open(
      detail(1, { dependsOn: [ref(2, "doing"), ref(3, "done", "demo")], neededBy: [ref(4, "ready")] }),
      "?project=demo",
    );
    expect([...row("Depends on")!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "default#2Task 2Doing",
      "demo#3Task 3Done",
    ]);
    expect(row("Needed by")!.textContent).toBe("default#4Task 4Ready");
    // Every open dependency's row has its Remove, and what needs the task has none.
    for (const li of row("Depends on")!.querySelectorAll("li")) expect(li.querySelector("button[aria-label^='Remove the dependency on']")).not.toBeNull();
    expect(row("Needed by")!.querySelector("button")).toBeNull();
    expect(screen.getByRole("link", { name: "demo#3" }).getAttribute("href")).toBe("/tasks/3?project=demo");
    expect(screen.getByRole("link", { name: "default#4" }).getAttribute("href")).toBe("/tasks/4?project=demo");
  });

  it("has neither list when it has none, and still offers to add", async () => {
    await open(detail(1));
    expect(row("Depends on")).toBeUndefined();
    expect(row("Needed by")).toBeUndefined();
    expect(button("Add dependency")).toBeTruthy();
    expect(screen.getByText("None yet.")).toBeTruthy();
  });

  it.each(["done", "dropped"] as const)("can only be read on a %s task", async (state) => {
    await open(detail(1, { state, dependsOn: [ref(2, "dropped")] }));
    expect(row("Depends on")!.textContent).toBe("default#2Task 2Dropped");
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
    const alert = await within(screen.getByRole("region", { name: "Dependencies" })).findByRole("alert");
    expect(alert.textContent).toBe(refuse);
    // Under the list of what failed, before anything else of the section.
    expect(row("Depends on")!.nextElementSibling).toBe(alert);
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
    await waitFor(() => expect(row("Depends on")!.textContent).toBe("default#2Task 2Done"));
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
    await typeInto(await screen.findByRole("textbox", { name: "Description" }), "Meant for task 1");
    startAdding("99");
    fireEvent.click(screen.getByRole("link", { name: "default#2" }));
    await screen.findByRole("heading", { level: 1, name: "default#2" });
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
    expect(screen.queryByLabelText("Depends on")).toBeNull();
  });
});

describe("the suggestions for what a task depends on", () => {
  const card = (id: number, project = "default", state: TaskCard["state"] = "ready"): TaskCard => ({
    id, project, state, title: `Task ${id}`, folder: null, model: null, modelUsed: null, modelFrom: null, priority: "medium", stateSince: SINCE, triage: false, type: "builder", developer: false, waitedForBy: [], filedBy: null, seen: 0, heldBy: [], dirChangeable: false, dropLanes: [], approved: false, withLead: null, leadWaiting: false, lead: null, slicesDone: null, mergeQueue: null, mergePlace: null, permissions: "confined",
  });
  const field = () => screen.getByLabelText("Depends on") as HTMLInputElement;
  const offered = () => screen.queryAllByRole("option").map((o) => o.querySelector("span")!.textContent);
  const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
  const key = (name: string) => fireEvent.keyDown(field(), { key: name });
  const highlighted = () => screen.queryByRole("option", { selected: true })?.querySelector("span")?.textContent;
  beforeEach(() => {
    cards = [card(1), card(2), card(3, "demo"), card(20), card(21, "demo"), card(25, "default", "doing")];
  });

  it("match a number, and a number is filled in", async () => {
    await open(detail(1));
    startAdding("2");
    await waitFor(() => expect(offered()).toEqual(["default#2", "default#25", "default#20", "demo#21"]));
    expect(screen.getAllByRole("option")[1]!.textContent).toBe("default#25(doing)Task 25");
    fireEvent.click(screen.getAllByRole("option")[1]!);
    expect(field().value).toBe("25, ");
    expect(offered()).toEqual([]);
    fireEvent.click(button("Add"));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/1/dependencies", body: { add: ["25"] } }]));
  });

  it.each(["dem", "demo", "demo#", "demo#2", "DEMO#2"])("match the project's name in %s, and project#number is filled in", async (typed) => {
    await open(detail(1));
    startAdding(typed);
    await waitFor(() => expect(offered()).toEqual(typed.endsWith("2") ? ["demo#21"] : ["demo#21", "demo#3"]));
    fireEvent.click(screen.getAllByRole("option")[0]!);
    expect(field().value).toBe("demo#21, ");
  });

  it("complete the name the caret is in, leaving the others, which are not offered again", async () => {
    await open(detail(1));
    startAdding("20, demo#21 2");
    await waitFor(() => expect(offered()).toEqual(["default#2", "default#25"]));
    fireEvent.click(screen.getAllByRole("option")[1]!);
    expect(field().value).toBe("20, demo#21 25, ");
    // In the middle: "de" put before the last name.
    Object.defineProperty(field(), "selectionStart", { configurable: true, value: 6 });
    type("20, de 25");
    await waitFor(() => expect(offered()).toContain("demo#3"));
    expect(offered()).not.toContain("default#25");
    fireEvent.click(screen.getByRole("option", { name: /demo#3/ }));
    expect(field().value).toBe("20, demo#3 25");
  });

  it("leave out the task itself and those it already depends on", async () => {
    await open(detail(1, { dependsOn: [ref(2, "ready")] }));
    startAdding("def");
    await waitFor(() => expect(offered()).toEqual(["default#25", "default#20"]));
  });

  it("are chosen with the arrows and Enter, which sends nothing; Escape closes them", async () => {
    await open(detail(1));
    startAdding("2");
    await waitFor(() => expect(offered()).toHaveLength(4));
    expect(highlighted()).toBeUndefined();
    key("ArrowUp");
    expect(highlighted()).toBe("demo#21");
    key("ArrowDown");
    key("ArrowDown");
    expect(highlighted()).toBe("default#25");
    expect(field().getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { selected: true }).id);
    expect(key("Enter")).toBe(false); // prevented, so the form is not submitted
    expect(field().value).toBe("25, ");
    expect(posts).toEqual([]);
    type("25, d");
    await waitFor(() => expect(offered()).not.toEqual([]));
    key("Escape");
    expect(offered()).toEqual([]);
    expect(field().value).toBe("25, d");
  });

  it("leave Enter alone when none is highlighted, so a typed name is sent as before", async () => {
    await open(detail(1));
    startAdding("2");
    await waitFor(() => expect(offered()).toHaveLength(4));
    expect(key("Enter")).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Add a dependency to default#1" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/1/dependencies", body: { add: ["2"] } }]));
  });

  it("list every open task on the down arrow in an empty field, not before", async () => {
    await open(detail(1));
    fireEvent.click(button("Add dependency"));
    expect(offered()).toEqual([]);
    key("ArrowDown");
    await waitFor(() => expect(offered()).toEqual(["default#25", "default#20", "default#2", "demo#21", "demo#3"]));
    fireEvent.blur(field());
    expect(offered()).toEqual([]);
  });

  it("are only missing when the tasks cannot be read or none matches; what is typed is still sent", async () => {
    cards = undefined;
    await open(detail(1));
    startAdding("99");
    expect(offered()).toEqual([]);
    fireEvent.click(button("Add"));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/1/dependencies", body: { add: ["99"] } }]));
  });
});
