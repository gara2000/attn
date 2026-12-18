import { useEffect, useState, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { PRIORITY_CHOICES } from "./PriorityMark.js";
import { closeTask, dirsQuery, editTask, moveTask, projectsQuery, readyTask, reopenPreviewQuery, reopenTask, retryTask, typesQuery, type TaskReopened, type TaskState } from "./api.js";

/** What can be done to a task from the page, each the same as a CLI command. */
export type Action = "ready" | "done" | "drop" | "retry" | "fresh" | "move" | "model" | "type";

const LABEL: Record<Action, string> = {
  ready: "Make ready",
  done: "Close as done",
  drop: "Drop",
  retry: "Retry",
  fresh: "Retry from scratch",
  move: "Move to project…",
  model: "Change model…",
  type: "Change type…",
};

/**
 * The actions that apply to a task in `state`, in the order offered: the core
 * would refuse the others. Closing needs no agent at work; moving is always possible;
 * the model can be changed while the task is open, the type while it is in the Backlog
 * (the core allows it until the task first starts, and refuses it after).
 */
export function actionsFor(state: TaskState): Action[] {
  switch (state) {
    case "backlog":
      return ["ready", "done", "drop", "move", "model", "type"];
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
  | { action: "model"; model: string | null } | { action: "type"; type: string } | { action: "dir"; dir: string } | { action: "priority"; priority: string };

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
    case "type":
      return editTask(id, { type: request.type });
    case "dir":
      return editTask(id, { dir: request.dir });
    case "priority":
      return editTask(id, { priority: request.priority });
  }
}

const SAVE = `${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`;
const DANGER = `${BUTTON} border-red-700 bg-red-700 text-white hover:bg-red-800`;
/** The one filled button of the task page's rail: the state's next step. */
const NEXT = `${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`;
/** The filled button of the reopen confirm, in the theme's accent. */
const REOPEN = `${BUTTON} border-accent bg-accent text-accent-ink hover:bg-accent-hover`;
const FIELD = "rounded border border-slate-300 bg-white px-2 py-1 text-sm";

type Task = { id: number; project: string; state: TaskState; model: string | null; type: string };

/** One request to the daemon about `task`; the board and the page read again once it succeeded. */
function useAction(task: { id: number }, onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: Request) => perform(task.id, request),
    onSuccess: () => {
      onSuccess?.();
      // The board and the page read again at once; the daemon's event would follow anyway.
      return queryClient.invalidateQueries();
    },
  });
}

/** Whether a task's priority may change: while it is open, in any state (the core refuses it once Done or Dropped). */
export function priorityChangeable(state: TaskState): boolean {
  return state !== "done" && state !== "dropped";
}

/** Chooses one of the five levels for the task. */
export function PriorityForm(props: { task: { id: number; project: string; state: TaskState; priority: string }; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  const [priority, setPriority] = useState(task.priority);
  const action = useAction(task, onDone);
  const busy = action.isPending;
  return (
    <div className="flex flex-col gap-2">
      <form
        aria-label={`Change the priority of ${task.project}#${task.id}`}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ action: "priority", priority });
        }}
      >
        <select aria-label="Priority" className={FIELD} value={priority} disabled={busy} autoFocus onChange={(e) => setPriority(e.target.value)}>
          {PRIORITY_CHOICES.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
        <button type="submit" className={SAVE} disabled={busy}>
          Save
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </form>
      <Refusal error={action.error} />
    </div>
  );
}

/** The other active projects, those a task of `project` can move to. */
export function useOtherProjects(project: string): string[] {
  const projects = useQuery(projectsQuery);
  return (projects.data ?? []).map((p) => p.name).filter((name) => name !== project);
}

function Refusal({ error }: { error: Error | null }) {
  return error === null ? null : (
    <p role="alert" className="text-sm text-red-700">
      {error.message}
    </p>
  );
}

