import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Status, StatusView } from "./StatusView.js";
import type { StatusResponse } from "./api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const status: StatusResponse = {
  home: "/Users/me/.attn",
  build: "attn 0.1.0 (abc1234)",
  installed: "attn 0.1.0 (abc1234)",
  startedAt: "2026-11-27T09:30:00.000Z",
  maxAgents: 2,
  awake: { holding: true, agents: 1 },
  counts: [
    { state: "backlog", count: 3 },
    { state: "doing", count: 1 },
    { state: "attention", count: 2 },
  ],
};

describe("Status", () => {
  it("shows the home, the build, since when the daemon runs, and the open tasks per state", () => {
    render(<Status status={status} />);
    expect(screen.getByText("Home").nextElementSibling?.textContent).toBe("/Users/me/.attn");
    expect(screen.getByText("attn 0.1.0 (abc1234)")).toBeTruthy();
    expect(document.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-27T09:30:00.000Z");
    expect(screen.getByText(/up to 2 agents/)).toBeTruthy();
    const items = within(screen.getByRole("list", { name: "Open tasks" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["backlog 3", "doing 1 of 2", "attention 2"]);
  });

  it("says whether the Mac is kept awake", () => {
    const { rerender } = render(<Status status={status} />);
    expect(screen.getByText("Kept awake, for 1 agent")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: false, agents: 0 } }} />);
    expect(screen.getByText("Not kept awake (no agent is working)")).toBeTruthy();
    rerender(<Status status={{ ...status, awake: { holding: false, agents: 0, unavailable: "off" } }} />);
    expect(screen.getByText(/ATTN_KEEP_AWAKE=off/)).toBeTruthy();
  });

  it("says to restart when the installed build is not the running one, and nothing when it is", () => {
    const { rerender } = render(<Status status={status} />);
    expect(screen.queryByText("Installed")).toBeNull();
    rerender(<Status status={{ ...status, installed: "attn 0.2.0 (def5678)" }} />);
    expect(screen.getByText("Installed").nextElementSibling?.textContent).toBe("attn 0.2.0 (def5678). Run: attn restart");
  });

  it("says when there are no open tasks", () => {
    render(<Status status={{ ...status, maxAgents: 1, counts: [] }} />);
    expect(screen.getByText("No open tasks.")).toBeTruthy();
    expect(screen.getByText(/up to 1 agent$/)).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("StatusView", () => {
  it("fetches /api/status and shows it", async () => {
    const fetch = vi.fn(async () => Response.json(status));
    vi.stubGlobal("fetch", fetch);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StatusView />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("attn 0.1.0 (abc1234)")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/api/status", expect.anything());
  });
});
