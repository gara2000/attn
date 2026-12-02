import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { BoardView } from "./BoardView.js";
import { Task, TaskView } from "./TaskView.js";
import type { TaskCard, TaskDetail } from "./api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const detail = (more: Partial<TaskDetail> = {}): TaskDetail => ({
  id: 12,
  project: "demo",
  state: "attention",
  stateSince: ago(5),
  triage: false,
  filedBy: null,
  dependsOn: [], neededBy: [], heldBy: [], paused: null, notes: [],
  createdAt: ago(600),
  title: "Fruit",
  description: "# Fruit\n\nAsk me **apples or pears**.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nA ──▶ B\n      ▲\n```\n\n<script>alert(1)</script>\n",
  dir: "/Users/me/work/fruit",
  worktree: "/Users/me/.switch/worktrees/task-12",
  branch: "switch/task-12",
  model: "haiku",
  failureReason: null,
  asks: [
    { label: "12-1", kind: "question", decisions: [], question: "Apples or **pears**?", createdAt: ago(60), answer: "`pears`, please", answeredAt: ago(50) },
    { label: "12-2", kind: "handback", decisions: [], question: "Done. See the *pull request*.", createdAt: ago(5), answer: null, answeredAt: null },
  ],
  docs: [
    { id: 4, title: "Plan", body: "## Steps\n\n1. Write the file", writtenBy: "agent", updatedAt: ago(55) },
    { id: 6, title: "Notes", body: "Mine.", writtenBy: "developer", updatedAt: ago(20) },
  ],
  pullRequests: [
    { url: "https://github.com/acme/fruit/pull/7", state: "merged" },
    { url: "https://github.com/acme/fruit/pull/8", state: "open" },
    { url: "https://github.com/acme/fruit/pull/9", state: "closed" },
  ],
  ...more,
});

const bare = (more: Partial<TaskDetail> = {}) =>
  detail({ dir: null, worktree: null, branch: null, model: null, asks: [], docs: [], pullRequests: [], ...more });

const PROJECTS = [
  { name: "default", isDefault: true, openTasks: 0 },
  { name: "demo", isDefault: false, openTasks: 1 },
];

