import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  CirclePause,
  ClipboardCheck,
  FileText,
  GitPullRequest,
  ListChecks,
  Maximize2,
  MessageCircleQuestion,
  PackageCheck,
  Paperclip,
  type LucideIcon,
} from "lucide-react";
import { Dismissal, KIND_TITLE, MessageBox } from "./MessageBox.js";
import { approvePullRequest, asksQuery, type AskKind, type TaskDocSummary, type WaitingSummary } from "./api.js";
import { pullRequestLabel, Recommendation } from "./TaskView.js";
import { age, useNow } from "./BoardView.js";
import { Markdown } from "./Markdown.js";
import { Attachments } from "./Attachments.js";
import { writer } from "./DocsView.js";
import { DEFAULT_PRIORITY } from "../../src/core/priority.js";
import { PriorityMark } from "./PriorityMark.js";
import { DocLink, DocViewer } from "./DocViewer.js";

/** The width of the fade at the edge of the docs' row that has more to scroll to, in rem; the segments are kept clear of it. */
const FADE_REM = 1.5;

/** What an entry of the queue is: its ask's kind (a lead's `waiting` never reaches the queue; drawn as a question), or a pause. */
type Look = "question" | "plan" | "handback" | "paused";
const lookOf = (w: WaitingSummary): Look => (w.label === null ? "paused" : w.kind === "waiting" ? "question" : w.kind);
const LOOK: Record<Look, { name: string; plural: string; icon: LucideIcon; tone: string }> = {
  question: { name: "Question", plural: "questions", icon: MessageCircleQuestion, tone: "text-state-attention" },
  plan: { name: "Plan", plural: "plans", icon: ClipboardCheck, tone: "text-lead" },
  handback: { name: "Hand-back", plural: "hand-backs", icon: PackageCheck, tone: "text-ok" },
  paused: { name: "Paused", plural: "paused", icon: CirclePause, tone: "text-ink-muted" },
};
/** The entry's key in the address and in React: the ask's label, or `paused-<task>`. */
const keyOf = (w: WaitingSummary): string => w.label ?? `paused-${w.taskId}`;
/** The ask's question, or the pause's line. */
const textOf = (w: WaitingSummary): string => (w.label === null ? w.line : w.question);
/** Plain text for the list's two lines: Markdown marks and list bullets taken out, lines joined. */
const plain = (s: string): string =>
  s
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .trim();
/** Newest first, as the queue always showed a task's docs. */
const newestFirst = (docs: readonly TaskDocSummary[]): TaskDocSummary[] =>
  [...docs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

function KindIcon({ look, className = "size-4" }: { look: Look; className?: string }) {
  const { icon: Icon, tone } = LOOK[look];
  return <Icon aria-hidden="true" strokeWidth={2.25} className={`shrink-0 ${tone} ${className}`} />;
}

/**
 * A task's id in a list entry's first line: when the line is short of room, the project's name is cut with an ellipsis and the
 * task's number stays whole ("ui-improv…#326"), the whole id in the title. Read out once, as one word ("ui-improvement#326"),
 * from a visually hidden copy: the two parts drawn are hidden from screen readers, which would read them apart.
 */
function TaskId({ project, id }: { project: string; id: number }) {
  return (
    <span className="task-id flex min-w-0" title={`${project}#${id}`}>
      <span className="sr-only">
        {project}#{id}
      </span>
      <span aria-hidden="true" className="truncate">
        {project}
      </span>
      <span aria-hidden="true" className="shrink-0">
        #{id}
      </span>
    </span>
  );
}

/** What an entry carries, as chips: its decisions, its docs by title (newest first), its pull requests, its files. */
function Carries({ w }: { w: WaitingSummary }) {
  const ask = w.label === null ? null : w;
  return (
    <>
      {ask !== null && ask.decisions.length > 0 && (
        <span className="chip chip-plain">
          <ListChecks aria-hidden="true" className="size-3" />
          {ask.decisions.length} {ask.decisions.length === 1 ? "decision" : "decisions"}
        </span>
      )}
      {newestFirst(w.docs).map((d) => (
        <span key={d.id} className="chip chip-plain">
          <FileText aria-hidden="true" className="size-3" />
          {d.title}
        </span>
      ))}
      {ask?.pullRequests.map((pr) => (
        <span key={pr.url} className="chip chip-plain">
          <GitPullRequest aria-hidden="true" className="size-3" />#{pr.number}
        </span>
      ))}
      {ask !== null && ask.attachments.length > 0 && (
        <span className="chip chip-plain">
          <Paperclip aria-hidden="true" className="size-3" />
          {ask.attachments.length}
        </span>
      )}
    </>
  );
}

/** The kinds the queue narrows to, with their names on the screen; `today` is the word of the accessible name, kept. */
const KINDS: readonly { kind: Exclude<AskKind, "waiting">; name: string; today: string; none: string }[] = [
  { kind: "question", name: "Questions", today: "Question", none: "No question is waiting for you." },
  { kind: "plan", name: "Plans", today: "Plan", none: "No plan is waiting for you." },
  { kind: "handback", name: "Hand-backs", today: "Handback", none: "No handback is waiting for you." },
];

/** Changes some keys of the address and keeps the others (`doc` included). */
type SetAddress = (changes: Record<string, string | null>, how: { replace: boolean }) => void;

/**
 * The Attention screen, at `/attention`: a two-pane inbox, the asks and paused tasks waiting at the left, the one picked at the right
 * with its message box at the pane's foot. Kept current by the event stream like every other screen.
 * The kind shown is kept in the address (`?kind=plan`; none, or one that is not a kind, shows all), and so is the entry picked
 * (`?ask=<label>` or `?ask=paused-<task>`), and the doc read in the pane with it (`?read=<doc>`).
 */
export function AttentionView() {
  const asks = useQuery(asksQuery);
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const kind = KINDS.find((k) => k.kind === params.get("kind"))?.kind;
  const set: SetAddress = (changes, how) =>
    setParams((current) => {
      const to = new URLSearchParams(current);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null) to.delete(k);
        else to.set(k, v);
      }
      return to;
    }, how);
  const all = asks.data ?? [];
  const shown = kind === undefined ? all : all.filter((w) => w.label !== null && w.kind === kind);
  // Nothing left to pick: the address names none, so that it is never stale.
  const stale = asks.data !== undefined && shown.length === 0 && params.has("ask");
  useEffect(() => {
    if (stale) set({ ask: null }, { replace: true });
  });
  return (
    <section>
      {/* A kind is a history entry, as before; it clears the pick and the doc read. */}
      <Header asks={all} kind={kind} onKind={(k) => set({ kind: k ?? null, ask: null, read: null }, { replace: false })} />
      {asks.data === undefined ? (
        asks.error === null ? (
          <p className="text-sm text-ink-muted">Loading…</p>
        ) : (
          <p role="alert" className="rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">
            Could not read the queue: {asks.error.message}
          </p>
        )
      ) : all.length === 0 ? (
        <Empty text="Nothing is waiting for you." />
      ) : shown.length === 0 ? (
        <Empty text={KINDS.find((k) => k.kind === kind)!.none} />
      ) : (
        <Inbox asks={shown} now={now} wanted={params.get("ask")} read={params.get("read")} set={set} />
      )}
      {/* Every waiting entry's docs, whatever the kind shown: a doc in the address opens over the queue. */}
      <DocViewer docs={all.flatMap((w) => w.docs)} />
    </section>
  );
}

