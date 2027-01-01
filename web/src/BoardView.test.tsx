import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "./App.js";
import { age, Board, BoardView, popoverPlace } from "./BoardView.js";
import type { ProjectSummary, TaskCard } from "./api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const card = (id: number, state: TaskCard["state"], more: Partial<TaskCard> = {}): TaskCard => ({
  id,
  project: "default",
  state,
  title: `Task ${id}`,
  folder: "work",
  model: null, modelUsed: null, modelFrom: null,
  priority: "medium", stateSince: ago(5),
  triage: false, type: "builder", developer: false, waitedForBy: [],
  filedBy: null, seen: 0,
  heldBy: [], dirChangeable: false, dropLanes: [], approved: false, withLead: null, leadWaiting: false, lead: null, slicesDone: null, mergeQueue: null, mergePlace: null, permissions: "confined",
  ...more,
});

const tasks: TaskCard[] = [
  card(1, "backlog", { title: "Waiting in the backlog", project: "demo" }),
  card(2, "ready"),
  card(3, "doing", { model: "haiku", modelUsed: "haiku", folder: "sameboard", stateSince: ago(180) }),
  card(4, "attention", { project: "demo" }),
  card(5, "attention"),
  card(6, "failed"),
  card(7, "done"),
  card(8, "dropped"),
];

const projects: ProjectSummary[] = [
  { name: "default", isDefault: true, openTasks: 4 },
  { name: "demo", isDefault: false, openTasks: 2 },
];

/** The board alone, at `address`: its cards are links, so it needs a router around it. */
function renderBoard(shown: TaskCard[], showClosed: boolean, address = "/") {
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Board tasks={shown} showClosed={showClosed} now={NOW} />
    </MemoryRouter>,
  );
}

/** The cards of each lane or region of a state shown, by task id, in the order of the page (Needs you, In flight, Closed). */
function columns(): Record<string, number[]> {
  return Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>("section[data-state]")].map((column) => [
      column.getAttribute("aria-label")!,
      within(column)
        .queryAllByRole("listitem")
        .map((li) => Number(li.getAttribute("data-task"))),
    ]),
  );
}

describe("age", () => {
  it("says how long ago in the largest whole unit", () => {
    expect(age(ago(0), NOW)).toBe("now");
    expect(age(ago(0.9), NOW)).toBe("now");
    expect(age(ago(1), NOW)).toBe("1 min");
    expect(age(ago(59), NOW)).toBe("59 min");
    expect(age(ago(60), NOW)).toBe("1 h");
    expect(age(ago(60 * 23 + 59), NOW)).toBe("23 h");
    expect(age(ago(60 * 24 * 3), NOW)).toBe("3 d");
    // A clock a little behind the daemon's never shows a negative time.
    expect(age(ago(-2), NOW)).toBe("now");
  });
});

