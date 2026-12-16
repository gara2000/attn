import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { AskKindBadge, Dismissal, MessageBox, PLAIN } from "./MessageBox.js";
import {
  approvePullRequest,
  asksQuery,
  type AskKind,
  type OpenAskSummary,
  type TaskDocSummary,
  type WaitingSummary,
} from "./api.js";
import { pullRequestLabel, Recommendation } from "./TaskView.js";
import { age, useNow } from "./BoardView.js";
import { Markdown } from "./Markdown.js";
import { Attachments } from "./Attachments.js";
import { writer } from "./DocsView.js";
import { DEFAULT_PRIORITY } from "../../src/core/priority.js";
import { PriorityMark } from "./PriorityMark.js";
import { DocLink, DocViewer } from "./DocViewer.js";

/** The queue: every ask waiting and every paused task, highest priority first, then oldest first, each with its task, its question (or the pause's line) and the message box. */
export function Attention({ asks, now }: { asks: WaitingSummary[]; now: number }) {
  if (asks.length === 0) return <p className="text-slate-500">Nothing is waiting for you.</p>;
  return (
    <ol aria-label="Asks waiting for you" className="flex max-w-4xl flex-col gap-6">
      {asks.map((ask) => (
        <li
          key={ask.label ?? `paused-${ask.taskId}`}
          {...(ask.label === null ? { "data-paused": ask.taskId } : { "data-ask": ask.label })}
          className="rounded border border-amber-300"
        >
          <div className="flex flex-wrap items-baseline gap-2 rounded-t border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm">
            <Link className="font-mono font-semibold text-sky-700 underline" to={`/tasks/${ask.taskId}`}>
              {ask.project}#{ask.taskId}
            </Link>
            {ask.label !== null && <AskKindBadge kind={ask.kind} />}
            {ask.priority !== DEFAULT_PRIORITY && <PriorityMark priority={ask.priority} />}
            <span data-field="title" className="min-w-0 flex-1 break-words">
              {ask.title}
            </span>
            <time className="text-xs text-slate-500" dateTime={ask.createdAt} title={new Date(ask.createdAt).toLocaleString()}>
              {ask.label === null ? "paused" : "asked"} {age(ask.createdAt, now)} ago
            </time>
          </div>
          <div className="p-3">
            <Dismissal reason={ask.dismissal} />
            {ask.label !== null && <Recommendation lead={ask.passedBy} text={ask.recommendation} />}
            <Markdown text={ask.label === null ? ask.line : ask.question} />
            {ask.label !== null && <Attachments attachments={ask.attachments} />}
          </div>
          <QueueDocs docs={ask.docs} now={now} />
          {ask.label !== null && ask.kind === "handback" && <Approvals ask={ask} />}
          <div className="border-t border-slate-200 bg-slate-50 p-3">
            <MessageBox
              task={{ id: ask.taskId, project: ask.project }}
              situation={ask.label === null ? "paused" : "question"}
              question={ask.label === null ? undefined : ask}
              where="above"
            />
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The task's docs under its ask, newest first, each named with who last wrote it and when, a link
 * opening it in the viewer over the queue, as on the task page. Nothing when it has none.
 */
function QueueDocs({ docs, now }: { docs: TaskDocSummary[]; now: number }) {
  if (docs.length === 0) return null;
  const sorted = [...docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <div data-field="docs" className="flex flex-col gap-1 border-t border-slate-200 px-3 py-2 text-sm">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Docs</h3>
      <ul className="flex flex-col gap-1">
        {sorted.map((doc) => (
          <li key={doc.id} data-doc={doc.id}>
            <DocLink doc={doc} className="font-medium text-sky-700 underline">
              {doc.title}
            </DocLink>{" "}
            <span className="text-xs text-slate-500">
              {writer(doc.writtenBy)} ·{" "}
              <time dateTime={doc.updatedAt} title={new Date(doc.updatedAt).toLocaleString()}>
                {age(doc.updatedAt, now)} ago
              </time>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A hand-back's open pull requests that can be approved, each with the task page's button, approving it
 * at the head commit the daemon last saw (ADR 0009). Once every one is approved the task waits to merge and leaves the queue.
 * Nothing is shown when none can be approved.
 */
function Approvals({ ask }: { ask: OpenAskSummary }) {
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (pr: number) => approvePullRequest(ask.taskId, pr),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const approvable = ask.pullRequests.filter((pr) => pr.state === "open" && pr.approvedHead === null && pr.head !== null);
  if (approvable.length === 0) return null;
  return (
    <div data-field="approvals" className="flex flex-col gap-2 border-t border-slate-200 px-3 py-2 text-sm">
      {approvable.map((pr) => {
        const name = pullRequestLabel(pr.url);
        const head = pr.head!;
        return (
          <div key={pr.url} data-pr={pr.number} className="flex flex-wrap items-baseline gap-2">
            <a className="break-all text-sky-700 underline" title={pr.url} href={pr.url} target="_blank" rel="noopener noreferrer">
              {name}
            </a>
            <button
              type="button"
              className={PLAIN}
              disabled={action.isPending}
              aria-label={`Approve ${name} at ${head.slice(0, 7)}`}
              title={`Approve commit ${head}: it may then merge without waiting for you`}
              onClick={() => action.mutate(pr.number)}
            >
              Approve PR at <span className="font-mono">{head.slice(0, 7)}</span>
            </button>
          </div>
        );
      })}
      {action.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {action.error.message}
        </p>
      )}
    </div>
  );
}

/** What an ask wants; a paused task wants nothing of a kind. */
const kindOf = (w: WaitingSummary): AskKind | undefined => (w.label === null ? undefined : w.kind);

/** The kinds the queue can be narrowed to, in the order of the choices, each with its name there. */
const KINDS: readonly { kind: AskKind; name: string; none: string }[] = [
  { kind: "question", name: "Question", none: "No question is waiting for you." },
  { kind: "plan", name: "Plan", none: "No plan is waiting for you." },
  { kind: "handback", name: "Handback", none: "No handback is waiting for you." },
];

/**
 * The queue with its choice of kind above it: all, or the asks of one kind, each choice
 * with how many wait; a paused task has no kind and is only under all. Narrowing happens here, on the whole queue the API gave.
 */
export function FilteredAttention({
  asks,
  now,
  kind,
  onKind,
}: {
  asks: WaitingSummary[];
  now: number;
  kind: AskKind | undefined;
  onKind: (kind: AskKind | undefined) => void;
}) {
  if (asks.length === 0) return <Attention asks={asks} now={now} />;
  const chosen = KINDS.find((k) => k.kind === kind);
  const shown = chosen === undefined ? asks : asks.filter((a) => kindOf(a) === chosen.kind);
  const choices = [
    { kind: undefined as AskKind | undefined, name: "All", count: asks.length },
    ...KINDS.map((k) => ({ kind: k.kind as AskKind | undefined, name: k.name, count: asks.filter((a) => kindOf(a) === k.kind).length })),
  ];
  return (
    <>
      <div role="group" aria-label="Kind of ask" className="mb-4 flex flex-wrap gap-2 text-sm">
        {choices.map((c) => {
          const pressed = c.kind === chosen?.kind;
          return (
            <button
              key={c.name}
              type="button"
              aria-pressed={pressed}
              data-kind={c.kind ?? "all"}
              className={`rounded border px-3 py-1 ${
                pressed ? "border-sky-700 bg-sky-700 font-medium text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
              onClick={() => onKind(c.kind)}
            >
              {c.name} ({c.count})
            </button>
          );
        })}
      </div>
      {shown.length === 0 ? <p className="text-slate-500">{chosen!.none}</p> : <Attention asks={shown} now={now} />}
    </>
  );
}

/**
 * The Attention screen, at `/attention`. Kept current by the event stream like every other screen.
 * The kind shown is kept in the address (`?kind=plan`); none, or one that is not a kind, shows all.
 */
export function AttentionView() {
  const asks = useQuery(asksQuery);
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const kind = KINDS.find((k) => k.kind === params.get("kind"))?.kind;
  const setKind = (next: AskKind | undefined) =>
    setParams((current) => {
      const to = new URLSearchParams(current);
      if (next === undefined) to.delete("kind");
      else to.set("kind", next);
      return to;
    });
  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Attention</h1>
      {asks.data !== undefined ? (
        <FilteredAttention asks={asks.data} now={now} kind={kind} onKind={setKind} />
      ) : asks.error === null ? (
        <p className="text-slate-500">Loading…</p>
      ) : (
        <p className="text-red-600">Could not read the queue: {asks.error.message}</p>
      )}
      {/* Every waiting ask's docs, whatever the kind shown: a doc in the address opens over the queue. */}
      <DocViewer docs={asks.data?.flatMap((a) => a.docs) ?? []} />
    </section>
  );
}
