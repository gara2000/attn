import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ComponentProps } from "react";
import { MAX_PDF_BYTES, MAX_PICTURE_BYTES, attachmentRefusal } from "../../src/core/attachments.js";
import { MessageBox } from "./MessageBox.js";
import { asksToStay, Guarded } from "./guarded.js";
import { clearField, fieldReady, fieldText, pressKey, typeInto } from "./typing.js";

/** Every POST the box made, and the refusal to answer the next one with. */
let posts: { path: string; body: unknown }[];
let refuseNext: { status: number; error: string } | undefined;
/** When set, the next POST waits for it. */
let hold: Promise<void> | undefined;

beforeEach(() => {
  posts = [];
  refuseNext = undefined;
  hold = undefined;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    posts.push({ path, body: JSON.parse(String(init.body)) });
    await hold;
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

/** The box of demo#4, once its field is made; `rerender` gives it new props, as a refetch of the task does. */
async function renderBox(props: Props) {
  const client = new QueryClient();
  const at = (p: Props) => (
    <QueryClientProvider client={client}>
      <Guarded>
        <MessageBox task={{ id: 4, project: "demo" }} {...p} />
      </Guarded>
    </QueryClientProvider>
  );
  const view = render(at(props));
  await fieldReady(await screen.findByRole("textbox"));
  return { rerender: (p: Props) => view.rerender(at(p)) };
}

const box = () => within(screen.getByRole("form", { name: "Message to demo#4" }));
const text = () => box().getByRole("textbox");
/** What the box holds, typed anew: emptied, then typed through the shared helper. */
const type = async (value: string) => {
  await clearField(text());
  await typeInto(text(), value);
};
const typed = () => fieldText(text());
const button = (name: string) => box().getByRole("button", { name }) as HTMLButtonElement;
const buttons = () => box().getAllByRole("button").map((b) => b.textContent);
const hint = () => screen.getByRole("form").querySelector("[data-field=hint]")?.textContent;

describe("the message box", () => {
  it("sends a message to a working agent with Send, then is empty and ready for the next", async () => {
    await renderBox({ situation: "working", where: "below" });
    expect(hint()).toBe("The agent gets this when its current action ends");
    expect(button("Send").disabled).toBe(true);
    expect(button("Send now").disabled).toBe(true);
    expect(asksToStay()).toBe(false);
    await type("skip the second sleep");
    // Words not sent are asked about before the page goes; sent, they are not.
    expect(asksToStay()).toBe(true);
    fireEvent.click(button("Send"));
    await waitFor(() => expect(typed()).toBe(""));
    expect(asksToStay()).toBe(false);
    expect(posts).toEqual([{ path: "/api/tasks/4/messages", body: { text: "skip the second sleep" } }]);
  });

  it("sends now, cutting in on the agent, without asking to confirm", async () => {
    await renderBox({ situation: "working", where: "below" });
    await type("write early instead");
    fireEvent.click(button("Send now"));
    await waitFor(() => expect(typed()).toBe(""));
    expect(posts).toEqual([{ path: "/api/tasks/4/messages", body: { text: "write early instead", now: true } }]);
  });

  it("pauses without asking to confirm and without text, keeping what is typed", async () => {
    await renderBox({ situation: "working", where: "below" });
    expect(button("Pause").disabled).toBe(false);
    await type("a thought for later");
    fireEvent.click(button("Pause"));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/4/pause", body: {} }]));
    expect(typed()).toBe("a thought for later");
  });

  it("says the agent is being paused, and offers neither Send now nor Pause meanwhile", async () => {
    await renderBox({ situation: "pausing", where: "below" });
    expect(hint()).toBe("Kept until the agent next runs");
    expect(buttons()).toEqual(["Send"]);
    expect(screen.getByText("Pausing…")).toBeTruthy();
  });

  it("offers Send now and Pause only while the agent works", async () => {
    for (const situation of ["notRunning", "paused", "question", "pausing"] as const) {
      await renderBox({ situation, question: situation === "question" ? { label: "4-1", decisions: [], kind: "question" } : undefined, where: "below" });
      expect(box().queryByRole("button", { name: "Send now" }), situation).toBeNull();
      expect(box().queryByRole("button", { name: "Pause" }), situation).toBeNull();
      cleanup();
    }
  });

  it("pins its row of buttons only when asked to, the Close confirmation in it too", async () => {
    const actions = () => screen.getByRole("form").querySelector<HTMLElement>("[data-field=actions]")!;
    const { rerender } = await renderBox({ situation: "paused", where: "below" });
    expect(actions().className).toBe("");
    expect(within(actions()).getByRole("button", { name: "Close task" })).toBeTruthy();
    rerender({ situation: "paused", where: "below", pinActions: true });
    expect(actions().classList.contains("lg:sticky")).toBe(true);
    fireEvent.click(button("Close task"));
    expect(within(actions()).getByRole("group", { name: "Close demo#4" })).toBeTruthy();
  });

  it("says where the question it answers is", async () => {
    const { rerender } = await renderBox({ situation: "question", question: { label: "4-1", decisions: [], kind: "question" }, where: "below" });
    expect(hint()).toBe("Answers the question below");
    rerender({ situation: "question", question: { label: "4-1", decisions: [], kind: "question" }, where: "above" });
    expect(hint()).toBe("Answers the question above");
  });

  it("keeps what is typed when the task's situation changes under it", async () => {
    const { rerender } = await renderBox({ situation: "working", where: "below" });
    await type("half a sentence");
    rerender({ situation: "question", question: { label: "4-1", decisions: [], kind: "question" }, where: "below" });
    expect(typed()).toBe("half a sentence");
    expect(buttons()).toEqual(["Close task", "Approve", "Send"]);
    rerender({ situation: "notRunning", where: "below" });
    expect(typed()).toBe("half a sentence");
    expect(hint()).toBe("Kept until the agent next runs");
  });

  it("approves without sending what is typed, which stays", async () => {
    await renderBox({ situation: "question", question: { label: "4-1", decisions: [], kind: "question" }, where: "below" });
    await type("a remark for after");
    fireEvent.click(button("Approve"));
    await waitFor(() => expect(posts).toEqual([{ path: "/api/tasks/4/messages", body: { text: "Approved." } }]));
    expect(typed()).toBe("a remark for after");
  });

  it("forgets the choices made for a question once another one waits", async () => {
    const decisions = [{ title: "Which", options: [{ label: "One" }, { label: "Two" }], recommended: 1 }];
    const { rerender } = await renderBox({ situation: "question", question: { label: "4-1", decisions, kind: "question" }, where: "below" });
    fireEvent.click(box().getByRole("radio", { name: /^Two/ }));
    expect((box().getByRole("radio", { name: /^Two/ }) as HTMLInputElement).checked).toBe(true);
    rerender({ situation: "question", question: { label: "4-2", decisions, kind: "question" }, where: "below" });
    expect(box().getAllByRole("radio").filter((r) => (r as HTMLInputElement).checked)).toEqual([]);
  });

  it("forgets a confirmation to close once the task no longer waits", async () => {
    const { rerender } = await renderBox({ situation: "paused", where: "below" });
    fireEvent.click(button("Close task"));
    expect(screen.getByText("Close demo#4 as Done? Its agent will not be resumed.")).toBeTruthy();
    rerender({ situation: "notRunning", where: "below" });
    expect(screen.queryByText(/as Done\?/)).toBeNull();
    rerender({ situation: "paused", where: "below" });
    expect(buttons()).toEqual(["Close task", "Send"]);
  });

  it("on a plain question leads with Send, disabled until something is typed, Approve beside it", async () => {
    await renderBox({ situation: "question", question: { label: "4-1", decisions: [], kind: "question" }, where: "above" });
    expect(buttons()).toEqual(["Close task", "Approve", "Send"]);
    expect(button("Send").disabled).toBe(true);
    expect(button("Send").classList.contains("btn-primary")).toBe(true);
    expect(button("Approve").classList.contains("btn-primary")).toBe(false);
    expect(button("Approve").title).toBe('Sends "Approved."');
    expect(button("Send").title).toBe("Send (⌘↵ or Ctrl+Enter)");
    await type("tea");
    expect(button("Send").disabled).toBe(false);
  });

  it.each(["plan", "handback"] as const)("on a %s leads with Approve and shows no Send until something is typed", async (kind) => {
    await renderBox({ situation: "question", question: { label: "4-1", decisions: [], kind }, where: "above" });
    expect(buttons()).toEqual(["Close task", "Approve"]);
    expect(button("Approve").classList.contains("btn-primary")).toBe(true);
    // Cmd+Enter sends only what Send would: nothing, never Approved.
    await pressKey(text(), "Enter", { metaKey: true });
    expect(posts).toEqual([]);
    await type("one thing first");
    expect(buttons()).toEqual(["Close task", "Approve", "Send"]);
    expect(button("Send").classList.contains("btn-primary")).toBe(true);
    expect(button("Approve").classList.contains("btn-primary")).toBe(false);
    await type("   ");
    expect(buttons()).toEqual(["Close task", "Approve"]);
  });

  it("leads with Accept all recommended while nothing is chosen, counting the choices, and with Send once one is", async () => {
    const decisions = [
      { title: "Which", options: [{ label: "One", detail: "The first" }, { label: "Two" }], recommended: 1 },
      { title: "When", options: [{ label: "Now" }, { label: "Later", detail: "Wait on the page" }], recommended: 1 },
    ];
    await renderBox({ situation: "question", question: { label: "4-1", decisions, kind: "plan" }, where: "above" });
    const counter = () => screen.getByRole("form").querySelector("[data-field=chosen]")?.textContent;
    expect(buttons()).toEqual(["Close task", "Accept all recommended"]);
    expect(button("Accept all recommended").classList.contains("btn-primary")).toBe(true);
    expect(button("Accept all recommended").title).toBe("Sends every recommended option");
    expect(counter()).toBe("0 of 2 chosen");
    fireEvent.click(box().getByRole("radio", { name: /^Two/ }));
    expect(counter()).toBe("1 of 2 chosen");
    expect(buttons()).toEqual(["Close task", "Accept all recommended", "Send"]);
    expect(button("Send").disabled).toBe(true);
    expect(button("Send").classList.contains("btn-primary")).toBe(true);
    // The radio's spoken name keeps its label, its mark and its detail apart.
    expect(box().getByRole("radio", { name: "One recommended The first" })).toBeTruthy();
    expect(box().getByRole("radio", { name: "Two" })).toBeTruthy();
    expect(box().getByRole("radio", { name: "Later Wait on the page" })).toBeTruthy();
    // The detail is on the option's line, after its label.
    expect(box().getByRole("radio", { name: /^One/ }).closest("label")?.querySelector("[data-field=detail]")?.textContent).toBe("The first");
  });

  it("leads with Send, disabled until typed, on a lead's waiting ask", async () => {
    await renderBox({ situation: "question", question: { label: "4-1", decisions: [], kind: "waiting" }, where: "above", approve: false });
    expect(buttons()).toEqual(["Close task", "Send"]);
    expect(button("Send").disabled).toBe(true);
  });

  it("confirms Close task with Cancel first and focused; Cancel or Escape gives the focus back to Close task", async () => {
    await renderBox({ situation: "question", question: { label: "4-1", decisions: [], kind: "plan" }, where: "above" });
    fireEvent.click(button("Close task"));
    const confirm = box().getByRole("group", { name: "Close demo#4" });
    expect(confirm.textContent).toContain("Close demo#4 as Done? Its agent will not be resumed.");
    expect(buttons()).toEqual(["Cancel", "Close as Done"]);
    expect(document.activeElement).toBe(button("Cancel"));
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(button("Close task")));
    fireEvent.click(button("Close task"));
    fireEvent.keyDown(button("Cancel"), { key: "Escape" });
    expect(box().queryByRole("group", { name: "Close demo#4" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button("Close task")));
    expect(posts).toEqual([]);
  });

  it("shows a refusal as the daemon said it, keeping what was typed", async () => {
    await renderBox({ situation: "working", where: "below" });
    refuseNext = { status: 409, error: "demo#4 is in attention, no agent is working." };
    fireEvent.click(button("Pause"));
    expect((await screen.findByRole("alert")).textContent).toBe("demo#4 is in attention, no agent is working.");
    await type("stop");
    refuseNext = { status: 409, error: "demo#4 is closed." };
    fireEvent.click(button("Send now"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("demo#4 is closed."));
    expect(typed()).toBe("stop");
  });
});

describe("the box's field", () => {
  /** The box with its draft held by a caller, as the task page holds it; `held()` is the caller's draft. */
  function Holder({ initial }: { initial: string }) {
    const [draft, setDraft] = useState(initial);
    return (
      <>
        <MessageBox task={{ id: 4, project: "demo" }} situation="working" where="below" draft={[draft, setDraft]} />
        <output data-testid="held">{draft}</output>
        <button type="button" onClick={() => setDraft("**kept** on return")}>
          Restore
        </button>
      </>
    );
  }
  const held = () => screen.getByTestId("held").textContent;

  it("sends on Cmd+Enter and on Ctrl+Enter, leaving the box empty", async () => {
    await renderBox({ situation: "working", where: "below" });
    await type("**first**");
    await pressKey(text(), "Enter", { metaKey: true });
    await waitFor(() => expect(typed()).toBe(""));
    await type("second");
    await pressKey(text(), "Enter", { ctrlKey: true });
    await waitFor(() => expect(posts).toHaveLength(2));
    await waitFor(() => expect(typed()).toBe(""));
    expect(posts.map((p) => p.body)).toEqual([{ text: "**first**" }, { text: "second" }]);
  });

  it("makes a new paragraph or list item on Enter alone, sending nothing", async () => {
    await renderBox({ situation: "working", where: "below" });
    await type("one\n- item\nnext item");
    await pressKey(text(), "Enter");
    expect(text().querySelectorAll("li")).toHaveLength(3);
    expect(text().querySelectorAll(":scope > p")).toHaveLength(1);
    expect(posts).toEqual([]);
  });

  it("makes a line break on Shift+Enter, sending nothing", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Holder initial="" />
      </QueryClientProvider>,
    );
    const field = await screen.findByRole("textbox");
    await typeInto(field, "line one");
    await pressKey(field, "Enter", { shiftKey: true });
    await typeInto(field, "line two");
    expect(field.querySelectorAll("p")).toHaveLength(1);
    expect(field.querySelector("p br")).not.toBeNull();
    expect(held()).toBe("line one\\\nline two");
    expect(posts).toEqual([]);
  });

  it("cannot be typed in while a send is pending", async () => {
    await renderBox({ situation: "working", where: "below" });
    await type("go");
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    fireEvent.click(button("Send"));
    await waitFor(() => expect(text().getAttribute("contenteditable")).toBe("false"));
    expect(text().getAttribute("aria-disabled")).toBe("true");
    release();
    await waitFor(() => expect(text().getAttribute("contenteditable")).toBe("true"));
    expect(typed()).toBe("");
  });

  it("gives what is typed to its caller as Markdown, and shows a text its caller sets", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Holder initial="a *kept* draft" />
      </QueryClientProvider>,
    );
    const field = await screen.findByRole("textbox");
    await fieldReady(field);
    expect(field.querySelector("em")?.textContent).toBe("kept");
    await clearField(field);
    await typeInto(field, "# Plan\n**bold**");
    expect(held()).toBe("# Plan\n\n**bold**");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(field.querySelector("strong")?.textContent).toBe("kept"));
    expect(fieldText(field)).toBe("kept on return");
    expect(held()).toBe("**kept** on return");
  });

  it("is a textbox named as the message, the note or the comment it holds, with its placeholder while empty", async () => {
    await renderBox({ situation: "working", where: "below" });
    const message = screen.getByRole("textbox", { name: "Your message to demo#4" });
    expect(message.getAttribute("aria-multiline")).toBe("true");
    expect(message.getAttribute("data-placeholder")).toBe("Your message");
    expect(message.classList.contains("is-empty")).toBe(true);
    await type("x");
    expect(message.classList.contains("is-empty")).toBe(false);
    cleanup();
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <MessageBox task={{ id: 4, project: "demo" }} situation="notRunning" where="below" note />
      </QueryClientProvider>,
    );
    const note = await screen.findByRole("textbox", { name: "Your note on demo#4" });
    await fieldReady(note);
    expect(note.getAttribute("data-placeholder")).toBe("Your note");
    cleanup();
    const decisions = [{ title: "Which", options: [{ label: "One" }, { label: "Two" }] }];
    render(
      <QueryClientProvider client={client}>
        <MessageBox task={{ id: 4, project: "demo" }} situation="question" question={{ label: "4-1", decisions, kind: "question" }} where="below" />
      </QueryClientProvider>,
    );
    const comment = await screen.findByRole("textbox", { name: "Your comment on ask 4-1" });
    await fieldReady(comment);
    expect(comment.getAttribute("data-placeholder")).toBe("Comment (optional)");
  });
});

