import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router";
import { AnswerBox } from "./AnswerBox.js";
import { isNotFound, taskQuery, type TaskDetail, type TaskState } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { PLAIN } from "./AnswerBox.js";
import { DeleteDoc } from "./DocView.js";
import { Markdown } from "./Markdown.js";
import { TaskActions } from "./TaskActions.js";

const STATE_NAME: Record<TaskState, string> = {
  backlog: "Backlog",
  ready: "Ready",
  doing: "Doing",
  attention: "Attention",
  failed: "Failed",
  done: "Done",
  dropped: "Dropped",
};

const STATE_COLOUR: Record<TaskState, string> = {
  backlog: "bg-slate-100 text-slate-700",
  ready: "bg-sky-100 text-sky-800",
  doing: "bg-indigo-100 text-indigo-800",
  attention: "bg-amber-100 text-amber-900",
  failed: "bg-red-100 text-red-800",
  done: "bg-emerald-100 text-emerald-800",
  dropped: "bg-slate-200 text-slate-600",
};

const local = (iso: string) => new Date(iso).toLocaleString();

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-8">
      <h2 className="mb-3 border-b border-slate-200 pb-1 text-sm font-semibold uppercase tracking-wide text-slate-600">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Facts({ task }: { task: TaskDetail }) {
  const facts: { name: string; value: ReactNode; mono?: boolean }[] = [
    { name: "Project", value: task.project },
    ...(task.dir !== null ? [{ name: "Directory", value: task.dir, mono: true }] : []),
    ...(task.worktree !== null ? [{ name: "Worktree", value: task.worktree, mono: true }] : []),
    ...(task.branch !== null ? [{ name: "Branch", value: task.branch, mono: true }] : []),
    ...(task.model !== null ? [{ name: "Model", value: task.model }] : []),
    { name: "Created", value: <time dateTime={task.createdAt}>{local(task.createdAt)}</time> },
    ...(task.failureReason !== null ? [{ name: "Failed", value: task.failureReason }] : []),
  ];
  return (
    <dl className="mt-4 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
      {facts.map(({ name, value, mono }) => (
        <div key={name} className="contents">
          <dt className="text-slate-500">{name}</dt>
          <dd className={`break-all ${mono ? "font-mono text-xs leading-5" : ""} ${name === "Failed" ? "text-red-700" : ""}`}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Conversation({ task }: { task: TaskDetail }) {
  const { asks } = task;
  if (asks.length === 0) return <p className="text-sm text-slate-500">The agent has not asked anything yet.</p>;
  return (
    <ol className="flex flex-col gap-4">
      {asks.map((ask) => (
        <li key={ask.label} data-ask={ask.label} className="rounded border border-slate-200">
          <div className="p-3">
            <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">Agent</span>
              <span className="font-mono">ask {ask.label}</span>
              <time dateTime={ask.createdAt}>{local(ask.createdAt)}</time>
            </div>
            <Markdown text={ask.question} />
          </div>
          {ask.answer !== null ? null : task.state === "attention" ? (
            <div data-waiting className="rounded-b border-t border-amber-200 bg-amber-50 p-3">
              <p className="mb-2 text-sm font-medium text-amber-900">Waiting for you</p>
              <AnswerBox ask={{ label: ask.label, taskId: task.id, project: task.project }} />
            </div>
          ) : (
            // The task left Attention with this ask open (closed, or failed): nothing to answer any more.
            <p data-unanswered className="rounded-b border-t border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
              Never answered
            </p>
          )}
          {ask.answer !== null && (
            <div data-answer className="rounded-b border-t border-slate-200 bg-slate-50 p-3">
              <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
                <span className="font-semibold text-slate-700">You</span>
                {ask.answeredAt !== null && <time dateTime={ask.answeredAt}>{local(ask.answeredAt)}</time>}
              </div>
              <Markdown text={ask.answer} />
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

function Docs({ task }: { task: TaskDetail }) {
  const { docs } = task;
  return (
    <ul className="flex flex-col gap-2">
      {docs.map((doc) => (
        <li key={doc.id} data-doc={doc.id}>
          {/* Closed at first; opening shows the doc rendered, here on the page. */}
          <details className="rounded border border-slate-200">
            <summary className="cursor-pointer px-3 py-2 text-sm">
              <span className="font-medium">{doc.title}</span>{" "}
              <span className="text-xs text-slate-500">
                doc {doc.id} · last written by {doc.writtenBy === "agent" ? "the agent" : "you"},{" "}
                <time dateTime={doc.updatedAt}>{local(doc.updatedAt)}</time>
              </span>
            </summary>
            <div className="border-t border-slate-200 p-3">
              <Markdown text={doc.body} />
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {/* Editing returns here: the task page goes along with the link. */}
                <Link className={PLAIN} to={`/docs/${doc.id}/edit`} state={{ back: `/tasks/${task.id}` }}>
                  Edit
                </Link>
                <DeleteDoc doc={doc} />
              </div>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

function PullRequests({ pullRequests }: { pullRequests: TaskDetail["pullRequests"] }) {
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {pullRequests.map((pr) => (
        <li key={pr.url} className="flex flex-wrap items-baseline gap-2">
          <a className="break-all text-sky-700 underline" href={pr.url} target="_blank" rel="noopener noreferrer">
            {pr.url}
          </a>
          <span data-field="pr-state" className="text-xs text-slate-600">
            {pr.state}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Everything about one task, top to bottom: heading, facts, description, pull requests, docs (each with Edit and Delete), conversation. */
export function Task({ task, now }: { task: TaskDetail; now: number }) {
  return (
    <article className="max-w-4xl">
      <header className="flex flex-wrap items-baseline gap-3">
        <h1 className="font-mono text-xl font-semibold">
          {task.project}#{task.id}
        </h1>
        <span data-field="state" className={`rounded px-2 py-0.5 text-sm font-medium ${STATE_COLOUR[task.state]}`}>
          {STATE_NAME[task.state]}
        </span>
        {task.triage && (
          <span data-field="triage" title="Filed by an agent while working" className="rounded bg-amber-100 px-2 py-0.5 text-sm font-medium text-amber-800">
            triage
          </span>
        )}
        <time className="text-sm text-slate-500" dateTime={task.stateSince} title={local(task.stateSince)}>
          for {age(task.stateSince, now)}
        </time>
      </header>
      <div className="mt-3">
        <TaskActions task={task} />
      </div>
      <Facts task={task} />
      <Section title="Description">
        <Markdown text={task.description} />
      </Section>
      {task.pullRequests.length > 0 && (
        <Section title="Pull requests">
          <PullRequests pullRequests={task.pullRequests} />
        </Section>
      )}
      {task.docs.length > 0 && (
        <Section title="Docs">
          <Docs task={task} />
        </Section>
      )}
      <Section title="Conversation">
        <Conversation task={task} />
      </Section>
    </article>
  );
}

/**
 * The task screen, at `/tasks/<number>`. The board's choices come along in the
 * address (`?project=demo&closed=1`) and go back with the link to the board.
 */
export function TaskView() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  const task = useQuery(taskQuery(id));
  const now = useNow();
  return (
    <section>
      <p className="mb-4 text-sm">
        <Link className="text-sky-700 underline" to={{ pathname: "/", search }}>
          ← Back to the board
        </Link>
      </p>
      {task.data !== undefined ? (
        <Task task={task.data} now={now} />
      ) : task.error === null ? (
        <p className="text-slate-500">Loading…</p>
      ) : isNotFound(task.error) ? (
        <>
          <h1 className="mb-2 text-xl font-semibold">No such task</h1>
          <p className="text-slate-600">
            There is no task numbered <span className="font-mono">{id}</span>.
          </p>
        </>
      ) : (
        <p className="text-red-600">Could not read the task: {task.error.message}</p>
      )}
    </section>
  );
}