/** The title, the line of counts, and the choice of kind as segments, each with its count. */
function Header({ asks, kind, onKind }: { asks: readonly WaitingSummary[]; kind: AskKind | undefined; onKind: (kind: AskKind | undefined) => void }) {
  const count = (l: Look) => asks.filter((w) => lookOf(w) === l).length;
  const parts = (["question", "plan", "handback"] as const)
    .filter((l) => count(l) > 0)
    .map((l) => `${count(l)} ${count(l) === 1 ? LOOK[l].name.toLowerCase() : LOOK[l].plural}`);
  if (count("paused") > 0) parts.push(`${count("paused")} paused`);
  return (
    <div className="mb-5 flex flex-wrap items-end gap-4">
      {/* The title and its count line take the width they need: when the filter does not fit beside them, it goes to a row of its own. */}
      <div className="min-w-0 grow">
        <h1 className="text-2xl font-semibold tracking-tight text-ink-strong">Attention</h1>
        <p data-field="counts" className="mt-0.5 text-sm text-ink-muted">
          {asks.length === 0 ? (
            "Asks, plans and hand-backs from every project"
          ) : (
            <>
              {asks.length} waiting for you:{" "}
              {/* each part kept whole on its row: "1 hand-back" never broken at its hyphen */}
              {parts.map((part, i) => (
                <span key={part} className="whitespace-nowrap">
                  {part}
                  {i < parts.length - 1 && ","}
                </span>
              )).flatMap((el, i) => (i === 0 ? [el] : [" ", el]))}
            </>
          )}
        </p>
      </div>
      {asks.length > 0 && (
        <div role="group" aria-label="Kind of ask" className="segmented">
          <button
            type="button"
            className="segment"
            data-kind="all"
            aria-pressed={kind === undefined}
            aria-label={`All (${asks.length})`}
            onClick={() => onKind(undefined)}
          >
            All<span className="count-pill">{asks.length}</span>
          </button>
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="segment"
              data-kind={k.kind}
              aria-pressed={kind === k.kind}
              aria-label={`${k.today} (${count(k.kind)})`}
              onClick={() => onKind(k.kind)}
            >
              <KindIcon look={k.kind} className="size-3.5" />
              {k.name}
              <span className="count-pill">{count(k.kind)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** An empty queue, or an empty kind: a dashed box, the sentence it always said, and where to go. */
function Empty({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-(--radius-card) border border-dashed border-line-strong px-6 py-14 text-center">
      <Check aria-hidden="true" className="size-6 text-ok" />
      <p className="text-sm font-medium text-ink-strong">{text}</p>
      <p className="text-sm text-ink-muted">
        When an agent asks, plans or hands back, it shows here.{" "}
        <Link to="/" className="text-link underline">
          Open the board
        </Link>
      </p>
    </div>
  );
}

/**
 * The list at the left and the picked entry at the right.
 * - The pick is `?ask=`, pinned: with none, the first entry is written into the address; an ask arriving later does not take the pane.
 *   A pick replaces the history entry. When the picked entry leaves, the one now at its place (else the last) is picked and the address replaced.
 * - Every entry's box stays mounted, the picked one's shown and the others `hidden`: what is typed, chosen or attached under
 *   one ask stays while another is read.
 * - Focus: a pick keeps it where it is; Previous or Next becoming disabled under it gives it to the other; the picked entry leaving
 *   while the focus was in it (so on the page's body) gives it to the new entry's title.
 */
function Inbox({
  asks,
  now,
  wanted,
  read,
  set,
}: {
  asks: readonly WaitingSummary[];
  now: number;
  wanted: string | null;
  /** `?read=`, or null: a doc of the picked entry's task read in the pane in place of the ask. */
  read: string | null;
  set: SetAddress;
}) {
  // Where the picked entry was at the last render, for when it leaves: state, never read from a ref while rendering.
  const [place, setPlace] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  // The keys the list showed at the last render, read and written in effects only: an entry picked that leaves while shown
  // gives its focus to the next one's title, a pick in the address that was never shown (a reload) does not.
  const shownKeys = useRef<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLOListElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const prev = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const askSegment = useRef<HTMLButtonElement>(null);
  // Whether the focus last went to the segments or to the doc read (written by the pane's focus events, read in the effect).
  const readFocus = useRef(false);
  const docRow = useRef<HTMLDivElement>(null);
  // Which side of the segments' row has more to scroll to: a fade says so on that side.
  const [more, setMore] = useState({ before: false, after: false });
  const found = asks.findIndex((w) => keyOf(w) === wanted);
  const gone = wanted !== null && found === -1;
  const index = found !== -1 ? found : Math.min(wanted === null ? 0 : place, asks.length - 1);
  const w = asks[index]!;
  const key = keyOf(w);
  const docs = newestFirst(w.docs);
  const reading = docs.find((d) => String(d.id) === read);
  const pick = (to: WaitingSummary | undefined) => {
    if (to !== undefined) set({ ask: keyOf(to), read: null }, { replace: true });
  };

  useEffect(() => {
    if (index !== place) setPlace(index);
    // Pinned, or an `?ask=` gone replaced with the entry now at its place.
    const stale = read !== null && !w.docs.some((d) => String(d.id) === read);
    // One change of the address, never two: each `set` starts from the address of this render.
    if (wanted !== key || stale || (gone && read !== null)) {
      set({ ask: key, ...((gone || stale) && { read: null }) }, { replace: true });
    }
    // A doc named in `?read=` that is not one of this task's (removed meanwhile, or never there): the ask shows, and the address
    // never names it. The focus, if it was on that doc's segment (so on the page's body now), goes to the Ask segment.
    if (stale && readFocus.current && (document.activeElement === null || document.activeElement === document.body)) askSegment.current?.focus();
    const left = gone && shownKeys.current.has(wanted);
    shownKeys.current = new Set(asks.map(keyOf));
    if (left && (document.activeElement === null || document.activeElement === document.body)) heading.current?.focus();
    // An arrow disabled under the focus (the first or the last entry reached) gives it to the other.
    if (document.activeElement === prev.current && index === 0) next.current?.focus();
    if (document.activeElement === next.current && index === asks.length - 1) prev.current?.focus();
  });
  // On a change of pick or of doc read (its key, not the entry's object, which every read of the queue renews): the text back to its top,
  // the list scrolled only as far as needed to show the picked entry, and nothing else: `scrollIntoView` would scroll the window too.
  useEffect(() => {
    text.current?.scrollTo?.({ top: 0 });
    const ol = list.current;
    const picked = ol?.querySelector<HTMLElement>("[aria-current]");
    if (ol && picked) {
      const outer = ol.getBoundingClientRect();
      const inner = picked.getBoundingClientRect();
      if (inner.top < outer.top) ol.scrollTop -= outer.top - inner.top;
      else if (inner.bottom > outer.bottom) ol.scrollTop += Math.min(inner.bottom - outer.bottom, inner.top - outer.top);
    }
  }, [key, reading?.id]);
  // The segment pressed is brought wholly into the row, clear of the fades, whenever it changes or the docs are reordered (a load, a
  // reload, Back, a refetch), and when the row is resized, unless the row was scrolled by hand since; a segment that takes the keyboard
  // focus is brought in the same way. By the row's own scroll alone: `scrollIntoView` would scroll the window and the panes too.
  const order = docs.map((d) => d.id).join(",");
  useEffect(() => {
    const row = docRow.current;
    if (row === null) return;
    // The hand: a wheel or a touch on the row (a scroll event alone cannot say who made it).
    let byHand = false;
    const hand = () => {
      byHand = true;
    };
    const reveal = (el: HTMLElement) => {
      const fade = parseFloat(getComputedStyle(row).fontSize) * FADE_REM;
      const left = el.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
      let to = row.scrollLeft;
      if (left - fade < to) to = left - fade;
      else if (left + el.offsetWidth + fade > to + row.clientWidth) to = left + el.offsetWidth + fade - row.clientWidth;
      to = Math.max(0, Math.min(to, row.scrollWidth - row.clientWidth));
      if (Math.abs(to - row.scrollLeft) > 0.5) {
        row.scrollLeft = to;
      }
    };
    const measure = () => setMore({ before: row.scrollLeft > 1, after: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 });
    const pressed = () => row.querySelector<HTMLElement>("[aria-pressed=true]");
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(".segment")) reveal(e.target);
    };
    const onResize = () => {
      const p = pressed();
      if (!byHand && p !== null) reveal(p);
      measure();
    };
    const p = pressed();
    if (p !== null) reveal(p);
    measure();
    row.addEventListener("scroll", measure, { passive: true });
    row.addEventListener("wheel", hand, { passive: true });
    row.addEventListener("touchstart", hand, { passive: true });
    row.addEventListener("focusin", onFocus);
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
    resize?.observe(row);
    return () => {
      row.removeEventListener("scroll", measure);
      row.removeEventListener("wheel", hand);
      row.removeEventListener("touchstart", hand);
      row.removeEventListener("focusin", onFocus);
      resize?.disconnect();
    };
  }, [key, reading?.id, order]);


  const look = lookOf(w);
  return (
    <div className="card relative grid grid-cols-1 overflow-hidden lg:h-[calc(100vh-10.5rem)] lg:min-h-[36rem] lg:grid-cols-[18rem_minmax(0,1fr)] xl:grid-cols-[23rem_minmax(0,1fr)]">
      <ol
        ref={list}
        aria-label="Asks waiting for you"
        className="max-h-72 overflow-y-auto overscroll-contain border-b border-line bg-lane lg:max-h-none lg:border-r lg:border-b-0"
      >
        {asks.map((item) => {
          const l = lookOf(item);
          const on = item === w;
          return (
            <li key={keyOf(item)} {...(item.label === null ? { "data-paused": item.taskId } : { "data-ask": item.label })} className="border-b border-line">
              <button
                type="button"
                aria-current={on || undefined}
                onClick={() => pick(item)}
                className={`block w-full px-4 py-3 text-left focus-visible:-outline-offset-2 ${
                  on ? "bg-surface shadow-[inset_3px_0_0_var(--color-accent)]" : "hover:bg-sunken/60"
                }`}
              >
                {/* One line, whatever the list's width: the kind, the priority and the age keep their width and never break; the
                    id alone gives way, its project's name cut with an ellipsis and the task's number kept whole, its whole text in
                    its title. */}
                <span data-field="first-line" className="flex items-center gap-2 text-xs whitespace-nowrap text-ink-muted [&>[data-field=priority]]:shrink-0">
                  <KindIcon look={l} className="size-3.5" />
                  {/* a paused entry has no kind: no `ask-kind` field */}
                  <span {...(item.label !== null && { "data-field": "ask-kind", title: KIND_TITLE[item.kind] })} className="shrink-0 font-medium text-ink">
                    {LOOK[l].name}
                  </span>
                  <TaskId project={item.project} id={item.taskId} />
                  {item.priority !== DEFAULT_PRIORITY && <PriorityMark priority={item.priority} />}
                  <span className="flex-1" />
                  <time
                    className="shrink-0 whitespace-nowrap tabular-nums"
                    dateTime={item.createdAt}
                    title={new Date(item.createdAt).toLocaleString()}
                  >
                    {age(item.createdAt, now)}
                  </time>
                </span>
                <span data-field="title" className="mt-1 block truncate text-sm font-semibold text-ink-strong">
                  {item.title}
                </span>
                <span className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-ink-muted">{plain(textOf(item))}</span>
                <span className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
                  <Carries w={item} />
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <section
        aria-label={w.label === null ? `Paused task ${w.project}#${w.taskId}` : `Ask ${w.label} of ${w.project}#${w.taskId}`}
        data-pane
        onFocus={(e) => {
          readFocus.current = (e.target as HTMLElement).closest("[data-field=docs], [data-reading]") !== null;
        }}
        {...(w.label === null ? { "data-open-paused": w.taskId } : { "data-open-ask": w.label })}
        className="flex min-h-0 min-w-0 flex-col"
      >
        <header className="shrink-0 border-b border-line px-6 pt-4 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <Link to={`/tasks/${w.taskId}`} className="task-id text-[13px] text-link hover:underline">
              {w.project}#{w.taskId}
            </Link>
            <ChevronRight aria-hidden="true" className="size-3.5 text-ink-faint" />
            <span className="text-[13px] text-ink-muted">{w.label === null ? "paused" : `ask ${w.label}`}</span>
            <span className="flex-1" />
            <span data-field="place" className="text-xs tabular-nums text-ink-muted">
              {index + 1} of {asks.length}
            </span>
            <button
              ref={prev}
              type="button"
              className="btn btn-quiet h-7 w-7 p-0"
              aria-label="Previous ask"
              title="Previous ask"
              disabled={index === 0}
              onClick={() => pick(asks[index - 1])}
            >
              <ChevronLeft aria-hidden="true" className="size-4" />
            </button>
            <button
              ref={next}
              type="button"
              className="btn btn-quiet h-7 w-7 p-0"
              aria-label="Next ask"
              title="Next ask"
              disabled={index === asks.length - 1}
              onClick={() => pick(asks[index + 1])}
            >
              <ChevronRight aria-hidden="true" className="size-4" />
            </button>
            <Link to={`/tasks/${w.taskId}`} className="btn h-7 px-2.5 text-[13px]">
              Open task
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </Link>
          </div>
          <h2 ref={heading} tabIndex={-1} className="mt-1.5 text-lg font-semibold tracking-tight break-words text-ink-strong focus:outline-none">
            {w.title}
          </h2>
          {/* One row: the kind, the priority and the age, then the docs row at its end, wrapping under them when it does not fit. */}
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-2">
            <p className="flex flex-wrap items-center gap-2.5 text-[13px] text-ink-muted">
              <span className="inline-flex items-center gap-1 font-medium text-ink" {...(w.label !== null && { title: KIND_TITLE[w.kind] })}>
                <KindIcon look={look} className="size-3.5" />
                {LOOK[look].name}
              </span>
              {w.priority !== DEFAULT_PRIORITY && <PriorityMark priority={w.priority} />}
              <time dateTime={w.createdAt} title={new Date(w.createdAt).toLocaleString()}>
                {w.label === null ? "paused" : "asked"} {age(w.createdAt, now)} ago
              </time>
            </p>
            {docs.length > 0 && (
              <div role="group" aria-label="Read" data-field="docs" className="segmented ml-auto max-w-full min-w-0">
                {/* The row scrolls sideways when the docs do not fit, with no bar: a fade at the edge that has more says so (a mask on the
                    scrolling row alone, so the frame stays whole). */}
                <div
                  ref={docRow}
                  data-field="docs-row"
                  className="-mx-1 -my-1 flex min-w-0 gap-[2px] overflow-x-auto px-1 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  style={{
                    // The mask's alpha only (opaque black keeps, transparent fades): no colour is drawn.
                    maskImage: `linear-gradient(to right, ${more.before ? `transparent, #000 ${FADE_REM}rem` : "#000, #000"}, ${more.after ? `#000 calc(100% - ${FADE_REM}rem), transparent` : "#000, #000"})`,
                  }}
                >
                  <button
                    ref={askSegment}
                    type="button"
                    className="segment shrink-0"
                    aria-pressed={reading === undefined}
                    onClick={() => set({ read: null }, { replace: true })}
                  >
                    <MessageCircleQuestion aria-hidden="true" className="size-3.5" />
                    {w.label === null ? "Paused" : "Ask"}
                  </button>
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className="segment shrink-0"
                      data-doc={d.id}
                      title={d.title}
                      aria-pressed={reading?.id === d.id}
                      onClick={() => set({ read: String(d.id) }, { replace: true })}
                    >
                      <FileText aria-hidden="true" className="size-3.5" />
                      <span className="max-w-48 truncate">{d.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </header>

        <div ref={text} className="max-h-[50vh] overflow-y-auto overscroll-contain px-6 py-4 lg:max-h-none lg:min-h-32 lg:flex-1">
          {reading === undefined ? (
            <div className="flex flex-col gap-4">
              <div data-message={w.label === null ? "paused" : "question"}>
                <Dismissal reason={w.dismissal} />
                {w.label !== null && <Recommendation lead={w.passedBy} text={w.recommendation} />}
                <Markdown text={textOf(w)} />
                {w.label !== null && <Attachments attachments={w.attachments} />}
              </div>
              <PullRequests w={w} />
            </div>
          ) : (
            <article data-reading={reading.id}>
              <p className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                <span>
                  <span data-field="written-by">{writer(reading.writtenBy)}</span>,{" "}
                  <time dateTime={reading.updatedAt} title={new Date(reading.updatedAt).toLocaleString()}>
                    {age(reading.updatedAt, now)} ago
                  </time>
                </span>
                <DocLink doc={reading} className="btn btn-quiet ml-auto h-7 px-2 text-xs">
                  <Maximize2 aria-hidden="true" className="size-3.5" />
                  Open in the viewer
                </DocLink>
              </p>
              <Markdown text={reading.body} />
            </article>
          )}
        </div>

        {/* Every entry's box stays mounted: what is typed, chosen or attached under one ask stays while others are read. */}
        {/* At 1024 px and wider: at most 65% of the pane, 40% when the ask has decisions (they would otherwise fill the box and leave
            the ask a few lines), and less when the header and the text's least 8 rem leave less (the card at its least, a low
            window). The box then scrolls, its row of buttons pinned at its bottom (`pinActions`), so that the answer stays in view.
            `relative`: the box's hidden file input (`sr-only`, absolutely placed) is held inside this scroll, not the page's, which
            would otherwise grow by what the box scrolls out of view. */}
        <div
          data-field="box-frame"
          className={`relative shrink-0 border-t border-line bg-lane ${
            w.label !== null && w.decisions.length > 0 ? "lg:max-h-[40%]" : "lg:max-h-[65%]"
          } lg:min-h-0 lg:shrink lg:overflow-y-auto lg:overscroll-contain`}
        >
          {asks.map((item) => (
            <div key={keyOf(item)} data-box data-box-of={keyOf(item)} hidden={item !== w} className="px-6 py-3">
              <MessageBox
                task={{ id: item.taskId, project: item.project }}
                situation={item.label === null ? "paused" : "question"}
                question={item.label === null ? undefined : item}
                where="above"
                pinActions
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/**
 * On a hand-back only, each open pull request that can be approved, as a row with the Task page's approval toggle, approving it
 * at the head commit the daemon last saw (ADR 0009). Once every one is approved the task waits to merge and leaves the queue.
 * The refusal shows under the rows. Nothing when none can be approved.
 */
function PullRequests({ w }: { w: WaitingSummary }) {
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: (pr: number) => approvePullRequest(w.taskId, pr),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  if (w.label === null || w.kind !== "handback") return null;
  const approvable = w.pullRequests.filter((pr) => pr.state === "open" && pr.approvedHead === null && pr.head !== null);
  if (approvable.length === 0) return null;
  return (
    <div data-field="approvals" className="flex flex-col gap-2">
      {approvable.map((pr) => {
        const name = pullRequestLabel(pr.url);
        const head = pr.head!;
        return (
          <div key={pr.url} data-pr={pr.number} className="flex items-center gap-2.5 rounded-(--radius-control) border border-line bg-surface px-3 py-2">
            <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-ok" />
            <div className="min-w-0 flex-1">
              <a className="text-sm font-medium break-all text-link hover:underline" title={pr.url} href={pr.url} target="_blank" rel="noopener noreferrer">
                {name}
              </a>
              <p className="text-xs text-ink-muted">
                Open, head <span className="tabular-nums">{head.slice(0, 7)}</span>
              </p>
            </div>
            <button
              type="button"
              className="approve-toggle"
              disabled={action.isPending}
              aria-label={`Approve ${name} at ${head.slice(0, 7)}`}
              title={`Approve commit ${head}: it may then merge without waiting for you`}
              onClick={() => action.mutate(pr.number)}
            >
              <Circle aria-hidden="true" className="size-4" />
              Approve
            </button>
          </div>
        );
      })}
      {action.error !== null && (
        <p role="alert" className="text-sm text-danger-ink">
          {action.error.message}
        </p>
      )}
    </div>
  );
}
