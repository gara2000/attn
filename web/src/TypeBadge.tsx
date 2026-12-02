/** The type of a task, as `switch task list` shows it; nothing for a task with no type. Outlined and neutral, so it is never read as a state's colour. */
export function TypeBadge({ type, className = "" }: { type: string | null; className?: string }) {
  if (type === null) return null;
  return (
    <span data-field="type" title="The task's type: it chooses the agent's routine" className={`rounded border border-slate-300 bg-white text-slate-700 ${className}`}>
      {type}
    </span>
  );
}
