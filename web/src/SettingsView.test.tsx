import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { SettingsView } from "./SettingsView.js";
import type { SettingRow } from "./api.js";
import { setListening } from "./notifications.js";

const row = (key: string, more: Partial<SettingRow> = {}): SettingRow => ({
  key,
  kind: "text",
  about: `What ${key} chooses`,
  group: "Agents",
  choices: null,
  range: null,
  parts: null,
  value: null,
  shown: "Claude Code's default",
  origin: "default",
  from: { kind: "default" },
  entryKind: null,
  entries: null,
  stored: false,
  readOnly: false,
  confirm: null,
  ...more,
});

/** What GET /api/settings answers, by its query string. */
let answers: Record<string, SettingRow[] | { status: number; error: string }>;
/** Every POST the page made: its address and its body. */
let posts: { path: string; body: Record<string, unknown> }[];
/** A refusal to answer the next POST with, once. */
let refuseNext: { status: number; error: string } | undefined;

const WARNING = "Full permissions: agents run with every check off.";

beforeEach(() => {
  answers = {
    "": [
      row("model", { value: "sonnet", shown: "sonnet", origin: "user", from: { kind: "user", key: "model" }, stored: true }),
      row("agents.max", {
        kind: "number",
        group: "Machine",
        range: { min: 1, max: 1000 },
        value: 3,
        shown: "3",
        origin: "set by --max-agents for this daemon",
        from: { kind: "variable", name: "--max-agents" },
        readOnly: true,
      }),
      row("keep-awake", { kind: "onoff", group: "Machine", value: true, shown: "on" }),
      row("usage.hold-at", { kind: "levels", group: "Machine", range: { min: 1, max: 100 }, parts: ["new tasks", "turns", "stop"], value: [90, 100, 100], shown: "90 / 100 / 100" }),
      row("page.conversation-order", { kind: "choice", group: "Page", choices: ["newest", "oldest"], value: "newest", shown: "newest" }),
      row("permissions", {
        kind: "choice",
        group: "Permissions",
        choices: ["confined", "full"],
        value: "confined",
        shown: "confined",
        confirm: { value: "full", warning: WARNING },
      }),
      row("permissions.hosts", {
        kind: "list",
        group: "Permissions",
        value: ["example.com"],
        shown: "example.com",
        origin: "user",
        from: { kind: "user", key: "permissions.hosts" },
        entryKind: "host",
        entries: [{ entry: "example.com", from: { kind: "user", key: "permissions.hosts" } }],
        stored: true,
      }),
      row("later.option", { kind: "colour" as SettingRow["kind"], group: "Later", value: "red", shown: "red" }),
    ],
    "?project=demo": [
      row("model", { value: "sonnet", shown: "sonnet", origin: "user", from: { kind: "user", key: "model" } }),
      row("permissions.hosts", {
        kind: "list",
        group: "Permissions",
        value: ["x.dev", "example.com"],
        shown: "x.dev, example.com",
        origin: "project demo",
        from: { kind: "project", project: "demo" },
        entryKind: "host",
        entries: [
          { entry: "x.dev", from: { kind: "project", project: "demo" } },
          { entry: "example.com", from: { kind: "user", key: "permissions.hosts" } },
        ],
        stored: true,
      }),
    ],
    "?repo=acme%2Fdemo": [
      row("model", { value: "opus", shown: "opus", origin: "repository acme/demo", from: { kind: "repository", repository: "acme/demo" }, stored: true }),
    ],
    "?project=nope": { status: 404, error: "There is no project nope." },
  };
  posts = [];
  refuseNext = undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ path, body });
      const refusal = refuseNext;
      refuseNext = undefined;
      if (refusal !== undefined) return Response.json({ error: refusal.error }, { status: refusal.status });
      return Response.json(row(String(body.key)));
    }
    if (path === "/api/repositories") return Response.json(["acme/demo"]);
    if (path === "/api/projects") return Response.json([{ name: "default", isDefault: true, openTasks: 0 }, { name: "demo", isDefault: false, openTasks: 0 }]);
    const m = /^\/api\/settings(.*)$/.exec(path);
    if (m !== null) {
      const answer = answers[m[1]!];
      if (answer === undefined) return Response.json({ error: "unexpected" }, { status: 500 });
      if (!Array.isArray(answer)) return Response.json({ error: answer.error }, { status: answer.status });
      return Response.json(answer);
    }
    return Response.json([]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let location = "";
function Where() {
  const l = useLocation();
  location = `${l.pathname}${l.search}`;
  return null;
}

async function renderView(at = "/settings") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <SettingsView />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector("[data-setting]")).not.toBeNull());
}

