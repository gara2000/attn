import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider, useLocation, type DataRouter } from "react-router";
import { LeaveGuard } from "./LeaveGuard.js";
import { asksToStay } from "./guarded.js";
import { App } from "./App.js";
import { clearField, fieldReady, fieldText, typeInto } from "./typing.js";
import type { DocDetail, ProjectSummary, TaskDetail } from "./api.js";

/**
 * React schedules its low-priority renders, the router's change of address among them, with setImmediate.
 * Under load they can come after react-query's timers; `scheduler.late` makes them always do so.
 * Hoisted, as React takes hold of setImmediate when it is loaded.
 */
const scheduler = vi.hoisted(() => {
  const state = { late: false };
  const real = globalThis.setImmediate;
  globalThis.setImmediate = ((run: () => void) => (state.late ? setTimeout(run, 50) : real(run))) as typeof setImmediate;
  return state;
});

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

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const PROJECTS: ProjectSummary[] = [
  { name: "default", isDefault: true, openTasks: 0 },
  { name: "demo", isDefault: false, openTasks: 1 },
];

/** The daemon, as far as these screens know it: every doc, a project's or task 12's. */
let docs: DocDetail[];
/** Every request that changed something: its address and its body. */
let posts: { path: string; body: Record<string, unknown> }[];
/** A refusal to answer the next POST with, once. */
let refuseNext: { status: number; error: string } | undefined;

const doc = (more: Partial<DocDetail> & { id: number }): DocDetail => ({
  title: `Doc ${more.id}`,
  body: `Text of doc ${more.id}.`,
  project: "demo",
  taskId: null,
  folder: null,
  writtenBy: "developer",
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(60),
  ...more,
});

const task = (): TaskDetail => ({
  id: 12,
  project: "demo",
  state: "ready",
  priority: "medium", stateSince: minutesAgo(5),
  triage: false, type: "builder", developer: false,
  filedBy: null, seen: 0,
  dependsOn: [], neededBy: [], heldBy: [], approved: false, withLead: null, leadWaiting: false, lead: null, slices: [], situation: "notRunning", conversation: [],
  createdAt: minutesAgo(600),
  title: "Fruit",
  givenTitle: null,
  description: "Fruit",
  dir: null,
  dirChangeable: false,
  worktree: null,
  branch: null,
  model: null, modelUsed: null, modelFrom: null,
  permissions: "confined",
  rules: [],
  failureReason: null,
  limitHold: null,
  docs: docs.filter((d) => d.taskId === 12).map(({ id, title, body, writtenBy, updatedAt }) => ({ id, title, body, writtenBy, updatedAt })),
  dismissal: null,
  usage: null,
  usageModels: [],
  pullRequests: [],
});

let clock = 0;
const stamp = () => new Date(Date.now() + ++clock).toISOString();

