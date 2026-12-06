/**
 * The type of a task, as `switch task list` shows it: its emoji (from `GET /api/types`), larger than the
 * text so it reads at a glance, then its name; nothing for a task with no type. Outlined and neutral, so it
 * is never read as a state's colour.
 */
export function TypeBadge({ type, icon, className = "" }: { type: string | null; icon?: string; className?: string }) {
  if (type === null) return null;
  return (
    <span
      data-field="type"
      title="The task's type: it chooses the agent's routine"
      className={`inline-flex items-center gap-1 rounded border border-slate-300 bg-white text-slate-700 ${className}`}
    >
      {icon !== undefined && (
        <span data-field="type-icon" aria-hidden="true" className="text-[1.4em] leading-none">
          {icon}
        </span>
      )}
      {type}
    </span>
  );
}

/** The emoji of the type named `type` among `types`; undefined when it is not known (yet). */
export function iconOf(types: readonly { name: string; icon: string }[] | undefined, type: string | null): string | undefined {
  return types?.find((t) => t.name === type)?.icon;
}
