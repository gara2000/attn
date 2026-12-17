import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router";
import { approvePullRequest, editTask, isNotFound, taskQuery, typesQuery, withdrawApproval, type ConversationMessage, type TaskDetail } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { AddDependency, DependsOn, NeededBy, TaskLink } from "./Dependencies.js";
import { AskKindBadge, BUTTON, Dismissal, MessageBox, PLAIN } from "./MessageBox.js";
import { DocLink, DocViewer } from "./DocViewer.js";
import { Markdown } from "./Markdown.js";
import { Attachments, RailAttachments } from "./Attachments.js";
import { StatePill, stateBar, stateCallout } from "./stateColour.js";
import { PriorityMark } from "./PriorityMark.js";
import { actionsFor, DirForm, ModelForm, MoveForm, priorityChangeable, PriorityForm, RailActions, TypeForm, useOtherProjects } from "./TaskActions.js";
import { usePageSetting } from "./pageSetting.js";
import { PermissionsMark } from "./PermissionsMark.js";
import { TriageBadge } from "./TriageBadge.js";
import { iconOf, TypeBadge } from "./TypeBadge.js";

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
 * Sorted by use: project, model, type, permissions, branch and creation time show; directory and worktree are folded.
 * A ✎ beside Project moves the task (when there is another active project), beside Model changes
 * its model (while the task is open), beside Type changes its type (while it is in the Backlog),
 * beside Directory changes its directory (in the Backlog, or Ready and never started),
 * each opening its form under the value.
 */
