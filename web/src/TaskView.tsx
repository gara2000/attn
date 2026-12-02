import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router";
import { AnswerBox, AskKindBadge } from "./AnswerBox.js";
import { editTask, isNotFound, taskQuery, type TaskDetail, type TaskState } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { AddDependency, DependsOn, NeededBy, TaskLink } from "./Dependencies.js";
import { BUTTON, PLAIN } from "./AnswerBox.js";
import { DeleteDoc } from "./DocView.js";
import { Markdown } from "./Markdown.js";
import { TaskActions } from "./TaskActions.js";
import { TriageBadge } from "./TriageBadge.js";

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

const open = (task: TaskDetail) => task.state !== "done" && task.state !== "dropped";

/** A value that can be put on the clipboard with one click. */
function CopyButton({ what, value }: { what: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Copy the ${what}`}
      title={`Copy the ${what}`}
      className="ml-2 rounded border border-slate-300 px-1 text-xs text-slate-600 hover:bg-slate-100"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

type Fact = { name: string; value: ReactNode; mono?: boolean; copy?: string };

function FactList({ facts }: { facts: Fact[] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      {facts.map(({ name, value, mono, copy }) => (
        <div key={name} className="contents">
          <dt className="text-slate-500">{name}</dt>
          <dd className={`break-all ${mono ? "font-mono text-xs leading-5" : ""}`}>
            {value}
            {copy !== undefined && <CopyButton what={name.toLowerCase()} value={copy} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Sorted by use: project, model, branch and creation time show; directory and worktree are folded. */
function Details({ task }: { task: TaskDetail }) {
  const shown: Fact[] = [
    { name: "Project", value: task.project },
    ...(task.model !== null ? [{ name: "Model", value: task.model }] : []),
    ...(task.branch !== null ? [{ name: "Branch", value: task.branch, mono: true, copy: task.branch }] : []),
    { name: "Created", value: <time dateTime={task.createdAt}>{local(task.createdAt)}</time> },
  ];
  const folded: Fact[] = [
    ...(task.dir !== null ? [{ name: "Directory", value: task.dir, mono: true, copy: task.dir }] : []),
    ...(task.worktree !== null ? [{ name: "Worktree", value: task.worktree, mono: true, copy: task.worktree }] : []),
  ];
  return (
    <>
      <FactList facts={shown} />
      {folded.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-slate-600">{folded.map((f) => f.name).join(", ")}</summary>
          <div className="mt-1">
            <FactList facts={folded} />
          </div>
        </details>
      )}
    </>
  );
}

function Dependencies({ task }: { task: TaskDetail }) {
  const isOpen = open(task);
  return (
    <>
      <dl className="flex flex-col gap-2 text-sm">
        {task.dependsOn.length > 0 && (
          <div>
            <dt className="text-slate-500">Depends on</dt>
            <dd>
              <DependsOn task={task} open={isOpen} />
            </dd>
          </div>
        )}
        {task.neededBy.length > 0 && (
          <div>
            <dt className="text-slate-500">Needed by</dt>
            <dd>
              <NeededBy task={task} />
            </dd>
          </div>
        )}
      </dl>
      {isOpen && <AddDependency task={task} />}
    </>
  );
}

type Ask = TaskDetail["asks"][number];
type Note = TaskDetail["notes"][number];
type Entry = { ask: Ask; note: null } | { ask: null; note: Note };

/** A moment as an age ("2 h ago"), the exact time on hover. */
function Ago({ iso, now, className }: { iso: string; now: number; className?: string }) {
  const a = age(iso, now);
  return (
    <time className={className} dateTime={iso} title={local(iso)}>
      {a === "now" ? "just now" : `${a} ago`}
    </time>
  );
}

/** The first line of a question with text in it, without a heading's `#`. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "")
    ?.replace(/^#+\s*/, "") ?? "";

/** The open ask of a task waiting on it: the one the callout shows, and the conversation leaves out. */
const waitingAsk = (task: TaskDetail): Ask | null =>
  task.state === "attention" ? (task.asks.find((a) => a.answer === null) ?? null) : null;

/** The agent's part of an ask: who, which ask, its kind and when, then the question. */
function Question({ ask, now }: { ask: Ask; now: number }) {
  return (
    <>
      <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
        <span className="font-semibold text-slate-700">Agent</span>
        <span className="font-mono">ask {ask.label}</span>
        <AskKindBadge kind={ask.kind} />
        <Ago iso={ask.createdAt} now={now} />
      </div>
      <Markdown text={ask.question} />
    </>
  );
}

/**
 * An ask in the conversation, with its answer, or "Never answered" when the task left Attention with it open.
 * An older answered one is folded to one line (kind, the question's first line, when); a click opens it, and folds it again.
 */
function Ask({ ask, now, folded, onToggle }: { ask: Ask; now: number; folded: boolean | null; onToggle: () => void }) {
  if (folded === true) {
    return (
      <li data-ask={ask.label} data-folded="">
        <button
          type="button"
          aria-expanded={false}
          className="flex w-full items-baseline gap-2 rounded border border-slate-200 bg-white px-3 py-1.5 text-left text-sm hover:bg-slate-50"
          onClick={onToggle}
        >
          <AskKindBadge kind={ask.kind} />
          <span className="min-w-0 flex-1 truncate">{firstLine(ask.question)}</span>
          <Ago iso={ask.createdAt} now={now} className="shrink-0 text-xs text-slate-500" />
        </button>
      </li>
    );
  }
  return (
    <li data-ask={ask.label} className="rounded border border-slate-200 bg-white">
      {folded === false && (
        <button
          type="button"
          aria-expanded={true}
          className="block w-full border-b border-slate-100 px-3 py-1 text-left text-xs text-slate-500 hover:bg-slate-50"
          onClick={onToggle}
        >
          Fold
        </button>
      )}
      <div className="p-3">
        <Question ask={ask} now={now} />
      </div>
      {ask.answer === null ? (
        <p data-unanswered className="rounded-b border-t border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          Never answered
        </p>
      ) : (
        // Your voice: tinted, with a left edge, so it is told apart from the agent's at a glance.
        <div data-answer className="rounded-b border-t border-l-4 border-t-slate-200 border-l-sky-400 bg-sky-50 p-3">
          <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
            <span className="font-semibold text-slate-700">You</span>
            {ask.answeredAt !== null && <Ago iso={ask.answeredAt} now={now} />}
          </div>
          <Markdown text={ask.answer} />
        </div>
      )}
    </li>
  );
}

/** Something the agent said without stopping: no box and nothing to answer, so it is not taken for a question. */
function Note({ note, now }: { note: Note; now: number }) {
  return (
    <li data-note={note.id} className="border-l-2 border-dashed border-slate-300 pl-3 text-sm text-slate-600">
      <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
        <span>Agent</span>
        <span>note</span>
        <Ago iso={note.createdAt} now={now} />
      </div>
      <Markdown text={note.text} />
    </li>
  );
}

/** The held line's tasks, each a link with its state; a dropped one in bold, as it will never be Done. */
function HeldBy({ heldBy }: { heldBy: TaskDetail["heldBy"] }) {
  return (
    <>
      {heldBy.map((t, i) => (
        <span key={t.id} data-held-by={t.id} className={t.state === "dropped" ? "font-semibold" : undefined}>
          {i > 0 && ", "}
          <TaskLink task={t} />
        </span>
      ))}
    </>
  );
}

const CALLOUT = "mt-4 rounded border p-3";

/**
 * Where the task stands, under the heading, only when there is something to say: the open ask with its
 * box (Attention), the box that resumes a paused task, the failure reason, or the tasks a held one waits for.
 */
function Callout({ task, now }: { task: TaskDetail; now: number }) {
  const waiting = waitingAsk(task);
  if (waiting !== null) {
    return (
      <div data-callout="attention" data-ask={waiting.label} className={`${CALLOUT} border-amber-300 bg-amber-50`}>
        <div className="rounded border border-amber-200 bg-white p-3">
          <Question ask={waiting} now={now} />
        </div>
        <div data-waiting className="mt-3">
          <p className="mb-2 text-sm font-medium text-amber-900">Waiting for you</p>
          <AnswerBox ask={{ label: waiting.label, taskId: task.id, project: task.project, decisions: waiting.decisions }} />
        </div>
      </div>
    );
  }
  if (task.state === "attention" && task.paused !== null) {
    return (
      <div data-callout="paused" data-paused className={`${CALLOUT} border-amber-300 bg-amber-50`}>
        <p className="mb-2 flex flex-wrap items-baseline gap-2 text-sm font-medium text-amber-900">
          {task.paused.line}
          <Ago iso={task.paused.since} now={now} className="text-xs font-normal text-slate-500" />
        </p>
        <AnswerBox ask={{ label: null, taskId: task.id, project: task.project }} />
      </div>
    );
  }
  if (task.state === "failed" && task.failureReason !== null) {
    return (
      <div data-callout="failed" className={`${CALLOUT} border-red-300 bg-red-50 text-red-900`}>
        <p data-field="failed" className="whitespace-pre-wrap break-words text-sm">
          <span className="font-semibold">Failed:</span> {task.failureReason}
        </p>
      </div>
    );
  }
  if (task.state === "ready" && task.heldBy.length > 0) {
    const dropped = task.heldBy.some((t) => t.state === "dropped");
    return (
      <div
        data-callout="held"
        data-dropped={dropped || undefined}
        className={`${CALLOUT} border-dashed border-sky-400 bg-sky-50 text-sm text-sky-950`}
      >
        <p data-field="held" className="break-words">
          {dropped && "⚠ "}
          <span className="font-semibold">Held:</span> waits for <HeldBy heldBy={task.heldBy} />
        </p>
        {dropped && (
          <p className="mt-1 text-amber-900">A task it waits for was dropped, so it will not start: remove that dependency or drop this task.</p>
        )}
      </div>
    );
  }
  return null;
}

/**
 * The conversation, newest first unless the button reverses it; the order is not remembered. The open ask is
 * in the callout, not here. The newest ask here is open; the older answered ones are one line each until opened.
 */
function Conversation({ task, now }: { task: TaskDetail; now: number }) {
  const [newestFirst, setNewestFirst] = useState(true);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const waiting = waitingAsk(task);
  const asks = task.asks.filter((a) => a !== waiting);
  const { notes } = task;
  if (asks.length === 0 && notes.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        {waiting !== null ? "Nothing before the open ask, above." : "The agent has not asked anything yet."}
      </p>
    );
  }
  const latest = asks.reduce<Ask | null>((l, a) => (l === null || Date.parse(a.createdAt) >= Date.parse(l.createdAt) ? a : l), null);
  const foldable = asks.filter((a) => a !== latest && a.answer !== null).map((a) => a.label);
  const allOpen = foldable.every((l) => opened.has(l));
  const entries: Entry[] = [...notes.map((note) => ({ note, ask: null })), ...asks.map((ask) => ({ ask, note: null }))];
  entries.sort((a, b) => Date.parse((a.ask ?? a.note).createdAt) - Date.parse((b.ask ?? b.note).createdAt));
  const shown = newestFirst ? entries.reverse() : entries;
  const toggle = (label: string) => {
    const next = new Set(opened);
    if (!next.delete(label)) next.add(label);
    setOpened(next);
  };
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <button
          type="button"
          data-order={newestFirst ? "newest" : "oldest"}
          className={PLAIN}
          title="Reverse the order"
          onClick={() => setNewestFirst(!newestFirst)}
        >
          {newestFirst ? "Newest first ↓" : "Oldest first ↑"}
        </button>
        {foldable.length > 0 && (
          <button type="button" className={PLAIN} onClick={() => setOpened(allOpen ? new Set() : new Set(foldable))}>
            {allOpen ? "Collapse" : "Expand all"}
          </button>
        )}
      </div>
      <ol className="flex flex-col gap-4">
        {shown.map((entry) =>
          entry.ask !== null ? (
            <Ask
              key={entry.ask.label}
              ask={entry.ask}
              now={now}
              folded={foldable.includes(entry.ask.label) ? !opened.has(entry.ask.label) : null}
              onToggle={() => toggle(entry.ask!.label)}
            />
          ) : (
            <Note key={`note ${entry.note.id}`} note={entry.note} now={now} />
          ),
        )}
      </ol>
    </>
  );
}

function Docs({ task, now }: { task: TaskDetail; now: number }) {
  const docs = [...task.docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <ul className="flex flex-col gap-2">
      {docs.map((doc) => (
        <li key={doc.id} data-doc={doc.id}>
          {/* Closed at first; opening shows the doc rendered, here on the page. */}
          <details className="rounded border border-slate-200">
            <summary className="cursor-pointer px-2 py-1.5 text-sm">
              <span className="font-medium">{doc.title}</span>{" "}
              <span className="text-xs text-slate-500">
                {doc.writtenBy === "agent" ? "agent" : "you"} ·{" "}
                <time dateTime={doc.updatedAt} title={local(doc.updatedAt)}>
                  {age(doc.updatedAt, now)} ago
                </time>
              </span>
            </summary>
            <div className="border-t border-slate-200 p-2">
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

/**
 * A pull request's state as GitHub shows it: a pill in GitHub's colour, with
 * GitHub's Octicon (16px paths from github.com/primer/octicons, MIT licence).
 */
const PR_STATE: Record<TaskDetail["pullRequests"][number]["state"], { label: string; colour: string; icon: string }> = {
  open: {
    label: "Open",
    colour: "bg-[#1f883d]",
    icon: "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
  },
  merged: {
    label: "Merged",
    colour: "bg-[#8250df]",
    icon: "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z",
  },
  closed: {
    label: "Closed",
    colour: "bg-[#cf222e]",
    icon: "M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 12.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm0-9a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm9.5 9a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
  },
};

function PullRequestState({ state }: { state: TaskDetail["pullRequests"][number]["state"] }) {
  const { label, colour, icon } = PR_STATE[state];
  return (
    <span
      data-field="pr-state"
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-white ${colour}`}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
        <path d={icon} />
      </svg>
      {label}
    </span>
  );
}

/**
 * The task's description, with Edit while the task is open: a text box holding it,
 * saved as `switch task edit --description` does. A refusal is shown as the daemon
 * said it, and what was typed is kept.
 */
function Description({ task }: { task: TaskDetail }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const save = useMutation({
    mutationFn: (description: string) => editTask(task.id, { description }),
    onSuccess: () => {
      setEditing(false);
      return queryClient.invalidateQueries();
    },
  });
  const open = task.state !== "done" && task.state !== "dropped";
  const started = task.state !== "backlog" && task.state !== "ready";
  if (!editing) {
    return (
      <>
        <Markdown text={task.description} />
        {open && (
          <div className="mt-3">
            <button
              type="button"
              className={PLAIN}
              onClick={() => {
                save.reset();
                setText(task.description);
                setEditing(true);
              }}
            >
              Edit description
            </button>
          </div>
        )}
      </>
    );
  }
  const busy = save.isPending;
  return (
    <form
      aria-label={`Edit the description of ${task.project}#${task.id}`}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(text);
      }}
    >
      <textarea
        aria-label="Description"
        className="min-h-60 w-full rounded border border-slate-300 bg-white p-2 font-mono text-sm"
        value={text}
        disabled={busy}
        autoFocus
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`} disabled={busy}>
          Save
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </button>
        {started && (
          <span className="text-xs text-slate-500">Its agent has started and keeps the description it started with.</span>
        )}
      </div>
      {save.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {save.error.message}
        </p>
      )}
    </form>
  );
}

function PullRequests({ pullRequests }: { pullRequests: TaskDetail["pullRequests"] }) {
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {pullRequests.map((pr) => (
        <li key={pr.url} className="flex flex-wrap items-baseline gap-2">
          <a className="break-all text-sky-700 underline" title={pr.url} href={pr.url} target="_blank" rel="noopener noreferrer">
            {pr.url.match(/\/pull\/(\d+)/)?.[1] !== undefined ? `#${pr.url.match(/\/pull\/(\d+)/)![1]}` : pr.url}
          </a>
          <PullRequestState state={pr.state} />
        </li>
      ))}
    </ul>
  );
}

/** Whether the window is at least 1024px wide, where the rail sits beside the main column. */
const WIDE = "(min-width: 1024px)";
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = typeof window.matchMedia === "function" ? window.matchMedia(WIDE) : null;
      query?.addEventListener("change", notify);
      return () => query?.removeEventListener("change", notify);
    },
    () => (typeof window.matchMedia === "function" ? window.matchMedia(WIDE).matches : true),
  );
}