describe("Board", () => {
  it("puts an icon of the state's colour by each lane's title and on each card", () => {
    const states = ["backlog", "ready", "doing", "attention", "failed", "done", "dropped"] as const;
    renderBoard(states.map((s, n) => card(n + 1, s)), true);
    for (const state of states) {
      const column = document.querySelector(`section[data-state="${state}"]`)!;
      const icon = column.querySelector(`h3 [data-state-icon="${state}"]`)!;
      expect(icon.getAttribute("class")!.match(/text-state-(\w+)/)![1]).toBe(state);
      const onCard = column.querySelector(`li [data-state-icon="${state}"]`)!;
      expect(onCard.getAttribute("class")!.match(/text-state-(\w+)/)![1]).toBe(state);
    }
    // Needs you's cards are also edged in their state's colour.
    expect(document.querySelector("[data-task='4']")!.className).toContain("need-attention");
    expect(document.querySelector("[data-task='5']")!.className).toContain("need-failed");
  });

  it("lays the board out by what needs the developer: Needs you, In flight and, with closed tasks, Closed", () => {
    renderBoard(tasks, true);
    const section = (name: string) => screen.getByRole("region", { name });
    expect(within(section("Needs you")).getByRole("heading", { level: 2 }).textContent).toBe("Needs you3asks waiting, failed runs and your tasks agents wait for");
    const regions = (name: string) => [...section(name).querySelectorAll("section[data-state]")].map((r) => r.getAttribute("aria-label"));
    expect(regions("Needs you")).toEqual(["Attention", "Failed"]);
    expect(regions("In flight")).toEqual(["Backlog", "Ready", "Doing", "Merging"]);
    expect(regions("Closed")).toEqual(["Done", "Dropped"]);
    cleanup();
    renderBoard(tasks, false);
    expect(screen.queryByRole("region", { name: "Closed" })).toBeNull();
  });

  it("says how long a card of Needs you has waited, and its id", () => {
    renderBoard([card(4, "attention", { stateSince: ago(5) }), card(6, "failed", { stateSince: ago(180) })], false);
    const attention = document.querySelector("[data-task='4']")!;
    expect(attention.textContent).toContain("default#4Attention for 5 min");
    expect(attention.querySelector("time")?.getAttribute("datetime")).toBe(ago(5));
    expect(document.querySelector("[data-task='6']")!.textContent).toContain("Failed for 3 h");
  });

  it("says when nothing waits for the developer, and No tasks in an empty lane, Failed shown only with a card", () => {
    renderBoard([card(1, "backlog")], false);
    expect(within(screen.getByRole("region", { name: "Needs you" })).getByText("Nothing waits for you.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Attention" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Ready" })).getByText("No tasks")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Backlog" })).queryByText("No tasks")).toBeNull();
    cleanup();
    renderBoard([card(4, "attention")], false);
    expect(screen.queryByRole("region", { name: "Failed" })).toBeNull();
    expect(screen.queryByText("Nothing waits for you.")).toBeNull();
  });

  it("puts each open task in the column of its state, columns in order", () => {
    renderBoard(tasks.filter((t) => t.state !== "done" && t.state !== "dropped"), false);
    expect(Object.keys(columns())).toEqual(["Attention", "Failed", "Backlog", "Ready", "Doing", "Merging"]);
    expect(columns()).toEqual({ Backlog: [1], Ready: [2], Doing: [3], Attention: [4, 5], Merging: [], Failed: [6] });
  });

  it("adds Done and Dropped when closed tasks are shown", () => {
    renderBoard(tasks, true);
    expect(Object.keys(columns())).toEqual(["Attention", "Failed", "Backlog", "Ready", "Doing", "Merging", "Done", "Dropped"]);
    expect(columns()).toEqual({
      Backlog: [1],
      Ready: [2],
      Doing: [3],
      Attention: [4, 5],
      Merging: [],
      Failed: [6],
      Done: [7],
      Dropped: [8],
    });
  });

  it("shows on a card its name, title, folder, model when set, and how long it has been in its state", () => {
    renderBoard(tasks, false);
    const doing = within(screen.getByRole("region", { name: "Doing" })).getByRole("listitem");
    expect(within(doing).getByText("default#3")).toBeTruthy();
    expect(within(doing).getByText("Task 3")).toBeTruthy();
    expect(doing.querySelector("[data-field=folder]")?.textContent).toBe("sameboard");
    expect(doing.querySelector("[data-field=model]")?.textContent).toBe("haiku");
    expect(doing.querySelector("time")?.textContent).toBe("3 h");
    expect(doing.querySelector("time")?.getAttribute("datetime")).toBe(ago(180));

    const backlog = within(screen.getByRole("region", { name: "Backlog" })).getByRole("listitem");
    expect(within(backlog).getByText("demo#1")).toBeTruthy();
    expect(backlog.querySelector("[data-field=model]")).toBeNull();
  });

  it("draws a task that waits to merge in the Merging lane, last of In flight, and not in Attention", () => {
    renderBoard([card(4, "attention", { approved: true, mergePlace: 1 }), card(5, "attention")], false);
    const lanes = [...screen.getByRole("region", { name: "In flight" }).querySelectorAll("section[data-state]")].map((r) => r.getAttribute("aria-label"));
    expect(lanes.at(-1)).toBe("Merging");
    expect(screen.getByRole("region", { name: "Needs you" }).querySelector("section[data-state=attention]")).not.toBeNull();
    const attention = within(screen.getByRole("region", { name: "Attention" })).getAllByRole("listitem");
    expect(attention.map((c) => c.getAttribute("data-task"))).toEqual(["5"]);
    const merging = within(screen.getByRole("region", { name: "Merging" })).getAllByRole("listitem");
    expect(merging.map((c) => [c.getAttribute("data-task"), c.querySelector("[data-field=approved]")?.textContent])).toEqual([["4", "✓ Approved"]]);
  });

  it("draws a task whose ask is with its lead in the With lead lane, between Doing and Merging, its card naming the lead (task 139)", () => {
    const lead = { id: 9, project: "demo" };
    renderBoard([card(3, "doing"), card(4, "attention", { withLead: lead, lead }), card(5, "attention")], false);
    expect(Object.keys(columns())).toEqual(["Attention", "Backlog", "Ready", "Doing", "With lead", "Merging"]);
    expect(columns()).toMatchObject({ Doing: [3], "With lead": [4], Attention: [5] });
    const withLead = screen.getByRole("region", { name: "With lead" });
    expect(within(withLead).getByRole("heading").textContent).toContain("1");
    const line = within(withLead).getByText(/with its lead/);
    expect(line.textContent).toBe("with its lead demo#9");
    expect(within(line).getByRole("link", { name: "demo#9" }).getAttribute("href")).toBe("/tasks/9");
  });

  it("leaves the With lead column out when no ask is with a lead", () => {
    renderBoard([card(5, "attention")], false);
    expect(screen.queryByRole("region", { name: "With lead" })).toBeNull();
  });

  it("draws a lead that waits for its slices in Doing with its count, and names a slice's lead wherever it is (task 139)", () => {
    const lead = { id: 4, project: "default" };
    renderBoard(
      [card(4, "attention", { type: "lead", leadWaiting: true, slicesDone: { done: 2, total: 5 } }), card(6, "ready", { lead }), card(7, "attention", { lead })],
      false,
    );
    expect(columns()).toMatchObject({ Ready: [6], Doing: [4], Attention: [7] });
    const leading = screen.getByRole("region", { name: "Doing" }).querySelector("[data-field=leading]");
    expect(leading?.textContent).toBe("leading: 2 of 5 slices done");
    for (const id of [6, 7]) {
      const named = document.querySelector(`[data-task="${id}"] [data-field=lead]`);
      expect(named?.textContent).toBe("slice of default#4");
      expect(within(named as HTMLElement).getByRole("link").getAttribute("href")).toBe("/tasks/4");
    }
  });

  it("shows the Merging column with its heading and a count of 0 when nothing waits to merge", () => {
    renderBoard([card(5, "attention")], false);
    const merging = screen.getByRole("region", { name: "Merging" });
    expect(within(merging).queryAllByRole("listitem")).toEqual([]);
    expect(within(merging).getByRole("heading").textContent).toContain("0");
  });

  it("orders the Merging column by place in the merge queue, with each card's line", () => {
    renderBoard(
      [
        card(4, "attention", { approved: true, mergeQueue: "2nd to merge", mergePlace: 2 }),
        card(5, "attention", { approved: true, mergeQueue: "waiting for CI", mergePlace: 1 }),
      ],
      false,
    );
    const cards = within(screen.getByRole("region", { name: "Merging" })).getAllByRole("listitem");
    expect(cards.map((c) => c.getAttribute("data-task"))).toEqual(["5", "4"]);
    expect(cards.map((c) => c.querySelector("[data-field=approved]")?.parentElement?.textContent)).toEqual([
      "✓ Approved · waiting for CI",
      "✓ Approved · 2nd to merge",
    ]);
  });

  it("marks the card of a task in Doing whose approval stands as Approved, with its place in the merge queue", () => {
    renderBoard([card(3, "doing", { mergeQueue: "resolving conflicts" }), card(9, "doing")], false);
    const cards = within(screen.getByRole("region", { name: "Doing" })).getAllByRole("listitem");
    expect(cards.map((c) => c.querySelector("[data-field=approved]")?.parentElement?.textContent ?? null)).toEqual([
      "✓ Approved · resolving conflicts",
      null,
    ]);
  });

  it("shows each task's type on its card", () => {
    renderBoard([card(1, "backlog", { type: "builder", folder: null }), card(2, "ready", { type: "investigator", folder: null })], false);
    const backlog = within(screen.getByRole("region", { name: "Backlog" })).getByRole("listitem");
    expect(backlog.querySelector("[data-field=type]")?.textContent).toBe("builder");
    const ready = within(screen.getByRole("region", { name: "Ready" })).getByRole("listitem");
    expect(ready.querySelector("[data-field=type]")?.textContent).toBe("investigator");
  });

  it("puts the type's emoji before its name on the card, once the types are known", () => {
    render(
      <MemoryRouter>
        <Board tasks={[card(1, "backlog", { type: "builder", folder: null }), card(2, "ready", { type: "unknown", folder: null })]} showClosed={false} now={NOW} types={TYPES} />
      </MemoryRouter>,
    );
    const backlog = within(screen.getByRole("region", { name: "Backlog" })).getByRole("listitem");
    expect(backlog.querySelector("[data-field=type]")?.textContent).toBe("👷builder");
    expect(backlog.querySelector("[data-field=type-icon]")?.getAttribute("aria-hidden")).toBe("true");
    const ready = within(screen.getByRole("region", { name: "Ready" })).getByRole("listitem");
    expect(ready.querySelector("[data-field=type-icon]")).toBeNull();
  });

  it("marks a triage task's card with a link to the task that filed it, and no other", () => {
    renderBoard([card(1, "backlog", { triage: true, filedBy: { id: 41, project: "other" }, seen: 1, folder: null }), card(2, "ready")], false);
    const backlog = within(screen.getByRole("region", { name: "Backlog" })).getByRole("listitem");
    expect(backlog.querySelector("[data-field=triage]")?.textContent).toBe("triage from other#41");
    expect(within(backlog).getByRole("link", { name: "other#41" }).getAttribute("href")).toBe("/tasks/41");
    const ready = within(screen.getByRole("region", { name: "Ready" })).getByRole("listitem");
    expect(ready.querySelector("[data-field=triage]")).toBeNull();
    expect(document.querySelector("[data-field=seen]")).toBeNull();
  });

  it("marks the card of a task at full permissions, and no confined one (ADR 0013, decision 15)", () => {
    renderBoard([card(1, "backlog", { permissions: "full" }), card(2, "ready")], false);
    const backlog = within(screen.getByRole("region", { name: "Backlog" })).getByRole("listitem");
    expect(backlog.querySelector("[data-field=full-permissions]")?.textContent).toBe("full permissions");
    const ready = within(screen.getByRole("region", { name: "Ready" })).getByRole("listitem");
    expect(ready.querySelector("[data-field=full-permissions]")).toBeNull();
  });

  it("says on a triage task's card how often its problem was seen, once seen again", () => {
    renderBoard([card(1, "backlog", { triage: true, filedBy: { id: 41, project: "other" }, seen: 3 })], false);
    expect(document.querySelector("[data-field=triage]")?.textContent).toBe("triage from other#41 ×3");
    expect(document.querySelector("[data-field=seen]")?.textContent).toBe(" ×3");
    expect(document.querySelector("[data-field=seen]")?.getAttribute("title")).toBe("Other agents saw this problem again and said so instead of filing it again");
  });

  it("keeps the board's choices in the link to the task that filed a triage task", () => {
    renderBoard([card(1, "backlog", { triage: true, filedBy: { id: 41, project: "other" }, seen: 1 })], true, "/?project=demo&closed=1");
    expect(screen.getByRole("link", { name: "other#41" }).getAttribute("href")).toBe("/tasks/41?project=demo&closed=1");
  });

  it("says on a held task's card what it waits for, with its state, in the Ready column, and nothing on another card", () => {
    const ref = (id: number, state: TaskCard["state"]) => ({ id, project: "demo", state, title: `Base ${id}` });
    renderBoard([card(1, "ready", { heldBy: [ref(25, "doing"), ref(26, "failed")] }), card(2, "ready")], false);
    expect(columns().Ready).toEqual([1, 2]);
    const held = document.querySelector("[data-task='1'] [data-field=held]")!;
    expect(held.textContent).toBe("depends on demo#25 Doing, demo#26 Failed");
    expect(held.hasAttribute("data-dropped")).toBe(false);
    expect(document.querySelector("[data-task='2'] [data-field=held]")).toBeNull();
    cleanup();
    renderBoard([card(1, "ready", { heldBy: [ref(25, "dropped")] })], false);
    const warned = document.querySelector("[data-field=held][data-dropped]")!;
    expect(warned.textContent).toBe("⚠ depends on demo#25 Dropped");
    expect(warned.className).toContain("warn");
  });

  it("shows a task's text as text, never as HTML, and a card offers its link and its menu, closed", () => {
    const title = '<img src=x onerror="alert(1)"> <b>bold</b>';
    renderBoard([card(9, "ready", { title })], false);
    expect(screen.getByText(title)).toBeTruthy();
    expect(document.querySelector("img, b")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    const menu = screen.getByRole("button", { name: "Menu of default#9" });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(document.querySelector("form, [data-menu]")).toBeNull();
  });

  it("makes each card a link to its task, carrying the board's choices along", () => {
    renderBoard([card(3, "doing"), card(4, "attention")], false);
    expect(screen.getByRole("link", { name: "Task 3" }).getAttribute("href")).toBe("/tasks/3");
    expect(screen.getByRole("link", { name: "Task 4" }).getAttribute("href")).toBe("/tasks/4");
    cleanup();
    renderBoard([card(3, "doing")], true, "/?project=demo&closed=1");
    expect(screen.getByRole("link", { name: "Task 3" }).getAttribute("href")).toBe("/tasks/3?project=demo&closed=1");
  });
});