function Details({ task }: { task: TaskDetail }) {
  const [editing, setEditing] = useState<"move" | "model" | "priority" | "type" | "dir" | undefined>(undefined);
  const icon = iconOf(useQuery(typesQuery).data, task.type);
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
      value:
        task.modelUsed === null ? (
          <span className="text-slate-500">default</span>
        ) : (
          <>
            {task.modelUsed}
            {task.modelFrom !== null && <span className="text-slate-500"> ({task.modelFrom})</span>}
          </>
        ),
      ...(offered.includes("model") ? { edit: () => setEditing("model") } : {}),
      ...(editing === "model" ? { editor: <ModelForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
    },
    {
      name: "Priority",
      value: <PriorityMark priority={task.priority} />,
      ...(priorityChangeable(task.state) ? { edit: () => setEditing("priority") } : {}),
      ...(editing === "priority" ? { editor: <PriorityForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
    },
    {
      name: "Type",
      value: icon === undefined ? task.type : `${icon} ${task.type}`,
      ...(offered.includes("type") ? { edit: () => setEditing("type") } : {}),
      ...(editing === "type" ? { editor: <TypeForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
    },
    // The level its agent runs or would start at, as `attn task show` says it.
    { name: "Permissions", value: <span data-field="permissions">{task.permissions}</span> },
    ...(task.branch !== null ? [{ name: "Branch", value: task.branch, mono: true, copy: task.branch }] : []),
    ...(task.usage !== null
      ? [
          {
            name: "Usage",
            value: (
              <div data-field="usage">
                {task.usage}
                {task.usageModels.length > 0 && (
                  <ul aria-label="Usage per model" className="text-slate-600">
                    {task.usageModels.map((m) => (
                      <li key={m.model}>
                        {m.model} {m.estimate}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ),
          },
        ]
      : []),
    { name: "Created", value: <time dateTime={task.createdAt}>{local(task.createdAt)}</time> },
  ];
  const folded: Fact[] = [
    ...(task.dir !== null || task.dirChangeable
      ? [
          {
            name: "Directory",
            value: task.dir ?? <span className="text-slate-500">none</span>,
            mono: true,
            ...(task.dir !== null ? { copy: task.dir } : {}),
            ...(task.dirChangeable ? { edit: () => setEditing("dir") } : {}),
            ...(editing === "dir" ? { editor: <DirForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
          },
        ]
      : []),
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

/** A moment as an age ("2 h ago"), the exact time on hover. */
function Ago({ iso, now, className }: { iso: string; now: number; className?: string }) {
  const a = age(iso, now);
  return (
    <time className={className} dateTime={iso} title={local(iso)}>
      {a === "now" ? "just now" : `${a} ago`}
    </time>
  );
}

/** The first line of a text with something in it, without a heading's `#`. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "")
    ?.replace(/^#+\s*/, "") ?? "";

/** The question waiting for the developer, if any: the callout shows it, and the conversation leaves it out. */
const waitingQuestion = (task: TaskDetail) =>
  task.situation === "question"
    ? (task.conversation.find((m) => m.kind === "question" && m.status === "waiting") as Kind<"question"> | undefined)
    : undefined;

/** The agent's part of a question: who, which ask, its kind and when, then the question itself. */
function QuestionText({ message, now }: { message: Kind<"question">; now: number }) {
  return (
    <>
      <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
        <span className="font-semibold text-slate-700">Agent</span>
        <span className="font-mono">ask {message.label}</span>
        <AskKindBadge kind={message.askKind} />
        <Ago iso={message.createdAt} now={now} />
      </div>
      <Markdown text={message.text} />
      <Attachments attachments={message.attachments} download />
    </>
  );
}

/** The recommendation of the lead that passed a question on (ADR 0010), shown above the question, so it is answered with it in view. */
export function Recommendation({ lead, text }: { lead: { id: number; project: string } | null; text: string | null }) {
  if (text === null) return null;
  return (
    <div data-field="recommendation" className="mb-2 rounded border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-950">
      <p className="mb-1 text-xs font-semibold">
        {lead === null ? (
          "Recommendation of its lead"
        ) : (
          <>
            Recommendation of lead{" "}
            <Link to={`/tasks/${lead.id}`} className="font-mono underline">
              {lead.project}#{lead.id}
            </Link>
          </>
        )}
      </p>
      <Markdown text={text} />
    </div>
  );
}

/**
 * A question in its box, on white, with whether it was left without an answer. An older answered one is
 * folded to one line (kind, the question's first line, when) until a click opens it; opened, it has Fold.
 */
function Question({
  message,
  now,
  folded,
  onToggle,
  lead,
}: {
  message: Kind<"question">;
  now: number;
  folded: boolean | null;
  onToggle: () => void;
  /** The task's lead, who wrote the recommendation of a question passed on. */
  lead: TaskDetail["lead"];
}) {
  if (folded === true) {
    return (
      <li data-message="question" data-ask={message.label} data-folded="">
        <button
          type="button"
          aria-expanded={false}
          className="flex w-full items-baseline gap-2 rounded border border-slate-200 bg-white px-3 py-1.5 text-left text-sm hover:bg-slate-50"
          onClick={onToggle}
        >
          <AskKindBadge kind={message.askKind} />
          <span className="min-w-0 flex-1 truncate">{firstLine(message.text)}</span>
          <Ago iso={message.createdAt} now={now} className="shrink-0 text-xs text-slate-500" />
        </button>
      </li>
    );
  }
  return (
    <li data-message="question" data-ask={message.label} className="rounded border border-slate-200 bg-white">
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
        <Recommendation lead={lead} text={message.recommendation} />
        <QuestionText message={message} now={now} />
      </div>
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

/**
 * What the developer said, and what became of it: tinted, with a left edge, so it is told apart from the agent's at a glance.
 * An answer the task's lead wrote (ADR 0010) is headed with the lead, in the lead's colour, never as the developer's.
 */
function Yours({ message, now }: { message: Kind<"developer">; now: number }) {
  const lead = message.answeredBy;
  return (
    <li
      data-message="developer"
      {...(message.answers !== null && { "data-answer": message.answers })}
      {...(lead !== null && { "data-answered-by": lead.id })}
      {...(message.automatic && { "data-automatic": "" })}
      className={`rounded border border-l-4 p-3 ${
        message.automatic
          ? "border-amber-200 border-l-amber-400 bg-amber-50"
          : lead === null
            ? "border-sky-200 border-l-sky-400 bg-sky-50"
            : "border-violet-200 border-l-violet-400 bg-violet-50"
      }`}
    >
      <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
        {message.automatic ? (
          <span className="font-semibold text-slate-700">Attn</span>
        ) : lead === null ? (
          <span className="font-semibold text-slate-700">You</span>
        ) : (
          <span data-field="answered-by" className="font-semibold text-slate-700">
            Answered by lead{" "}
            <Link to={`/tasks/${lead.id}`} className="font-mono underline">
              {lead.project}#{lead.id}
            </Link>
          </span>
        )}
        {message.answers !== null && (
          <span>
            answer to <span className="font-mono">ask {message.answers}</span>
          </span>
        )}
        {message.urgent && <span data-field="urgent">sent now</span>}
        <Ago iso={message.createdAt} now={now} />
        <HandedOver message={message} />
      </div>
      <Markdown text={message.text} />
      <Attachments attachments={message.attachments} download />
    </li>
  );
}

/** Something the agent said without stopping: no box and nothing to answer, so it is not taken for a question. */
function Note({ message, now }: { message: Kind<"note">; now: number }) {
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
        <Ago iso={message.createdAt} now={now} />
      </div>
      <Markdown text={message.text} />
      <Attachments attachments={message.attachments} download />
    </li>
  );
}

/** A line attn wrote, such as a pause. */
function Line({ message, now }: { message: Kind<"system">; now: number }) {
  return (
    <li data-message="system" className="flex flex-wrap items-baseline justify-center gap-2 text-sm text-slate-600">
      {/* Its line breaks kept: a dismissal can hold a diff (task 104). */}
      <span className="whitespace-pre-wrap break-words">{message.text}</span>
      <span className="text-xs text-slate-500">
        <Ago iso={message.createdAt} now={now} />
      </span>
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

/** The task's approved pull requests, by name: what a message to it would withdraw. */
const approvedNames = (task: TaskDetail): string[] =>
  task.pullRequests.filter((pr) => pr.approvedHead !== null).map((pr) => pullRequestLabel(pr.url));

/** What is typed in the message box, kept by the page because the box moves between the callout and the conversation. */
type Draft = [string, (text: string) => void];

/**
 * Where the task stands, under the heading, in its state's colour, only when there is something to say: the
 * open question with the box that answers it, the box that resumes a paused task, the failure reason, or the
 * tasks a held one waits for.
 */
function Callout({ task, now, draft }: { task: TaskDetail; now: number; draft: Draft }) {
  const question = waitingQuestion(task);
  if (question !== undefined && task.leadWaiting) {
    // A lead's `waiting` ask (ADR 0010): attn answers it when a slice needs the lead; nothing is asked of the developer.
    return (
      <div data-callout="leading" className={`${CALLOUT} ${stateCallout("doing")}`}>
        <p data-field="leading" className="mb-1 flex flex-wrap items-baseline gap-2 text-sm font-medium text-violet-950">
          Waits for its slices: nothing is asked of you
          <Ago iso={question.createdAt} now={now} className="text-xs font-normal text-slate-500" />
        </p>
        <div className="mb-2 text-sm text-slate-700">
          <Markdown text={question.text} />
        </div>
        <div data-box>
          <MessageBox
            task={task}
            situation="question"
            question={question}
            where="above"
            draft={draft}
            hint="Resumes the lead with your message"
            approve={false}
          />
        </div>
      </div>
    );
  }
  if (question !== undefined) {
    return (
      <div data-callout="attention" className={`${CALLOUT} ${stateCallout("attention")}`}>
        <Dismissal reason={task.dismissal} />
        <div data-message="question" data-ask={question.label} className="rounded border border-amber-200 bg-white">
          <div className="p-3">
            <Recommendation lead={task.lead} text={question.recommendation} />
            <QuestionText message={question} now={now} />
          </div>
          <p data-waiting className="rounded-b border-t border-amber-200 bg-amber-100 px-3 py-2 text-sm font-medium text-amber-900">
            {task.approved ? (
              "Approved: waits to merge, not for you"
            ) : task.withLead !== null ? (
              <span data-field="with-lead">
                With its lead{" "}
                <Link to={`/tasks/${task.withLead.id}`} className="font-mono underline">
                  {task.withLead.project}#{task.withLead.id}
                </Link>
                , not with you
              </span>
            ) : (
              "Waiting for you"
            )}
          </p>
        </div>
        <div data-box className="mt-3">
          {/* An open question often needs a doc read first: the task's docs, one click from the box. */}
          <DocsToRead task={task} />
          <MessageBox
            task={task}
            situation="question"
            question={question}
            where="above"
            draft={draft}
            withdraws={approvedNames(task)}
            {...(task.withLead !== null && { hint: "Answers the slice in its lead's place" })}
          />
        </div>
      </div>
    );
  }
  if (task.situation === "paused") {
    return (
      <div data-callout="paused" data-paused className={`${CALLOUT} ${stateCallout("attention")}`}>
        <Dismissal reason={task.dismissal} />
        <p className="mb-2 flex flex-wrap items-baseline gap-2 text-sm font-medium text-amber-900">
          Paused by you
          <Ago iso={task.stateSince} now={now} className="text-xs font-normal text-slate-500" />
        </p>
        <div data-box>
          <MessageBox task={task} situation="paused" where="above" draft={draft} withdraws={approvedNames(task)} />
        </div>
      </div>
    );
  }
  if (task.state === "failed" && task.failureReason !== null) {
    return (
      <div data-callout="failed" className={`${CALLOUT} ${stateCallout("failed")} text-red-900`}>
        <p data-field="failed" className="whitespace-pre-wrap break-words text-sm">
          <span className="font-semibold">Failed:</span> {task.failureReason}
        </p>
      </div>
    );
  }
  if (task.state === "ready" && task.heldBy.length > 0) {
    const dropped = task.heldBy.some((t) => t.state === "dropped");
    return (
      <div data-callout="held" data-dropped={dropped || undefined} className={`${CALLOUT} ${stateCallout("ready")} border-dashed text-sm text-sky-950`}>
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
  // Held on a limit of the Claude subscription, not by a dependency: a callout of its own.
  if (task.state === "ready" && task.limitHold !== null) {
    return (
      <div data-callout="limit-hold" className={`${CALLOUT} ${stateCallout("ready")} border-dashed text-sm text-sky-950`}>
        <p data-field="limit-hold" className="break-words">
          <span className="font-semibold">Held:</span> {task.limitHold.replace(/^Held: /, "")}
        </p>
      </div>
    );
  }
  return null;
}

/**
 * The message box of a task whose agent works or has not run (a waiting question and a pause have theirs in
 * the callout), then the conversation, in the order of the setting `page.conversation-order` (newest first unless set), which the button
 * writes. The question waiting is in the callout, not here. The latest question here is in full; the
 * older answered ones are one line each, their answers folded with them, until opened.
 */
function Conversation({ task, now, draft }: { task: TaskDetail; now: number; draft: Draft }) {
  const order = usePageSetting("page.conversation-order", "newest");
  const newestFirst = order.value !== "oldest";
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const { situation } = task;
  const waiting = waitingQuestion(task);
  const conversation = task.conversation.filter((m) => m !== waiting);
  const questions = conversation.filter((m): m is Kind<"question"> => m.kind === "question");
  const latest = questions.at(-1);
  const foldable = questions.filter((q) => q !== latest && q.status === "answered").map((q) => q.label);
  const folded = (label: string) => foldable.includes(label) && !opened.has(label);
  const allOpen = foldable.every((l) => opened.has(l));
  const shown = conversation.filter((m) => !(m.kind === "developer" && m.answers !== null && folded(m.answers)));
  const toggle = (label: string) => {
    const next = new Set(opened);
    if (!next.delete(label)) next.add(label);
    setOpened(next);
  };
  return (
    <>
      {situation !== "closed" && situation !== "question" && situation !== "paused" && (
        <div data-box className="mb-4 rounded border border-slate-200 bg-slate-50 p-3">
          <MessageBox task={task} situation={situation} where="below" draft={draft} withdraws={approvedNames(task)} />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-slate-500">{waiting !== undefined ? "Nothing before the question above." : "No messages yet."}</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <button
              type="button"
              data-order={newestFirst ? "newest" : "oldest"}
              className={PLAIN}
              title="Reverse the order"
              onClick={() => order.choose(newestFirst ? "oldest" : "newest")}
            >
              {newestFirst ? "Newest first ↓" : "Oldest first ↑"}
            </button>
            {order.error !== null && (
              <span role="alert" className="self-center text-xs text-red-700">
                The order could not be saved: {order.error}
              </span>
            )}
            {foldable.length > 0 && (
              <button type="button" className={PLAIN} onClick={() => setOpened(allOpen ? new Set() : new Set(foldable))}>
                {allOpen ? "Collapse" : "Expand all"}
              </button>
            )}
          </div>
          <ol aria-label="Messages" className="flex flex-col gap-4">
            {(newestFirst ? shown.toReversed() : shown).map((message) => {
              switch (message.kind) {
                case "question":
                  return (
                    <Question
                      key={message.id}
                      message={message}
                      now={now}
                      folded={foldable.includes(message.label) ? folded(message.label) : null}
                      onToggle={() => toggle(message.label)}
                      lead={task.lead}
                    />
                  );
                case "developer":
                  return <Yours key={message.id} message={message} now={now} />;
                case "note":
                  return <Note key={message.id} message={message} now={now} />;
                case "system":
                  return <Line key={message.id} message={message} now={now} />;
              }
            })}
          </ol>
        </>
      )}
    </>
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
 * been said yet (no ask, no pause: attn's only line is "Paused by you"), it is the subject of the page; once there is a conversation,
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
 * The task's name under its heading, with a ✎ while the task is open: a box holding its title
 * (empty when it has none and is named by its description), saved as `attn task edit --title`
 * does, or `--no-title` when emptied. A refusal is shown as the daemon said it, and what was typed is kept.
 */
function Title({ task }: { task: TaskDetail }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const save = useMutation({
    mutationFn: (title: string) => editTask(task.id, { title: title.trim() === "" ? null : title.trim() }),
    onSuccess: () => {
      setEditing(false);
      return queryClient.invalidateQueries();
    },
  });
  const busy = save.isPending;
  if (!editing) {
    return (
      <div className="mt-1 flex items-baseline">
        <p data-field="title" className="text-lg">
          {task.title}
        </p>
        {open(task) && (
          <button
            type="button"
            aria-label="Change the title"
            title="Change the title"
            className="ml-2 rounded px-1 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            onClick={() => {
              save.reset();
              setText(task.givenTitle ?? "");
              setEditing(true);
            }}
          >
            ✎
          </button>
        )}
      </div>
    );
  }
  return (
    <form
      aria-label={`Change the title of ${task.project}#${task.id}`}
      className="mt-1 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(text);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Title"
          className="min-w-80 flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-sm"
          value={text}
          disabled={busy}
          autoFocus
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`} disabled={busy}>
          Save
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      <span className="text-xs text-slate-500">Empty: the first line of the description, cut.</span>
      {save.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {save.error.message}
        </p>
      )}
    </form>
  );
}

/**
 * The Description section: the description, clipped when long, with Edit in the section's heading
 * while the task is open: a text box holding the whole text, saved as `attn task edit --description`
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

/** A pull request's name as GitHub writes it, `owner/repo#91`; any other link as it is. */
export function pullRequestLabel(url: string): string {
  const m = url.match(/^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  return m ? `${m[1]}/${m[2]}#${m[3]}` : url;
}

/**
 * A task's pull requests. An open one can be approved at the head commit the daemon last saw, whose short
 * hash the button shows, to compare with what was reviewed; an approved one says so and can have it withdrawn.
 * While the agent works, or before a head is known, there is no button: the core would refuse.
 */
function PullRequests({ task }: { task: TaskDetail }) {
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const busy = action.isPending;
  return (
    <>
      <ul className="flex flex-col gap-2 text-sm">
        {task.pullRequests.map((pr) => {
          const name = pullRequestLabel(pr.url);
          return (
            <li key={pr.url} data-pr={pr.number} className="flex flex-wrap items-baseline gap-2">
              <a className="break-all text-sky-700 underline" title={pr.url} href={pr.url} target="_blank" rel="noopener noreferrer">
                {name}
              </a>
              <PullRequestState state={pr.state} />
              {pr.approvedHead !== null && (
                <>
                  <span
                    data-field="pr-approved"
                    className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-900"
                    title={`You approved commit ${pr.approvedHead}`}
                  >
                    ✓ Approved at <span className="font-mono">{pr.approvedHead.slice(0, 7)}</span>
                  </span>
                  {pr.queue !== null && (
                    <span
                      data-field="pr-queue"
                      className="text-xs font-medium text-emerald-800"
                      title="Its place in the merge queue of its repository and base branch, oldest approval first"
                    >
                      {pr.queue.words}
                    </span>
                  )}
                  <button
                    type="button"
                    className={PLAIN}
                    disabled={busy}
                    aria-label={`Withdraw approval of ${name}`}
                    onClick={() => action.mutate(() => withdrawApproval(task.id, pr.number))}
                  >
                    Withdraw
                  </button>
                </>
              )}
              {pr.approvedHead === null && pr.state === "open" && pr.head !== null && task.state !== "doing" && open(task) && (
                <button
                  type="button"
                  className={PLAIN}
                  disabled={busy}
                  aria-label={`Approve ${name} at ${pr.head.slice(0, 7)}`}
                  title={`Approve commit ${pr.head}: it may then merge without waiting for you`}
                  onClick={() => action.mutate(() => approvePullRequest(task.id, pr.number))}
                >
                  Approve at <span className="font-mono">{pr.head.slice(0, 7)}</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {action.error !== null && (
        <p role="alert" className="mt-1 text-sm text-red-700">
          {action.error.message}
        </p>
      )}
    </>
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

/** A lead's slices (ADR 0010), each a link with its state and the condition it is in, and how many are Done of those not Dropped. */
function Slices({ slices }: { slices: TaskDetail["slices"] }) {
  const counted = slices.filter((s) => s.state !== "dropped");
  const done = counted.filter((s) => s.state === "done").length;
  return (
    <>
      <p data-field="slices-done" className="mb-2 text-sm text-slate-600">
        {done} of {counted.length} done
      </p>
      <ul aria-label="Slices" className="flex flex-col gap-1 text-sm">
        {slices.map((s) => (
          <li key={s.id} data-slice={s.id} className="flex flex-wrap items-baseline gap-2">
            <StatePill state={s.state} held={s.held} />
            {s.withLead && <span className="rounded-full bg-violet-100 px-2 text-xs font-medium text-violet-900">with its lead</span>}
            {s.approved && <span className="rounded-full bg-teal-100 px-2 text-xs font-medium text-teal-900">merging</span>}
            <Link to={`/tasks/${s.id}`} className="font-mono text-sky-700 underline">
              {s.project}#{s.id}
            </Link>
            <span className="min-w-0 flex-1 break-words">{s.title}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * Everything about one task, in two columns on a wide window: the main column (heading, description,
 * conversation) and a rail that stays in view (actions, details, dependencies, pull requests, docs, attachments, slices).
 * Below 1024px the rail comes above the main column, its details folded in one `<details>`.
 */
export function Task({ task, now }: { task: TaskDetail; now: number }) {
  const wide = useWide();
  const types = useQuery(typesQuery).data;
  const draft = useState("");
  const drawn = task.leadWaiting ? "doing" : task.state;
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
          <PullRequests task={task} />
        </Section>
      )}
      {task.docs.length > 0 && (
        <Section title="Docs">
          <Docs task={task} now={now} />
        </Section>
      )}
      {task.conversation.some((m) => m.attachments.length > 0) && (
        <Section title="Attachments">
          <RailAttachments messages={task.conversation} />
        </Section>
      )}
      {task.slices.length > 0 && (
        <Section title="Slices">
          <Slices slices={task.slices} />
        </Section>
      )}
    </>
  );
  return (
    <article className="grid grid-cols-1 gap-x-8 lg:max-w-[76rem] lg:grid-cols-[minmax(0,56rem)_20rem]">
      {/* The heading and the callout together, so the callout is directly under the heading on a narrow window too. */}
      <div className="lg:col-start-1 lg:row-start-1">
        <header>
          {/* A lead that waits for its slices is drawn as Doing, as on the board: it asks nothing of the developer. */}
          <div data-state-bar={drawn} className={`mb-2 h-1 rounded ${stateBar(drawn)}`} />
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="font-mono text-xl font-semibold">
              {task.project}#{task.id}
            </h1>
            <StatePill state={drawn} held={task.state === "ready" && (task.heldBy.length > 0 || task.limitHold !== null)} paused={task.situation === "paused"} />
            {task.leadWaiting && (
              <span data-field="lead-waiting" className="text-sm text-violet-900">
                leading: waits for its slices
              </span>
            )}
            {task.approved && (
              <span
                data-field="approved"
                className="rounded-full bg-emerald-100 px-2 py-0.5 text-sm font-medium text-emerald-900"
                title="Every open pull request of the task is approved: it waits to merge, not for you"
              >
                ✓ Approved
              </span>
            )}
            <TypeBadge type={task.type} icon={iconOf(types, task.type)} className="px-2 py-0.5 text-sm font-medium" />
            <TriageBadge filedBy={task.filedBy} seen={task.seen} className="px-2 py-0.5 text-sm font-medium" />
            <PermissionsMark permissions={task.permissions} className="px-2 py-0.5 text-sm font-medium" />
            {task.lead !== null && (
              <span data-field="lead" className="text-sm text-slate-600">
                slice of{" "}
                <Link to={`/tasks/${task.lead.id}`} className="font-mono underline">
                  {task.lead.project}#{task.lead.id}
                </Link>
              </span>
            )}
            <time className="text-sm text-slate-500" dateTime={task.stateSince} title={local(task.stateSince)}>
              for {age(task.stateSince, now)}
            </time>
          </div>
          <Title task={task} />
        </header>
        <Callout task={task} now={now} draft={draft} />
      </div>
      <aside
        aria-label="Task rail"
        className="mt-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto lg:sticky lg:top-4"
      >
        <RailActions task={task} />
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
          <Conversation task={task} now={now} draft={draft} />
        </Section>
      </div>
      <DocViewer docs={task.docs} />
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
