import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { BUTTON, PLAIN } from "./AnswerBox.js";
import { changeDependencies, type TaskCard, type TaskDetail } from "./api.js";

type Ref = TaskDetail["dependsOn"][number];

const nameOf = (task: { id: number; project: string }) => `${task.project}#${task.id}`;

/** The task names typed in a field, separated by commas or spaces; what each names is the daemon's to say. */
export const taskNames = (text: string): string[] => text.split(/[\s,]+/).filter((name) => name !== "");

/** On a held task's card: the tasks it waits for, each with its state; a warning when one was dropped. Nothing when it is not held. */
export function HeldLine({ heldBy }: { heldBy: TaskCard["heldBy"] }) {
  if (heldBy.length === 0) return null;
  const dropped = heldBy.some((t) => t.state === "dropped");
  return (
    <p
      data-field="held"
      data-dropped={dropped || undefined}
      className={`mt-2 break-words text-xs ${dropped ? "rounded bg-amber-100 px-1.5 py-0.5 text-amber-900" : "text-slate-500"}`}
    >
      {dropped && "⚠ "}depends on {heldBy.map((t) => `${nameOf(t)} (${t.state})`).join(", ")}
    </p>
  );
}

/** A task as a link, with its state; its first line on hover. The board's own choices ride along in the address. */
function TaskLink({ task }: { task: Ref }) {
  const { search } = useLocation();
  return (
    <>
      <Link to={{ pathname: `/tasks/${task.id}`, search }} title={task.title} className="font-mono text-sky-700 underline">
        {nameOf(task)}
      </Link>{" "}
      ({task.state})
    </>
  );
}

/** What a task depends on, each with Remove while the task is open, and a warning when one was dropped. */
export function DependsOn({ task, open }: { task: TaskDetail; open: boolean }) {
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
      <ul className="flex flex-col gap-1">
        {task.dependsOn.map((d) => (
          <li key={d.id} data-depends-on={d.id}>
            <TaskLink task={d} />
            {open && (
              <button
                type="button"
                aria-label={`Remove the dependency on ${nameOf(d)}`}
                className="ml-2 text-xs text-slate-600 underline hover:text-slate-900 disabled:opacity-50"
                disabled={remove.isPending}
                onClick={() => remove.mutate(d.id)}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {warns && (
        <p data-field="dropped-dependency" className="mt-1 break-normal rounded bg-amber-100 px-2 py-1 text-amber-900">
          ⚠ {task.state === "backlog" ? "Depends on" : "Held by"} a dropped task: {dropped.map(nameOf).join(", ")}
          {task.state === "backlog" && ", so this task will not start when made Ready"}. Remove the dependency or drop this task.
        </p>
      )}
      {remove.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {remove.error.message}
        </p>
      )}
    </>
  );
}

/** The tasks that depend on a task. */
export function NeededBy({ task }: { task: TaskDetail }) {
  return (
    <ul className="flex flex-col gap-1">
      {task.neededBy.map((t) => (
        <li key={t.id} data-needed-by={t.id}>
          <TaskLink task={t} />
        </li>
      ))}
    </ul>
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
      <div className="mt-3">
        <button
          type="button"
          className={PLAIN}
          onClick={() => {
            add.reset();
            setText("");
            setAdding(true);
          }}
        >
          Add dependency
        </button>
      </div>
    );
  }
  const busy = add.isPending;
  return (
    <form
      aria-label={`Add a dependency to ${nameOf(task)}`}
      className="mt-3 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && names.length > 0) add.mutate();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Depends on"
          className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-sm"
          placeholder="25, default#30"
          value={text}
          disabled={busy}
          autoFocus
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`}
          disabled={busy || names.length === 0}
        >
          Add
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={() => setAdding(false)}>
          Cancel
        </button>
        {(task.state === "doing" || task.state === "attention" || task.state === "failed") && (
          <span className="text-xs text-slate-500">This task has started, so a dependency does not hold it.</span>
        )}
      </div>
      {add.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {add.error.message}
        </p>
      )}
    </form>
  );
}
