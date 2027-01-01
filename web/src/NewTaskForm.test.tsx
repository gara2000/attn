import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { asksToStay, Guarded } from "./guarded.js";
import { BoardView } from "./BoardView.js";
import type { ProjectSummary, TaskCard } from "./api.js";
import { fieldText, typeInto } from "./typing.js";

const projects: ProjectSummary[] = [
  { name: "default", isDefault: true, openTasks: 0 },
  { name: "demo", isDefault: false, openTasks: 0 },
];
const DIRS: Record<string, string[]> = { demo: ["/tmp/C6", "/work/demo"], default: ["/work/default"] };

let tasks: TaskCard[];
let posts: { path: string; body: unknown }[];
let refuseNext: string | undefined;
/** While set, a creation waits for it before it is answered. */
let holdCreation: Promise<void> | undefined;
/** The user's task.start, when set, and each project's project.dir, as GET /api/settings answers them. */
let taskStart: string | undefined;
let projectDirs: Record<string, string>;

beforeEach(() => {
  tasks = [];
  posts = [];
  refuseNext = undefined;
  holdCreation = undefined;
  taskStart = undefined;
  projectDirs = {};
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const url = new URL(path, "http://127.0.0.1");
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { description: string; project: string; state: TaskCard["state"] };
      posts.push({ path, body });
      if (holdCreation !== undefined) await holdCreation;
      if (refuseNext !== undefined) {
        const error = refuseNext;
        refuseNext = undefined;
        return Response.json({ error }, { status: 400 });
      }
      const task: TaskCard = {
        id: tasks.length + 1,
        project: body.project,
        state: body.state,
        title: body.description,
        folder: null,
        model: null, modelUsed: null, modelFrom: null,
        priority: "medium", stateSince: new Date().toISOString(),
        triage: false, type: "builder", developer: false, waitedForBy: [],
        filedBy: null, seen: 0,
        heldBy: [], dirChangeable: false, dropLanes: [], approved: false, withLead: null, leadWaiting: false, lead: null, slicesDone: null, mergeQueue: null, mergePlace: null, permissions: "confined",
      };
      tasks.push(task);
      return Response.json({ id: task.id, project: task.project, state: task.state });
    }
    if (url.pathname === "/api/projects") return Response.json(projects);
    if (url.pathname === "/api/types") return Response.json([{ name: "builder", icon: "👷", handsBack: "a pull request" }, { name: "human", icon: "🙋", handsBack: "nothing: you work it yourself", developer: true }]);
    if (url.pathname === "/api/settings") {
      const level = url.searchParams.get("project");
      if (level === null) return Response.json([{ key: "task.start", value: taskStart ?? "ready", stored: taskStart !== undefined }]);
      return Response.json([{ key: "project.dir", value: projectDirs[level] ?? null, stored: level in projectDirs }]);
    }
    if (url.pathname === "/api/dirs") return Response.json(DIRS[url.searchParams.get("project")!] ?? []);
    const project = url.searchParams.get("project");
    return Response.json(tasks.filter((t) => project === null || t.project === project));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderBoard(address = "/") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Guarded at={address}>
        <BoardView />
      </Guarded>
    </QueryClientProvider>,
  );
}

