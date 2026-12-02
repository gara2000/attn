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
/** The callouts shown, by kind. */
const callouts = () => [...document.querySelectorAll("[data-callout]")].map((c) => c.getAttribute("data-callout"));
/** Whether `a` comes before `b` in the page. */
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const answered = (n: number) => ({
  label: `12-${n}`,
  kind: "question" as const,
  decisions: [],
  question: `# Question ${n}\n\nMore about it.`,
  createdAt: ago(100 - n * 10),
  answer: `Answer ${n}`,
  answeredAt: ago(95 - n * 10),
});
/** The facts shown, by name. */
const facts = () =>
  Object.fromEntries([...document.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));

describe("Task", () => {
  const STATES = ["backlog", "ready", "doing", "attention", "failed", "done", "dropped"] as const;
  const TONE = { backlog: "slate", ready: "sky", doing: "indigo", attention: "amber", failed: "red", done: "emerald", dropped: "slate" };

  it("shows a bar and a pill of the state's colour, with its name, for each of the seven states", () => {
    for (const state of STATES) {
      renderTask(bare({ state }));
      const bar = document.querySelector(`[data-state-bar="${state}"]`)!;
      const pill = document.querySelector("[data-field='state']")!;
      expect(bar.className).toContain(`bg-${TONE[state]}-`);
      expect(pill.className).toContain(`bg-${TONE[state]}-`);
      expect(pill.textContent).toBe(state[0]!.toUpperCase() + state.slice(1));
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
    renderTask(bare({ paused: { line: "Paused by you", since: ago(2) } }));
    expect(document.querySelector("[data-field='state']")!.textContent).toContain("paused");
  });

  it("shows a paused task's line and the box that resumes it under the heading, in amber, even when its agent never asked", () => {
    renderTask(bare({ paused: { line: "Paused by you", since: ago(2) } }));
    const part = document.querySelector<HTMLElement>("[data-callout=paused]")!;
    expect(part.className).toContain("bg-amber-50");
    expect(callouts()).toEqual(["paused"]);
    expect(part.querySelector("time")?.textContent).toBe("2 min ago");
    expect(within(part).getByText("Paused by you")).toBeTruthy();
    expect(within(section("Conversation")).getByText("The agent has not asked anything yet.")).toBeTruthy();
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

  it("leaves out the details not recorded", () => {
    renderTask(bare());
    expect(section("Details").querySelector("details")).toBeNull();
    expect([...section("Details").querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["Project", "Created"]);
  });

  it("gives the failure reason in full in a red block under the heading, above the description, and not in the rail", () => {
    const reason = "exited without asking\nand a second line of the reason";
    renderTask(bare({ state: "failed", failureReason: reason }));
    expect(document.querySelector("[data-field=state]")?.textContent).toBe("Failed");
    const block = document.querySelector<HTMLElement>("[data-callout=failed]")!;
    expect(block.querySelector("[data-field=failed]")?.textContent).toBe(`Failed: ${reason}`);
    expect(block.className).toContain("bg-red-50");
    expect(before(document.querySelector("header")!, block)).toBe(true);
    expect(before(block, section("Description"))).toBe(true);
    expect(screen.getByRole("complementary", { name: "Task rail" }).textContent).not.toContain("exited without asking");
    expect(callouts()).toEqual(["failed"]);
  });

  it("says which tasks a held task waits for, each a link with its state, under the heading, in sky", () => {
    renderTask(
      bare({
        state: "ready",
        heldBy: [
          { id: 3, project: "demo", state: "doing", title: "Three" },
          { id: 4, project: "demo", state: "backlog", title: "Four" },
        ],
      }),
    );
    const block = document.querySelector<HTMLElement>("[data-callout=held]")!;
    expect(block.textContent).toBe("Held: waits for demo#3 Doing, demo#4 Backlog");
    expect(within(block).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/tasks/3", "/tasks/4"]);
    expect(block.className).toContain("bg-sky-50");
    expect(block.hasAttribute("data-dropped")).toBe(false);
  });

  it("calls out a dropped task a held one waits for", () => {
    renderTask(bare({ state: "ready", heldBy: [{ id: 3, project: "demo", state: "dropped", title: "Three" }] }));
    const block = document.querySelector<HTMLElement>("[data-callout=held]")!;
    expect(block.hasAttribute("data-dropped")).toBe(true);
    expect(block.querySelector("[data-field=held]")?.textContent).toBe("⚠ Held: waits for demo#3 Dropped");
    expect(block.textContent).toContain("will not start");
  });

  it("shows no callout when there is nothing to say: Doing, Backlog, Ready not held, Done, Dropped", () => {
    for (const state of ["doing", "backlog", "ready", "done", "dropped"] as const) {
      renderTask(detail({ state, asks: [answered(1)] }));
      expect(callouts(), state).toEqual([]);
      cleanup();
    }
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

  it("lifts the open ask and its box to the top, under the heading and above the description, and shows it once", () => {
    renderTask(detail());
    const block = document.querySelector<HTMLElement>("[data-callout=attention]")!;
    expect(callouts()).toEqual(["attention"]);
    expect(block.getAttribute("data-ask")).toBe("12-2");
    expect(block.className).toContain("bg-amber-50");
    expect(before(document.querySelector("header")!, block)).toBe(true);
    expect(before(block, section("Description"))).toBe(true);
    expect(block.querySelector("em")?.textContent).toBe("pull request");
    expect(block.querySelector("[data-waiting]")?.textContent).toContain("Waiting for you");
    const box = within(block).getByRole("form", { name: "Answer ask 12-2" });
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Answer", "Approve", "Close task"]);
    expect(document.querySelectorAll("[data-ask='12-2']")).toHaveLength(1);
    expect(document.querySelectorAll("form[aria-label^='Answer ask']")).toHaveLength(1);
    expect(within(section("Conversation")).getAllByRole("listitem").map((li) => li.getAttribute("data-ask"))).toEqual(["12-1"]);
  });

  it("shows the latest exchange in full, the agent's on white and your answer tinted with a left edge, times relative", () => {
    renderTask(detail({ state: "doing" }));
    const asks = within(section("Conversation")).getAllByRole("listitem");
    expect(asks.map((li) => li.getAttribute("data-ask"))).toEqual(["12-2", "12-1"]);
    const [open, earlier] = asks as [HTMLElement, HTMLElement];
    // The newest is open but unanswered; the one before it is answered and older, so folded.
    expect(open.querySelector("em")?.textContent).toBe("pull request");
    expect(open.className).toContain("bg-white");
    expect(open.querySelector("time")?.textContent).toBe("5 min ago");
    expect(open.querySelector("time")?.getAttribute("title")).toBe(new Date(ago(5)).toLocaleString());
    expect(earlier.hasAttribute("data-folded")).toBe(true);
    fireEvent.click(within(earlier).getByRole("button"));
    const opened = document.querySelector<HTMLElement>("[data-ask='12-1']")!;
    expect(opened.querySelector("strong")?.textContent).toBe("pears");
    const answer = opened.querySelector<HTMLElement>("[data-answer]")!;
    expect(answer.querySelector("code")?.textContent).toBe("pears");
    expect(answer.textContent).toContain("You");
    expect(answer.className).toContain("bg-sky-50");
    expect(answer.className).toContain("border-l-4");
    expect(answer.querySelector("time")?.textContent).toBe("50 min ago");
  });

  it("folds the older answered asks to one line each, opens one on a click, and all with Expand all", () => {
    renderTask(detail({ state: "doing", asks: [1, 2, 3, 4].map(answered) }));
    const conversation = section("Conversation");
    const folded = () => [...conversation.querySelectorAll("[data-folded]")].map((li) => li.getAttribute("data-ask"));
    expect(within(conversation).getAllByRole("listitem").map((li) => li.getAttribute("data-ask"))).toEqual(["12-4", "12-3", "12-2", "12-1"]);
    expect(folded()).toEqual(["12-3", "12-2", "12-1"]);
    expect(conversation.querySelector("[data-ask='12-4'] [data-answer]")?.textContent).toContain("Answer 4");
    const line = conversation.querySelector<HTMLElement>("[data-ask='12-3']")!;
    expect(line.textContent).toBe("questionQuestion 31 h ago");
    expect(line.querySelector("[data-answer]")).toBeNull();

    fireEvent.click(within(line).getByRole("button"));
    expect(folded()).toEqual(["12-2", "12-1"]);
    expect(conversation.querySelector("[data-ask='12-3'] [data-answer]")?.textContent).toContain("Answer 3");
    fireEvent.click(within(conversation).getByRole("button", { name: "Fold" }));
    expect(folded()).toEqual(["12-3", "12-2", "12-1"]);

    fireEvent.click(within(conversation).getByRole("button", { name: "Expand all" }));
    expect(folded()).toEqual([]);
    fireEvent.click(within(conversation).getByRole("button", { name: "Collapse" }));
    expect(folded()).toEqual(["12-3", "12-2", "12-1"]);

    // The order button works as before, the latest staying open.
    fireEvent.click(within(conversation).getByRole("button", { name: "Newest first ↓" }));
    expect(within(conversation).getAllByRole("listitem").map((li) => li.getAttribute("data-ask"))).toEqual(["12-1", "12-2", "12-3", "12-4"]);
    expect(folded()).toEqual(["12-1", "12-2", "12-3"]);
  });

  it("offers nothing to answer once the task left Attention with its ask open: it says never answered", () => {
    for (const state of ["done", "dropped", "failed"] as const) {
      renderTask(detail({ state, failureReason: state === "failed" ? "gone" : null }));
      const open = document.querySelector("[data-ask='12-2']")!;
      expect(open.closest("[data-callout]"), state).toBeNull();
      expect(open.querySelector("[data-unanswered]")?.textContent, state).toBe("Never answered");
      expect(open.querySelector("[data-waiting]"), state).toBeNull();
      expect(document.querySelector("form[aria-label^='Answer ask'], textarea"), state).toBeNull();
      cleanup();
    }
  });

  it("labels each ask with its kind", () => {
    renderTask(detail({ state: "done" }));
    expect([...document.querySelectorAll("[data-ask] [data-field=ask-kind]")].map((b) => b.textContent)).toEqual([
      "handback", // newest first
      "question",
    ]);
  });

  it("reverses the conversation with its button, and back again", () => {
    renderTask(detail({ state: "done" }));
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
    renderTask(detail({ state: "done", notes }));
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

  it("lists the docs newest first, each with who wrote last and when, opening rendered on the same page", () => {
    renderTask(detail());
    const docs = within(section("Docs")).getAllByRole("listitem").filter((li) => li.hasAttribute("data-doc"));
    expect(docs.map((li) => li.querySelector("summary span")?.textContent)).toEqual(["Notes", "Plan"]);
    expect(docs[0]!.querySelector("summary")?.textContent).toContain("you · 20 min ago");
    const plan = docs[1]!.querySelector("details")!;
    expect(plan.open).toBe(false);
    expect(plan.querySelector("summary")?.textContent).toContain("agent · 55 min ago");
    plan.open = true; // what a click on the title does in a browser
    expect(within(plan).getByRole("heading", { level: 2, name: "Steps" })).toBeTruthy();
    expect(within(plan).getByText("Write the file")).toBeTruthy();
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

  it("keeps an opened doc open when the task is read again", async () => {
    let current = detail();
    const view = renderAt("/tasks/12", () => current);
    await screen.findByRole("heading", { level: 1, name: "demo#12" });
    const plan = () => document.querySelector<HTMLDetailsElement>("[data-doc='4'] details")!;
    plan().open = true;
    current = detail({ docs: [{ ...detail().docs[0]!, body: "## Steps\n\n1. Changed" }] });
    void view.client.invalidateQueries();
    expect(await screen.findByText("Changed")).toBeTruthy();
    expect(plan().open).toBe(true);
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
