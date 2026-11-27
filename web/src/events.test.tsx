import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { ConnectionMark } from "./ConnectionMark.js";
import { useEvents, type EventsOptions } from "./events.js";

/** Stands in for the browser's EventSource, which jsdom lacks. */
class FakeEventSource {
  static all: FakeEventSource[] = [];
  closed = false;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(name: string, listener: (e: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data = "") {
    act(() => this.listeners.get(name)?.forEach((l) => l(new MessageEvent(name, { data }))));
  }
  fail() {
    act(() => this.onerror?.());
  }
  static get latest() {
    return FakeEventSource.all.at(-1)!;
  }
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

function Page({ client, options }: { client: QueryClient; options: EventsOptions }) {
  return <ConnectionMark connection={useEvents(client, options)} />;
}

let client: QueryClient;
let reload: () => void;
const mark = () => screen.getByRole("status");

beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.useFakeTimers();
  client = new QueryClient();
  vi.spyOn(client, "invalidateQueries");
  reload = vi.fn();
  setHidden(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = () => render(<Page client={client} options={{ reload, retryMs: 2000 }} />);

describe("ConnectionMark", () => {
  it.each([
    ["connecting", "Connecting…"],
    ["connected", "Connected"],
    ["disconnected", "Connection to the daemon lost, trying again"],
  ] as const)("says %s", (connection, text) => {
    vi.useRealTimers();
    render(<ConnectionMark connection={connection} />);
    expect(mark().textContent).toBe(text);
    expect(mark().dataset.connection).toBe(connection);
  });
});

describe("useEvents", () => {
  it("is connected once the stream announces the build, and refetches on every change", () => {
    show();
    expect(FakeEventSource.latest.url).toBe("/api/events");
    expect(mark().dataset.connection).toBe("connecting");
    FakeEventSource.latest.emit("build", "switch 1 (a)");
    expect(mark().dataset.connection).toBe("connected");
    const before = vi.mocked(client.invalidateQueries).mock.calls.length;
    FakeEventSource.latest.emit("changed");
    expect(client.invalidateQueries).toHaveBeenCalledTimes(before + 1);
  });

  it("says the connection is lost, and recovers by itself, refetching", () => {
    show();
    const first = FakeEventSource.latest;
    first.emit("build", "switch 1 (a)");
    first.fail();
    expect(first.closed).toBe(true);
    expect(mark().dataset.connection).toBe("disconnected");
    act(() => void vi.advanceTimersByTime(2000));
    const second = FakeEventSource.latest;
    expect(second).not.toBe(first);
    vi.mocked(client.invalidateQueries).mockClear();
    second.emit("build", "switch 1 (a)");
    expect(mark().dataset.connection).toBe("connected");
    expect(client.invalidateQueries).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads the page when the daemon comes back as another build", () => {
    show();
    FakeEventSource.latest.emit("build", "switch 1 (a)");
    FakeEventSource.latest.fail();
    act(() => void vi.advanceTimersByTime(2000));
    FakeEventSource.latest.emit("build", "switch 1 (b)");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("closes the stream while the tab is hidden and reopens it when shown", () => {
    show();
    const first = FakeEventSource.latest;
    setHidden(true);
    expect(first.closed).toBe(true);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(FakeEventSource.all).toHaveLength(1);
    setHidden(false);
    expect(FakeEventSource.all).toHaveLength(2);
    expect(FakeEventSource.latest.closed).toBe(false);
  });

  it("closes the stream when the page goes away", () => {
    const { unmount } = show();
    unmount();
    expect(FakeEventSource.latest.closed).toBe(true);
  });
});
