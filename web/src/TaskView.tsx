import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams, useSearchParams, type To } from "react-router";
import { Activity as ActivityIcon, CalendarClock, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDashed, CirclePause, CircleX, Bot, MessageSquareText, TriangleAlert, FileText, Folder, FolderGit2, FolderTree, Gauge, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, Pencil, Shapes, Shield, SignalHigh, Sparkles, User, Users, Zap, type LucideIcon } from "lucide-react";
import { approvePullRequest, editTask, linkPullRequest, isNotFound, taskQuery, typesQuery, withdrawApproval, type ConversationMessage, type TaskDetail } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { DependencyList, TaskLink, TaskRow } from "./Dependencies.js";
import { AskKindBadge, BUTTON, Dismissal, MessageBox } from "./MessageBox.js";
import { DocLink, DocViewer } from "./DocViewer.js";
import { Markdown } from "./Markdown.js";
import { Activity } from "./Activity.js";
import { Attachments, AttachmentRows } from "./Attachments.js";
import { StatePill } from "./stateColour.js";
import { PRIORITY_CHOICES, PRIORITY_MARK, PriorityMark } from "./PriorityMark.js";
import { actionsFor, DirForm, HAND_OVER_LABEL, handOverable, HandOverForm, InView, ModelForm, priorityChangeable, RailActions, useAction, useEscape, useOtherProjects } from "./TaskActions.js";
import { Properties, type Fact } from "./Properties.js";
import { usePageSetting } from "./pageSetting.js";
import { PermissionsMark } from "./PermissionsMark.js";
import { MarkdownField } from "./MarkdownField.js";
import { useUnsaved } from "./LeaveGuard.js";
import { TriageBadge } from "./TriageBadge.js";
import { iconOf, TypeBadge } from "./TypeBadge.js";
import type { Priority } from "../../src/core/priority.js";