/** Asks to confirm closing as Done or dropping; `onCancel` takes it back. */
function Confirm(props: { task: Task; what: "done" | "drop"; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, what, className, onDone, onCancel } = props;
  const action = useAction(task, onDone);
  const name = `${task.project}#${task.id}`;
  const busy = action.isPending;
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={`Confirm ${LABEL[what].toLowerCase()}`} className={className}>
        <span className="text-sm">{what === "done" ? `Close ${name} as Done?` : `Drop ${name}? It closes as Dropped.`}</span>
        <button type="button" className={DANGER} disabled={busy} onClick={() => action.mutate({ action: what })}>
          {what === "done" ? "Yes, close as Done" : "Yes, drop"}
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
      <Refusal error={action.error} />
    </div>
  );
}

/** Chooses one of the other active projects and moves the task there. */
export function MoveForm(props: { task: Task; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  const others = useOtherProjects(task.project);
  const [target, setTarget] = useState(others[0] ?? "");
  const action = useAction(task, onDone);
  const busy = action.isPending;
  return (
    <div className="flex flex-col gap-2">
      <form
        aria-label={`Move ${task.project}#${task.id}`}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          if (target !== "") action.mutate({ action: "move", project: target });
        }}
      >
        <select aria-label="Project to move to" className={FIELD} value={target} disabled={busy} onChange={(e) => setTarget(e.target.value)}>
          {others.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <button type="submit" className={SAVE} disabled={busy}>
          Move
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </form>
      <Refusal error={action.error} />
    </div>
  );
}

/** Types the model's name, starting from the current one; emptied, the default. */
export function ModelForm(props: { task: Task; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  const [model, setModel] = useState(task.model ?? "");
  const action = useAction(task, onDone);
  const busy = action.isPending;
  return (
    <div className="flex flex-col gap-2">
      <form
        aria-label={`Change the model of ${task.project}#${task.id}`}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ action: "model", model: model.trim() === "" ? null : model.trim() });
        }}
      >
        <input
          aria-label="Model"
          className={FIELD}
          placeholder="default"
          value={model}
          disabled={busy}
          autoFocus
          onChange={(e) => setModel(e.target.value)}
        />
        <button type="submit" className={SAVE} disabled={busy}>
          Save
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <span className="text-xs text-slate-500">
          {task.state === "doing"
            ? "The agent at work keeps its model; the new one applies from the next run."
            : "Used from the next run. Empty: the default model."}
        </span>
      </form>
      <Refusal error={action.error} />
    </div>
  );
}

/** Chooses the type among those `GET /api/types` lists, starting from the current one. */
export function TypeForm(props: { task: Task; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  const types = useQuery(typesQuery).data ?? [];
  const [type, setType] = useState(task.type);
  const action = useAction(task, onDone);
  const busy = action.isPending;
  const names = types.some((t) => t.name === task.type) ? types : [{ name: task.type, icon: "" }, ...types];
  return (
    <div className="flex flex-col gap-2">
      <form
        aria-label={`Change the type of ${task.project}#${task.id}`}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ action: "type", type });
        }}
      >
        <select aria-label="Type" className={FIELD} value={type} disabled={busy} autoFocus onChange={(e) => setType(e.target.value)}>
          {names.map((t) => (
            <option key={t.name} value={t.name}>
              {t.icon === "" ? t.name : `${t.icon} ${t.name}`}
            </option>
          ))}
        </select>
        <button type="submit" className={SAVE} disabled={busy}>
          Save
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </form>
      <Refusal error={action.error} />
    </div>
  );
}

