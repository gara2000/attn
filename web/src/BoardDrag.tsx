import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { X } from "lucide-react";
import type { BoardLane, TaskCard } from "./api.js";
import { StateIcon } from "./stateColour.js";

// Dragging a card between the Board's lanes (ADR 0021, decision 3): hand-written pointer events, no library and no
// browser drag-and-drop. Which lanes take a card is the daemon's (`dropLanes` on each card); why one refuses is the
// daemon's answer to the drop, shown as it says it. The page holds no rule of its own.

/** How far, in pixels, the pointer moves before a press becomes a drag; a shorter press is a click. */
export const DRAG_THRESHOLD = 5;
/** How near the window's bottom edge, or the pinned bar's, the pointer scrolls the Board; and its fastest step per frame. */
export const SCROLL_ZONE = 48;
const SCROLL_STEP = 20;

/** The lanes a card is dropped on: every lane of the Board, and Done and Dropped (Closed's lanes and the docked bar). */
export function dropTarget(lane: string | null | undefined): BoardLane | null {
  if (lane === null || lane === undefined) return null;
  return ["backlog", "ready", "doing", "withLead", "merging", "attention", "failed", "waited", "done", "dropped"].includes(lane) ? (lane as BoardLane) : null;
}

type Over = { lane: BoardLane; title: string; bar: boolean };

/** The lane under a point: the nearest element marked `data-drop-lane`, with the name the Board shows for it. */
function laneAt(x: number, y: number): Over | null {
  const element = document.elementFromPoint?.(x, y)?.closest<HTMLElement>("[data-drop-lane]");
  const lane = dropTarget(element?.dataset.dropLane);
  return element === null || element === undefined || lane === null
    ? null
    : { lane, title: element.getAttribute("aria-label") ?? lane, bar: element.closest("[data-close-bar]") !== null };
}

/** A card being dragged: the task, the lane it is drawn in, and the lane under the pointer. */
export type Drag = { task: TaskCard; from: BoardLane; over: BoardLane | null };
/** A drop on Done or Dropped waiting for its confirmation: the task and the lane. */
export type Closing = { task: TaskCard; lane: "done" | "dropped" };
/** A refused drop: the task, the lane's name, and the daemon's sentence. */
export type DropRefusal = { task: TaskCard; lane: string; reason: string };

/** A press not yet a drag, then a drag: what the window's listeners need between events. */
type Gesture = {
  task: TaskCard;
  from: BoardLane;
  card: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  ghost: HTMLElement | null;
  over: Over | null;
  frame: number;
};

/**
 * The Board's drag. `onCard(task, from)` is a card's `onPointerDown`; `drag` is the card being dragged (with the lane
 * under the pointer), `refusal` the notice of the last refused drop. `send` makes a drop and throws the daemon's refusal.
 */
