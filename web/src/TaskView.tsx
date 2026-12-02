import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { editTask, isNotFound, taskQuery, type ConversationMessage, type TaskDetail } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { AddDependency, DependsOn, NeededBy } from "./Dependencies.js";
import { AskKindBadge, BUTTON, MessageBox, PLAIN } from "./MessageBox.js";
import { DeleteDoc } from "./DocView.js";
import { writer } from "./DocsView.js";
import { Markdown } from "./Markdown.js";
import { StatePill, stateBar } from "./stateColour.js";
import { actionsFor, ModelForm, MoveForm, RailActions, useOtherProjects } from "./TaskActions.js";
import { TriageBadge } from "./TriageBadge.js";
import { TypeBadge } from "./TypeBadge.js";

const local = (iso: string) => new Date(iso).toLocaleString();

/** A titled part of the page; `action`, when given, sits at the right of its heading. */
function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-8">
      <div className="mb-3 flex items-end justify-between gap-2 border-b border-slate-200 pb-1">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-600">{title}</h2>
        {action}
      </div>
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

/** A fact that can be edited where it is shown: `edit` is the ✎ beside it, `editor` what it opens under it. */
type Fact = { name: string; value: ReactNode; mono?: boolean; copy?: string; edit?: () => void; editor?: ReactNode };