/** Types the directory its agent will work in, absolute or from `~/`, starting from the current one, with the project's directories as suggestions. */
export function DirForm(props: { task: Task & { dir: string | null }; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  const [dir, setDir] = useState(task.dir ?? "");
  const suggestions = useQuery(dirsQuery(task.project)).data ?? [];
  const action = useAction(task, onDone);
  const busy = action.isPending;
  const listId = `dirs-${task.project}-${task.id}`;
  return (
    <div className="flex flex-col gap-2">
      <form
        aria-label={`Change the directory of ${task.project}#${task.id}`}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ action: "dir", dir: dir.trim() });
        }}
      >
        <input
          aria-label="Directory"
          className={`${FIELD} min-w-80 flex-1 font-mono`}
          list={listId}
          placeholder="/path/to/the/work"
          value={dir}
          disabled={busy}
          autoFocus
          onChange={(e) => setDir(e.target.value)}
        />
        <datalist id={listId}>
          {suggestions.map((d) => (
            <option key={d} value={d} />
          ))}
        </datalist>
        <button type="submit" className={SAVE} disabled={busy || dir.trim() === ""}>
          Save
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </form>
      <Refusal error={action.error} />
    </div>
  );
}

const MENU = "flex flex-col items-stretch gap-1";

/**
 * The actions that apply to one task, one under the other, in a card's menu on the board.
 * Closing and dropping ask for confirmation; moving asks for the project, changing the
 * model for its name (emptied: the default), changing the type for one of the types. A refusal by the daemon is shown as it was said.
 * `onDone` is called once an action succeeded.
 */
export function TaskActions(props: { task: Task; onDone?: () => void }) {
  const { task, onDone } = props;
  const [open, setOpen] = useState<"done" | "drop" | "move" | "model" | "type" | undefined>(undefined);
  const others = useOtherProjects(task.project);
  const action = useAction(task, onDone);
  const name = `${task.project}#${task.id}`;
  const offered = actionsFor(task.state).filter((a) => a !== "move" || others.length > 0);
  const done = () => {
    setOpen(undefined);
    onDone?.();
  };
  const cancel = () => setOpen(undefined);

  if (open === "done" || open === "drop") return <Confirm task={task} what={open} className={MENU} onDone={done} onCancel={cancel} />;
  if (open === "move") return <MoveForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
  if (open === "model") return <ModelForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
  if (open === "type") return <TypeForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
  if (offered.length === 0) return <p className="text-sm text-slate-500">No action applies to it now.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={`Actions for ${name}`} className={MENU}>
        {offered.map((a) => (
          <button
            key={a}
            type="button"
            className={PLAIN}
            disabled={action.isPending}
            onClick={() => {
              action.reset();
              if (a === "done" || a === "drop" || a === "move" || a === "model" || a === "type") setOpen(a);
              else action.mutate({ action: a });
            }}
          >
            {LABEL[a]}
          </button>
        ))}
      </div>
      <Refusal error={action.error} />
    </div>
  );
}

/** Whether a task can be reopened from its page: it is Done or Dropped. */
export function reopenable(state: TaskState): boolean {
  return state === "done" || state === "dropped";
}

/** The tasks reopening held again, as the result message names them. */
function heldAgainText(held: TaskReopened["heldAgain"]): string {
  return held.map((t) => `${t.project}#${t.id}${t.title === "" ? "" : ` ${t.title}`}`).join(", ");
}

/** Asks to confirm reopening, saying what will happen and which dependents it holds again (read beforehand, from the same rule). */
function ReopenConfirm(props: { task: Task; className: string; onReopened: (result: TaskReopened) => void; onCancel: () => void }) {
  const { task, className, onReopened, onCancel } = props;
  const queryClient = useQueryClient();
  const preview = useQuery(reopenPreviewQuery(task.id));
  const reopen = useMutation({
    mutationFn: () => reopenTask(task.id),
    onSuccess: (result) => {
      onReopened(result);
      // The preview is of a closed task: forget it, so that reading everything again does not ask for it of the open one.
      queryClient.removeQueries({ queryKey: reopenPreviewQuery(task.id).queryKey });
      return queryClient.invalidateQueries();
    },
  });
  const name = `${task.project}#${task.id}`;
  const held = preview.data?.heldAgain ?? [];
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Confirm reopen" className={className}>
        <span className="text-sm">
          Reopen {name}? With its last question still open, it goes back to Attention on that question; if that was answered and its agent has a session, it goes to Attention paused (write a message to resume it); if it never started, to the Backlog.
        </span>
        {held.length > 0 && (
          <span className="text-sm">
            Held again until {name} is Done: {heldAgainText(held)}.
          </span>
        )}
        <button type="button" className={REOPEN} disabled={reopen.isPending || preview.isPending || preview.isError} onClick={() => reopen.mutate()}>
          Yes, reopen
        </button>
        <button type="button" className={PLAIN} disabled={reopen.isPending} onClick={onCancel}>
          Cancel
        </button>
      </div>
      <Refusal error={preview.error ?? reopen.error} />
    </div>
  );
}

