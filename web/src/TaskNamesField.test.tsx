import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { tasksQuery, type TaskCard } from "./api.js";
import { TaskNamesField } from "./TaskNamesField.js";

afterEach(cleanup);

const task = { id: 5, project: "demo", state: "doing", title: "Five" } as TaskCard;

describe("TaskNamesField's suggestions", () => {
  it("measures against a column that scrolls by a responsive class, and re-measures when it scrolls", () => {
    const client = new QueryClient();
    client.setQueryData(tasksQuery().queryKey, [task]);
    render(
      <QueryClientProvider client={client}>
        <div data-testid="column" className="lg:overflow-y-auto" style={{ overflowY: "auto" }}>
          <TaskNamesField className="" value="5" onChange={() => {}} project="demo" label="Dep" />
        </div>
      </QueryClientProvider>,
    );
    const column = screen.getByTestId("column");
    const spy = vi.spyOn(column, "getBoundingClientRect");
    fireEvent.focus(screen.getByLabelText("Dep"));
    fireEvent.change(screen.getByLabelText("Dep"), { target: { value: "5" } });
    const before = spy.mock.calls.length;
    fireEvent.scroll(column);
    expect(spy.mock.calls.length).toBeGreaterThan(before);
    expect(screen.getByRole("listbox").className).not.toContain("w-96");
  });
});
