import type { Connection } from "./events.js";

const look: Record<Connection, { label: string; dot: string }> = {
  connecting: { label: "Connecting…", dot: "bg-amber-400" },
  connected: { label: "Connected", dot: "bg-emerald-500" },
  disconnected: { label: "Connection to the daemon lost, trying again", dot: "bg-red-500" },
};

/** Says whether the page hears from the daemon. */
export function ConnectionMark({ connection }: { connection: Connection }) {
  const { label, dot } = look[connection];
  return (
    <span role="status" data-connection={connection} className="flex items-center gap-2 text-sm text-slate-600">
      <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
