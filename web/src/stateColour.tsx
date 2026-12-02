import type { TaskState } from "./api.js";

/**
 * The colour of each task state, in one place: the task page (bar and pill), the board
 * (dot by a column's title, edge of a card) and the dependency links (a dot by a state).
 * Change a colour here and all of them follow. Class names are written out in full so
 * Tailwind finds them.
 */
const STATE: Record<TaskState, { name: string; dot: string; bar: string; edge: string; pill: string }> = {
  backlog: { name: "Backlog", dot: "bg-slate-400", bar: "bg-slate-400", edge: "border-l-slate-400", pill: "bg-slate-100 text-slate-700" },
  ready: { name: "Ready", dot: "bg-sky-500", bar: "bg-sky-500", edge: "border-l-sky-500", pill: "bg-sky-100 text-sky-800" },
  doing: { name: "Doing", dot: "bg-indigo-500", bar: "bg-indigo-500", edge: "border-l-indigo-500", pill: "bg-indigo-100 text-indigo-800" },
  attention: { name: "Attention", dot: "bg-amber-500", bar: "bg-amber-500", edge: "border-l-amber-500", pill: "bg-amber-100 text-amber-900" },
  failed: { name: "Failed", dot: "bg-red-500", bar: "bg-red-500", edge: "border-l-red-500", pill: "bg-red-100 text-red-800" },
  done: { name: "Done", dot: "bg-emerald-500", bar: "bg-emerald-500", edge: "border-l-emerald-500", pill: "bg-emerald-100 text-emerald-800" },
  dropped: { name: "Dropped", dot: "bg-slate-400", bar: "bg-slate-400", edge: "border-l-slate-400", pill: "bg-slate-200 text-slate-600 line-through" },
};

export const stateName = (state: TaskState): string => STATE[state].name;
export const stateBar = (state: TaskState): string => STATE[state].bar;
export const stateEdge = (state: TaskState): string => STATE[state].edge;

/** A small round dot of the state's colour. It stands for the colour only: the state's name goes beside it. */
export function StateDot({ state, className = "" }: { state: TaskState; className?: string }) {
  return <span aria-hidden data-state-dot={state} className={`inline-block h-2 w-2 rounded-full align-baseline ${STATE[state].dot} ${className}`} />;
}

/** The state's name after its dot: `● Done`. */
export function StateRef({ state }: { state: TaskState }) {
  return (
    <span className="whitespace-nowrap">
      <StateDot state={state} className="mr-1" />{STATE[state].name}
    </span>
  );
}

/** The state's pill on the task page. A Ready task that is held says "held" and is outlined; a paused one (Attention) says "paused". */
export function StatePill({ state, held = false, paused = false }: { state: TaskState; held?: boolean; paused?: boolean }) {
  const outline = held ? " border border-dashed border-sky-600" : "";
  return (
    <span data-field="state" data-held={held || undefined} data-pill-paused={paused || undefined} className={`rounded px-2 py-0.5 text-sm font-medium ${STATE[state].pill}${outline}`}>
      {STATE[state].name}
      {held && " · held"}
      {paused && " · paused"}
    </span>
  );
}
