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
/** While set, a POST waits for it to be called before it is answered. */
let gate: Promise<void> | undefined;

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
  gate = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name?: string };
      posts.push({ path, body });
      await gate;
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
  await screen.findByRole("table", { name: "Active projects" });
}

const row = (name: string) => document.querySelector<HTMLElement>(`[data-project="${name}"]`)!;
const names = (label: string) =>
  [...screen.getByRole("table", { name: label }).querySelectorAll<HTMLElement>("[data-project]")].map((r) => r.dataset.project);
// A project's actions are in its ⋯ (#335): opened, the popover's buttons, Restore staying in the row.
const openMenu = (name: string) => {
  const menu = within(row(name)).getByRole("button", { name: `Menu of ${name}` });
  if (menu.getAttribute("aria-expanded") !== "true") fireEvent.click(menu);
};
// Every button of the row with the popover open, by its accessible name: the ⋯ counts too.
const buttons = (name: string) => {
  openMenu(name);
  return within(row(name)).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
};
const MENU = new Set(["Rename…", "Archive…", "Delete…"]);
const click = (project: string, button: string) => {
  if (MENU.has(button)) openMenu(project);
  fireEvent.click(within(row(project)).getByRole("button", { name: button }));
};
const addForm = () => {
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  return screen.getByRole("form", { name: "New project" });
};

