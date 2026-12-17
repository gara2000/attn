import type { Connection } from "./events.js";

const look: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: "Connecting…", dot: "bg-warn" },
  connected: { label: "Connected", dot: "bg-ok" },
  disconnected: { label: "Connection to the daemon lost, trying again", dot: "bg-danger" },
};

/** Says whether the page hears from the daemon. */
export function ConnectionMark({ connection }: { connection: Connection }) {
  const { label, dot } = look[connection];
  return (
    <span role="status" data-connection={connection} className="flex items-center gap-2 text-sm text-header-muted">
      <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