function FactList({ facts }: { facts: Fact[] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      {facts.map(({ name, value, mono, copy, edit, editor }) => (
        <div key={name} className="contents">
          <dt className="text-slate-500">{name}</dt>
          <dd className={`break-all ${mono ? "font-mono text-xs leading-5" : ""}`}>
            {value}
            {copy !== undefined && <CopyButton what={name.toLowerCase()} value={copy} />}
            {edit !== undefined && editor === undefined && (
              <button
                type="button"
                aria-label={`Change the ${name.toLowerCase()}`}
                title={`Change the ${name.toLowerCase()}`}
                className="ml-2 rounded px-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                onClick={edit}
              >
                ✎
              </button>
            )}
            {editor !== undefined && <div className="mt-1 mb-2">{editor}</div>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Sorted by use: project, model, branch and creation time show; directory and worktree are folded.
 * A ✎ beside Project moves the task (when there is another active project), beside Model changes
 * its model (while the task is open), each opening its form under the value.
 */
function Details({ task }: { task: TaskDetail }) {
  const [editing, setEditing] = useState<"move" | "model" | undefined>(undefined);
  const others = useOtherProjects(task.project);
  const offered = actionsFor(task.state);
  const stop = () => setEditing(undefined);
  const editForm = "flex flex-wrap items-center gap-2";
  const shown: Fact[] = [
    {
      name: "Project",
      value: task.project,
      ...(offered.includes("move") && others.length > 0 ? { edit: () => setEditing("move") } : {}),
      ...(editing === "move" ? { editor: <MoveForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
    },
    {
      name: "Model",
      value: task.model ?? <span className="text-slate-500">default</span>,
      ...(offered.includes("model") ? { edit: () => setEditing("model") } : {}),
      ...(editing === "model" ? { editor: <ModelForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
    },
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

type Kind<K extends ConversationMessage["kind"]> = Extract<ConversationMessage, { kind: K }>;

const Time = ({ iso }: { iso: string }) => <time dateTime={iso}>{local(iso)}</time>;

/** A question in its box, with whether it waits or was left without an answer. */
function Question({ message }: { message: Kind<"question"> }) {
  return (
    <li data-message="question" data-ask={message.label} className="rounded border border-slate-200">
      <div className="p-3">
        <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-700">Agent</span>
          <span className="font-mono">ask {message.label}</span>
          <AskKindBadge kind={message.askKind} />
          <Time iso={message.createdAt} />
        </div>
        <Markdown text={message.text} />
      </div>
      {message.status === "waiting" && (
        <p data-waiting className="rounded-b border-t border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
          Waiting for you
        </p>
      )}
      {message.status === "unanswered" && (
        // The task left Attention with this ask open (closed, or failed): nothing to answer any more.
        <p data-unanswered className="rounded-b border-t border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          Never answered
        </p>
      )}
    </li>
  );
}

/** Whether the agent has a message of the developer's, and when it got it: the hour alone on the day it was sent. */
function HandedOver({ message }: { message: Kind<"developer"> }) {
  if (!message.handedOver) return <span data-field="handed-over">not handed over yet</span>;
  if (message.handedOverAt === null) return <span data-field="handed-over">handed over</span>;
  const at = new Date(message.handedOverAt);
  const sameDay = at.toDateString() === new Date(message.createdAt).toDateString();
  return (
    <span data-field="handed-over">
      handed over at{" "}
      <time dateTime={message.handedOverAt} title={local(message.handedOverAt)}>
        {sameDay ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : local(message.handedOverAt)}
      </time>
    </span>
  );
}

/** What the developer said, and what became of it. */
function Yours({ message }: { message: Kind<"developer"> }) {
  return (
    <li
      data-message="developer"
      {...(message.answers !== null && { "data-answer": message.answers })}
      className="rounded border border-sky-200 bg-sky-50 p-3"
    >
      <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
        <span className="font-semibold text-slate-700">You</span>
        {message.answers !== null && (
          <span>
            answer to <span className="font-mono">ask {message.answers}</span>
          </span>
        )}
        {message.urgent && <span data-field="urgent">sent now</span>}
        <Time iso={message.createdAt} />
        <HandedOver message={message} />
      </div>
      <Markdown text={message.text} />
    </li>
  );
}

/** Something the agent said without stopping: no box and nothing to answer, so it is not taken for a question. */
function Note({ message }: { message: Kind<"note"> }) {
  return (
    <li data-message="note" data-note={message.id} className="border-l-2 border-dashed border-slate-300 pl-3 text-sm text-slate-600">
      <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
        {message.seenBy === null ? (
          <>
            <span>Agent</span>
            <span>note</span>
          </>
        ) : (
          // A sighting: another task's agent saw this triage task's problem again.
          <span data-field="seen-by">
            Seen again by{" "}
            <Link to={`/tasks/${message.seenBy.id}`} className="font-mono underline">
              {message.seenBy.project}#{message.seenBy.id}
            </Link>
          </span>
        )}
        <Time iso={message.createdAt} />
      </div>
      <Markdown text={message.text} />
    </li>
  );
}

/** A line Switch wrote, such as a pause. */
function Line({ message }: { message: Kind<"system"> }) {
  return (
    <li data-message="system" className="flex flex-wrap items-baseline justify-center gap-2 text-sm text-slate-600">
      <span>{message.text}</span>
      <span className="text-xs text-slate-500">
        <Time iso={message.createdAt} />
      </span>
    </li>
  );
}

function ConversationEntry({ message }: { message: ConversationMessage }) {
  switch (message.kind) {
    case "question":
      return <Question message={message} />;
    case "developer":
      return <Yours message={message} />;
    case "note":
      return <Note message={message} />;
    case "system":
      return <Line message={message} />;
  }
}

/**
 * The message box of an open task, then the conversation, newest first unless the button
 * reverses it; the order is not remembered. The box is above the list so that the open
 * question, the newest message, is right below it.
 */
function Conversation({ task }: { task: TaskDetail }) {
  const [newestFirst, setNewestFirst] = useState(true);
  const { conversation, situation } = task;
  const question = conversation.find((m) => m.kind === "question" && m.status === "waiting") as Kind<"question"> | undefined;
  const waiting = situation === "question" || situation === "paused";
  return (
    <>
      {situation !== "closed" && (
        <div
          data-box
          className={`mb-4 rounded border p-3 ${waiting ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-slate-50"}`}
        >
          {/* An open question often needs a doc read first: the task's docs, one click from the box. */}
          {situation === "question" && <DocsToRead task={task} />}
          <MessageBox task={task} situation={situation} question={question} where="below" />
        </div>
      )}
      {conversation.length === 0 ? (
        <p className="text-sm text-slate-500">No messages yet.</p>
      ) : (
        <>
          <div className="mb-3">
            <button
              type="button"
              data-order={newestFirst ? "newest" : "oldest"}
              className={PLAIN}
              title="Reverse the order"
              onClick={() => setNewestFirst(!newestFirst)}
            >
              {newestFirst ? "Newest first ↓" : "Oldest first ↑"}
            </button>
          </div>
          <ol aria-label="Messages" className="flex flex-col gap-4">
            {(newestFirst ? conversation.toReversed() : conversation).map((message) => (
              <ConversationEntry key={message.id} message={message} />
            ))}
          </ol>
        </>
      )}
    </>
  );
}

/** The address with `doc` set to a doc's number, or taken out; the board's choices stay as they are. */
function withDoc(search: string, doc: number | null): string {
  const params = new URLSearchParams(search);
  if (doc === null) params.delete("doc");
  else params.set("doc", String(doc));
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}

/** A link that opens a doc of the task in the viewer, over the page: the address gains `?doc=<n>`. */
function DocLink({ doc, className, children }: { doc: { id: number }; className?: string; children: ReactNode }) {
  const { search } = useLocation();
  return (
    <Link className={className} to={{ search: withDoc(search, doc.id) }} state={{ viewer: true }} preventScrollReset>
      {children}
    </Link>
  );
}

function Docs({ task, now }: { task: TaskDetail; now: number }) {
  const docs = [...task.docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <ul className="flex flex-col gap-2">
      {docs.map((doc) => (
        <li key={doc.id} data-doc={doc.id} className="text-sm">
          <DocLink doc={doc} className="font-medium text-sky-700 underline">
            {doc.title}
          </DocLink>{" "}
          <span className="text-xs text-slate-500">
            {doc.writtenBy === "agent" ? "agent" : "you"} ·{" "}
            <time dateTime={doc.updatedAt} title={local(doc.updatedAt)}>
              {age(doc.updatedAt, now)} ago
            </time>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The task's docs named beside an answer box, each opening the viewer: what an answer often needs read first. */
function DocsToRead({ task }: { task: TaskDetail }) {
  if (task.docs.length === 0) return null;
  const docs = [...task.docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <p data-field="docs-to-read" className="mb-2 text-sm text-slate-700">
      Docs:{" "}
      {docs.map((doc, i) => (
        <span key={doc.id}>
          {i > 0 && " · "}
          <DocLink doc={doc} className="text-sky-700 underline">
            {doc.title}
          </DocLink>
        </span>
      ))}
    </p>
  );
}

/**
 * The doc named by `?doc=<n>` in the address, over the page in the browser's own modal `<dialog>`
 * (focus kept inside, the page dimmed behind and, by index.css, not scrolling). Its header stays while
 * the text scrolls. ✕, Escape and a click outside close it, as Back does; a `doc` that is not one of
 * this task's shows nothing.
 */
function DocViewer({ task }: { task: TaskDetail }) {
  const location = useLocation();
  const navigate = useNavigate();
  const ref = useRef<HTMLDialogElement>(null);
  const wanted = new URLSearchParams(location.search).get("doc");
  const doc = task.docs.find((d) => String(d.id) === wanted) ?? null;
  const opened = doc !== null;
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (opened && !dialog.open) {
      // jsdom has no showModal: there the dialog is only marked open.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } else if (!opened && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [opened]);
  const close = () => {
    // Opened by a click here: going back takes the entry off, so Back does not open it again.
    if ((location.state as { viewer?: boolean } | null)?.viewer === true) void navigate(-1);
    else void navigate({ search: withDoc(location.search, null) }, { replace: true, preventScrollReset: true });
  };
  return (
    <dialog
      ref={ref}
      aria-label={doc?.title ?? "Doc"}
      data-viewer
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-4xl overflow-hidden rounded-lg border border-slate-300 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog itself; one on its content, on the content.
        if (e.target === e.currentTarget) close();
      }}
    >
      {doc !== null && (
        <div className="flex max-h-[90vh] flex-col">
          <header className="shrink-0 border-b border-slate-200 px-5 py-3">
            <div className="flex items-start gap-3">
              <h2 className="min-w-0 flex-1 break-words text-lg font-semibold">{doc.title}</h2>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {/* Editing returns here: the task page, viewer open, goes along with the link. */}
                <Link
                  className={PLAIN}
                  to={`/docs/${doc.id}/edit`}
                  state={{ back: `/tasks/${task.id}${withDoc(location.search, doc.id)}` }}
                >
                  Edit
                </Link>
                <DeleteDoc doc={doc} onDeleted={close} />
                <button type="button" className={PLAIN} aria-label="Close" title="Close (Esc)" onClick={close}>
                  ✕
                </button>
              </div>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              doc {doc.id} · last written by <span data-field="written-by">{writer(doc.writtenBy)}</span>,{" "}
              <time dateTime={doc.updatedAt}>{local(doc.updatedAt)}</time>
            </p>
          </header>
          <div data-field="doc-body" className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
            <Markdown text={doc.body} />
          </div>
        </div>
      )}
    </dialog>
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

/** About twelve lines of the description's text: taller than this, it can be clipped to it. */
const CLIP_REM = 18;

/**
 * Whether the description starts open: while the task is in Backlog or Ready and nothing has
 * been said yet (no ask, no pause: Switch's only line is "Paused by you"), it is the subject of the page; once there is a conversation,
 * or in any other state, it is clipped so the conversation comes up the page.
 */
export const descriptionOpenByDefault = (task: TaskDetail) =>
  (task.state === "backlog" || task.state === "ready") &&
  task.situation !== "paused" &&
  !task.conversation.some((m) => m.kind === "question" || m.kind === "system");

/** The rendered description: clipped with a fade and Show all when taller than the clip, whole otherwise. */
function ClippedText({ task }: { task: TaskDetail }) {
  const body = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  // Null until the button is used: until then the default follows the task as it changes.
  const [chosen, setChosen] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (element === null) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setTall(element.scrollHeight > CLIP_REM * rem);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [task.description]);
  const shown = chosen ?? descriptionOpenByDefault(task);
  const clipped = tall && !shown;
  return (
    <>
      <div className="relative">
        <div
          ref={body}
          data-field="description"
          data-clipped={clipped ? "" : undefined}
          className={clipped ? "overflow-hidden" : undefined}
          style={clipped ? { maxHeight: `${CLIP_REM}rem` } : undefined}
        >
          <Markdown text={task.description} />
        </div>
        {clipped && (
          <div
            data-field="fade"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-white to-transparent"
          />
        )}
      </div>
      {tall && (
        <div className="mt-2">
          <button type="button" className={PLAIN} aria-expanded={shown} onClick={() => setChosen(!shown)}>
            {shown ? "Show less" : "Show all"}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * The Description section: the description, clipped when long, with Edit in the section's heading
 * while the task is open: a text box holding the whole text, saved as `switch task edit --description`
 * does. A refusal is shown as the daemon said it, and what was typed is kept.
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
  const started = task.state !== "backlog" && task.state !== "ready";
  const edit = open(task) && !editing && (
    <button
      type="button"
      aria-label="Edit description"
      className={PLAIN}
      onClick={() => {
        save.reset();
        setText(task.description);
        setEditing(true);
      }}
    >
      Edit
    </button>
  );
  const busy = save.isPending;
  return (
    <Section title="Description" action={edit || undefined}>
      {!editing ? (
        <ClippedText task={task} />
      ) : (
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
      )}
    </Section>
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
      <header className="lg:col-start-1 lg:row-start-1">
        <div data-state-bar={task.state} className={`mb-2 h-1 rounded ${stateBar(task.state)}`} />
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="font-mono text-xl font-semibold">
            {task.project}#{task.id}
          </h1>
          <StatePill state={task.state} held={task.state === "ready" && task.heldBy.length > 0} paused={task.situation === "paused"} />
          <TypeBadge type={task.type} className="px-2 py-0.5 text-sm font-medium" />
          <TriageBadge filedBy={task.filedBy} seen={task.seen} className="px-2 py-0.5 text-sm font-medium" />
          <time className="text-sm text-slate-500" dateTime={task.stateSince} title={local(task.stateSince)}>
            for {age(task.stateSince, now)}
          </time>
        </div>
        <p data-field="title" className="mt-1 text-lg">
          {task.title}
        </p>
      </header>
      <aside
        aria-label="Task rail"
        className="mt-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto lg:sticky lg:top-4"
      >
        <RailActions task={task} />
        {task.failureReason !== null && (
          <p data-field="failed" className="mt-3 break-words text-sm text-red-700">
            Failed: {task.failureReason}
          </p>
        )}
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
        <Description task={task} />
        <Section title="Conversation">
          <Conversation task={task} />
        </Section>
      </div>
      <DocViewer task={task} />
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
