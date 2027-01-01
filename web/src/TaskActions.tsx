import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { backlogTask, closeTask, dirsQuery, editTask, moveTask, projectsQuery, readyTask, reopenPreviewQuery, reopenTask, retryTask, startTask, typesQuery, type TaskReopened, type TaskState } from "./api.js";

/** What can be done to a task from the page, each the same as a CLI command. */
export type Action = "start" | "ready" | "putback" | "backlog" | "done" | "drop" | "retry" | "fresh" | "move" | "model" | "type";

/** The task page's own controls, beside the actions: the hand-over and its reverse (ADR 0018), offered by `handOverable` and `makeMineable`. */
const LABEL: Record<Action | "handover" | "mine", string> = {
  start: "Start",
  putback: "Put back to Ready",
  backlog: "Put back to Backlog",
  ready: "Make ready",
  done: "Close as done",
  drop: "Drop",
  retry: "Retry",
  fresh: "Retry from scratch",
  move: "Move to project…",
  model: "Change model…",
  type: "Change type…",
  handover: "Hand to an agent…",
  mine: "Make it mine",
};

/**
 * The actions that apply to a task in `state`, in the order offered: the core
 * would refuse the others. Closing needs no agent at work; moving is always possible;
 * the model can be changed while the task is open, the type while it is in the Backlog
 * (the core allows it until the task first starts, and refuses it after).
 * `neverStarted` (the core's `dirChangeable`) lets a Ready task go back to the Backlog.
 */
export function actionsFor(state: TaskState, developer = false, neverStarted = false): Action[] {
  return developer ? developerActionsFor(state) : agentActionsFor(state, neverStarted);
}

/**
 * The developer's own task (ADR 0018): started (from Ready or the Backlog) and put back (to Ready or the Backlog) by
 * the developer, closed from any open state, with no model (it has no agent). Its type changes in the Backlog only, as an agent's does.
 * A human task never starts in the core's sense, so it always goes back from Ready to the Backlog.
 */
function developerActionsFor(state: TaskState): Action[] {
  switch (state) {
    case "backlog":
      return ["ready", "start", "done", "drop", "move", "type"];
    case "ready":
      return ["start", "backlog", "done", "drop", "move"];
    case "doing":
      return ["putback", "backlog", "done", "drop", "move"];
    default:
      return ["move"];
  }
}