beforeEach(() => {
  docs = [
    doc({ id: 1, title: "House rules", body: "# Rules\n\nBe **kind**.\n\n<script>alert(1)</script>", updatedAt: minutesAgo(120) }),
    doc({ id: 2, title: "Glossary", writtenBy: "agent", updatedAt: minutesAgo(5) }),
    doc({ id: 3, title: "Plan", taskId: 12, writtenBy: "agent" }),
    doc({ id: 4, title: "Elsewhere", project: "default" }),
  ];
  posts = [];
  refuseNext = undefined;
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const { pathname } = new URL(path, "http://127.0.0.1");
      if (init.method === "POST") {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        posts.push({ path: pathname, body });
        if (refuseNext !== undefined) {
          const { status, error } = refuseNext;
          refuseNext = undefined;
          return Response.json({ error }, { status });
        }
        const added = /^\/api\/projects\/([^/]+)\/docs$/.exec(pathname);
        const edited = /^\/api\/docs\/(\d+)\/edit$/.exec(pathname);
        const deleted = /^\/api\/docs\/(\d+)\/delete$/.exec(pathname);
        if (added) {
          const made = doc({ id: 9, project: added[1]!, title: String(body.title), body: String(body.body), updatedAt: stamp() });
          docs.push(made);
          return Response.json(made);
        }
        if (edited) {
          const d = docs.find((x) => x.id === Number(edited[1]))!;
          Object.assign(d, { title: body.title, body: body.body, writtenBy: "developer", updatedAt: stamp() });
          return Response.json(d);
        }
        if (deleted) {
          const d = docs.find((x) => x.id === Number(deleted[1]))!;
          docs = docs.filter((x) => x !== d);
          return Response.json(d);
        }
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      if (pathname === "/api/asks") return Response.json([]);
      if (pathname === "/api/projects") return Response.json(PROJECTS);
      const list = /^\/api\/projects\/([^/]+)\/docs$/.exec(pathname);
      if (list) {
        const name = decodeURIComponent(list[1]!);
        if (!PROJECTS.some((p) => p.name === name)) return Response.json({ error: `There is no project named ${name}.` }, { status: 404 });
        return Response.json(
          docs
            .filter((d) => d.project === name)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .map(({ id, title, taskId, folder, writtenBy, updatedAt }) => ({
              id,
              title,
              task: taskId === null ? null : { id: taskId, title: "Fruit" },
              folder,
              writtenBy,
              updatedAt,
            })),
        );
      }
      const one = /^\/api\/docs\/(\d+)$/.exec(pathname);
      if (one) {
        const d = docs.find((x) => x.id === Number(one[1]));
        return d === undefined ? Response.json({ error: `Doc ${one[1]} does not exist.` }, { status: 404 }) : Response.json({ ...d });
      }
      if (pathname === "/api/tasks/12") return Response.json(task());
      return Response.json({ error: "Not found" }, { status: 404 });
    }),
  );
});
afterEach(() => {
  scheduler.late = false;
  cleanup();
  vi.unstubAllGlobals();
});

/** Where the page is, shown so tests can follow navigation. */
function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}
const address = () => screen.getByTestId("address").textContent;

/** The router of the last `open`, for the browser's Back. */
let router: DataRouter;