/** The task alone. Its answer box, its actions and its doc buttons send requests, so it needs a query client like the application gives it. */
const renderTask = (task: TaskDetail) => {
  vi.stubGlobal("fetch", async () => Response.json(PROJECTS));
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Task task={task} now={NOW} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const section = (name: string) => screen.getByRole("region", { name });
/** The facts shown, by name. */
const facts = () =>
  Object.fromEntries([...document.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));

describe("Task", () => {
  it("shows a paused task's line and the box that resumes it, even when its agent never asked", () => {
    renderTask(bare({ paused: { line: "Paused by you", since: ago(2) } }));
    const part = section("Conversation");
    expect(within(part).getByText("Paused by you")).toBeTruthy();
    expect(within(part).queryByText(/has not asked anything/)).toBeNull();
    expect(within(part).getByRole("textbox", { name: "Your message to demo#12" })).toBeTruthy();
    expect(within(part).getByRole("button", { name: "Send" })).toBeTruthy();
    expect(within(part).queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("shows no such box for a task that is not paused", () => {
    renderTask(bare({ state: "doing" }));
    expect(document.querySelector("[data-paused]")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Your message to demo#12" })).toBeNull();
  });

  it("marks a triage task beside its state with a link to the task that filed it, and no other", () => {
    const view = renderTask(detail({ triage: true, filedBy: { id: 3, project: "other" } }));
    expect(document.querySelector("header [data-field=triage]")?.textContent).toBe("triage from other#3");
    expect(screen.getByRole("link", { name: "other#3" }).getAttribute("href")).toBe("/tasks/3");
    view.unmount();
    renderTask(detail());
    expect(document.querySelector("[data-field=triage]")).toBeNull();
  });

  it("heads the page with the task's name, its state and how long it has been there", () => {
    renderTask(detail({ stateSince: ago(180) }));
    expect(document.querySelector("header h1")?.textContent).toBe("demo#12");
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Attention");
    const time = document.querySelector("header time")!;
    expect(time.textContent).toBe("for 3 h");
    expect(time.getAttribute("datetime")).toBe(ago(180));
  });

  it("shows the title under the name", () => {
    renderTask(detail());
    expect(document.querySelector("header [data-field=title]")?.textContent).toBe("Fruit");
  });

  it("lists the details sorted by use: project, model, branch, created; directory and worktree are folded", () => {
    renderTask(detail());
    const shown = Object.fromEntries(
      [...section("Details").querySelectorAll(":scope > dl dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent?.replace(/Copy$/, "")]),
    );
    expect(shown).toEqual({
      Project: "demo",
      Model: "haiku",
      Branch: "switch/task-12",
      Created: new Date(ago(600)).toLocaleString(),
    });
    const fold = section("Details").querySelector("details")!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toBe("Directory, Worktree");
    expect(fold.textContent).toContain("/Users/me/work/fruit");
    expect(fold.textContent).toContain("/Users/me/.switch/worktrees/task-12");
  });

  it("copies the branch, directory and worktree to the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    renderTask(detail());
    for (const [what, value] of [
      ["branch", "switch/task-12"],
      ["directory", "/Users/me/work/fruit"],
      ["worktree", "/Users/me/.switch/worktrees/task-12"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: `Copy the ${what}` }));
      expect(writeText).toHaveBeenLastCalledWith(value);
    }
    expect(await screen.findAllByText("Copied")).toHaveLength(3);
  });

  it("leaves out the details not recorded, and gives the reason when Failed", () => {
    renderTask(bare());
    expect(section("Details").querySelector("details")).toBeNull();
    expect([...section("Details").querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["Project", "Created"]);
    cleanup();
    renderTask(bare({ state: "failed", failureReason: "exited without asking" }));
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Failed");
    expect(document.querySelector("[data-field=failed]")?.textContent).toBe("Failed: exited without asking");
  });

  it("puts the rail on one side of the main column, and folds the rail's details on a narrow window", () => {
    renderTask(detail());
    const rail = screen.getByRole("complementary", { name: "Task rail" });
    expect(rail.className).toContain("lg:sticky");
    expect(within(rail).getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Details", "Dependencies", "Pull requests", "Docs"]);
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Details", "Dependencies", "Pull requests", "Docs", "Description", "Conversation",
    ]);
    expect(rail.querySelector(":scope > details")).toBeNull();
    cleanup();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    renderTask(detail());
    const fold = screen.getByRole("complementary", { name: "Task rail" }).querySelector<HTMLDetailsElement>(":scope > details")!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toBe("Details");
    expect(within(fold as HTMLElement).getByRole("region", { name: "Pull requests" })).toBeTruthy();
  });

  it("renders the description from Markdown: heading, bold, table, code block, and a script tag as harmless text", () => {
    renderTask(detail());
    const description = section("Description");
    expect(within(description).getByRole("heading", { name: "Fruit" })).toBeTruthy();
    expect(description.querySelector("strong")?.textContent).toBe("apples or pears");
    expect(within(description).getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2"]);
    expect(description.querySelector("pre > code")?.textContent).toBe("A ──▶ B\n      ▲\n");
    expect(document.querySelector("script")).toBeNull();
    expect(description.textContent).toContain("<script>alert(1)</script>");
  });

  it("shows the conversation newest first, each ask with its answer, both rendered, the open one marked as waiting for you", () => {
    renderTask(detail());
    const asks = within(section("Conversation")).getAllByRole("listitem");
    expect(asks.map((li) => li.getAttribute("data-ask"))).toEqual(["12-2", "12-1"]);

    const [open, answered] = asks as [HTMLElement, HTMLElement];
    expect(within(answered).getByText("ask 12-1")).toBeTruthy();
    expect(answered.querySelector("strong")?.textContent).toBe("pears");
    const answer = answered.querySelector("[data-answer]")!;
    expect(answer.querySelector("code")?.textContent).toBe("pears");
    expect(answer.textContent).toContain("You");
    expect(answered.querySelector("[data-waiting]")).toBeNull();

    expect(open.querySelector("em")?.textContent).toBe("pull request");
    expect(open.querySelector("[data-waiting]")?.textContent).toContain("Waiting for you");
    expect(open.querySelector("[data-answer]")).toBeNull();
  });

  it("puts the answer box under the open ask while the task is in Attention, and nowhere else", () => {
    renderTask(detail());
    const [open, answered] = within(section("Conversation")).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    const box = within(open).getByRole("form", { name: "Answer ask 12-2" });
    expect(within(box).getByRole("textbox")).toBeTruthy();
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Answer", "Approve", "Close task"]);
    expect(within(answered).queryByRole("form")).toBeNull();
    expect(section("Conversation").querySelectorAll("ol form, ol textarea, ol button")).toHaveLength(5);
  });

  it("offers nothing to answer once the task left Attention with its ask open: it says never answered", () => {
    for (const state of ["done", "dropped", "failed"] as const) {
      renderTask(detail({ state }));
      const open = document.querySelector("[data-ask='12-2']")!;
      expect(open.querySelector("[data-unanswered]")?.textContent, state).toBe("Never answered");
      expect(open.querySelector("[data-waiting]"), state).toBeNull();
      expect(section("Conversation").querySelector("ol :is(button, form, input, textarea, select)"), state).toBeNull();
      cleanup();
    }
  });

  it("labels each ask with its kind", () => {
    renderTask(detail());
    expect([...document.querySelectorAll("[data-ask] [data-field=ask-kind]")].map((b) => b.textContent)).toEqual([
      "handback", // newest first
      "question",
    ]);
  });

  it("reverses the conversation with its button, and back again", () => {
    renderTask(detail());
    const order = () => within(section("Conversation")).getAllByRole("listitem").map((li) => li.getAttribute("data-ask"));
    const button = within(section("Conversation")).getByRole("button", { name: "Newest first ↓" });
    fireEvent.click(button);
    expect(order()).toEqual(["12-1", "12-2"]);
    expect(button.textContent).toBe("Oldest first ↑");
    fireEvent.click(button);
    expect(order()).toEqual(["12-2", "12-1"]);
    expect(button.textContent).toBe("Newest first ↓");
  });

  it("shows each note at its place, in both orders, lighter than a question and with nothing to answer", () => {
    const notes = [
      { id: 31, text: "Starting on the **pears**.", createdAt: ago(58) },
      { id: 35, text: "Nearly there.", createdAt: ago(10) },
    ];
    renderTask(detail({ notes }));
    const entries = () => within(section("Conversation")).getAllByRole("listitem");
    const order = () => entries().map((li) => li.getAttribute("data-note") ?? li.getAttribute("data-ask"));
    expect(order()).toEqual(["12-2", "35", "31", "12-1"]);
    const note = entries()[2]!;
    expect(note.querySelector("strong")?.textContent).toBe("pears");
    expect(note.textContent).toContain("Agentnote");
    expect(note.querySelector("[data-field=ask-kind], form, button, [data-waiting], [data-unanswered]")).toBeNull();
    expect(note.className).toContain("border-dashed");
    expect(entries()[0]!.className).not.toContain("border-dashed");
    fireEvent.click(within(section("Conversation")).getByRole("button", { name: "Newest first ↓" }));
    expect(order()).toEqual(["12-1", "31", "35", "12-2"]);
  });

  it("shows the notes of an agent that has not asked anything", () => {
    renderTask(bare({ state: "doing", notes: [{ id: 3, text: "Starting.", createdAt: ago(1) }] }));
    expect(within(section("Conversation")).getByText("Starting.")).toBeTruthy();
    expect(within(section("Conversation")).queryByText("The agent has not asked anything yet.")).toBeNull();
  });

  it("says so when the agent has not asked anything, with nothing to reverse", () => {
    renderTask(bare());
    expect(within(section("Conversation")).getByText("The agent has not asked anything yet.")).toBeTruthy();
    expect(section("Conversation").querySelector("button")).toBeNull();
  });

  it("lists the docs newest first, each with who wrote last and when, as a link that opens it over the page", () => {
    renderTask(detail());
    const docs = within(section("Docs")).getAllByRole("listitem").filter((li) => li.hasAttribute("data-doc"));
    expect(docs.map((li) => li.querySelector("a")?.textContent)).toEqual(["Notes", "Plan"]);
    expect(docs[0]!.textContent).toContain("you · 20 min ago");
    expect(docs[1]!.textContent).toContain("agent · 55 min ago");
    expect(docs[1]!.querySelector("a")?.getAttribute("href")).toBe("/?doc=4");
    expect(docs[1]!.querySelector("details")).toBeNull();
    expect(screen.queryByText("Write the file")).toBeNull();
  });

  it("names the task's docs beside the answer box of the open ask, and nothing when it has none", () => {
    const view = renderTask(detail());
    const waiting = document.querySelector<HTMLElement>("[data-waiting]")!;
    expect(waiting.querySelector("[data-field=docs-to-read]")?.textContent).toBe("Docs: Notes · Plan");
    expect(within(waiting).getByRole("link", { name: "Plan" }).getAttribute("href")).toBe("/?doc=4");
    view.unmount();
    renderTask(detail({ docs: [] }));
    expect(document.querySelector("[data-waiting]")).not.toBeNull();
    expect(document.querySelector("[data-field=docs-to-read]")).toBeNull();
  });

  it("lists the pull requests as #number links that open in a new tab, each with its state as GitHub shows it", () => {
    renderTask(detail());
    const rows = within(section("Pull requests")).getAllByRole("listitem");
    expect(
      rows.map((li) => {
        const badge = li.querySelector("[data-field=pr-state]")!;
        return [
          li.querySelector("a")?.textContent,
          li.querySelector("a")?.getAttribute("href"),
          badge.textContent,
          badge.className.match(/bg-\[#[0-9a-f]+\]/)?.[0],
          badge.querySelector("svg path") !== null,
        ];
      }),
    ).toEqual([
      ["#7", "https://github.com/acme/fruit/pull/7", "Merged", "bg-[#8250df]", true],
      ["#8", "https://github.com/acme/fruit/pull/8", "Open", "bg-[#1f883d]", true],
      ["#9", "https://github.com/acme/fruit/pull/9", "Closed", "bg-[#cf222e]", true],
    ]);
    for (const a of section("Pull requests").querySelectorAll("a")) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toBe("noopener noreferrer");
    }
  });

  it("has no Docs or Pull requests section when the task has none", () => {
    renderTask(bare());
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Details", "Dependencies", "Description", "Conversation",
    ]);
  });

  it("offers nothing to answer when no ask is open: the only buttons are the task's actions", async () => {
    renderTask(bare({ state: "doing" }));
    await screen.findByRole("button", { name: "Move to project…" });
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Move to project…", "Change model…", "Add dependency", "Edit description"]);
    expect(document.querySelector("form, input, textarea, select")).toBeNull();
  });
});

describe("Edit description", () => {
  /** The task, its POSTs recorded and answered with `answer`. */
  function renderEditable(task: TaskDetail, answer: () => Response = () => Response.json({ id: task.id, project: task.project, state: task.state })) {
    const posts: { path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(PROJECTS);
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return answer();
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Task task={task} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return posts;
  }

  it("edits the description from its current text, and sends what was typed", async () => {
    const posts = renderEditable(bare({ state: "backlog", description: "Old text" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    const box = screen.getByRole("textbox", { name: "Description" }) as HTMLTextAreaElement;
    expect(box.value).toBe("Old text");
    expect(screen.queryByText(/keeps the description it started with/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts).toEqual([]);
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "New text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { description: "New text" } }]));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
  });

  it("shows a refusal and keeps what was typed", async () => {
    renderEditable(bare({ state: "doing" }), () =>
      Response.json({ error: "A task description is required" }, { status: 400 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    expect(screen.getByText("Its agent has started and keeps the description it started with.")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("A task description is required");
    expect((screen.getByRole("textbox", { name: "Description" }) as HTMLTextAreaElement).value).toBe("  ");
  });

  it("is not offered for a closed task", () => {
    renderEditable(bare({ state: "done" }));
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
  });
});

/** Renders the application's routes at `address`, the API answered by `answer`. */
function renderAt(address: string, answer: (url: URL) => unknown) {
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, "http://127.0.0.1");
    if (url.pathname === "/api/projects") return Response.json(PROJECTS);
    const body = answer(url);
    return body instanceof Response ? body : Response.json(body);
  });
  vi.stubGlobal("fetch", fetch);
  let location = "";
  function Address() {
    const { pathname, search } = useLocation();
    location = pathname + search;
    return null;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[address]}>
        <Routes>
          <Route path="/" element={<BoardView />} />
          <Route path="/tasks/:id" element={<TaskView />} />
        </Routes>
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, requests: () => fetch.mock.calls.map(([path]) => path), address: () => location };
}

const noSuchTask = (id: string) => Response.json({ error: `No such task: ${id}` }, { status: 404 });

describe("TaskView", () => {
  it("shows the task its address names", async () => {
    const view = renderAt("/tasks/12", () => detail());
    expect(await screen.findByRole("heading", { level: 1, name: "demo#12" })).toBeTruthy();
    expect(view.requests().filter((p) => p !== "/api/projects")).toEqual(["/api/tasks/12"]);
  });

  it("says clearly that there is no such task, without asking again, and still offers the way back", async () => {
    const view = renderAt("/tasks/999", () => noSuchTask("999"));
    expect(await screen.findByRole("heading", { level: 1, name: "No such task" })).toBeTruthy();
    expect(screen.getByText("999")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Back to the board/ }).getAttribute("href")).toBe("/");
    expect(view.requests()).toEqual(["/api/tasks/999"]);
  });

  it("says why when the task cannot be read for another reason", async () => {
    renderAt("/tasks/12", () => Response.json({ error: "database is locked" }, { status: 500 }));
    expect(await screen.findByText("Could not read the task: database is locked")).toBeTruthy();
    expect(screen.queryByText("No such task")).toBeNull();
  });

  it("follows the task: a new ask, then its answer, show when the daemon says something changed", async () => {
    let current = bare({ state: "doing" });
    const view = renderAt("/tasks/12", () => current);
    await screen.findByText("The agent has not asked anything yet.");

    current = bare({ asks: [{ label: "12-1", kind: "question", decisions: [], question: "Apples or pears?", createdAt: ago(0), answer: null, answeredAt: null }] });
    void view.client.invalidateQueries(); // what the "changed" event does (events.test.tsx)
    expect(await screen.findByText("Waiting for you")).toBeTruthy();
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Attention");

    current = bare({
      state: "ready",
      asks: [{ label: "12-1", kind: "question", decisions: [], question: "Apples or pears?", createdAt: ago(0), answer: "pears", answeredAt: ago(0) }],
    });
    void view.client.invalidateQueries();
    expect(await screen.findByText("pears")).toBeTruthy();
    expect(screen.queryByText("Waiting for you")).toBeNull();
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Ready");
  });

  const viewer = () => document.querySelector<HTMLDialogElement>("dialog[data-viewer]")!;

  it("opens a doc of the list in a viewer over the page, the doc in the address beside the board's choices", async () => {
    const view = renderAt("/tasks/12?project=demo", () => detail());
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    expect(viewer().open).toBe(false);
    fireEvent.click(within(section("Docs")).getByRole("link", { name: "Plan" }));
    await waitFor(() => expect(view.address()).toBe("/tasks/12?project=demo&doc=4"));
    expect(viewer().open).toBe(true);
    const box = within(viewer());
    expect(box.getByRole("heading", { level: 2, name: "Plan" }).closest("header")).not.toBeNull();
    expect(viewer().querySelector("header p")?.textContent).toBe(`doc 4 · last written by an agent, ${new Date(ago(55)).toLocaleString()}`);
    expect(box.getByRole("heading", { level: 2, name: "Steps" }).closest("[data-field=doc-body]")).not.toBeNull();
    expect(box.getByRole("link", { name: "Edit" }).getAttribute("href")).toBe("/docs/4/edit");
    expect(box.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(box.getByRole("button", { name: "Close" }).textContent).toBe("✕");
  });

  it("closes the viewer with ✕, Escape or a click outside, back to the address it came from", async () => {
    const view = renderAt("/tasks/12?project=demo", () => detail());
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const close: (() => void)[] = [
      () => fireEvent.click(within(viewer()).getByRole("button", { name: "Close" })),
      () => fireEvent(viewer(), new Event("cancel", { cancelable: true })), // what Escape does in a browser
      () => fireEvent.click(viewer()), // a click on the backdrop lands on the dialog itself
    ];
    for (const how of close) {
      fireEvent.click(within(section("Docs")).getByRole("link", { name: "Notes" }));
      await waitFor(() => expect(viewer().open).toBe(true));
      fireEvent.click(within(viewer()).getByText("Mine.")); // a click inside does not close it
      expect(viewer().open).toBe(true);
      how();
      await waitFor(() => expect(viewer().open).toBe(false));
      expect(view.address()).toBe("/tasks/12?project=demo");
    }
  });

  it("shows the viewer open when the address names a doc of the task, and none for any other doc", async () => {
    const view = renderAt("/tasks/12?doc=6", () => detail());
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    await waitFor(() => expect(viewer().open).toBe(true));
    expect(within(viewer()).getByText("Mine.")).toBeTruthy();
    // Reached directly, closing takes the doc out of the address rather than leaving the page.
    fireEvent.click(within(viewer()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.address()).toBe("/tasks/12"));
    expect(viewer().open).toBe(false);
    cleanup();

    renderAt("/tasks/12?doc=99", () => detail());
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    expect(viewer().open).toBe(false);
    expect(viewer().textContent).toBe("");
  });

  it("keeps what was typed in the answer box while a doc is read from beside it", async () => {
    renderAt("/tasks/12", () => detail());
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const waiting = document.querySelector<HTMLElement>("[data-waiting]")!;
    fireEvent.change(within(waiting).getByRole("textbox"), { target: { value: "Looks good" } });
    fireEvent.click(within(waiting).getByRole("link", { name: "Plan" }));
    await waitFor(() => expect(viewer().open).toBe(true));
    fireEvent(viewer(), new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(viewer().open).toBe(false));
    expect((within(document.querySelector<HTMLElement>("[data-waiting]")!).getByRole("textbox") as HTMLTextAreaElement).value).toBe("Looks good");
  });

  it("deletes a doc after confirming in the viewer's header, and closes the viewer", async () => {
    let current = detail();
    const view = renderAt("/tasks/12", (url) => {
      if (url.pathname === "/api/docs/4/delete") {
        current = detail({ docs: detail().docs.filter((d) => d.id !== 4) });
        return { ...detail().docs[0], project: "demo", taskId: 12, folder: null };
      }
      return current;
    });
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    fireEvent.click(within(section("Docs")).getByRole("link", { name: "Plan" }));
    await waitFor(() => expect(viewer().open).toBe(true));
    fireEvent.click(within(viewer()).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(viewer().querySelector("header")!).getByRole("button", { name: "Delete doc" }));
    await waitFor(() => expect(view.address()).toBe("/tasks/12"));
    expect(viewer().open).toBe(false);
    await waitFor(() => expect(within(section("Docs")).queryByRole("link", { name: "Plan" })).toBeNull());
  });

  it("keeps the viewer open, with the new text, when the task is read again", async () => {
    let current = detail();
    const view = renderAt("/tasks/12?doc=4", () => current);
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    await waitFor(() => expect(viewer().open).toBe(true));
    current = detail({ docs: [{ ...detail().docs[0]!, body: "## Steps\n\n1. Changed" }] });
    void view.client.invalidateQueries();
    expect(await within(viewer()).findByText("Changed")).toBeTruthy();
    expect(viewer().open).toBe(true);
  });

  it("is reached by clicking a card, and goes back to the board with the project still chosen", async () => {
    const cards: TaskCard[] = [
      { id: 12, project: "demo", state: "attention", title: "Fruit", folder: "fruit", model: null, stateSince: ago(5), triage: false, filedBy: null, heldBy: [] },
    ];
    const view = renderAt("/?project=demo&closed=1", (url) =>
      url.pathname === "/api/projects"
        ? [{ name: "demo", isDefault: false, openTasks: 1 }]
        : url.pathname === "/api/tasks"
          ? cards
          : detail(),
    );
    fireEvent.click(await screen.findByRole("link", { name: "Fruit" }));
    expect(await screen.findByRole("heading", { level: 1, name: "demo#12" })).toBeTruthy();
    expect(view.address()).toBe("/tasks/12?project=demo&closed=1");

    fireEvent.click(screen.getByRole("link", { name: /Back to the board/ }));
    await waitFor(() => expect(view.address()).toBe("/?project=demo&closed=1"));
    await waitFor(() =>
      expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("demo"),
    );
    expect((screen.getByRole("checkbox", { name: "Show closed" }) as HTMLInputElement).checked).toBe(true);
  });
});
