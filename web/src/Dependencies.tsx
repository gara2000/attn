import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { changeDependencies, type TaskCard, type TaskDetail } from "./api.js";
import { StateIcon, StateRef, stateName } from "./stateColour.js";
import { nameOf, taskNames, TaskNamesField } from "./TaskNamesField.js";

type Ref = TaskDetail["dependsOn"][number];

/** On a held task's card: the tasks it waits for, each with its state; a warning when one was dropped. Nothing when it is not held. */
export function HeldLine({ heldBy }: { heldBy: TaskCard["heldBy"] }) {
  if (heldBy.length === 0) return null;
  const dropped = heldBy.some((t) => t.state === "dropped");
  return (
    <p
      data-field="held"
      data-dropped={dropped || undefined}
      className={`mt-1.5 break-words text-xs ${dropped ? "rounded-(--radius-badge) bg-warn-soft px-1.5 py-0.5 text-warn-ink" : "text-ink-muted"}`}
    >
      {dropped && "⚠ "}depends on {heldBy.map((t, i) => (
        <span key={t.id}>
          {i > 0 && ", "}
          {nameOf(t)} <StateRef state={t.state} />
        </span>
      ))}
    </p>
  );
}

/** A task as a link, with its state; its first line on hover. The board's own choices ride along in the address. */
export function TaskLink({ task }: { task: Ref }) {
  const { search } = useLocation();
  return (
    <>
      <Link to={{ pathname: `/tasks/${task.id}`, search }} title={task.title} className="task-id text-link underline">
        {nameOf(task)}
      </Link>{" "}
      <StateRef state={task.state} />
    </>
  );
}

/**
 * A task as a row of the left column: its state's icon, its id in the link colour, its title (struck through when Dropped),
 * chips given by `extra`, its state's name, and an × while `remove` is given, shown with the row's hover or focus.
 * `handle` is the data attribute the tests and the flows find the row by.
 */
