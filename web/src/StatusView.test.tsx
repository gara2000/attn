import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Status, StatusView, Usage, UsageToday } from "./StatusView.js";
import type { StatusResponse, UsageResponse } from "./api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const status: StatusResponse = {
  home: "/Users/me/.sameboard",
  build: "sameboard 0.1.0 (abc1234)",
  installed: "sameboard 0.1.0 (abc1234)",
  startedAt: "2026-11-27T09:30:00.000Z",
  maxAgents: 2,
  awake: { holding: true, agents: 1, mode: "agents" },
  phone: { lines: ["Nothing is set up: run sameboard phone pair."], warning: false },
  counts: [
    { state: "backlog", count: 3 },
    { state: "doing", count: 1 },
    { state: "attention", count: 2 },
  ],
};

describe("Status", () => {
  it("shows the home, the build, since when the daemon runs, and the open tasks per state", () => {
    render(<Status status={status} />);
    expect(screen.getByText("Home").nextElementSibling?.textContent).toBe("/Users/me/.sameboard");
    expect(screen.getByText("sameboard 0.1.0 (abc1234)")).toBeTruthy();
    expect(document.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-27T09:30:00.000Z");
    expect(screen.getByText(/up to 2 agents/)).toBeTruthy();
    const items = within(screen.getByRole("list", { name: "Open tasks" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Backlog3", "Doing1of 2", "Attention2"]);
    expect(items.map((li) => li.dataset.state)).toEqual(["backlog", "doing", "attention"]);
  });

  it("shows the phone's state, line by line, marked when a line warns", () => {
    const { rerender } = render(<Status status={status} />);
    let list = screen.getByRole("list", { name: "Phone" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Nothing is set up: run sameboard phone pair."]);
    expect(list.dataset.warning).toBeUndefined();
    const lines = ["Paired with the Telegram chat of Firas (@bot) since 19 Dec 2026 15:53.", "Another program reads this bot's updates (Telegram answers 409) since 19 Dec 2026 16:00: the phone's answers may not reach sameboard."];
    rerender(<Status status={{ ...status, phone: { lines, warning: true } }} />);
    list = screen.getByRole("list", { name: "Phone" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(lines);
    expect(list.dataset.warning).toBe("true");
  });

  it("the count pill is the sum of the counts", () => {
    render(<Status status={status} />);
    const heading = screen.getByRole("heading", { name: "Open tasks" });
    expect(heading.nextElementSibling?.textContent).toBe("6");
  });

  it("says whether the Mac is kept awake", () => {
    const { rerender } = render(<Status status={status} />);
    expect(screen.getByText("Kept awake, for 1 agent")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: false, agents: 0, mode: "agents" } }} />);
    expect(screen.getByText("Not kept awake (no agent is working)")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: false, agents: 0, mode: "off", unavailable: "off" } }} />);
    expect(screen.getByText(/SAMEBOARD_KEEP_AWAKE=off/)).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: true, agents: 0, mode: "adapter" } }} />);
    expect(screen.getByText("Kept awake, always on the power adapter")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: true, agents: 1, mode: "adapter", onBattery: true } }} />);
    expect(screen.getByText("Kept awake, for 1 agent (on battery, adapter falls back to agents)")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: false, agents: 0, mode: "adapter", onBattery: true } }} />);
    expect(screen.getByText("Not kept awake (on battery, adapter falls back to agents; no agent is working)")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: true, agents: 2, mode: "always" } }} />);
    expect(screen.getByText("Kept awake, always")).toBeTruthy();
  });

  it("says to restart when the installed build is not the running one, and nothing when it is", () => {
    const { rerender } = render(<Status status={status} />);
    expect(screen.queryByText("Installed")).toBeNull();
    rerender(<Status status={{ ...status, installed: "sameboard 0.2.0 (def5678)" }} />);
    expect(screen.getByText("Installed").nextElementSibling?.textContent).toBe("sameboard 0.2.0 (def5678). Run: sameboard restart");
  });

  it("says when there are no open tasks", () => {
    render(<Status status={{ ...status, maxAgents: 1, counts: [] }} />);
    expect(screen.getByText("No open tasks.")).toBeTruthy();
    expect(screen.getByText(/up to 1 agent$/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Open tasks" })).toBeNull();
  });
});

