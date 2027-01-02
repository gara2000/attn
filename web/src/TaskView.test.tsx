import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { BoardView } from "./BoardView.js";
import { Task, TaskView } from "./TaskView.js";
import type { TaskCard, TaskDetail } from "./api.js";
import { clearField, fieldReady, fieldText, typeInto } from "./typing.js";
import { asksToStay, Guarded } from "./guarded.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

type Message = TaskDetail["conversation"][number];
const question = (id: number, more: Partial<Extract<Message, { kind: "question" }>> = {}): Message => ({
  id,
  kind: "question",
  attachments: [],
  label: "12-1",
  askKind: "question",
  text: "Apples or **pears**?",
  decisions: [],
  createdAt: ago(60),
  status: "waiting",
  passedAt: null,
  recommendation: null,
  passedBySameboard: false,
  ...more,
});
const yours = (id: number, text: string, more: Partial<Extract<Message, { kind: "developer" }>> = {}): Message => ({
  id,
  kind: "developer",
  text,
  attachments: [],
  answeredBy: null,
  automatic: false,
  createdAt: ago(50),
  answers: null,
  urgent: false,
  handedOver: true,
  handedOverAt: null,
  ...more,
});
const note = (id: number, text: string, createdAt: string): Message => ({ id, kind: "note", text, createdAt, seenBy: null, attachments: [] });
const line = (id: number, text: string, createdAt: string): Message => ({ id, kind: "system", text, createdAt, attachments: [] });

const HEAD = "abc1234def5678900000000000000000000000ff";
const pr = (
  number: number,
  state: TaskDetail["pullRequests"][number]["state"],
  more: Partial<TaskDetail["pullRequests"][number]> = {},
): TaskDetail["pullRequests"][number] => ({
  url: `https://github.com/acme/fruit/pull/${number}`,
  number,
  state,
  head: HEAD,
  approvedHead: null,
  approvedAt: null,
  queue: null,
  ...more,
});

const detail = (more: Partial<TaskDetail> = {}): TaskDetail => ({
  id: 12,
  project: "demo",
  state: "attention",
  priority: "medium", stateSince: ago(5),
  triage: false, type: "builder", developer: false,
  filedBy: null, seen: 0,
  dependsOn: [], neededBy: [], heldBy: [], approved: false, withLead: null, leadWaiting: false, lead: null, slices: [],
  createdAt: ago(600),
  title: "Fruit",
  givenTitle: null,
  description: "# Fruit\n\nAsk me **apples or pears**.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nA ──▶ B\n      ▲\n```\n\n<script>alert(1)</script>\n",
  dir: "/Users/me/work/fruit",
  dirChangeable: false,
  worktree: "/Users/me/.sameboard/worktrees/task-12",
  branch: "switch/task-12",
  model: "haiku", modelUsed: "haiku", modelFrom: null,
  permissions: "confined",
  rules: [],
  failureReason: null,
  limitHold: null,
  situation: "question",
  conversation: [
    question(1, { createdAt: ago(60), status: "answered" }),
    yours(2, "`pears`, please", { createdAt: ago(50), answers: "12-1" }),
    question(3, { label: "12-2", askKind: "handback", text: "Done. See the *pull request*.", createdAt: ago(5) }),
  ],
  docs: [
    { id: 4, title: "Plan", body: "## Steps\n\n1. Write the file", writtenBy: "agent", updatedAt: ago(55) },
    { id: 6, title: "Notes", body: "Mine.", writtenBy: "developer", updatedAt: ago(20) },
  ],
  dismissal: null,
  usage: null,
  usageModels: [],
  pullRequests: [
    pr(7, "merged"),
    pr(8, "open"),
    pr(9, "closed"),
  ],
  ...more,
});

const bare = (more: Partial<TaskDetail> = {}) =>
  detail({ dir: null, dirChangeable: false, worktree: null, branch: null, model: null, modelUsed: null, modelFrom: null, situation: "notRunning", conversation: [], docs: [], pullRequests: [], ...more });

const TYPES = [
  { name: "builder", icon: "👷", handsBack: "a pull request" },
  { name: "fixer", icon: "🔧", handsBack: "a pull request" },
];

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
/** The right column's switch, by the view's name: "Conversation", "Activity" or "Description". */
const view = (name: "Conversation" | "Activity" | "Description") => within(screen.getByRole("group", { name: "View" })).getByRole("button", { name: new RegExp(`^${name}`) });
/** The Description view, picked with the switch. */
const showDescription = () => fireEvent.click(view("Description"));
/** The callouts shown, by kind. */
const callouts = () => [...document.querySelectorAll("[data-callout]")].map((c) => c.getAttribute("data-callout"));
/** Whether `a` comes before `b` in the page. */
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
/** The facts shown, by name. */
const facts = () =>
  Object.fromEntries([...document.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));

