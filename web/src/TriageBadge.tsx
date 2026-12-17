import { Link, useLocation } from "react-router";
import type { TaskCard } from "./api.js";

/**
 * The mark of a triage task, naming the task that filed it, as `attn task list` does,
 * and how often its problem was seen once other agents saw it again; nothing for any other task.
 */
export function TriageBadge({
  filedBy,
  seen,
  className,
}: {
  filedBy: TaskCard["filedBy"];
  seen: TaskCard["seen"];
  className: string;
}) {
  // The board's own choices (project, closed) ride along, as on a card's link.
  const { search } = useLocation();
  if (filedBy === null) return null;
  return (
    <span data-field="triage" title="Filed by this task's agent while working" className={`rounded-(--radius-badge) bg-warn-soft text-warn-ink ${className}`}>
      triage from{" "}
      {/* Above the card's stretched link, so a click here opens the task that filed it. */}
      <Link to={{ pathname: `/tasks/${filedBy.id}`, search }} className="relative z-10 break-all font-mono underline">
        {filedBy.project}#{filedBy.id}
      </Link>
      {seen > 1 && (
        <span data-field="seen" title="Other agents saw this problem again and said so instead of filing it again">
          {" "}
          · seen {seen} times
        </span>
      )}
    </span>
  );
}
