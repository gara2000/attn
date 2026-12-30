import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, CalendarClock, Coffee, FolderCog, Smartphone } from "lucide-react";
import { holdQuery, statusQuery, usageQuery, usageTotalsQuery, type StatusResponse, type UsageResponse, type UsageTotalsResponse } from "./api.js";
import { HoldLine } from "./Hold.js";
import { StateIcon, type ColumnState } from "./stateColour.js";

const since = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function awakeText(a: StatusResponse["awake"]): string {
  // adapter on battery holds as agents does (task 450).
  if (a.holding && a.onBattery) return `Kept awake, for ${a.agents} agent${a.agents === 1 ? "" : "s"} (on battery, adapter falls back to agents)`;
  if (a.onBattery && a.unavailable === undefined) return "Not kept awake (on battery, adapter falls back to agents; no agent is working)";
  if (a.holding && a.mode === "adapter") return "Kept awake, always on the power adapter";
  if (a.holding && a.mode === "always") return "Kept awake, always";
  // A daemon of an older build says no mode: it held only for agents.
  if (a.holding) return `Kept awake, for ${a.agents} agent${a.agents === 1 ? "" : "s"}`;
  if (a.unavailable === "off") return `Not kept awake (${a.offBy ?? "SAMEBOARD_KEEP_AWAKE=off"})`;
  if (a.unavailable === "unavailable") return "Not kept awake (not available here)";
  return "Not kept awake (no agent is working)";
}

/** Each counted state's icon and name, in `countOpenTasks`' order; "doing by you", "with lead", "leading" and "approved" are counts of their own. */
const COUNTED: Record<StatusResponse["counts"][number]["state"], { icon: ColumnState; name: string }> = {
  backlog: { icon: "backlog", name: "Backlog" },
  ready: { icon: "ready", name: "Ready" },
  doing: { icon: "doing", name: "Doing" },
  "doing by you": { icon: "doing", name: "Doing by you" },
  attention: { icon: "attention", name: "Attention" },
  "with lead": { icon: "withLead", name: "With lead" },
  leading: { icon: "withLead", name: "Leading" },
  approved: { icon: "merging", name: "Approved" },
  failed: { icon: "failed", name: "Failed" },
  done: { icon: "done", name: "Done" },
  dropped: { icon: "dropped", name: "Dropped" },
};

/** A section's heading: 16 px semibold, an optional count pill and a muted line on the same line. */
function Heading({ children, count, about }: { children: ReactNode; count?: number; about?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
      <h2 className="text-base font-semibold text-ink-strong">{children}</h2>
      {count !== undefined && <span className="count-pill self-center">{count}</span>}
      {about !== undefined && <span className="text-sm text-ink-muted">{about}</span>}
    </div>
  );
}