const NEVER = { used: null, resetsAt: null, seenAt: null, reset: false };
const usage: UsageResponse = [
  { key: "five_hour", name: "5-hour", used: 0.36, resetsAt: "2026-12-13T14:30:00.000Z", seenAt: "2026-12-13T12:00:00.000Z", reset: false },
  { key: "seven_day", name: "Weekly", used: 0, resetsAt: "2026-12-11T10:00:00.000Z", seenAt: "2026-12-10T12:00:00.000Z", reset: true },
  { key: "seven_day_overage_included", name: "Fable weekly", ...NEVER },
];

describe("Usage", () => {
  it("shows each limit's share used, when it resets and when it was last seen", () => {
    render(<Usage usage={usage} />);
    const items = within(screen.getByRole("table", { name: "Claude usage" })).getAllByRole("row").slice(1);
    expect(items).toHaveLength(3);
    const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);
    const shown = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    expect(cells(items[0]!)).toEqual(["5-hour", "36%", shown("2026-12-13T14:30:00.000Z"), shown("2026-12-13T12:00:00.000Z")]);
    expect(within(items[0]!).getByRole("progressbar", { name: "5-hour used" }).getAttribute("aria-valuenow")).toBe("36");
    expect([...items[0]!.querySelectorAll("time")].map((t) => t.getAttribute("datetime"))).toEqual(["2026-12-13T14:30:00.000Z", "2026-12-13T12:00:00.000Z"]);
    expect(cells(items[1]!)).toEqual(["Weekly", "0%", "Reset since last seen", shown("2026-12-10T12:00:00.000Z")]);
    expect(cells(items[2]!)).toEqual(["Fable weekly", "not seen yet", "–", "–"]);
    expect(within(items[2]!).queryByRole("progressbar")).toBeNull();
    expect(within(screen.getByRole("table", { name: "Claude usage" })).getAllByRole("columnheader").map((h) => h.getAttribute("scope"))).toEqual(["col", "col", "col", "col"]);
  });

  it("says so when no agent has reported any, and never fills the bar past its end", () => {
    const { rerender } = render(<Usage usage={usage.map((l) => ({ ...l, ...NEVER }))} />);
    expect(screen.getByText(/No agent has reported your Claude usage yet/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    rerender(<Usage usage={[{ ...usage[0]!, used: 1.04 }]} />);
    expect(screen.getByText("104%")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
  });
});

describe("UsageToday", () => {
  it("says there is no usage yet when today has none", () => {
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    render(<UsageToday totals={{ empty: false, today: { day: "2026-12-17", totals: zero, text: "≈ $0.00 at API prices · 0 out · 0 in · 0 cached" } } as never} />);
    expect(screen.getByText("Today: no usage yet")).toBeTruthy();
  });
});

describe("StatusView", () => {
  it("fetches /api/status and /api/usage and shows them", async () => {
    const totals = { empty: false, today: { day: "2026-12-17", totals: { input: 0, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 4.69 }, text: "≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached" } };
    const fetch = vi.fn(async (url: string) => Response.json(url === "/api/usage" ? usage : url === "/api/usage/totals" ? totals : url === "/api/hold" ? null : status));
    vi.stubGlobal("fetch", fetch);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatusView />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("sameboard 0.1.0 (abc1234)")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/api/status", expect.anything());
    expect(await screen.findByRole("heading", { name: "Claude usage" })).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/api/usage", expect.anything());
    expect(screen.getByText("36%")).toBeTruthy();
    expect(await screen.findByText("Today: ≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lift the hold" })).toBeNull();
  });

  it("says the hold on a limit, and its button lifts it (task 277)", async () => {
    let hold: unknown = { key: "five_hour", kind: "limit", name: "5-hour", since: "2026-12-16T01:45:10.000Z", until: "2026-12-16T05:00:00.000Z", text: "Held: 5-hour limit reached, resumes after 06:00" };
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    const totals = { empty: true, today: { day: "2026-12-17", totals: zero, text: "" } };
    const posts: string[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(url);
        hold = null;
        return Response.json(null);
      }
      return Response.json(url === "/api/usage" ? usage : url === "/api/usage/totals" ? totals : url === "/api/hold" ? hold : status);
    });
    vi.stubGlobal("fetch", fetch);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatusView />
      </QueryClientProvider>,
    );
    const line = await screen.findByRole("status");
    expect(line.getAttribute("data-hold")).toBe("five_hour");
    expect(line.textContent).toContain("Held: 5-hour limit reached, resumes after 06:00. No task starts or resumes until then");
    fireEvent.click(within(line).getByRole("button", { name: "Lift the hold" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(posts).toEqual(["/api/hold/lift"]);
  });

  it("says a threshold's hold as holding new tasks only, with the same button (task 278)", async () => {
    const hold = { key: "five_hour", kind: "threshold", name: "5-hour", since: "2026-12-16T01:45:10.000Z", until: "2026-12-16T05:00:00.000Z", text: "Held: 5-hour at 92%, starts after 06:00" };
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    const totals = { empty: true, today: { day: "2026-12-17", totals: zero, text: "" } };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/usage" ? usage : url === "/api/usage/totals" ? totals : url === "/api/hold" ? hold : status)));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatusView />
      </QueryClientProvider>,
    );
    const line = await screen.findByRole("status");
    expect(line.textContent).toContain("Held: 5-hour at 92%, starts after 06:00. No new task starts until then; answers, retries and agents at work go on.");
    expect(within(line).getByRole("button", { name: "Lift the hold" })).toBeTruthy();
  });

  it.each([
    ["limit", "Held: 5-hour limit reached, resumes after 06:00", "No task starts or resumes until then; agents at work go on."],
    ["threshold", "Held: 5-hour at 92%, starts after 06:00", "No new task starts until then; answers, retries and agents at work go on."],
    ["turns", "Held: 5-hour at 100%, resumes after 06:00", "No task starts or resumes until then; agents at work finish their turn."],
    ["stop", "Held: 5-hour at 100%, stopped until 06:00", "Agents at work are stopped, and no task starts or resumes until then."],
])("says a hold of kind %s in its own sentence, with the same band and button", async (kind, text, sentence) => {
    const hold = { key: "five_hour", kind, name: "5-hour", since: "2026-12-16T01:45:10.000Z", until: "2026-12-16T05:00:00.000Z", text };
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    const totals = { empty: true, today: { day: "2026-12-17", totals: zero, text: "" } };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/usage" ? usage : url === "/api/usage/totals" ? totals : url === "/api/hold" ? hold : status)));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatusView />
      </QueryClientProvider>,
    );
    const line = await screen.findByRole("status");
    expect(line.getAttribute("data-hold")).toBe("five_hour");
    expect(line.textContent).toContain(`${text}. ${sentence}`);
    expect(within(line).getByRole("button", { name: "Lift the hold" })).toBeTruthy();
  });

  it("shows a refused lift inside the band, and keeps the hold", async () => {
    const hold = { key: "five_hour", kind: "limit", name: "5-hour", since: "2026-12-16T01:45:10.000Z", until: "2026-12-16T05:00:00.000Z", text: "Held: 5-hour limit reached, resumes after 06:00" };
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    const totals = { empty: true, today: { day: "2026-12-17", totals: zero, text: "" } };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json({ error: "the store is locked" }, { status: 500 })
          : Response.json(url === "/api/usage" ? usage : url === "/api/usage/totals" ? totals : url === "/api/hold" ? hold : status),
      ),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatusView />
      </QueryClientProvider>,
    );
    const line = await screen.findByRole("status");
    fireEvent.click(within(line).getByRole("button", { name: "Lift the hold" }));
    expect(await within(line).findByText(/Could not lift the hold: .*locked/)).toBeTruthy();
  });
});
