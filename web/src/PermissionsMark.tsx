import type { TaskCard } from "./api.js";

/**
 * The mark of a task whose agent runs, or would start, at full permissions (ADR 0013,
 * decision 15), as `attn task list` marks it; nothing for a confined task.
 */
export function PermissionsMark({ permissions, className }: { permissions: TaskCard["permissions"]; className: string }) {
  if (permissions !== "full") return null;
  return (
    <span
      data-field="full-permissions"
      title="Its agent runs with every permission check off and no sandbox"
      className={`rounded-(--radius-badge) bg-warn-soft text-warn-ink ${className}`}
    >
      full permissions
    </span>
  );
}
