import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import { projectsQuery, tasksQuery, type ProjectSummary, type TaskCard, type TaskState } from "./api.js";

const OPEN_COLUMNS: { state: TaskState; title: string }[] = [
  { state: "backlog", title: "Backlog" },
  { state: "ready", title: "Ready" },
  { state: "doing", title: "Doing" },
  { state: "attention", title: "Attention" },
  { state: "failed", title: "Failed" },
];
const CLOSED_COLUMNS: { state: TaskState; title: string }[] = [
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

function Card({ task, now }: { task: TaskCard; now: number }) {
  // The board's own choices (project, closed) ride along in the task's address, so the way back keeps them.
  const { search } = useLocation();
  return (
    <li
      data-task={task.id}
      className="relative rounded border border-slate-200 bg-white p-3 shadow-sm hover:border-slate-400"
    >
      <div className="flex items-baseline justify-between gap-2 text-xs text-slate-500">
        <span className="font-mono">
          {task.project}#{task.id}
        </span>
        <time dateTime={task.stateSince} title={new Date(task.stateSince).toLocaleString()}>
          {age(task.stateSince, now)}
        </time>
      </div>
      <p className="mt-1 break-words text-sm">
        {/* The link's box is stretched over the whole card, so a click anywhere opens the task. */}
        <Link to={{ pathname: `/tasks/${task.id}`, search }} className="after:absolute after:inset-0">
          {task.title}
        </Link>
      </p>
      {(task.folder !== null || task.model !== null) && (
        <div className="mt-2 flex flex-wrap gap-1 text-xs text-slate-600">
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
    </li>
  );
}

/** The tasks given, each as a card in the column of its state. */
export function Board({ tasks, showClosed, now }: { tasks: TaskCard[]; showClosed: boolean; now: number }) {
  const columns = showClosed ? [...OPEN_COLUMNS, ...CLOSED_COLUMNS] : OPEN_COLUMNS;
  return (
    <div className="grid grid-flow-col auto-cols-[minmax(11rem,1fr)] gap-4 overflow-x-auto pb-2">
      {columns.map(({ state, title }) => {
        const cards = tasks.filter((t) => t.state === state);
        return (
          <section key={state} aria-label={title} data-state={state} className="rounded bg-slate-50 p-2">
            <h2 className="mb-2 flex justify-between px-1 text-sm font-semibold text-slate-700">
              {title} <span className="font-normal text-slate-500">{cards.length}</span>
            </h2>
            <ul className="flex flex-col gap-2">
              {cards.map((task) => (
                <Card key={task.id} task={task} now={now} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Controls(props: {
  projects: ProjectSummary[];
  project: string | undefined;
  showClosed: boolean;
  onProject: (name: string | undefined) => void;
  onShowClosed: (on: boolean) => void;
}) {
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
        <input type="checkbox" checked={props.showClosed} onChange={(e) => props.onShowClosed(e.target.checked)} />
        Show closed
      </label>
    </div>
  );
}

/**
 * The Board screen: every task as a card in the column of its state. The project
 * shown and whether closed tasks show are kept in the address (`?project=demo&closed=1`).
 */
export function BoardView() {
  const [params, setParams] = useSearchParams();
  const project = params.get("project") ?? undefined;
  const showClosed = params.get("closed") === "1";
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

  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Board</h1>
      <Controls
        projects={projects.data ?? []}
        project={project}
        showClosed={showClosed}
        onProject={(name) => set("project", name)}
        onShowClosed={(on) => set("closed", on ? "1" : undefined)}
      />
      {tasks.error !== null ? (
        <p className="text-red-600">Could not read the tasks: {tasks.error.message}</p>
      ) : tasks.data === undefined ? (
        <p className="text-slate-500">Loading…</p>
      ) : tasks.data.length === 0 ? (
        <p className="text-slate-500">
          No {showClosed ? "" : "open "}tasks{project !== undefined ? ` in ${project}` : ""}.
        </p>
      ) : (
        <Board tasks={tasks.data} showClosed={showClosed} now={now} />
      )}
    </section>
  );
}