const TYPES = [{ name: "builder", icon: "👷", handsBack: "a pull request", developer: false }];

let holdAnswer: unknown = null;

/** Renders the Board screen at `address`, the API answered from `answers` by path (the types always). */
function renderView(address: string, answer: (url: URL) => unknown) {
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, "http://127.0.0.1");
    if (url.pathname === "/api/types") return Response.json(TYPES);
    // No hold on a limit unless a test answers one.
    if (url.pathname === "/api/hold") return Response.json(holdAnswer);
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
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[address]}>
        <BoardView />
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    requests: () => fetch.mock.calls.map(([path]) => path),
    address: () => location,
  };
}

/** Stands in for the browser's EventSource, which jsdom lacks. */
class FakeEventSource {
  onerror: (() => void) | null = null;
  addEventListener() {}
  close() {}
}

/** The whole page at `address`, its sidebar included, the API answered from `answer` by path (the types and the hold always). */
function renderApp(address: string, answer: (url: URL) => unknown) {
  localStorage.clear();
  vi.stubGlobal("EventSource", FakeEventSource);
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, "http://127.0.0.1");
    if (url.pathname === "/api/types") return Response.json(TYPES);
    if (url.pathname === "/api/hold") return Response.json(null);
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
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[address]}>
        <App />
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    requests: () => fetch.mock.calls.map(([path]) => path),
    address: () => location,
  };
}

/** The sidebar's projects, and those of them highlighted as the Board's. */
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const picked = () => sidebar().queryAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent);

/** The API over the fixed data: the tasks of the project asked for, closed ones only when asked. */
const api = (url: URL) => {
  if (url.pathname === "/api/projects") return projects;
  if (url.pathname === "/api/asks") return [];
  const project = url.searchParams.get("project");
  const closed = url.searchParams.get("closed") === "1";
  return tasks.filter(
    (t) => (project === null || t.project === project) && (closed || (t.state !== "done" && t.state !== "dropped")),
  );
};

describe("Board priority", () => {
  it("lists each column highest first, then oldest first, and marks every card but a Medium one", () => {
    renderBoard(
      [
        card(1, "ready", { priority: "low" }),
        card(2, "ready"),
        card(3, "ready", { priority: "highest" }),
        card(4, "ready", { priority: "medium" }),
        card(5, "done", { priority: "lowest" }),
        card(6, "done", { priority: "high" }),
      ],
      true,
    );
    expect(columns().Ready).toEqual([3, 2, 4, 1]);
    expect(columns().Done).toEqual([6, 5]);
    const marks = (id: number) =>
      [...document.querySelectorAll(`[data-task="${id}"] [data-field=priority]`)].map((m) => m.textContent);
    expect(marks(3)).toEqual(["Highest"]);
    expect(marks(1)).toEqual(["Low"]);
    expect(marks(2)).toEqual([]);
  });

  it("keeps the merge queue's order in Merging whatever the priorities", () => {
    renderBoard(
      [
        card(1, "ready", { approved: true, mergePlace: 1, priority: "lowest" }),
        card(2, "ready", { approved: true, mergePlace: 2, priority: "highest" }),
      ],
      false,
    );
    expect(columns().Merging).toEqual([1, 2]);
  });
});

