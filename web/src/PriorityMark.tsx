import { PRIORITIES, priorityLabel, type Priority } from "../../src/core/priority.js";

const TONE: Record<Priority, string> = {
  highest: "border-red-700 bg-red-50 text-red-900",
  high: "border-orange-700 bg-orange-50 text-orange-900",
  medium: "border-slate-400 bg-slate-50 text-slate-800",
  low: "border-sky-700 bg-sky-50 text-sky-900",
  lowest: "border-slate-400 bg-white text-slate-700",
};

/** The levels as the page lists them, highest first, each with its label. */
export const PRIORITY_CHOICES = [...PRIORITIES].reverse().map((value) => ({ value, label: priorityLabel(value) }));

/** A task's priority as a text label naming the level (never colour alone); the board and the Attention list reuse it. */
export function PriorityMark({ priority }: { priority: Priority }) {
  return (
    <span data-field="priority" className={`inline-block rounded border px-1.5 py-0.5 text-xs font-medium ${TONE[priority]}`}>
      {priorityLabel(priority)}
    </span>
  );
}