describe("ProjectsView", () => {
  it("lists active projects, then archived ones, each with the actions that apply", async () => {
    await renderView();
    expect(names("Active projects")).toEqual(["default", "demo"]);
    expect(names("Archived projects")).toEqual(["old"]);
    // The default project is marked, and can only be renamed.
    expect(row("default").querySelector("[data-field=default]")).not.toBeNull();
    expect(buttons("default")).toEqual(["Menu of default", "Rename…"]);
    expect(buttons("demo")).toEqual(["Menu of demo", "Rename…", "Archive…", "Delete…"]);
    expect(buttons("old")).toEqual(["Restore", "Menu of old", "Rename…", "Delete…"]);
    expect(row("demo").querySelector("[data-field=open]")!.textContent).toBe("1");
    expect(within(row("demo")).getByRole("link", { name: "Board" }).getAttribute("href")).toBe("/?project=demo");
    expect(within(row("demo")).getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("/docs?project=demo");
    expect(within(row("demo")).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings?project=demo");
    expect(row("old").querySelector("[data-field=archived]")!.textContent).toBe("3 h ago");
    expect(within(row("old")).queryByRole("link")).toBeNull();
  });

  it("shows no Archived list when nothing is archived", async () => {
    projects = projects.filter((p) => p.archivedAt === null);
    await renderView();
    expect(screen.queryByRole("table", { name: "Archived projects" })).toBeNull();
    expect(screen.getByText("No archived projects.")).toBeTruthy();
  });

  it("adds a project by name, and empties the box", async () => {
    await renderView();
    const form = addForm();
    const add = within(form).getByRole("button", { name: "Add project" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true); // nothing typed
    const box = within(form).getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "  shop " } });
    fireEvent.click(add);
    await waitFor(() => expect(names("Active projects")).toEqual(["default", "demo", "shop"]));
    expect(posts).toEqual([{ path: "/api/projects", body: { name: "shop" } }]);
    // Added, the dialog closes; opened again, its box is empty.
    await waitFor(() => expect(screen.queryByRole("form", { name: "New project" })).toBeNull());
    expect((within(addForm()).getByLabelText("Name") as HTMLInputElement).value).toBe("");
  });

  it("shows a refused name as the daemon said it, and keeps what was typed", async () => {
    await renderView();
    refuseNext = { status: 409, error: "A project named demo already exists." };
    const form = addForm();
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
    click("demo", "Archive…");
    expect(posts).toEqual([]);
    expect(within(row("demo")).getByRole("group", { name: "Confirm archiving demo" }).textContent).toContain(
      "Archive demo? It and its tasks are hidden until it is restored.",
    );
    click("demo", "Cancel");
    expect(buttons("demo")).toEqual(["Menu of demo", "Rename…", "Archive…", "Delete…"]);
    expect(posts).toEqual([]);

    click("demo", "Archive…");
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
    click("demo", "Delete…");
    expect(posts).toEqual([]);
    expect(within(row("demo")).getByRole("group", { name: "Confirm deleting demo" }).textContent).toContain("Delete demo? This cannot be undone.");
    click("demo", "Yes, delete");
    await waitFor(() => expect(names("Active projects")).toEqual(["default"]));
    expect(posts).toEqual([{ path: "/api/projects/demo/remove", body: {} }]);
  });

  it("shows a refusal on the project it was about, and leaves it as it was", async () => {
    await renderView();
    refuseNext = { status: 409, error: "Project demo has tasks, so it cannot be removed; archive it instead." };
    click("demo", "Delete…");
    click("demo", "Yes, delete");
    expect((await within(row("demo")).findByRole("alert")).textContent).toBe(
      "Project demo has tasks, so it cannot be removed; archive it instead.",
    );
    expect(names("Active projects")).toEqual(["default", "demo"]);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  const REFUSAL = "Project demo has 1 open task; close them or move them to another project first.";
  const alerts = () => within(row("demo")).queryAllByRole("alert");

  it("puts the focus on Cancel when Archive… asks, and back on Archive… after Cancel", async () => {
    await renderView();
    click("demo", "Archive…");
    await waitFor(() => expect(document.activeElement).toBe(within(row("demo")).getByRole("button", { name: "Cancel" })));
    click("demo", "Cancel");
    await waitFor(() => expect(document.activeElement).toBe(within(row("demo")).getByRole("button", { name: "Archive…" })));
    click("demo", "Delete…");
    await waitFor(() => expect(document.activeElement).toBe(within(row("demo")).getByRole("button", { name: "Cancel" })));
    click("demo", "Cancel");
    await waitFor(() => expect(document.activeElement).toBe(within(row("demo")).getByRole("button", { name: "Delete…" })));
  });

  it("closes the menu on Escape with the focus back on its ⋯", async () => {
    await renderView();
    const trigger = within(row("demo")).getByRole("button", { name: "Menu of demo" });
    fireEvent.click(trigger);
    expect(within(row("demo")).getByRole("group", { name: "Actions for demo" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(within(row("demo")).queryByRole("group", { name: "Actions for demo" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("shows a refusal in the menu, then full width under the row once it is closed, as one announcement", async () => {
    await renderView();
    refuseNext = { status: 409, error: REFUSAL };
    click("demo", "Archive…");
    click("demo", "Yes, archive");
    const alert = await within(row("demo")).findByRole("alert");
    // The menu is open: it shows the text too, and the one alert is the row's own.
    expect(within(row("demo")).getAllByText(REFUSAL)).toHaveLength(2);
    expect(alerts()).toHaveLength(1);
    click("demo", "Cancel");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(within(row("demo")).queryByRole("group")).toBeNull();
    // Closed, the same node is the refusal, in a row of its own under the project's, across the table.
    expect(alerts()).toEqual([alert]);
    expect(alert.textContent).toBe(REFUSAL);
    expect(within(row("demo")).getAllByText(REFUSAL)).toHaveLength(1);
    expect(alert.closest("tr")!.querySelector("[data-field=open]")).toBeNull();
    expect(alert.closest("td")!.colSpan).toBe(5);
    // Opened again, it is still the one node.
    fireEvent.click(within(row("demo")).getByRole("button", { name: "Menu of demo" }));
    expect(alerts()).toEqual([alert]);
  });

  it.each([["Rename…"], ["Archive…"], ["Delete…"]])("clears a kept refusal when the row's next action, %s, starts", async (next) => {
    await renderView();
    refuseNext = { status: 409, error: REFUSAL };
    click("demo", "Delete…");
    click("demo", "Yes, delete");
    await within(row("demo")).findByRole("alert");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(alerts()).toHaveLength(1);
    click("demo", next);
    await waitFor(() => expect(alerts()).toHaveLength(0));
  });

  it("gives a row one mode at a time: while it is renamed, its ⋯ and Restore give way", async () => {
    await renderView();
    click("old", "Rename…");
    expect(within(row("old")).queryByRole("button", { name: "Menu of old" })).toBeNull();
    expect(within(row("old")).queryByRole("button", { name: "Restore" })).toBeNull();
    fireEvent.click(within(row("old")).getByRole("button", { name: "Cancel" }));
    expect(within(row("old")).getByRole("button", { name: "Menu of old" })).toBeTruthy();
  });

  it("closes New project on Escape and gives the focus back to its button", async () => {
    await renderView();
    const opener = screen.getByRole("button", { name: "New project" });
    opener.focus();
    const form = addForm();
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByLabelText("Name")));
    // The dialog's own Escape is its cancel event.
    fireEvent(form.closest("dialog")!, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "New project" })).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it("disables a row's controls while its request runs, and keeps its popover open until the answer", async () => {
    await renderView();
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    refuseNext = { status: 409, error: REFUSAL };
    click("demo", "Archive…");
    click("demo", "Yes, archive");
    await waitFor(() => expect(posts).toHaveLength(1));
    const inRow = within(row("demo")).getAllByRole("button") as HTMLButtonElement[];
    expect(inRow.length).toBeGreaterThan(2);
    for (const b of inRow) expect(b.disabled).toBe(true);
    // Neither Escape nor a click outside closes it while the request runs.
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(document.body);
    expect(within(row("demo")).getByRole("group", { name: "Confirm archiving demo" })).toBeTruthy();
    // Another project's row is not held.
    expect((within(row("default")).getByRole("button", { name: "Menu of default" }) as HTMLButtonElement).disabled).toBe(false);
    release();
    await within(row("demo")).findByRole("alert");
    expect(within(row("demo")).getByRole("group", { name: "Confirm archiving demo" })).toBeTruthy();
    expect((within(row("demo")).getByRole("button", { name: "Yes, archive" }) as HTMLButtonElement).disabled).toBe(false);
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
