import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router";
import { CalendarClock, ChevronRight, Circle, CircleCheck, FileText, Folder, FolderGit2, FolderTree, Gauge, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, Pencil, Shapes, Shield, SignalHigh, Sparkles, Users } from "lucide-react";
import { approvePullRequest, editTask, isNotFound, taskQuery, typesQuery, withdrawApproval, type ConversationMessage, type TaskDetail } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { DependencyList, TaskLink, TaskRow } from "./Dependencies.js";
import { AskKindBadge, BUTTON, Dismissal, MessageBox, PLAIN } from "./MessageBox.js";
import { DocLink, DocViewer } from "./DocViewer.js";
import { Markdown } from "./Markdown.js";
import { Attachments, AttachmentRows } from "./Attachments.js";
import { StatePill, stateCallout } from "./stateColour.js";
import { PRIORITY_CHOICES, PRIORITY_MARK, PriorityMark } from "./PriorityMark.js";
import { actionsFor, DirForm, InView, ModelForm, priorityChangeable, RailActions, useAction, useOtherProjects } from "./TaskActions.js";
import { Properties, type Fact } from "./Properties.js";
import { usePageSetting } from "./pageSetting.js";
import { PermissionsMark } from "./PermissionsMark.js";
import { TriageBadge } from "./TriageBadge.js";
import { iconOf, TypeBadge } from "./TypeBadge.js";
import type { Priority } from "../../src/core/priority.js";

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

/** A level in the priority's list: its chevron and its name, as `PriorityMark` draws them, without the mark's handle. */
function PriorityLevel({ priority }: { priority: Priority }) {
  const { icon: Icon, tone } = PRIORITY_MARK[priority];
  return (
    <span className={`inline-flex items-center gap-1 font-medium ${tone}`}>
      <Icon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
      {PRIORITY_CHOICES.find((c) => c.value === priority)?.label}
    </span>
  );
}

/** A moment short, "Dec 18, 06:50 PM", the full date on hover. */
const short = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * The task's properties: those that can change first (Project, Type, Priority, Model), then the run's
 * facts (Permissions, Branch, Usage, Created, Directory, Worktree), each a row with its icon.
 * Project (when there is another active project), Type (in the Backlog) and Priority (while open) are changed in two clicks,
 * saved at once; Model (while open) and Directory (in the Backlog, or Ready and never started) by a ✎ opening a form under the row.
 * A refusal of a pick is shown under the properties.
 */