function agentActionsFor(state: TaskState, neverStarted: boolean): Action[] {
  switch (state) {
    case "backlog":
      return ["ready", "done", "drop", "move", "model", "type"];
    case "ready":
      return neverStarted ? ["backlog", "done", "drop", "move", "model"] : ["done", "drop", "move", "model"];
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

export type Request = { action: "start" | "ready" | "putback" | "backlog" | "done" | "drop" | "retry" | "fresh" } | { action: "move"; project: string }
  | { action: "model"; model: string | null } | { action: "type"; type: string; developer?: boolean } | { action: "dir"; dir: string } | { action: "priority"; priority: string }
  | { action: "handover"; type: string; model: string | null };

function perform(id: number, request: Request) {
  switch (request.action) {
    case "start":
      return startTask(id);
    case "ready":
    case "putback":
      return readyTask(id);
    case "backlog":
      return backlogTask(id);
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
      // The developer's own type has no model (ADR 0018): the change clears it, as `task edit --default-model` would.
      return editTask(id, request.developer === true ? { type: request.type, model: null } : { type: request.type });
    case "handover":
      return editTask(id, { type: request.type, model: request.model });
    case "dir":
      return editTask(id, { dir: request.dir });
    case "priority":
      return editTask(id, { priority: request.priority });
  }
}

const SAVE = `${BUTTON} btn-primary`;
const DANGER = `${BUTTON} btn-danger-fill`;
/** The one filled button of the task page's rail: the state's next step. */
const NEXT = `${BUTTON} btn-primary`;
/** The filled button of the reopen confirm, in the theme's accent. */
const REOPEN = `${BUTTON} btn-primary`;
const FIELD = "field";
/** A row of the card's popover: a quiet button the width of the popover; Drop, the first step of a closing, in `danger-ink`. */
const ROW = `${BUTTON} btn-quiet menu-row`;

type Task = {
  id: number;
  project: string;
  state: TaskState;
  model: string | null;
  type: string;
  developer?: boolean;
  heldBy?: readonly { id: number; project: string }[];
  /** Whether it is in the Backlog, or Ready and never started (`dirChangeable`), on the task page and on a card. */
  dirChangeable?: boolean;
};

/** The title of the Type row's ✎ on a human task's page. */
export const HAND_OVER_LABEL = LABEL.handover;

/**
 * Whether the task page offers to hand the developer's own task to an agent (decision 6 of ADR 0018): while open and
 * not closed, in the Backlog, Ready or Doing.
 */
export function handOverable(task: Task): boolean {
  return task.developer === true && (task.state === "backlog" || task.state === "ready" || task.state === "doing");
}

/** Whether the task page offers to make an agent's task the developer's (decision 7 of ADR 0018): only one never started. */
export function makeMineable(task: Task): boolean {
  return task.developer !== true && task.dirChangeable === true;
}

/** Why a human task's Start is disabled: what it waits for, or nothing when it is not held. */
function heldTitle(task: Task): string | undefined {
  const held = task.heldBy ?? [];
  return held.length > 0 ? `Waits for ${held.map((h) => `${h.project}#${h.id}`).join(", ")} to be Done` : undefined;
}

/** One request to the daemon about `task`; the board and the page read again once it succeeded. */
export function useAction(task: { id: number }, onSuccess?: () => void) {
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

/** The other active projects, those a task of `project` can move to. */
export function useOtherProjects(project: string): string[] {
  const projects = useQuery(projectsQuery);
  return (projects.data ?? []).map((p) => p.name).filter((name) => name !== project);
}

function Refusal({ error }: { error: Error | null }) {
  return error === null ? null : (
    <p role="alert" className="text-sm [overflow-wrap:anywhere] text-danger-ink">
      {error.message}
    </p>
  );
}

/** Asks to confirm closing as Done or dropping; `onCancel` takes it back. */
function Confirm(props: { task: Task; what: "done" | "drop"; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, what, className, onDone, onCancel } = props;
  useEscape(onCancel);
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
  useEscape(onCancel);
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
  useEscape(onCancel);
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
        <span className="text-xs text-ink-muted">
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
  useEscape(onCancel);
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
          action.mutate({ action: "type", type, developer: types.find((t) => t.name === type)?.developer === true });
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

/**
 * Hands the developer's own task to an agent (decision 6 of ADR 0018): one of the agents' types (`developer` false in
 * `GET /api/types`) and, if wanted, a model (emptied: the default), sent in one edit.
 */
export function HandOverForm(props: { task: Task; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  useEscape(onCancel);
  const types = (useQuery(typesQuery).data ?? []).filter((t) => t.developer !== true);
  const [picked, setType] = useState<string | undefined>(undefined);
  const type = picked ?? types[0]?.name ?? "";
  const [model, setModel] = useState("");
  const action = useAction(task, onDone);
  const busy = action.isPending;
  return (
    <div className="flex flex-col gap-2">
      <form
        aria-label={`Hand ${task.project}#${task.id} to an agent`}
        className={className}
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ action: "handover", type, model: model.trim() === "" ? null : model.trim() });
        }}
      >
        <select aria-label="Type" className={FIELD} value={type} disabled={busy} autoFocus onChange={(e) => setType(e.target.value)}>
          {types.map((t) => (
            <option key={t.name} value={t.name}>
              {t.icon === "" ? t.name : `${t.icon} ${t.name}`}
            </option>
          ))}
        </select>
        <input aria-label="Model" className={FIELD} placeholder="default" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} />
        <button type="submit" className={SAVE} disabled={busy || type === ""}>
          Hand over
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <span className="text-xs text-ink-muted">Back to Ready if it was Ready or Doing; its agent starts from the description and your notes.</span>
      </form>
      <Refusal error={action.error} />
    </div>
  );
}