/** The whole application at `address`, as main.tsx sets it up; `from` is the screen before it, for Back. */
function open(at: string, from?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retryDelay: 1 } } });
  router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <LeaveGuard>
            <App />
            <Address />
          </LeaveGuard>
        ),
      },
    ],
    { initialEntries: from === undefined ? [at] : [from, at] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The doc titles listed in a group, in order. */
const listed = (group = "Project docs") =>
  [...(screen.queryByRole("region", { name: group })?.querySelectorAll("[data-doc]") ?? [])].map((li) => li.querySelector("[data-field=title]")?.textContent);
const requested = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
const titleBox = () => screen.getByRole("textbox", { name: "Title" });
const textBox = () => screen.getByRole("textbox", { name: "Text (Markdown)" });
/** What the box holds, once its editor is made. */
const boxText = async () => {
  await fieldReady(textBox());
  return fieldText(textBox());
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the Docs screen", () => {
  it("is in the sidebar, and lists the default project's own docs when no project is chosen", async () => {
    open("/");
    fireEvent.click(await screen.findByRole("link", { name: "Docs" }));
    await waitFor(() => expect(listed()).toEqual(["Elsewhere"]));
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).value).toBe("default");
  });

  it("lists a project's own docs, most recently written first, each marked by who wrote it last and linking to its page", async () => {
    open("/docs?project=demo");
    await waitFor(() => expect(listed()).toEqual(["Glossary", "House rules"]));
    const own = screen.getByRole("region", { name: "Project docs" });
    const [glossary, rules] = [...own.querySelectorAll<HTMLElement>("[data-doc]")] as [HTMLElement, HTMLElement];
    expect(glossary.querySelector("[data-field=written-by]")?.textContent).toBe("by an agent");
    expect(rules.querySelector("[data-field=written-by]")?.textContent).toBe("by you");
    expect(glossary.querySelector("time")?.textContent).toBe("5 min ago");
    expect(within(glossary).getByRole("link").getAttribute("href")).toBe("/docs/2");
    expect(glossary.querySelector("[data-field=task]")).toBeNull();
  });

  it("lists the project's task docs as a group of their own, each linking to its doc and directly to its task", async () => {
    open("/docs?project=demo");
    await waitFor(() => expect(listed("Task docs")).toEqual(["Plan"]));
    const plan = screen.getByRole("region", { name: "Task docs" }).querySelector<HTMLElement>("[data-doc]")!;
    expect(within(plan).getByRole("link", { name: "Plan" }).getAttribute("href")).toBe("/docs/3");
    // One link per task, heading its group of docs.
    const task = within(plan.closest<HTMLElement>("[data-task-group]")!).getByRole("link", { name: "demo#12 Fruit" });
    expect(task.getAttribute("href")).toBe("/tasks/12");
    expect(plan.querySelector("[data-field=written-by]")?.textContent).toBe("by an agent");
    fireEvent.click(task);
    await waitFor(() => expect(address()).toBe("/tasks/12"));
  });

  it("changes project from the picker, keeping it in the address; says so when a project has no docs", async () => {
    docs = docs.filter((d) => d.project !== "default");
    open("/docs?project=demo");
    await waitFor(() => expect(listed()).toHaveLength(2));
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "default" } });
    await screen.findByText("No project docs yet.");
    expect(screen.getByText("No task docs yet.")).toBeTruthy();
    expect(address()).toBe("/docs?project=default");
  });

  it("groups a project's own docs by folder: no folder first, then folders in alphabetical order, each doc under its folder by its title", async () => {
    docs.push(
      doc({ id: 5, title: "Stages", folder: "roadmap", updatedAt: minutesAgo(1) }),
      doc({ id: 6, title: "0001 Stack", folder: "adr", updatedAt: minutesAgo(30) }),
      doc({ id: 8, title: "0002 Data", folder: "adr", updatedAt: minutesAgo(2) }),
    );
    open("/docs?project=demo");
    await waitFor(() =>
      expect(listed()).toEqual(["Glossary", "House rules", "0002 Data", "0001 Stack", "Stages"]),
    );
    expect([...document.querySelectorAll("[data-folder]")].map((f) => f.querySelector("[data-field=folder]")?.textContent)).toEqual(["adr", "roadmap"]);
    expect(listed("Folder adr")).toEqual(["0002 Data", "0001 Stack"]);
    expect(listed("Task docs")).toEqual(["Plan"]);
  });

  it("follows the docs without a reload: a doc an agent writes appears after a changed event", async () => {
    open("/docs?project=demo");
    await waitFor(() => expect(listed()).toEqual(["Glossary", "House rules"]));
    docs.push(doc({ id: 7, title: "Written meanwhile", writtenBy: "agent", updatedAt: stamp() }));
    changed();
    await waitFor(() => expect(listed()).toEqual(["Written meanwhile", "Glossary", "House rules"]));
  });
});

