import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  dropTask,
  projectsQuery,
  tasksQuery,
  typesQuery,
  type BoardLane,
  type TaskCard,
  type TaskState,
  type TaskTypeSummary,
} from "./api.js";
import { HeldLine } from "./Dependencies.js";
import { CloseBar, DropNotice, laneMark, useBoardDrag, type Drag } from "./BoardDrag.js";
import { HoldBanner } from "./Hold.js";
import { NewTaskDialog } from "./NewTaskForm.js";
import { DropConfirm } from "./DropConfirm.js";
import { StateIcon, type ColumnState } from "./stateColour.js";
import { Check, MoreHorizontal, Plus } from "lucide-react";
import { TaskActions, useDismiss } from "./TaskActions.js";
import { PermissionsMark } from "./PermissionsMark.js";
import { PRIORITY_CHOICES, PRIORITY_MARK, PriorityMark } from "./PriorityMark.js";
import { TriageBadge } from "./TriageBadge.js";
import { iconOf, TypeBadge } from "./TypeBadge.js";
import { PRIORITIES, priorityRank, type Priority } from "../../src/core/priority.js";

// `merging` and `withLead` are conditions drawn as lanes, not states: the tasks that wait to merge, which the API
// marks `approved` (ADR 0009, decision 2, as reversed), and the tasks whose ask is with their lead (`withLead`, ADR 0010,
// decision 13). `withLead` is drawn only when it has a card.
type Column = { state: ColumnState; title: string };
/**
 * Needs you: what waits for the developer, each state a region of its own, and the developer's own tasks an agent's
 * task waits for (`waited`, m6 of ADR 0018), drawn only when it has a card.
 */
const NEED_COLUMNS: Column[] = [
  { state: "attention", title: "Attention" },
  { state: "failed", title: "Failed" },
  { state: "waited", title: "Agents wait for you" },
];
type NeedState = "attention" | "failed" | "waited";
/** In flight: the lanes of the work under way. */
const FLOW_COLUMNS: Column[] = [
  { state: "backlog", title: "Backlog" },
  { state: "ready", title: "Ready" },
  { state: "doing", title: "Doing" },
  { state: "withLead", title: "With lead" },
  { state: "merging", title: "Merging" },
];
const CLOSED_COLUMNS: Column[] = [
  { state: "done", title: "Done" },
  { state: "dropped", title: "Dropped" },
];

