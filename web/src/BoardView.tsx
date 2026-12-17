import { useCallback, useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  asksQuery,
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
import { PermissionsMark } from "./PermissionsMark.js";
import { PRIORITY_CHOICES, PriorityMark } from "./PriorityMark.js";
import { TriageBadge } from "./TriageBadge.js";
import { iconOf, TypeBadge } from "./TypeBadge.js";
import { PRIORITIES, priorityRank, type Priority } from "../../src/core/priority.js";

// `merging` and `withLead` are conditions drawn as columns, not states: the tasks that wait to merge, which the API
// marks `approved` (ADR 0009, decision 2, as reversed), and the tasks whose ask is with their lead (`withLead`, ADR 0010,
// decision 13). `withLead` is drawn only when it has a card.
type Column = { state: TaskState | "merging" | "withLead"; title: string };
const OPEN_COLUMNS: Column[] = [
  { state: "backlog", title: "Backlog" },
  { state: "ready", title: "Ready" },
  { state: "doing", title: "Doing" },
  { state: "withLead", title: "With lead" },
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
      className={`relative rounded-lg border border-l-4 border-slate-200 bg-white p-3.5 shadow-sm transition hover:-translate-y-px hover:border-slate-300 hover:shadow-md ${stateEdge(task.leadWaiting ? "doing" : task.state)}`}
    >
      <div className="flex items-baseline justify-between gap-2 text-xs text-slate-400">
        <span className="font-mono tracking-tight">{name}</span>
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
      <p className="mt-1.5 break-words text-sm font-medium leading-snug text-slate-900">
        {/* The link's box is stretched over the whole card, so a click anywhere opens the task. */}
        <Link to={{ pathname: `/tasks/${task.id}`, search }} className="after:absolute after:inset-0">
          {task.title}
        </Link>
      </p>
      <HeldLine heldBy={task.heldBy} />
      <LeadLines task={task} />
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
      <div className="mt-2 flex flex-wrap gap-1 text-xs text-slate-600">
        {task.priority !== "medium" && <PriorityMark priority={task.priority} />}
        <TypeBadge type={task.type} icon={iconOf(types, task.type)} className="px-1.5 py-0.5" />
        <TriageBadge filedBy={task.filedBy} seen={task.seen} className="px-1.5 py-0.5" />
        <PermissionsMark permissions={task.permissions} className="px-1.5 py-0.5" />
        {task.folder !== null && (
          <span data-field="folder" className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">
            {task.folder}
          </span>
        )}
        {task.modelUsed !== null && (
          <span data-field="model" className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">
            {task.modelUsed}
          </span>
        )}
      </div>
      {open && (
        <div data-menu className="relative z-10 mt-2 border-t border-slate-200 pt-2">
          <TaskActions task={task} onDone={close} />
        </div>
      )}
    </li>
  );
}

/** A link to another task from inside a card, above the card's stretched link so that it is the one clicked. */
function CardLink({ task }: { task: { id: number; project: string } }) {
  return (
    <Link to={`/tasks/${task.id}`} className="relative z-10 font-mono underline">
      {task.project}#{task.id}
    </Link>
  );
}

/** What a card says of led work (ADR 0010): a slice's lead, or that its ask is with it; a lead's count of Done slices. */
function LeadLines({ task }: { task: TaskCard }) {
  return (
    <>
      {task.withLead !== null ? (
        <p data-field="with-lead" className="mt-1 text-xs font-medium text-violet-800" title="Its ask is with its lead, not with you">
          with its lead <CardLink task={task.withLead} />
        </p>
      ) : (
        task.lead !== null && (
          <p data-field="lead" className="mt-1 text-xs text-slate-600">
            slice of <CardLink task={task.lead} />
          </p>
        )
      )}
      {task.slicesDone !== null && (
        <p data-field="leading" className="mt-1 text-xs font-medium text-violet-800">
          leading: {task.slicesDone.done} of {task.slicesDone.total} slices done
        </p>
      )}
    </>
  );
}

/**
 * The cards of a column: Merging holds the tasks that wait to merge, nearest the merge first; With lead the tasks whose
 * ask is with their lead; Doing also the leads that wait for their slices, since they ask nothing of the developer; a
 * state's column holds the others of that state.
 */
function cardsOf(tasks: TaskCard[], column: Column["state"]): TaskCard[] {
  if (column === "merging") {
    return tasks.filter((t) => t.approved).sort((a, b) => (a.mergePlace ?? Infinity) - (b.mergePlace ?? Infinity) || a.id - b.id);
  }
  return inPriorityOrder(plainCardsOf(tasks, column));
}

/** Highest priority first, then the oldest task (the lowest id). */
function inPriorityOrder(tasks: TaskCard[]): TaskCard[] {
  return tasks.sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority) || a.id - b.id);
}

