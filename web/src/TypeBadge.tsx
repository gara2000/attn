/** The type of a task, as `switch task list` shows it; nothing for a task with no type. */
export function TypeBadge({ type, className = "" }: { type: string | null; className?: string }) {
  if (type === null) return null;
  return (
    <span data-field="type" title="The task's type: it chooses the agent's routine" className={`rounded bg-emerald-50 text-emerald-800 ${className}`}>
      {type}
    </span>
  );
}
