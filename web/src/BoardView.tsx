import { useCallback, useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  projectsQuery,
  tasksQuery,
  typesQuery,
  type ProjectSummary,
  type TaskCard,
  type TaskState,
  type TaskTypeSummary,
} from "./api.js";
import { HeldLine } from "./Dependencies.js";
import { NewTaskDialog } from "./NewTaskForm.js";
import { StateDot, stateEdge } from "./stateColour.js";
import { TaskActions, useDismiss } from "./TaskActions.js";
import { TriageBadge } from "./TriageBadge.js";
import { iconOf, TypeBadge } from "./TypeBadge.js";

// `merging` is a condition drawn as a column, not a state (ADR 0009, decision 2, as reversed): the tasks that wait to merge, which the API marks `approved`.
type Column = { state: TaskState | "merging"; title: string };
const OPEN_COLUMNS: Column[] = [
  { state: "backlog", title: "Backlog" },
  { state: "ready", title: "Ready" },
  { state: "doing", title: "Doing" },
  { state: "attention", title: "Attention" },
  { state: "merging", title: "Merging" },
  { state: "failed", title: "Failed" },
];
const CLOSED_COLUMNS: Column[] = [
  { state: "done", title: "Done" },
  { state: "dropped", title: "Dropped" },
];

/** How long ago `iso` was, in the largest whole unit: "now", "5 min", "3 h", "2 d". */
export function age(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (60 * 24))} d`;
}

/** The current time, read again every `ms`, so the ages shown keep moving. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

function Card({ task, now, types }: { task: TaskCard; now: number; types?: TaskTypeSummary[] }) {
  // The board's own choices (project, closed) ride along in the task's address, so the way back keeps them.
  const { search } = useLocation();
  // The card's menu opens inside the card, above its stretched link, and closes on Escape or a click elsewhere.
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const root = useRef<HTMLLIElement>(null);
  useDismiss(open, close, root);
  const name = `${task.project}#${task.id}`;
  return (
    <li
      ref={root}
      data-task={task.id}
      className={`relative rounded border border-l-[3px] border-slate-200 bg-white p-3 shadow-sm hover:border-slate-400 ${stateEdge(task.state)}`}
    >
      <div className="flex items-baseline justify-between gap-2 text-xs text-slate-500">
        <span className="font-mono">{name}</span>
        <span className="flex items-baseline gap-1">
          <time dateTime={task.stateSince} title={new Date(task.stateSince).toLocaleString()}>
            {age(task.stateSince, now)}
          </time>
          <button
            type="button"
            aria-label={`Menu of ${name}`}
            aria-expanded={open}
            className="relative z-10 rounded px-1 leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            onClick={() => setOpen((o) => !o)}
          >
            ⋯
          </button>
        </span>
      </div>
      <p className="mt-1 break-words text-sm">
        {/* The link's box is stretched over the whole card, so a click anywhere opens the task. */}
        <Link to={{ pathname: `/tasks/${task.id}`, search }} className="after:absolute after:inset-0">
          {task.title}
        </Link>
      </p>
      <HeldLine heldBy={task.heldBy} />
      {/* An approval still recorded puts the pull request in its merge queue, whatever the task's state: */}
      {/* a task whose agent resolves conflicts, in Doing, is approved too. */}
      {(task.approved || task.mergeQueue !== null) && (
        <p className="mt-1 text-xs font-medium text-emerald-800">
          <span
            data-field="approved"
            title={task.approved ? "Its pull request is approved: it waits to merge, not for you" : "Its pull request is approved"}
          >
            ✓ Approved
          </span>
          {task.mergeQueue !== null && " · "}
          {task.mergeQueue !== null && (
            <span data-field="queue" title="Its place in the merge queue of its repository and base branch, oldest approval first">
              {task.mergeQueue}
            </span>
          )}
        </p>
      )}
      {(task.type !== null || task.filedBy !== null || task.folder !== null || task.model !== null) && (
        <div className="mt-2 flex flex-wrap gap-1 text-xs text-slate-600">
          <TypeBadge type={task.type} icon={iconOf(types, task.type)} className="px-1.5 py-0.5" />
          <TriageBadge filedBy={task.filedBy} seen={task.seen} className="px-1.5 py-0.5" />
          {task.folder !== null && (
            <span data-field="folder" className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">
              {task.folder}
            </span>
          )}
          {task.model !== null && (
            <span data-field="model" className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">
              {task.model}
            </span>
          )}
        </div>
      )}
      {open && (
        <div data-menu className="relative z-10 mt-2 border-t border-slate-200 pt-2">
          <TaskActions task={task} onDone={close} />
        </div>
      )}
    </li>
  );
}

/** The cards of a column: Merging holds the tasks that wait to merge, nearest the merge first; a state's column holds the others of that state. */
function cardsOf(tasks: TaskCard[], column: Column["state"]): TaskCard[] {
  if (column === "merging") {
    return tasks.filter((t) => t.approved).sort((a, b) => (a.mergePlace ?? Infinity) - (b.mergePlace ?? Infinity) || a.id - b.id);
  }
  return tasks.filter((t) => t.state === column && !t.approved);
}

