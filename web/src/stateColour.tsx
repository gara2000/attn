import type { TaskState } from "./api.js";

/**
 * The colour of each task state, in one place: the task page (bar and pill), the board
 * (dot by a column's title, edge of a card), the dependency links (a dot by a state) and the
 * task page's callout (its edge and background).
 * Change a colour here and all of them follow; the colours themselves are the theme's (`--color-state-*` in
 * index.css). Class names are written out in full so Tailwind finds them.
 */
const STATE: Record<TaskState, { name: string; dot: string; bar: string; edge: string; pill: string; callout: string }> = {
  backlog: { name: "Backlog", dot: "bg-state-backlog", bar: "bg-state-backlog", edge: "border-l-state-backlog", pill: "bg-state-backlog-soft text-state-backlog-ink", callout: "border-state-backlog/45 bg-state-backlog-soft/45" },
  ready: { name: "Ready", dot: "bg-state-ready", bar: "bg-state-ready", edge: "border-l-state-ready", pill: "bg-state-ready-soft text-state-ready-ink", callout: "border-state-ready/45 bg-state-ready-soft/45" },
  doing: { name: "Doing", dot: "bg-state-doing", bar: "bg-state-doing", edge: "border-l-state-doing", pill: "bg-state-doing-soft text-state-doing-ink", callout: "border-state-doing/45 bg-state-doing-soft/45" },
  attention: { name: "Attention", dot: "bg-state-attention", bar: "bg-state-attention", edge: "border-l-state-attention", pill: "bg-state-attention-soft text-state-attention-ink", callout: "border-state-attention/45 bg-state-attention-soft/45" },
  failed: { name: "Failed", dot: "bg-state-failed", bar: "bg-state-failed", edge: "border-l-state-failed", pill: "bg-state-failed-soft text-state-failed-ink", callout: "border-state-failed/45 bg-state-failed-soft/45" },
  done: { name: "Done", dot: "bg-state-done", bar: "bg-state-done", edge: "border-l-state-done", pill: "bg-state-done-soft text-state-done-ink", callout: "border-state-done/45 bg-state-done-soft/45" },
  dropped: { name: "Dropped", dot: "bg-state-dropped", bar: "bg-state-dropped", edge: "border-l-state-dropped", pill: "bg-state-dropped-soft text-state-dropped-ink line-through", callout: "border-state-dropped/45 bg-state-dropped-soft/45" },
};

export const stateName = (state: TaskState): string => STATE[state].name;
export const stateBar = (state: TaskState): string => STATE[state].bar;
export const stateEdge = (state: TaskState): string => STATE[state].edge;
export const stateCallout = (state: TaskState): string => STATE[state].callout;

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
  const outline = held ? " border border-dashed border-state-ready-ink" : "";
  return (
    <span data-field="state" data-held={held || undefined} data-pill-paused={paused || undefined} className={`badge text-sm ${STATE[state].pill}${outline}`}>
      {STATE[state].name}
      {held && " · held"}
      {paused && " · paused"}
    </span>
  );
}
