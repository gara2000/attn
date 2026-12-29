import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Activity, useActivity } from "./Activity.js";
import type { ActivityResponse, Block } from "./api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setTabHidden(false);
});

/** One answer of the fake route: an answer at once, a failure (the connection lost), or an answer the test gives later (held). */
type Step = { answer: ActivityResponse } | { fail: true } | { held: Promise<ActivityResponse> };

interface Request {
  after: string | null;
  signal: AbortSignal;
}

/**
 * A fake of `GET /api/tasks/<n>/activity`: each request takes the next step; a request with no step left is held until aborted.
 * Every request is recorded with its `after` and its signal.
 */
function fakeRoute(steps: Step[]) {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "http://127.0.0.1");
    expect(url.pathname).toBe("/api/tasks/12/activity");
    const signal = init.signal!;
    requests.push({ after: url.searchParams.get("after"), signal });
    const step = steps.shift();
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
      if (step === undefined) return;
      if ("fail" in step) return reject(new TypeError("Failed to fetch"));
      if ("held" in step) return void step.held.then((a) => resolve(Response.json(a)));
      resolve(Response.json(step.answer));
    });
  });
  return { requests, steps };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const answer = (run: number | null, given: number, blocks: Block[], doing: boolean): { answer: ActivityResponse } => ({
  answer: { run, position: run === null ? null : `${run}.${given}`, doing, blocks },
});

const START: Block = { kind: "run-start", text: "Run started · model haiku" };
const SAID: Block = { kind: "text", text: "Looking at the files." };
const ACTION: Block = { kind: "action", text: "Bash ls -la", tool: "Bash" };
const FAILURE: Block = { kind: "failure", text: "Read notes/missing.md failed\n<tool_use_error>File does not exist.</tool_use_error>" };
const END: Block = { kind: "run-end", text: "Run ended · 12s · $0.01", ok: true };
const INTERRUPTED: Block = { kind: "interrupted", text: "Interrupted by you · 3s" };

const rows = () => [...document.querySelectorAll<HTMLElement>("ol[aria-label=Activity] li")];
const kinds = () => rows().map((r) => r.dataset.block);
const texts = () => rows().map((r) => r.children[1]!.textContent);
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

function setTabHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** The hook alone, its timings shortened, its state written out for the test. */
function Harness({ doing, on }: { doing: boolean; on: boolean }) {
  const state = useActivity(12, doing, on, { retryMs: 30, startWaitMs: 60 });
  return <pre data-testid="state">{JSON.stringify({ ...state, blocks: state.blocks.map((b) => b.text) })}</pre>;
}
const state = () => JSON.parse(screen.getByTestId("state").textContent!) as { run: number | null; blocks: string[]; loaded: boolean; doing: boolean; failing: boolean };