/** How long ago `iso` was, in the largest whole unit: "now", "5 min", "3 h", "2 d". */
export function age(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (60 * 24))} d`;
}

/** The current time, read again every `ms`, so the ages shown keep moving. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** The window, the ⋯ and the popover's natural height, in pixels, as `popoverPlace` reads them; `barBottom` is where the pinned bar ends. */
export type PopoverRoom = { windowWidth: number; windowHeight: number; barBottom: number; buttonTop: number; buttonBottom: number; buttonRight: number; height: number };

/**
 * Where a card's popover goes, fixed beside its ⋯ (so that the In flight lanes' scrolling box never clips it): below it when it fits
 * there, else above it when it fits between the pinned bar and the ⋯, else on the side with more room, scrolling inside itself.
 */
export function popoverPlace(room: PopoverRoom): CSSProperties {
  const gap = 4;
  const margin = 8;
  const right = Math.max(margin, room.windowWidth - room.buttonRight);
  const below = room.windowHeight - room.buttonBottom - gap - margin;
  const above = room.buttonTop - room.barBottom - gap - margin;
  if (room.height <= below) return { right, top: room.buttonBottom + gap };
  if (room.height <= above) return { right, bottom: room.windowHeight - room.buttonTop + gap };
  const scrolling = { right, overflowY: "auto" } as const;
  return above > below
    ? { ...scrolling, bottom: room.windowHeight - room.buttonTop + gap, maxHeight: above }
    : { ...scrolling, top: room.buttonBottom + gap, maxHeight: below };
}

function usePopoverPlace(open: boolean, trigger: RefObject<HTMLElement | null>, popover: RefObject<HTMLElement | null>, close: () => void): CSSProperties | undefined {
  const [place, setPlace] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    // Every opening is placed from scratch.
    if (!open) {
      setPlace(undefined);
      return;
    }
    const element = popover.current;
    const read = () => {
      const button = trigger.current?.getBoundingClientRect();
      if (button === undefined || element === null) return;
      // The natural height: without the limit a previous placement set.
      const limit = element.style.maxHeight;
      const scrolled = element.scrollTop;
      element.style.maxHeight = "none";
      const height = element.offsetHeight;
      element.style.maxHeight = limit;
      element.scrollTop = scrolled;
      const bar = document.querySelector("[data-board-bar]")?.getBoundingClientRect().bottom ?? 0;
      const next = popoverPlace({
        windowWidth: window.innerWidth,
        windowHeight: window.innerHeight,
        barBottom: Math.max(0, bar),
        buttonTop: button.top,
        buttonBottom: button.bottom,
        buttonRight: button.right,
        height,
      });
      setPlace((now) => (now !== undefined && JSON.stringify(now) === JSON.stringify(next) ? now : next));
    };
    read();
    // A form that replaces the menu changes its height: it is placed again by the same rule.
    const watching = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(read);
    if (element !== null) watching?.observe(element);
    // A popover that followed its card would slide over the pinned bar, and stay open when the card left the view.
    // A scroll inside the popover (a long model name typed into its field) is not the page's: it keeps it open.
    const scrolled = (e: Event) => !(e.target instanceof Node && element?.contains(e.target)) && close();
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      watching?.disconnect();
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [open, trigger, popover, close]);
  return open ? place : undefined;
}

/** What both card anatomies share: the ⋯ and the popover it opens, headed by the task's name and holding its actions. */
function useCardMenu(task: TaskCard) {
  // The popover closes on Escape (the keyboard goes back to the ⋯) or a click elsewhere.
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  useDismiss(open, close, root);
  const place = usePopoverPlace(open, trigger, popover, close);
  const name = `${task.project}#${task.id}`;
  // Above the card's stretched link; raised while open (above the other cards' ⋯, below the pinned bar's z-20) so that they do not paint over the popover.
  const button = (
    <div
      ref={root}
      data-no-drag
      className={`relative -mr-1 -mt-0.5 shrink-0 ${open ? "z-[15]" : "z-10"}`}
      onKeyDown={(e) => e.key === "Escape" && open && trigger.current?.focus()}
      // Tab out of the popover (or of its ⋯) closes it; a click outside is `useDismiss`'s, and leaves no related target.
      onBlur={(e) => e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget) && close()}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={`Menu of ${name}`}
        aria-expanded={open}
        className={`menu-btn grid size-6 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-sunken hover:text-ink-strong ${open ? "bg-sunken text-ink-strong" : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>
      {open && (
        <div ref={popover} data-menu style={place} className="popover fixed z-30 w-64 p-1.5 text-left">
          <p className="px-2 pb-1.5 pt-1 text-xs text-ink-muted">Actions for {name}</p>
          <TaskActions task={task} onDone={close} />
        </div>
      )}
    </div>
  );
  return { name, button };
}

/** The card's title: a link whose box is stretched over the whole card, so a click anywhere opens the task. */
function CardTitle({ task, className }: { task: TaskCard; className: string }) {
  // The board's own choices (project, closed) ride along in the task's address, so the way back keeps them.
  const { search } = useLocation();
  return (
    <p className={`min-w-0 flex-1 break-words font-semibold leading-snug text-ink-strong ${className}`}>
      <Link to={{ pathname: `/tasks/${task.id}`, search }} draggable={false} className="after:absolute after:inset-0 hover:underline">
        {task.title}
      </Link>
    </p>
  );
}

/** The lines under a card's title: what it depends on, its lead or slices, its approval and place in the merge queue. */
function CardLines({ task }: { task: TaskCard }) {
  return (
    <>
      <HeldLine heldBy={task.heldBy} />
      <WaitedLine task={task} />
      <LeadLines task={task} />
      {/* An approval still recorded puts the pull request in its merge queue, whatever the task's state: */}
      {/* a task whose agent resolves conflicts, in Doing, is approved too. */}
      {(task.approved || task.mergeQueue !== null) && (
        <p className="mt-1 text-xs font-medium text-ok-ink">
          <span
            data-field="approved"
            title={task.approved ? "Its pull request is approved: it waits to merge, not for you" : "Its pull request is approved"}
          >
            ✓ Approved
          </span>
          {task.mergeQueue !== null && " · "}
          {task.mergeQueue !== null && (
            <span data-field="queue" title="Its place in the merge queue of its repository and base branch, oldest approval first">
              {task.mergeQueue}
            </span>
          )}
        </p>
      )}
    </>
  );
}

/** What a human task's card says of the agents' tasks that wait for it: "waited for by demo#2, demo#5". */
function WaitedLine({ task }: { task: TaskCard }) {
  if (task.waitedForBy.length === 0) return null;
  return (
    <p data-field="waited-for-by" className="mt-1 text-xs font-medium text-human-ink" title="An agent's task waits for this one: it starts once this is Done">
      waited for by{" "}
      {task.waitedForBy.map((t, i) => (
        <span key={t.id}>
          {i > 0 && ", "}
          <CardLink task={t} />
        </span>
      ))}
    </p>
  );
}

/**
 * A card's marks: priority (not Medium), type, triage, full permissions, folder, model. A human task's type is drawn on the
 * human colour, so the card reads as the developer's at a glance, and it has no permissions or model: no agent works it.
 */
function CardMarks({ task, types, className }: { task: TaskCard; types?: TaskTypeSummary[]; className: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-1.5 ${className}`}>
      {task.priority !== "medium" && <PriorityMark priority={task.priority} />}
      {task.developer ? (
        <span data-field="human" className="chip chip-human" title="Your own task: you work it, no agent starts it">
          <TypeBadge type={task.type} icon={iconOf(types, task.type)} tone="" />
        </span>
      ) : (
        <TypeBadge type={task.type} icon={iconOf(types, task.type)} className="text-xs" />
      )}
      <TriageBadge filedBy={task.filedBy} seen={task.seen} className="" />
      {!task.developer && <PermissionsMark permissions={task.permissions} className="" />}
      {task.folder !== null && (
        <span data-field="folder" className="chip">
          {task.folder}
        </span>
      )}
      {!task.developer && task.modelUsed !== null && (
        <span data-field="model" className="chip chip-plain">
          {task.modelUsed}
        </span>
      )}
    </div>
  );
}

