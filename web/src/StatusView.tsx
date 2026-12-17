import { useQuery } from "@tanstack/react-query";
import { holdQuery, statusQuery, usageQuery, usageTotalsQuery, type StatusResponse, type UsageResponse, type UsageTotalsResponse } from "./api.js";
import { HoldLine } from "./Hold.js";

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

/** What `attn usage` shows, from the data given: each limit of the Claude subscription, its share used, when it resets, when it was last seen. */
export function Usage({ usage }: { usage: UsageResponse }) {
  if (usage.every((l) => l.seenAt === null)) {
    return <p className="text-slate-500">No agent has reported your Claude usage yet. It shows once one has run.</p>;
  }
  return (
    <>
      <ul aria-label="Claude usage" className="max-w-xl space-y-3">
        {usage.map((l) => {
          const percent = l.used === null ? null : Math.round(l.used * 100);
          return (
            <li key={l.key} data-limit={l.key}>
              <div className="flex justify-between gap-4">
                <span>{l.name}</span>
                <span className={percent === null ? "text-slate-500" : "font-mono"}>{percent === null ? "not seen yet" : `${percent}%`}</span>
              </div>
              {percent !== null && l.resetsAt !== null && l.seenAt !== null ? (
                <>
                  <div
                    role="progressbar"
                    aria-label={`${l.name} used`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.min(100, percent)}
                    className="mt-1 h-2 overflow-hidden rounded bg-slate-200"
                  >
                    <div
                      className={`h-full ${percent >= 90 ? "bg-red-600" : percent >= 70 ? "bg-amber-500" : "bg-slate-600"}`}
                      style={{ width: `${Math.min(100, percent)}%` }}
                    />
                  </div>
                  <p className="mt-1 text-sm text-slate-500">
                    {l.reset ? (
                      "Reset since last seen"
                    ) : (
                      <>
                        Resets <time dateTime={l.resetsAt}>{since(l.resetsAt)}</time>
                      </>
                    )}
                    , last seen <time dateTime={l.seenAt}>{since(l.seenAt)}</time>
                  </p>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-3 max-w-xl text-sm text-slate-500">
        Read from your agents' output: the numbers move only while an agent works.
      </p>
    </>
  );
}

/** Today's recorded usage, an estimate at API prices, in the wording of `usageText`. */
export function UsageToday({ totals }: { totals: UsageTotalsResponse }) {
  return <p className="mb-3 max-w-xl">Today: {totals.today.totals.costUsd === 0 && totals.today.totals.output === 0 ? "no usage yet" : totals.today.text}</p>;
}

/** The Status screen: fetches the status and shows it. */
export function StatusView() {
  const { data, error } = useQuery(statusQuery);
  const usage = useQuery(usageQuery);
  const hold = useQuery(holdQuery);
  const totals = useQuery(usageTotalsQuery);
  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Status</h1>
      {hold.data !== undefined ? <HoldLine hold={hold.data} /> : null}
      {data !== undefined ? (
        <Status status={data} />
      ) : error !== null ? (
        <p className="text-red-600">Could not read the status: {error.message}</p>
      ) : (
        <p className="text-slate-500">Loading…</p>
      )}
      {usage.data !== undefined ? (
        <>
          <h2 className="mt-8 mb-3 text-lg font-semibold">Claude usage</h2>
          {totals.data !== undefined ? <UsageToday totals={totals.data} /> : null}
          <Usage usage={usage.data} />
        </>
      ) : null}
    </section>
  );
}
