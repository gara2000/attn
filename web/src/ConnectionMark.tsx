import type { Connection } from "./events.js";

const look: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: "Connecting…", dot: "bg-warn" },
  connected: { label: "Connected", dot: "bg-ok" },
  disconnected: { label: "Connection lost, retrying", dot: "bg-danger" },
};

/** Says whether the page hears from the daemon; `compact` (the sidebar collapsed) shows the dot alone, the words on hover and to a screen reader. */
export function ConnectionMark({ connection, compact = false }: { connection: Connection; compact?: boolean }) {
  const { label, dot } = look[connection];
  return (
    <span
      role="status"
      data-connection={connection}
      title={compact ? label : undefined}
      className={`flex items-center gap-2 text-xs text-ink-muted ${compact ? "" : "min-w-0 flex-1"}`}
    >
      <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${dot}`} />
      {compact ? <span className="sr-only">{label}</span> : <span className="truncate">{label}</span>}
    </span>
  );
}