/**
 * Everything about one task, in two columns on a wide window: the main column (heading, description,
 * conversation) and a rail that stays in view (actions, details, dependencies, pull requests, docs).
 * Below 1024px the rail comes above the main column, its details folded in one `<details>`.
 */
export function Task({ task, now }: { task: TaskDetail; now: number }) {
  const wide = useWide();
  const rest = (
    <>
      <Section title="Details">
        <Details task={task} />
      </Section>
      {(task.dependsOn.length > 0 || task.neededBy.length > 0 || open(task)) && (
        <Section title="Dependencies">
          <Dependencies task={task} />
        </Section>
      )}
      {task.pullRequests.length > 0 && (
        <Section title="Pull requests">
          <PullRequests pullRequests={task.pullRequests} />
        </Section>
      )}
      {task.docs.length > 0 && (
        <Section title="Docs">
          <Docs task={task} now={now} />
        </Section>
      )}
    </>
  );
  return (
    <article className="grid grid-cols-1 gap-x-8 lg:max-w-[76rem] lg:grid-cols-[minmax(0,56rem)_20rem]">
      {/* The heading and the callout together, so the callout is directly under the heading on a narrow window too. */}
      <div className="lg:col-start-1 lg:row-start-1">
        <header>
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="font-mono text-xl font-semibold">
              {task.project}#{task.id}
            </h1>
            <span data-field="state" className={`rounded px-2 py-0.5 text-sm font-medium ${STATE_COLOUR[task.state]}`}>
              {STATE_NAME[task.state]}
            </span>
            <TriageBadge filedBy={task.filedBy} className="px-2 py-0.5 text-sm font-medium" />
            <time className="text-sm text-slate-500" dateTime={task.stateSince} title={local(task.stateSince)}>
              for {age(task.stateSince, now)}
            </time>
          </div>
          <p data-field="title" className="mt-1 text-lg">
            {task.title}
          </p>
        </header>
        <Callout task={task} now={now} />
      </div>
      <aside
        aria-label="Task rail"
        className="mt-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto lg:sticky lg:top-4"
      >
        <TaskActions task={task} />
        {wide ? (
          rest
        ) : (
          <details className="mt-3 rounded border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">Details</summary>
            {rest}
          </details>
        )}
      </aside>
      <div className="lg:col-start-1 lg:row-start-2">
        <Section title="Description">
          <Description task={task} />
        </Section>
        <Section title="Conversation">
          <Conversation task={task} now={now} />
        </Section>
      </div>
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
        // A task reached from another one starts afresh: nothing typed on the other is carried over.
        <Task key={task.data.id} task={task.data} now={now} />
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
