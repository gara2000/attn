import { ChevronDown, ChevronsDown, ChevronsUp, ChevronUp, Equal, type LucideIcon } from "lucide-react";
import { PRIORITIES, priorityLabel, type Priority } from "../../src/core/priority.js";

/** Each level's chevron and the colour of its text; the Board's priority toggles reuse them. */
export const PRIORITY_MARK: Record<Priority, { icon: LucideIcon; tone: string }> = {
  highest: { icon: ChevronsUp, tone: "text-danger-ink" },
  high: { icon: ChevronUp, tone: "text-caution-ink" },
  medium: { icon: Equal, tone: "text-ink-muted" },
  low: { icon: ChevronDown, tone: "text-info-ink" },
  lowest: { icon: ChevronsDown, tone: "text-ink-muted" },
};

/** The levels as the page lists them, highest first, each with its label. */
export const PRIORITY_CHOICES = [...PRIORITIES].reverse().map((value) => ({ value, label: priorityLabel(value) }));

/** A task's priority as a chevron and the name of the level (never colour alone); the board, the Attention list and the task page reuse it. */
export function PriorityMark({ priority }: { priority: Priority }) {
  const { icon: Icon, tone } = PRIORITY_MARK[priority];
  return (
    <span data-field="priority" className={`inline-flex items-center gap-0.5 whitespace-nowrap text-xs font-medium ${tone}`}>
      <Icon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
      {priorityLabel(priority)}
    </span>
  );
}