/** The tasks given, each as a card in the column of its state. */
export function Board({
  tasks,
  showClosed,
  now,
  types,
}: {
  tasks: TaskCard[];
  showClosed: boolean;
  now: number;
  /** The types known (`GET /api/types`), for their emoji; a badge without them shows the name alone. */
  types?: TaskTypeSummary[];
}) {
  const columns = showClosed ? [...OPEN_COLUMNS, ...CLOSED_COLUMNS] : OPEN_COLUMNS;
  return (
    <div className="grid grid-flow-col auto-cols-[minmax(11rem,1fr)] gap-4 overflow-x-auto pb-2">
      {columns.map(({ state, title }) => {
        const cards = cardsOf(tasks, state);
        return (
          <section key={state} aria-label={title} data-state={state} className="rounded bg-slate-50 p-2">
            <h2 className="mb-2 flex justify-between px-1 text-sm font-semibold text-slate-700">
              <span className="flex items-center gap-1.5">
                {state === "merging" ? <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-teal-500" /> : <StateDot state={state} />}
                {title}
              </span>
              <span className="font-normal text-slate-500">{cards.length}</span>
            </h2>
            <ul className="flex flex-col gap-2">
              {cards.map((task) => (
                <Card key={task.id} task={task} now={now} types={types} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** The board's type filter: every task, those with no type (`none`), or those of one type. */
export function byType(tasks: TaskCard[], type: string | undefined): TaskCard[] {
  if (type === undefined) return tasks;
  return tasks.filter((t) => (type === "none" ? t.type === null : t.type === type));
}

function Controls(props: {
  projects: ProjectSummary[];
  project: string | undefined;
  types: TaskTypeSummary[];
  type: string | undefined;
  showClosed: boolean;
  onProject: (name: string | undefined) => void;
  onType: (name: string | undefined) => void;
  onShowClosed: (on: boolean) => void;
}) {
  const typeNames = props.types.map((t) => t.name);
  // A type named in the address but not known still shows as the choice.
  if (props.type !== undefined && props.type !== "none" && !typeNames.includes(props.type)) typeNames.push(props.type);
  const names = props.projects.map((p) => p.name);
  // A project named in the address but not offered (archived, or unknown) still shows as the choice.
  if (props.project !== undefined && !names.includes(props.project)) names.push(props.project);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-6 text-sm">
      <label className="flex items-center gap-2">
        Project
        <select
          className="rounded border border-slate-300 bg-white px-2 py-1"
          value={props.project ?? ""}
          onChange={(e) => props.onProject(e.target.value === "" ? undefined : e.target.value)}
        >
          <option value="">All projects</option>
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        Type
        <select
          className="rounded border border-slate-300 bg-white px-2 py-1"
          value={props.type ?? ""}
          onChange={(e) => props.onType(e.target.value === "" ? undefined : e.target.value)}
        >
          <option value="">All types</option>
          <option value="none">No type</option>
          {typeNames.map((name) => (
            <option key={name} value={name}>
              {iconOf(props.types, name) !== undefined ? `${iconOf(props.types, name)} ${name}` : name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={props.showClosed} onChange={(e) => props.onShowClosed(e.target.checked)} />
        Show closed
      </label>
    </div>
  );
}

/**
 * The Board screen: every task as a card in the column of its state. The project
 * shown, the type shown and whether closed tasks show are kept in the address
 * (`?project=demo&type=builder&closed=1`; `type=none`: tasks with no type).
 */
export function BoardView() {
  const [params, setParams] = useSearchParams();
  const project = params.get("project") ?? undefined;
  const showClosed = params.get("closed") === "1";
  const type = params.get("type") ?? undefined;
  const types = useQuery(typesQuery);
  const set = (name: string, value: string | undefined) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value === undefined) next.delete(name);
      else next.set(name, value);
      return next;
    });

  const projects = useQuery(projectsQuery);
  const tasks = useQuery({ ...tasksQuery({ project, closed: showClosed }), placeholderData: keepPreviousData });
  const now = useNow();
  const [creating, setCreating] = useState(false);
  // The form starts on the project the board shows, else the default project.
  const formProject = project ?? projects.data?.find((p) => p.isDefault)?.name ?? "default";

  return (
    <section>
      <div className="mb-4 flex items-center gap-4">
        <h1 className="text-xl font-semibold">Board</h1>
        <button
          type="button"
          className="rounded border border-sky-700 bg-sky-700 px-3 py-1 text-sm font-medium text-white hover:bg-sky-800"
          onClick={() => setCreating(true)}
        >
          New task
        </button>
      </div>
      {creating && (
        <NewTaskDialog
          projects={projects.data ?? []}
          project={formProject}
          onCreated={() => setCreating(false)}
          onCancel={() => setCreating(false)}
        />
      )}
      <Controls
        projects={projects.data ?? []}
        project={project}
        types={types.data ?? []}
        type={type}
        showClosed={showClosed}
        onProject={(name) => set("project", name)}
        onType={(name) => set("type", name)}
        onShowClosed={(on) => set("closed", on ? "1" : undefined)}
      />
      {tasks.error !== null ? (
        <p className="text-red-600">Could not read the tasks: {tasks.error.message}</p>
      ) : tasks.data === undefined ? (
        <p className="text-slate-500">Loading…</p>
      ) : byType(tasks.data, type).length === 0 ? (
        <p className="text-slate-500">
          No {showClosed ? "" : "open "}
          {type === "none" ? "untyped " : type !== undefined ? `${type} ` : ""}tasks{project !== undefined ? ` in ${project}` : ""}.
        </p>
      ) : (
        <Board tasks={byType(tasks.data, type)} showClosed={showClosed} now={now} types={types.data} />
      )}
    </section>
  );
}