export function useBoardDrag(send: (task: TaskCard, to: BoardLane) => Promise<unknown>) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [refusal, setRefusal] = useState<DropRefusal | null>(null);
  const [closing, setClosing] = useState<Closing | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const detach = useRef<() => void>(() => {});

  const drop = useCallback((task: TaskCard, lane: BoardLane, title: string) => {
    sendRef.current(task, lane).catch((err: unknown) => setRefusal({ task, lane: title, reason: err instanceof Error ? err.message : String(err) }));
  }, []);

  const end = useCallback(() => {
    const g = gesture.current;
    gesture.current = null;
    detach.current();
    if (g === null) return;
    cancelAnimationFrame(g.frame);
    g.ghost?.remove();
    document.documentElement.classList.remove("is-dragging");
    if (g.card.hasPointerCapture?.(g.pointerId)) g.card.releasePointerCapture(g.pointerId);
    setDrag(null);
  }, []);

  useEffect(() => end, [end]);

  const onCard = useCallback(
    (task: TaskCard, from: BoardLane) => (e: ReactPointerEvent<HTMLElement>) => {
      // The mouse's main button alone (touch is out, ADR 0021), and never a press on the ⋯, its popover or a link inside the card.
      if (e.button !== 0 || e.pointerType === "touch" || gesture.current !== null) return;
      if (e.target instanceof Element && e.target.closest("[data-no-drag]") !== null) return;
      const card = e.currentTarget;
      gesture.current = {
        task,
        from,
        card,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        offsetX: 0,
        offsetY: 0,
        ghost: null,
        over: null,
        frame: 0,
      };

      const place = (g: Gesture) => {
        if (g.ghost !== null) g.ghost.style.transform = `translate(${g.x - g.offsetX}px, ${g.y - g.offsetY}px)`;
        const over = laneAt(g.x, g.y);
        if (over?.lane !== g.over?.lane) {
          g.over = over;
          setDrag((d) => (d === null ? d : { ...d, over: over?.lane ?? null }));
        }
      };

      // Near the window's bottom edge, or just under the pinned bar, the window scrolls each frame, faster nearer the edge.
      const scroll = () => {
        const g = gesture.current;
        if (g === null || g.ghost === null) return;
        // Over the docked close bar the window stays still, so that aiming at Done or Dropped does not move the Board.
        if (g.over?.bar === true) {
          g.frame = requestAnimationFrame(scroll);
          return;
        }
        const bar = Math.max(0, document.querySelector("[data-board-bar]")?.getBoundingClientRect().bottom ?? 0);
        const down = g.y - (window.innerHeight - SCROLL_ZONE);
        const up = bar + SCROLL_ZONE - g.y;
        const step = down > 0 ? Math.ceil((Math.min(down, SCROLL_ZONE) / SCROLL_ZONE) * SCROLL_STEP) : up > 0 ? -Math.ceil((Math.min(up, SCROLL_ZONE) / SCROLL_ZONE) * SCROLL_STEP) : 0;
        if (step !== 0) {
          window.scrollBy(0, step);
          place(g);
        }
        g.frame = requestAnimationFrame(scroll);
      };

      const pickUp = (g: Gesture) => {
        const rect = g.card.getBoundingClientRect();
        g.offsetX = g.startX - rect.left;
        g.offsetY = g.startY - rect.top;
        try {
          g.card.setPointerCapture(g.pointerId);
        } catch {
          // A pointer already gone: the drag goes on with the window's listeners alone.
        }
        window.getSelection()?.removeAllRanges();
        document.documentElement.classList.add("is-dragging");
        // The copy that follows the pointer: the card as drawn, inert and hidden from assistive technology.
        const ghost = g.card.cloneNode(true) as HTMLElement;
        ghost.removeAttribute("data-task");
        ghost.classList.remove("drag-source");
        ghost.classList.add("drag-ghost");
        ghost.setAttribute("aria-hidden", "true");
        ghost.setAttribute("inert", "");
        ghost.setAttribute("data-drag-ghost", "");
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        document.body.append(ghost);
        g.ghost = ghost;
        // A new drag takes the last notice away (decision 6).
        setRefusal(null);
        setDrag({ task: g.task, from: g.from, over: null });
        place(g);
        g.frame = requestAnimationFrame(scroll);
      };

      const move = (ev: PointerEvent) => {
        const g = gesture.current;
        if (g === null || ev.pointerId !== g.pointerId) return;
        g.x = ev.clientX;
        g.y = ev.clientY;
        if (g.ghost === null) {
          if (Math.hypot(g.x - g.startX, g.y - g.startY) < DRAG_THRESHOLD) return;
          pickUp(g);
          return;
        }
        ev.preventDefault();
        place(g);
      };

      const up = (ev: PointerEvent) => {
        const g = gesture.current;
        if (g === null || ev.pointerId !== g.pointerId) return;
        const dragged = g.ghost !== null;
        const over = dragged ? laneAt(ev.clientX, ev.clientY) : null;
        end();
        if (!dragged) return;
        // The click that ends a drag opens nothing.
        const swallow = (click: MouseEvent) => {
          click.preventDefault();
          click.stopPropagation();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        // Outside every lane, or on the lane it is drawn in (m2): nothing is sent, nothing said.
        if (over === null || over.lane === g.from) return;
        // A closing the daemon's field lists waits for its confirmation; any other drop is sent, so that a refusal is the daemon's sentence.
        if ((over.lane === "done" || over.lane === "dropped") && g.task.dropLanes.includes(over.lane)) {
          setClosing({ task: g.task, lane: over.lane });
          return;
        }
        drop(g.task, over.lane, over.title);
      };

      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || gesture.current === null) return;
        ev.preventDefault();
        ev.stopPropagation();
        end();
      };
      const cancel = (ev: PointerEvent) => {
        if (gesture.current !== null && ev.pointerId === gesture.current.pointerId) end();
      };
      // A link's or an image's own drag would take the pointer away from the page's.
      const native = (ev: DragEvent) => ev.preventDefault();

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      window.addEventListener("dragstart", native);
      detach.current = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("dragstart", native);
        detach.current = () => {};
      };
    },
    [end, drop],
  );

  const cancelClosing = useCallback(() => setClosing(null), []);
  const confirmClosing = useCallback(() => {
    if (closing === null) return;
    setClosing(null);
    drop(closing.task, closing.lane, closing.lane === "done" ? "Done" : "Dropped");
  }, [closing, drop]);

  return { drag, refusal, closing, confirmClosing, cancelClosing, dismiss: useCallback(() => setRefusal(null), []), onCard };
}