function Row({ label, icon: Icon, children }: { label: string; icon: typeof Box; children: ReactNode }) {
  return (
    <div className="grid min-h-11 grid-cols-[minmax(0,1fr)] items-center gap-x-4 gap-y-0.5 border-b border-line px-4 py-2.5 @xl:grid-cols-[11rem_minmax(0,1fr)] last:border-b-0">
      <dt className="flex items-center gap-2 text-[13px] font-medium text-ink">
        <Icon aria-hidden="true" className="size-3.5 text-ink-muted" />
        {label}
      </dt>
      <dd className="min-w-0 text-sm text-ink-strong [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** What `sameboard status` shows, from the data given: the daemon's facts as rows, then the open tasks per state. */
export function Status({ status }: { status: StatusResponse }) {
  // countOpenTasks counts each open task once ("with lead" and "approved" are left out of "attention"), so the sum is the open tasks.
  const total = status.counts.reduce((n, c) => n + c.count, 0);
  return (
    <>
      <Heading>Daemon</Heading>
      <dl className="card @container mb-8">
        <Row label="Home" icon={FolderCog}>
          <span className="break-all font-mono text-[13px]">{status.home}</span>
        </Row>
        <Row label="Build" icon={Box}>
          <span className="font-mono text-[13px]">{status.build}</span>
        </Row>
        {status.installed !== status.build ? (
          <Row label="Installed" icon={Box}>
            <span className="font-mono text-[13px]">{status.installed}</span>. Run: <code className="rounded bg-sunken px-1 font-mono text-[13px]">sameboard restart</code>
          </Row>
        ) : null}
        <Row label="Running since" icon={CalendarClock}>
          <time dateTime={status.startedAt}>{since(status.startedAt)}</time>, up to {status.maxAgents} agent
          {status.maxAgents === 1 ? "" : "s"}
        </Row>
        <Row label="Mac awake" icon={Coffee}>
          {awakeText(status.awake)}
        </Row>
        {/* A daemon of an older build (`npm run dev:web`) says nothing of the phone. */}
        {status.phone === undefined ? null : (
          <Row label="Phone" icon={Smartphone}>
            <ul aria-label="Phone" data-warning={status.phone.warning ? "true" : undefined} className={status.phone.warning ? "-mx-2 rounded-(--radius-control) bg-warn-soft px-2 py-1 text-warn-ink" : undefined}>
              {status.phone.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Row>
        )}
      </dl>
      <Heading count={total}>Open tasks</Heading>
      <div className="mb-8">
        {status.counts.length === 0 ? (
          <p className="text-sm text-ink-muted">No open tasks.</p>
        ) : (
          <ul aria-label="Open tasks" className="flex flex-wrap gap-2">
            {status.counts.map(({ state, count }) => {
              const c = COUNTED[state];
              return (
                <li key={state} data-state={state} className="inline-flex h-8 items-center gap-1.5 rounded-(--radius-control) border border-line bg-surface px-2.5 text-[13px]">
                  <StateIcon state={c.icon} className="size-3.5" />
                  <span className="text-ink">{c.name}</span>
                  <span className="font-semibold tabular-nums text-ink-strong">{count}</span>
                  {state === "doing" && <span className="text-ink-muted">of {status.maxAgents}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

const meterTone = (percent: number) => (percent >= 90 ? "bg-danger" : percent >= 70 ? "bg-warn" : "bg-accent");
const HEAD = "h-8 px-4 text-left text-xs font-medium text-ink-muted";

/** What `sameboard usage` shows, from the data given: each limit of the Claude subscription, its share used, when it resets, when it was last seen. */
export function Usage({ usage }: { usage: UsageResponse }) {
  if (usage.every((l) => l.seenAt === null)) {
    return (
      <p className="rounded-(--radius-card) border border-dashed border-line-strong px-4 py-3 text-sm text-ink-muted">
        No agent has reported your Claude usage yet. It shows once one has run.
      </p>
    );
  }
  return (
    <>
      <div className="rounded-(--radius-card) border border-line bg-surface">
        <table aria-label="Claude usage" className="w-full border-collapse text-sm">
          <thead className="border-b border-line bg-lane">
            <tr>
              <th scope="col" className={`${HEAD} rounded-tl-(--radius-card)`}>Limit</th>
              <th scope="col" className={`${HEAD} w-[38%]`}>Used</th>
              <th scope="col" className={HEAD}>Resets</th>
              <th scope="col" className={`${HEAD} rounded-tr-(--radius-card)`}>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {usage.map((l) => {
              const percent = l.used === null ? null : Math.round(l.used * 100);
              return (
                <tr key={l.key} data-limit={l.key} className="border-b border-line last:border-b-0">
                  <td title={l.name} className="px-4 py-2.5 font-medium text-ink-strong [overflow-wrap:anywhere]">{l.name}</td>
                  <td className="px-4 py-2.5">
                    {percent === null ? (
                      <span className="text-ink-muted">not seen yet</span>
                    ) : (
                      <span className="flex items-center gap-3">
                        {l.resetsAt !== null && l.seenAt !== null ? (
                          <span
                            role="progressbar"
                            aria-label={`${l.name} used`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.min(100, percent)}
                            className="h-2 flex-1 overflow-hidden rounded-full bg-sunken"
                          >
                            <span className={`block h-full rounded-full ${meterTone(percent)}`} style={{ width: `${Math.min(100, percent)}%` }} />
                          </span>
                        ) : null}
                        <span className={`w-11 text-right font-semibold tabular-nums ${percent >= 90 ? "text-danger-ink" : "text-ink-strong"}`}>{percent}%</span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-ink">
                    {l.reset ? "Reset since last seen" : l.resetsAt !== null ? <time dateTime={l.resetsAt}>{since(l.resetsAt)}</time> : "–"}
                  </td>
                  <td className="px-4 py-2.5 text-ink-muted">{l.seenAt !== null ? <time dateTime={l.seenAt}>{since(l.seenAt)}</time> : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[13px] text-ink-muted">Read from your agents' output: the numbers move only while an agent works.</p>
    </>
  );
}

/** Today's recorded usage, an estimate at API prices, in the wording of `usageText`. */
export function UsageToday({ totals }: { totals: UsageTotalsResponse }) {
  return <span>Today: {totals.today.totals.costUsd === 0 && totals.today.totals.output === 0 ? "no usage yet" : totals.today.text}</span>;
}

/** The Status screen: the hold, the daemon's facts, the open tasks and the Claude usage, each read from the daemon. */
export function StatusView() {
  const { data, error } = useQuery(statusQuery);
  const usage = useQuery(usageQuery);
  const hold = useQuery(holdQuery);
  const totals = useQuery(usageTotalsQuery);
  return (
    <div className="max-w-[76rem]">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-ink-strong">Status</h1>
        <p className="mt-0.5 text-sm text-ink-muted">The daemon, its agents and your Claude usage.</p>
      </div>
      {hold.data !== undefined ? <HoldLine hold={hold.data} /> : null}
      {data !== undefined ? (
        <Status status={data} />
      ) : error !== null ? (
        <p className="mb-8 rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">Could not read the status: {error.message}</p>
      ) : (
        <p className="mb-8 text-sm text-ink-muted">Loading…</p>
      )}
      {usage.data !== undefined ? (
        <>
          <Heading about={totals.data !== undefined ? <UsageToday totals={totals.data} /> : undefined}>Claude usage</Heading>
          <Usage usage={usage.data} />
        </>
      ) : null}
    </div>
  );
}