/** How long the task has been in its state, the full date on hover. */
function Age({ task, now }: { task: TaskCard; now: number }) {
  return (
    <time className="tabular-nums" dateTime={task.stateSince} title={new Date(task.stateSince).toLocaleString()}>
      {age(task.stateSince, now)}
    </time>
  );
}

/** A card of In flight and Closed: title and ⋯, the lines, the marks, then a footer with the state's icon, the id and the age. */
function Card({ task, column, now, types, drag }: { task: TaskCard; column: ColumnState; now: number; types?: TaskTypeSummary[]; drag?: CardDrag }) {
  const menu = useCardMenu(task);
  return (
    <li
      data-task={task.id}
      data-developer={task.developer || undefined}
      className={`task-card group relative ${task.developer ? "task-card-human" : ""} ${drag?.source === task.id ? "drag-source" : ""}`}
      onPointerDown={drag?.onCard(task, column)}
    >
      <div className="flex items-start gap-2">
        <CardTitle task={task} className="text-sm" />
        {menu.button}
      </div>
      <CardLines task={task} />
      <CardMarks task={task} types={types} className="mt-2" />
      <div className="mt-2.5 flex items-center gap-1.5 border-t border-line pt-2 text-xs text-ink-muted">
        <StateIcon state={column} className="size-3.5" />
        <span className="task-id">{menu.name}</span>
        <span className="ml-auto">
          <Age task={task} now={now} />
        </span>
      </div>
    </li>
  );
}

/** How long a Needs you card has waited, named by what it waits in. */
const NEED_SINCE: Record<NeedState, (task: TaskCard) => string> = {
  attention: () => "Attention",
  failed: () => "Failed",
  waited: (task) => (task.state === "doing" ? "Doing" : "Ready"),
};