export function TaskRow({
  task,
  handle,
  extra,
  remove,
}: {
  task: Ref;
  handle: "data-depends-on" | "data-needed-by" | "data-slice";
  extra?: ReactNode;
  remove?: { onRemove: () => void; busy: boolean };
}) {
  const { search } = useLocation();
  return (
    <li {...{ [handle]: task.id }} className="group/row relative flex min-h-8 items-center gap-2 rounded-(--radius-control) px-2 text-[13px] hover:bg-sunken/70">
      <StateIcon state={task.state} />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {/* The link is the id, so its name stays "sameboard#3"; it is stretched over the row, whose title and state are beside it. */}
        <Link
          to={{ pathname: `/tasks/${task.id}`, search }}
          title={task.title}
          className="task-id shrink-0 rounded-(--radius-badge) text-link after:absolute after:inset-0 after:content-[''] hover:underline"
        >
          {nameOf(task)}
        </Link>
        <span className={`truncate ${task.state === "dropped" ? "font-semibold text-ink-muted line-through" : "text-ink-strong"}`}>{task.title}</span>
      </span>
      {extra}
      <span className="shrink-0 text-xs text-ink-muted">{stateName(task.state)}</span>
      {remove !== undefined && (
        <button
          type="button"
          aria-label={`Remove the dependency on ${nameOf(task)}`}
          title="Remove"
          disabled={remove.busy}
          onClick={remove.onRemove}
          className="reveal relative z-10 grid size-6 shrink-0 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-surface hover:text-danger-ink disabled:opacity-50"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </li>
  );
}

/** A small heading over a list of the left column's sections. */
export const Sub = ({ children }: { children: ReactNode }) => <h3 className="px-2 pb-0.5 pt-1.5 text-xs font-medium text-ink-muted">{children}</h3>;

/**
 * The Dependencies section: what the task depends on (each with an × while the task is open) and what needs it, a warning
 * when a dependency was dropped, "None yet." with neither, and the way to add one. A refused removal is said under the lists.
 */
export function DependencyList({ task, open }: { task: TaskDetail; open: boolean }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: number) => changeDependencies(task.id, { remove: [id] }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const dropped = task.dependsOn.filter((d) => d.state === "dropped");
  // A task that has started is never held, so a dropped dependency of one is no matter; nor of a closed one.
  const warns = dropped.length > 0 && (task.state === "backlog" || task.heldBy.length > 0);
  return (
    <>
      {task.dependsOn.length > 0 && (
        <>
          <Sub>Depends on</Sub>
          <ul>
            {task.dependsOn.map((d) => (
              <TaskRow key={d.id} task={d} handle="data-depends-on" {...(open && { remove: { onRemove: () => remove.mutate(d.id), busy: remove.isPending } })} />
            ))}
          </ul>
        </>
      )}
      {task.neededBy.length > 0 && (
        <>
          <Sub>Needed by</Sub>
          <ul>
            {task.neededBy.map((t) => (
              <TaskRow key={t.id} task={t} handle="data-needed-by" />
            ))}
          </ul>
        </>
      )}
      {warns && (
        <p data-field="dropped-dependency" className="mx-2 mt-1 break-normal rounded-(--radius-control) bg-warn-soft px-2 py-1 text-xs text-warn-ink">
          ⚠ {task.state === "backlog" ? "Depends on" : "Held by"} a dropped task: {dropped.map(nameOf).join(", ")}
          {task.state === "backlog" && ", so this task will not start when made Ready"}. Remove the dependency or drop this task.
        </p>
      )}
      {remove.error !== null && (
        <p role="alert" className="mx-2 mt-1 text-xs text-danger-ink">
          {remove.error.message}
        </p>
      )}
      {task.dependsOn.length === 0 && task.neededBy.length === 0 && <p className="px-2 py-1 text-[13px] text-ink-muted">None yet.</p>}
      {open && <AddDependency task={task} />}
    </>
  );
}

/** Add dependencies to an open task: a button, then a field. A refusal is shown as the daemon said it, and what was typed is kept. */
export function AddDependency({ task }: { task: TaskDetail }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const names = taskNames(text);
  const add = useMutation({
    mutationFn: () => changeDependencies(task.id, { add: names }),
    onSuccess: () => {
      setAdding(false);
      return queryClient.invalidateQueries();
    },
  });
  if (!adding) {
    return (
      <div className="mt-1 px-1">
        <button
          type="button"
          className="btn btn-quiet h-7 px-2 text-[13px]"
          onClick={() => {
            add.reset();
            setText("");
            setAdding(true);
          }}
        >
          <span aria-hidden="true">+</span> Add dependency
        </button>
      </div>
    );
  }
  const busy = add.isPending;
  return (
    <form
      aria-label={`Add a dependency to ${nameOf(task)}`}
      className="mt-2 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && names.length > 0) add.mutate();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <TaskNamesField
          label="Depends on"
          className="field min-w-0 flex-1 py-1 text-[13px]"
          value={text}
          onChange={setText}
          project={task.project}
          exclude={[task.id, ...task.dependsOn.map((d) => d.id)]}
          disabled={busy}
          autoFocus
        />
        <button
          type="submit"
          className="btn btn-primary h-7 px-2.5 text-[13px]"
          disabled={busy || names.length === 0}
        >
          Add
        </button>
        <button type="button" className="btn btn-quiet h-7 px-2 text-[13px]" disabled={busy} onClick={() => setAdding(false)}>
          Cancel
        </button>
        {(task.state === "doing" || task.state === "attention" || task.state === "failed") && (
          <span className="text-xs text-ink-muted">This task has started, so a dependency does not hold it.</span>
        )}
      </div>
      {add.error !== null && (
        <p role="alert" className="text-xs text-danger-ink">
          {add.error.message}
        </p>
      )}
    </form>
  );
}
