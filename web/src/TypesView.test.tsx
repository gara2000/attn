import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { TypeFormView, TypesView } from "./TypesView.js";
import type { TaskTypeSummary, TypeDefinition } from "./api.js";

const BUILT_IN: TaskTypeSummary = { name: "builder", icon: "👷", handsBack: "a pull request", summary: null, custom: false };
const WRITER: TypeDefinition = {
  name: "writer",
  icon: "✍️",
  summary: "Writes a draft",
  handsBack: "doc",
  docTitle: "Draft",
  opening: "You write.",
  phases: [
    { title: "Outline", text: "Outline it." },
    { title: "Write", text: "Write it." },
  ],
  instructions: "THE INSTRUCTIONS",
};

/** The types the daemon holds; null when none of the developer's. */
let stored: TypeDefinition | null;
/** Every request that is not a GET: method, address, body. */
let writes: { method: string; path: string; body: Record<string, unknown> }[];
let refuseNext: { status: number; error: string } | undefined;

beforeEach(() => {
  stored = null;
  writes = [];
  refuseNext = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({ method, path, body: JSON.parse(String(init!.body)) });
      const refusal = refuseNext;
      refuseNext = undefined;
      if (refusal !== undefined) return Response.json({ error: refusal.error }, { status: refusal.status });
      if (method === "DELETE") {
        stored = null;
        return Response.json({ removed: "writer" });
      }
      const body = writes.at(-1)!.body;
      stored = { ...WRITER, ...(stored ?? {}), ...body, instructions: "SAVED" } as TypeDefinition;
      return Response.json(stored);
    }
    if (path === "/api/types") {
      const custom = stored === null ? [] : [{ name: stored.name, icon: stored.icon, handsBack: "a doc titled Draft", summary: stored.summary, custom: true }];
      return Response.json([BUILT_IN, ...custom]);
    }
    if (path === "/api/types/writer") return stored === null ? Response.json({ error: 'There is no type named "writer".' }, { status: 404 }) : Response.json(stored);
    return Response.json([]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(address: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[address]}>
        <Routes>
          <Route path="/types" element={<TypesView />} />
          <Route path="/types/new" element={<TypeFormView />} />
          <Route path="/types/:name" element={<TypeFormView />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const phaseTitles = () => screen.getAllByLabelText(/^Title of phase/).map((i) => (i as HTMLInputElement).value);

describe("TypesView", () => {
  it("lists the built-in types as built in and the developer's own with an Edit link", async () => {
    stored = WRITER;
    renderAt("/types");
    const builtIn = await screen.findByRole("list", { name: "Built-in types" });
    expect(await within(builtIn).findByText("built in")).toBeTruthy();
    expect(within(builtIn).queryByRole("link", { name: "Edit" })).toBeNull();
    const own = screen.getByRole("list", { name: "Your own types" });
    expect(within(own).getByRole("link", { name: "Edit" }).getAttribute("href")).toBe("/types/writer");
  });

  it("adds a type from the form: phases added, moved and removed, sent as the core takes them", async () => {
    renderAt("/types/new");
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "writer" } });
    fireEvent.change(screen.getByLabelText(/^Summary/), { target: { value: "Writes a draft" } });
    fireEvent.click(screen.getByLabelText("A doc"));
    fireEvent.change(screen.getByLabelText("Doc title"), { target: { value: "Draft" } });
    fireEvent.change(screen.getByLabelText("Title of phase 1"), { target: { value: "Write" } });
    fireEvent.change(screen.getByLabelText("Text of phase 1"), { target: { value: "Write it." } });
    fireEvent.click(screen.getByRole("button", { name: "Add a phase" }));
    fireEvent.change(screen.getByLabelText("Title of phase 2"), { target: { value: "Outline" } });
    fireEvent.change(screen.getByLabelText("Text of phase 2"), { target: { value: "Outline it." } });
    fireEvent.click(screen.getByRole("button", { name: "Move phase 2 up" }));
    expect(phaseTitles()).toEqual(["Outline", "Write"]);
    fireEvent.click(screen.getByRole("button", { name: "Add a phase" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove phase 3" }));
    expect(phaseTitles()).toEqual(["Outline", "Write"]);
    fireEvent.click(screen.getByRole("button", { name: "Add the type" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: "POST",
      path: "/api/types",
      body: {
        name: "writer",
        summary: "Writes a draft",
        handsBack: "doc",
        docTitle: "Draft",
        opening: "",
        phases: [
          { title: "Outline", text: "Outline it." },
          { title: "Write", text: "Write it." },
        ],
      },
    });
  });

  it("shows a refusal of the core as it was said and keeps what was typed", async () => {
    renderAt("/types/new");
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "builder" } });
    refuseNext = { status: 400, error: '"builder" is built into attn: choose another name.' };
    fireEvent.click(screen.getByRole("button", { name: "Add the type" }));
    expect((await screen.findByRole("alert")).textContent).toBe('"builder" is built into attn: choose another name.');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe("builder");
  });

  it("changes a type with its name read only and shows its instructions", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    expect(((await screen.findByLabelText(/^Name/)) as HTMLInputElement).readOnly).toBe(true);
    expect(document.querySelector("[data-field=instructions]")!.textContent).toBe("THE INSTRUCTIONS");
    expect(phaseTitles()).toEqual(["Outline", "Write"]);
    fireEvent.change(screen.getByLabelText(/^Summary/), { target: { value: "Drafts" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.method).toBe("PATCH");
    expect(writes[0]!.path).toBe("/api/types/writer");
    expect(writes[0]!.body).toMatchObject({ summary: "Drafts", handsBack: "doc", docTitle: "Draft" });
    await waitFor(() => expect(document.querySelector("[data-field=instructions]")!.textContent).toBe("SAVED"));
  });

  it("removes a type after a confirmation, and shows a refusal with its reason", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    refuseNext = { status: 409, error: 'The type "writer" cannot be removed: open tasks have it (default#1). Close them first.' };
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    expect((await screen.findByRole("alert")).textContent).toContain("open tasks have it (default#1)");
    expect(writes.map((w) => w.method)).toEqual(["DELETE"]);
    expect(stored).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(stored).toBeNull());
  });
});