/** A card of Needs you: the state's icon, the title with the id and how long it has waited, the lines and marks; ⋯ at the right. */
function NeedCard({ task, column, now, types, drag }: { task: TaskCard; column: NeedState; now: number; types?: TaskTypeSummary[]; drag?: CardDrag }) {
  const menu = useCardMenu(task);
  return (
    <li
      data-task={task.id}
      data-developer={task.developer || undefined}
      className={`need-card group relative need-${column} ${drag?.source === task.id ? "drag-source" : ""}`}
      onPointerDown={drag?.onCard(task, column)}
    >
      <div className="flex items-start gap-3">
        <StateIcon state={column} className="mt-0.5 size-[1.125rem]" />
        <div className="min-w-0 flex-1">
          <CardTitle task={task} className="text-[15px]" />
          <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-ink-muted">
            <span className="task-id">{menu.name}</span>
            <span>
              {NEED_SINCE[column](task)} for <Age task={task} now={now} />
            </span>
          </p>
          <CardLines task={task} />
          <CardMarks task={task} types={types} className="mt-2.5" />
        </div>
        {menu.button}
      </div>
    </li>
  );
}

/** What a card needs of the Board's drag: the task picked up (its place marked), and its press. */
type CardDrag = { source: number | undefined; onCard: (task: TaskCard, from: BoardLane) => (e: ReactPointerEvent<HTMLElement>) => void };

/** A link to another task from inside a card, above the card's stretched link so that it is the one clicked. */
function CardLink({ task }: { task: { id: number; project: string } }) {
  return (
    <Link to={`/tasks/${task.id}`} data-no-drag draggable={false} className="relative z-10 task-id underline">
      {task.project}#{task.id}
    </Link>
  );
}

/** What a card says of led work (ADR 0010): a slice's lead, or that its ask is with it; a lead's count of Done slices. */
function LeadLines({ task }: { task: TaskCard }) {
  return (
    <>
      {task.withLead !== null ? (
        <p data-field="with-lead" className="mt-1 text-xs font-medium text-lead" title="Its ask is with its lead, not with you">
          with its lead <CardLink task={task.withLead} />
        </p>
      ) : (
        task.lead !== null && (
          <p data-field="lead" className="mt-1 text-xs text-ink-muted">
            slice of <CardLink task={task.lead} />
          </p>
        )
      )}
      {task.slicesDone !== null && (
        <p data-field="leading" className="mt-1 text-xs font-medium text-lead">
          leading: {task.slicesDone.done} of {task.slicesDone.total} slices done
        </p>
      )}
    </>
  );
}

/**
 * The cards of a column: Merging holds the tasks that wait to merge, nearest the merge first; With lead the tasks whose
 * ask is with their lead; Doing also the leads that wait for their slices, since they ask nothing of the developer;
 * Agents wait for you the human tasks an agent's task waits for (the daemon says which), out of their lanes; a
 * state's column holds the others of that state.
 */
function cardsOf(tasks: TaskCard[], column: Column["state"]): TaskCard[] {
  if (column === "waited") return inPriorityOrder(tasks.filter((t) => t.waitedForBy.length > 0));
  if (column === "merging") {
    return tasks.filter((t) => t.approved).sort((a, b) => (a.mergePlace ?? Infinity) - (b.mergePlace ?? Infinity) || a.id - b.id);
  }
  return inPriorityOrder(plainCardsOf(tasks, column));
}

/** Highest priority first, then the oldest task (the lowest id). */
function inPriorityOrder(tasks: TaskCard[]): TaskCard[] {
  return tasks.sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority) || a.id - b.id);
}

function plainCardsOf(all: TaskCard[], column: Column["state"]): TaskCard[] {
  const tasks = all.filter((t) => t.waitedForBy.length === 0);
  if (column === "withLead") return tasks.filter((t) => t.withLead !== null && !t.approved);
  if (column === "doing") return tasks.filter((t) => (t.state === "doing" || t.leadWaiting) && !t.approved);
  return tasks.filter((t) => t.state === column && !t.approved && t.withLead === null && !t.leadWaiting);
}