/** The tasks API over `data`: the project asked for, closed ones only when asked. */
const api2 = (data: TaskCard[], url: URL) => {
  const project = url.searchParams.get("project");
  const closed = url.searchParams.get("closed") === "1";
  return data.filter((t) => (project === null || t.project === project) && (closed || (t.state !== "done" && t.state !== "dropped")));
};

describe("BoardView priority toggles", () => {
  const mixed = [
    card(1, "ready", { priority: "low" }),
    card(2, "ready", { priority: "medium" }),
    card(3, "ready", { priority: "highest" }),
  ];
  const name = (level: string) => within(screen.getByRole("group", { name: "Priority" })).getByRole("button", { name: level });
  const check = (level: string) => screen.getByRole("checkbox", { name: `Show ${level}` });

  it("presses All at first, no level chosen, and shows every card in priority order", async () => {
    renderView("/", () => mixed);
    await screen.findByText("Task 3");
    const group = screen.getByRole("group", { name: "Priority" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["All", "Highest", "High", "Medium", "Low", "Lowest"]);
    expect(name("All").getAttribute("aria-pressed")).toBe("true");
    expect(buttons.slice(1).every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(within(group).getAllByRole("checkbox").every((c) => c.getAttribute("aria-checked") === "false")).toBe(true);
    expect(columns().Ready).toEqual([3, 2, 1]);
  });

  it("keeps a level alone with one click on its name, and a second click shows all again", async () => {
    const view = renderView("/?type=builder", () => mixed);
    await screen.findByText("Task 3");
    fireEvent.click(name("Medium"));
    await waitFor(() => expect(columns().Ready).toEqual([2]));
    expect(view.address()).toBe("/?type=builder&priority=medium");
    expect(name("Medium").getAttribute("aria-pressed")).toBe("true");
    expect(check("Medium").getAttribute("aria-checked")).toBe("true");
    expect(name("All").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(name("Low"));
    await waitFor(() => expect(columns().Ready).toEqual([1]));
    expect(view.address()).toBe("/?type=builder&priority=low");
    expect(name("Medium").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(name("Low"));
    await waitFor(() => expect(columns().Ready).toEqual([3, 2, 1]));
    expect(view.address()).toBe("/?type=builder");
  });

  it("adds a level with its check and takes it out again, leaving the others as they are", async () => {
    const view = renderView("/", () => mixed);
    await screen.findByText("Task 3");
    fireEvent.click(check("Low"));
    await waitFor(() => expect(columns().Ready).toEqual([1]));
    expect(view.address()).toBe("/?priority=low");
    fireEvent.click(check("Highest"));
    await waitFor(() => expect(columns().Ready).toEqual([3, 1]));
    expect(view.address()).toBe("/?priority=highest%2Clow");
    fireEvent.click(check("Low"));
    await waitFor(() => expect(columns().Ready).toEqual([3]));
    expect(view.address()).toBe("/?priority=highest");
    fireEvent.click(check("Highest"));
    await waitFor(() => expect(columns().Ready).toEqual([3, 2, 1]));
    expect(view.address()).toBe("/");
  });

  it("shows all again with All, and reads the chosen levels from the address", async () => {
    const view = renderView("/?priority=low,medium", () => mixed);
    await screen.findByText("Task 1");
    expect(columns().Ready).toEqual([2, 1]);
    expect(check("Highest").getAttribute("aria-checked")).toBe("false");
    expect(check("Low").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(name("All"));
    await waitFor(() => expect(columns().Ready).toEqual([3, 2, 1]));
    expect(view.address()).toBe("/");
  });

  it("combines with the type, the project and Show closed", async () => {
    const data = [
      card(1, "ready", { type: "builder", priority: "highest" }),
      card(2, "ready", { type: "investigator", priority: "highest" }),
      card(3, "ready", { type: "builder", priority: "low" }),
      card(4, "ready", { project: "demo", type: "investigator", priority: "high" }),
      card(5, "ready", { project: "demo", type: "investigator", priority: "low" }),
      card(6, "ready", { project: "demo", type: "investigator", priority: "medium" }),
      card(7, "done", { priority: "low" }),
      card(8, "done", { priority: "high" }),
    ];
    const open = (url: URL) =>
      url.pathname === "/api/projects" ? projects : api2(data, url);
    renderView("/?type=builder&priority=highest,high", open);
    await screen.findByText("Task 1");
    expect(columns().Ready).toEqual([1]);
    cleanup();
    renderView("/?project=demo&priority=low", open);
    await screen.findByText("Task 5");
    expect(columns().Ready).toEqual([5]);
    cleanup();
    renderView("/?closed=1&priority=high,highest", open);
    await screen.findByText("Task 8");
    expect(columns().Done).toEqual([8]);
  });

  it("lists a chosen project's tasks highest first", async () => {
    const data = [
      card(4, "ready", { project: "demo", type: "investigator", priority: "low" }),
      card(5, "ready", { project: "demo", type: "investigator", priority: "highest" }),
      card(6, "ready", { project: "demo", type: "investigator", priority: "medium" }),
      card(7, "ready", { project: "default", priority: "highest" }),
    ];
    renderView("/?project=demo", (url) => (url.pathname === "/api/projects" ? projects : api2(data, url)));
    await screen.findByText("Task 5");
    expect(columns().Ready).toEqual([5, 6, 4]);
  });

  it("shows every card when the address names no level it knows", async () => {
    renderView("/?priority=", () => mixed);
    await screen.findByText("Task 3");
    expect(columns().Ready).toEqual([3, 2, 1]);
  });
});

describe("BoardView", () => {
  afterEach(() => {
    holdAnswer = null;
  });

  it("says the hold on a limit at its top, linking to the Status screen, and nothing without one (task 277)", async () => {
    renderView("/", api);
    await screen.findByText("Waiting in the backlog");
    expect(document.querySelector("[data-hold]")).toBeNull();
    cleanup();
    holdAnswer = { key: "five_hour", kind: "limit", name: "5-hour", since: "2026-12-16T01:45:10.000Z", until: "2026-12-16T05:00:00.000Z", text: "Held: 5-hour limit reached, resumes after 06:00" };
    renderView("/", api);
    const banner = await waitFor(() => {
      const found = document.querySelector("[data-hold=five_hour]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(banner.textContent).toBe("Held: 5-hour limit reached, resumes after 06:00: no task starts until then. Status");
    expect(within(banner as HTMLElement).getByRole("link", { name: "Status" }).getAttribute("href")).toBe("/status");
  });

  it("says a threshold's hold at its top as holding new tasks only (task 278)", async () => {
    holdAnswer = { key: "five_hour", kind: "threshold", name: "5-hour", since: "2026-12-16T01:45:10.000Z", until: "2026-12-16T05:00:00.000Z", text: "Held: 5-hour at 92%, starts after 06:00" };
    renderView("/", api);
    const banner = await waitFor(() => {
      const found = document.querySelector("[data-hold=five_hour]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(banner.textContent).toBe("Held: 5-hour at 92%, starts after 06:00: no new task starts until then. Status");
  });

  it("names the project shown in its heading, or All projects, with the count of the tasks it shows after its filters", async () => {
    renderView("/", api);
    await screen.findByText("Waiting in the backlog");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("All projects");
    expect(document.querySelector("[data-field=board-count]")?.textContent).toBe("Board, 6 open tasks");
    cleanup();
    renderView("/?project=demo&closed=1", api);
    await screen.findByText("Waiting in the backlog");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("demo");
    expect(document.querySelector("[data-field=board-count]")?.textContent).toBe("Board, 2 tasks");
    cleanup();
    renderView("/?priority=highest", api);
    await waitFor(() => expect(document.querySelector("[data-field=board-count]")?.textContent).toBe("Board, 0 open tasks"));
    cleanup();
    renderView("/?project=demo&type=builder&priority=medium", (url) => (url.pathname === "/api/tasks" ? [card(1, "backlog", { project: "demo" }), card(4, "attention", { project: "demo", priority: "high" })] : api(url)));
    await waitFor(() => expect(document.querySelector("[data-field=board-count]")?.textContent).toBe("Board, 1 open task"));
  });

  it("shows every active project's open tasks by default, and offers the projects in the sidebar", async () => {
    const view = renderApp("/", api);
    await screen.findByText("Waiting in the backlog");
    expect(columns()).toEqual({ Backlog: [1], Ready: [2], Doing: [3], Attention: [4, 5], Merging: [], Failed: [6] });
    expect(view.requests()).toContain("/api/tasks");
    await waitFor(() => expect(sidebar().getAllByRole("link").map((l) => l.textContent)).toEqual(["*All projects", "Ddefault", "Ddemo"]));
    expect(picked()).toEqual(["*All projects"]);
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Show closed" }) as HTMLInputElement).checked).toBe(false);
  });

  it("says beside each project how many of its tasks wait for the developer, and picks it by its name (task 237)", async () => {
    const waiting = [{ project: "demo", taskId: 4 }, { project: "demo", taskId: 7 }, { project: "gone", taskId: 9 }];
    const view = renderApp("/", (url) => (url.pathname === "/api/asks" ? waiting : api(url)));
    await waitFor(() => expect(sidebar().getAllByRole("link").map((l) => l.textContent)).toEqual(["*All projects3", "Ddefault", "Ddemo2"]));
    fireEvent.click(sidebar().getByRole("link", { name: /^demo/ }));
    await waitFor(() => expect(view.address()).toBe("/?project=demo"));
  });

  it("shows one project when picked in the sidebar, and keeps the choice in the address", async () => {
    const view = renderApp("/", api);
    await screen.findByText("Waiting in the backlog");
    await waitFor(() => expect(sidebar().getByRole("link", { name: /^demo/ })).toBeTruthy());
    fireEvent.click(sidebar().getByRole("link", { name: /^demo/ }));
    await waitFor(() => expect(columns()).toEqual({ Backlog: [1], Ready: [], Doing: [], Attention: [4], Merging: [] }));
    expect(view.address()).toBe("/?project=demo");
    expect(view.requests()).toContain("/api/tasks?project=demo");
    expect(picked()).toEqual(["Ddemo"]);

    fireEvent.click(sidebar().getByRole("link", { name: /^All projects/ }));
    await waitFor(() => expect(columns().Ready).toEqual([2]));
    expect(view.address()).toBe("/");
  });

  it("opens on the project and the switch its address names", async () => {
    const view = renderApp("/?project=default&closed=1", api);
    await screen.findByText("Task 7");
    expect(columns()).toEqual({
      Backlog: [],
      Ready: [2],
      Doing: [3],
      Attention: [5],
      Merging: [],
      Failed: [6],
      Done: [7],
      Dropped: [8],
    });
    expect(view.requests()).toContain("/api/tasks?project=default&closed=1");
    await waitFor(() => expect(picked()).toEqual(["Ddefault"]));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("default");
    expect((screen.getByRole("checkbox", { name: "Show closed" }) as HTMLInputElement).checked).toBe(true);
  });

  it("filters by type beside the other filters: all, or one type, with no 'No type' choice, kept in the address", async () => {
    const typed = (url: URL) =>
      url.pathname === "/api/projects" ? projects : [card(1, "backlog", { type: "builder" }), card(2, "ready", { type: "investigator" })];
    const view = renderView("/", typed);
    await screen.findByText("Task 1");
    const select = screen.getByRole("combobox", { name: "Type" }) as HTMLSelectElement;
    await waitFor(() => expect([...select.options].map((o) => o.textContent)).toEqual(["Type: all", "Type: 👷 builder"]));
    expect(columns()).toMatchObject({ Backlog: [1], Ready: [2] });
    fireEvent.change(select, { target: { value: "builder" } });
    await waitFor(() => expect(columns()).toMatchObject({ Backlog: [1], Ready: [] }));
    expect(view.address()).toBe("/?type=builder");
    fireEvent.change(select, { target: { value: "" } });
    await waitFor(() => expect(columns()).toMatchObject({ Backlog: [1], Ready: [2] }));
    expect(view.address()).toBe("/");
  });

  it("names the type in the empty state when the filter leaves no task", async () => {
    renderView("/?type=builder", (url) => (url.pathname === "/api/projects" ? projects : [card(2, "ready", { type: "fixer" })]));
    expect(await screen.findByText("No open builder tasks.")).toBeTruthy();
  });

  it("adds the closed columns when Show closed is switched on, and keeps it in the address", async () => {
    const view = renderView("/", api);
    await screen.findByText("Waiting in the backlog");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show closed" }));
    await screen.findByText("Task 7");
    expect(columns().Done).toEqual([7]);
    expect(columns().Dropped).toEqual([8]);
    expect(view.address()).toBe("/?closed=1");
  });

  it("opens a card's actions in a popover headed by the task's name, closed by Escape (the keyboard back on the ⋯) and by a click outside", async () => {
    renderView("/", (url) => (url.pathname === "/api/projects" ? projects : [card(3, "ready")]));
    const menu = await screen.findByRole("button", { name: "Menu of default#3" });
    fireEvent.click(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    const popover = document.querySelector("[data-menu]") as HTMLElement;
    expect(popover.textContent).toContain("Actions for default#3");
    expect(within(popover).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close as done", "Drop", "Move to project…", "Change model…"]);
    // It follows the ⋯ in the page, so the keyboard reaches each action by Tab.
    expect(menu.compareDocumentPosition(within(popover).getByRole("button", { name: "Close as done" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    menu.focus();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(document.querySelector("[data-menu]")).toBeNull();
    expect(document.activeElement).toBe(menu);
    fireEvent.click(menu);
    expect(document.querySelector("[data-menu]")).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(document.querySelector("[data-menu]")).toBeNull();
  });

  it("closes a card's popover when the window scrolls or resizes, and when the keyboard leaves it, but not when a click leaves no related target", async () => {
    renderView("/", (url) => (url.pathname === "/api/projects" ? projects : [card(3, "ready")]));
    const menu = await screen.findByRole("button", { name: "Menu of default#3" });
    const open = () => {
      if (document.querySelector("[data-menu]") === null) fireEvent.click(menu);
      expect(document.querySelector("[data-menu]")).not.toBeNull();
    };
    open();
    fireEvent.scroll(window);
    expect(document.querySelector("[data-menu]")).toBeNull();
    open();
    fireEvent(window, new Event("resize"));
    expect(document.querySelector("[data-menu]")).toBeNull();
    // Focus moving between the ⋯ and its actions keeps it open; moving to anything else closes it.
    open();
    const first = within(document.querySelector("[data-menu]") as HTMLElement).getAllByRole("button")[0]!;
    fireEvent.blur(menu, { relatedTarget: first });
    expect(document.querySelector("[data-menu]")).not.toBeNull();
    fireEvent.blur(first, { relatedTarget: document.body.appendChild(document.createElement("button")) });
    expect(document.querySelector("[data-menu]")).toBeNull();
  });

  it("keeps the popover open when something inside it scrolls (a long name typed in its form), whichever form it holds", async () => {
    renderView("/", (url) => (url.pathname === "/api/projects" ? projects : [card(3, "backlog")]));
    const menu = await screen.findByRole("button", { name: "Menu of default#3" });
    for (const [action, field] of [["Change model…", "Model"], ["Move to project…", "Project to move to"], ["Change type…", "Type"]] as const) {
      fireEvent.click(menu);
      fireEvent.click(within(document.querySelector("[data-menu]") as HTMLElement).getByRole("button", { name: action }));
      const input = await within(document.querySelector("[data-menu]") as HTMLElement).findByRole(field === "Model" ? "textbox" : "combobox", { name: field });
      fireEvent.scroll(input);
      expect(document.querySelector("[data-menu]")).not.toBeNull();
      fireEvent.scroll(document);
      expect(document.querySelector("[data-menu]")).toBeNull();
    }
  });

  it("places a popover below its ⋯ when it fits, above it when it fits only between the 139 px bar and the ⋯, else on the larger side, scrolling inside", () => {
    const room = { windowWidth: 1440, windowHeight: 600, barBottom: 139, buttonTop: 300, buttonBottom: 324, buttonRight: 1000 };
    // Fits below (room 600 - 324 - 12 = 264).
    expect(popoverPlace({ ...room, height: 250 })).toEqual({ right: 440, top: 328 });
    // Fits only above: a ⋯ low in the window (room below 600 - 500 - 12 = 88, above 476 - 139 - 12 = 325).
    expect(popoverPlace({ ...room, buttonTop: 476, buttonBottom: 500, height: 300 })).toEqual({ right: 440, bottom: 128 });
    // Fits neither (room below 304, above 109): pinned to the larger room, below, and scrolling inside it, never under the bar.
    expect(popoverPlace({ ...room, buttonTop: 260, buttonBottom: 284, height: 400 })).toEqual({ right: 440, top: 288, overflowY: "auto", maxHeight: 304 });
    const tight = popoverPlace({ ...room, buttonTop: 400, buttonBottom: 424, height: 400 });
    expect(tight).toEqual({ right: 440, bottom: 204, overflowY: "auto", maxHeight: 249 });
    // Above, the top of the popover is 400 - 4 - 249 = 147 px or more: under the bar's 139 px edge never.
    expect(600 - (tight.bottom as number) - (tight.maxHeight as number)).toBeGreaterThanOrEqual(139);
  });

  describe("a popover's placement in a window with little room", () => {
    // jsdom has no layout: the ⋯ sits at a fixed place, and the popover's height follows `natural`, cut by the max-height it was given.
    let natural = 300;
    let callbacks: (() => void)[] = [];
    const saved = { rect: Element.prototype.getBoundingClientRect, height: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight") };
    afterEach(() => {
      Element.prototype.getBoundingClientRect = saved.rect;
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", saved.height!);
      vi.unstubAllGlobals();
    });
    const setUp = (windowHeight: number) => {
      natural = 300;
      callbacks = [];
      Object.defineProperty(window, "innerHeight", { value: windowHeight, configurable: true });
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const on = this.getAttribute("aria-label")?.startsWith("Menu of") === true;
        return { top: on ? 300 : 0, bottom: on ? 324 : 0, right: on ? 1000 : 0, left: 0, x: 0, y: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
      };
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get(this: HTMLElement) {
          const limit = parseFloat(this.style.maxHeight);
          return this.hasAttribute("data-menu") ? (Number.isNaN(limit) ? natural : Math.min(natural, limit)) : 0;
        },
      });
      vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callbacks.push(cb); } observe() {} disconnect() {} });
    };
    const styleOf = () => (document.querySelector("[data-menu]") as HTMLElement).getAttribute("style");

    it("places every opening of the same ⋯ the same way, from scratch", async () => {
      setUp(400);
      renderView("/", (url) => (url.pathname === "/api/projects" ? projects : [card(3, "backlog")]));
      const menu = await screen.findByRole("button", { name: "Menu of default#3" });
      fireEvent.click(menu);
      const first = styleOf();
      expect(first).toContain("max-height: 288px");
      for (let i = 0; i < 3; i++) {
        fireEvent.click(menu);
        expect(document.querySelector("[data-menu]")).toBeNull();
        fireEvent.click(menu);
        expect(styleOf()).toBe(first);
      }
    });

    it("places the popover again when a form makes it taller", async () => {
      setUp(900);
      renderView("/", (url) => (url.pathname === "/api/projects" ? projects : [card(3, "backlog")]));
      fireEvent.click(await screen.findByRole("button", { name: "Menu of default#3" }));
      expect(styleOf()).toContain("top: 328px");
      expect(styleOf()).not.toContain("max-height");
      // A form of 700 px replaces the 300 px menu: it fits neither way, and goes to the larger room (564 px below).
      natural = 700;
      callbacks.forEach((cb) => cb());
      await waitFor(() => expect(styleOf()).toContain("max-height: 564px"));
      expect(styleOf()).toContain("overflow-y: auto");
    });
  });

  it("opens the popover of a Needs-you card too, and offers Show closed as a checkbox, not a switch", async () => {
    renderView("/", (url) => (url.pathname === "/api/projects" ? projects : [card(4, "attention")]));
    fireEvent.click(await screen.findByRole("button", { name: "Menu of default#4" }));
    const popover = document.querySelector("[data-task='4'] [data-menu]") as HTMLElement;
    expect(popover.textContent).toContain("Actions for default#4");
    expect(within(popover).getAllByRole("button").map((b) => b.textContent)).toContain("Close as done");
    expect(screen.getByRole("checkbox", { name: "Show closed" }).getAttribute("role")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("scrolls to Closed when Show closed is switched on, and not when the page opens with it on", async () => {
    const scrolls: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolls.push(this.getAttribute("aria-label") ?? "");
    };
    try {
      renderView("/?closed=1", api);
      await screen.findByText("Task 7");
      expect(scrolls).toEqual([]);
      cleanup();
      renderView("/", api);
      await screen.findByText("Waiting in the backlog");
      fireEvent.click(screen.getByRole("checkbox", { name: "Show closed" }));
      await waitFor(() => expect(scrolls).toEqual(["Closed"]));
      // Switching it off, and on the Board's other changes, scroll nowhere.
      fireEvent.click(screen.getByRole("checkbox", { name: "Show closed" }));
      await waitFor(() => expect(screen.queryByRole("region", { name: "Closed" })).toBeNull());
      expect(scrolls).toEqual(["Closed"]);
    } finally {
      // @ts-expect-error jsdom has none: the tests that do not set it must find it absent.
      delete Element.prototype.scrollIntoView;
    }
  });

  it("says so when there is no task to show", async () => {
    renderView("/", (url) => (url.pathname === "/api/projects" ? projects : []));
    expect(await screen.findByText("No open tasks.")).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("names the project in the empty state, and says closed ones were looked at too", async () => {
    renderView("/?project=demo", (url) => (url.pathname === "/api/projects" ? projects : []));
    expect(await screen.findByText("No open tasks in demo.")).toBeTruthy();
    cleanup();
    renderView("/?project=demo&closed=1", (url) => (url.pathname === "/api/projects" ? projects : []));
    expect(await screen.findByText("No tasks in demo.")).toBeTruthy();
  });

  it("says why when the tasks cannot be read", async () => {
    renderApp("/?project=nope", (url) =>
      url.pathname === "/api/projects"
        ? projects
        : url.pathname === "/api/tasks"
          ? Response.json({ error: 'There is no project named nope.' }, { status: 404 })
          : api(url),
    );
    expect(await screen.findByText('Could not read the tasks: There is no project named nope.')).toBeTruthy();
    // The address's project stays the one picked, though it is not listed.
    await waitFor(() => expect(picked()).toEqual(["Nnope"]));
  });
});

describe("human tasks on the board (ADR 0018, slice D)", () => {
  const ref = (id: number, state: TaskCard["state"]) => ({ id, project: "default", state, title: `Task ${id}` });
  const mixed: TaskCard[] = [
    card(1, "ready", { type: "human", developer: true, waitedForBy: [ref(2, "ready")] }),
    card(2, "ready", { type: "investigator", heldBy: [ref(1, "ready")] }),
    card(3, "doing", { type: "human", developer: true, model: "haiku", modelUsed: "haiku", permissions: "full" }),
    card(4, "doing", { type: "builder", modelUsed: "sonnet" }),
    card(5, "ready", { type: "human", developer: true, heldBy: [ref(4, "doing")] }),
    card(6, "done", { type: "human", developer: true }),
    card(7, "done", { type: "builder" }),
  ];

  it("marks a human task's card in every lane and in Closed, and an agent's not", () => {
    renderBoard(mixed, true);
    const cardOf = (id: number) => document.querySelector<HTMLElement>(`[data-task="${id}"]`)!;
    for (const id of [1, 3, 5, 6]) {
      expect(cardOf(id).dataset.developer).toBe("true");
      expect(cardOf(id).querySelector('[data-field="human"]')).not.toBeNull();
    }
    for (const id of [2, 4, 7]) {
      expect(cardOf(id).dataset.developer).toBeUndefined();
      expect(cardOf(id).querySelector('[data-field="human"]')).toBeNull();
    }
    expect(cardOf(3).classList.contains("task-card-human")).toBe(true);
    expect(cardOf(4).classList.contains("task-card-human")).toBe(false);
  });

  it("shows nothing of an agent on a human Doing card: no model, no permissions", () => {
    renderBoard(mixed, false);
    const doing = document.querySelector<HTMLElement>('[data-task="3"]')!;
    expect(doing.querySelector('[data-field="model"]')).toBeNull();
    expect(doing.textContent).not.toContain("full permissions");
    expect(document.querySelector('[data-task="4"] [data-field="model"]')?.textContent).toBe("sonnet");
  });

  it("says a held human task is held, as an agent's", () => {
    renderBoard(mixed, false);
    // The same line as an agent's held card: what it depends on.
    expect(document.querySelector('[data-task="5"] [data-field="held"]')!.textContent).toBe("depends on default#4 Doing");
  });

  it("puts a human task an agent's task waits for under Needs you, out of its lane, counted, naming what waits", () => {
    renderBoard(mixed, false);
    expect(columns()).toMatchObject({ "Agents wait for you": [1], Ready: [2, 5], Doing: [3, 4] });
    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(within(needs).getByRole("heading", { level: 2 }).textContent).toMatch(/^Needs you1/);
    const waited = document.querySelector<HTMLElement>('[data-task="1"]')!;
    expect(waited.classList.contains("need-waited")).toBe(true);
    expect(waited.querySelector('[data-field="waited-for-by"]')!.textContent).toBe("waited for by default#2");
    expect(waited.textContent).toContain("Ready for");
  });

  it("draws no Agents wait for you region when no agent's task waits", () => {
    renderBoard([card(1, "ready", { type: "human", developer: true })], false);
    expect(columns()).not.toHaveProperty("Agents wait for you");
    expect(columns().Ready).toEqual([1]);
  });

  it("offers Mine / Agents / All, All at first; each keeps its tasks, in the address, beside the other filters", async () => {
    const view = renderView("/", (url) => (url.pathname === "/api/projects" ? projects : api2(mixed, url)));
    await screen.findByText("Task 4");
    const group = screen.getByRole("group", { name: "Whose tasks" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Mine", "Agents", "All"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);

    fireEvent.click(within(group).getByRole("button", { name: "Mine" }));
    await waitFor(() => expect(columns()).toMatchObject({ "Agents wait for you": [1], Ready: [5], Doing: [3] }));
    expect(view.address()).toBe("/?who=mine");
    expect(screen.getByText(/Board, 3 open tasks/)).toBeTruthy();

    fireEvent.click(within(group).getByRole("button", { name: "Agents" }));
    await waitFor(() => expect(columns()).toMatchObject({ Ready: [2], Doing: [4] }));
    expect(columns()).not.toHaveProperty("Agents wait for you");
    expect(view.address()).toBe("/?who=agents");

    // With the priority and Show closed filters.
    fireEvent.click(screen.getByRole("checkbox", { name: "Show closed" }));
    await waitFor(() => expect(columns().Done).toEqual([7]));
    fireEvent.click(within(group).getByRole("button", { name: "Mine" }));
    await waitFor(() => expect(columns().Done).toEqual([6]));
    fireEvent.click(screen.getByRole("button", { name: "Highest" }));
    await waitFor(() => expect(columns()).toMatchObject({ Ready: [], Doing: [], Done: [] }));
    expect(decodeURIComponent(view.address())).toBe("/?who=mine&closed=1&priority=highest");

    fireEvent.click(within(group).getByRole("button", { name: "All" }));
    await waitFor(() => expect(decodeURIComponent(view.address())).toBe("/?closed=1&priority=highest"));
  });

  it("combines with the type filter: Agents and human leaves nothing, said in the empty state", async () => {
    renderView("/?who=agents&type=human", (url) => (url.pathname === "/api/projects" ? projects : api2(mixed, url)));
    expect(await screen.findByText("No open agents' human tasks.")).toBeTruthy();
  });

  it("names Mine in the empty state", async () => {
    renderView("/?who=mine", (url) => (url.pathname === "/api/projects" ? projects : [card(2, "ready")]));
    expect(await screen.findByText("No open tasks of yours.")).toBeTruthy();
  });
});

describe("Board drag (ADR 0021, task 479)", () => {
  const lane = (name: string) => screen.getByRole("region", { name });
  const cardOf = (id: number) => document.querySelector<HTMLElement>(`li[data-task='${id}']`)!;
  /** Presses a card and moves the pointer past the threshold: the card is picked up. */
  const pickUp = (id: number) => {
    fireEvent.pointerDown(cardOf(id), { button: 0, pointerId: 1, pointerType: "mouse", clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 140, clientY: 120 });
  };
  /** jsdom has no layout: the lane under the pointer is the one `elementFromPoint` is told. */
  const pointAt = (element: () => Element | null) => {
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => element() });
  };
  const release = () => fireEvent.pointerUp(window, { pointerId: 1, clientX: 140, clientY: 120 });
  afterEach(() => {
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    document.querySelectorAll("[data-drag-ghost]").forEach((g) => g.remove());
  });

  const dragged = [
    card(1, "backlog", { dropLanes: ["ready", "done", "dropped"] }),
    card(2, "ready"),
    card(3, "doing"),
    card(4, "attention"),
    card(5, "done"),
  ];

  function renderDrag(onDrop = vi.fn(async () => {})) {
    render(
      <MemoryRouter>
        <Board tasks={dragged.map((t) => ({ ...t }))} showClosed now={NOW} onDrop={onDrop} />
      </MemoryRouter>,
    );
    return onDrop;
  }

  it("marks the lanes the dragged card's dropLanes hold as open and the others as closed, its own lane neither", () => {
    renderDrag();
    pickUp(1);
    expect(lane("Ready").classList.contains("drop-open")).toBe(true);
    for (const name of ["Doing", "Merging", "Attention"]) {
      expect(lane(name).classList.contains("drop-closed"), name).toBe(true);
      expect(lane(name).classList.contains("drop-open"), name).toBe(false);
    }
    expect(lane("Backlog").className).not.toMatch(/drop-/);
    // Closed's lanes and the docked bar's targets are read from the same field.
    expect(lane("Done").classList.contains("drop-open")).toBe(true);
    expect(screen.getByRole("group", { name: "Close by dropping" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Dropped" }).classList.contains("drop-open")).toBe(true);
    // The copy follows the pointer; the card's place stays marked.
    expect(document.querySelector("[data-drag-ghost]")).not.toBeNull();
    expect(cardOf(1).classList.contains("drag-source")).toBe(true);
    // The lane under the pointer is marked too.
    pointAt(() => lane("Doing"));
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 130 });
    expect(lane("Doing").classList.contains("drop-over")).toBe(true);
  });

  it("starts no drag for a press released without moving, and sends nothing", () => {
    const onDrop = renderDrag();
    pointAt(() => lane("Ready"));
    fireEvent.pointerDown(cardOf(1), { button: 0, pointerId: 1, pointerType: "mouse", clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 102, clientY: 101 });
    expect(lane("Ready").className).not.toMatch(/drop-/);
    release();
    expect(onDrop).not.toHaveBeenCalled();
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
  });

  it("ends the drag on Escape, sending nothing, and on a release outside every lane", () => {
    const onDrop = renderDrag();
    pointAt(() => lane("Ready"));
    pickUp(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    expect(lane("Ready").className).not.toMatch(/drop-/);
    release();
    pointAt(() => document.body);
    pickUp(1);
    release();
    expect(onDrop).not.toHaveBeenCalled();
    expect(cardOf(1).classList.contains("drag-source")).toBe(false);
  });

  it("sends nothing for a drop on the card's own lane, and the drop for another lane", () => {
    const onDrop = renderDrag();
    pointAt(() => lane("Backlog"));
    pickUp(1);
    release();
    expect(onDrop).not.toHaveBeenCalled();
    pointAt(() => lane("Ready"));
    pickUp(1);
    release();
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), "ready");
  });

  it("shows the close bar during a drag only, its targets closed for a card the field does not let close", () => {
    renderDrag();
    expect(screen.queryByRole("group", { name: "Close by dropping" })).toBeNull();
    pickUp(2);
    expect(screen.getByRole("group", { name: "Done" }).classList.contains("drop-closed")).toBe(true);
    expect(screen.getByRole("group", { name: "Dropped" }).classList.contains("drop-closed")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Close by dropping" })).toBeNull();
  });

  it("asks to confirm a drop on Done, sending it only once confirmed; Cancel and Escape send nothing", async () => {
    const onDrop = renderDrag();
    pointAt(() => screen.queryByRole("group", { name: "Done" }));
    pickUp(1);
    release();
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Confirm close" }).textContent).toContain("Close default#1 as Done?");
    // The click that ends a drag is swallowed until the next tick.
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Confirm close" })).toBeNull();
    pickUp(1);
    release();
    fireEvent(screen.getByRole("dialog", { name: "Confirm close" }), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "Confirm close" })).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
    pickUp(1);
    release();
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(screen.getByRole("button", { name: "Yes, close as Done" }));
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), "done");
  });

  it("sends a drop on Dropped of a card the field does not let close at once, with no confirmation", () => {
    const onDrop = renderDrag();
    pointAt(() => screen.queryByRole("group", { name: "Dropped" }));
    pickUp(2);
    release();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }), "dropped");
  });

  it("scrolls the window while the pointer is near its bottom edge", async () => {
    const scrollBy = vi.fn();
    vi.stubGlobal("scrollBy", scrollBy);
    renderDrag();
    pickUp(1);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 140, clientY: window.innerHeight - 5 });
    await waitFor(() => expect(scrollBy).toHaveBeenCalled());
    expect(scrollBy.mock.calls[0]![1]).toBeGreaterThan(0);
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("shows the daemon's refusal of a drop on a lane marked open in the notice, as said, until dismissed or another drag starts", async () => {
    const sentence = "It is no longer in the Backlog: it is Doing.";
    const view = renderView("/", (url) => {
      if (url.pathname === "/api/tasks/1/drop") return Response.json({ error: sentence }, { status: 409 });
      return [card(1, "backlog", { title: "Stale card", dropLanes: ["ready"] }), card(2, "ready")];
    });
    await screen.findByText("Stale card");
    pointAt(() => lane("Ready"));
    pickUp(1);
    expect(lane("Ready").classList.contains("drop-open")).toBe(true);
    release();
    const notice = await screen.findByRole("alert", { name: "Move refused" });
    expect(notice.textContent).toBe(`Not moved to Readydefault#1 Stale card${sentence}`);
    expect(view.requests()).toContain("/api/tasks/1/drop");
    // The card is where it was.
    expect(columns().Backlog).toEqual([1]);
    // Another drag takes it away; so does its close button.
    pickUp(1);
    expect(screen.queryByRole("alert", { name: "Move refused" })).toBeNull();
    release();
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert", { name: "Move refused" })).toBeNull();
  });
});
