import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Routes } from "react-router";
import { asksToStay, Guarded } from "./guarded.js";
import { TypeFormView, TypesView } from "./TypesView.js";
import type { TaskTypeSummary, TypeDefinition } from "./api.js";

const BUILT_IN: TaskTypeSummary = { name: "builder", icon: "👷", handsBack: "a pull request", summary: null, custom: false, developer: false };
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
      <Guarded at={address}>
        <Routes>
          <Route path="/types" element={<TypesView />} />
          <Route path="/types/new" element={<TypeFormView />} />
          <Route path="/types/:name" element={<TypeFormView />} />
        </Routes>
      </Guarded>
    </QueryClientProvider>,
  );
}

/** "Yes, remove" once it answers: it ignores clicks for a moment after it appears. */
const yes = () => waitFor(() => { const b = screen.getByRole("button", { name: "Yes, remove" }) as HTMLButtonElement; expect(b.disabled).toBe(false); return b; });
const phaseTitles = () => screen.getAllByLabelText(/^Title of phase/).map((i) => (i as HTMLInputElement).value);

describe("TypesView", () => {
  it("lists the built-in types as built in and the developer's own with an Edit link", async () => {
    stored = WRITER;
    renderAt("/types");
    const builtIn = await screen.findByRole("table", { name: "Built-in types" });
    expect(await within(builtIn).findByText("built in")).toBeTruthy();
    expect(within(builtIn).queryByRole("link", { name: "Edit" })).toBeNull();
    const own = screen.getByRole("table", { name: "Your own types" });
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
    expect(asksToStay()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Add the type" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    // The save's own move to the type's form is not held, and the form it opens has nothing unsaved.
    await waitFor(() => expect(asksToStay()).toBe(false));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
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

  it("asks before it is left once something is typed, never before", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    const summary = await screen.findByLabelText(/^Summary/);
    expect(asksToStay()).toBe(false);
    fireEvent.change(summary, { target: { value: "Writes two drafts" } });
    expect(asksToStay()).toBe(true);
    fireEvent.click(screen.getByRole("link", { name: "Types" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole("button", { name: "Keep writing" }));
    expect((screen.getByLabelText(/^Summary/) as HTMLInputElement).value).toBe("Writes two drafts");
    fireEvent.change(screen.getByLabelText(/^Summary/), { target: { value: "Writes a draft" } });
    expect(asksToStay()).toBe(false);
  });

  it("shows a refusal of the core as it was said and keeps what was typed", async () => {
    renderAt("/types/new");
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "builder" } });
    refuseNext = { status: 400, error: '"builder" is built into sameboard: choose another name.' };
    fireEvent.click(screen.getByRole("button", { name: "Add the type" }));
    expect((await screen.findByRole("alert")).textContent).toBe('"builder" is built into sameboard: choose another name.');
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
    fireEvent.click(await yes());
    expect((await screen.findByRole("alert")).textContent).toContain("open tasks have it (default#1)");
    expect(writes.map((w) => w.method)).toEqual(["DELETE"]);
    expect(stored).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(await yes());
    await waitFor(() => expect(stored).toBeNull());
  });

  it("keeps the table of your own types, with one row saying so, when there is none", async () => {
    renderAt("/types");
    const own = await screen.findByRole("table", { name: "Your own types" });
    expect(await within(own).findByText("None yet. Add a type, at the top, gives tasks a routine of your own.")).toBeTruthy();
  });

  it("puts the focus on Cancel when Remove asks, and back on Remove when the confirmation closes, by Cancel or by a refusal", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })));
    expect(screen.getByRole("group", { name: "Confirm removing writer" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove" })));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    refuseNext = { status: 409, error: 'The type "writer" cannot be removed: open tasks have it (default#1). Close them first.' };
    fireEvent.click(await yes());
    await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove" })));
  });

  it("does not press a button on a repeated Enter: a held key on Remove neither opens nor cancels its confirmation", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    const remove = await screen.findByRole("button", { name: "Remove" });
    // The first Enter is a press; its repeats are not, wherever the focus is by then.
    expect(fireEvent.keyDown(remove, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(remove, { key: "Enter", repeat: true })).toBe(false);
    fireEvent.click(remove);
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    expect(fireEvent.keyDown(cancel, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(await yes(), { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(cancel, { key: "Enter" })).toBe(true);
    expect(screen.getByRole("group", { name: "Confirm removing writer" })).toBeTruthy();
  });

  it("shows a refusal inside the form's pinned bar, with the form's buttons", async () => {
    renderAt("/types/new");
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "builder" } });
    refuseNext = { status: 400, error: '"builder" is built into sameboard: choose another name.' };
    screen.getByRole("button", { name: "Add the type" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Add the type" }));
    const alert = await screen.findByRole("alert");
    const form = screen.getByRole("form", { name: "Add a type" });
    expect(form.contains(alert)).toBe(true);
    const bar = alert.closest(".sticky");
    expect(bar).not.toBeNull();
    expect(bar!.contains(screen.getByRole("button", { name: "Add the type" }))).toBe(true);
    expect(bar!.contains(screen.getByRole("heading", { level: 1, name: "Add a type" }))).toBe(true);
    // The focus is not lost while the request ran with the form disabled.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add the type" })));
  });

  it("opens the instructions by their summary, as a region named for them", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    const heading = await screen.findByRole("heading", { level: 2, name: "Instructions its agent gets" });
    const details = heading.closest("details")!;
    expect(details.open).toBe(false);
    expect(heading.closest("summary")!.textContent).toContain("as saved");
    fireEvent.click(heading);
    // jsdom does not toggle a details by a click on its summary: the browser flow does (e2e/custom-types.spec.ts).
    details.open = true;
    const box = within(details).getByRole("region", { name: "Instructions its agent gets" });
    expect(box.textContent).toBe("THE INSTRUCTIONS");
    expect(box.getAttribute("tabindex")).toBe("0");
  });

  it("sends nothing when Remove's confirmation is cancelled or refused, whatever is typed in the form", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    fireEvent.change(await screen.findByLabelText(/^Summary/), { target: { value: "Unsaved draft" } });
    for (const press of ["click", "Enter", "Space"]) {
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      const cancel = await screen.findByRole("button", { name: "Cancel" });
      // The button that was Cancel is never the form's submit button.
      expect(cancel.getAttribute("type")).toBe("button");
      if (press === "click") fireEvent.click(cancel);
      else fireEvent.keyDown(cancel, { key: press === "Space" ? " " : "Enter" }), fireEvent.click(cancel);
      await waitFor(() => expect(screen.queryByRole("group", { name: "Confirm removing writer" })).toBeNull());
      // A browser runs a click's default action after the handlers: were Cancel's element reused as Save, that click would submit the form.
      expect(screen.getByRole("button", { name: "Save" })).not.toBe(cancel);
      expect(cancel.isConnected).toBe(false);
    }
    expect(writes).toEqual([]);
    expect(stored).toEqual(WRITER);
    // A refused removal swaps the buttons back: nothing else is sent either.
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    refuseNext = { status: 409, error: 'The type "writer" cannot be removed: open tasks have it (default#1). Close them first.' };
    fireEvent.click(await yes());
    await screen.findByRole("alert");
    expect(writes.map((w) => w.method)).toEqual(["DELETE"]);
    expect(stored).toEqual(WRITER);
  });

  it("never answers its confirmation with the click that opened it: a double click on Remove removes nothing", async () => {
    stored = WRITER;
    renderAt("/types/writer");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    // The second click of a double click lands where "Yes, remove" has just appeared.
    const second = screen.getByRole("button", { name: "Yes, remove" }) as HTMLButtonElement;
    expect(second.disabled).toBe(true);
    fireEvent.click(second);
    expect(writes).toEqual([]);
    expect(stored).toEqual(WRITER);
    expect(screen.getByRole("group", { name: "Confirm removing writer" })).toBeTruthy();
    // A moment later it answers.
    fireEvent.click(await yes());
    await waitFor(() => expect(stored).toBeNull());
    expect(writes.map((w) => w.method)).toEqual(["DELETE"]);
  });
});