const local = (iso: string) => new Date(iso).toLocaleString();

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
  const [editing, setEditing] = useState<"model" | "dir" | "handover" | undefined>(undefined);
  const types = useQuery(typesQuery).data;
  const icon = iconOf(types, task.type);
  const others = useOtherProjects(task.project);
  const offered = actionsFor(task.state, task.developer, task.dirChangeable);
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
      // The developer's own task is handed to an agent, type and model in one form (decision 6 of ADR 0018).
      ...(handOverable(task)
        ? {
            edit: () => setEditing("handover"),
            editLabel: HAND_OVER_LABEL,
            ...(editing === "handover" ? { editor: <HandOverForm task={task} className={editForm} onDone={stop} onCancel={stop} /> } : {}),
          }
        : offered.includes("type")
          ? {
              choices: typeChoices.map((t) => ({ value: t.name, label: t.icon === "" ? t.name : `${t.icon} ${t.name}` })),
              current: task.type,
              ...choose((type) => picked.mutate({ action: "type", type, developer: types?.find((t) => t.name === type)?.developer === true })),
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
    // The developer's own task has no agent: no model, permissions or usage (ADR 0018).
    ...(task.developer ? [] : [{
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
    }]),
  ];
  const rest: Fact[] = [
    // The level its agent runs or would start at, as `sameboard task show` says it.
    ...(task.developer ? [] : [{ name: "Permissions", icon: Shield, value: <span data-field="permissions">{task.permissions}</span> }]),
    ...(task.branch !== null ? [{ name: "Branch", icon: GitBranch, value: task.branch, path: task.branch, copy: task.branch }] : []),
    ...(task.usage !== null && !task.developer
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
 * Open when the page is opened (unless `startOpen` is false), on any width, and not remembered after. The name is a heading too, for those who jump by heading.
 */
function Group({ title, count, startOpen = true, children }: { title: string; count?: ReactNode; startOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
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

/** The Rules section: the developer's rules its agent is told, in that order, each with its level as the daemon words it; closed at first (P3 of rules-support#482). */
function RuleGroup({ rules }: { rules: TaskDetail["rules"] }) {
  return (
    <Group title="Rules" count={<Count n={rules.length} />} startOpen={false}>
      <ul className="flex flex-col gap-1 px-1">
        {rules.map((r) => (
          <Rule key={r.rule} rule={r.rule} from={r.from} />
        ))}
      </ul>
    </Group>
  );
}

/**
 * One rule on one line, its end fading out when it is longer than the line; a click on it
 * shows it whole, another folds it back. Whether it is cut is measured, again when the column's width changes.
 */
function Rule({ rule, from }: { rule: string; from: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = line.current;
    if (el === null || open) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open, rule]);
  const foldable = cut || open;
  return (
    <li data-field="rule" className="text-sm">
      <button
        type="button"
        aria-expanded={foldable ? open : undefined}
        disabled={!foldable}
        onClick={() => setOpen((o) => !o)}
        className="block w-full rounded-(--radius-control) px-1 py-1 text-left enabled:cursor-pointer enabled:hover:bg-sunken/70 disabled:cursor-default"
      >
        <span ref={line} className={`rule-line block text-ink${open ? " is-open" : cut ? " is-cut" : ""}`}>
          {rule}
        </span>
        <span className="mt-0.5 block text-xs text-ink-muted">{from}</span>
      </button>
    </li>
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

/** The recommendation of the lead that passed a question on (ADR 0010), shown above the question, so it is answered with it in view. */
// One sameboard passed on (`bySameboard`, its lead having left it after two send-backs, task 499) is headed so, over sameboard's reason.
export function Recommendation({ lead, text, bySameboard = false }: { lead: { id: number; project: string } | null; text: string | null; bySameboard?: boolean }) {
  if (text === null) return null;
  return (
    <div data-field="recommendation" className="mb-2 rounded-md border border-lead/30 bg-lead-soft px-3 py-2 text-sm text-lead-ink">
      <p className="mb-1 text-xs font-semibold">
        {bySameboard ? (
          "Passed on by sameboard"
        ) : lead === null ? (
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

/** Who wrote a message, as the card's header says it: a name, its icon and the colour of the icon. */
function who(m: Exclude<ConversationMessage, { kind: "system" }>): { name: ReactNode; icon: LucideIcon; tone: string } {
  switch (m.kind) {
    case "question":
      return { name: "Agent", icon: MessageSquareText, tone: "text-state-attention-ink" };
    case "note":
      return m.seenBy === null
        ? { name: "Agent", icon: Bot, tone: "text-ink-muted" }
        : {
            // A sighting: another task's agent saw this triage task's problem again.
            name: (
              <span data-field="seen-by">
                Seen again by{" "}
                <Link to={`/tasks/${m.seenBy.id}`} className="task-id underline">
                  {m.seenBy.project}#{m.seenBy.id}
                </Link>
              </span>
            ),
            icon: Bot,
            tone: "text-ink-muted",
          };
    case "developer":
      if (m.automatic) return { name: "Sameboard", icon: Zap, tone: "text-warn-ink" };
      // An answer the task's lead wrote (ADR 0010) is headed with the lead, in the lead's colour, never as the developer's.
      if (m.answeredBy !== null) {
        return {
          name: (
            <span data-field="answered-by">
              Answered by lead{" "}
              <Link to={`/tasks/${m.answeredBy.id}`} className="task-id underline">
                {m.answeredBy.project}#{m.answeredBy.id}
              </Link>
            </span>
          ),
          icon: Users,
          tone: "text-lead",
        };
      }
      return { name: "You", icon: User, tone: "text-accent" };
  }
}

/** What the writer did, after the name: "asked 12-1 plan", "answered ask 12-1", "noted", "wrote"; on a human task, the developer's entry "noted" too. */
function verb(m: Exclude<ConversationMessage, { kind: "system" }>, human: boolean): ReactNode {
  switch (m.kind) {
    case "question":
      return (
        <>
          asked <span className="tabular-nums">{m.label}</span> <AskKindBadge kind={m.askKind} />
        </>
      );
    case "note":
      return m.seenBy === null ? "noted" : null;
    case "developer":
      if (m.automatic) {
        return (
          <>
            wrote
            {m.answers !== null && (
              <>
                {" "}
                <span className="text-ink-muted">answer to ask {m.answers}</span>
              </>
            )}
          </>
        );
      }
      if (m.answeredBy !== null) return m.answers !== null ? <>answer to ask {m.answers}</> : null;
      // On a task the developer works themselves, what they wrote is their note (ADR 0018, decision 10).
      if (human && m.answers === null) return "noted";
      return m.answers !== null ? <>answered ask <span className="tabular-nums">{m.answers}</span></> : "wrote";
  }
}

/**
 * One entry of the conversation as a comment card: a header bar (icon, who, what, when) over the text and its attachments.
 * The developer's own are tinted and indented from the left, the agent's and sameboard's from the right; sameboard's lines sit centred
 * between rules. An older answered ask folds to its header with Show / Fold and its first line under it.
 */
function CommentCard({
  message: m,
  now,
  folded,
  onToggle,
  lead,
  human,
}: {
  message: ConversationMessage;
  now: number;
  /** Whether the ask is folded, or null for a message that cannot be. */
  folded: boolean | null;
  onToggle: () => void;
  /** The task's lead, who wrote the recommendation of a question passed on. */
  lead: TaskDetail["lead"];
  /** Whether the task is the developer's own (ADR 0018): what they wrote on it is a note, handed to no one. */
  human: boolean;
}) {
  if (m.kind === "system") {
    return (
      <li data-message="system" className="flex items-center justify-center gap-2 py-1 text-[13px] text-ink-muted">
        <span aria-hidden="true" className="h-px w-10 bg-line" />
        {/* Its line breaks kept: a dismissal can hold a diff (task 104). */}
        <span className="whitespace-pre-wrap break-words">{m.text}</span>
        <Ago iso={m.createdAt} now={now} className="text-xs text-ink-muted" />
        <span aria-hidden="true" className="h-px w-10 bg-line" />
      </li>
    );
  }
  const { name, icon: Icon, tone } = who(m);
  const yours = m.kind === "developer" && !m.automatic && m.answeredBy === null;
  const handles =
    m.kind === "question"
      ? { "data-ask": m.label, ...(folded === true && { "data-folded": "" }) }
      : m.kind === "note"
        ? { "data-note": m.id }
        : {
            ...(m.answers !== null && { "data-answer": m.answers }),
            ...(m.answeredBy !== null && { "data-answered-by": m.answeredBy.id }),
            ...(m.automatic && { "data-automatic": "" }),
          };
  return (
    <li
      data-message={m.kind}
      data-entry={m.id}
      {...handles}
      className={`scroll-mt-4 overflow-hidden rounded-(--radius-card) border bg-surface ${yours ? "ml-10 border-accent/40" : "mr-10 border-line"}`}
    >
      <div
        className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 py-2 text-[13px] ${yours ? "bg-accent-soft" : "bg-lane"} ${folded === true ? "" : yours ? "border-b border-accent/30" : "border-b border-line"}`}
      >
        <span className={`grid size-5 shrink-0 place-items-center rounded-full bg-surface ${tone}`}>
          <Icon aria-hidden="true" className="size-3.5" />
        </span>
        <span className="font-semibold text-ink-strong">{name}</span>
        <span className="text-ink-muted">{verb(m, human)}</span>
        {m.kind === "developer" && m.urgent && (
          <span data-field="urgent" className="text-ink-muted">
            sent now
          </span>
        )}
        <span className="flex-1" />
        {m.kind === "developer" && !human && <span className="text-xs text-ink-muted"><HandedOver message={m} /></span>}
        <Ago iso={m.createdAt} now={now} className="text-xs text-ink-muted" />
        {folded !== null && (
          <button
            type="button"
            aria-label={`${folded ? "Show" : "Fold"} ask ${m.kind === "question" ? m.label : ""}`}
            aria-expanded={folded === false}
            className="btn-quiet h-6 px-1.5 text-xs"
            onClick={onToggle}
          >
            {folded ? "Show" : "Fold"}
          </button>
        )}
      </div>
      {folded === true ? (
        m.kind === "question" && <p className="truncate px-3.5 py-2 text-sm text-ink-muted">{firstLine(m.text)}</p>
      ) : (
        <div className="px-3.5 py-3">
          {m.kind === "question" && <Recommendation lead={lead} text={m.recommendation} bySameboard={m.passedBySameboard} />}
          <Markdown text={m.text} />
          <Attachments attachments={m.attachments} download />
          {m.kind === "question" && m.status === "unanswered" && (
            // The task left Attention with this ask open (closed, or failed): nothing to answer any more.
            <p data-unanswered className="mt-2 text-[13px] text-ink-muted">
              Never answered
            </p>
          )}
        </div>
      )}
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

/** The task's approved pull requests, by name: what a message to it would withdraw. */
const approvedNames = (task: TaskDetail): string[] =>
  task.pullRequests.filter((pr) => pr.approvedHead !== null).map((pr) => pullRequestLabel(pr.url));

/** The task's open pull requests whose head is known and not yet approved: what the box of a hand-back approves. */
const approvableOf = (task: TaskDetail) =>
  task.pullRequests.flatMap((pr) => (pr.state === "open" && pr.approvedHead === null && pr.head !== null ? [{ number: pr.number, url: pr.url, head: pr.head }] : []));

/** What is typed in the message box, kept by the page because the box moves between the panels, the views and the conversation. */
type Draft = [string, (text: string) => void];

/** A panel's header: its state's icon, what waits, then what more there is to say, its age at the right. */
function PanelHeader({ children, border = true }: { children: ReactNode; border?: boolean }) {
  return <header className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 ${border ? "border-b border-line" : ""}`}>{children}</header>;
}

const PANEL_TITLE = "text-sm font-semibold text-ink-strong";
/** The pale band at a panel's foot holding the box that answers or resumes. */
const PANEL_BOX = "rounded-b-(--radius-card) border-t border-line bg-lane px-4 py-3";

const LEAD_TITLE = "Waits for its slices: nothing is asked of you";
const PAUSED_TITLE = "Paused by you";
const FAILED_TITLE = "Failed";

/** The heading of an open question's panel: written once, the line of the Activity view says the same words. */
function QuestionTitle({ task }: { task: TaskDetail }) {
  if (task.approved) return <>Approved: waits to merge, not for you</>;
  if (task.withLead !== null) {
    return (
      <span data-field="with-lead">
        With its lead{" "}
        <Link to={`/tasks/${task.withLead.id}`} className="task-id text-link underline">
          {task.withLead.project}#{task.withLead.id}
        </Link>
        , not with you
      </span>
    );
  }
  return <>Waiting for you</>;
}

/**
 * What waits, under the switch on the conversation's side: one panel edged in its state's colour, only when there is something
 * to say: the open question with the box that answers it, a lead waiting for its slices, the box that resumes a paused task, or the
 * failure reason. A hold has its panel above both views (`HoldPanel`).
 */
function WhatWaits({ task, now, draft, hidden, onSend }: { task: TaskDetail; now: number; draft: Draft; hidden: boolean; onSend: OnSend }) {
  const question = waitingQuestion(task);
  if (question !== undefined && task.leadWaiting) {
    // A lead's `waiting` ask (ADR 0010): sameboard answers it when a slice needs the lead; nothing is asked of the developer.
    return (
      <div data-callout="leading" hidden={hidden} className="ask-panel ask-lead">
        <PanelHeader>
          <Users aria-hidden="true" className="size-4 shrink-0 text-lead" strokeWidth={2.5} />
          <span data-field="leading" className={PANEL_TITLE}>
            {LEAD_TITLE}
          </span>
          <Ago iso={question.createdAt} now={now} className="ml-auto text-xs text-ink-muted" />
        </PanelHeader>
        <div className="px-4 py-3 text-sm text-ink">
          <Markdown text={question.text} />
        </div>
        <div data-box className={PANEL_BOX}>
          <MessageBox
            task={task}
            situation="question"
            question={{ label: question.label, decisions: question.decisions, kind: question.askKind }}
            where="above"
            draft={draft}
            hint="Resumes the lead with your message"
            approve={false}
            onSend={onSend}
          />
        </div>
      </div>
    );
  }
  if (question !== undefined) {
    return (
      // The whole panel is the question's entry, its header included, as the open ask was before it had one.
      <div data-callout="attention" data-message="question" data-ask={question.label} hidden={hidden} className="ask-panel">
        <PanelHeader>
          <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-state-attention" strokeWidth={2.5} />
          <span data-waiting className={PANEL_TITLE}>
            <QuestionTitle task={task} />
          </span>
          <span className="text-[13px] text-ink-muted">ask {question.label}</span>
          <AskKindBadge kind={question.askKind} />
          <Ago iso={question.createdAt} now={now} className="ml-auto text-xs text-ink-muted" />
        </PanelHeader>
        <div data-field="question" className="px-4 py-3">
          <Dismissal reason={task.dismissal} />
          <Recommendation lead={task.lead} text={question.recommendation} bySameboard={question.passedBySameboard} />
          <Markdown text={question.text} />
          <Attachments attachments={question.attachments} download />
        </div>
        <div data-box className={PANEL_BOX}>
          {/* An open question often needs a doc read first: the task's docs, one click from the box. */}
          <DocsToRead task={task} />
          <MessageBox
            task={task}
            situation="question"
            question={{ label: question.label, decisions: question.decisions, kind: question.askKind }}
            where="above"
            draft={draft}
            withdraws={approvedNames(task)}
            approvable={approvableOf(task)}
            onSend={onSend}
            {...(task.withLead !== null && { hint: "Answers the slice in its lead's place" })}
          />
        </div>
      </div>
    );
  }
  if (task.situation === "paused") {
    return (
      <div data-callout="paused" data-paused hidden={hidden} className="ask-panel">
        <PanelHeader border={false}>
          <CirclePause aria-hidden="true" className="size-4 shrink-0 text-state-attention" strokeWidth={2.5} />
          <span className={PANEL_TITLE}>{PAUSED_TITLE}</span>
          <Ago iso={task.stateSince} now={now} className="ml-auto text-xs text-ink-muted" />
        </PanelHeader>
        <div data-box className={PANEL_BOX}>
          <Dismissal reason={task.dismissal} />
          <MessageBox task={task} situation="paused" where="above" draft={draft} withdraws={approvedNames(task)} onSend={onSend} />
        </div>
      </div>
    );
  }
  if (task.state === "failed" && task.failureReason !== null) {
    return (
      <div data-callout="failed" hidden={hidden} className="ask-panel ask-failed">
        <PanelHeader>
          <CircleX aria-hidden="true" className="size-4 shrink-0 text-state-failed" strokeWidth={2.5} />
          <span className={PANEL_TITLE}>{FAILED_TITLE}</span>
          <Ago iso={task.stateSince} now={now} className="ml-auto text-xs text-ink-muted" />
        </PanelHeader>
        <p data-field="failed" className="px-4 py-3 font-mono text-[13px] whitespace-pre-wrap break-words text-danger-ink">
          {task.failureReason}
        </p>
      </div>
    );
  }
  return null;
}

/**
 * On the Activity view the panel of what waits is one line: the panel's own heading, then the link to the conversation where
 * it is answered. It shows for the cases the panel shows (the panel stays mounted, hidden, so a draft in its box is kept).
 */
function WaitsLine({ task, conversation }: { task: TaskDetail; conversation: To }) {
  const question = waitingQuestion(task);
  let icon: ReactNode;
  let title: ReactNode;
  let marker: string;
  let edge = "";
  if (question !== undefined && task.leadWaiting) {
    icon = <Users aria-hidden="true" className="size-4 shrink-0 text-lead" strokeWidth={2.5} />;
    title = LEAD_TITLE;
    marker = "leading";
    edge = "ask-lead";
  } else if (question !== undefined) {
    icon = <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-state-attention" strokeWidth={2.5} />;
    title = <QuestionTitle task={task} />;
    marker = "attention";
  } else if (task.situation === "paused") {
    icon = <CirclePause aria-hidden="true" className="size-4 shrink-0 text-state-attention" strokeWidth={2.5} />;
    title = PAUSED_TITLE;
    marker = "paused";
  } else if (task.state === "failed" && task.failureReason !== null) {
    icon = <CircleX aria-hidden="true" className="size-4 shrink-0 text-state-failed" strokeWidth={2.5} />;
    title = FAILED_TITLE;
    marker = "failed";
    edge = "ask-failed";
  } else return null;
  return (
    <div data-waits-line={marker} className={`ask-panel ${edge} flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5`}>
      {icon}
      <span className={PANEL_TITLE}>{title}</span>
      <Link to={conversation} replace className="ml-auto text-sm text-link underline">
        Open in Conversation
      </Link>
    </div>
  );
}

/** Why a Ready task does not start: the tasks it waits for (a dropped one in bold, with its warning), or a limit of the subscription. */
function HoldPanel({ task }: { task: TaskDetail }) {
  if (task.state !== "ready" || (task.heldBy.length === 0 && task.limitHold === null)) return null;
  const dropped = task.heldBy.some((t) => t.state === "dropped");
  const title = <strong className="font-semibold text-ink-strong">Held</strong>;
  return (
    <div
      data-callout={task.heldBy.length > 0 ? "held" : "limit-hold"}
      data-dropped={dropped || undefined}
      className="ask-panel ask-held"
    >
      <PanelHeader border={false}>
        {dropped ? (
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warn" strokeWidth={2.5} />
        ) : (
          <CircleDashed aria-hidden="true" className="size-4 shrink-0 text-state-ready" strokeWidth={2.5} />
        )}
        {/* "Held: " stays in the field's own text, as it reads aloud and as the flows read it. */}
        {task.heldBy.length > 0 ? (
          <span data-field="held" className="min-w-0 text-sm break-words text-ink-muted">
            {/* The icon is the warning on screen; screen readers read it from the text, as before. */}
            {dropped && <span className="sr-only">⚠ </span>}
            {title}: waits for <HeldBy heldBy={task.heldBy} />
          </span>
        ) : (
          <span data-field="limit-hold" className="min-w-0 text-sm break-words text-ink-muted">
            {title}: {task.limitHold!.replace(/^Held: /, "")}
          </span>
        )}
      </PanelHeader>
      {dropped && (
        <p className="rounded-b-(--radius-card) border-t border-line bg-warn-soft px-4 py-2 text-[13px] text-warn-ink">
          A task it waits for was dropped, so it will not start: remove that dependency or drop this task.
        </p>
      )}
    </div>
  );
}

/** The box of a task whose agent works or has not run, in a card under what waits (a question and a pause have theirs in their panel). */
function WorkingBox({ task, draft, onSend }: { task: TaskDetail; draft: Draft; onSend: OnSend }) {
  const { situation } = task;
  if (situation === "closed") return null;
  // The developer's own task has no agent to tell (ADR 0018): its box writes their note, whatever its state.
  if (task.developer) {
    return (
      <div data-box className="card p-3">
        <MessageBox task={task} situation="notRunning" where="below" draft={draft} note onSend={onSend} />
      </div>
    );
  }
  if (situation === "question" || situation === "paused") return null;
  return (
    <div data-box className="card p-3">
      <MessageBox task={task} situation={situation} where="below" draft={draft} withdraws={approvedNames(task)} onSend={onSend} />
    </div>
  );
}

type Folding = ReturnType<typeof useFolding>;

type OnSend = () => (sent: boolean) => void;

/** The newest entry the developer wrote on the page (an answer, a message or a note), by its id; 0 when there is none. */
const newestOwn = (task: TaskDetail) =>
  task.conversation.reduce((n, m) => (m.kind === "developer" && !m.automatic && m.answeredBy === null && m.id > n ? m.id : n), 0);

/**
 * Once a message sent from the box shows in the conversation, the window is brought to its top: with newest first it is then
 * at the top of the screen, the agent's last message right under it, wherever the box was scrolled to (task 453). Only on the
 * Conversation view, where it is shown, and only for the message sent, never for one that arrives otherwise.
 */
function useScrollToSent(task: TaskDetail, shown: boolean): OnSend {
  const [after, setAfter] = useState<number | null>(null);
  const newest = newestOwn(task);
  useEffect(() => {
    if (after === null || newest <= after) return;
    setAfter(null);
    if (!shown) return;
    const card = document.querySelector(`[data-entry="${newest}"]`);
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    card?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [after, newest, shown]);
  return () => {
    const before = newest;
    return (sent) => setAfter(sent ? before : null);
  };
}

/** Today's folding: the waiting question left out (it is in its panel), older answered asks folded with their answers until opened. */
function useFolding(task: TaskDetail) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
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
  const toggleAll = () => setOpened(allOpen ? new Set() : new Set(foldable));
  return { waiting, shown, foldable, folded, allOpen, toggle, toggleAll };
}

/**
 * The conversation, in the order of the setting `page.conversation-order` (newest first unless set), which its button in the
 * switch's row writes. The question waiting is in its panel, not here. The latest question here is in full; the
 * older answered ones are one line each, their answers folded with them, until opened.
 */
function Conversation({ task, now, folding, newestFirst }: { task: TaskDetail; now: number; folding: Folding; newestFirst: boolean }) {
  const { shown, foldable, folded, toggle, waiting } = folding;
  if (shown.length === 0) {
    return (
      <p className="rounded-(--radius-card) border border-dashed border-line-strong px-4 py-5 text-sm text-ink-muted">
        {waiting !== undefined ? "Nothing before the question above." : task.developer ? "No notes yet." : "No messages yet."}
      </p>
    );
  }
  return (
    <ol aria-label="Messages" className="flex flex-col gap-3">
      {(newestFirst ? shown.toReversed() : shown).map((message) => {
        const label = message.kind === "question" && foldable.includes(message.label) ? message.label : null;
        return (
          <CommentCard
            key={message.id}
            message={message}
            now={now}
            folded={label === null ? null : folded(label)}
            onToggle={() => label !== null && toggle(label)}
            lead={task.lead}
            human={task.developer}
          />
        );
      })}
    </ol>
  );
}

/** The task's docs, newest first, then New doc: a doc on this task, in any state, written in the editor and back here once saved. */
function Docs({ task, now }: { task: TaskDetail; now: number }) {
  const docs = [...task.docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <>
    {docs.length === 0 && <p className="px-2 py-1 text-[13px] text-ink-muted">No docs yet.</p>}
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
    <div className="mt-1 px-1">
      <Link
        className="btn btn-quiet h-7 px-2 text-[13px]"
        to={{ pathname: "/docs/new", search: `?${new URLSearchParams({ project: task.project, task: String(task.id) })}` }}
        state={{ back: `/tasks/${task.id}` }}
      >
        <span aria-hidden="true">+</span> New doc
      </Link>
    </div>
    </>
  );
}

/** The task's docs named beside an answer box, each opening the viewer: what an answer often needs read first. */
function DocsToRead({ task }: { task: TaskDetail }) {
  if (task.docs.length === 0) return null;
  const docs = [...task.docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <p data-field="docs-to-read" className="mb-2 text-sm text-ink">
      Docs:{" "}
      {docs.map((doc, i) => (
        <span key={doc.id}>
          {i > 0 && " · "}
          <DocLink doc={doc} className="rounded-(--radius-badge) text-link underline">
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

/**
 * Whether the page opens on the description: while the task is in Backlog or Ready and nothing has
 * been said yet (no ask, no pause: sameboard's only line is "Paused by you"), it is the subject of the page; once there is a conversation,
 * or in any other state, the page opens on the conversation.
 */
export const descriptionOpenByDefault = (task: TaskDetail) =>
  (task.state === "backlog" || task.state === "ready") &&
  task.situation !== "paused" &&
  !task.conversation.some((m) => m.kind === "question" || m.kind === "system");

/**
 * The task's name under its heading, with a ✎ while the task is open: a box holding its title
 * (empty when it has none and is named by its description), saved as `sameboard task edit --title`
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
  const pencil = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  // Closing the form, saved or not, gives the focus back to the ✎ that opened it.
  useEffect(() => {
    if (!editing && wasEditing.current) pencil.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  useEscape(() => editing && setEditing(false));
  if (!editing) {
    return (
      <div className="mt-3 flex items-start gap-2">
        <p data-field="title" className="min-w-0 text-[22px] leading-7 font-semibold tracking-tight break-words text-ink-strong">
          {task.title}
        </p>
        {open(task) && (
          <button
            ref={pencil}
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
 * The Description view: the whole description, never clipped, with Edit at its top right while the task is open: a text box
 * holding the whole text, saved as `sameboard task edit --description` does. A refusal is shown as the daemon said it, and what
 * was typed is kept. Its heading is for screen readers: the switch names it on screen.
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
  // Leaving the screen with a description changed and not saved asks first.
  useUnsaved(editing && text !== task.description);
  const busy = save.isPending;
  return (
    <section aria-label="Description" className="card relative">
      <h2 className="sr-only">Description</h2>
      {!editing ? (
        <>
          {open(task) && (
            <button
              type="button"
              aria-label="Edit description"
              className={`${BUTTON} absolute top-3 right-3`}
              onClick={() => {
                save.reset();
                setText(task.description);
                setEditing(true);
              }}
            >
              Edit
            </button>
          )}
          <div data-field="description" className={`py-4 pl-5 ${open(task) ? "pr-24" : "pr-5"}`}>
            <Markdown text={task.description} />
          </div>
        </>
      ) : (
        <form
          aria-label={`Edit the description of ${task.project}#${task.id}`}
          className="flex flex-col gap-2 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(text);
          }}
        >
          <MarkdownField label="Description" className="field min-h-60 w-full" value={text} disabled={busy} autoFocus onChange={setText} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={`${BUTTON} btn-primary`} disabled={busy}>
              Save
            </button>
            <button type="button" className={`${BUTTON} btn-quiet`} disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
            {started && <span className="text-xs text-ink-muted">Its agent has started and keeps the description it started with.</span>}
          </div>
          {save.error !== null && (
            <p role="alert" className="text-sm [overflow-wrap:anywhere] text-danger-ink">
              {save.error.message}
            </p>
          )}
        </form>
      )}
    </section>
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
 * the core would refuse. A refusal is said under the list. An open human task has, under the list, the field to link one.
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
                // A human task in Doing is the developer at work: no agent to push meanwhile.
                (task.state !== "doing" || task.developer) &&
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
      {task.developer && open(task) && <LinkPullRequest task={task} />}
    </>
  );
}

/**
 * The field that links a pull request of the developer's to their own task (slice F of human-tasks#362), by its address:
 * sameboard then follows it as an agent's. The core checks the address; its refusal is said under the field.
 */
function LinkPullRequest({ task }: { task: TaskDetail }) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const link = useMutation({
    mutationFn: () => linkPullRequest(task.id, url.trim()),
    onSuccess: () => {
      setUrl("");
      return queryClient.invalidateQueries();
    },
  });
  const busy = link.isPending;
  return (
    <form
      aria-label="Link a pull request"
      className="mt-1.5 flex flex-col gap-1.5 px-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && url.trim() !== "") link.mutate();
      }}
    >
      <div className="flex items-center gap-2">
        <input
          type="url"
          aria-label="Pull request address"
          className="field min-w-0 flex-1 py-1 text-[13px]"
          placeholder="https://github.com/owner/repo/pull/1"
          value={url}
          disabled={busy}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="submit" className="btn h-7 px-2.5 text-[13px]" disabled={busy || url.trim() === ""}>
          Link
        </button>
      </div>
      {link.error !== null && (
        <p role="alert" className="text-xs text-danger-ink">
          {link.error.message}
        </p>
      )}
    </form>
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
function Crumbs({ task, search: withView }: { task: TaskDetail; search: string }) {
  // The task page's own view stays here: the Board gets only its choices.
  const search = boardSearch(withView);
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
      {!task.developer && <PermissionsMark permissions={task.permissions} className="" />}
    </>
  );
}

/** The views of the right column, in the switch's order, as the address names them (`?view=`). */
const VIEWS = ["conversation", "activity", "description"] as const;
type View = (typeof VIEWS)[number];
const isView = (value: string | null): value is View => (VIEWS as readonly (string | null)[]).includes(value);

/** A task page's query string without its view, for the links back to the Board. */
export function boardSearch(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("view");
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}

/**
 * What is happening, at the right: one switch between the conversation, the activity and the description, then a hold if any,
 * then what waits and the message box (above the conversation and the activity alike), then the views, the ones not picked
 * hidden but kept, so what is typed or chosen in any (the message box, the description's form) stays.
 * The view is the address's (`?view=conversation|activity|description`), which the switch writes; without it, the view
 * settled when the page opens for a task (the description only while nothing has been said in Backlog or Ready).
 * The order and Expand all are the conversation's own controls, inside its region, drawn in the switch's row on a wide column.
 */
function RightColumn({ task, now, draft }: { task: TaskDetail; now: number; draft: Draft }) {
  const [settled] = useState<View>(() => (descriptionOpenByDefault(task) ? "description" : "conversation"));
  const [params, setParams] = useSearchParams();
  const asked = params.get("view");
  const view: View = isView(asked) ? asked : settled;
  const choose = (next: View) =>
    setParams(
      (current) => {
        const changed = new URLSearchParams(current);
        changed.set("view", next);
        return changed;
      },
      { replace: true },
    );
  const order = usePageSetting("page.conversation-order", "newest");
  const newestFirst = order.value !== "oldest";
  const folding = useFolding(task);
  const conversation = view === "conversation";
  const onSend = useScrollToSent(task, conversation);
  const inConversation = new URLSearchParams(params);
  inConversation.set("view", "conversation");
  return (
    <div className="@container relative min-w-0">
      <div className="mb-4 flex min-h-11 items-start border-b border-line pb-3">
        <div role="group" aria-label="View" className="segmented">
          <button type="button" aria-pressed={conversation} className="segment" onClick={() => choose("conversation")}>
            <MessageSquareText aria-hidden="true" className="size-3.5" />
            Conversation <span className="count-pill">{task.conversation.length}</span>
          </button>
          <button type="button" aria-pressed={view === "activity"} className="segment" onClick={() => choose("activity")}>
            <ActivityIcon aria-hidden="true" className="size-3.5" />
            Activity
          </button>
          <button type="button" aria-pressed={view === "description"} className="segment" onClick={() => choose("description")}>
            <FileText aria-hidden="true" className="size-3.5" />
            Description
          </button>
        </div>
      </div>
      {/* A hold is about the task not starting, not about the conversation: it shows above every view. */}
      {task.state === "ready" && (task.heldBy.length > 0 || task.limitHold !== null) && (
        <div className="mb-4">
          <HoldPanel task={task} />
        </div>
      )}
      {/* What waits and the box, above the conversation and the activity; hidden, not dropped, on the description, so a draft stays. */}
      <div data-above-views hidden={view === "description"} className="mb-4 flex flex-col gap-4 empty:hidden">
        {view === "activity" && <WaitsLine task={task} conversation={{ search: inConversation.toString() }} />}
        <WhatWaits task={task} now={now} draft={draft} hidden={view === "activity"} onSend={onSend} />
        <WorkingBox task={task} draft={draft} onSend={onSend} />
      </div>
      <section aria-label="Conversation" hidden={!conversation}>
        <h2 className="sr-only">Conversation</h2>
        {(folding.foldable.length > 0 || folding.shown.length > 0) && (
          <div className="mb-3 flex flex-wrap items-center justify-end gap-2 @lg:absolute @lg:top-0 @lg:right-0 @lg:mb-0">
            {folding.foldable.length > 0 && (
              <button type="button" className={`${BUTTON} btn-quiet`} onClick={folding.toggleAll}>
                {folding.allOpen ? "Collapse" : "Expand all"}
              </button>
            )}
            {folding.shown.length > 0 && (
              <button
                type="button"
                data-order={newestFirst ? "newest" : "oldest"}
                className={`${BUTTON} btn-quiet`}
                title="Reverse the order"
                onClick={() => order.choose(newestFirst ? "oldest" : "newest")}
              >
                {newestFirst ? "Newest first ↓" : "Oldest first ↑"}
              </button>
            )}
          </div>
        )}
        {order.error !== null && (
          <p role="alert" className="mb-3 text-right text-xs text-danger-ink">
            The order could not be saved: {order.error}
          </p>
        )}
        <Conversation task={task} now={now} folding={folding} newestFirst={newestFirst} />
      </section>
      <section aria-label="Activity" hidden={view !== "activity"}>
        <h2 className="sr-only">Activity</h2>
        <Activity taskId={task.id} doing={task.state === "doing"} shown={view === "activity"} />
      </section>
      <div hidden={view !== "description"}>
        <Description task={task} />
      </div>
    </div>
  );
}

/**
 * Everything about one task, in two columns on a wide window: at the left what the task is (its heading, its actions,
 * its details and what it links to), staying in view and scrolling by itself when taller than the window; at the right
 * what is happening (the conversation or the description, and what waits).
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
        {(task.pullRequests.length > 0 || (task.developer && open(task))) && (
          <Group title="Pull requests" count={<Count n={task.pullRequests.length} />}>
            <PullRequests task={task} />
          </Group>
        )}
        <Group title="Docs" count={<Count n={task.docs.length} />}>
          <Docs task={task} now={now} />
        </Group>
        {task.conversation.some((m) => m.attachments.length > 0) && (
          <Group title="Attachments" count={<Count n={task.conversation.reduce((n, m) => n + m.attachments.length, 0)} />}>
            <AttachmentRows messages={task.conversation} />
          </Group>
        )}
        {task.rules.length > 0 && <RuleGroup rules={task.rules} />}
        {task.slices.length > 0 && <SliceGroup slices={task.slices} />}
      </aside>
      <RightColumn task={task} now={now} draft={draft} />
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
      <Link className="text-link underline" to={{ pathname: "/", search: boardSearch(search) }}>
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