function Details({ task }: { task: TaskDetail }) {
  const [editing, setEditing] = useState<"model" | "dir" | undefined>(undefined);
  const types = useQuery(typesQuery).data;
  const icon = iconOf(types, task.type);
  const others = useOtherProjects(task.project);
  const offered = actionsFor(task.state);
  const picked = useAction(task);
  const busy = picked.isPending;
  const stop = () => setEditing(undefined);
  const editForm = "flex flex-wrap items-center gap-2";
  const choose = (pick: (value: string) => void) => ({
    pick: (value: string) => {
      picked.reset();
      pick(value);
    },
    busy,
  });
  const typeChoices = [...(types?.some((t) => t.name === task.type) === true ? [] : [{ name: task.type, icon: "" }]), ...(types ?? [])];
  const first: Fact[] = [
    {
      name: "Project",
      icon: FolderGit2,
      value: task.project,
      ...(offered.includes("move") && others.length > 0
        ? {
            choices: [task.project, ...others].map((p) => ({ value: p, label: p })),
            current: task.project,
            ...choose((project) => picked.mutate({ action: "move", project })),
          }
        : {}),
    },
    {
      name: "Type",
      icon: Shapes,
      value: <TypeBadge type={task.type} icon={icon} tone="text-ink-strong" />,
      ...(offered.includes("type")
        ? {
            choices: typeChoices.map((t) => ({ value: t.name, label: t.icon === "" ? t.name : `${t.icon} ${t.name}` })),
            current: task.type,
            ...choose((type) => picked.mutate({ action: "type", type })),
          }
        : {}),
    },
    {
      name: "Priority",
      icon: SignalHigh,
      value: <PriorityMark priority={task.priority} />,
      ...(priorityChangeable(task.state)
        ? {
            choices: PRIORITY_CHOICES.map((p) => ({ value: p.value, label: <PriorityLevel priority={p.value as Priority} /> })),
            current: task.priority,
            ...choose((priority) => picked.mutate({ action: "priority", priority })),
          }
        : {}),
    },
    {
      name: "Model",
      icon: Sparkles,
      value:
        task.modelUsed === null ? (
          <span className="text-ink-muted">default</span>
        ) : (
          <>
            {task.modelUsed}
            {task.modelFrom !== null && <span className="text-ink-muted"> ({task.modelFrom})</span>}
          </>
        ),
      ...(offered.includes("model") ? { edit: () => setEditing("model") } : {}),
      ...(editing === "model" ? { editor: <ModelForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
    },
  ];
  const rest: Fact[] = [
    // The level its agent runs or would start at, as `attn task show` says it.
    { name: "Permissions", icon: Shield, value: <span data-field="permissions">{task.permissions}</span> },
    ...(task.branch !== null ? [{ name: "Branch", icon: GitBranch, value: task.branch, path: task.branch, copy: task.branch }] : []),
    ...(task.usage !== null
      ? [
          {
            name: "Usage",
            icon: Gauge,
            value: (
              <span data-field="usage" className="block">
                {task.usage}
                {task.usageModels.length > 0 && (
                  <ul aria-label="Usage per model" className="text-xs text-ink-muted">
                    {task.usageModels.map((m) => (
                      <li key={m.model}>
                        {m.model} {m.estimate}
                      </li>
                    ))}
                  </ul>
                )}
              </span>
            ),
          },
        ]
      : []),
    {
      name: "Created",
      icon: CalendarClock,
      value: (
        <time dateTime={task.createdAt} title={local(task.createdAt)}>
          {short(task.createdAt)}
        </time>
      ),
    },
    ...(task.dir !== null || task.dirChangeable
      ? [
          {
            name: "Directory",
            icon: Folder,
            ...(task.dir !== null ? { value: task.dir, path: task.dir, copy: task.dir } : { value: <span className="text-ink-muted">none</span> }),
            ...(task.dirChangeable ? { edit: () => setEditing("dir") } : {}),
            ...(editing === "dir" ? { editor: <DirForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
          },
        ]
      : []),
    ...(task.worktree !== null ? [{ name: "Worktree", icon: FolderTree, value: task.worktree, path: task.worktree, copy: task.worktree }] : []),
  ];
  return (
    <>
      <Properties first={first} rest={rest} />
      {picked.error !== null && (
        <InView>
          <p role="alert" className="mx-2 mt-1 mb-1 text-sm [overflow-wrap:anywhere] text-danger-ink">
            {picked.error.message}
          </p>
        </InView>
      )}
    </>
  );
}

/**
 * A folding section of the left column, its name its region's: a summary with a chevron, its name and a count, and what it holds.
 * Open when the page is opened, on any width, and not remembered after. The name is a heading too, for those who jump by heading.
 */
function Group({ title, count, children }: { title: string; count?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={title} className="mt-3 border-t border-line pt-3">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="ctx-group">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-(--radius-control) px-2 py-1 text-[13px] font-semibold text-ink-strong hover:bg-sunken/70">
          <ChevronRight aria-hidden="true" className="ctx-chevron size-3.5 shrink-0 text-ink-muted transition-transform" />
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {count}
        </summary>
        <div className="mt-1.5">{children}</div>
      </details>
    </section>
  );
}

const Count = ({ n }: { n: number }) => <span className="count-pill">{n}</span>;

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
            <Link to={`/tasks/${lead.id}`} className="task-id underline">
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
            <Link to={`/tasks/${lead.id}`} className="task-id underline">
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
            <Link to={`/tasks/${message.seenBy.id}`} className="task-id underline">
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
                <Link to={`/tasks/${task.withLead.id}`} className="task-id underline">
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
    <ul>
      {docs.map((doc) => {
        const ago = age(doc.updatedAt, now);
        return (
          <li key={doc.id} data-doc={doc.id} title={local(doc.updatedAt)} className="relative flex min-h-8 items-center gap-2 rounded-(--radius-control) px-2 text-[13px] hover:bg-sunken/70">
            <FileText aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
            {/* The link is the title, so its name stays the doc's; it is stretched over the row, whose writer and age are beside it. */}
            <DocLink doc={doc} className="min-w-0 flex-1 truncate rounded-(--radius-badge) font-medium text-link after:absolute after:inset-0 after:content-[''] hover:underline">
              {doc.title}
            </DocLink>
            <time dateTime={doc.updatedAt} className="shrink-0 text-xs text-ink-muted">
              {doc.writtenBy === "agent" ? "agent" : "you"}, {ago === "now" ? "just now" : `${ago} ago`}
            </time>
          </li>
        );
      })}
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

/** A pull request's state: lucide's icon in its colour, and its name in the colour's ink. */
const PR_LOOK = {
  open: { icon: GitPullRequest, tone: "text-ok", ink: "text-ok-ink", label: "Open" },
  merged: { icon: GitMerge, tone: "text-lead", ink: "text-lead-ink", label: "Merged" },
  closed: { icon: GitPullRequestClosed, tone: "text-danger", ink: "text-danger-ink", label: "Closed" },
} as const;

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
      <div className="mt-3 flex items-start gap-2">
        <p data-field="title" className="min-w-0 text-[22px] leading-7 font-semibold tracking-tight break-words text-ink-strong">
          {task.title}
        </p>
        {open(task) && (
          <button
            type="button"
            aria-label="Change the title"
            title="Change the title"
            className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-sunken hover:text-ink-strong"
            onClick={() => {
              save.reset();
              setText(task.givenTitle ?? "");
              setEditing(true);
            }}
          >
            <Pencil aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </div>
    );
  }
  return (
    <form
      aria-label={`Change the title of ${task.project}#${task.id}`}
      className="mt-3 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(text);
      }}
    >
      <input aria-label="Title" className="field w-full" value={text} disabled={busy} autoFocus onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={`${BUTTON} btn-primary`} disabled={busy}>
          Save
        </button>
        <button type="button" className={`${BUTTON} btn-quiet`} disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      <span className="text-xs text-ink-muted">Empty: the first line of the description, cut.</span>
      {save.error !== null && (
        <p role="alert" className="text-sm [overflow-wrap:anywhere] text-danger-ink">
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
            <button type="submit" className={`${BUTTON} btn-primary`} disabled={busy}>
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
 * A task's pull requests, each a row: its state's icon, its name, a line ("Open, head 98b7b32", or "Open, approved at 98b7b32,
 * 2nd to merge") and at the right the approval, a quiet toggle. An open one can be approved at the head commit the daemon last
 * saw, whose short hash the button's name carries, to compare with what was reviewed; one click approves. An approved one shows
 * the green "Approved" pill, which opens a confirmation under the row: withdrawing asks first, "Keep it" has the focus, and Escape
 * or "Keep it" closes it, the focus back on the pill. While the agent works, or before a head is known, there is no toggle:
 * the core would refuse. A refusal is said under the list.
 */
function PullRequests({ task }: { task: TaskDetail }) {
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const busy = action.isPending;
  // The pull request whose withdrawal is being confirmed.
  const [confirming, setConfirming] = useState<number | null>(null);
  const close = (row: HTMLElement | null) => {
    setConfirming(null);
    row?.querySelector<HTMLElement>("[data-approve-toggle]")?.focus();
  };
  return (
    <>
      <ul className="flex flex-col gap-0.5">
        {task.pullRequests.map((pr) => {
          const name = pullRequestLabel(pr.url);
          const { icon: Icon, tone, ink, label } = PR_LOOK[pr.state];
          const asking = confirming === pr.number;
          return (
            <li
              key={pr.url}
              data-pr={pr.number}
              className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-(--radius-control) px-2 py-1.5 text-[13px] hover:bg-sunken/70"
              onKeyDown={(e) => {
                if (e.key === "Escape" && asking) {
                  e.stopPropagation();
                  close(e.currentTarget);
                }
              }}
            >
              <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${tone}`} />
              <div className="min-w-0 flex-1">
                <a className="block truncate font-medium text-link hover:underline" title={pr.url} href={pr.url} target="_blank" rel="noopener noreferrer">
                  {name}
                </a>
                <p className="text-xs text-ink-muted">
                  <span data-field="pr-state" className={`font-medium ${ink}`}>
                    {label}
                  </span>
                  {pr.approvedHead !== null ? (
                    <>
                      ,{" "}
                      <span data-field="pr-approved" title={`You approved commit ${pr.approvedHead}`}>
                        approved at <span className="tabular-nums">{pr.approvedHead.slice(0, 7)}</span>
                      </span>
                    </>
                  ) : (
                    pr.state === "open" &&
                    pr.head !== null && (
                      <>
                        ,{" "}
                        <span title={pr.head}>
                          head <span className="tabular-nums">{pr.head.slice(0, 7)}</span>
                        </span>
                      </>
                    )
                  )}
                  {pr.approvedHead !== null && pr.queue !== null && (
                    <>
                      ,{" "}
                      <span data-field="pr-queue" className="text-ok-ink" title="Its place in the merge queue of its repository and base branch, oldest approval first">
                        {pr.queue.words}
                      </span>
                    </>
                  )}
                </p>
              </div>
              {pr.approvedHead !== null ? (
                <button
                  type="button"
                  data-approve-toggle
                  className="approve-toggle is-approved"
                  disabled={busy}
                  aria-label={`Approved, withdraw approval of ${name}`}
                  aria-expanded={asking}
                  title={`You approved commit ${pr.approvedHead}. Withdrawing it asks you first.`}
                  onClick={() => setConfirming(asking ? null : pr.number)}
                >
                  <CircleCheck aria-hidden="true" className="size-4" />
                  <span className="approve-word">Approved</span>
                  <span className="withdraw-word">Withdraw</span>
                </button>
              ) : (
                pr.state === "open" &&
                pr.head !== null &&
                task.state !== "doing" &&
                open(task) && (
                  <button
                    type="button"
                    data-approve-toggle
                    className="approve-toggle"
                    disabled={busy}
                    aria-label={`Approve ${name} at ${pr.head.slice(0, 7)}`}
                    title={`Approve commit ${pr.head}: it may then merge without waiting for you`}
                    onClick={() => action.mutate(() => approvePullRequest(task.id, pr.number))}
                  >
                    <Circle aria-hidden="true" className="size-4" />
                    Approve
                  </button>
                )
              )}
              {asking && (
                <InView className="basis-full">
                  <div role="group" aria-label={`Confirm withdraw approval of ${name}`} className="rounded-(--radius-control) border border-line bg-lane px-3 py-2 text-xs">
                    <p className="text-ink">Withdraw your approval of {name}? The task comes back to you, and its agent may push again.</p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className="btn btn-danger h-7 px-2.5 text-xs"
                        disabled={busy}
                        onClick={() => action.mutate(() => withdrawApproval(task.id, pr.number), { onSuccess: () => setConfirming(null) })}
                      >
                        Yes, withdraw
                      </button>
                      <button
                        type="button"
                        className="btn btn-quiet h-7 px-2 text-xs"
                        autoFocus
                        onClick={(e) => close(e.currentTarget.closest("li"))}
                      >
                        Keep it
                      </button>
                    </div>
                  </div>
                </InView>
              )}
            </li>
          );
        })}
      </ul>
      {action.error !== null && (
        <p role="alert" className="mt-1 px-2 text-xs text-danger-ink">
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

/** A lead's slices (ADR 0010), each a row with its state, and the conditions it is in: with its lead, merging, held. */
function Slices({ slices }: { slices: TaskDetail["slices"] }) {
  return (
    <ul aria-label="Slices">
      {slices.map((s) => (
        <TaskRow
          key={s.id}
          task={s}
          handle="data-slice"
          extra={
            <>
              {s.withLead && (
                <span className="chip shrink-0 border-lead/30 bg-lead-soft text-lead-ink">
                  <Users aria-hidden="true" className="size-3" />
                  with its lead
                </span>
              )}
              {s.approved && (
                <span className="chip shrink-0">
                  <GitMerge aria-hidden="true" className="size-3 text-merge" />
                  merging
                </span>
              )}
              {s.held && <span className="chip chip-warn shrink-0">held</span>}
            </>
          }
        />
      ))}
    </ul>
  );
}

/** The Slices section: its count is the slices Done of those not Dropped, "2/5", said "2 of 5 done" to a screen reader. */
function SliceGroup({ slices }: { slices: TaskDetail["slices"] }) {
  const counted = slices.filter((s) => s.state !== "dropped");
  const done = counted.filter((s) => s.state === "done").length;
  return (
    <Group
      title="Slices"
      count={
        <>
          <span aria-hidden="true" className="count-pill">
            {done}/{counted.length}
          </span>
          <span data-field="slices-done" className="sr-only">
            {done} of {counted.length} done
          </span>
        </>
      }
    >
      <Slices slices={slices} />
    </Group>
  );
}

/** Where the task is: the Board (with its choices), the Board of its project, then its id. */
function Crumbs({ task, search }: { task: TaskDetail; search: string }) {
  const inProject = new URLSearchParams(search);
  inProject.set("project", task.project);
  const crumb = "rounded-(--radius-badge) hover:text-ink-strong hover:underline";
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-[13px] text-ink-muted">
      {/* The Board's choices ride along, as the way back always did. */}
      <Link to={{ pathname: "/", search }} className={crumb}>
        Board
      </Link>
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
      <Link to={{ pathname: "/", search: `?${inProject.toString()}` }} className={`${crumb} break-all`}>
        {task.project}
      </Link>
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
      <span aria-current="page" className="task-id break-all text-ink">
        {task.project}#{task.id}
      </span>
    </nav>
  );
}

/** The task's conditions under its state: approved, leading, slice of, triage, full permissions. Its type and priority are in the details. */
function Conditions({ task }: { task: TaskDetail }) {
  return (
    <>
      {task.approved && (
        <span data-field="approved" className="chip border-ok/40 bg-ok-soft text-ok-ink" title="Every open pull request of the task is approved: it waits to merge, not for you">
          ✓ Approved
        </span>
      )}
      {task.leadWaiting && (
        <span data-field="lead-waiting" className="chip border-lead/30 bg-lead-soft text-lead-ink">
          <Users aria-hidden="true" className="size-3" />
          leading: waits for its slices
        </span>
      )}
      {task.lead !== null && (
        <span data-field="lead" className="text-[13px] text-ink-muted">
          slice of{" "}
          <Link to={`/tasks/${task.lead.id}`} className="task-id text-link underline">
            {task.lead.project}#{task.lead.id}
          </Link>
        </span>
      )}
      <TriageBadge filedBy={task.filedBy} seen={task.seen} className="" />
      <PermissionsMark permissions={task.permissions} className="" />
    </>
  );
}

/**
 * Everything about one task, in two columns on a wide window: at the left what the task is (its heading, its actions,
 * its details and what it links to), staying in view and scrolling by itself when taller than the window; at the right
 * what is happening (the callout, the description and the conversation).
 * Below 1024px the left column comes first, full width, its details closed until opened.
 */
export function Task({ task, now }: { task: TaskDetail; now: number }) {
  const wide = useWide();
  const { search } = useLocation();
  const draft = useState("");
  // A lead that waits for its slices is drawn as Doing, as on the board: it asks nothing of the developer.
  const drawn = task.leadWaiting ? "doing" : task.state;
  // Below 1024px the details are closed until their summary opens them; on a wide window always open, the summary hidden.
  // One tree for both, so what is being edited in them survives a change of width.
  const [detailsOpen, setDetailsOpen] = useState(false);
  return (
    <article className="grid grid-cols-1 gap-8 lg:max-w-[80rem] lg:grid-cols-[23rem_minmax(0,1fr)] lg:gap-10">
      <aside
        aria-label="Task rail"
        data-scroll-column
        className="min-w-0 self-start lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2 lg:pb-4 lg:[scrollbar-gutter:stable]"
      >
        <header>
          <Crumbs task={task} search={search} />
          {/* The id, for screen readers and the tests: the breadcrumb shows it. */}
          <h1 className="sr-only">
            {task.project}#{task.id}
          </h1>
          <Title task={task} />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StatePill
              state={drawn}
              held={task.state === "ready" && (task.heldBy.length > 0 || task.limitHold !== null)}
              paused={task.situation === "paused"}
              className="state-pill"
            />
            <time className="text-[13px] text-ink-muted" dateTime={task.stateSince} title={local(task.stateSince)}>
              for {age(task.stateSince, now)}
            </time>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 empty:hidden">
            <Conditions task={task} />
          </div>
        </header>
        <div className="mt-4 empty:hidden">
          <RailActions task={task} />
        </div>
        <details
          open={wide || detailsOpen}
          onToggle={(e) => wide || setDetailsOpen(e.currentTarget.open)}
          className="mt-5 max-lg:rounded-(--radius-card) max-lg:border max-lg:border-line max-lg:px-3 max-lg:py-2"
        >
          <summary className="cursor-pointer text-sm font-medium text-ink-strong lg:hidden">Details</summary>
          <section aria-label="Details" className="card p-1.5 max-lg:mt-2 max-lg:border-0 max-lg:p-0">
            <Details task={task} />
          </section>
        </details>
        {(task.dependsOn.length > 0 || task.neededBy.length > 0 || open(task)) && (
          <Group title="Dependencies" count={<Count n={task.dependsOn.length + task.neededBy.length} />}>
            <DependencyList task={task} open={open(task)} />
          </Group>
        )}
        {task.pullRequests.length > 0 && (
          <Group title="Pull requests" count={<Count n={task.pullRequests.length} />}>
            <PullRequests task={task} />
          </Group>
        )}
        {task.docs.length > 0 && (
          <Group title="Docs" count={<Count n={task.docs.length} />}>
            <Docs task={task} now={now} />
          </Group>
        )}
        {task.conversation.some((m) => m.attachments.length > 0) && (
          <Group title="Attachments" count={<Count n={task.conversation.reduce((n, m) => n + m.attachments.length, 0)} />}>
            <AttachmentRows messages={task.conversation} />
          </Group>
        )}
        {task.slices.length > 0 && <SliceGroup slices={task.slices} />}
      </aside>
      {/* The first of it starts level with the breadcrumb. */}
      <div className="min-w-0 [&>:first-child]:mt-0">
        <Callout task={task} now={now} draft={draft} />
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
  // No task to name: the way back is a link of its own, where a task's page has its breadcrumb.
  const back = (
    <p className="mb-4 text-sm">
      <Link className="text-link underline" to={{ pathname: "/", search }}>
        ← Back to the board
      </Link>
    </p>
  );
  return (
    <section>
      {task.data === undefined && back}
      {task.data !== undefined ? (
        // A task reached from another one starts afresh: nothing typed on the other is carried over.
        <Task key={task.data.id} task={task.data} now={now} />
      ) : task.error === null ? (
        <p className="text-ink-muted">Loading…</p>
      ) : isNotFound(task.error) ? (
        <>
          <h1 className="mb-2 text-xl font-semibold text-ink-strong">No such task</h1>
          <p className="text-ink-muted">
            There is no task numbered <span className="font-mono">{id}</span>.
          </p>
        </>
      ) : (
        <p className="text-danger-ink">Could not read the task: {task.error.message}</p>
      )}
    </section>
  );
}