/**
 * The top of the task page's rail, the actions grouped by what they do: the next step as one
 * filled button (Make ready in Backlog, Retry in Failed, with Retry from scratch beside it), then
 * closing as two quiet buttons, each confirming under itself. Moving and changing the model and the type are
 * edited in the details. A refusal by the daemon is shown under the group it came from.
 */
export function RailActions({ task }: { task: Task }) {
  const offered = actionsFor(task.state);
  const next = useAction(task);
  const [confirming, setConfirming] = useState<"done" | "drop" | undefined>(undefined);
  const [reopening, setReopening] = useState(false);
  const [reopened, setReopened] = useState<TaskReopened | undefined>(undefined);
  const name = `${task.project}#${task.id}`;
  const busy = next.isPending;
  const stepping = offered.includes("ready") || offered.includes("retry");
  const closing = (["done", "drop"] as const).filter((a) => offered.includes(a));
  const canReopen = reopenable(task.state);
  if (!stepping && closing.length === 0 && !canReopen && reopened === undefined) return null;
  return (
    <div className="flex flex-col gap-3">
      {reopened !== undefined && (
        <p role="status" className="text-sm">
          Reopened {name}.{reopened.heldAgain.length > 0 && ` Held again until it is Done: ${heldAgainText(reopened.heldAgain)}.`}
        </p>
      )}
      {canReopen && (
        <div className="flex flex-col items-start gap-2">
          <button type="button" className={PLAIN} aria-expanded={reopening} onClick={() => setReopening(!reopening)}>
            Reopen
          </button>
          {reopening && (
            <ReopenConfirm
              task={task}
              className="flex flex-wrap items-center gap-2 rounded border border-line bg-sunken p-2"
              onReopened={(result) => {
                setReopening(false);
                setReopened(result);
              }}
              onCancel={() => setReopening(false)}
            />
          )}
        </div>
      )}
      {stepping && (
        <div className="flex flex-col gap-2">
          <div role="group" aria-label={`Next step for ${name}`} className="flex flex-wrap items-center gap-2">
            {offered.includes("ready") && (
              <button type="button" data-next className={NEXT} disabled={busy} onClick={() => next.mutate({ action: "ready" })}>
                {LABEL.ready}
              </button>
            )}
            {offered.includes("retry") && (
              <>
                <button type="button" data-next className={NEXT} disabled={busy} onClick={() => next.mutate({ action: "retry" })}>
                  {LABEL.retry}
                </button>
                <button type="button" className={PLAIN} disabled={busy} onClick={() => next.mutate({ action: "fresh" })}>
                  {LABEL.fresh}
                </button>
              </>
            )}
          </div>
          <Refusal error={next.error} />
        </div>
      )}
      {closing.length > 0 && (
        <div role="group" aria-label={`Close ${name}`} className="flex flex-col items-start gap-2">
          {closing.map((a) => (
            <div key={a} data-closing={a} className="flex w-full flex-col items-start gap-2">
              <button
                type="button"
                className={a === "drop" ? `${PLAIN} text-red-700` : PLAIN}
                aria-expanded={confirming === a}
                onClick={() => setConfirming(confirming === a ? undefined : a)}
              >
                {LABEL[a]}
              </button>
              {confirming === a && (
                <Confirm
                  task={task}
                  what={a}
                  className="flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-slate-50 p-2"
                  onCancel={() => setConfirming(undefined)}
                />
              )}
            </div>
          ))}
        </div>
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