describe("the docs tree beside every Docs screen", () => {
  const current = () => [...document.querySelectorAll("[data-doc] a[aria-current=page]")].map((a) => a.querySelector("[data-field=title]")?.textContent);

  it("marks the doc open among its project's docs, on its page and beside its editor", async () => {
    open("/docs/2");
    await screen.findByRole("heading", { level: 1, name: "Glossary" });
    await waitFor(() => expect(current()).toEqual(["Glossary"]));
    expect(listed("Task docs")).toEqual(["Plan"]);
    fireEvent.click(screen.getByRole("link", { name: "Edit" }));
    await screen.findByRole("textbox", { name: "Title" });
    expect(current()).toEqual(["Glossary"]);
  });

  it("names each doc by its title, with who wrote it and when as its description", async () => {
    open("/docs?project=demo");
    await waitFor(() => expect(listed()).toEqual(["Glossary", "House rules"]));
    const link = within(screen.getByRole("region", { name: "Project docs" })).getByRole("link", { name: "Glossary" });
    expect(link.getAttribute("href")).toBe("/docs/2");
    expect(document.getElementById(link.getAttribute("aria-describedby")!)?.textContent).toBe("by an agent 5 min ago");
  });

  it("folds a folder by its heading", async () => {
    docs.push(doc({ id: 6, title: "0001 Stack", folder: "adr" }));
    open("/docs?project=demo");
    await waitFor(() => expect(listed("Folder adr")).toEqual(["0001 Stack"]));
    const folder = document.querySelector<HTMLDetailsElement>("[data-folder=adr] details")!;
    expect(folder.open).toBe(true);
    fireEvent.click(folder.querySelector("summary")!);
    expect(folder.open).toBe(false);
  });

  it("counts the docs at the tree's foot, and says No docs yet for a project with none", async () => {
    docs.push(doc({ id: 6, title: "0001 Stack", folder: "adr" }));
    open("/docs?project=demo");
    await waitFor(() => expect(document.querySelector("[data-field=doc-count]")?.textContent).toBe("4 docs: 3 of the project in 1 folder, 1 written for 1 task"));
    docs = docs.filter((d) => d.project !== "default");
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "default" } });
    await waitFor(() => expect(document.querySelector("[data-field=doc-count]")?.textContent).toBe("No docs yet"));
  });

  it("shows the five docs written last beside the tree, before one is picked, each named whole on hover", async () => {
    for (let i = 10; i < 16; i++) docs.push(doc({ id: i, title: `Note ${i}`, folder: i === 10 ? "notes" : null, updatedAt: minutesAgo(i) }));
    open("/docs?project=demo");
    const lately = await screen.findByRole("list", { name: "Written lately" });
    await waitFor(() =>
      expect(within(lately).getAllByRole("link").map((a) => a.textContent)).toEqual(["Glossary", "notes/Note 10", "Note 11", "Note 12", "Note 13"]),
    );
    expect(within(lately).getAllByRole("link").map((a) => a.getAttribute("title"))).toEqual(["Glossary", "notes/Note 10", "Note 11", "Note 12", "Note 13"]);
    expect(lately.querySelector("[data-doc]")).toBeNull();
  });

  it("asks for no docs of an empty project name, showing the default project's tree", async () => {
    open("/docs/new?project=");
    await waitFor(() => expect(listed()).toEqual(["Elsewhere"]));
    const asked = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([path]) => String(path));
    expect(asked.some((path) => path.includes("/api/projects//docs"))).toBe(false);
  });
});