/** How a lane is marked while a card is dragged: open when the card's `dropLanes` holds it, else closed, its own lane unmarked; and whether the pointer is over it. */
export function laneMark(drag: Drag | null, lane: BoardLane): string {
  // Its own lane is neither: a drop there does nothing (m2).
  if (drag === null || dropTarget(lane) === null || lane === drag.from) return "";
  const open = drag.task.dropLanes.includes(lane);
  return `${open ? "drop-open" : "drop-closed"}${drag.over === lane ? " drop-over" : ""}`;
}

/** The notice of a refused drop, over the Board until dismissed or until another drag starts (decision 6). */
export function DropNotice({ refusal, onDismiss }: { refusal: DropRefusal; onDismiss: () => void }) {
  const name = `${refusal.task.project}#${refusal.task.id}`;
  // At the window's top right, just under the pinned bar, so that it covers none of the bar's controls.
  const [top, setTop] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const bar = document.querySelector("[data-board-bar]")?.getBoundingClientRect().bottom;
    setTop(bar === undefined ? undefined : Math.max(16, bar + 12));
  }, []);
  return (
    <div role="alert" aria-label="Move refused" data-drop-notice className="drop-notice" style={top === undefined ? undefined : { top }}>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink-strong">Not moved to {refusal.lane}</p>
        <p className="mt-0.5 text-ink">
          <span className="task-id">{name}</span> {refusal.task.title}
        </p>
        <p data-field="reason" className="mt-1.5 [overflow-wrap:anywhere] text-ink">
          {refusal.reason}
        </p>
      </div>
      <button type="button" aria-label="Dismiss" className="-mr-1 -mt-1 grid size-7 shrink-0 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-sunken hover:text-ink-strong" onClick={onDismiss}>
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}


/** The bar docked at the bottom of the window while a card is dragged: Done and Dropped, each marked open or closed for the card. */
export function CloseBar({ drag }: { drag: Drag }) {
  return (
    <div role="group" aria-label="Close by dropping" data-close-bar className="close-bar">
      {(["done", "dropped"] as const).map((lane) => (
        <div key={lane} role="group" aria-label={lane === "done" ? "Done" : "Dropped"} data-drop-lane={lane} className={`close-target ${laneMark(drag, lane)}`}>
          <StateIcon state={lane} />
          {lane === "done" ? "Done" : "Dropped"}
        </div>
      ))}
    </div>
  );
}
