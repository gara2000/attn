import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { ProjectsView } from "./ProjectsView.js";
import type { ProjectDetail } from "./api.js";

/** The daemon's projects, as far as this screen knows them; a POST that is not refused changes them. */
let projects: ProjectDetail[];
/** Every POST the page made: its address and its body. */
let posts: { path: string; body: unknown }[];
/** A refusal to answer the next POST with, once. */
let refuseNext: { status: number; error: string } | undefined;

const project = (name: string, more: Partial<ProjectDetail> = {}): ProjectDetail => ({
  name,
  isDefault: false,
  openTasks: 0,
  archivedAt: null,
  ...more,
});

beforeEach(() => {
  projects = [
    project("default", { isDefault: true, openTasks: 2 }),
    project("demo", { openTasks: 1 }),
    project("old", { archivedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() }),
  ];
  posts = [];
  refuseNext = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name?: string };
      posts.push({ path, body });
      const refusal = refuseNext;
      refuseNext = undefined;
      if (refusal !== undefined) return Response.json({ error: refusal.error }, { status: refusal.status });
      if (path === "/api/projects") {
        projects.push(project(body.name!));
        return Response.json(projects.at(-1));
      }
      const [, name, action] = /^\/api\/projects\/([^/]+)\/(\w+)$/.exec(path)!;
      const target = projects.find((p) => p.name === name)!;
      if (action === "remove") projects = projects.filter((p) => p !== target);
      else if (action === "rename") target.name = body.name!;
      else target.archivedAt = action === "archive" ? new Date().toISOString() : null;
      return Response.json(action === "remove" ? { name } : target);
    }
    if (path === "/api/projects?all=1") return Response.json(projects);
    return Response.json([]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderView() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ProjectsView />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("list", { name: "Active projects" });
}

const row = (name: string) => document.querySelector<HTMLElement>(`[data-project="${name}"]`)!;
const names = (label: string) =>
  [...screen.getByRole("list", { name: label }).querySelectorAll<HTMLElement>("[data-project]")].map((li) => li.dataset.project);
const buttons = (name: string) => within(row(name)).getAllByRole("button").map((b) => b.textContent);
const click = (project: string, button: string) => fireEvent.click(within(row(project)).getByRole("button", { name: button }));

describe("ProjectsView", () => {
  it("lists active projects, then archived ones, each with the actions that apply", async () => {
    await renderView();
    expect(names("Active projects")).toEqual(["default", "demo"]);
    expect(names("Archived projects")).toEqual(["old"]);
    // The default project is marked, and can only be renamed.
    expect(row("default").querySelector("[data-field=default]")).not.toBeNull();
    expect(buttons("default")).toEqual(["Rename…"]);
    expect(buttons("demo")).toEqual(["Rename…", "Archive", "Delete"]);
    expect(buttons("old")).toEqual(["Rename…", "Restore", "Delete"]);
    expect(row("demo").querySelector("[data-field=open]")!.textContent).toBe("1 open");
    expect(within(row("demo")).getByRole("link", { name: "Board" }).getAttribute("href")).toBe("/?project=demo");
    expect(within(row("demo")).getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("/docs?project=demo");
    expect(within(row("demo")).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings?project=demo");
    expect(row("old").querySelector("[data-field=archived]")!.textContent).toBe("archived 3 h ago");
    expect(within(row("old")).queryByRole("link")).toBeNull();
  });

  it("shows no Archived list when nothing is archived", async () => {
    projects = projects.filter((p) => p.archivedAt === null);
    await renderView();
    expect(screen.queryByRole("list", { name: "Archived projects" })).toBeNull();
  });

  it("adds a project by name, and empties the box", async () => {
    await renderView();
    const form = screen.getByRole("form", { name: "New project" });
    const add = within(form).getByRole("button", { name: "Add project" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true); // nothing typed
    const box = within(form).getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "  shop " } });
    fireEvent.click(add);
    await waitFor(() => expect(names("Active projects")).toEqual(["default", "demo", "shop"]));
    expect(posts).toEqual([{ path: "/api/projects", body: { name: "shop" } }]);
    expect(box.value).toBe("");
  });

  it("shows a refused name as the daemon said it, and keeps what was typed", async () => {
    await renderView();
    refuseNext = { status: 409, error: "A project named demo already exists." };
    const form = screen.getByRole("form", { name: "New project" });
    const box = within(form).getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "demo" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add project" }));
    expect((await within(form).findByRole("alert")).textContent).toBe("A project named demo already exists.");
    expect(box.value).toBe("demo");
    expect(names("Active projects")).toEqual(["default", "demo"]);
  });

  it("renames a project, starting from its name", async () => {
    await renderView();
    click("demo", "Rename…");
    const form = within(row("demo")).getByRole("form", { name: "Rename demo" });
    const box = within(form).getByLabelText("New name") as HTMLInputElement;
    expect(box.value).toBe("demo");
    const rename = within(form).getByRole("button", { name: "Rename" }) as HTMLButtonElement;
    expect(rename.disabled).toBe(true); // the same name
    fireEvent.change(box, { target: { value: "shop" } });
    fireEvent.click(rename);
    await waitFor(() => expect(names("Active projects")).toEqual(["default", "shop"]));
    expect(posts).toEqual([{ path: "/api/projects/demo/rename", body: { name: "shop" } }]);
  });

  it("archives only after confirming, and restores at once", async () => {
    await renderView();
    click("demo", "Archive");
    expect(posts).toEqual([]);
    expect(within(row("demo")).getByRole("group", { name: "Confirm archiving demo" }).textContent).toContain(
      "Archive demo? It and its tasks are hidden until it is restored.",
    );
    click("demo", "Cancel");
    expect(buttons("demo")).toEqual(["Rename…", "Archive", "Delete"]);
    expect(posts).toEqual([]);

    click("demo", "Archive");
    click("demo", "Yes, archive");
    await waitFor(() => expect(names("Archived projects")).toEqual(["demo", "old"]));
    expect(names("Active projects")).toEqual(["default"]);

    click("old", "Restore");
    await waitFor(() => expect(names("Active projects")).toEqual(["default", "old"]));
    expect(posts).toEqual([
      { path: "/api/projects/demo/archive", body: {} },
      { path: "/api/projects/old/restore", body: {} },
    ]);
  });

  it("deletes only after confirming", async () => {
    await renderView();
    click("demo", "Delete");
    expect(posts).toEqual([]);
    expect(within(row("demo")).getByRole("group", { name: "Confirm deleting demo" }).textContent).toContain("Delete demo? This cannot be undone.");
    click("demo", "Yes, delete");
    await waitFor(() => expect(names("Active projects")).toEqual(["default"]));
    expect(posts).toEqual([{ path: "/api/projects/demo/remove", body: {} }]);
  });

  it("shows a refusal on the project it was about, and leaves it as it was", async () => {
    await renderView();
    refuseNext = { status: 409, error: "Project demo has tasks, so it cannot be removed; archive it instead." };
    click("demo", "Delete");
    click("demo", "Yes, delete");
    expect((await within(row("demo")).findByRole("alert")).textContent).toBe(
      "Project demo has tasks, so it cannot be removed; archive it instead.",
    );
    expect(names("Active projects")).toEqual(["default", "demo"]);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("says so when the projects cannot be read", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "broken" }, { status: 500 }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ProjectsView />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Could not read the projects: broken")).toBeTruthy();
  });
});