const form = () => screen.getByRole("form", { name: "New task" });
const field = (name: string | RegExp) => within(form()).getByLabelText(name) as HTMLInputElement;
const suggestions = () => [...form().querySelectorAll("[data-field=dir-suggestions] option")].map((o) => o.getAttribute("value"));
/** The description's box, a MarkdownField, found by its name once its editor is made. */
const descriptionBox = () => within(form()).findByRole("textbox", { name: "Description (Markdown)" });
const typeDescription = async (text: string) => void (await typeInto(await descriptionBox(), text));
const type = (name: string | RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
// The types come from the daemon: choose one once they are offered.
async function chooseType(name = "builder") {
  await waitFor(() => expect(within(form()).getByRole("option", { name: new RegExp(name) })).toBeTruthy());
  type("Type", name);
}

describe("the New task form", () => {
  it("offers the developer's own type with no model, and says Ready is theirs to start; the request carries no model", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(within(form()).queryByLabelText("Model (optional)")).not.toBeNull();
    await chooseType("human");
    expect(within(form()).queryByLabelText("Model (optional)")).toBeNull();
    expect(within(form()).getByLabelText("Ready (you start it)")).toBeTruthy();
    await typeDescription("Rotate the key");
    fireEvent.change(field("Directory"), { target: { value: "/work/demo" } });
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toMatchObject({ type: "human", state: "ready" });
    expect(posts[0]!.body).not.toHaveProperty("model");
  });

  it("opens from the board on the project it shows, in Ready, with the project's directories suggested", async () => {
    renderBoard("/?project=demo");
    expect(screen.queryByRole("form", { name: "New task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(field("Project").value).toBe("demo");
    expect((within(form()).getByLabelText(/^Ready/) as HTMLInputElement).checked).toBe(true);
    expect((within(form()).getByLabelText("Backlog") as HTMLInputElement).checked).toBe(false);
    expect(field("Model (optional)").value).toBe("");
    await waitFor(() => expect(suggestions()).toEqual(["/tmp/C6", "/work/demo"]));
    expect(field("Directory").getAttribute("list")).toBe(form().querySelector("datalist")!.id);
  });

  it("starts on the default project when the board shows them all, and suggests again when the project changes", async () => {
    renderBoard("/");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await waitFor(() => expect(field("Project").value).toBe("default"));
    await waitFor(() => expect(suggestions()).toEqual(["/work/default"]));
    type("Project", "demo");
    await waitFor(() => expect(suggestions()).toEqual(["/tmp/C6", "/work/demo"]));
  });

  it("cannot be sent without a description, a directory and a type", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const create = within(form()).getByRole("button", { name: "Create task" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    // Nothing typed is nothing to lose; a description typed is, so the browser is asked to warn before the page goes.
    expect(asksToStay()).toBe(false);
    await typeDescription("Do it");
    expect(asksToStay()).toBe(true);
    expect(create.disabled).toBe(true);
    type("Directory", "/tmp/C6");
    expect(create.disabled).toBe(true);
    await chooseType();
    expect(create.disabled).toBe(false);
  });

  it("sends what was typed as JSON, model left out when blank; the form closes and the task is on the board", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await typeDescription("# Ask me a colour\n\nThen tell me which I chose");
    type("Directory", "/tmp/C6");
    await chooseType();
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "New task" })).toBeNull());
    expect(posts).toEqual([
      {
        path: "/api/tasks",
        body: { description: "# Ask me a colour\n\nThen tell me which I chose", dir: "/tmp/C6", project: "demo", type: "builder", priority: "medium", state: "ready" },
      },
    ]);
    const ready = await screen.findByRole("region", { name: "Ready" });
    expect(within(ready).getByText("demo#1")).toBeTruthy();
  });

  it("offers the five levels, Medium chosen, and sends the level chosen", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const group = within(form()).getByRole("radiogroup", { name: "Priority" });
    const levels = within(group).getAllByRole("radio");
    expect(levels.map((o) => o.textContent)).toEqual(["Highest", "High", "Medium", "Low", "Lowest"]);
    expect(levels.filter((o) => o.getAttribute("aria-checked") === "true").map((o) => o.textContent)).toEqual(["Medium"]);
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    await chooseType();
    fireEvent.click(within(group).getByRole("radio", { name: "High" }));
    expect(within(group).getByRole("radio", { name: "High" }).getAttribute("aria-checked")).toBe("true");
    expect(within(group).getByRole("radio", { name: "Medium" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect((posts[0]!.body as { priority: string }).priority).toBe("high");
  });

  it("moves the priority with the arrow keys, only the chosen chip in the tab order", () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const group = within(form()).getByRole("radiogroup", { name: "Priority" });
    const radio = (name: string) => within(group).getByRole("radio", { name });
    expect(within(group).getAllByRole("radio").map((o) => o.tabIndex)).toEqual([-1, -1, 0, -1, -1]);
    fireEvent.keyDown(radio("Medium"), { key: "ArrowLeft" });
    expect(radio("High").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(radio("High"));
    fireEvent.keyDown(radio("High"), { key: "ArrowRight" });
    fireEvent.keyDown(radio("Medium"), { key: "ArrowRight" });
    expect(radio("Low").getAttribute("aria-checked")).toBe("true");
    expect(radio("Low").tabIndex).toBe(0);
  });

  it("sends the title when one is typed, trimmed", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(field("Title (optional)").value).toBe("");
    type("Title (optional)", "  Ask me a colour ");
    await typeDescription("Then tell me which I chose");
    type("Directory", "/tmp/C6");
    await chooseType();
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({
      title: "Ask me a colour",
      description: "Then tell me which I chose",
      dir: "/tmp/C6",
      project: "demo",
      type: "builder",
      priority: "medium",
      state: "ready",
    });
  });

  it("sends the model and Backlog when chosen", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    await chooseType();
    type("Model (optional)", " haiku ");
    fireEvent.click(within(form()).getByLabelText("Backlog"));
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ description: "Go", dir: "/tmp/C6", project: "demo", model: "haiku", type: "builder", priority: "medium", state: "backlog" });
  });

  it("starts in Backlog when the user's task.start says so, and sends what is chosen", async () => {
    taskStart = "backlog";
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await waitFor(() => expect((within(form()).getByLabelText("Backlog") as HTMLInputElement).checked).toBe(true));
    expect((within(form()).getByLabelText(/^Ready/) as HTMLInputElement).checked).toBe(false);
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    await chooseType();
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toMatchObject({ state: "backlog" });
  });

  it("fills the directory with the project's project.dir at opening and when a project with one is chosen", async () => {
    projectDirs = { demo: "/tmp/scratch" };
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await waitFor(() => expect(field("Directory").value).toBe("/tmp/scratch"));
    // A project without one leaves what is there; choosing one with it fills it again.
    type("Project", "default");
    type("Directory", "/work/mine");
    await waitFor(() => expect(suggestions()).toEqual(["/work/default"]));
    expect(field("Directory").value).toBe("/work/mine");
    type("Project", "demo");
    await waitFor(() => expect(field("Directory").value).toBe("/tmp/scratch"));
    // What is typed after the fill stays.
    type("Directory", "/tmp/other");
    await new Promise((r) => setTimeout(r, 20));
    expect(field("Directory").value).toBe("/tmp/other");
  });

  it("offers the types, with no None among them and none chosen to begin with, and sends the one chosen", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const select = within(form()).getByRole("combobox", { name: "Type" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.required).toBe(true);
    await waitFor(() =>
      expect([...select.options].map((o) => o.textContent)).toEqual(["Choose a type", "👷 builder (hands back a pull request)", "🙋 human (you work it yourself)"]),
    );
    expect(select.options[0]!.disabled).toBe(true);
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    type("Type", "builder");
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ description: "Go", dir: "/tmp/C6", project: "demo", type: "builder", priority: "medium", state: "ready" });
  });

  it("sends the tasks it depends on, as typed, when there are any", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    await chooseType();
    type("Depends on (optional)", " 1, default#2 3,");
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toMatchObject({ dependsOn: ["1", "default#2", "3"] });
  });

  it("suggests tasks of the form's project first for what it depends on, and sends the one taken", async () => {
    const card = (id: number, project: string): TaskCard => ({
      id, project, state: "doing", title: `Task ${id}`, folder: null, model: null, modelUsed: null, modelFrom: null,
      priority: "medium", stateSince: new Date().toISOString(), triage: false, type: "builder", developer: false, waitedForBy: [], filedBy: null, seen: 0, heldBy: [], dirChangeable: false, dropLanes: [], approved: false, withLead: null, leadWaiting: false, lead: null, slicesDone: null, mergeQueue: null, mergePlace: null, permissions: "confined",
    });
    tasks = [card(1, "default"), card(10, "demo"), card(11, "default"), card(12, "demo")];
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    await chooseType();
    type("Depends on (optional)", "1");
    const options = within(await within(form()).findByRole("listbox", { name: "Suggested tasks" })).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "default#1(doing)Task 1",
      "demo#12(doing)Task 12",
      "demo#10(doing)Task 10",
      "default#11(doing)Task 11",
    ]);
    fireEvent.click(options[2]!);
    expect(field("Depends on (optional)").value).toBe("10, ");
    expect(posts).toEqual([]);
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toMatchObject({ dependsOn: ["10"] });
  });

  it("shows a refusal as the daemon said it and keeps what was typed", async () => {
    refuseNext = "/nope does not exist; a task's directory must be an existing directory.";
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await typeDescription("Keep me");
    type("Directory", "/nope");
    await chooseType();
    type("Depends on (optional)", "99");
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    expect((await within(form()).findByRole("alert")).textContent).toBe(
      "/nope does not exist; a task's directory must be an existing directory.",
    );
    // In the pinned footer, not in the scrolling body, so a short window never hides it.
    expect(within(form()).getByRole("alert").parentElement!.closest(".overflow-y-auto")).toBeNull();
    expect(fieldText(await descriptionBox())).toBe("Keep me");
    expect(field("Directory").value).toBe("/nope");
    expect(field("Depends on (optional)").value).toBe("99");
    expect(tasks).toEqual([]);
  });

  it("types the description formatted and sends it as Markdown", async () => {
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const box = await descriptionBox();
    await typeInto(box, "# Goal\n- one");
    expect(box.querySelector("h1")?.textContent).toBe("Goal");
    expect(box.querySelector("ul > li")?.textContent).toBe("one");
    type("Directory", "/tmp/C6");
    await chooseType();
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toMatchObject({ description: "# Goal\n\n- one" });
  });

  it("cannot be typed in while the creation is pending", async () => {
    let release = () => {};
    holdCreation = new Promise<void>((resolve) => (release = resolve));
    renderBoard("/?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    await typeDescription("Go");
    type("Directory", "/tmp/C6");
    await chooseType();
    fireEvent.click(within(form()).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(async () => expect((await descriptionBox()).getAttribute("contenteditable")).toBe("false"));
    release();
  });

  it("closes on Cancel, sending nothing", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    fireEvent.click(within(form()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "New task" })).toBeNull();
    expect(posts).toEqual([]);
  });

  it("opens in a dialog over the board, which ✕ and Escape close", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    const dialog = form().closest("dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.hasAttribute("open")).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("form", { name: "New task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    fireEvent(form().closest("dialog")!, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("form", { name: "New task" })).toBeNull();
    expect(posts).toEqual([]);
  });

  it("takes the focus in on opening and gives it back to the New task button on closing", () => {
    renderBoard();
    const button = screen.getByRole("button", { name: "New task" });
    button.focus();
    fireEvent.click(button);
    expect(form().contains(document.activeElement)).toBe(true);
    fireEvent.click(within(form().closest("dialog")!).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(button);
  });
});