describe("Task", () => {
  it("shows what the task consumed among its details, and the part of each model when there are several", () => {
    renderTask(bare({ usage: "≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached", usageModels: [] }));
    expect(facts().Usage).toBe("≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached");
    expect(screen.queryByRole("list", { name: "Usage per model" })).toBeNull();
    cleanup();
    renderTask(
      bare({
        usage: "≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached",
        usageModels: [
          { model: "claude-opus-4-7", estimate: "≈ $4.00" },
          { model: "claude-haiku-4-5", estimate: "≈ $0.69" },
        ],
      }),
    );
    const items = within(screen.getByRole("list", { name: "Usage per model" })).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["claude-opus-4-7 ≈ $4.00", "claude-haiku-4-5 ≈ $0.69"]);
  });

  it("shows no usage for a task with no row", () => {
    renderTask(bare());
    expect(facts()).not.toHaveProperty("Usage");
  });

  const STATES = ["backlog", "ready", "doing", "attention", "failed", "done", "dropped"] as const;

  it("shows a round pill of the state's colour, with its icon and its name, for each of the seven states, and no bar", () => {
    for (const state of STATES) {
      renderTask(bare({ state }));
      const pill = document.querySelector("header [data-field='state']")!;
      expect(pill.className).toContain("state-pill");
      expect(pill.className).toContain(`bg-state-${state}-soft`);
      expect(pill.className).toContain(`text-state-${state}-ink`);
      expect(pill.querySelector(`[data-state-icon="${state}"]`)).not.toBeNull();
      expect(pill.textContent).toBe(state[0]!.toUpperCase() + state.slice(1));
      expect(document.querySelector("[data-state-bar]")).toBeNull();
      cleanup();
    }
  });

  it("says held, outlined, on a Ready task waiting for others, and paused on a paused one", () => {
    renderTask(bare({ state: "ready", heldBy: [{ id: 3, project: "demo", state: "doing", title: "Three" }] }));
    let pill = document.querySelector("[data-field='state']")!;
    expect(pill.textContent).toContain("held");
    expect(pill.className).toContain("border-dashed");
    cleanup();
    renderTask(bare({ state: "ready" }));
    pill = document.querySelector("[data-field='state']")!;
    expect(pill.textContent).toBe("Ready");
    expect(pill.className).not.toContain("border-dashed");
    cleanup();
    renderTask(bare({ state: "attention", situation: "paused" }));
    expect(document.querySelector("[data-field='state']")!.textContent).toContain("paused");
  });

  it("shows the task's type in the details, not in the heading", () => {
    renderTask(detail({ type: "designer" }));
    expect(section("Details").querySelector("[data-field=type]")?.textContent).toBe("designer");
    expect(document.querySelector("header [data-field=type]")).toBeNull();
  });

  it("marks a triage task beside its state with a link to the task that filed it, and no other", () => {
    const view = renderTask(detail({ triage: true, filedBy: { id: 3, project: "other" }, seen: 1 }));
    expect(document.querySelector("header [data-field=triage]")?.textContent).toBe("triage from other#3");
    expect(screen.getByRole("link", { name: "other#3" }).getAttribute("href")).toBe("/tasks/3");
    view.unmount();
    renderTask(detail());
    expect(document.querySelector("[data-field=triage]")).toBeNull();
  });

  it("says how often a triage task was seen, and heads each sighting with a link to the task that saw it", () => {
    renderTask(
      detail({
        triage: true,
        filedBy: { id: 3, project: "other" },
        seen: 2,
        conversation: [{ id: 7, kind: "note", text: "Seen on main abc123.", createdAt: ago(5), seenBy: { id: 9, project: "web" }, attachments: [] }],
      }),
    );
    expect(document.querySelector("header [data-field=triage]")?.textContent).toBe("triage from other#3 ×2");
    expect(document.querySelector("header [data-field=seen]")?.getAttribute("title")).toBe("Other agents saw this problem again and said so instead of filing it again");
    const sighting = document.querySelector("[data-note='7']")!;
    expect(sighting.querySelector("[data-field=seen-by]")?.textContent).toBe("Seen again by web#9");
    expect(within(sighting as HTMLElement).getByRole("link", { name: "web#9" }).getAttribute("href")).toBe("/tasks/9");
    expect(sighting.textContent).toContain("Seen on main abc123.");
  });

  it("has no Attachments section in the rail without an attachment, and only Input with the developer's", () => {
    const view = renderTask(detail({ conversation: [question(1), yours(2, "ok")] }));
    expect(document.querySelector("aside [aria-label=Attachments]")).toBeNull();
    view.unmount();
    const file = { id: 5, name: "spec.pdf", kind: "application/pdf" as const, size: 1000, missing: false };
    renderTask(detail({ conversation: [question(1), yours(2, "see", { attachments: [file] })] }));
    const rail = document.querySelector("aside")!;
    expect(within(rail as HTMLElement).getByRole("region", { name: "Attachments" })).toBeTruthy();
    expect(within(rail as HTMLElement).getByRole("list", { name: "Input" })).toBeTruthy();
    expect(within(rail as HTMLElement).queryByRole("list", { name: "Output" })).toBeNull();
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

  it("marks a task at full permissions beside its state, and a confined task not at all (ADR 0013, decision 15)", () => {
    const view = renderTask(detail({ permissions: "full" }));
    expect(document.querySelector("header [data-field=full-permissions]")?.textContent).toBe("full permissions");
    expect(section("Details").querySelector("[data-field=permissions]")?.textContent).toBe("full");
    view.unmount();
    renderTask(detail());
    expect(document.querySelector("[data-field=full-permissions]")).toBeNull();
    expect(section("Details").querySelector("[data-field=permissions]")?.textContent).toBe("confined");
  });

  it("lists the details, those that can change first, then a hairline and the run's facts; directory and worktree are shown with their values", () => {
    renderTask(detail());
    const rows = [...section("Details").querySelectorAll(":scope > dl dt")];
    const shown = Object.fromEntries(rows.map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));
    expect(shown).toEqual({
      Project: "demo",
      Type: "builder",
      Priority: "Medium",
      Model: "haiku",
      Permissions: "confined",
      Branch: "switch/task-12",
      Created: new Date(ago(600)).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
      Directory: "/Users/me/work/fruit",
      Worktree: "/Users/me/.sameboard/worktrees/task-12",
    });
    // Each row has its icon; the hairline is above the first of the run's facts.
    expect(rows.every((dt) => dt.querySelector("svg") !== null)).toBe(true);
    const row = (name: string) => rows.find((dt) => dt.textContent === name)!.closest(".group\\/prop")!;
    expect(row("Permissions").className).toContain("border-t");
    expect(row("Model").className).not.toContain("border-t");
    // Nothing folded: the paths are visible, each keeping its end in view, the whole path on hover.
    expect(section("Details").querySelector("details")).toBeNull();
    for (const path of ["/Users/me/work/fruit", "/Users/me/.sameboard/worktrees/task-12"]) {
      expect(section("Details").querySelector(`[title="${path}"]`)?.getAttribute("dir")).toBe("rtl");
    }
    // Created is short, its full date on hover.
    expect(section("Details").querySelector("time")?.getAttribute("title")).toBe(new Date(ago(600)).toLocaleString());
  });

  it("copies the branch, directory and worktree to the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    renderTask(detail());
    for (const [what, value] of [
      ["branch", "switch/task-12"],
      ["directory", "/Users/me/work/fruit"],
      ["worktree", "/Users/me/.sameboard/worktrees/task-12"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: `Copy the ${what}` }));
      expect(writeText).toHaveBeenLastCalledWith(value);
    }
    // Each Copy becomes a check named and announced "Copied"; Copy shows with its row's hover or focus.
    expect(await screen.findAllByText("Copied")).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: "Copied" })).toHaveLength(3);
    expect(document.querySelectorAll("[aria-live=polite]").length).toBeGreaterThanOrEqual(3);
  });

  it("shows each Copy with its row's hover or keyboard focus", () => {
    renderTask(detail());
    const copy = screen.getByRole("button", { name: "Copy the branch" });
    expect(copy.className).toContain("reveal");
    expect(copy.closest(".group\\/prop")).not.toBeNull();
  });

  it("leaves out the details not recorded", () => {
    renderTask(bare());
    expect(section("Details").querySelector("details")).toBeNull();
    expect([...section("Details").querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["Project", "Type", "Priority", "Model", "Permissions", "Created"]);
    // No model given: the default, said so, with its ✎.
    expect(facts().Model).toBe("default");
    expect(screen.getByRole("button", { name: "Change the model" })).toBeTruthy();
  });

  it("puts the rail as the left column, holding the heading, the actions and the details, staying in view and scrolling by itself", () => {
    renderTask(detail());
    const rail = screen.getByRole("complementary", { name: "Task rail" });
    expect(rail.className).toContain("lg:sticky");
    expect(rail.className).toContain("lg:overflow-y-auto");
    expect(rail.className).toContain("lg:max-h-[calc(100vh-3rem)]");
    expect(rail.querySelector("header")).not.toBeNull();
    expect(within(rail).getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Details", "Dependencies", "Pull requests", "Docs"]);
    // The right column opens on the conversation, holding the open ask's panel, or on the description.
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Details", "Dependencies", "Pull requests", "Docs", "Conversation",
    ]);
    // The rail comes first, so on a narrow window it is above the conversation and the description.
    expect(before(rail, section("Conversation"))).toBe(true);
    showDescription();
    expect(before(rail, section("Description"))).toBe(true);
    // On a wide window the details are open, their summary hidden.
    const fold = rail.querySelector<HTMLDetailsElement>(":scope > details")!;
    expect(fold.open).toBe(true);
    expect(fold.querySelector("summary")?.className).toContain("lg:hidden");
  });

  it("below 1024px puts the heading, the actions, then the details closed until their summary opens them, then the description", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    renderTask(bare({ state: "backlog" }));
    const rail = screen.getByRole("complementary", { name: "Task rail" });
    const heading = rail.querySelector("header h1")!;
    const actions = screen.getByRole("button", { name: "Make ready" });
    const fold = rail.querySelector<HTMLDetailsElement>(":scope > details")!;
    expect([before(heading, actions), before(actions, fold), before(fold, section("Description"))]).toEqual([true, true, true]);
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toBe("Details");
    expect(within(fold).getByRole("region", { name: "Details" })).toBeTruthy();
    fireEvent.click(fold.querySelector("summary")!);
    expect(fold.open).toBe(true);
  });

  it("makes Dependencies, Pull requests, Docs, Attachments and Slices folding sections with a count, open by default, a click on the summary folding one", async () => {
    const attached = { id: 31, name: "spec.pdf", kind: "application/pdf" as const, size: 2000, missing: false };
    renderTask(
      detail({
        dependsOn: [{ id: 2, project: "demo", state: "doing", title: "Two" }],
        neededBy: [{ id: 3, project: "demo", state: "ready", title: "Three" }],
        conversation: [{ ...yours(2, "See the file.", { createdAt: ago(50) }), attachments: [attached] }],
        slices: [{ id: 10, project: "demo", state: "done", title: "Ten", withLead: false, approved: false, held: false }],
      }),
    );
    const groups = ["Dependencies", "Pull requests", "Docs", "Attachments", "Slices"];
    const counts = groups.map((name) => {
      const fold = section(name).querySelector<HTMLDetailsElement>(":scope > details.ctx-group")!;
      expect(fold.open).toBe(true);
      return [name, fold.querySelector("summary")!.textContent];
    });
    expect(counts).toEqual([
      ["Dependencies", "Dependencies2"],
      ["Pull requests", "Pull requests3"],
      ["Docs", "Docs2"],
      ["Attachments", "Attachments1"],
      ["Slices", "Slices1/1" + "1 of 1 done"],
    ]);
    const fold = section("Docs").querySelector<HTMLDetailsElement>("details")!;
    fireEvent.click(fold.querySelector("summary")!);
    await waitFor(() => expect(fold.open).toBe(false));
    expect(section("Pull requests").querySelector<HTMLDetailsElement>("details")!.open).toBe(true);
  });

  it("shows a Rules section after Attachments, closed at first, its count in the pill, listing each rule with its level once opened", async () => {
    const long = `Keep every change small and reviewable${" and explain why".repeat(25)}.`;
    renderTask(
      detail({
        rules: [
          { rule: "Never mention sameboard outside it", from: "user" },
          { rule: long, from: "project demo" },
          { rule: "Use conventional commits", from: "repository acme/demo" },
        ],
      }),
    );
    const rail = screen.getByRole("complementary", { name: "Task rail" });
    expect(within(rail).getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Details", "Dependencies", "Pull requests", "Docs", "Rules"]);
    const fold = section("Rules").querySelector<HTMLDetailsElement>(":scope > details.ctx-group")!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary .count-pill")?.textContent).toBe("3");
    expect(fold.querySelector("summary h2")?.textContent).toBe("Rules");
    // The other sections open as they always did.
    for (const name of ["Dependencies", "Pull requests", "Docs"]) expect(section(name).querySelector<HTMLDetailsElement>("details")!.open).toBe(true);
    fireEvent.click(fold.querySelector("summary")!);
    await waitFor(() => expect(fold.open).toBe(true));
    expect([...section("Rules").querySelectorAll<HTMLElement>("[data-field=rule]")].map((r) => [...r.querySelectorAll("button > span")].map((p) => p.textContent))).toEqual([
      ["Never mention sameboard outside it", "user"],
      [long, "project demo"],
      ["Use conventional commits", "repository acme/demo"],
    ]);
  });

  it("shows each rule on one line, a longer one faded at its end until a click shows it whole, and another folds it back", () => {
    // jsdom lays nothing out: a line is 300 pixels wide, and a character takes 7.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return (this.textContent ?? "").length * 7;
    });
    const long = `Keep every change small and reviewable${" and explain why".repeat(25)}.`;
    renderTask(detail({ rules: [{ rule: "Keep commits small", from: "user" }, { rule: long, from: "project demo" }] }));
    const [short, cut] = [...section("Rules").querySelectorAll<HTMLElement>("[data-field=rule]")].map((r) => r.querySelector("button")!);
    const line = (b: HTMLElement) => b.querySelector(".rule-line")!;
    // A rule that fits is shown whole, and a click does nothing.
    expect(line(short!).className).not.toMatch(/is-cut|is-open/);
    expect(short!.disabled).toBe(true);
    expect(short!.getAttribute("aria-expanded")).toBeNull();
    // A longer one is one line, its end faded, until a click opens it.
    expect(line(cut!).className).toContain("is-cut");
    expect(cut!.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(cut!);
    expect(line(cut!).className).toContain("is-open");
    expect(line(cut!).className).not.toContain("is-cut");
    expect(cut!.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(cut!);
    expect(line(cut!).className).toContain("is-cut");
    expect(cut!.getAttribute("aria-expanded")).toBe("false");
    vi.restoreAllMocks();
  });

  it("has no Rules section for a task with none, nor for a human task", () => {
    renderTask(detail());
    expect(screen.queryByRole("region", { name: "Rules" })).toBeNull();
    cleanup();
    // The daemon sends none for a human task; the page has nothing of its own to hide.
    renderTask(bare({ type: "human", developer: true, state: "ready", situation: "notRunning", rules: [] }));
    expect(screen.queryByRole("region", { name: "Rules" })).toBeNull();
  });

  it("keeps the sections open below 1024px, as on a wide window, where only the details are closed", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    renderTask(detail());
    for (const name of ["Dependencies", "Pull requests", "Docs"]) expect(section(name).querySelector<HTMLDetailsElement>("details")!.open).toBe(true);
    expect(screen.getByRole("complementary", { name: "Task rail" }).querySelector<HTMLDetailsElement>(":scope > details")!.open).toBe(false);
  });

  it("names each section by a heading as well as a region, for those who jump by heading, and gives a doc's exact time on its row", () => {
    renderTask(detail());
    const rail = within(screen.getByRole("complementary", { name: "Task rail" }));
    expect(rail.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Dependencies", "Pull requests", "Docs"]);
    expect(section("Docs").querySelector("[data-doc='6']")?.getAttribute("title")).toBe(new Date(ago(20)).toLocaleString());
  });

  it("renders the description from Markdown: heading, bold, table, code block, and a script tag as harmless text", () => {
    renderTask(detail());
    showDescription();
    const description = section("Description");
    expect(within(description).getByRole("heading", { name: "Fruit" })).toBeTruthy();
    expect(description.querySelector("strong")?.textContent).toBe("apples or pears");
    expect(within(description).getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2"]);
    expect(description.querySelector("pre > code")?.textContent).toBe("A ──▶ B\n      ▲\n");
    expect(document.querySelector("script")).toBeNull();
    expect(description.textContent).toContain("<script>alert(1)</script>");
  });

  it("lists the docs newest first, each with who wrote last and when, as a link that opens it over the page", () => {
    renderTask(detail());
    const docs = within(section("Docs")).getAllByRole("listitem").filter((li) => li.hasAttribute("data-doc"));
    expect(docs.map((li) => li.querySelector("a")?.textContent)).toEqual(["Notes", "Plan"]);
    expect(docs[0]!.textContent).toContain("you, 20 min ago");
    expect(docs[1]!.textContent).toContain("agent, 55 min ago");
    expect(docs[0]!.querySelector("svg")).not.toBeNull();
    expect(docs[1]!.querySelector("a")?.getAttribute("href")).toBe("/?doc=4");
    expect(docs[1]!.querySelector("details")).toBeNull();
    expect(screen.queryByText("Write the file")).toBeNull();
  });

  it("says a doc written this minute was written \"just now\", not \"now ago\"", () => {
    renderTask(detail({ docs: [{ id: 4, title: "Plan", body: "", writtenBy: "developer", updatedAt: ago(0) }] }));
    expect(within(section("Docs")).getByRole("listitem").textContent).toContain("you, just now");
  });

  it("names the task's docs beside the box while a question is open, and nothing when it has none or no question waits", () => {
    const view = renderTask(detail());
    const box = document.querySelector<HTMLElement>("[data-box]")!;
    expect(box.querySelector("[data-field=docs-to-read]")?.textContent).toBe("Docs: Notes · Plan");
    expect(within(box).getByRole("link", { name: "Plan" }).getAttribute("href")).toBe("/?doc=4");
    view.unmount();
    const empty = renderTask(detail({ docs: [] }));
    expect(document.querySelector("[data-box]")).not.toBeNull();
    expect(document.querySelector("[data-field=docs-to-read]")).toBeNull();
    empty.unmount();
    renderTask(detail({ state: "doing", situation: "working" }));
    expect(document.querySelector("[data-box]")).not.toBeNull();
    expect(document.querySelector("[data-field=docs-to-read]")).toBeNull();
  });

  it("lists the pull requests as owner/repo#number links that open in a new tab, each with an icon and its state in its colour", () => {
    renderTask(detail());
    const rows = within(section("Pull requests")).getAllByRole("listitem");
    expect(
      rows.map((li) => {
        const state = li.querySelector("[data-field=pr-state]")!;
        return [
          li.querySelector("a")?.textContent,
          li.querySelector("a")?.getAttribute("href"),
          state.textContent,
          state.className.match(/text-[a-z]+-ink/)?.[0],
          li.querySelector(":scope > svg")?.getAttribute("class")?.match(/text-(ok|lead|danger)\b/)?.[0],
        ];
      }),
    ).toEqual([
      ["acme/fruit#7", "https://github.com/acme/fruit/pull/7", "Merged", "text-lead-ink", "text-lead"],
      ["acme/fruit#8", "https://github.com/acme/fruit/pull/8", "Open", "text-ok-ink", "text-ok"],
      ["acme/fruit#9", "https://github.com/acme/fruit/pull/9", "Closed", "text-danger-ink", "text-danger"],
    ]);
    for (const a of section("Pull requests").querySelectorAll("a")) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toBe("noopener noreferrer");
    }
  });

  it("says under a pull request's name its state and, while open, its head: \"Open, head abc1234\"", () => {
    renderTask(detail());
    const lines = within(section("Pull requests")).getAllByRole("listitem").map((li) => li.querySelector("p")?.textContent);
    expect(lines).toEqual(["Merged", "Open, head abc1234", "Closed"]);
  });

  it("shows a pull request link that is not a GitHub pull request as it is", () => {
    renderTask(detail({ pullRequests: [pr(3, "open", { url: "https://example.com/merge/3" })] }));
    expect(within(section("Pull requests")).getByRole("link").textContent).toBe("https://example.com/merge/3");
  });

  it("has no Pull requests section when the task has none, and a Docs section always, with New doc (task 374)", () => {
    renderTask(bare());
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Details", "Dependencies", "Docs", "Conversation"]);
    const docs = section("Docs");
    expect(within(docs).getByText("No docs yet.")).toBeTruthy();
    const link = within(docs).getByRole("link", { name: "New doc" });
    expect(link.getAttribute("href")).toMatch(/^\/docs\/new\?project=[^&]+&task=\d+$/);
  });

});