describe("a doc's page", () => {
  it("renders the doc from Markdown, a script tag as harmless text, with who wrote it last and where it belongs", async () => {
    open("/docs/1");
    expect(await screen.findByRole("heading", { level: 1, name: "House rules" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Rules" })).toBeTruthy();
    expect(document.querySelector(".markdown strong")?.textContent).toBe("kind");
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector(".markdown")?.textContent).toContain("<script>alert(1)</script>");
    expect(document.querySelector("[data-field=doc-line]")?.textContent).toContain("Project doc of demo");
    expect(document.querySelector("[data-field=doc-line] [data-field=written-by]")?.textContent).toBe("you");
  });

  it("shows a doc in a folder as folder/title and names its folder", async () => {
    docs.push(doc({ id: 6, title: "0001 Stack", folder: "adr" }));
    open("/docs/6");
    expect(await screen.findByRole("heading", { level: 1, name: "adr/0001 Stack" })).toBeTruthy();
    expect(document.querySelector("[data-field=doc-line]")?.textContent).toContain("Project doc of demo, folder adr");
  });

  it("names a task doc's task, with a link to it", async () => {
    open("/docs/3");
    const link = await screen.findByRole("link", { name: "demo#12" });
    expect(link.getAttribute("href")).toBe("/tasks/12");
    expect(document.querySelector("[data-field=doc-line] [data-field=written-by]")?.textContent).toBe("an agent");
  });

  it("closes Delete's popover on Escape and on a click outside, the focus back on Delete, deleting nothing", async () => {
    open("/docs/1");
    await screen.findByRole("heading", { level: 1, name: "House rules" });
    const trigger = screen.getByRole("button", { name: "Delete" });
    press("Delete");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Delete House rules" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    press("Delete");
    fireEvent.mouseDown(document.querySelector(".markdown")!);
    expect(screen.queryByRole("group", { name: "Delete House rules" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(posts).toEqual([]);
  });

  it("shows a refused delete beside Delete, the focus back on Delete", async () => {
    open("/docs/1");
    await screen.findByRole("heading", { level: 1, name: "House rules" });
    const trigger = screen.getByRole("button", { name: "Delete" });
    press("Delete");
    refuseNext = { status: 409, error: "Doc 1 is in use." };
    fireEvent.click(within(screen.getByRole("group", { name: "Delete House rules" })).getByRole("button", { name: "Delete doc" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Doc 1 is in use.");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(address()).toBe("/docs/1");
  });

  it("says No such doc for a number that is no doc", async () => {
    open("/docs/99");
    expect(await screen.findByRole("heading", { name: "No such doc" })).toBeTruthy();
  });

  it("deletes only after confirming, then goes back to the project's docs", async () => {
    open("/docs/1");
    await screen.findByRole("heading", { level: 1, name: "House rules" });
    press("Delete");
    const confirm = screen.getByRole("group", { name: "Delete House rules" });
    // Cancel first, and focused; the filled Delete doc last.
    expect(within(confirm).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Delete doc"]);
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(posts).toEqual([]);
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(posts).toEqual([]);
    press("Delete");
    fireEvent.click(within(screen.getByRole("group", { name: "Delete House rules" })).getByRole("button", { name: "Delete doc" }));
    await waitFor(() => expect(address()).toBe("/docs?project=demo"));
    expect(posts).toEqual([{ path: "/api/docs/1/delete", body: {} }]);
    await waitFor(() => expect(listed()).toEqual(["Glossary"]));
  });
});

describe("writing a doc", () => {
  it("writes a new project doc: title, Markdown typed formatted, Save opens it", async () => {
    open("/docs?project=demo");
    fireEvent.click(await screen.findByRole("link", { name: "New doc" }));
    expect(address()).toBe("/docs/new?project=demo");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    fireEvent.change(titleBox(), { target: { value: "Notes" } });
    await typeInto(await screen.findByRole("textbox", { name: "Text (Markdown)" }), "Some **notes**.");
    // The box formats as it is typed: the bold word is an element of the box, with no preview beside it.
    expect(textBox().querySelector("strong")?.textContent).toBe("notes");

    press("Save");
    await waitFor(() => expect(address()).toBe("/docs/9"));
    expect(posts).toEqual([{ path: "/api/projects/demo/docs", body: { title: "Notes", body: "Some **notes**." } }]);
    expect(await screen.findByRole("heading", { level: 1, name: "Notes" })).toBeTruthy();
  });

  it("the editor is one formatted box", async () => {
    for (const path of ["/docs/new?project=demo", "/docs/2/edit", "/docs/new?project=demo&task=12"]) {
      open(path);
      const box = await screen.findByRole("textbox", { name: "Text (Markdown)" });
      await fieldReady(box);
      expect(screen.getAllByRole("textbox", { name: "Text (Markdown)" })).toHaveLength(1);
      expect(document.querySelector("textarea")).toBeNull();
      for (const name of ["Side by side", "Write", "Preview"]) expect(screen.queryByRole("button", { name })).toBeNull();
      expect(screen.queryByRole("region", { name: "Preview of the text" })).toBeNull();
      expect(document.querySelector("[data-preview]")).toBeNull();
      cleanup();
    }
  });

  it("HTML in a doc stays text in the editor", async () => {
    open("/docs/1/edit");
    const box = await screen.findByRole("textbox", { name: "Text (Markdown)" });
    await fieldReady(box);
    expect(fieldText(box)).toContain("<script>alert(1)</script>");
    expect(box.querySelector("script")).toBeNull();
  });

  it("puts Cancel before Save, at the form's end", async () => {
    open("/docs/new?project=demo");
    await screen.findByRole("textbox", { name: "Title" });
    const form = screen.getByRole("form", { name: "New doc in demo" });
    const ends = [...form.querySelectorAll("a, button[type=submit]")].map((e) => e.textContent);
    expect(ends.slice(-2)).toEqual(["Cancel", "Save"]);
  });

  it("shows a refusal as said and keeps the text in the box", async () => {
    open("/docs/new?project=demo");
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "House rules" } });
    await typeInto(textBox(), "mine");
    refuseNext = { status: 409, error: 'Project demo already has a doc titled "House rules" (doc 1).' };
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe('Project demo already has a doc titled "House rules" (doc 1).');
    expect(address()).toBe("/docs/new?project=demo");
    expect(titleBox()).toHaveProperty("value", "House rules");
    expect(await boxText()).toBe("mine");
  });

  it("edits a doc an agent wrote, sending the version it opened, then shows it", async () => {
    open("/docs/2");
    await screen.findByRole("heading", { level: 1, name: "Glossary" });
    fireEvent.click(screen.getByRole("link", { name: "Edit" }));
    expect(address()).toBe("/docs/2/edit");
    expect(await screen.findByRole("textbox", { name: "Title" })).toHaveProperty("value", "Glossary");
    expect(await boxText()).toBe("Text of doc 2.");
    const since = docs[1]!.updatedAt;
    await clearField(textBox());
    await typeInto(textBox(), "- term");
    press("Save");
    await waitFor(() => expect(address()).toBe("/docs/2"));
    expect(posts).toEqual([{ path: "/api/docs/2/edit", body: { title: "Glossary", body: "- term", since } }]);
    await waitFor(() => expect(document.querySelector("[data-field=doc-line] [data-field=written-by]")?.textContent).toBe("you"));
  });

  it("saves a doc opened and not changed with the body it had", async () => {
    const body = "| a | b |\n|---|---|\n| 1 | 2 |\n\n* one\n* two";
    docs[1]!.body = body;
    open("/docs/2/edit");
    await fieldReady(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    press("Save");
    await waitFor(() => expect(address()).toBe("/docs/2"));
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body.body).toBe(body);
  });

  it("keeps what is being typed when the doc changes meanwhile, says so, and keeps the text when the save is refused", async () => {
    open("/docs/2/edit");
    await screen.findByRole("textbox", { name: "Title" });
    const since = docs[1]!.updatedAt;
    await clearField(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    await typeInto(textBox(), "my version");
    // An agent writes the doc; the page hears it and reads the doc again.
    Object.assign(docs[1]!, { body: "the agent's", updatedAt: stamp() });
    changed();
    await waitFor(() => expect(document.querySelector("[data-notice]")?.textContent).toMatch(/written by an agent since you opened it/));
    expect(await boxText()).toBe("my version");

    refuseNext = { status: 409, error: "Doc 2 changed since you opened it (last written by an agent); your text was not saved." };
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Doc 2 changed since you opened it (last written by an agent); your text was not saved.",
    );
    expect(posts).toEqual([{ path: "/api/docs/2/edit", body: { title: "Glossary", body: "my version", since } }]);
    expect(address()).toBe("/docs/2/edit");
    expect(await boxText()).toBe("my version");
  });
});

describe("leaving a doc being written", () => {
  // The confirmation gives the focus back to the box, whose editor then asks where its caret is: jsdom's Range cannot say.
  const measures = Range.prototype as unknown as Record<string, unknown>;
  beforeEach(() => {
    const none = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    measures.getClientRects = () => [none];
    measures.getBoundingClientRect = () => none;
  });
  afterEach(() => {
    delete measures.getClientRects;
    delete measures.getBoundingClientRect;
  });

  it("asks the browser to warn before the page is closed once something is typed, never before", async () => {
    open("/docs/2/edit");
    await fieldReady(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    expect(asksToStay()).toBe(false);
    await typeInto(textBox(), " More.");
    expect(asksToStay()).toBe(true);
  });

  it("stays on the editor, with what was typed, when another screen is picked", async () => {
    open("/docs/2/edit");
    await fieldReady(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    await typeInto(textBox(), " More.");
    fireEvent.click(screen.getByRole("link", { name: "Board" }));
    expect(address()).toBe("/docs/2/edit");
    expect(await boxText()).toContain("More.");
  });

  const confirm = () => screen.findByRole("dialog", { name: "Leave without saving?" });

  it("asks before another screen is opened: Keep writing stays with the text, Leave without saving goes there", async () => {
    open("/docs/2/edit");
    await fieldReady(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    await typeInto(textBox(), " More.");
    fireEvent.click(screen.getByRole("link", { name: "Board" }));
    const dialog = await confirm();
    expect(dialog.textContent).toContain("will be lost");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep writing" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull());
    expect(address()).toBe("/docs/2/edit");
    expect(await boxText()).toContain("More.");

    fireEvent.click(screen.getByRole("link", { name: "Board" }));
    fireEvent.click(within(await confirm()).getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(address()).toBe("/"));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(posts).toEqual([]);
  });

  it("asks before the browser's Back, and before Cancel", async () => {
    open("/docs/2/edit", "/docs/2");
    await fieldReady(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    fireEvent.change(titleBox(), { target: { value: "Glossary, again" } });
    await act(() => router.navigate(-1));
    fireEvent.click(within(await confirm()).getByRole("button", { name: "Keep writing" }));
    await waitFor(() => expect(address()).toBe("/docs/2/edit"));
    expect(titleBox()).toHaveProperty("value", "Glossary, again");

    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    fireEvent.click(within(await confirm()).getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(address()).toBe("/docs/2"));
  });

  it("asks nothing for a doc not changed, or changed back to what it was", async () => {
    open("/docs/2/edit");
    await fieldReady(await screen.findByRole("textbox", { name: "Text (Markdown)" }));
    fireEvent.change(titleBox(), { target: { value: "Other" } });
    expect(asksToStay()).toBe(true);
    fireEvent.change(titleBox(), { target: { value: "Glossary" } });
    expect(asksToStay()).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Board" }));
    await waitFor(() => expect(address()).toBe("/"));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });

  it("asks nothing when the doc is saved, and still asks after a refused save", async () => {
    open("/docs/new?project=demo");
    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Notes" } });
    await typeInto(textBox(), "Some notes.");
    refuseNext = { status: 409, error: "A doc titled Notes exists." };
    press("Save");
    await screen.findByRole("alert");
    expect(asksToStay()).toBe(true);
    press("Save");
    await waitFor(() => expect(address()).toBe("/docs/9"));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(asksToStay()).toBe(false);
  });
});

describe("task docs on the task page", () => {
  it("edits a task doc and comes back to the task", async () => {
    open("/tasks/12");
    const docsSection = await screen.findByRole("region", { name: "Docs" });
    fireEvent.click(within(docsSection).getByRole("link", { name: "Plan" }));
    const viewer = document.querySelector<HTMLElement>("dialog[data-viewer]")!;
    const edit = await within(viewer).findByRole("link", { name: "Edit" });
    expect(edit.getAttribute("href")).toBe("/docs/3/edit");
    fireEvent.click(edit);
    await typeInto(await screen.findByRole("textbox", { name: "Text (Markdown)" }), "1. better step");
    press("Save");
    // Back to the task page, the doc still open over it.
    await waitFor(() => expect(address()).toBe("/tasks/12?doc=3"));
    expect(posts.map((p) => p.path)).toEqual(["/api/docs/3/edit"]);
  });

  it("deletes a task doc after confirming, staying on the task page", async () => {
    open("/tasks/12?doc=3");
    const viewer = await waitFor(() => {
      const open = document.querySelector<HTMLDialogElement>("dialog[data-viewer][open]");
      expect(open).not.toBeNull();
      return open!;
    });
    scheduler.late = true;
    fireEvent.click(within(viewer).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Delete Plan" })).getByRole("button", { name: "Delete doc" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Docs" })).getByText("No docs yet.")).toBeTruthy());
    expect(posts).toEqual([{ path: "/api/docs/3/delete", body: {} }]);
    // The router changes the address in a render of its own, which can come after the section has gone.
    await waitFor(() => expect(address()).toBe("/tasks/12"));
  });
});
