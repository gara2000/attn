import { useQuery } from "@tanstack/react-query";
import { statusQuery, type StatusResponse } from "./api.js";

const since = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const awakeText = (a: StatusResponse["awake"]) =>
  a.holding
    ? `Kept awake, for ${a.agents} agent${a.agents === 1 ? "" : "s"}`
    : a.unavailable === "off"
      ? `Not kept awake (${a.offBy ?? "ATTN_KEEP_AWAKE=off"})`
      : a.unavailable === "unavailable"
        ? "Not kept awake (not available here)"
        : "Not kept awake (no agent is working)";

/** What `attn status` shows, from the data given. */
export function Status({ status }: { status: StatusResponse }) {
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-3">
      <dt className="text-slate-500">Home</dt>
      <dd className="font-mono break-all">{status.home}</dd>
      <dt className="text-slate-500">Build</dt>
      <dd className="font-mono">{status.build}</dd>
      {status.installed !== status.build ? (
        <>
          <dt className="text-slate-500">Installed</dt>
          <dd>
            <span className="font-mono">{status.installed}</span>. Run: <code>attn restart</code>
          </dd>
        </>
      ) : null}
      <dt className="text-slate-500">Running since</dt>
      <dd>
        <time dateTime={status.startedAt}>{since(status.startedAt)}</time>, up to {status.maxAgents} agent
        {status.maxAgents === 1 ? "" : "s"}
      </dd>
      <dt className="text-slate-500">Mac awake</dt>
      <dd>{awakeText(status.awake)}</dd>
      <dt className="text-slate-500">Open tasks</dt>
      <dd>
        {status.counts.length === 0 ? (
          "No open tasks."
        ) : (
          <ul aria-label="Open tasks" className="flex flex-wrap gap-2">
            {status.counts.map(({ state, count }) => (
              <li key={state} data-state={state} className="rounded bg-slate-100 px-2 py-0.5">
                {state} {count}
                {state === "doing" ? ` of ${status.maxAgents}` : ""}
              </li>
            ))}
          </ul>
        )}
      </dd>
    </dl>
  );
}

/** The Status screen: fetches the status and shows it. */
export function StatusView() {
  const { data, error } = useQuery(statusQuery);
  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Status</h1>
      {data !== undefined ? (
        <Status status={data} />
      ) : error !== null ? (
        <p className="text-red-600">Could not read the status: {error.message}</p>
      ) : (
        <p className="text-slate-500">Loading…</p>
      )}
    </section>
  );
}