const setting = (key: string) => document.querySelector<HTMLElement>(`[data-setting="${key}"]`)!;
const field = (key: string, name: string) => setting(key).querySelector(`[data-field="${name}"]`)?.textContent;
const click = (key: string, button: string) => fireEvent.click(within(setting(key)).getByRole("button", { name: button }));

describe("SettingsView", () => {
  it("shows the user's options in their groups, each with its value, origin and one line", async () => {
    await renderView();
    expect(screen.getByRole("heading", { name: "User" })).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Agents", "Machine", "Page", "Permissions", "Later"]);
    expect(field("model", "value")).toBe("sonnet");
    expect(field("model", "origin")).toBe("set here");
    expect(within(setting("model")).getByText("What model chooses")).toBeTruthy();
    expect(field("keep-awake", "origin")).toBe("default");
    // Reset only where a value is set here.
    expect(within(setting("model")).queryByRole("button", { name: "Reset" })).not.toBeNull();
    expect(within(setting("keep-awake")).queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("makes a row set by the daemon's option read only, saying why", async () => {
    await renderView();
    expect(field("agents.max", "value")).toBe("3");
    expect(field("agents.max", "read-only")).toContain("set by --max-agents for this daemon");
    expect(within(setting("agents.max")).queryByRole("button")).toBeNull();
  });

  it("opens a field by kind and sends the value as config set types it", async () => {
    await renderView();
    click("model", "Change");
    const text = within(setting("model")).getByRole("textbox", { name: "New value of model" }) as HTMLInputElement;
    expect(text.value).toBe("sonnet");
    fireEvent.change(text, { target: { value: "opus" } });
    click("model", "Save");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings", body: { key: "model", value: "opus" } }]));
    await waitFor(() => expect(within(setting("model")).queryByRole("form")).toBeNull());


    click("page.conversation-order", "Change");
    // A choice is a segment per value (decision of #335): the one held is pressed.
    expect(within(setting("page.conversation-order")).getByRole("button", { name: "newest" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(setting("page.conversation-order")).getByRole("button", { name: "oldest" }));
    click("page.conversation-order", "Save");
    await waitFor(() => expect(posts.at(-1)!.body).toEqual({ key: "page.conversation-order", value: "oldest" }));

    // A kind the screen does not know is a line of text.
    click("later.option", "Change");
    expect((within(setting("later.option")).getByRole("textbox") as HTMLInputElement).value).toBe("red");
  });

  it("opens a setting of levels as one number field per level in a row, and sends them as config set types them (task 345)", async () => {
    await renderView();
    expect(field("usage.hold-at", "value")).toBe("90 / 100 / 100");
    click("usage.hold-at", "Change");
    const inputs = ["new tasks", "turns", "stop"].map(
      (part, i) => within(setting("usage.hold-at")).getByRole("spinbutton", { name: `usage.hold-at level ${i + 1}, ${part}` }) as HTMLInputElement,
    );
    expect(inputs.map((i) => i.value)).toEqual(["90", "100", "100"]);
    expect(within(setting("usage.hold-at")).getByText("turns")).toBeTruthy();
    fireEvent.change(inputs[1]!, { target: { value: "92" } });
    fireEvent.change(inputs[2]!, { target: { value: "96" } });
    click("usage.hold-at", "Save");
    await waitFor(() => expect(posts.at(-1)).toEqual({ path: "/api/settings", body: { key: "usage.hold-at", value: "90,92,96" } }));
  });

  it("keeps what was typed when the value is refused, and shows the refusal as said", async () => {
    await renderView();
    click("model", "Change");
    fireEvent.change(within(setting("model")).getByRole("textbox"), { target: { value: "  " } });
    refuseNext = { status: 400, error: "model needs a value: give one, or unset it." };
    click("model", "Save");
    expect(await within(setting("model")).findByRole("alert")).toHaveProperty("textContent", "model needs a value: give one, or unset it.");
    expect((within(setting("model")).getByRole("textbox") as HTMLInputElement).value).toBe("  ");
  });

  it("asks before a value with a warning, sends nothing on cancel, and confirmed once confirmed", async () => {
    await renderView();
    click("permissions", "Change");
    fireEvent.click(within(setting("permissions")).getByRole("button", { name: "full" }));
    click("permissions", "Save");
    const confirm = within(setting("permissions")).getByRole("group", { name: "Confirm permissions full" });
    expect(confirm.querySelector("[data-field=warning]")!.textContent).toBe(WARNING);
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(posts).toEqual([]);
    click("permissions", "Save");
    fireEvent.click(within(setting("permissions")).getByRole("button", { name: "Yes, set permissions to full" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings", body: { key: "permissions", value: "full", confirmed: true } }]));
  });

  it("does not ask for a value without a warning", async () => {
    await renderView();
    click("permissions", "Change");
    click("permissions", "Save");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings", body: { key: "permissions", value: "confined" } }]));
  });

  it("resets a value at this level", async () => {
    await renderView();
    click("model", "Reset");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings/reset", body: { key: "model" } }]));
  });

  it("shows a list's entries with their origins, removes one set here and adds one", async () => {
    await renderView("/settings?project=demo");
    expect(screen.getByRole("heading", { name: "Project demo" })).toBeTruthy();
    const entries = within(setting("permissions.hosts")).getByRole("list", { name: "Entries of permissions.hosts" });
    expect([...entries.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["x.devset here", "example.comfrom User"]);
    // Remove is a × named after its entry, on the entry set here only.
    expect(within(entries).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Remove x.dev"]);
    expect(field("model", "origin")).toBe("from User");
    fireEvent.click(within(entries).getByRole("button", { name: "Remove x.dev" }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings/reset", body: { key: "permissions.hosts", project: "demo", entry: "x.dev" } }]));
    click("permissions.hosts", "Add");
    fireEvent.change(within(setting("permissions.hosts")).getByRole("textbox", { name: "Entry to add to permissions.hosts" }), { target: { value: "y.dev" } });
    click("permissions.hosts", "Add");
    await waitFor(() => expect(posts.at(-1)).toEqual({ path: "/api/settings", body: { key: "permissions.hosts", value: "y.dev", project: "demo" } }));
  });

  it("shows rules under Agents with a rule's placeholder, adds one and removes one set here", async () => {
    const rule = "Write pull requests in English";
    const user = "Never mention sameboard in anything you write outside it";
    answers["?project=demo"] = [
      row("rules", {
        kind: "list",
        group: "Agents",
        value: [user, rule],
        shown: `${user}, ${rule}`,
        origin: "user",
        from: { kind: "user", key: "rules" },
        entryKind: "rule",
        entries: [
          { entry: user, from: { kind: "user", key: "rules" } },
          { entry: rule, from: { kind: "project", project: "demo" } },
        ],
        stored: true,
      }),
    ];
    await renderView("/settings?project=demo");
    const agents = screen.getByRole("region", { name: "Agents" });
    expect(within(agents).getByText("rules")).toBeTruthy();
    const entries = within(setting("rules")).getByRole("list", { name: "Entries of rules" });
    expect([...entries.querySelectorAll("li")].map((li) => li.textContent)).toEqual([`${user}from User`, `${rule}set here`]);
    // A rule is prose: not the monospace of hosts and paths.
    expect(within(entries).getByText(rule).className).not.toContain("font-mono");
    fireEvent.click(within(entries).getByRole("button", { name: `Remove ${rule}` }));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings/reset", body: { key: "rules", project: "demo", entry: rule } }]));
    click("rules", "Add");
    const box = within(setting("rules")).getByRole("textbox", { name: "Entry to add to rules" });
    expect(box.getAttribute("placeholder")).toBe("one line every agent here is told, at most 500 characters");
    fireEvent.change(box, { target: { value: "Keep commits small" } });
    click("rules", "Add");
    await waitFor(() => expect(posts.at(-1)).toEqual({ path: "/api/settings", body: { key: "rules", value: "Keep commits small", project: "demo" } }));
  });

  it("sends a test notification from the Notifications group and shows what the daemon says", async () => {
    answers[""] = [row("notify.command", { group: "Notifications" }), row("model")];
    const base = fetch;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
      path === "/api/notify/test" ? Response.json({ sent: false, message: "/nonexistent failed — spawn /nonexistent ENOENT" }) : base(path, init),
    );
    await renderView();
    expect(screen.getAllByRole("button", { name: "Send a test notification" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Send a test notification" }));
    expect((await screen.findByRole("status")).textContent).toBe("/nonexistent failed — spawn /nonexistent ENOENT");
  });

  it("says this browser cannot show notifications when it has no Notifications API", async () => {
    answers[""] = [row("notify.command", { group: "Notifications" })];
    await renderView();
    expect(screen.getByTestId("notify-browser").textContent).toContain("not supported");
    expect(screen.queryByRole("button", { name: "Allow notifications in this browser" })).toBeNull();
  });

  it("shows the browser's state, and when not asked asks its permission on the click", async () => {
    answers[""] = [row("notify.command", { group: "Notifications" })];
    let permission: NotificationPermission = "default";
    const requestPermission = vi.fn(async () => (permission = "granted"));
    vi.stubGlobal("Notification", { get permission() { return permission; }, requestPermission });
    const told = vi.fn();
    window.addEventListener("sameboard-notification-permission", told);
    await renderView();
    expect(screen.getByTestId("notify-browser").textContent).toContain("not asked");
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Allow notifications in this browser" }));
    await waitFor(() => expect(screen.getByTestId("notify-browser").textContent).toContain("allowed"));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Allow notifications in this browser" })).toBeNull();
    window.removeEventListener("sameboard-notification-permission", told);
  });

  it("says whether this browser is listening to sameboard, and when not, why", async () => {
    answers[""] = [row("notify.command", { group: "Notifications" })];
    await renderView();
    const line = () => screen.getByTestId("notify-listening").textContent;
    act(() => setListening({ state: "listening" }));
    expect(line()).toContain("Listening: this tab is connected");
    act(() => setListening({ state: "other tab" }));
    expect(line()).toContain("another tab");
    act(() => setListening({ state: "not allowed" }));
    expect(line()).toContain("Not listening: notifications are not allowed");
    act(() => setListening({ state: "no key" }));
    expect(line()).toContain("no page key");
    act(() => setListening({ state: "failing", status: 502, reason: "bad gateway" }));
    expect(line()).toContain("fails (status 502)");
  });

  it("says when the browser blocks them, with no button", async () => {
    answers[""] = [row("notify.command", { group: "Notifications" })];
    vi.stubGlobal("Notification", { permission: "denied", requestPermission: vi.fn() });
    await renderView();
    expect(screen.getByTestId("notify-browser").textContent).toContain("blocked");
    expect(screen.queryByRole("button", { name: "Allow notifications in this browser" })).toBeNull();
  });

  it("shows the notify options, edits the events by their checkboxes, sent as one comma-separated line, and leaves a variable's row read only", async () => {
    const notify = (key: string, more: Partial<SettingRow>) => row(key, { group: "Notifications", ...more });
    answers[""] = [
      notify("notify.enabled", { kind: "onoff", value: false, shown: "off", origin: "set by SAMEBOARD_NOTIFY for this daemon", from: { kind: "variable", name: "SAMEBOARD_NOTIFY" }, readOnly: true }),
      notify("notify.events", { kind: "multichoice", choices: ["ask", "failure", "dismissal"], value: ["ask", "failure"], shown: "ask,failure" }),
      notify("notify.command", { shown: "the system's notifier" }),
    ];
    await renderView();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Notifications"]);
    expect(field("notify.enabled", "read-only")).toContain("set by SAMEBOARD_NOTIFY for this daemon");
    expect(within(setting("notify.enabled")).queryByRole("button")).toBeNull();
    // A read-only on/off option keeps its value as text, with no switch (task 412).
    expect(within(setting("notify.enabled")).queryByRole("switch")).toBeNull();
    expect(field("notify.enabled", "value")).toBe("off");
    expect(field("notify.events", "value")).toBe("ask,failure");
    expect(field("notify.command", "value")).toBe("the system's notifier");
    click("notify.events", "Change");
    const events = within(setting("notify.events")).getByRole("group", { name: "New value of notify.events" });
    expect(within(events).getAllByRole("checkbox").map((c) => (c as HTMLInputElement).checked)).toEqual([true, true, false]);
    fireEvent.click(within(events).getByRole("checkbox", { name: "ask" }));
    click("notify.events", "Save");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings", body: { key: "notify.events", value: "failure" } }]));
  });

  it("picks the level into the address", async () => {
    await renderView();
    // The level is three segments; pressing Repository picks the first repository seen, named in the select beside it.
    await waitFor(() => expect((screen.getByRole("button", { name: "Repository" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    await screen.findByRole("heading", { name: "Repository acme/demo" });
    expect(location).toBe("/settings?repo=acme%2Fdemo");
    await waitFor(() => expect(field("model", "origin")).toBe("set here"));
    click("model", "Change");
    click("model", "Save");
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings", body: { key: "model", value: "opus", repo: "acme/demo" } }]));
    expect(screen.getByRole("combobox", { name: "Repository" })).toHaveProperty("value", "acme/demo");
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    await screen.findByRole("heading", { name: "Project default" });
    expect(location).toBe("/settings?project=default");
    expect([...screen.getByRole("combobox", { name: "Project" }).querySelectorAll("option")].map((o) => o.textContent)).toEqual(["default", "demo"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "demo" } });
    await screen.findByRole("heading", { name: "Project demo" });
    expect(location).toBe("/settings?project=demo");
    fireEvent.click(screen.getByRole("button", { name: "User" }));
    await screen.findByRole("heading", { name: "User" });
    expect(location).toBe("/settings");
  });

  it("a level in the address but not listed shows in the select while picked", async () => {
    answers["?project=gone"] = [row("model")];
    answers["?repo=acme%2Fold"] = [row("model")];
    await renderView("/settings?project=gone");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Project" }).querySelectorAll("option")).toHaveLength(3));
    const project = screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement;
    expect(project.value).toBe("gone");
    expect([...project.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["gone", "default", "demo"]);
    cleanup();
    await renderView("/settings?repo=acme%2Fold");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Repository" }).querySelectorAll("option")).toHaveLength(2));
    const repo = screen.getByRole("combobox", { name: "Repository" }) as HTMLSelectElement;
    expect(repo.value).toBe("acme/old");
    expect([...repo.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["acme/old", "acme/demo"]);
    // Once another level is picked, the name the address gave is no longer offered.
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    await screen.findByRole("heading", { name: "Project default" });
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    await screen.findByRole("heading", { name: "Repository acme/demo" });
    expect([...screen.getByRole("combobox", { name: "Repository" }).querySelectorAll("option")].map((o) => o.textContent)).toEqual(["acme/demo"]);
  });

  it("the Repository segment is disabled while no repository is seen", async () => {
    const base = fetch;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => (path === "/api/repositories" ? Response.json([]) : base(path, init)));
    await renderView();
    await waitFor(() => expect(screen.getByRole("button", { name: "Project" })).toBeTruthy());
    const repo = screen.getByRole("button", { name: "Repository" }) as HTMLButtonElement;
    expect(repo.disabled).toBe(true);
    expect(repo.title).toBe("No repository seen yet: sameboard learns one when a task runs in it");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("button", { name: "User" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("the held segment has the focus when a choice is opened", async () => {
    await renderView();
    click("page.conversation-order", "Change");
    await waitFor(() => expect(document.activeElement).toBe(within(setting("page.conversation-order")).getByRole("button", { name: "newest" })));
    // The other kinds: the field of a text or a number.
    click("model", "Change");
    await waitFor(() => expect(document.activeElement).toBe(within(setting("model")).getByRole("textbox", { name: "New value of model" })));
  });

  it("turns an on/off option on or off with one click on its switch, at the level shown (task 412)", async () => {
    await renderView();
    // No Change and no editor: the row is its switch.
    expect(within(setting("keep-awake")).queryByRole("button", { name: "Change" })).toBeNull();
    const toggle = within(setting("keep-awake")).getByRole("switch", { name: "keep-awake at this level" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(field("keep-awake", "value")).toBe("on");
    fireEvent.click(toggle);
    await waitFor(() => expect(posts).toEqual([{ path: "/api/settings", body: { key: "keep-awake", value: "off" } }]));
    expect(within(setting("keep-awake")).queryByRole("form")).toBeNull();
  });

  it("gives the focus back to the row's Change after Cancel and after Save, and to the warning's Cancel then the held segment", async () => {
    await renderView();
    const change = (key: string) => within(setting(key)).getByRole("button", { name: "Change" });
    click("model", "Change");
    click("model", "Cancel");
    await waitFor(() => expect(document.activeElement).toBe(change("model")));
    click("model", "Change");
    click("model", "Save");
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(change("model")));
    // The warning asks with the focus on its Cancel, which comes first; cancelled, the focus is on the held segment again.
    click("permissions", "Change");
    fireEvent.click(within(setting("permissions")).getByRole("button", { name: "full" }));
    click("permissions", "Save");
    const confirm = within(setting("permissions")).getByRole("group", { name: "Confirm permissions full" });
    expect(within(confirm).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Yes, set permissions to full"]);
    await waitFor(() => expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" })));
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(within(setting("permissions")).getByRole("button", { name: "full" })));
    click("permissions", "Cancel");
    await waitFor(() => expect(document.activeElement).toBe(change("permissions")));
  });

  it("says when the level does not exist", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/settings?project=nope"]}>
          <SettingsView />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("There is no project nope.");
  });
});