/** Types the directory its agent will work in, absolute or from `~/`, starting from the current one, with the project's directories as suggestions. */
export function DirForm(props: { task: Task & { dir: string | null }; className: string; onDone?: () => void; onCancel: () => void }) {
  const { task, className, onDone, onCancel } = props;
  useEscape(onCancel);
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
          className={`${FIELD} min-w-0 flex-1 basis-60 font-mono`}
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
  const offered = actionsFor(task.state, task.developer === true, task.dirChangeable === true).filter((a) => a !== "move" || others.length > 0);
  const done = () => {
    setOpen(undefined);
    onDone?.();
  };
  const cancel = () => setOpen(undefined);

  if (open === "done" || open === "drop") return <Confirm task={task} what={open} className={MENU} onDone={done} onCancel={cancel} />;
  if (open === "move") return <MoveForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
  if (open === "model") return <ModelForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
  if (open === "type") {
    // A human task's type is changed by handing it over, as on its page: the type and a model.
    if (task.developer === true) return <HandOverForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
    return <TypeForm task={task} className={MENU} onDone={done} onCancel={cancel} />;
  }
  if (offered.length === 0) return <p className="px-2 py-1 text-sm text-ink-muted">No action applies to it now.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={`Actions for ${name}`} className={MENU}>
        {offered.map((a) => (
          <button
            key={a}
            type="button"
            className={a === "drop" ? `${ROW} btn-danger` : ROW}
            disabled={action.isPending || (a === "start" && heldTitle(task) !== undefined)}
            title={a === "start" ? heldTitle(task) : undefined}
            onClick={() => {
              action.reset();
              if (a === "done" || a === "drop" || a === "move" || a === "model" || a === "type") setOpen(a);
              else action.mutate({ action: a });
            }}
          >
            {a === "type" && task.developer === true ? HAND_OVER_LABEL : LABEL[a]}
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
  useEscape(onCancel);
  const queryClient = useQueryClient();
  const reopen = useMutation({
    mutationFn: () => reopenTask(task.id),
    onSuccess: (result) => {
      onReopened(result);
      // The preview is of a closed task: forget it, so that reading everything again does not ask for it of the open one.
      queryClient.removeQueries({ queryKey: reopenPreviewQuery(task.id).queryKey });
      return queryClient.invalidateQueries();
    },
  });
  // Read only while no reopen is sent: a read reaching the daemon after the reopen would be refused (409, task 413).
  // Read again at each opening, whatever the page's cache keeps (its queries never go stale by themselves).
  const preview = useQuery({ ...reopenPreviewQuery(task.id), refetchOnMount: "always", enabled: !reopen.isPending && !reopen.isSuccess });
  // Confirmed while the preview is read again (a change elsewhere reads every query again): the reopen is
  // sent once that read answers, never while it is on its way (task 413), and the click is not lost (task 489).
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    if (!confirmed || preview.isFetching) return;
    setConfirmed(false);
    if (!preview.isError) reopen.mutate();
  }, [confirmed, preview.isFetching, preview.isError, reopen]);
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
        <button type="button" className={REOPEN} disabled={confirmed || reopen.isPending || !preview.isFetchedAfterMount || preview.isError} onClick={() => setConfirmed(true)}>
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
 * The task page's actions, under its heading, as a grid of equal buttons grouped by what they do: the next step first
 * (Make ready across the width in Backlog; Retry, filled, and Retry from scratch in Failed), then Close as done and Drop,
 * Drop in red. A closing's confirmation opens under the grid, across it, so the buttons stay where they are.
 * Moving and changing the model, the type and the priority are done in the details. A refusal by the daemon is shown under the group it came from.
 */
export function RailActions({ task }: { task: Task }) {
  const offered = actionsFor(task.state, task.developer === true, task.dirChangeable === true);
  const next = useAction(task);
  const [confirming, setConfirming] = useState<"done" | "drop" | undefined>(undefined);
  const [reopening, setReopening] = useState(false);
  // The buttons that open a confirmation, which take the focus back when it is cancelled.
  const openers = useRef<Record<string, HTMLButtonElement | null>>({});
  const cancelled = (key: string) => {
    if (key === "reopen") setReopening(false);
    else setConfirming(undefined);
    openers.current[key]?.focus();
  };
  const [reopened, setReopened] = useState<TaskReopened | undefined>(undefined);
  const name = `${task.project}#${task.id}`;
  const busy = next.isPending;
  const stepping = (["ready", "retry", "start", "putback", "backlog"] as const).some((a) => offered.includes(a));
  // A held human task cannot be started: the core refuses it, and the page says what it waits for.
  const held = (task.heldBy ?? []).length > 0;
  const closing = (["done", "drop"] as const).filter((a) => offered.includes(a));
  const canReopen = reopenable(task.state);
  const mine = makeMineable(task);
  const developerType = useQuery(typesQuery).data?.find((t) => t.developer === true)?.name;
  if (!stepping && closing.length === 0 && !canReopen && !mine && reopened === undefined) return null;
  const cell = `${BUTTON} h-8 w-full px-2`;
  const confirmBox = "flex flex-wrap items-center gap-2 rounded-(--radius-control) border border-line bg-lane p-2";
  return (
    <div className="flex flex-col gap-2">
      {reopened !== undefined && (
        <p role="status" className="text-sm">
          Reopened {name}.{reopened.heldAgain.length > 0 && ` Held again until it is Done: ${heldAgainText(reopened.heldAgain)}.`}
        </p>
      )}
      {canReopen && (
        <div className="flex flex-col gap-2">
          <button type="button" ref={(el) => void (openers.current.reopen = el)} className={cell} aria-expanded={reopening} onClick={() => setReopening(!reopening)}>
            Reopen
          </button>
          {reopening && (
            <InView>
            <ReopenConfirm
              task={task}
              className={confirmBox}
              onReopened={(result) => {
                setReopening(false);
                setReopened(result);
              }}
              onCancel={() => cancelled("reopen")}
            />
            </InView>
          )}
        </div>
      )}
      {stepping && (
        <div className="flex flex-col gap-2">
          <div role="group" aria-label={`Next step for ${name}`} className="grid grid-cols-2 gap-2">
            {offered.includes("ready") && (
              // A human task in the Backlog also starts in one move: Make ready and Start share the row.
              <button
                type="button"
                data-next
                className={`${NEXT} ${offered.includes("start") ? "" : "col-span-2"} h-8 w-full`}
                disabled={busy}
                onClick={() => next.mutate({ action: "ready" })}
              >
                {LABEL.ready}
              </button>
            )}
            {offered.includes("start") && (
              <button
                type="button"
                {...(offered.includes("ready") ? {} : { "data-next": true })}
                className={offered.includes("ready") ? cell : `${NEXT} col-span-2 h-8 w-full`}
                disabled={busy || held}
                title={heldTitle(task)}
                onClick={() => next.mutate({ action: "start" })}
              >
                {LABEL.start}
              </button>
            )}
            {offered.includes("putback") && (
              <button type="button" className={offered.includes("backlog") ? cell : `${cell} col-span-2`} disabled={busy} onClick={() => next.mutate({ action: "putback" })}>
                {LABEL.putback}
              </button>
            )}
            {offered.includes("backlog") && (
              <button type="button" className={offered.includes("putback") ? cell : `${cell} col-span-2`} disabled={busy} onClick={() => next.mutate({ action: "backlog" })}>
                {LABEL.backlog}
              </button>
            )}
            {offered.includes("retry") && (
              <>
                <button type="button" data-next className={`${NEXT} h-8 w-full px-2`} disabled={busy} onClick={() => next.mutate({ action: "retry" })}>
                  {LABEL.retry}
                </button>
                <button type="button" className={cell} disabled={busy} onClick={() => next.mutate({ action: "fresh" })}>
                  {LABEL.fresh}
                </button>
              </>
            )}
          </div>
          {next.error !== null && (
            <InView>
              <Refusal error={next.error} />
            </InView>
          )}
        </div>
      )}
      {mine && (
        // An agent's task never started becomes the developer's (decision 7 of ADR 0018): one click, undone by a hand-over.
        <div className="flex flex-col gap-2">
          <button
            type="button"
            className={cell}
            disabled={busy || developerType === undefined}
            onClick={() => developerType !== undefined && next.mutate({ action: "type", type: developerType, developer: true })}
          >
            {LABEL.mine}
          </button>
        </div>
      )}
      {closing.length > 0 && (
        <div role="group" aria-label={`Close ${name}`} className="grid grid-cols-2 gap-2">
          {closing.map((a) => (
            // Each closing's button is a cell of the grid, its confirmation a row of its own after both buttons.
            <div key={a} data-closing={a} className="contents">
              <button
                type="button"
                ref={(el) => void (openers.current[a] = el)}
                className={a === "drop" ? `${cell} btn-danger` : cell}
                aria-expanded={confirming === a}
                onClick={() => setConfirming(confirming === a ? undefined : a)}
              >
                {LABEL[a]}
              </button>
              {confirming === a && (
                <InView className="order-last col-span-2">
                  <Confirm task={task} what={a} className={confirmBox} onCancel={() => cancelled(a)} />
                </InView>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A block brought wholly into view when it appears or grows (`useIntoView`). */
export function InView({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useIntoView<HTMLDivElement>();
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/**
 * Brings `element` wholly into view inside the Task page's left column (`[data-scroll-column]`).
 * Where the column is pinned (sticky, from 1024px), only the column's own box is scrolled, by the measured amount, so the
 * window never moves; elsewhere (below 1024px, or outside the column) the browser brings it into view, moving the window.
 * The control that has the focus in the column is kept in view with it when both fit; something taller than the column shows its top.
 */
export function bringIntoView(element: HTMLElement) {
  const column = element.closest<HTMLElement>("[data-scroll-column]");
  if (column === null || getComputedStyle(column).position !== "sticky") {
    element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    return;
  }
  const box = column.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, window.innerHeight);
  const room = bottom - top;
  const own = element.getBoundingClientRect();
  let low = own.top;
  let high = own.bottom;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== element && !element.contains(focused) && column.contains(focused)) {
    const f = focused.getBoundingClientRect();
    if (Math.max(high, f.bottom) - Math.min(low, f.top) <= room) {
      low = Math.min(low, f.top);
      high = Math.max(high, f.bottom);
    }
  }
  if (high - low > room || low < top) column.scrollTop += low - top;
  else if (high > bottom) column.scrollTop += high - bottom;
}

/**
 * A ref for something that opens inside the Task page's left column (a confirmation, a form, a refusal): brought wholly into
 * view when it appears, and again when something is added to it (a refusal shown), never on a resize of the window.
 */
export function useIntoView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    bringIntoView(element);
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(() => bringIntoView(element));
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** Calls `cancel` on Escape, wherever the focus is, while the component using it is shown. */
export function useEscape(cancel: () => void) {
  const latest = useRef(cancel);
  latest.current = cancel;
  useEffect(() => {
    const escape = (e: KeyboardEvent) => e.key === "Escape" && latest.current();
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);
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
