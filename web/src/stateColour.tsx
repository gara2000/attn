import { Circle, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleSlash, CircleX, GitMerge, Hand, Users, type LucideIcon } from "lucide-react";
import type { TaskState } from "./api.js";

/**
 * The colour of each task state, in one place: the task page (its pill), the board
 * (icon by a lane's title and on each card) and the dependency links (an icon by a state).
 * Change a colour here and all of them follow; the colours themselves are the theme's (`--color-state-*` in
 * index.css). Class names are written out in full so Tailwind finds them.
 */
const STATE: Record<TaskState, { name: string; pill: string }> = {
  backlog: { name: "Backlog", pill: "bg-state-backlog-soft text-state-backlog-ink" },
  ready: { name: "Ready", pill: "bg-state-ready-soft text-state-ready-ink" },
  doing: { name: "Doing", pill: "bg-state-doing-soft text-state-doing-ink" },
  attention: { name: "Attention", pill: "bg-state-attention-soft text-state-attention-ink" },
  failed: { name: "Failed", pill: "bg-state-failed-soft text-state-failed-ink" },
  done: { name: "Done", pill: "bg-state-done-soft text-state-done-ink" },
  dropped: { name: "Dropped", pill: "bg-state-dropped-soft text-state-dropped-ink line-through" },
};

export const stateName = (state: TaskState): string => STATE[state].name;

/**
 * What a board column shows besides a task's states: the tasks merging, the ones whose agent waits for its lead, and the
 * human tasks an agent's task waits for (`waited`, under Needs you).
 */
export type ColumnState = TaskState | "merging" | "withLead" | "waited";

const ICON: Record<ColumnState, { icon: LucideIcon; tone: string }> = {
  backlog: { icon: CircleDashed, tone: "text-state-backlog" },
  ready: { icon: Circle, tone: "text-state-ready" },
  doing: { icon: CircleDot, tone: "text-state-doing" },
  withLead: { icon: Users, tone: "text-lead" },
  attention: { icon: CircleAlert, tone: "text-state-attention" },
  merging: { icon: GitMerge, tone: "text-merge" },
  waited: { icon: Hand, tone: "text-human" },
  failed: { icon: CircleX, tone: "text-state-failed" },
  done: { icon: CircleCheck, tone: "text-state-done" },
  dropped: { icon: CircleSlash, tone: "text-state-dropped" },
};

/** The state's icon, in its colour. It stands for the state only: the state's name goes beside it (or is the column's title). */
export function StateIcon({ state, className = "size-4" }: { state: ColumnState; className?: string }) {
  const { icon: Icon, tone } = ICON[state];
  return <Icon aria-hidden="true" data-state-icon={state} strokeWidth={2.25} className={`shrink-0 ${tone} ${className}`} />;
}

/** The state's name after its icon: `✓ Done`. */
export function StateRef({ state }: { state: TaskState }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap align-bottom">
      <StateIcon state={state} className="size-3.5" />{STATE[state].name}
    </span>
  );
}

/**
 * The state's pill on the task page. A Ready task that is held says "held" and is outlined; a paused one (Attention) says "paused".
 * `className` is its shape: a `badge` unless given (the Task page's heading gives `state-pill`).
 */
export function StatePill({ state, held = false, paused = false, className = "badge text-sm" }: { state: TaskState; held?: boolean; paused?: boolean; className?: string }) {
  const outline = held ? " border border-dashed border-state-ready-ink" : "";
  return (
    <span data-field="state" data-held={held || undefined} data-pill-paused={paused || undefined} className={`${className} ${STATE[state].pill}${outline}`}>
      <StateIcon state={state} className="size-3.5" />
      {STATE[state].name}
      {held && " · held"}
      {paused && " · paused"}
    </span>
  );
}