describe("the Activity view's blocks", () => {
  it.each([
    ["run-start", START, "▶"],
    ["text", SAID, ""],
    ["action", ACTION, "→"],
    ["failure", FAILURE, "✗"],
    ["run-end", END, "■"],
    ["interrupted", INTERRUPTED, "⏸"],
  ] as const)("shows a %s block as text, with its mark as task watch prints it", async (kind, block, mark) => {
    fakeRoute([answer(5, 1, [block], false), answer(5, 1, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    await waitFor(() => expect(kinds()).toEqual([kind]));
    const [row] = rows();
    expect(row!.children[0]!.textContent).toBe(mark);
    expect(row!.children[0]!.getAttribute("aria-hidden")).toBe("true");
    // React text, every line kept: a failure's lines are one block's.
    expect(row!.children[1]!.textContent).toBe(block.text);
    expect(row!.children[1]!.className).toContain("whitespace-pre-wrap");
  });

  it("marks a run that ended in an error with a cross, in the danger colour", async () => {
    fakeRoute([answer(5, 1, [{ kind: "run-end", text: "Run failed · 2s", ok: false }], false), answer(5, 1, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-end"]));
    expect(rows()[0]!.dataset.failed).toBe("true");
    expect(rows()[0]!.children[0]!.textContent).toBe("✗");
    expect(rows()[0]!.children[1]!.className).toContain("text-danger-ink");
  });

  it("renders no Markdown or HTML from the agent's text", async () => {
    fakeRoute([answer(5, 1, [{ kind: "text", text: "**bold** and <b>tag</b>\n- item" }], false), answer(5, 1, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    await waitFor(() => expect(texts()).toEqual(["**bold** and <b>tag</b>\n- item"]));
    expect(document.querySelector("ol[aria-label=Activity] b, ol[aria-label=Activity] strong, ol[aria-label=Activity] ul")).toBeNull();
  });
});

describe("a task not Doing", () => {
  it("shows its last run to its run-end line, asking again only while answers bring blocks", async () => {
    const route = fakeRoute([answer(5, 3, [START, SAID, ACTION], false), answer(5, 4, [END], false), answer(5, 4, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text", "action", "run-end"]));
    await wait(100);
    expect(route.requests.map((r) => r.after)).toEqual([null, "5.3", "5.4"]);
  });

  it("shows an interrupted run to its interruption line", async () => {
    fakeRoute([answer(5, 3, [START, SAID, INTERRUPTED], false), answer(5, 3, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text", "interrupted"]));
  });

  it("reads a long run answered in several parts, each from the last one's position, none twice", async () => {
    const part = (n: number): Block[] => Array.from({ length: 3 }, (_, i) => ({ kind: "text", text: `line ${n * 3 + i}` }));
    const route = fakeRoute([answer(5, 3, part(0), false), answer(5, 6, part(1), false), answer(5, 9, part(2), false), answer(5, 9, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    await waitFor(() => expect(texts()).toEqual(Array.from({ length: 9 }, (_, i) => `line ${i}`)));
    await wait(100);
    expect(route.requests.map((r) => r.after)).toEqual([null, "5.3", "5.6", "5.9"]);
  });

  it("gets the run's last blocks with the request made after an answer that says the task left Doing", async () => {
    const left = deferred<ActivityResponse>();
    const route = fakeRoute([answer(5, 2, [START, SAID], true), { held: left.promise }, answer(5, 3, [END], false), answer(5, 3, [], false)]);
    render(<Activity taskId={12} doing shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text"]));
    // The held request ends as the task leaves Doing, before the log's last lines were read.
    await act(async () => left.resolve({ run: 5, position: "5.2", doing: false, blocks: [] }));
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text", "run-end"]));
    await wait(100);
    expect(route.requests.map((r) => r.after)).toEqual([null, "5.2", "5.2", "5.3"]);
  });

  it("says in one line that the agent has not run, asking once", async () => {
    const route = fakeRoute([answer(null, 0, [], false)]);
    render(<Activity taskId={12} doing={false} shown />);
    expect((await screen.findByText("The agent has not run on this task yet.")).tagName).toBe("P");
    await wait(100);
    expect(route.requests).toHaveLength(1);
    expect(document.querySelector("ol[aria-label=Activity]")).toBeNull();
  });

  it("asks nothing until the view is chosen", async () => {
    const route = fakeRoute([]);
    render(<Activity taskId={12} doing shown={false} />);
    await wait(50);
    expect(route.requests).toHaveLength(0);
  });
});

describe("following a Doing task", () => {
  it("adds the blocks of each held answer as they come, each request from the last position", async () => {
    const next = deferred<ActivityResponse>();
    const route = fakeRoute([answer(5, 2, [START, SAID], true), { held: next.promise }]);
    render(<Activity taskId={12} doing shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text"]));
    await act(async () => next.resolve({ run: 5, position: "5.4", doing: true, blocks: [ACTION, FAILURE] }));
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text", "action", "failure"]));
    await waitFor(() => expect(route.requests.map((r) => r.after)).toEqual([null, "5.2", "5.4"]));
  });

  it("waits before asking again while the run has not started in the log (run: null), never at once", async () => {
    const route = fakeRoute([answer(null, 0, [], true), answer(null, 0, [], true), answer(5, 1, [START], true)]);
    render(<Harness doing on />);
    await waitFor(() => expect(state().loaded).toBe(true));
    await wait(20);
    expect(route.requests).toHaveLength(1);
    await waitFor(() => expect(route.requests).toHaveLength(2));
    await wait(20);
    expect(route.requests).toHaveLength(2);
    await waitFor(() => expect(state().blocks).toEqual([START.text]));
    expect(route.requests.map((r) => r.after).slice(0, 3)).toEqual([null, null, null]);
  });

  it("stops when left and resumes from its position when chosen again, nothing lost or twice", async () => {
    const route = fakeRoute([answer(5, 2, [START, SAID], true)]);
    const view = render(<Harness doing on />);
    await waitFor(() => expect(state().blocks).toEqual([START.text, SAID.text]));
    await waitFor(() => expect(route.requests).toHaveLength(2));
    const held = route.requests[1]!;
    view.rerender(<Harness doing on={false} />);
    expect(held.signal.aborted).toBe(true);
    await wait(50);
    expect(route.requests).toHaveLength(2);
    route.steps.push(answer(5, 3, [ACTION], true));
    view.rerender(<Harness doing on />);
    await waitFor(() => expect(state().blocks).toEqual([START.text, SAID.text, ACTION.text]));
    expect(route.requests.map((r) => r.after).slice(0, 3)).toEqual([null, "5.2", "5.2"]);
  });

  it("stops while the tab is hidden and resumes from its position when it is shown", async () => {
    const route = fakeRoute([answer(5, 2, [START, SAID], true)]);
    render(<Activity taskId={12} doing shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text"]));
    await waitFor(() => expect(route.requests).toHaveLength(2));
    act(() => setTabHidden(true));
    expect(route.requests[1]!.signal.aborted).toBe(true);
    await wait(50);
    expect(route.requests).toHaveLength(2);
    route.steps.push(answer(5, 3, [ACTION], true));
    act(() => setTabHidden(false));
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text", "action"]));
    expect(route.requests[2]!.after).toBe("5.2");
  });

  it("retries a lost connection after a pause, from the same position, saying so meanwhile", async () => {
    const route = fakeRoute([answer(5, 2, [START, SAID], true), { fail: true }, answer(5, 3, [ACTION], true)]);
    render(<Harness doing on />);
    await waitFor(() => expect(state().failing).toBe(true));
    expect(route.requests).toHaveLength(2);
    await waitFor(() => expect(state().blocks).toEqual([START.text, SAID.text, ACTION.text]));
    expect(state().failing).toBe(false);
    expect(route.requests.map((r) => r.after).slice(0, 3)).toEqual([null, "5.2", "5.2"]);
  });

  it("says the connection was lost in the view while it retries", async () => {
    fakeRoute([answer(5, 2, [START, SAID], true), { fail: true }]);
    render(<Activity taskId={12} doing shown />);
    expect((await screen.findByText("Lost the connection to sameboard: trying again.")).getAttribute("role")).toBe("status");
    expect(kinds()).toEqual(["run-start", "text"]);
  });

  it("is not restarted by a new render with the same task, as the task's refetch at each change gives", async () => {
    const route = fakeRoute([answer(5, 2, [START, SAID], true)]);
    const view = render(<Harness doing on />);
    await waitFor(() => expect(route.requests).toHaveLength(2));
    view.rerender(<Harness doing on />);
    await wait(50);
    expect(route.requests).toHaveLength(2);
    expect(route.requests[1]!.signal.aborted).toBe(false);
  });

  it("asks again, from its position, when the task becomes Doing again after it stopped", async () => {
    const route = fakeRoute([answer(5, 2, [START, END], false), answer(5, 2, [], false)]);
    const view = render(<Harness doing={false} on />);
    await waitFor(() => expect(state().blocks).toEqual([START.text, END.text]));
    await wait(50);
    expect(route.requests).toHaveLength(2);
    view.rerender(<Harness doing on />);
    await waitFor(() => expect(route.requests).toHaveLength(3));
    expect(route.requests[2]!.after).toBe("5.2");
  });

  it("shows a new run from its start when one begins while the view is open", async () => {
    const next = deferred<ActivityResponse>();
    fakeRoute([answer(5, 3, [START, SAID, END], true), { held: next.promise }]);
    render(<Activity taskId={12} doing shown />);
    await waitFor(() => expect(kinds()).toEqual(["run-start", "text", "run-end"]));
    await act(async () =>
      next.resolve({ run: 900, position: "900.2", doing: true, blocks: [{ kind: "run-start", text: "Run started · model opus" }, { kind: "text", text: "A new run." }] }),
    );
    await waitFor(() => expect(texts()).toEqual(["Run started · model opus", "A new run."]));
  });
});
