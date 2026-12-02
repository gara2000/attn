import { useEffect, useState, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { closeTask, editTask, moveTask, projectsQuery, readyTask, retryTask, type TaskState } from "./api.js";

/** What can be done to a task from the page, each the same as a CLI command. */
export type Action = "ready" | "done" | "drop" | "retry" | "fresh" | "move" | "model";

const LABEL: Record<Action, string> = {
  ready: "Make ready",
  done: "Close as done",
  drop: "Drop",
  retry: "Retry",
  fresh: "Retry from scratch",
  move: "Move to project…",
  model: "Change model…",
};

/**
 * The actions that apply to a task in `state`, in the order offered: the core
 * would refuse the others. Closing needs no agent at work; moving is always possible;
 * the model can be changed while the task is open.
 */
export function actionsFor(state: TaskState): Action[] {
  switch (state) {
    case "backlog":
      return ["ready", "done", "drop", "move", "model"];
    case "ready":
    case "attention":
      return ["done", "drop", "move", "model"];
    case "failed":
      return ["retry", "fresh", "done", "drop", "move", "model"];
    case "doing":
      return ["move", "model"];
    case "done":
    case "dropped":
      return ["move"];
  }
}

type Request = { action: "ready" | "done" | "drop" | "retry" | "fresh" } | { action: "move"; project: string }
  | { action: "model"; model: string | null };

function perform(id: number, request: Request) {
  switch (request.action) {
    case "ready":
      return readyTask(id);
    case "done":
      return closeTask(id);
    case "drop":
      return closeTask(id, true);
    case "retry":
      return retryTask(id);
    case "fresh":
      return retryTask(id, true);
    case "move":
      return moveTask(id, request.project);
    case "model":
      return editTask(id, { model: request.model });
  }
}

/**
 * The actions that apply to one task, as buttons: in a row on the task page, one
 * under the other in a card's menu. Closing and dropping ask for confirmation;
 * moving asks for the project, changing the model for its name (emptied: the
 * default). A refusal by the daemon is shown as it was said.
 * `onDone` is called once an action succeeded.
 */
export function TaskActions(props: {
  task: { id: number; project: string; state: TaskState; model: string | null };
  layout?: "row" | "menu";
  onDone?: () => void;
}) {
  const { task, layout = "row", onDone } = props;
  const queryClient = useQueryClient();
  const projects = useQuery(projectsQuery);
  const [confirming, setConfirming] = useState<"done" | "drop" | undefined>(undefined);
  const [moving, setMoving] = useState(false);
  const others = (projects.data ?? []).map((p) => p.name).filter((name) => name !== task.project);
  const [target, setTarget] = useState("");
  const [choosingModel, setChoosingModel] = useState(false);
  const [model, setModel] = useState("");
  const action = useMutation({
    mutationFn: (request: Request) => perform(task.id, request),
    onSuccess: () => {
      setConfirming(undefined);
      setMoving(false);
      setChoosingModel(false);
      onDone?.();
      // The board and the page read again at once; the daemon's event would follow anyway.
      return queryClient.invalidateQueries();
    },
  });
  const name = `${task.project}#${task.id}`;
  const offered = actionsFor(task.state).filter((a) => a !== "move" || others.length > 0);
  const busy = action.isPending;
  const box = layout === "menu" ? "flex flex-col items-stretch gap-1" : "flex flex-wrap items-center gap-2";
  const danger = `${BUTTON} border-red-700 bg-red-700 text-white hover:bg-red-800`;

  const body = () => {
    if (confirming !== undefined) {
      return (
        <div role="group" aria-label={`Confirm ${LABEL[confirming].toLowerCase()}`} className={box}>
          <span className="text-sm">
            {confirming === "done" ? `Close ${name} as Done?` : `Drop ${name}? It closes as Dropped.`}
          </span>
          <button type="button" className={danger} disabled={busy} onClick={() => action.mutate({ action: confirming })}>
            {confirming === "done" ? "Yes, close as Done" : "Yes, drop"}
          </button>
          <button type="button" className={PLAIN} disabled={busy} onClick={() => setConfirming(undefined)}>
            Cancel
          </button>
        </div>
      );
    }
    if (moving) {
      return (
        <form
          aria-label={`Move ${name}`}
          className={box}
          onSubmit={(e) => {
            e.preventDefault();
            if (target !== "") action.mutate({ action: "move", project: target });
          }}
        >
          <select
            aria-label="Project to move to"
            className="rounded border border-slate-300 bg-white px-2 py-1 text-sm"
            value={target}
            disabled={busy}
            onChange={(e) => setTarget(e.target.value)}
          >
            {others.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <button type="submit" className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`} disabled={busy}>
            Move
          </button>
          <button type="button" className={PLAIN} disabled={busy} onClick={() => setMoving(false)}>
            Cancel
          </button>
        </form>
      );
    }
    if (choosingModel) {
      return (
        <form
          aria-label={`Change the model of ${name}`}
          className={box}
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate({ action: "model", model: model.trim() === "" ? null : model.trim() });
          }}
        >
          <input
            aria-label="Model"
            className="rounded border border-slate-300 bg-white px-2 py-1 text-sm"
            placeholder="default"
            value={model}
            disabled={busy}
            autoFocus
            onChange={(e) => setModel(e.target.value)}
          />
          <button type="submit" className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`} disabled={busy}>
            Save
          </button>
          <button type="button" className={PLAIN} disabled={busy} onClick={() => setChoosingModel(false)}>
            Cancel
          </button>
          <span className="text-xs text-slate-500">
            {task.state === "doing"
              ? "The agent at work keeps its model; the new one applies from the next run."
              : "Used from the next run. Empty: the default model."}
          </span>
        </form>
      );
    }
    if (offered.length === 0) return layout === "menu" ? <p className="text-sm text-slate-500">No action applies to it now.</p> : null;
    return (
      <div role="group" aria-label={`Actions for ${name}`} className={box}>
        {offered.map((a) => (
          <button
            key={a}
            type="button"
            className={PLAIN}
            disabled={busy}
            onClick={() => {
              action.reset();
              if (a === "done" || a === "drop") setConfirming(a);
              else if (a === "move") {
                setTarget(others[0] ?? "");
                setMoving(true);
              } else if (a === "model") {
                setModel(task.model ?? "");
                setChoosingModel(true);
              } else action.mutate({ action: a });
            }}
          >
            {LABEL[a]}
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      {body()}
      {action.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {action.error.message}
        </p>
      )}
    </div>
  );
}

/** Calls `close` on Escape and on a mouse press outside `root`, while `open`. */
export function useDismiss(open: boolean, close: () => void, root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !root.current?.contains(e.target as Node) && close();
    const escape = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, close, root]);
}