function plainCardsOf(tasks: TaskCard[], column: Column["state"]): TaskCard[] {
  if (column === "withLead") return tasks.filter((t) => t.withLead !== null && !t.approved);
  if (column === "doing") return tasks.filter((t) => (t.state === "doing" || t.leadWaiting) && !t.approved);
  return tasks.filter((t) => t.state === column && !t.approved && t.withLead === null && !t.leadWaiting);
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
    <div className="grid grid-flow-col auto-cols-[minmax(12.5rem,1fr)] items-start gap-4 overflow-x-auto pb-3">
      {columns.map(({ state, title }) => {
        const cards = cardsOf(tasks, state);
        if (state === "withLead" && cards.length === 0) return null;
        return (
          <section key={state} aria-label={title} data-state={state} className="rounded-xl border border-slate-200/70 bg-slate-100/70 p-2.5">
            <h2 className="mb-3 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <span className="flex items-center gap-1.5">
                {state === "merging" ? (
                  <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-teal-500" />
                ) : state === "withLead" ? (
                  <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-violet-500" />
                ) : (
                  <StateDot state={state} />
                )}
                {title}
              </span>
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-slate-500 shadow-sm ring-1 ring-slate-200">{cards.length}</span>
            </h2>
            <ul className="flex flex-col gap-2.5">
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

/** The board's type filter: every task, or those of one type. */
export function byType(tasks: TaskCard[], type: string | undefined): TaskCard[] {
  if (type === undefined) return tasks;
  return tasks.filter((t) => t.type === type);
}

/** The board's priority filter: only the tasks whose level is pressed. */
export function byPriority(tasks: TaskCard[], shown: readonly Priority[]): TaskCard[] {
  return shown.length === PRIORITIES.length ? tasks : tasks.filter((t) => shown.includes(t.priority));
}

/** The levels pressed, from the address: all when it names none, else the levels it names (`priority=` is none). */
export function shownPriorities(param: string | null): Priority[] {
  if (param === null) return [...PRIORITIES];
  const named = param.split(",");
  return PRIORITIES.filter((p) => named.includes(p));
}

/** How many asks and paused tasks wait for the developer in each project: the Attention screen's queue, counted per project. */
function waitingByProject(asks: { project: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ask of asks) counts.set(ask.project, (counts.get(ask.project) ?? 0) + 1);
  return counts;
}

function Controls(props: {
  projects: ProjectSummary[];
  project: string | undefined;
  waiting: Map<string, number>;
  types: TaskTypeSummary[];
  type: string | undefined;
  showClosed: boolean;
  priorities: Priority[];
  onPriorities: (levels: Priority[]) => void;
  onProject: (name: string | undefined) => void;
  onType: (name: string | undefined) => void;
  onShowClosed: (on: boolean) => void;
}) {
  const typeNames = props.types.map((t) => t.name);
  // A type named in the address but not known still shows as the choice.
  if (props.type !== undefined && !typeNames.includes(props.type)) typeNames.push(props.type);
  const names = props.projects.map((p) => p.name);
  // A project named in the address but not offered (archived, or unknown) still shows as the choice.
  if (props.project !== undefined && !names.includes(props.project)) names.push(props.project);
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm">
      <label className="flex items-center gap-2">
        Project
        <select
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-900"
          value={props.project ?? ""}
          onChange={(e) => props.onProject(e.target.value === "" ? undefined : e.target.value)}
        >
          <option value="">All projects</option>
          {names.map((name) => (
            <option key={name} value={name}>
              {(props.waiting.get(name) ?? 0) > 0 ? `${name} (${props.waiting.get(name)})` : name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        Type
        <select
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-900"
          value={props.type ?? ""}
          onChange={(e) => props.onType(e.target.value === "" ? undefined : e.target.value)}
        >
          <option value="">All types</option>
          {typeNames.map((name) => (
            <option key={name} value={name}>
              {iconOf(props.types, name) !== undefined ? `${iconOf(props.types, name)} ${name}` : name}
            </option>
          ))}
        </select>
      </label>
      <div role="group" aria-label="Priority" className="flex items-center gap-2">
        Priority
        {PRIORITY_CHOICES.map(({ value, label }) => {
          const pressed = props.priorities.includes(value);
          return (
            <button
              key={value}
              type="button"
              aria-pressed={pressed}
              data-priority={value}
              className={`rounded-full border px-3 py-0.5 text-xs ${
                pressed ? "border-sky-700 bg-sky-700 font-medium text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
              onClick={() =>
                props.onPriorities(PRIORITY_CHOICES.map((c) => c.value).filter((p) => (p === value ? !pressed : props.priorities.includes(p))))
              }
            >
              {label}
            </button>
          );
        })}
      </div>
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
 * (`?project=demo&type=builder&closed=1&priority=highest,high`).
 */
export function BoardView() {
  const [params, setParams] = useSearchParams();
  const project = params.get("project") ?? undefined;
  const showClosed = params.get("closed") === "1";
  const type = params.get("type") ?? undefined;
  const priorities = shownPriorities(params.get("priority"));
  const types = useQuery(typesQuery);
  const set = (name: string, value: string | undefined) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value === undefined) next.delete(name);
      else next.set(name, value);
      return next;
    });

  const projects = useQuery(projectsQuery);
  // What waits for the developer in each project, beside its name in the Project choice.
  const asks = useQuery(asksQuery);
  const tasks = useQuery({ ...tasksQuery({ project, closed: showClosed }), placeholderData: keepPreviousData });
  const now = useNow();
  const [creating, setCreating] = useState(false);
  // The form starts on the project the board shows, else the default project.
  const formProject = project ?? projects.data?.find((p) => p.isDefault)?.name ?? "default";

  return (
    <section>
      <div className="mb-4 flex items-center gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Board</h1>
        <button
          type="button"
          className="rounded-md border border-sky-700 bg-sky-700 px-3.5 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-sky-800"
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
        waiting={waitingByProject(asks.data ?? [])}
        types={types.data ?? []}
        type={type}
        showClosed={showClosed}
        priorities={priorities}
        onPriorities={(levels) => set("priority", levels.length === PRIORITIES.length ? undefined : levels.join(","))}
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
          {type !== undefined ? `${type} ` : ""}tasks{project !== undefined ? ` in ${project}` : ""}.
        </p>
      ) : (
        <Board tasks={byPriority(byType(tasks.data, type), priorities)} showClosed={showClosed} now={now} types={types.data} />
      )}
    </section>
  );
}
