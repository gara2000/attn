import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { AnswerBox, AskKindBadge } from "./AnswerBox.js";
import { asksQuery, type OpenAskSummary } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { Markdown } from "./Markdown.js";

/** The queue: every ask waiting, oldest first, each with its task, its question and the box to answer it. */
export function Attention({ asks, now }: { asks: OpenAskSummary[]; now: number }) {
  if (asks.length === 0) return <p className="text-slate-500">Nothing is waiting for you.</p>;
  return (
    <ol aria-label="Asks waiting for you" className="flex max-w-4xl flex-col gap-6">
      {asks.map((ask) => (
        <li key={ask.label} data-ask={ask.label} className="rounded border border-amber-300">
          <div className="flex flex-wrap items-baseline gap-2 rounded-t border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm">
            <Link className="font-mono font-semibold text-sky-700 underline" to={`/tasks/${ask.taskId}`}>
              {ask.project}#{ask.taskId}
            </Link>
            <AskKindBadge kind={ask.kind} />
            <span data-field="title" className="min-w-0 flex-1 break-words">
              {ask.title}
            </span>
            <time className="text-xs text-slate-500" dateTime={ask.createdAt} title={new Date(ask.createdAt).toLocaleString()}>
              asked {age(ask.createdAt, now)} ago
            </time>
          </div>
          <div className="p-3">
            <Markdown text={ask.question} />
          </div>
          <div className="border-t border-slate-200 bg-slate-50 p-3">
            <AnswerBox ask={ask} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The Attention screen, at `/attention`. Kept current by the event stream like every other screen. */
export function AttentionView() {
  const asks = useQuery(asksQuery);
  const now = useNow();
  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Attention</h1>
      {asks.data !== undefined ? (
        <Attention asks={asks.data} now={now} />
      ) : asks.error === null ? (
        <p className="text-slate-500">Loading…</p>
      ) : (
        <p className="text-red-600">Could not read the queue: {asks.error.message}</p>
      )}
    </section>
  );
}