describe("the callout", () => {
  /**
   * A panel's place: under the switch, above the Conversation view (and the Activity view, which shares it), before the box of a
   * task at work and the messages.
   */
  const firstInConversation = (block: HTMLElement) => {
    const conversation = section("Conversation");
    expect(block.closest("[data-above-views]")).not.toBeNull();
    expect(before(block, conversation)).toBe(true);
    expect(before(screen.getByRole("group", { name: "View" }), block)).toBe(true);
    const after = conversation.querySelector("ol[aria-label=Messages]") ?? within(conversation).queryByText(/^(No messages yet\.|Nothing before the question above\.)$/);
    expect(after !== null && before(block, after)).toBe(true);
  };

  it("gives the failure reason in full in a panel headed Failed, first in the conversation, and not in the rail", () => {
    const reason = "exited without asking\nand a second line of the reason";
    renderTask(bare({ state: "failed", failureReason: reason }));
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Failed");
    const block = document.querySelector<HTMLElement>("[data-callout=failed]")!;
    expect(block.querySelector("header")?.textContent).toBe("Failed5 min ago");
    expect(block.querySelector("[data-field=failed]")?.textContent).toBe(reason);
    expect(block.className).toContain("ask-panel ask-failed");
    expect(before(document.querySelector("header")!, block)).toBe(true);
    firstInConversation(block);
    expect(screen.getByRole("complementary", { name: "Task rail" }).textContent).not.toContain("exited without asking");
    expect(callouts()).toEqual(["failed"]);
  });

  it("lifts the open question and its box into a panel headed Waiting for you, first in the conversation, in amber, and shows it once", () => {
    renderTask(detail());
    expect(callouts()).toEqual(["attention"]);
    const block = document.querySelector<HTMLElement>("[data-callout=attention]")!;
    expect(block.className).toBe("ask-panel");
    expect(before(document.querySelector("header")!, block)).toBe(true);
    firstInConversation(block);
    expect(block.querySelector("[data-ask='12-2'] em")?.textContent).toBe("pull request");
    expect(block.querySelector("header [data-waiting]")?.textContent).toBe("Waiting for you");
    const box = within(block).getByRole("form", { name: "Message to demo#12" });
    expect(box.querySelector("[data-field=hint]")?.textContent).toBe("Answers the question above");
    // A hand-back with an open pull request: its row in the box, and Approve PR #8 in place of the "Approved." answer.
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Approve", "Close task", "Approve PR #8"]);
    expect(document.querySelectorAll("[data-ask='12-2']")).toHaveLength(1);
    expect(screen.getAllByRole("form", { name: "Message to demo#12" })).toHaveLength(1);
  });

  it.each([
    ["plan", ["Close task", "Approve"], "Approve"],
    ["handback", ["Close task", "Approve"], "Approve"],
    ["question", ["Close task", "Approve", "Send"], "Send"],
  ] as const)("gives the box the ask's kind, not the message's: on a %s, the primary is right before anything is typed", async (askKind, buttons, primary) => {
    renderTask(detail({ pullRequests: [], conversation: [question(3, { label: "12-2", askKind, text: "Look.", createdAt: ago(5) })] }));
    const box = screen.getByRole("form", { name: "Message to demo#12" });
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(buttons);
    expect(within(box).getByRole("button", { name: primary }).classList.contains("btn-primary")).toBe(true);
    // Typed: Send leads, the quick answer beside it.
    await typeInto(await within(box).findByRole("textbox"), "A remark.");
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Approve", "Send"]);
    expect(within(box).getByRole("button", { name: "Send" }).classList.contains("btn-primary")).toBe(true);
    expect(within(box).getByRole("button", { name: "Approve" }).classList.contains("btn-primary")).toBe(false);
  });

  it("offers no pull request in the box of a question, or of a hand-back with nothing approvable", () => {
    for (const [askKind, pullRequests] of [
      ["question", [pr(8, "open")]],
      ["handback", [pr(8, "open", { head: null })]],
      ["handback", [pr(8, "open", { approvedHead: HEAD })]],
    ] as const) {
      renderTask(detail({ pullRequests: [...pullRequests], conversation: [question(3, { label: "12-2", askKind, text: "Look.", createdAt: ago(5) })] }));
      expect(screen.getByRole("form", { name: "Message to demo#12" }).querySelector("[data-field=approvals]")).toBeNull();
      cleanup();
    }
  });

  it("shows a paused task's panel headed Paused by you, with the box that resumes it, first in the conversation, in amber", () => {
    renderTask(bare({ state: "attention", situation: "paused", stateSince: ago(2), conversation: [line(1, "Paused by you", ago(2))] }));
    expect(callouts()).toEqual(["paused"]);
    const block = document.querySelector<HTMLElement>("[data-callout=paused]")!;
    expect(block.className).toBe("ask-panel");
    expect(block.querySelector("header")?.textContent).toBe("Paused by you2 min ago");
    firstInConversation(block);
    const box = within(block).getByRole("form", { name: "Message to demo#12" });
    expect(box.querySelector("[data-field=hint]")?.textContent).toBe("Resumes the paused agent");
    // The only box is the panel's; sameboard's line stays in the conversation.
    expect(screen.getAllByRole("form", { name: "Message to demo#12" })).toHaveLength(1);
    expect(within(section("Conversation")).getByRole("list", { name: "Messages" }).textContent).toContain("Paused by you");
  });

  it("says which tasks a held task waits for, each a link with its state, in a panel edged in Ready's colour, on either view", () => {
    renderTask(
      bare({
        state: "ready",
        heldBy: [
          { id: 3, project: "demo", state: "doing", title: "Three" },
          { id: 4, project: "demo", state: "backlog", title: "Four" },
        ],
      }),
    );
    expect(callouts()).toEqual(["held"]);
    const block = document.querySelector<HTMLElement>("[data-callout=held]")!;
    expect(block.textContent).toBe("Held: waits for demo#3 Doing, demo#4 Backlog");
    expect(within(block).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/tasks/3", "/tasks/4"]);
    expect(block.className).toContain("ask-panel ask-held");
    expect(block.hasAttribute("data-dropped")).toBe(false);
    // Nothing said yet, so the page opened on the description; the hold is under the switch, above both views.
    expect(view("Description").getAttribute("aria-pressed")).toBe("true");
    expect(before(screen.getByRole("group", { name: "View" }), block) && before(block, section("Description"))).toBe(true);
    fireEvent.click(view("Conversation"));
    expect(document.querySelectorAll("[data-callout=held]")).toHaveLength(1);
    expect(before(block, section("Conversation"))).toBe(true);
  });

  it("says a Ready task waits for the hold on a limit, in a callout of its own (task 277)", () => {
    renderTask(bare({ state: "ready", limitHold: "Held: 5-hour limit reached, resumes after 06:00" }));
    expect(callouts()).toEqual(["limit-hold"]);
    const block = document.querySelector<HTMLElement>("[data-callout=limit-hold]")!;
    expect(block.querySelector("[data-field=limit-hold]")?.textContent).toBe("Held: 5-hour limit reached, resumes after 06:00");
    expect(block.className).toContain("ask-panel ask-held");
  });

  it("calls out a dropped task a held one waits for", () => {
    renderTask(bare({ state: "ready", heldBy: [{ id: 3, project: "demo", state: "dropped", title: "Three" }] }));
    const block = document.querySelector<HTMLElement>("[data-callout=held]")!;
    expect(block.hasAttribute("data-dropped")).toBe(true);
    // The warning's sign is the panel's icon on screen, and "⚠ " is still in the text for screen readers.
    expect(block.querySelector("header > svg")?.getAttribute("class")).toContain("lucide-triangle-alert");
    expect(block.querySelector("[data-field=held]")?.textContent).toBe("⚠ Held: waits for demo#3 Dropped");
    expect(block.textContent).toContain("will not start");
  });

  it.each([
    ["doing", "working"],
    ["doing", "pausing"],
    ["backlog", "notRunning"],
    ["ready", "notRunning"],
    ["done", "closed"],
    ["dropped", "closed"],
  ] as const)("shows none on a %s task (%s)", (state, situation) => {
    renderTask(detail({ state, situation, conversation: [question(1, { status: "answered" })] }));
    expect(callouts()).toEqual([]);
  });
});

describe("the conversation", () => {
  const entries = () => within(section("Conversation")).getAllByRole("listitem");
  const kinds = () => entries().map((li) => `${li.getAttribute("data-message")} ${li.getAttribute("data-ask") ?? li.querySelector("p")?.textContent ?? ""}`.trim());

  it("shows every message newest first, each kind recognisable", () => {
    renderTask(
      bare({
        state: "attention",
        situation: "question",
        conversation: [
          yours(1, "Use **pears**", { createdAt: ago(90), handedOverAt: ago(88) }),
          note(2, "Got it: *pears*.", ago(80)),
          yours(3, "Stop now", { createdAt: ago(70), urgent: true, handedOverAt: ago(70) }),
          line(4, "Paused by you", ago(60)),
          yours(5, "go on", { createdAt: ago(59) }),
          question(6, { createdAt: ago(30), status: "answered" }),
          yours(7, "pears", { createdAt: ago(20), answers: "12-1", handedOver: false }),
          question(8, { label: "12-2", askKind: "plan", text: "A plan", createdAt: ago(5) }),
        ],
      }),
    );
    // The open question is in the callout, not here.
    expect(entries().map((li) => li.getAttribute("data-message"))).toEqual([
      "developer", "question", "developer", "system", "developer", "note", "developer",
    ]);
    const [answer, answered, resume, paused, urgent, theNote, context] = entries() as HTMLElement[];
    // Questions: who, which ask, its kind, on the page's surface.
    // The open one's panel heads it: who it waits for, which ask, its kind.
    expect(document.querySelector("[data-callout] header")!.textContent).toBe("Waiting for youask 12-2plan5 min ago");
    expect(answered!.textContent).toContain("Agentasked 12-1 question");
    expect(answered!.className).toContain("bg-surface");
    expect(answered!.querySelector("[data-waiting], [data-unanswered]")).toBeNull();
    // Your messages: an answer says so; each says whether the agent has it.
    expect(answer!.getAttribute("data-answer")).toBe("12-1");
    // Yours are tinted and set apart, indented from the left; the agent's are indented from the right.
    expect(answer!.firstElementChild!.className).toContain("bg-accent-soft");
    expect(answer!.className).toContain("ml-10");
    expect(answered!.className).toContain("mr-10");
    expect(answer!.textContent).toContain("Youanswered ask 12-1");
    expect(answer!.hasAttribute("data-automatic")).toBe(false);
    expect(answer!.querySelector("[data-field=handed-over]")?.textContent).toBe("not handed over yet");
    expect(resume!.querySelector("[data-field=handed-over]")?.textContent).toBe("handed over");
    expect(urgent!.querySelector("[data-field=urgent]")?.textContent).toBe("sent now");
    expect(context!.hasAttribute("data-answer")).toBe(false);
    const at = context!.querySelector("[data-field=handed-over] time")!;
    expect(at.getAttribute("datetime")).toBe(ago(88));
    expect(at.textContent).toBe(new Date(ago(88)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    expect(context!.querySelector("strong")?.textContent).toBe("pears");
    // A note is a card of the agent's, sameboard's line plainer still, and neither has anything to answer.
    expect(theNote!.textContent).toContain("Agentnoted");
    expect(theNote!.querySelector("em")?.textContent).toBe("pears");
    expect(paused!.textContent).toContain("Paused by you");
    for (const li of [theNote!, paused!]) expect(li.querySelector("[data-waiting], button, form")).toBeNull();
  });

  it("heads an answer sameboard wrote itself \"Sameboard\", not \"You\"", () => {
    renderTask(
      bare({
        state: "doing",
        situation: "working",
        conversation: [question(1, { status: "answered" }), yours(2, "Automatic (Switch), not written by the developer: CI failed", { answers: "12-1", automatic: true })],
      }),
    );
    const [auto] = entries() as HTMLElement[];
    expect(auto!.hasAttribute("data-automatic")).toBe(true);
    expect(auto!.textContent).toContain("Sameboardwrote answer to ask 12-1");
    expect(auto!.textContent).not.toContain("You");
  });

  it("gives times as an age, the exact time on hover", () => {
    renderTask(detail());
    const time = entries()[0]!.querySelector("time")!;
    expect(time.textContent).toBe("50 min ago");
    expect(time.getAttribute("title")).toBe(new Date(ago(50)).toLocaleString());
    expect(document.querySelector("[data-callout] time")?.textContent).toBe("5 min ago");
  });

  it("gives the date of a hand-over on another day than the message", () => {
    renderTask(bare({ conversation: [yours(1, "later", { createdAt: ago(3000), handedOverAt: ago(10) })] }));
    expect(document.querySelector("[data-field=handed-over] time")?.textContent).toBe(new Date(ago(10)).toLocaleString());
  });

  it("reverses the order with its button, and back again", () => {
    renderTask(detail({ state: "done", situation: "closed" }));
    const order = () => entries().map((li) => li.getAttribute("data-message"));
    expect(order()).toEqual(["question", "question"]); // the older one folded, with its answer
    const button = within(section("Conversation")).getByRole("button", { name: "Newest first ↓" });
    fireEvent.click(button);
    expect(entries()[0]!.getAttribute("data-ask")).toBe("12-1");
    expect(button.textContent).toBe("Oldest first ↑");
    fireEvent.click(button);
    expect(entries()[0]!.getAttribute("data-ask")).toBe("12-2");
  });

  describe("the order of the conversation, a page setting", () => {
    const row = (value: string, stored: boolean) => ({
      key: "page.conversation-order",
      kind: "choice",
      choices: ["newest", "oldest"],
      value,
      shown: value,
      origin: stored ? "user" : "default",
      stored,
    });
    /** A daemon holding the setting: the posts it took, and a way to change what it holds. */
    const daemon = (initial: string | null, refuse?: string) => {
      const state = { value: initial, posts: [] as unknown[] };
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (url === "/api/settings" && init?.method === "POST") {
          state.posts.push(JSON.parse(init.body as string));
          if (refuse !== undefined) return Response.json({ error: refuse }, { status: 400 });
          state.value = (state.posts.at(-1) as { value: string }).value;
          return Response.json(row(state.value, true));
        }
        if (url === "/api/settings") return Response.json([row(state.value ?? "newest", state.value !== null)]);
        return Response.json(PROJECTS);
      });
      const client = new QueryClient();
      const view = render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <Task task={detail({ state: "done", situation: "closed" })} now={NOW} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      return { state, client, view };
    };
    const first = () => entries()[0]!.getAttribute("data-ask");

    it("opens in the stored order", async () => {
      daemon("oldest");
      await screen.findByRole("button", { name: "Oldest first ↑" });
      expect(first()).toBe("12-1");
    });

    it("writes the choice when the button is pressed, changing the order at once", async () => {
      const { state } = daemon(null);
      fireEvent.click(await screen.findByRole("button", { name: "Newest first ↓" }));
      expect(first()).toBe("12-1");
      await waitFor(() => expect(state.posts).toEqual([{ key: "page.conversation-order", value: "oldest" }]));
    });

    it("says a failed write and keeps the order chosen", async () => {
      daemon(null, "The daemon says no.");
      fireEvent.click(await screen.findByRole("button", { name: "Newest first ↓" }));
      expect((await screen.findByRole("alert")).textContent).toBe("The order could not be saved: The daemon says no.");
      expect(first()).toBe("12-1");
    });

    it("follows the stored value when it changes, as after sameboard config unset", async () => {
      const { state, client } = daemon("oldest");
      await screen.findByRole("button", { name: "Oldest first ↑" });
      state.value = null;
      await client.invalidateQueries();
      await screen.findByRole("button", { name: "Newest first ↓" });
      expect(first()).toBe("12-2");
    });
  });

  it("puts the box of a working task above the messages", () => {
    renderTask(detail({ state: "doing", situation: "working", conversation: [question(1, { status: "answered" })] }));
    const box = screen.getByRole("form", { name: "Message to demo#12" });
    const list = within(section("Conversation")).getByRole("list", { name: "Messages" });
    expect(before(box, list)).toBe(true);
    expect(list.querySelector("form, textarea")).toBeNull();
  });

  /** Four questions, each answered. */
  const four = () =>
    [1, 2, 3, 4].flatMap((n) => [
      question(n * 10, { label: `12-${n}`, text: `# Question ${n}\n\nMore about it.`, createdAt: ago(100 - n * 20), status: "answered" }),
      yours(n * 10 + 1, `Answer ${n}`, { createdAt: ago(95 - n * 20), answers: `12-${n}` }),
    ]);

  it("shows the latest question in full and the older answered ones as one line each, their answers folded with them", () => {
    renderTask(bare({ state: "doing", situation: "working", conversation: four() }));
    const conversation = section("Conversation");
    const folded = () => [...conversation.querySelectorAll("[data-folded]")].map((li) => li.getAttribute("data-ask"));
    expect(entries().map((li) => li.getAttribute("data-answer") ?? li.getAttribute("data-ask"))).toEqual(["12-4", "12-4", "12-3", "12-2", "12-1"]);
    expect(folded()).toEqual(["12-3", "12-2", "12-1"]);
    expect(entries()[0]!.textContent).toContain("Answer 4");
    const line = conversation.querySelector<HTMLElement>("[data-ask='12-3']")!;
    expect(line.textContent).toBe("Agentasked 12-3 question40 min agoShowQuestion 3");

    fireEvent.click(within(line).getByRole("button", { name: "Show ask 12-3" }));
    expect(folded()).toEqual(["12-2", "12-1"]);
    expect(conversation.querySelector("[data-answer='12-3']")?.textContent).toContain("Answer 3");
    fireEvent.click(within(conversation).getByRole("button", { name: "Fold ask 12-3" }));
    expect(folded()).toEqual(["12-3", "12-2", "12-1"]);
    expect(conversation.querySelector("[data-answer='12-3']")).toBeNull();

    fireEvent.click(within(conversation).getByRole("button", { name: "Expand all" }));
    expect(folded()).toEqual([]);
    expect(conversation.querySelectorAll("[data-answer]")).toHaveLength(4);
    fireEvent.click(within(conversation).getByRole("button", { name: "Collapse" }));
    expect(folded()).toEqual(["12-3", "12-2", "12-1"]);

    // The order button works as before, the latest staying open.
    fireEvent.click(within(conversation).getByRole("button", { name: "Newest first ↓" }));
    expect(folded()).toEqual(["12-1", "12-2", "12-3"]);
    expect(entries().at(-1)!.textContent).toContain("Answer 4");
  });

  it.each([
    ["backlog", "notRunning", "Kept until the agent next runs", ["Send"]],
    ["ready", "notRunning", "Kept until the agent next runs", ["Send"]],
    ["failed", "notRunning", "Kept until the agent next runs", ["Send"]],
    ["doing", "working", "The agent gets this when its current action ends", ["Pause", "Send now", "Send"]],
    ["doing", "pausing", "Kept until the agent next runs", ["Send"]],
    ["attention", "paused", "Resumes the paused agent", ["Close task", "Send"]],
  ] as const)("has the box on a %s task (%s), saying what sending does", async (state, situation, hint, buttons) => {
    renderTask(bare({ state, situation }));
    // A Backlog or Ready task nothing has been said on opens on its description: the box is on the conversation's side.
    fireEvent.click(view("Conversation"));
    const box = screen.getByRole("form", { name: "Message to demo#12" });
    expect(box.querySelector("[data-field=hint]")?.textContent).toBe(hint);
    expect((await within(box).findByRole("textbox", { name: "Your message to demo#12" })).getAttribute("aria-describedby")).toBe(
      box.querySelector("[data-field=hint]")?.id,
    );
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(buttons);
    expect(within(section("Conversation")).getByText("No messages yet.")).toBeTruthy();
  });

  it("shows a closed task's conversation and no box; a question left open says it was never answered", () => {
    for (const state of ["done", "dropped"] as const) {
      renderTask(detail({ state, situation: "closed", conversation: [question(1, { status: "unanswered" })] }));
      expect(entries()[0]!.querySelector("[data-unanswered]")?.textContent, state).toBe("Never answered");
      expect(section("Conversation").querySelector("form, textarea, [data-box]"), state).toBeNull();
      cleanup();
    }
  });
});

describe("led work (ADR 0010, task 139)", () => {
  const LEAD = { id: 9, project: "demo" };

  it("names a slice's lead beside its state, a link", () => {
    renderTask(bare({ lead: LEAD }));
    const named = document.querySelector("header [data-field=lead]")!;
    expect(named.textContent).toBe("slice of demo#9");
    expect(within(named as HTMLElement).getByRole("link").getAttribute("href")).toBe("/tasks/9");
  });

  it("says, while a slice's ask is with its lead, that it is with the lead and that sending answers in the lead's place", () => {
    renderTask(detail({ lead: LEAD, withLead: LEAD }));
    const block = document.querySelector<HTMLElement>("[data-callout=attention]")!;
    expect(block.querySelector("[data-waiting]")?.textContent).toBe("With its lead demo#9, not with you");
    expect(within(block.querySelector<HTMLElement>("[data-waiting]")!).getByRole("link").getAttribute("href")).toBe("/tasks/9");
    expect(block.querySelector("[data-field=hint]")?.textContent).toBe("Answers the slice in its lead's place");
  });

  it("heads an answer the lead wrote with the lead, never as yours", () => {
    renderTask(
      detail({
        lead: LEAD,
        situation: "working",
        state: "doing",
        conversation: [question(1, { status: "answered" }), yours(2, "Spaces.", { answers: "12-1", answeredBy: LEAD }), yours(3, "Mine.")],
      }),
    );
    const byLead = document.querySelector<HTMLElement>("[data-answered-by='9']")!;
    expect(byLead.querySelector("[data-field=answered-by]")?.textContent).toBe("Answered by lead demo#9");
    expect(byLead.textContent).not.toContain("You");
    expect(byLead.firstElementChild!.className).toContain("bg-lane"); // not tinted as yours (bg-accent-soft)
    expect(byLead.className).toContain("mr-10");
    const mine = [...document.querySelectorAll<HTMLElement>("[data-message=developer]")].find((m) => !m.hasAttribute("data-answered-by"))!;
    expect(mine.textContent).toContain("You");
  });

  it("shows the lead's recommendation above a question it passed on, in the callout and in the conversation", () => {
    renderTask(
      detail({
        lead: LEAD,
        conversation: [
          question(1, { status: "answered", recommendation: "Pears, they keep.", passedAt: ago(55) }),
          yours(2, "Pears.", { answers: "12-1" }),
          question(3, { label: "12-2", askKind: "plan", text: "The plan.", recommendation: "Approve it.", passedAt: ago(4) }),
        ],
      }),
    );
    const block = document.querySelector<HTMLElement>("[data-callout=attention]")!;
    const rec = block.querySelector<HTMLElement>("[data-field=recommendation]")!;
    expect(rec.textContent).toBe("Recommendation of lead demo#9Approve it.");
    expect(before(rec, within(block).getByText("The plan."))).toBe(true);
    expect(block.querySelector("[data-waiting]")?.textContent).toBe("Waiting for you");
    expect(section("Conversation").querySelector("ol[aria-label=Messages] [data-field=recommendation]")?.textContent).toBe("Recommendation of lead demo#9Pears, they keep.");
  });

  it("draws a lead waiting for its slices as Doing, says it waits for them, and that a message resumes it, with no Approve", () => {
    renderTask(
      detail({
        type: "lead",
        leadWaiting: true,
        conversation: [question(1, { askKind: "waiting", text: "Waiting for demo#10." })],
      }),
    );
    expect(document.querySelector("header [data-field=state] [data-state-icon]")?.getAttribute("data-state-icon")).toBe("doing");
    expect(document.querySelector("header [data-field=state]")?.className).toContain("bg-state-doing-soft");
    expect(document.querySelector("header [data-field=state]")?.textContent).toBe("Doing");
    expect(callouts()).toEqual(["leading"]);
    const block = document.querySelector<HTMLElement>("[data-callout=leading]")!;
    expect(block.textContent).toContain("Waits for its slices: nothing is asked of you");
    expect(block.textContent).not.toContain("Waiting for you");
    const box = within(block).getByRole("form", { name: "Message to demo#12" });
    expect(box.querySelector("[data-field=hint]")?.textContent).toBe("Resumes the lead with your message");
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close task", "Send"]);
  });

  it("lists a lead's slices, each a link with its state and condition, and how many are Done", () => {
    renderTask(
      bare({
        type: "lead",
        slices: [
          { id: 10, project: "demo", state: "attention", title: "Asks", withLead: true, approved: false, held: false },
          { id: 11, project: "demo", state: "attention", title: "Approved", withLead: false, approved: true, held: false },
          { id: 13, project: "demo", state: "ready", title: "Held", withLead: false, approved: false, held: true },
          { id: 14, project: "demo", state: "done", title: "Done", withLead: false, approved: false, held: false },
          { id: 15, project: "demo", state: "dropped", title: "Dropped", withLead: false, approved: false, held: false },
        ],
      }),
    );
    const slices = section("Slices");
    expect(slices.querySelector("[data-field=slices-done]")?.textContent).toBe("1 of 4 done");
    expect(slices.querySelector("summary .count-pill")?.textContent).toBe("1/4");
    const rows = [...slices.querySelectorAll<HTMLElement>("[data-slice]")];
    expect(rows.map((r) => r.textContent)).toEqual([
      "demo#10Askswith its leadAttention",
      "demo#11ApprovedmergingAttention",
      "demo#13HeldheldReady",
      "demo#14DoneDone",
      "demo#15DroppedDropped",
    ]);
    expect(rows.map((r) => r.querySelector("[data-state-icon]")?.getAttribute("data-state-icon"))).toEqual(["attention", "attention", "ready", "done", "dropped"]);
    expect(rows[4]!.querySelector(".line-through")?.textContent).toBe("Dropped");
    expect(within(rows[0]!).getByRole("link").getAttribute("href")).toBe("/tasks/10");
    expect(slices.closest("aside")?.getAttribute("aria-label")).toBe("Task rail");
  });

  it("has no Slices section for a task that leads none", () => {
    renderTask(bare());
    expect(screen.queryByRole("region", { name: "Slices" })).toBeNull();
  });
});

describe("A long description", () => {
  const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`).join("\n\n");

  it("shows the whole text in the Description view, never clipped, with no fade and no Show all", () => {
    renderTask(detail({ description: LONG }));
    showDescription();
    const text = section("Description").querySelector<HTMLElement>("[data-field=description]")!;
    expect(text.textContent).toContain("Line 60");
    expect(text.hasAttribute("data-clipped")).toBe(false);
    expect(text.style.maxHeight).toBe("");
    expect(document.querySelector("[data-field=fade]")).toBeNull();
    expect(within(section("Description")).queryByRole("button", { name: /^Show (all|less)$/ })).toBeNull();
  });

  it("opens on Description on a Backlog or Ready task nothing has been said on", () => {
    for (const state of ["backlog", "ready"] as const) {
      // A message kept for the agent's first run is not a conversation yet.
      renderTask(bare({ state, description: LONG, conversation: [yours(1, "Mind the tests")] }));
      expect(view("Description").getAttribute("aria-pressed"), state).toBe("true");
      expect(view("Conversation").getAttribute("aria-pressed"), state).toBe("false");
      expect(section("Description").textContent).toContain("Line 60");
      expect(screen.queryByRole("region", { name: "Conversation" })).toBeNull();
      cleanup();
    }
  });

  it("opens on Conversation in any other state, and on a Backlog task that was paused or asked", () => {
    for (const task of [
      bare({ state: "doing", description: LONG }),
      bare({ state: "failed", description: LONG }),
      bare({ state: "done", description: LONG }),
      bare({ state: "backlog", description: LONG, conversation: [line(1, "Paused by you", ago(1))] }),
      bare({ state: "ready", description: LONG, situation: "paused" }),
      detail({ state: "ready", situation: "notRunning", description: LONG }),
    ]) {
      renderTask(task);
      expect(view("Conversation").getAttribute("aria-pressed")).toBe("true");
      expect(section("Conversation")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Description" })).toBeNull();
      cleanup();
    }
  });

  it("switches between the views with the two buttons, naming the conversation's count, the order and Expand all only on its side", () => {
    renderTask(detail({ state: "done", situation: "closed" }));
    expect(view("Conversation").textContent).toBe("Conversation 3");
    const conversation = section("Conversation");
    // The order and Expand all are the conversation's, inside its region, its first controls after the switch, drawn in the
    // switch's row on a wide column (the flows measure it).
    const order = within(conversation).getByRole("button", { name: "Newest first ↓" });
    const expand = within(conversation).getByRole("button", { name: "Expand all" });
    expect(order.parentElement).toBe(expand.parentElement);
    expect(order.parentElement!.className).toContain("@lg:absolute");
    expect(before(view("Description"), expand) && before(order, conversation.querySelector("ol")!)).toBe(true);
    showDescription();
    expect(view("Description").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("region", { name: "Conversation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Newest first ↓" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand all" })).toBeNull();
    fireEvent.click(view("Conversation"));
    expect(section("Conversation")).toBeTruthy();
  });

  it("keeps the whole box across a switch: what is typed, the decisions chosen and the files attached; and the description's open form", async () => {
    const decided = question(9, {
      label: "12-2",
      askKind: "plan",
      text: "Which?",
      decisions: [{ title: "Size", options: [{ label: "One" }, { label: "Two" }], recommended: 1 }],
    });
    renderTask(detail({ conversation: [decided] }));
    fireEvent.click(screen.getByRole("radio", { name: /^Two/ }));
    await typeInto(await screen.findByRole("textbox", { name: "Your comment on ask 12-2" }), "Half an answer");
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "shot.png", { type: "image/png" });
    await act(async () => void fireEvent.change(screen.getByLabelText("Attach files"), { target: { files: [png] } }));
    showDescription();
    expect(screen.queryByRole("radio", { name: /^Two/ })).toBeNull();
    fireEvent.click(within(section("Description")).getByRole("button", { name: "Edit description" }));
    await clearField(await screen.findByRole("textbox", { name: "Description" }));
    await typeInto(screen.getByRole("textbox", { name: "Description" }), "Half a description");
    fireEvent.click(view("Conversation"));
    expect((screen.getByRole("radio", { name: /^Two/ }) as HTMLInputElement).checked).toBe(true);
    expect(fieldText(await screen.findByRole("textbox", { name: "Your comment on ask 12-2" }))).toBe("Half an answer");
    expect(document.querySelector("[data-callout] [data-attachment='shot.png']")).not.toBeNull();
    showDescription();
    expect(fieldText(await screen.findByRole("textbox", { name: "Description" }))).toBe("Half a description");
  });

  it("keeps the focus on the switch's button pressed, by the keyboard as by the mouse", () => {
    renderTask(detail());
    for (const name of ["Description", "Conversation"] as const) {
      view(name).focus();
      fireEvent.click(view(name));
      expect(view(name).getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(view(name));
    }
  });

  it("settles the view when the page opens and never changes it but by the switch: an entry arriving moves nothing", async () => {
    const client = new QueryClient();
    vi.stubGlobal("fetch", async () => Response.json(PROJECTS));
    const page = (task: TaskDetail) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Task task={task} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    // A Backlog task nothing has been said on opens on its description, its form open with text typed.
    const { rerender } = render(page(bare({ state: "backlog", description: LONG })));
    expect(view("Description").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(section("Description")).getByRole("button", { name: "Edit description" }));
    await clearField(await screen.findByRole("textbox", { name: "Description" }));
    await typeInto(screen.getByRole("textbox", { name: "Description" }), "Typed");
    // Then it starts and asks: the rule would now open it on the conversation, but this page stays where it is.
    rerender(page(bare({ state: "attention", situation: "question", description: LONG, conversation: [question(1)] })));
    expect(view("Description").getAttribute("aria-pressed")).toBe("true");
    expect(fieldText(await screen.findByRole("textbox", { name: "Description" }))).toBe("Typed");
    // And the other way: a page open on the conversation stays there.
    cleanup();
    const second = render(page(bare({ state: "doing", situation: "working" })));
    fireEvent.click(view("Conversation"));
    second.rerender(page(bare({ state: "doing", situation: "working", conversation: [note(1, "Started.", ago(1))] })));
    expect(view("Conversation").getAttribute("aria-pressed")).toBe("true");
  });

  it("has Edit at the Description view's top, which shows the whole text in the box", async () => {
    renderTask(detail({ description: LONG }));
    showDescription();
    const edit = within(section("Description")).getByRole("button", { name: "Edit description" });
    expect(edit.textContent).toBe("Edit");
    expect(edit.previousElementSibling?.tagName).toBe("H2");
    fireEvent.click(edit);
    await fieldReady(await screen.findByRole("textbox", { name: "Description" }));
    expect(fieldText(await screen.findByRole("textbox", { name: "Description" }))).toContain("Line 60");
    expect(within(section("Description")).queryByRole("button", { name: "Edit description" })).toBeNull();
  });

  describe("editing the description in a MarkdownField", () => {
    const TABLE = "* one\n* two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
    function renderEditing(task: TaskDetail, hold = false) {
      const posts: { path: string; body: { description?: string } }[] = [];
      let release = () => {};
      vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
        if (init?.method !== "POST") return Response.json(PROJECTS);
        posts.push({ path, body: JSON.parse(String(init.body)) });
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        return Response.json({ id: task.id, project: task.project, state: task.state });
      });
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Guarded>
            <Task task={task} now={NOW} />
          </Guarded>
        </QueryClientProvider>,
      );
      showDescription();
      fireEvent.click(within(section("Description")).getByRole("button", { name: "Edit description" }));
      return { posts, release: () => release() };
    }
    const box = () => screen.getByRole("textbox", { name: "Description" });
    const boxReady = async () => {
      await screen.findByRole("textbox", { name: "Description" });
      return box();
    };

    it("formats what is typed and focuses the box at opening", async () => {
      renderEditing(detail({ description: "Old" }));
      await fieldReady(await boxReady());
      await waitFor(() => expect(document.activeElement).toBe(box()));
      await clearField(box());
      await typeInto(box(), "# Goal\n- one");
      expect(box().querySelector("h1")?.textContent).toBe("Goal");
      expect(box().querySelector("ul > li")?.textContent).toBe("one");
    });

    it("saves the Markdown typed", async () => {
      const { posts } = renderEditing(detail({ description: "Old" }));
      await fieldReady(await boxReady());
      expect(asksToStay()).toBe(false);
      await clearField(box());
      await typeInto(box(), "# Goal\n- one");
      // A description changed and not saved is asked about before the page goes; saved, it is not.
      expect(asksToStay()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      await waitFor(() => expect(asksToStay()).toBe(false));
      expect(posts[0]!.body.description).toBe("# Goal\n\n- one");
    });

    it("cancelling an edit sends nothing", async () => {
      const { posts } = renderEditing(detail({ description: TABLE }));
      await typeInto(await boxReady(), "more");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
      expect(posts).toEqual([]);
    });

    it("saving an untouched description keeps its text", async () => {
      const { posts } = renderEditing(detail({ description: TABLE }));
      await fieldReady(await boxReady());
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]!.body.description).toBe(TABLE);
    });

    it("keeps a description with task items byte for byte when saved untouched, and ignores a click on a box while the save is pending", async () => {
      const ITEMS = "* [ ] todo\n* [x] done\n";
      const { posts, release } = renderEditing(detail({ description: ITEMS }), true);
      await fieldReady(await boxReady());
      await waitFor(() => expect(within(box()).getAllByRole("checkbox")).toHaveLength(2));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]!.body.description).toBe(ITEMS);
      fireEvent.click(within(box()).getAllByRole("checkbox")[0]!);
      expect(fieldText(box())).not.toContain("x] todo");
      release();
    });

    it("cannot be typed in while the save is pending", async () => {
      const { posts, release } = renderEditing(detail({ description: "Old" }), true);
      await fieldReady(await boxReady());
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      await waitFor(() => expect(box().getAttribute("contenteditable")).toBe("false"));
      release();
    });
  });
});


describe("the Activity view and the view in the address (task 384)", () => {
  const RUN = { run: 0, position: "0.2", doing: false, blocks: [{ kind: "run-start", text: "Run started · model haiku" }, { kind: "text", text: "Looking at the files." }] };
  /** The task's page, its last run answered by the activity route. */
  const at = (address: string, task: TaskDetail = detail()) =>
    renderAt(address, (url) => (url.pathname === "/api/tasks/12/activity" ? (url.searchParams.has("after") ? { ...RUN, blocks: [] } : RUN) : task));

  it("offers three views, Conversation, Activity and Description, in that order, Activity with no count", async () => {
    at("/tasks/12");
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const buttons = within(screen.getByRole("group", { name: "View" })).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Conversation 3", "Activity", "Description"]);
    expect(view("Activity").querySelector(".count-pill")).toBeNull();
  });

  it("opens on the view the address names, and on today's default without one, asking nothing of the activity then", async () => {
    const page = at("/tasks/12?view=activity");
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    expect(view("Activity").getAttribute("aria-pressed")).toBe("true");
    expect(await within(section("Activity")).findByText("Looking at the files.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Conversation" })).toBeNull();
    cleanup();
    const plain = at("/tasks/12");
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    expect(view("Conversation").getAttribute("aria-pressed")).toBe("true");
    expect(plain.address()).toBe("/tasks/12");
    expect(plain.requests().some((p) => p.includes("/activity"))).toBe(false);
    expect(page.requests().some((p) => p.startsWith("/api/tasks/12/activity"))).toBe(true);
  });

  it("ignores a view the address names that is none of the three", async () => {
    at("/tasks/12?view=nonsense");
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    expect(view("Conversation").getAttribute("aria-pressed")).toBe("true");
  });

  it("puts the view chosen in the address, beside the Board's choices, which the breadcrumb carries without it", async () => {
    const page = at("/tasks/12?project=demo&closed=1");
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    fireEvent.click(view("Activity"));
    expect(page.address()).toBe("/tasks/12?project=demo&closed=1&view=activity");
    expect(view("Activity").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(view("Description"));
    expect(page.address()).toBe("/tasks/12?project=demo&closed=1&view=description");
    fireEvent.click(view("Conversation"));
    expect(page.address()).toBe("/tasks/12?project=demo&closed=1&view=conversation");
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getByRole("link", { name: "Board" }).getAttribute("href")).toBe("/?project=demo&closed=1");
    expect(within(crumbs).getByRole("link", { name: "demo" }).getAttribute("href")).toBe("/?project=demo&closed=1");
  });

  it("keeps what waits and the box above the activity, the same box as the conversation's, its draft kept across the views", async () => {
    at("/tasks/12?view=activity", detail({ state: "doing", situation: "working", conversation: [] }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const list = await within(section("Activity")).findByRole("list", { name: "Activity" });
    const box = screen.getByRole("form", { name: "Message to demo#12" });
    expect(before(box, list)).toBe(true);
    expect(within(box).getByRole("button", { name: "Pause" })).toBeTruthy();
    await typeInto(await within(box).findByRole("textbox"), "half a thought");
    fireEvent.click(view("Conversation"));
    expect(screen.getByRole("form", { name: "Message to demo#12" })).toBe(box);
    fireEvent.click(view("Description"));
    expect(box.closest("[hidden]")).not.toBeNull();
    fireEvent.click(view("Activity"));
    expect(fieldText(within(screen.getByRole("form", { name: "Message to demo#12" })).getByRole("textbox"))).toBe("half a thought");
  });
});

describe("what waits on the Activity view: one line (task 395)", () => {
  const RUN = { run: 0, position: "0.1", doing: false, blocks: [{ kind: "text", text: "Looking at the files." }] };
  const LEAD = { id: 9, project: "demo" };
  const at = (address: string, task: TaskDetail) =>
    renderAt(address, (url) => (url.pathname === "/api/tasks/12/activity" ? (url.searchParams.has("after") ? { ...RUN, blocks: [] } : RUN) : task));
  /** The panel's heading as Conversation shows it. */
  const panelHeading = () => document.querySelector<HTMLElement>("[data-callout] header span")!.textContent;
  const theLine = () => document.querySelector<HTMLElement>("[data-waits-line]")!;

  const KINDS: [string, TaskDetail, string][] = [
    ["a question", detail({ conversation: [question(1)] }), "Waiting for you"],
    ["a question on an approved task", detail({ approved: true, conversation: [question(1)] }), "Approved: waits to merge, not for you"],
    ["a question with its lead", detail({ lead: LEAD, withLead: LEAD, conversation: [question(1)] }), "With its lead demo#9, not with you"],
    ["a lead waiting for its slices", detail({ type: "lead", leadWaiting: true, conversation: [question(1, { askKind: "waiting", text: "Waiting for demo#10." })] }), "Waits for its slices: nothing is asked of you"],
    ["a pause", bare({ state: "attention", situation: "paused" }), "Paused by you"],
    ["a failure", bare({ state: "failed", failureReason: "exited without asking" }), "Failed"],
  ];

  for (const [name, task, heading] of KINDS) {
    it(`says ${name} in one line on Activity, with the panel's heading and a link, and shows no answer box or ask`, async () => {
      at("/tasks/12?view=conversation", task);
      await screen.findByRole("heading", { level: 1, name: "demo#12" });
      expect(panelHeading()).toBe(heading);
      fireEvent.click(view("Activity"));
      const line = theLine();
      const link = within(line).getByRole("link", { name: "Open in Conversation" });
      expect(line.textContent).toBe(`${heading}Open in Conversation`);
      expect(line.querySelector("span")!.textContent).toBe(heading);
      expect(link.textContent).toBe("Open in Conversation");
      expect(within(line).queryByRole("textbox")).toBeNull();
      expect(line.textContent).not.toContain("Apples or pears");
      // The panel is kept, hidden: its ask, its decisions and its box are not shown.
      expect(document.querySelector("[data-callout]")!.closest("[hidden]")).not.toBeNull();
      if (!name.includes("failure")) expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByText("Apples or pears?")).toBeNull();
    });
  }

  it("shows nothing for a task with nothing waiting that does not work, and keeps a hold's panel above every view", async () => {
    at("/tasks/12?view=activity", bare({ state: "ready", situation: "notRunning", heldBy: [{ id: 3, project: "demo", state: "doing", title: "Base" }] }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    await within(section("Activity")).findByRole("list", { name: "Activity" });
    expect(document.querySelector("[data-waits-line]")).toBeNull();
    expect(screen.getByText(/waits for/i)).toBeTruthy();
    cleanup();
    at("/tasks/12?view=activity", bare({ state: "done", situation: "closed" }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    await within(section("Activity")).findByRole("list", { name: "Activity" });
    expect(document.querySelector("[data-waits-line]")).toBeNull();
    const above = document.querySelector<HTMLElement>("[data-above-views]")!;
    expect(above.matches(":empty")).toBe(true);
  });

  it("puts the line above the run and its link takes the page to the conversation, where the panel is whole", async () => {
    const page = at("/tasks/12?project=demo&view=activity", detail({ conversation: [question(1)] }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const list = await within(section("Activity")).findByRole("list", { name: "Activity" });
    expect(before(theLine(), list)).toBe(true);
    fireEvent.click(within(theLine()).getByRole("link", { name: "Open in Conversation" }));
    expect(page.address()).toBe("/tasks/12?project=demo&view=conversation");
    expect(view("Conversation").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("[data-waits-line]")).toBeNull();
    expect(document.querySelector("[data-field=question]")!.closest("[hidden]")).toBeNull();
    expect(screen.getByRole("form", { name: "Message to demo#12" })).toBeTruthy();
  });

  it("keeps a draft typed in the panel's answer box on Conversation after going to Activity and back", async () => {
    at("/tasks/12?view=conversation", detail({ conversation: [question(1)] }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const box = await screen.findByRole("textbox", { name: /^Your message to demo#12/ });
    await typeInto(box, "pears, please");
    fireEvent.click(view("Activity"));
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(view("Conversation"));
    const again = screen.getByRole("textbox", { name: /^Your message to demo#12/ });
    expect(again).toBe(box);
    expect(fieldText(again)).toBe("pears, please");
  });

  it("has the message box with Pause and Send now above the run while the agent works, and nothing above it when nothing waits and the agent does not", async () => {
    at("/tasks/12?view=activity", bare({ state: "doing", situation: "working" }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const list = await within(section("Activity")).findByRole("list", { name: "Activity" });
    const box = screen.getByRole("form", { name: "Message to demo#12" });
    expect(before(box, list)).toBe(true);
    expect(within(box).getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Send now" })).toBeTruthy();
    expect(document.querySelector("[data-waits-line]")).toBeNull();
    cleanup();
    at("/tasks/12?view=activity", bare({ state: "done", situation: "closed" }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    await within(section("Activity")).findByRole("list", { name: "Activity" });
    expect(screen.queryByRole("form", { name: "Message to demo#12" })).toBeNull();
    const above = document.querySelector<HTMLElement>("[data-above-views]")!;
    expect(above.querySelector(":scope > :not([hidden])")).toBeNull();
  });
});

describe("a human task, the developer's own (ADR 0018)", () => {
  const human = (more: Partial<TaskDetail> = {}) =>
    bare({ type: "human", developer: true, state: "ready", situation: "notRunning", model: null, modelUsed: null, permissions: "confined", usage: "12k tokens", ...more });
  function renderHuman(task: TaskDetail) {
    const posts: { path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/types") return Response.json([...TYPES, { name: "human", icon: "🙋", handsBack: "nothing: you work it yourself", developer: true }]);
      if (init?.method !== "POST") return Response.json(PROJECTS);
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ id: task.id, project: task.project, state: task.state });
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
  const rail = () => screen.getByRole("complementary", { name: "Task rail" });
  const buttons = () => within(rail()).queryAllByRole("button").map((b) => b.textContent);

  it("in Ready offers Start and the closings, with no model, permissions, usage or box for an agent", async () => {
    const posts = renderHuman(human());
    expect(buttons()).toEqual(expect.arrayContaining(["Start", "Close as done", "Drop"]));
    expect(buttons()).not.toContain("Make ready");
    const details = screen.getByRole("region", { name: "Details" });
    for (const row of ["Model", "Permissions", "Usage"]) expect(within(details).queryByText(row)).toBeNull();
    expect(screen.queryByRole("form", { name: /^Message to/ })).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/start", body: {} }]));
  });

  it("in Doing offers Put back to Ready and the closings, and no Pause or Send now", async () => {
    const posts = renderHuman(human({ state: "doing", situation: "working" }));
    expect(buttons()).toEqual(expect.arrayContaining(["Put back to Ready", "Close as done", "Drop"]));
    expect(buttons()).not.toContain("Start");
    expect(screen.queryByRole("button", { name: /Pause|Send now/ })).toBeNull();
    expect(screen.queryByRole("form", { name: /^Message to/ })).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: "Put back to Ready" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/ready", body: {} }]));
  });

  it("in the Backlog offers Make ready; a held one says what it waits for and cannot be started", async () => {
    renderHuman(human({ state: "backlog" }));
    expect(buttons()).toContain("Make ready");
    cleanup();
    renderHuman(human({ heldBy: [{ id: 3, project: "demo", state: "doing", title: "Base" }] }));
    expect(screen.getByRole("button", { name: "Start" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Start" }).getAttribute("title")).toBe("Waits for demo#3 to be Done");
    expect(document.querySelector("[data-field=held]")?.textContent).toContain("waits for");
  });

  it("has a box for the developer's note in Backlog, Ready and Doing, posting to the notes route, and none once closed (slice E)", async () => {
    for (const [state, situation] of [["backlog", "notRunning"], ["ready", "notRunning"], ["doing", "working"]] as const) {
      const posts = renderHuman(human({ state, situation }));
      // With nothing said yet in Backlog or Ready the description shows first, as on an agent's page.
      fireEvent.click(screen.getByRole("button", { name: /^Conversation/ }));
      const box = screen.getByRole("form", { name: "Note on demo#12" });
      expect(within(box).getByText("Kept on this task, for you")).toBeTruthy();
      expect(within(box).queryByRole("button", { name: /Pause|Send now/ })).toBeNull();
      expect(within(box).getByText("Attach files")).toBeTruthy();
      await typeInto(await within(box).findByRole("textbox", { name: "Your note on demo#12" }), "Called the bank");
      fireEvent.click(within(box).getByRole("button", { name: /Add note/ }));
      await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/notes", body: { text: "Called the bank" } }]));
      cleanup();
    }
    renderHuman(human({ state: "done", situation: "closed" }));
    expect(screen.queryByRole("form", { name: /^Note on/ })).toBeNull();
  });

  it("words the developer's entries as their notes: You noted, with nothing about handing over", () => {
    renderHuman(human({ conversation: [yours(1, "Called the bank", { handedOver: false })] }));
    const card = document.querySelector("[data-message=developer]")!;
    expect(card.textContent).toContain("You");
    expect(card.textContent).toContain("noted");
    expect(card.textContent).not.toContain("wrote");
    expect(card.querySelector("[data-field=handed-over]")).toBeNull();
  });

  it("an agent's task keeps its Model, Permissions and message box, and no Start", () => {
    renderHuman(bare({ state: "ready", situation: "notRunning" }));
    const details = screen.getByRole("region", { name: "Details" });
    expect(within(details).getByText("Model")).toBeTruthy();
    expect(within(details).getByText("Permissions")).toBeTruthy();
    expect(buttons()).not.toContain("Start");
    expect(document.querySelector("[data-box]")).not.toBeNull();
  });

  // Slice G, criterion 4: the hand-over, type and model in one form, from the Backlog, Ready and Doing.
  it("hands the task to an agent from the Type row's ✎ in Backlog, Ready and Doing, with the agents' types and a model", async () => {
    for (const [state, situation] of [["backlog", "notRunning"], ["ready", "notRunning"], ["doing", "working"]] as const) {
      const posts = renderHuman(human({ state, situation }));
      const details = section("Details");
      expect(within(details).queryByRole("button", { name: "Change the type" })).toBeNull();
      fireEvent.click(within(details).getByRole("button", { name: "Hand to an agent…" }));
      const form = screen.getByRole("form", { name: "Hand demo#12 to an agent" });
      const select = within(form).getByRole("combobox", { name: "Type" }) as HTMLSelectElement;
      await waitFor(() => expect([...select.options].map((o) => o.value)).toEqual(["builder", "fixer"]));
      fireEvent.change(select, { target: { value: "fixer" } });
      fireEvent.change(within(form).getByRole("textbox", { name: "Model" }), { target: { value: " haiku " } });
      fireEvent.click(within(form).getByRole("button", { name: "Hand over" }));
      await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { type: "fixer", model: "haiku" } }]));
      cleanup();
    }
    // An empty model is the default; closed, nothing is offered.
    const posts = renderHuman(human());
    fireEvent.click(within(section("Details")).getByRole("button", { name: "Hand to an agent…" }));
    const form = screen.getByRole("form", { name: "Hand demo#12 to an agent" });
    await waitFor(() => expect((within(form).getByRole("combobox", { name: "Type" }) as HTMLSelectElement).options.length).toBe(2));
    fireEvent.click(within(form).getByRole("button", { name: "Hand over" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { type: "builder", model: null } }]));
    cleanup();
    renderHuman(human({ state: "done", situation: "closed" }));
    expect(within(section("Details")).queryByRole("button", { name: "Hand to an agent…" })).toBeNull();
  });

  // Slice G, criterion 4: an agent's task never started is made the developer's, its model cleared.
  it("offers Make it mine on an agent's task never started, sending the developer's type with no model, and not once started", async () => {
    const posts = renderHuman(bare({ state: "ready", situation: "notRunning", model: "opus", dirChangeable: true }));
    const mine = within(rail()).getByRole("button", { name: "Make it mine" });
    await waitFor(() => expect(mine.hasAttribute("disabled")).toBe(false));
    fireEvent.click(mine);
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { type: "human", model: null } }]));
    cleanup();
    renderHuman(bare({ state: "ready", situation: "notRunning", dirChangeable: false }));
    expect(buttons()).not.toContain("Make it mine");
    cleanup();
    renderHuman(human({ dirChangeable: true }));
    expect(buttons()).not.toContain("Make it mine");
  });
});

describe("the rail's actions and the details' edits", () => {
  /** The task, its POSTs recorded and answered with `answer`. */
  function renderWithPosts(task: TaskDetail, answer: () => Response = () => Response.json({ id: task.id, project: task.project, state: task.state })) {
    const posts: { path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/types") return Response.json(TYPES);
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
  const rail = () => screen.getByRole("complementary", { name: "Task rail" });

  describe("Escape and the focus (task 332)", () => {
    const esc = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    it.each([
      ["Close as done", "Confirm close as done"],
      ["Drop", "Confirm drop"],
    ])("closes %s's confirmation on Escape and on Cancel, the focus back on its button", (label, group) => {
      renderWithPosts(bare({ state: "backlog" }));
      const opener = within(rail()).getByRole("button", { name: label });
      fireEvent.click(opener);
      expect(screen.getByRole("group", { name: group })).toBeTruthy();
      esc();
      expect(screen.queryByRole("group", { name: group })).toBeNull();
      expect(document.activeElement).toBe(opener);
      fireEvent.click(opener);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("group", { name: group })).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    it("closes Reopen's confirmation on Escape and on Cancel, the focus back on Reopen", () => {
      renderWithPosts(bare({ state: "done" }));
      const opener = within(rail()).getByRole("button", { name: "Reopen" });
      fireEvent.click(opener);
      esc();
      expect(screen.queryByRole("group", { name: "Confirm reopen" })).toBeNull();
      expect(document.activeElement).toBe(opener);
      fireEvent.click(opener);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("group", { name: "Confirm reopen" })).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    it.each([
      ["Change the model", "Model"],
      ["Change the title", "Title"],
    ])("closes the form of %s on Escape and on Cancel, the focus back on the ✎", (opener, box) => {
      renderWithPosts(bare({ state: "backlog", givenTitle: "Fruit" }));
      for (const close of [() => esc(), () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))]) {
        fireEvent.click(screen.getByRole("button", { name: opener }));
        expect(screen.getByRole("textbox", { name: box })).toBeTruthy();
        close();
        expect(screen.queryByRole("textbox", { name: box })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole("button", { name: opener }));
      }
    });

    it("closes the directory form on Escape and on Cancel, the focus back on the ✎", () => {
      renderWithPosts(bare({ state: "backlog", dir: "/x", dirChangeable: true }));
      for (const close of [() => esc(), () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))]) {
        fireEvent.click(screen.getByRole("button", { name: "Change the directory" }));
        close();
        expect(screen.queryByRole("textbox", { name: "Directory" })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change the directory" }));
      }
    });
  });


  describe("approving a pull request (ADR 0009)", () => {
    const prs = () => section("Pull requests");

    it("puts a hand-back's open pull request in its box: Approve PR #8 approves it and sends nothing to the task", async () => {
      const posts = renderWithPosts(
        detail({ pullRequests: [pr(8, "open")], conversation: [question(3, { label: "12-2", askKind: "handback", text: "Look.", createdAt: ago(5) })] }),
      );
      const box = screen.getByRole("form", { name: "Message to demo#12" });
      expect(box.querySelector("[data-field=approvals] [data-pr='8']")).not.toBeNull();
      expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Approve", "Close task", "Approve PR #8"]);
      // The "Approved." answer is not offered beside it; Approve PR is the primary.
      expect(within(box).getByRole("button", { name: "Approve PR #8" }).classList.contains("btn-primary")).toBe(true);
      fireEvent.click(within(box).getByRole("button", { name: "Approve PR #8" }));
      await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/approve", body: { pr: 8 } }]));
    });


    it("offers Approve on an open pull request with the short hash of the head, and sends it", async () => {
      const posts = renderWithPosts(detail());
      const rows = within(prs()).getAllByRole("listitem");
      expect(rows.map((li) => [...li.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")))).toEqual([
        [],
        ["Approve acme/fruit#8 at abc1234"],
        [],
      ]);
      const approve = within(prs()).getByRole("button", { name: "Approve acme/fruit#8 at abc1234" });
      expect(approve.textContent).toBe("Approve");
      expect(approve.className).toContain("approve-toggle");
      expect(approve.className).not.toContain("is-approved");
      expect(document.querySelector("[data-field=approved]")).toBeNull();
      expect(document.querySelector("[data-field=withdraws]")).toBeNull();
      fireEvent.click(approve);
      await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/approve", body: { pr: 8 } }]));
    });

    it("offers no Approve while the agent works, before a head is known, or on a closed task", () => {
      for (const more of [
        { state: "doing" as const, situation: "working" as const },
        { pullRequests: [pr(8, "open", { head: null })] },
        { state: "done" as const, situation: "closed" as const },
      ]) {
        renderWithPosts(detail(more));
        expect(within(prs()).queryByRole("button", { name: /^Approve / })).toBeNull();
        cleanup();
      }
    });

    it("shows an approved pull request with its commit and the green Approved pill, the task as Approved, and that a message withdraws it", () => {
      renderWithPosts(
        detail({ approved: true, pullRequests: [pr(8, "open", { approvedHead: HEAD, approvedAt: ago(2) })] }),
      );
      expect(prs().querySelector("p")?.textContent).toBe("Open, approved at abc1234");
      expect(prs().querySelector("[data-field=pr-approved]")?.textContent).toBe("approved at abc1234");
      expect(within(prs()).queryByRole("button", { name: /^Approve / })).toBeNull();
      const pill = within(prs()).getByRole("button", { name: "Approved, withdraw approval of acme/fruit#8" });
      expect(pill.className).toContain("approve-toggle");
      expect(pill.className).toContain("is-approved");
      expect(pill.textContent).toBe("ApprovedWithdraw");
      // Its hover text does not say a press withdraws: it asks first.
      expect(pill.title).toBe(`You approved commit ${HEAD}. Withdrawing it asks you first.`);
      expect(document.querySelector("header [data-field=approved]")?.textContent).toBe("✓ Approved");
      expect(document.querySelector("[data-waiting]")?.textContent).toBe("Approved: waits to merge, not for you");
      expect(document.querySelector("[data-field=withdraws]")?.textContent).toBe(
        "Sending withdraws your approval of acme/fruit#8: the agent may push.",
      );
    });

    describe("withdrawing asks first", () => {
      const approved = () => detail({ approved: true, pullRequests: [pr(8, "open", { approvedHead: HEAD, approvedAt: ago(2) })] });
      const pill = () => within(prs()).getByRole("button", { name: "Approved, withdraw approval of acme/fruit#8" });
      const confirmation = () => within(prs()).queryByRole("group", { name: "Confirm withdraw approval of acme/fruit#8" });

      it("opens a confirmation under the row with a press on the pill, asking nothing of the daemon, and withdraws only with Yes, withdraw", async () => {
        const posts = renderWithPosts(approved());
        expect(confirmation()).toBeNull();
        expect(pill().getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(pill());
        const box = confirmation()!;
        expect(pill().getAttribute("aria-expanded")).toBe("true");
        expect(box.querySelector("p")?.textContent).toBe(
          "Withdraw your approval of acme/fruit#8? The task comes back to you, and its agent may push again.",
        );
        expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Yes, withdraw", "Keep it"]);
        expect(posts).toEqual([]);
        fireEvent.click(within(box).getByRole("button", { name: "Yes, withdraw" }));
        await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/unapprove", body: { pr: 8 } }]));
      });

      it("gives the focus to Keep it, which closes the confirmation, withdraws nothing, and gives the focus back to the pill", () => {
        const posts = renderWithPosts(approved());
        fireEvent.click(pill());
        const keep = within(confirmation()!).getByRole("button", { name: "Keep it" });
        expect(document.activeElement).toBe(keep);
        fireEvent.click(keep);
        expect(confirmation()).toBeNull();
        expect(document.activeElement).toBe(pill());
        expect(posts).toEqual([]);
      });

      it("is closed by Escape, from Keep it or from the pill, withdrawing nothing and leaving the focus on the pill", () => {
        const posts = renderWithPosts(approved());
        fireEvent.click(pill());
        fireEvent.keyDown(within(confirmation()!).getByRole("button", { name: "Keep it" }), { key: "Escape" });
        expect(confirmation()).toBeNull();
        expect(document.activeElement).toBe(pill());
        fireEvent.click(pill());
        pill().focus();
        fireEvent.keyDown(pill(), { key: "Escape" });
        expect(confirmation()).toBeNull();
        expect(document.activeElement).toBe(pill());
        expect(posts).toEqual([]);
      });

      it("is closed by a second press on the pill, and shows a refusal under the list as the daemon said it", async () => {
        renderWithPosts(approved(), () => Response.json({ error: "Task 12 is already closed (done)." }, { status: 409 }));
        fireEvent.click(pill());
        fireEvent.click(pill());
        expect(confirmation()).toBeNull();
        fireEvent.click(pill());
        fireEvent.click(within(confirmation()!).getByRole("button", { name: "Yes, withdraw" }));
        const alert = await within(prs()).findByRole("alert");
        expect(alert.textContent).toBe("Task 12 is already closed (done).");
        expect(alert.closest("ul")).toBeNull();
      });
    });

    it("says where each approved pull request is in its merge queue, and nothing of one not approved", () => {
      renderWithPosts(
        detail({
          approved: false, withLead: null, leadWaiting: false, lead: null, slices: [],
          pullRequests: [
            pr(8, "open", { approvedHead: HEAD, approvedAt: ago(2), queue: { place: 2, wait: null, words: "2nd to merge" } }),
            pr(9, "open"),
          ],
        }),
      );
      const items = prs().querySelectorAll("[data-pr]");
      expect([...items].map((li) => li.querySelector("[data-field=pr-queue]")?.textContent ?? null)).toEqual(["2nd to merge", null]);
      expect([...items].map((li) => li.querySelector("p")?.textContent)).toEqual(["Open, approved at abc1234, 2nd to merge", "Open, head abc1234"]);
    });

    it("shows a refusal as the daemon said it", async () => {
      renderWithPosts(detail(), () => Response.json({ error: "An agent is working on demo#12." }, { status: 409 }));
      fireEvent.click(within(prs()).getByRole("button", { name: /^Approve / }));
      expect((await within(prs()).findByRole("alert")).textContent).toBe("An agent is working on demo#12.");
    });

    it("shows why an approval was dismissed above the open hand-back, and above a paused task's box", () => {
      renderWithPosts(detail({ dismissal: "the head of acme/fruit#8 moved" }));
      const callout = document.querySelector("[data-callout=attention]")!;
      const reason = callout.querySelector("[data-field=dismissal]")!;
      expect(reason.textContent).toBe("Approval dismissed: the head of acme/fruit#8 moved");
      // First of the hand-back, above what it says.
      expect(callout.getAttribute("data-message")).toBe("question");
      expect(callout.querySelector("[data-field=question]")!.firstElementChild).toBe(reason);
      expect(document.querySelector("[data-waiting]")?.textContent).toBe("Waiting for you");
      cleanup();
      renderWithPosts(detail({ situation: "paused", conversation: [line(1, "Paused by you", ago(3))], dismissal: "closed" }));
      expect(document.querySelector("[data-callout=paused] [data-field=dismissal]")?.textContent).toBe("Approval dismissed: closed");
    });

    it("keeps the line breaks of a dismissal holding a diff, in the callout and in the conversation (task 104)", () => {
      const reason = "the resolution of acme/fruit#8 changes 1 file outside the conflict: g.txt\nCompared with git's own merge:\n+one\n-two";
      renderWithPosts(detail({ dismissal: reason, conversation: [...detail().conversation, line(99, `Approval dismissed: ${reason}`, ago(3))] }));
      const callout = document.querySelector("[data-field=dismissal]")!;
      expect(callout.textContent).toBe(`Approval dismissed: ${reason}`);
      expect(callout.className).toContain("whitespace-pre-wrap");
      const system = document.querySelector("[data-message=system] span.whitespace-pre-wrap")!;
      expect(system.textContent).toBe(`Approval dismissed: ${reason}`);
      expect(system.className).toContain("whitespace-pre-wrap");
    });
  });

  it("puts Make ready first in the rail under its heading, then Close as done and Drop; Move and Change model are not buttons", async () => {
    renderWithPosts(bare({ state: "backlog" }));
    await screen.findByRole("button", { name: "Change the project" });
    const buttons = [...rail().querySelectorAll("button")].filter((b) => b.closest("header") === null).map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(buttons.slice(0, 3)).toEqual(["Make ready", "Close as done", "Drop"]);
    expect(screen.queryByRole("button", { name: "Move to project…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change model…" })).toBeNull();
  });

  it("shows the model the settings choose, and where it comes from, when the task has none of its own", () => {
    renderTask(bare({ modelUsed: "opus", modelFrom: "project demo" }));
    const dd = [...section("Details").querySelectorAll("dt")].find((dt) => dt.textContent === "Model")!.nextElementSibling!;
    expect(dd.textContent).toContain("opus (project demo)");
  });

  it("changes the model with the ✎ beside it, starting from the current one; emptied, back to the default", async () => {
    const posts = renderWithPosts(bare({ state: "attention", model: "sonnet" }));
    fireEvent.click(screen.getByRole("button", { name: "Change the model" }));
    const field = within(section("Details")).getByRole("textbox", { name: "Model" }) as HTMLInputElement;
    expect(field.value).toBe("sonnet");
    expect(screen.getByText("Used from the next run. Empty: the default model.")).toBeTruthy();
    fireEvent.change(field, { target: { value: " opus " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { model: "opus" } }]));
    fireEvent.click(await screen.findByRole("button", { name: "Change the model" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Model" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts.map((p) => p.body)).toEqual([{ model: "opus" }, { model: null }]));
  });

  it("says, for a task an agent works on, that the model changes from the next run; a closed task has no ✎ for it", () => {
    renderWithPosts(bare({ state: "doing" }));
    fireEvent.click(screen.getByRole("button", { name: "Change the model" }));
    expect(screen.getByText("The agent at work keeps its model; the new one applies from the next run.")).toBeTruthy();
    cleanup();
    renderWithPosts(bare({ state: "done" }));
    expect(screen.queryByRole("button", { name: "Change the model" })).toBeNull();
  });

  it("names the priority always, Medium too, and changes it in two clicks while the task is open, saved at once", async () => {
    const posts = renderWithPosts(bare({ state: "attention", priority: "medium" }));
    const dd = () => [...section("Details").querySelectorAll("dt")].find((dt) => dt.textContent === "Priority")!.nextElementSibling!;
    expect(dd().textContent).toContain("Medium");
    const value = screen.getByRole("button", { name: "Change the priority" });
    fireEvent.click(value);
    const list = within(section("Details")).getByRole("listbox", { name: "Priority" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["Highest", "High", "Medium", "Low", "Lowest"]);
    // It opens on the current choice.
    expect(document.activeElement?.textContent).toBe("Medium");
    expect(within(list).getByRole("option", { name: "Medium" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(list).getByRole("option", { name: "Low" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { priority: "low" } }]));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("works the priority's list from the keyboard: arrows, Home and End move, Enter picks, Escape and Tab close unsaved, focus back on the value", async () => {
    const posts = renderWithPosts(bare({ state: "attention", priority: "medium" }));
    const value = screen.getByRole("button", { name: "Change the priority" });
    const focused = () => document.activeElement?.textContent;
    const key = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    for (const close of ["Escape", "Tab"]) {
      fireEvent.click(value);
      expect(value.getAttribute("aria-expanded")).toBe("true");
      key("ArrowDown");
      expect(focused()).toBe("Low");
      key(close);
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(document.activeElement).toBe(value);
    }
    fireEvent.click(value);
    key("End");
    expect(focused()).toBe("Lowest");
    key("ArrowDown");
    expect(focused()).toBe("Lowest");
    key("Home");
    expect(focused()).toBe("Highest");
    key("ArrowUp");
    expect(focused()).toBe("Highest");
    key("ArrowDown");
    expect(focused()).toBe("High");
    key("Enter");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(value);
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { priority: "high" } }]));
    // Space picks too; picking the current choice sends nothing.
    fireEvent.click(value);
    key(" ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(posts).toHaveLength(1);
  });

  it("closes the priority's list on a click outside, unsaved", () => {
    const posts = renderWithPosts(bare({ state: "attention", priority: "medium" }));
    fireEvent.click(screen.getByRole("button", { name: "Change the priority" }));
    expect(screen.getByRole("listbox", { name: "Priority" })).toBeTruthy();
    fireEvent.mouseDown(section("Conversation"));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("has no list for the priority of a closed task, and one in the Backlog and while doing", () => {
    for (const state of ["done", "dropped"] as const) {
      renderWithPosts(bare({ state }));
      expect(screen.queryByRole("button", { name: "Change the priority" })).toBeNull();
      cleanup();
    }
    for (const state of ["backlog", "doing", "failed"] as const) {
      renderWithPosts(bare({ state }));
      expect(screen.getByRole("button", { name: "Change the priority" })).toBeTruthy();
      cleanup();
    }
  });

  it("changes the type of a Backlog task in two clicks, saved at once; in any other state there is no list for it", async () => {
    const posts = renderWithPosts(bare({ state: "backlog" }));
    await waitFor(() => expect(facts().Type).toBe("👷builder"));
    fireEvent.click(screen.getByRole("button", { name: "Change the type" }));
    const list = within(section("Details")).getByRole("listbox", { name: "Type" });
    expect(within(list).getByRole("option", { name: "👷 builder" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(list).getByRole("option", { name: "🔧 fixer" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { type: "fixer" } }]));
    for (const state of ["ready", "doing", "attention", "failed", "done", "dropped"] as const) {
      cleanup();
      renderWithPosts(bare({ state }));
      expect(screen.queryByRole("button", { name: "Change the type" }), state).toBeNull();
    }
  });

  it("changes the directory with the ✎ beside it while the task may still move; otherwise there is no ✎ for it", async () => {
    const posts = renderWithPosts(bare({ state: "ready", dir: "/work/app", dirChangeable: true }));
    fireEvent.click(screen.getByRole("button", { name: "Change the directory" }));
    const field = within(section("Details")).getByRole("combobox", { name: "Directory" }) as HTMLInputElement;
    expect(field.value).toBe("/work/app");
    fireEvent.change(field, { target: { value: " ~/work/other " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { dir: "~/work/other" } }]));
    cleanup();
    renderWithPosts(bare({ state: "ready", dir: "/work/app", dirChangeable: false }));
    expect(screen.queryByRole("button", { name: "Change the directory" })).toBeNull();
  });

  it("moves the task in two clicks on Project, to one of the other active projects, saved at once", async () => {
    const posts = renderWithPosts(bare({ state: "done" }));
    fireEvent.click(await screen.findByRole("button", { name: "Change the project" }));
    const list = within(section("Details")).getByRole("listbox", { name: "Project" });
    expect(within(list).getAllByRole("option").map((o) => [o.textContent, o.getAttribute("aria-selected")])).toEqual([
      ["demo", "true"],
      ["default", "false"],
    ]);
    fireEvent.click(within(list).getByRole("option", { name: "default" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/move", body: { project: "default" } }]));
  });

  it("offers no ✎ beside Project when there is no other active project", async () => {
    vi.stubGlobal("fetch", async () => Response.json([{ name: "demo", isDefault: true, openTasks: 1 }]));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Task task={bare({ state: "backlog" })} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 20)); // the projects have been read
    expect(screen.queryByRole("button", { name: "Change the project" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change the model" })).toBeTruthy();
  });

  it("shows a refusal of a pick under the details, the value unchanged", async () => {
    renderWithPosts(bare({ state: "backlog" }), () => Response.json({ error: "Project default is archived." }, { status: 409 }));
    fireEvent.click(await screen.findByRole("button", { name: "Change the project" }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "Project" })).getByRole("option", { name: "default" }));
    const alert = await within(section("Details")).findByRole("alert");
    expect(alert.textContent).toBe("Project default is archived.");
    expect(facts().Project).toBe("demo");
  });

  it("shows a refusal of a typed edit beside it, keeping the form open", async () => {
    renderWithPosts(bare({ state: "backlog" }), () => Response.json({ error: "No such model." }, { status: 400 }));
    fireEvent.click(screen.getByRole("button", { name: "Change the model" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Model" }), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const alert = await within(section("Details")).findByRole("alert");
    expect(alert.textContent).toBe("No such model.");
    expect(screen.getByRole("textbox", { name: "Model" })).toBeTruthy();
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
    const box = await screen.findByRole("textbox", { name: "Description" });
    expect(fieldText(box)).toBe("Old text");
    expect(screen.queryByText(/keeps the description it started with/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts).toEqual([]);
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    await clearField(await screen.findByRole("textbox", { name: "Description" }));
    await typeInto(screen.getByRole("textbox", { name: "Description" }), "New text");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { description: "New text" } }]));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
  });

  it("changes the title from the one given, at any time while the task is open, and removes it when emptied", async () => {
    const posts = renderEditable(bare({ state: "doing", title: "Fruit", givenTitle: "Fruit" }));
    fireEvent.click(screen.getByRole("button", { name: "Change the title" }));
    const box = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    expect(box.value).toBe("Fruit");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Change the title" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "  Vegetables " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/12/edit", body: { title: "Vegetables" } }]));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Change the title" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts[1]).toEqual({ path: "/api/tasks/12/edit", body: { title: null } }));
  });

  it("starts the title box empty for a task named by its description, shows a refusal as said, and offers nothing on a closed task", async () => {
    renderEditable(bare({ state: "backlog", title: "Fruit", givenTitle: null }), () =>
      Response.json({ error: "The title has 81 characters. A task's title is one line of at most 80 characters." }, { status: 400 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Change the title" }));
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "x".repeat(81) } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The title has 81 characters. A task's title is one line of at most 80 characters.");
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("x".repeat(81));
    cleanup();
    renderEditable(bare({ state: "done" }));
    expect(screen.queryByRole("button", { name: "Change the title" })).toBeNull();
  });

  it("shows a refusal and keeps what was typed", async () => {
    renderEditable(bare({ state: "doing" }), () =>
      Response.json({ error: "A task description is required" }, { status: 400 }),
    );
    showDescription();
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    expect(screen.getByText("Its agent has started and keeps the description it started with.")).toBeTruthy();
    await clearField(await screen.findByRole("textbox", { name: "Description" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("A task description is required");
    expect(fieldText(screen.getByRole("textbox", { name: "Description" }))).toBe("");
  });

  it("is not offered for a closed task", () => {
    renderEditable(bare({ state: "done" }));
    showDescription();
    expect(section("Description").querySelector("[data-field=description]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
  });
});

/** Renders the application's routes at `address`, the API answered by `answer`. */
function renderAt(address: string, answer: (url: URL) => unknown) {
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, "http://127.0.0.1");
    if (url.pathname === "/api/projects") return Response.json(PROJECTS);
    if (url.pathname === "/api/types") return Response.json([{ name: "builder", icon: "👷", handsBack: "a pull request" }]);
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
    expect(view.requests().filter((p) => p !== "/api/projects" && p !== "/api/types" && p !== "/api/settings")).toEqual(["/api/tasks/12"]);
  });

  it("puts the type's emoji before its name in the details", async () => {
    renderAt("/tasks/12", () => detail({ type: "builder" }));
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    await waitFor(() => expect(document.querySelector("[aria-label=Details] [data-field=type]")?.textContent).toBe("👷builder"));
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

  it("follows the task: a hand-over, a note, a pause and a resume show when the daemon says something changed, and what is typed stays", async () => {
    let current = bare({ state: "doing", situation: "working", conversation: [yours(1, "skip it", { handedOver: false })] });
    const view = renderAt("/tasks/12", () => current);
    expect(await screen.findByText("not handed over yet")).toBeTruthy();
    await typeInto(await screen.findByRole("textbox", { name: "Your message to demo#12" }), "half a sent");

    current = bare({ state: "doing", situation: "working", conversation: [yours(1, "skip it", { handedOverAt: ago(0) }), note(2, "Skipping it.", ago(0))] });
    void view.client.invalidateQueries(); // what the "changed" event does (events.test.tsx)
    expect(await screen.findByText("Skipping it.")).toBeTruthy();
    expect(screen.getByText(/^handed over at/)).toBeTruthy();

    current = { ...current, state: "attention", situation: "paused", conversation: [...current.conversation, line(3, "Paused by you", ago(0))] };
    void view.client.invalidateQueries();
    expect(await screen.findByText("Resumes the paused agent")).toBeTruthy();
    expect(document.querySelector("[data-callout=paused]")?.textContent).toContain("Paused by you");
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Attention · paused");
    // The box moved to the callout, and what was typed came with it.
    expect(fieldText(await screen.findByRole("textbox", { name: "Your message to demo#12" }))).toBe("half a sent");

    current = { ...current, state: "ready", situation: "notRunning", conversation: [...current.conversation, yours(4, "go on", { handedOver: false })] };
    void view.client.invalidateQueries();
    expect(await screen.findByText("Kept until the agent next runs")).toBeTruthy();
    expect(fieldText(await screen.findByRole("textbox", { name: "Your message to demo#12" }))).toBe("half a sent");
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
    // An X icon named "Close", no longer the character ✕.
    const close = box.getByRole("button", { name: "Close" });
    expect(close.textContent).toBe("");
    expect(close.querySelector("svg")).not.toBeNull();
    expect(box.getByRole("link", { name: "Edit" }).querySelector("svg")).not.toBeNull();
  });

  it("closes the viewer with its X, Escape or a click outside, back to the address it came from", async () => {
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
    const waiting = document.querySelector<HTMLElement>("[data-box]")!;
    await typeInto(await within(waiting).findByRole("textbox"), "Looks good");
    fireEvent.click(within(waiting).getByRole("link", { name: "Plan" }));
    await waitFor(() => expect(viewer().open).toBe(true));
    fireEvent(viewer(), new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(viewer().open).toBe(false));
    expect(fieldText(within(document.querySelector<HTMLElement>("[data-box]")!).getByRole("textbox"))).toBe("Looks good");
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
      { id: 12, project: "demo", state: "attention", title: "Fruit", folder: "fruit", model: null, modelUsed: null, modelFrom: null, priority: "medium", stateSince: ago(5), triage: false, type: "builder", developer: false, waitedForBy: [], filedBy: null, seen: 0, heldBy: [], dirChangeable: false, dropLanes: [], approved: false, withLead: null, leadWaiting: false, lead: null, slicesDone: null, mergeQueue: null, mergePlace: null, permissions: "confined" },
    ];
    const view = renderAt("/?project=demo&closed=1", (url) =>
      url.pathname === "/api/projects"
        ? [{ name: "demo", isDefault: false, openTasks: 1 }]
        : url.pathname === "/api/tasks"
          ? cards
          : url.pathname === "/api/asks"
            ? []
            : detail(),
    );
    fireEvent.click(await screen.findByRole("link", { name: "Fruit" }));
    expect(await screen.findByRole("heading", { level: 1, name: "demo#12" })).toBeTruthy();
    expect(view.address()).toBe("/tasks/12?project=demo&closed=1");

    // The breadcrumb's Board goes back with the Board's choices; there is no other way back on a task's page.
    expect(screen.queryByRole("link", { name: /Back to the board/ })).toBeNull();
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs.textContent).toBe("Boarddemodemo#12");
    expect(within(crumbs).getByRole("link", { name: "demo" }).getAttribute("href")).toBe("/?project=demo&closed=1");
    fireEvent.click(within(crumbs).getByRole("link", { name: "Board" }));
    await waitFor(() => expect(view.address()).toBe("/?project=demo&closed=1"));
    // The Board is back on the project picked (named in its heading, as the sidebar highlights it from the address).
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("demo"));
    expect((screen.getByRole("checkbox", { name: "Show closed" }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("the window after sending (task 453)", () => {
  /** The cards `scrollIntoView` was called on, by their entry's id, and how. */
  const scrolls = () => {
    const calls: { entry: string | null; options: unknown }[] = [];
    Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
      calls.push({ entry: this.getAttribute("data-entry"), options });
    };
    return calls;
  };
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  /** A task waiting on a question; once the answer is posted, the task read again holds it, answered. */
  const answering = () => {
    let answered = false;
    const waiting = detail({ pullRequests: [] });
    const after = detail({
      pullRequests: [],
      state: "doing",
      situation: "working",
      conversation: [
        ...waiting.conversation.slice(0, 2),
        question(3, { label: "12-2", askKind: "handback", text: "Done. See the *pull request*.", createdAt: ago(5), status: "answered" }),
        yours(4, "Rename the file", { createdAt: ago(0), answers: "12-2", handedOver: false }),
      ],
    });
    return (url: URL) => {
      if (url.pathname === "/api/tasks/12/messages") {
        answered = true;
        return { id: 12 };
      }
      return answered ? after : waiting;
    };
  };

  it("brings the top of the answer just sent into view, once the conversation shows it", async () => {
    const calls = scrolls();
    renderAt("/tasks/12", answering());
    const box = await screen.findByRole("textbox", { name: "Your message to demo#12" });
    await typeInto(box, "Rename the file");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.map((c) => c.entry)).toEqual(["4"]));
    expect(calls[0]!.options).toEqual({ behavior: "smooth", block: "start" });
    // Newest first: the answer is the first card, the agent's question right under it.
    const cards = [...document.querySelectorAll("ol[aria-label=Messages] > li")].map((li) => li.getAttribute("data-entry"));
    expect(cards.slice(0, 2)).toEqual(["4", "3"]);
    // Read again later, the page does not move by itself.
    await act(async () => {});
    expect(calls).toHaveLength(1);
  });

  it("does not move the window when the box is used from the Activity view, where the conversation is hidden", async () => {
    const calls = scrolls();
    renderAt("/tasks/12?view=activity", (url) => {
      if (url.pathname === "/api/tasks/12/activity") return { blocks: [], position: 0, more: false };
      if (url.pathname === "/api/tasks/12/messages") return { id: 12 };
      return bare({ state: "doing", situation: "working", conversation: [] });
    });
    const box = await screen.findByRole("textbox", { name: "Your message to demo#12" });
    await typeInto(box, "Rename the file");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(fieldText(box)).toBe(""));
    await act(async () => {});
    expect(calls).toEqual([]);
  });

  it("does not move the window for a message that arrives without being sent from the box", async () => {
    const calls = scrolls();
    let current = bare({ state: "doing", situation: "working", conversation: [] });
    const view = renderAt("/tasks/12", () => current);
    await screen.findByRole("textbox", { name: "Your message to demo#12" });
    current = bare({ state: "doing", situation: "working", conversation: [yours(1, "from the terminal", { handedOver: false })] });
    void view.client.invalidateQueries();
    expect(await screen.findByText("from the terminal")).toBeTruthy();
    expect(calls).toEqual([]);
  });
});