/** A lane of In flight or Closed: its icon, name and count, then its cards, or "No tasks". */
function Lane({ column, cards, now, types, drag, dragged }: { column: Column; cards: TaskCard[]; now: number; types?: TaskTypeSummary[]; drag?: CardDrag; dragged?: Drag | null }) {
  const target = drag !== undefined;
  return (
    <section aria-label={column.title} data-state={column.state} data-drop-lane={target ? column.state : undefined} className={`lane ${laneMark(dragged ?? null, column.state)}`}>
      <h3 className="flex items-center gap-2 px-1 pb-2 text-sm font-semibold text-ink-strong">
        <StateIcon state={column.state} />
        <span className="flex-1">{column.title}</span>
        <span className="count-pill">{cards.length}</span>
      </h3>
      {cards.length === 0 ? (
        <p className="rounded-(--radius-card) border border-dashed border-line-strong px-3 py-6 text-center text-xs text-ink-muted">No tasks</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {cards.map((task) => (
            <Card key={task.id} task={task} column={column.state} now={now} types={types} drag={drag} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** A section's heading: its name, a count pill when it has one, and a short muted line. */
function SectionHeading({ name, count, warn = false, about }: { name: string; count?: number; warn?: boolean; about?: string }) {
  return (
    <h2 className="mb-3 flex items-baseline gap-2 text-base font-semibold text-ink-strong">
      {name}
      {count !== undefined && <span className={`count-pill ${warn && count > 0 ? "count-pill-warn" : ""}`}>{count}</span>}
      {about !== undefined && <span className="text-sm font-normal text-ink-muted">{about}</span>}
    </h2>
  );
}

/**
 * The tasks given, by what needs the developer: Needs you (Attention's cards, then Failed's), In flight (Backlog,
 * Ready, Doing, With lead when it has a card, Merging) and, when closed tasks are shown, Closed (Done, Dropped).
 */
export function Board({
  tasks,
  showClosed,
  now,
  types,
  closedRef,
  onDrop,
}: {
  tasks: TaskCard[];
  showClosed: boolean;
  now: number;
  /** Set on the Closed section, which the Board scrolls to when "Show closed" is turned on. */
  closedRef?: RefObject<HTMLElement | null>;
  /** The types known (`GET /api/types`), for their emoji; a badge without them shows the name alone. */
  types?: TaskTypeSummary[];
  /** Makes a drop (`POST /api/tasks/<n>/drop`), throwing the daemon's refusal; without it, no card is dragged. */
  onDrop?: (task: TaskCard, to: BoardLane) => Promise<unknown>;
}) {
  const { drag: dragged, refusal, closing, confirmClosing, cancelClosing, dismiss, onCard } = useBoardDrag(onDrop ?? (() => Promise.resolve()));
  const drag: CardDrag | undefined = onDrop === undefined ? undefined : { source: dragged?.task.id, onCard };
  const of = (columns: Column[]) =>
    columns
      .map((column) => ({ column, cards: cardsOf(tasks, column.state) }))
      .filter(({ column, cards }) => (column.state !== "withLead" && column.state !== "waited" && column.state !== "failed") || cards.length > 0);
  const need = of(NEED_COLUMNS);
  const needCount = need.reduce((n, { cards }) => n + cards.length, 0);
  const closed = of(CLOSED_COLUMNS);
  return (
    <>
      <section aria-label="Needs you" className="mt-6">
        <SectionHeading name="Needs you" count={needCount} warn about="asks waiting, failed runs and your tasks agents wait for" />
        {needCount === 0 ? (
          <p className="rounded-(--radius-card) border border-dashed border-line-strong px-4 py-5 text-sm text-ink-muted">Nothing waits for you.</p>
        ) : (
          <div className="flex flex-col gap-4">
            {need.map(({ column, cards }) => (
              <section
                key={column.state}
                aria-label={column.title}
                data-state={column.state}
                data-drop-lane={drag !== undefined ? column.state : undefined}
                className={`need-region ${laneMark(dragged, column.state)}`}
              >
                <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink-strong">
                  <StateIcon state={column.state} />
                  {column.title}
                  <span className="count-pill">{cards.length}</span>
                </h3>
                {cards.length === 0 ? (
                  <p className="rounded-(--radius-card) border border-dashed border-line-strong px-3 py-3 text-xs text-ink-muted">No tasks</p>
                ) : (
                  <ul className="grid grid-cols-3 gap-3">
                    {cards.map((task) => (
                      <NeedCard key={task.id} task={task} column={column.state as NeedState} now={now} types={types} drag={drag} />
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )}
      </section>
      <section aria-label="In flight" className="mt-8">
        <SectionHeading name="In flight" />
        <div className="grid grid-flow-col auto-cols-[minmax(12rem,1fr)] gap-3 overflow-x-auto pb-4">
          {of(FLOW_COLUMNS).map(({ column, cards }) => (
            <Lane key={column.state} column={column} cards={cards} now={now} types={types} drag={drag} dragged={dragged} />
          ))}
        </div>
      </section>
      {refusal !== null && <DropNotice refusal={refusal} onDismiss={dismiss} />}
      {dragged !== null && <CloseBar drag={dragged} />}
      {closing !== null && <DropConfirm closing={closing} onConfirm={confirmClosing} onCancel={cancelClosing} />}
      {showClosed && (
        <section ref={closedRef} aria-label="Closed" className="mt-6">
          <SectionHeading name="Closed" count={closed.reduce((n, { cards }) => n + cards.length, 0)} />
          <div className="grid grid-cols-4 gap-3 pb-4">
            {closed.map(({ column, cards }) => (
              <Lane key={column.state} column={column} cards={cards} now={now} types={types} drag={drag} dragged={dragged} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/** Whose tasks the board shows (decision 3 of ADR 0018): the developer's own (`mine`), the agents' (`agents`), or all. */
export type Who = "mine" | "agents" | undefined;

/** The choice of whose tasks, from the address: `?who=mine` or `?who=agents`; anything else is All. */
export function shownWho(param: string | null): Who {
  return param === "mine" || param === "agents" ? param : undefined;
}

/** The board's Mine / Agents / All filter, read from each task's `developer` (never its type's name). */
export function byWho(tasks: TaskCard[], who: Who): TaskCard[] {
  if (who === undefined) return tasks;
  return tasks.filter((t) => t.developer === (who === "mine"));
}

const WHO_CHOICES: { value: Who; label: string }[] = [
  { value: "mine", label: "Mine" },
  { value: "agents", label: "Agents" },
  { value: undefined, label: "All" },
];

/** The board's type filter: every task, or those of one type. */
export function byType(tasks: TaskCard[], type: string | undefined): TaskCard[] {
  if (type === undefined) return tasks;
  return tasks.filter((t) => t.type === type);
}

/** The board's priority filter: only the tasks whose level is pressed. */
export function byPriority(tasks: TaskCard[], shown: readonly Priority[]): TaskCard[] {
  return shown.length === PRIORITIES.length ? tasks : tasks.filter((t) => shown.includes(t.priority));
}

/** The levels shown, from the address: all when it names none (or no known level), else the levels it names. */
export function shownPriorities(param: string | null): Priority[] {
  const named = PRIORITIES.filter((p) => (param ?? "").split(",").includes(p));
  return named.length === 0 ? [...PRIORITIES] : named;
}

/**
 * What a click on the priority chips leaves shown. With no filter on, no level is chosen; a level's check adds it to the
 * chosen ones or takes it out, its name keeps it alone (or, when it already is, ends the filter), and All ends the filter.
 * No level chosen, or all five, is no filter.
 */
export function pickPriorities(shown: readonly Priority[], level: Priority | "all", how: "check" | "only"): Priority[] {
  const chosen = shown.length === PRIORITIES.length ? [] : [...shown];
  let next: Priority[];
  if (level === "all") next = [];
  else if (how === "only") next = chosen.length === 1 && chosen[0] === level ? [] : [level];
  else next = chosen.includes(level) ? chosen.filter((p) => p !== level) : [...chosen, level];
  return next.length === 0 ? [...PRIORITIES] : PRIORITY_CHOICES.map((c) => c.value).filter((p) => next.includes(p));
}

/** The priority filter: All, then a chip per level, highest first, its round check adding or removing it, its name keeping it alone. */
function PriorityChips(props: { priorities: Priority[]; onPriorities: (levels: Priority[]) => void }) {
  const all = props.priorities.length === PRIORITIES.length;
  const pick = (level: Priority | "all", how: "check" | "only") => props.onPriorities(pickPriorities(props.priorities, level, how));
  return (
    <div role="group" aria-label="Priority" className="flex items-center gap-1.5">
      <button type="button" aria-pressed={all} className="level-all" onClick={() => pick("all", "only")}>
        All
      </button>
      {PRIORITY_CHOICES.map(({ value, label }) => {
        const chosen = !all && props.priorities.includes(value);
        const alone = chosen && props.priorities.length === 1;
        const { icon: Icon, tone } = PRIORITY_MARK[value];
        return (
          <span key={value} data-priority={value} className={`level-chip ${chosen ? "is-chosen" : ""}`}>
            <button
              type="button"
              role="checkbox"
              aria-checked={chosen}
              aria-label={`Show ${label}`}
              data-tip={chosen ? `Remove ${label}` : `Add ${label}`}
              className={`level-check ${tone}`}
              onClick={() => pick(value, "check")}
            >
              <span className="level-check-dot">{chosen && <Check aria-hidden="true" className="size-2.5" strokeWidth={3.5} />}</span>
            </button>
            <button
              type="button"
              aria-pressed={chosen}
              data-tip={alone ? "Show all" : `Only ${label}`}
              className="level-name"
              onClick={() => pick(value, "only")}
            >
              <Icon aria-hidden="true" className={`size-3.5 ${tone}`} strokeWidth={2.5} />
              {label}
            </button>
          </span>
        );
      })}
    </div>
  );
}

function Controls(props: {
  who: Who;
  onWho: (who: Who) => void;
  types: TaskTypeSummary[];
  type: string | undefined;
  showClosed: boolean;
  priorities: Priority[];
  onPriorities: (levels: Priority[]) => void;
  onType: (name: string | undefined) => void;
  onShowClosed: (on: boolean) => void;
}) {
  const typeNames = props.types.map((t) => t.name);
  // A type named in the address but not known still shows as the choice.
  if (props.type !== undefined && !typeNames.includes(props.type)) typeNames.push(props.type);
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Whose tasks" className="segmented">
        {WHO_CHOICES.map(({ value, label }) => (
          <button key={label} type="button" aria-pressed={props.who === value} data-who={value ?? "all"} className="segment" onClick={() => props.onWho(value)}>
            {label}
          </button>
        ))}
      </div>
      <select
        aria-label="Type"
        className="filter"
        value={props.type ?? ""}
        onChange={(e) => props.onType(e.target.value === "" ? undefined : e.target.value)}
      >
        <option value="">Type: all</option>
        {typeNames.map((name) => (
          <option key={name} value={name}>
            {iconOf(props.types, name) !== undefined ? `Type: ${iconOf(props.types, name)} ${name}` : `Type: ${name}`}
          </option>
        ))}
      </select>
      <PriorityChips priorities={props.priorities} onPriorities={props.onPriorities} />
      <span className="flex-1" />
      <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-muted">
        <input type="checkbox" className="switch" checked={props.showClosed} onChange={(e) => props.onShowClosed(e.target.checked)} />
        Show closed
      </label>
    </div>
  );
}

/**
 * The Board screen: the tasks by what needs the developer (Needs you, In flight, Closed), each card in the lane
 * of its state. The project (picked in the sidebar), whose tasks, the type shown and whether closed tasks show are kept in the address
 * (`?project=demo&who=mine&type=builder&closed=1&priority=highest,high`).
 */
export function BoardView() {
  const [params, setParams] = useSearchParams();
  const project = params.get("project") ?? undefined;
  const showClosed = params.get("closed") === "1";
  const type = params.get("type") ?? undefined;
  const who = shownWho(params.get("who"));
  const priorities = shownPriorities(params.get("priority"));
  const types = useQuery(typesQuery);
  const set = (name: string, value: string | undefined) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value === undefined) next.delete(name);
      else next.set(name, value);
      return next;
    });

  const projects = useQuery(projectsQuery);
  const tasks = useQuery({ ...tasksQuery({ project, closed: showClosed }), placeholderData: keepPreviousData });
  const now = useNow();
  const [creating, setCreating] = useState(false);
  const queryClient = useQueryClient();
  // A drop is one request; the board reads again once it is taken, as after a menu's action.
  const onDrop = useCallback(
    async (task: TaskCard, to: BoardLane) => {
      await dropTask(task.id, to);
      await queryClient.invalidateQueries();
    },
    [queryClient],
  );
  // The form starts on the project the board shows, else the default project.
  const formProject = project ?? projects.data?.find((p) => p.isDefault)?.name ?? "default";

  // What the Board shows, after its filters: the heading counts it.
  const shown = tasks.data === undefined ? undefined : byPriority(byWho(byType(tasks.data, type), who), priorities);

  // Turning "Show closed" on (not loading `?closed=1`) brings Closed into view once its tasks have been read.
  const closedRef = useRef<HTMLElement>(null);
  const [jump, setJump] = useState(false);
  const settled = tasks.data !== undefined && !tasks.isPlaceholderData;
  useEffect(() => {
    if (!jump || !showClosed || !settled || closedRef.current === null) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    closedRef.current.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setJump(false);
  }, [jump, showClosed, settled]);

  return (
    <section>
      {/* The bar stays in view while the Board scrolls; the negative margins cancel the screen's padding, so that it spans the content. */}
      <div data-board-bar className="sticky top-0 z-20 -mx-8 -mt-6 border-b border-line bg-canvas/95 px-8 pb-3 pt-6 backdrop-blur">
        <div className="flex items-end gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-2xl font-semibold tracking-tight text-ink-strong">{project ?? "All projects"}</h1>
            <p data-field="board-count" className="mt-0.5 text-sm text-ink-muted">
              Board{shown !== undefined && `, ${shown.length} ${showClosed ? "" : "open "}${shown.length === 1 ? "task" : "tasks"}`}
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" className="size-4" />
            New task
          </button>
        </div>
        <Controls
          who={who}
          onWho={(value) => set("who", value)}
          types={types.data ?? []}
          type={type}
          showClosed={showClosed}
          priorities={priorities}
          onPriorities={(levels) => set("priority", levels.length === PRIORITIES.length ? undefined : levels.join(","))}
          onType={(name) => set("type", name)}
          onShowClosed={(on) => {
            set("closed", on ? "1" : undefined);
            setJump(on);
          }}
        />
      </div>
      <div className="mt-4">
        <HoldBanner />
      </div>
      {creating && (
        <NewTaskDialog
          projects={projects.data ?? []}
          project={formProject}
          onCreated={() => setCreating(false)}
          onCancel={() => setCreating(false)}
        />
      )}
      {tasks.error !== null ? (
        <p className="mt-6 rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">
          Could not read the tasks: {tasks.error.message}
        </p>
      ) : tasks.data === undefined ? (
        <p className="mt-6 rounded-(--radius-card) border border-dashed border-line-strong px-4 py-5 text-sm text-ink-muted">Loading…</p>
      ) : byWho(byType(tasks.data, type), who).length === 0 ? (
        <p className="mt-6 rounded-(--radius-card) border border-dashed border-line-strong px-4 py-5 text-sm text-ink-muted">
          No {showClosed ? "" : "open "}
          {who === "agents" ? "agents' " : ""}
          {type !== undefined ? `${type} ` : ""}tasks{who === "mine" ? " of yours" : ""}
          {project !== undefined ? ` in ${project}` : ""}.
        </p>
      ) : (
        <Board tasks={shown!} showClosed={showClosed} now={now} types={types.data} closedRef={closedRef} onDrop={onDrop} />
      )}
    </section>
  );
}
