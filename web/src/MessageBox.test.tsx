import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { MessageBox } from "./MessageBox.js";

/** Every POST the box made, and the refusal to answer the next one with. */
let posts: { path: string; body: unknown }[];
let refuseNext: { status: number; error: string } | undefined;

beforeEach(() => {
  posts = [];
  refuseNext = undefined;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    posts.push({ path, body: JSON.parse(String(init.body)) });
    if (refuseNext !== undefined) {
      const { status, error } = refuseNext;
      refuseNext = undefined;
      return Response.json({ error }, { status });
    }
    return Response.json({ id: 4, project: "demo", state: "doing" });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Props = Omit<ComponentProps<typeof MessageBox>, "task">;

/** The box of demo#4; `rerender` gives it new props, as a refetch of the task does. */
function renderBox(props: Props) {
  const client = new QueryClient();
  const at = (p: Props) => (
    <QueryClientProvider client={client}>
      <MessageBox task={{ id: 4, project: "demo" }} {...p} />
    </QueryClientProvider>
  );
  const view = render(at(props));
  return { rerender: (p: Props) => view.rerender(at(p)) };
}

const box = () => within(screen.getByRole("form", { name: "Message to demo#4" }));
const text = () => box().getByRole("textbox") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(text(), { target: { value } });
const button = (name: string) => box().getByRole("button", { name }) as HTMLButtonElement;
const buttons = () => box().getAllByRole("button").map((b) => b.textContent);
const hint = () => screen.getByRole("form").querySelector("[data-field=hint]")?.textContent;

describe("the message box", () => {
  it("sends a message to a working agent with Send, then is empty and ready for the next", async () => {
    renderBox({ situation: "working", where: "below" });
    expect(hint()).toBe("The agent gets this when its current action ends");
    expect(button("Send").disabled).toBe(true);
    expect(button("Send now").disabled).toBe(true);
    type("skip the second sleep");
    fireEvent.click(button("Send"));
    await waitFor(() => expect(text().value).toBe(""));
    expect(posts).toEqual([{ path: "/api/tasks/4/messages", body: { text: "skip the second sleep" } }]);
  });

  it("sends now, cutting in on the agent, without asking to confirm", async () => {
    renderBox({ situation: "working", where: "below" });
    type("write early instead");
    fireEvent.click(button("Send now"));
    await waitFor(() => expect(text().value).toBe(""));
    expect(posts).toEqual([{ path: "/api/tasks/4/messages", body: { text: "write early instead", now: true } }]);
  });

  it("pauses without asking to confirm and without text, keeping what is typed", async () => {
    renderBox({ situation: "working", where: "below" });
    expect(button("Pause").disabled).toBe(false);
    type("a thought for later");
    fireEvent.click(button("Pause"));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/4/pause", body: {} }]));
    expect(text().value).toBe("a thought for later");
  });

  it("says the agent is being paused, and offers neither Send now nor Pause meanwhile", () => {
    renderBox({ situation: "pausing", where: "below" });
    expect(hint()).toBe("Kept until the agent next runs");
    expect(buttons()).toEqual(["Send"]);
    expect(screen.getByText("Pausing…")).toBeTruthy();
  });

  it("offers Send now and Pause only while the agent works", () => {
    for (const situation of ["notRunning", "paused", "question", "pausing"] as const) {
      renderBox({ situation, question: situation === "question" ? { label: "4-1", decisions: [] } : undefined, where: "below" });
      expect(box().queryByRole("button", { name: "Send now" }), situation).toBeNull();
      expect(box().queryByRole("button", { name: "Pause" }), situation).toBeNull();
      cleanup();
    }
  });

  it("says where the question it answers is", () => {
    const { rerender } = renderBox({ situation: "question", question: { label: "4-1", decisions: [] }, where: "below" });
    expect(hint()).toBe("Answers the question below");
    rerender({ situation: "question", question: { label: "4-1", decisions: [] }, where: "above" });
    expect(hint()).toBe("Answers the question above");
  });

  it("keeps what is typed when the task's situation changes under it", () => {
    const { rerender } = renderBox({ situation: "working", where: "below" });
    type("half a sentence");
    rerender({ situation: "question", question: { label: "4-1", decisions: [] }, where: "below" });
    expect(text().value).toBe("half a sentence");
    expect(buttons()).toEqual(["Send", "Approve", "Close task"]);
    rerender({ situation: "notRunning", where: "below" });
    expect(text().value).toBe("half a sentence");
    expect(hint()).toBe("Kept until the agent next runs");
  });

  it("approves without sending what is typed, which stays", async () => {
    renderBox({ situation: "question", question: { label: "4-1", decisions: [] }, where: "below" });
    type("a remark for after");
    fireEvent.click(button("Approve"));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/4/messages", body: { text: "Approved." } }]));
    expect(text().value).toBe("a remark for after");
  });

  it("forgets the choices made for a question once another one waits", () => {
    const decisions = [{ title: "Which", options: [{ label: "One" }, { label: "Two" }], recommended: 1 }];
    const { rerender } = renderBox({ situation: "question", question: { label: "4-1", decisions }, where: "below" });
    fireEvent.click(box().getByRole("radio", { name: /^Two/ }));
    expect((box().getByRole("radio", { name: /^Two/ }) as HTMLInputElement).checked).toBe(true);
    rerender({ situation: "question", question: { label: "4-2", decisions }, where: "below" });
    expect(box().getAllByRole("radio").filter((r) => (r as HTMLInputElement).checked)).toEqual([]);
  });

  it("forgets a confirmation to close once the task no longer waits", () => {
    const { rerender } = renderBox({ situation: "paused", where: "below" });
    fireEvent.click(button("Close task"));
    expect(screen.getByText("Close demo#4 as Done? Its agent will not be resumed.")).toBeTruthy();
    rerender({ situation: "notRunning", where: "below" });
    expect(screen.queryByText(/as Done\?/)).toBeNull();
    rerender({ situation: "paused", where: "below" });
    expect(buttons()).toEqual(["Send", "Close task"]);
  });

  it("shows a refusal as the daemon said it, keeping what was typed", async () => {
    renderBox({ situation: "working", where: "below" });
    refuseNext = { status: 409, error: "demo#4 is in attention, no agent is working." };
    fireEvent.click(button("Pause"));
    expect((await screen.findByRole("alert")).textContent).toBe("demo#4 is in attention, no agent is working.");
    type("stop");
    refuseNext = { status: 409, error: "demo#4 is closed." };
    fireEvent.click(button("Send now"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("demo#4 is closed."));
    expect(text().value).toBe("stop");
  });
});