describe("attaching files", () => {
  const picker = () => screen.getByLabelText("Attach files") as HTMLInputElement;
  const pick = (...files: File[]) => act(async () => void fireEvent.change(picker(), { target: { files } }));
  const listed = () => [...box().queryAllByRole("listitem")].map((li) => li.getAttribute("data-attachment")).filter((n) => n !== null);
  const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "shot.png", { type: "image/png" });
  const pdf = () => new File(["%PDF-1.4"], "spec.pdf", { type: "application/pdf" });

  it("offers to pick pictures and PDFs, lists the files picked by name, each removable, and is not one of the box's buttons", async () => {
    await renderBox({ situation: "working", where: "below" });
    expect(picker().type).toBe("file");
    expect(picker().multiple).toBe(true);
    expect(picker().accept).toBe("image/png,image/jpeg,image/gif,image/webp,application/pdf");
    expect(listed()).toEqual([]);
    await pick(png(), pdf());
    expect(listed()).toEqual(["shot.png", "spec.pdf"]);
    expect(buttons()).toEqual(["×", "×", "Pause", "Send now", "Send"]);
    fireEvent.click(button("Remove shot.png"));
    expect(listed()).toEqual(["spec.pdf"]);
  });

  it("sends the files in base64 with the text, then forgets them with it", async () => {
    await renderBox({ situation: "working", where: "below" });
    await pick(png(), pdf());
    await type("see these");
    fireEvent.click(button("Send"));
    await waitFor(() => expect(typed()).toBe(""));
    expect(posts).toEqual([
      {
        path: "/api/tasks/4/messages",
        body: {
          text: "see these",
          attachments: [
            { name: "shot.png", data: btoa("\x89PNG\r\n\x1a\n") },
            { name: "spec.pdf", data: btoa("%PDF-1.4") },
          ],
        },
      },
    ]);
    expect(listed()).toEqual([]);
  });

  it("sends them with Send now, and with the choices of an ask's decisions", async () => {
    await renderBox({ situation: "working", where: "below" });
    await pick(png());
    await type("now");
    fireEvent.click(button("Send now"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ text: "now", now: true, attachments: [{ name: "shot.png", data: btoa("\x89PNG\r\n\x1a\n") }] });
    cleanup();
    await renderBox({
      situation: "question",
      where: "above",
      question: { label: "4-1", kind: "question", decisions: [{ title: "Which", options: [{ label: "A" }, { label: "B" }], recommended: 1 }] },
    });
    await pick(pdf());
    fireEvent.click(button("Accept all recommended"));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.body).toEqual({ picks: "recommended", ask: "4-1", attachments: [{ name: "spec.pdf", data: btoa("%PDF-1.4") }] });
  });

  it("shows a refusal as said, keeping the text and the files; Approve sends its answer without them", async () => {
    await renderBox({ situation: "question", where: "above", question: { label: "4-1", decisions: [], kind: "question" } });
    await pick(png());
    await type("look");
    refuseNext = { status: 400, error: "shot.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content. Nothing was sent." };
    fireEvent.click(button("Send"));
    await waitFor(() => expect(box().getByRole("alert").textContent).toContain("judged by its content"));
    expect(typed()).toBe("look");
    expect(listed()).toEqual(["shot.png"]);
    fireEvent.click(button("Approve"));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.body).toEqual({ text: "Approved." });
    expect(listed()).toEqual(["shot.png"]);
  });
  describe("pasted and dropped", () => {
    const flush = () => act(async () => {});
    const clipboard = (files: File[], plain = "") => ({ files, types: files.length ? ["Files"] : ["text/plain"], getData: (t: string) => (t === "text/plain" ? plain : "") });
    const paste = async (files: File[], plain = "") => {
      const event = createEvent.paste(text(), { clipboardData: clipboard(files, plain) });
      await act(async () => void fireEvent(text(), event));
      return event;
    };
    const drop = async (files: File[]) => {
      const dataTransfer = { files, types: ["Files"] };
      const over = createEvent.dragOver(box().getByRole("textbox"), { dataTransfer });
      fireEvent(box().getByRole("textbox"), over);
      const event = createEvent.drop(box().getByRole("textbox"), { dataTransfer });
      await act(async () => void fireEvent(box().getByRole("textbox"), event));
      return { over, event };
    };
    const refusals = () => [...document.querySelectorAll("[data-field=attachment-refusals] li")].map((li) => li.textContent);

    it("adds a pasted picture under a name of the page's own, and leaves a paste of text alone", async () => {
      await renderBox({ situation: "working", where: "below" });
      const event = await paste([new File([png()], "image.png", { type: "image/png" })]);
      expect(event.defaultPrevented).toBe(true);
      await paste([new File([png()], "image.png", { type: "image/png" })]);
      expect(listed()).toEqual(["Pasted picture 1.png", "Pasted picture 2.png"]);
      expect(typed()).toBe("");
      // A paste of text is the editor's: pasted into the box, no file added (the editor prevents the browser's own paste).
      await paste([], "just words");
      expect(typed()).toBe("just words");
      expect(listed()).toHaveLength(2);
      await flush();
    });

    it("adds dropped files", async () => {
      await renderBox({ situation: "working", where: "below" });
      const { over, event } = await drop([pdf(), png()]);
      expect(over.defaultPrevented).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(listed()).toEqual(["spec.pdf", "shot.png"]);
    });

    it("leaves a drop of dragged text to the browser", async () => {
      // Around the box: inside it, dragged text is the editor's to drop.
      await renderBox({ situation: "working", where: "below" });
      const around = screen.getByRole("form").querySelector("[data-field=hint]")!;
      const dataTransfer = { files: [], types: ["text/plain"] };
      const over = createEvent.dragOver(around, { dataTransfer });
      fireEvent(around, over);
      const drop = createEvent.drop(around, { dataTransfer });
      fireEvent(around, drop);
      expect(over.defaultPrevented).toBe(false);
      expect(drop.defaultPrevented).toBe(false);
    });

    it("keeps the page when files are dropped while sending, and adds nothing", async () => {
      await renderBox({ situation: "working", where: "below" });
      await pick(png());
      await type("go");
      let release!: () => void;
      hold = new Promise((resolve) => (release = resolve));
      fireEvent.click(button("Send"));
      await waitFor(() => expect(posts).toHaveLength(1));
      const { over, event } = await drop([pdf()]);
      expect(over.defaultPrevented).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(listed()).toEqual(["shot.png"]);
      release();
      await waitFor(() => expect(listed()).toEqual([]));
    });

    it("refuses in the box, in the daemon's words, a wrong kind, a picture over 5 MB and a PDF over its limit", async () => {
      await renderBox({ situation: "working", where: "below" });
      await drop([new File(["plain"], "notes.png", { type: "image/png" })]);
      expect(refusals()).toEqual(["notes.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content."]);
      expect(listed()).toEqual([]);
      const big = new File([png(), new Uint8Array(MAX_PICTURE_BYTES)], "big.png", { type: "image/png" });
      await drop([big]);
      expect(refusals()).toEqual(["big.png is over 5 MB, the limit for a picture (it is 5.0 MB)."]);
      const long = new File(["%PDF-1.4", new Uint8Array(MAX_PDF_BYTES)], "long.pdf", { type: "application/pdf" });
      await drop([long]);
      expect(refusals()).toEqual([attachmentRefusal("long.pdf", new TextEncoder().encode("%PDF-1.4"), long.size)]);
      expect(refusals()[0]).toMatch(/^long\.pdf is over \d+ MB, the limit for a PDF /);
      expect(listed()).toEqual([]);
    });

    it("refuses a pasted file the same way", async () => {
      await renderBox({ situation: "working", where: "below" });
      await paste([new File(["plain"], "image.png", { type: "image/png" })]);
      expect(refusals()).toEqual(["Pasted picture 1.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content."]);
    });

    it("says a sixth file once, with the real count, and never holds more than five, even for offers made together", async () => {
      await renderBox({ situation: "working", where: "below" });
      await drop([png(), png(), png(), png(), png(), png(), png(), png()]);
      expect(listed()).toHaveLength(5);
      expect(refusals()).toEqual(["A message carries at most 5 attachments; this one has 8."]);
      await pick(png());
      expect(refusals()).toEqual(["A message carries at most 5 attachments; this one has 6."]);
      // Two offers at once on a box with room for one more.
      fireEvent.click(box().getAllByRole("button", { name: "Remove shot.png" })[0]!);
      fireEvent.click(box().getAllByRole("button", { name: "Remove shot.png" })[0]!);
      await act(async () => {
        fireEvent.change(picker(), { target: { files: [png(), png()] } });
        fireEvent.change(picker(), { target: { files: [pdf(), pdf()] } });
      });
      expect(listed()).toHaveLength(5);
    });

    it("refuses a file that cannot be read and keeps the others", async () => {
      await renderBox({ situation: "working", where: "below" });
      const folder = new File([], "Folder", { type: "" });
      vi.spyOn(folder, "slice").mockReturnValue({ arrayBuffer: () => Promise.reject(new Error("is a directory")) } as unknown as Blob);
      await drop([folder, pdf()]);
      expect(refusals()).toEqual(["Folder could not be read."]);
      expect(listed()).toEqual(["spec.pdf"]);
    });

    it("clears the refusals at any send, and names pasted pictures again from 1 for the next message", async () => {
      await renderBox({ situation: "working", where: "below" });
      await drop([new File(["plain"], "notes.png", { type: "image/png" })]);
      await paste([new File([png()], "image.png", { type: "image/png" })]);
      expect(listed()).toEqual(["Pasted picture 1.png"]);
      await type("one");
      fireEvent.click(button("Send"));
      await waitFor(() => expect(listed()).toEqual([]));
      await drop([new File(["plain"], "notes.png", { type: "image/png" })]);
      await type("two");
      fireEvent.click(button("Send"));
      await waitFor(() => expect(refusals()).toEqual([]));
      await paste([new File([png()], "image.png", { type: "image/png" })]);
      expect(listed()).toEqual(["Pasted picture 1.png"]);
    });

    it("keeps the name a pasted file came with", async () => {
      await renderBox({ situation: "working", where: "below" });
      await paste([new File([pdf()], "Report.pdf", { type: "application/pdf" }), new File([png()], "Holiday.png", { type: "image/png" })]);
      expect(listed()).toEqual(["Report.pdf", "Holiday.png"]);
    });
  });
});
