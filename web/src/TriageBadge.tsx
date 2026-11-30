import { Link, useLocation } from "react-router";
import type { TaskCard } from "./api.js";

/** The mark of a triage task, naming the task that filed it, as `switch task list` does; nothing for any other task. */
export function TriageBadge({ filedBy, className }: { filedBy: TaskCard["filedBy"]; className: string }) {
  // The board's own choices (project, closed) ride along, as on a card's link.
  const { search } = useLocation();
  if (filedBy === null) return null;
  return (
    <span data-field="triage" title="Filed by this task's agent while working" className={`rounded bg-amber-100 text-amber-800 ${className}`}>
      triage from{" "}
      {/* Above the card's stretched link, so a click here opens the task that filed it. */}
      <Link to={{ pathname: `/tasks/${filedBy.id}`, search }} className="relative z-10 break-all font-mono underline">
        {filedBy.project}#{filedBy.id}
      </Link>
    </span>
  );
}
