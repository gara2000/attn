import { PRIORITIES, priorityLabel, type Priority } from "../../src/core/priority.js";

const TONE: Record<Priority, string> = {
  highest: "border-danger-ink/60 bg-danger-soft text-danger-ink",
  high: "border-caution-ink/60 bg-caution-soft text-caution-ink",
  medium: "border-line-strong bg-sunken text-ink",
  low: "border-info-ink/60 bg-info-soft text-info-ink",
  lowest: "border-line-strong bg-surface text-ink-muted",
};

/** The levels as the page lists them, highest first, each with its label. */
export const PRIORITY_CHOICES = [...PRIORITIES].reverse().map((value) => ({ value, label: priorityLabel(value) }));

/** A task's priority as a text label naming the level (never colour alone); the board and the Attention list reuse it. */
export function PriorityMark({ priority }: { priority: Priority }) {
  return (
    <span data-field="priority" className={`badge border ${TONE[priority]}`}>
      {priorityLabel(priority)}
    </span>
  );
}
