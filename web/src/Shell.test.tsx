import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "./App.js";

/** Stands in for the browser's EventSource, which jsdom lacks. */
class FakeEventSource {
  onerror: (() => void) | null = null;
  addEventListener() {}
  close() {}
}

const PROJECTS = [
  { name: "default", isDefault: true, openTasks: 0 },
  { name: "demo", isDefault: false, openTasks: 2 },
];
const asks = [
  { label: "3-1", taskId: 3, project: "demo" },
  { label: "4-1", taskId: 4, project: "demo" },
];

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const { pathname } = new URL(path, "http://127.0.0.1");
      if (pathname === "/api/asks") return Response.json(asks);
      if (pathname === "/api/projects") return Response.json(PROJECTS);
      if (pathname === "/api/tasks") return Response.json([]);
      if (pathname === "/api/types") return Response.json([]);
      if (pathname === "/api/hold") return Response.json(null);
      if (pathname === "/api/status") return Response.json({ build: "b", installed: "b", startedAt: new Date().toISOString(), maxAgents: 1, awake: { holding: false, agents: 0 }, counts: [] });
      return Response.json({ error: "Not found" }, { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let address = "";
function Probe() {
  const { pathname, search } = useLocation();
  address = pathname + search;
  return null;
}

function open(at: string) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <App />
        <Probe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const projects = () => within(screen.getByRole("navigation", { name: "Projects" }));
const entry = (name: string) => projects().getByRole("link", { name: new RegExp(`^${name}`) });
const picked = () => projects().queryAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent);

describe("the sidebar", () => {
  it("names every screen, the projects with what waits in each, and the connection", async () => {
    open("/status");
    const screens = within(screen.getByRole("navigation", { name: "Screens" }));
    expect(screens.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/", "/attention", "/docs", "/projects", "/status", "/types", "/settings"]);
    await waitFor(() => expect(projects().getAllByRole("link").map((l) => l.textContent)).toEqual(["*All projects2", "Ddefault", "Ddemo2"]));
    expect(screen.getByRole("heading", { name: "Projects" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Connecting…");
  });

  it("opens the Board on a project picked anywhere, keeping the Board's filters of the address, and highlights it there only", async () => {
    open("/tasks/3?project=default&type=builder&priority=high&closed=1&other=x");
    await waitFor(() => expect(entry("demo").getAttribute("href")).toBe("/?project=demo&type=builder&priority=high&closed=1"));
    expect(entry("All projects").getAttribute("href")).toBe("/?type=builder&priority=high&closed=1");
    // Not on the Board: none is highlighted, though the address names one.
    expect(picked()).toEqual([]);
    fireEvent.click(entry("demo"));
    expect(address).toBe("/?project=demo&type=builder&priority=high&closed=1");
    await waitFor(() => expect(picked()).toEqual(["Ddemo2"]));
    fireEvent.click(entry("All projects"));
    expect(address).toBe("/?type=builder&priority=high&closed=1");
    await waitFor(() => expect(picked()).toEqual(["*All projects2"]));
  });

  it("opens the Board on all projects with no filter from a screen without any", async () => {
    open("/status");
    await waitFor(() => expect(entry("demo").getAttribute("href")).toBe("/?project=demo"));
    expect(entry("All projects").getAttribute("href")).toBe("/");
  });

  it("lists a project named in the address but not listed while it is picked", async () => {
    open("/?project=gone");
    await waitFor(() => expect(picked()).toEqual(["Ggone"]));
    await waitFor(() => expect(projects().getAllByRole("link").map((l) => l.textContent)).toEqual(["*All projects2", "Ddefault", "Ddemo2", "Ggone"]));
  });

  it("collapses to its icons and expands again, kept by the browser, each name on hover and to a screen reader", async () => {
    open("/");
    await waitFor(() => expect(entry("demo")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Collapse the sidebar" }));
    expect(localStorage.getItem("sameboard.nav")).toBe("collapsed");
    const board = screen.getByRole("link", { name: "Board" });
    expect(board.getAttribute("title")).toBe("Board");
    expect(board.querySelector(".sr-only")?.textContent).toBe("Board");
    expect(entry("demo").getAttribute("title")).toBe("demo");
    expect(screen.getByRole("link", { name: /^Attention/ }).querySelector("[data-field=waiting]")?.textContent).toBe("2");
    expect(entry("demo").querySelector("[data-field=waiting]")?.textContent).toBe("2");
    expect(entry("default").querySelector("[data-field=waiting]")).toBeNull();
    expect(screen.getByRole("status").getAttribute("title")).toBe("Connecting…");
    expect(screen.getByRole("button", { name: "Expand the sidebar" }).getAttribute("aria-expanded")).toBe("false");

    // A reload opens it as it was left.
    cleanup();
    open("/");
    expect(screen.getByRole("button", { name: "Expand the sidebar" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand the sidebar" }));
    expect(localStorage.getItem("sameboard.nav")).toBe("open");
    expect(screen.getByRole("link", { name: "Board" }).getAttribute("title")).toBeNull();
    cleanup();
    open("/");
    expect(screen.getByRole("button", { name: "Collapse the sidebar" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("frames the page that does not exist", async () => {
    open("/nope");
    expect(await screen.findByText(/No such page/)).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Screens" })).toBeTruthy();
  });
});
