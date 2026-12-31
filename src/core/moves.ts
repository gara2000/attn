// The moves of dragging a card on the Board (ADR 0021): for a task and the lane it is dropped on,
// whether the drop is taken, and which move it makes, or why it is refused, in a sentence. The one
// place that holds the matrix agreed with the developer (the doc `Moves matrix` of dragging-tasks#476).
// What a task is (its facts) is read by `dropFacts` in index.ts, and the move made by `dropTask`
// there, through the core's existing function for it; this file only decides.
import type { TaskState } from "./index.js";

/** The lanes of the Board, by the names its `data-state` uses: what a card is dropped on. */
export const BOARD_LANES = ["backlog", "ready", "doing", "withLead", "merging", "attention", "failed", "waited", "done", "dropped"] as const;

export type BoardLane = (typeof BOARD_LANES)[number];

/** Each lane's name as the Board shows it. */
export const LANE_TITLES: Record<BoardLane, string> = {
  backlog: "Backlog",
  ready: "Ready",
  doing: "Doing",
  withLead: "With lead",
  merging: "Merging",
  attention: "Attention",
  failed: "Failed",
  waited: "Agents wait for you",
  done: "Done",
  dropped: "Dropped",
};

/**
 * The move a taken drop makes, each one function of the core: `ready` is `readyTask`, `backlog`
 * `backlogTask`, `start` `startTask`, `retry` `retryTask` (never from scratch), `done` and `dropped`
 * `closeTask`.
 */
export type DropMove = "ready" | "backlog" | "start" | "retry" | "done" | "dropped";

/** What the matrix needs to know of a task, all of it read from what the core already has. */
export interface DropFacts {
  state: TaskState;
  /** A human task, the developer's own (ADR 0018). */
  developer: boolean;
  /** No agent has worked on it (`dirChangeable`): in the Backlog, or Ready and never started. */
  neverStarted: boolean;
  /** Waits to merge (`WAITS_TO_MERGE`): drawn in Merging. */
  approved: boolean;
  /** Its ask is with its lead (`WAITS_FOR_LEAD`): drawn in With lead. */
  withLead: boolean;
  /** A lead waiting for its slices (`LEAD_WAITS`): drawn in Doing. */
  leadWaiting: boolean;
  /** A human task an agent's task waits for (`waitedForBy`): drawn in Agents wait for you. */
  waited: boolean;
  /** A human task in the Backlog or Ready with a dependency not Done: its start is refused by `startTask`. */
  held: boolean;
}

/** The answer for one drop: taken, with its move, or refused, with why. */
export type DropRule = { taken: true; move: DropMove } | { taken: false; why: string };

/** The lane a card is drawn in, as the Board's `cardsOf` draws it. */
export function laneOf(f: DropFacts): BoardLane {
  if (f.state === "done" || f.state === "dropped") return f.state;
  if (f.waited) return "waited";
  if (f.approved) return "merging";
  if (f.withLead) return "withLead";
  if (f.leadWaiting) return "doing";
  return f.state;
}

// The lanes that never take a drop, each with why: a card is there for a reason no drop gives.
const NEVER_TAKES: Partial<Record<BoardLane, string>> = {
  withLead: "No drop puts a task in With lead: a task is there because its ask is with its lead.",
  merging: "No drop puts a task in Merging: a task is there because its pull request is approved; approve it on its page.",
  attention: "No drop puts a task in Attention: a task is there because its agent asked.",
  failed: "No drop puts a task in Failed: a task is there because its run failed.",
  waited: "No drop puts a task in Agents wait for you: a task is there because an agent's task depends on it.",
};

// The rows of the matrix: where the card is when it is picked up.
type Row =
  | "agentBacklog"
  | "agentReadyNeverStarted"
  | "agentReadyStarted"
  | "agentDoing"
  | "leadWaiting"
  | "withLead"
  | "merging"
  | "attention"
  | "failed"
  | "humanBacklog"
  | "humanReady"
  | "humanDoing"
  | "closed";

/** The lanes a row decides; the others never take a drop (`NEVER_TAKES`). */
type Target = "backlog" | "ready" | "doing" | "done" | "dropped";

const move = (m: DropMove) => ({ move: m });
const CLOSE = { done: move("done"), dropped: move("dropped") };
const DAEMON_STARTS = "The daemon starts an agent's task when it is Ready: no drop starts it.";
const HAS_STARTED = "It has started: its agent has a session and work behind it, so it cannot go back to the Backlog.";
const CLOSED = "A closed task is reopened on its page, never by a drop.";

// The matrix, as agreed: a move where the drop is taken, a sentence where it is refused. A row's
// own lane is answered before it is read (m2), so it needs no cell.
const MATRIX: Record<Row, Partial<Record<Target, { move: DropMove } | string>>> = {
  agentBacklog: { ready: move("ready"), doing: DAEMON_STARTS, ...CLOSE },
  agentReadyNeverStarted: { backlog: move("backlog"), doing: DAEMON_STARTS, ...CLOSE },
  agentReadyStarted: {
    backlog: "It has started before: its agent has a session and work behind it, so it cannot go back to the Backlog.",
    doing: DAEMON_STARTS,
    ...CLOSE,
  },
  agentDoing: {
    backlog: "An agent is at work on it: it cannot move until the agent hands it back.",
    ready: "An agent is at work on it: it cannot move until the agent hands it back.",
    done: "An agent is at work on it: it can be closed once the agent hands it back.",
    dropped: "An agent is at work on it: it can be closed once the agent hands it back.",
  },
  leadWaiting: {
    backlog: HAS_STARTED,
    ready: "It waits for its slices: it resumes when one of them needs it, never by a drop.",
    ...CLOSE,
  },
  withLead: { backlog: HAS_STARTED, ready: "Its ask is with its lead: it resumes when its lead answers.", doing: DAEMON_STARTS, ...CLOSE },
  merging: {
    backlog: HAS_STARTED,
    ready: "Its pull request is approved and waits to merge: no drop makes it Ready.",
    doing: DAEMON_STARTS,
    ...CLOSE,
  },
  attention: { backlog: HAS_STARTED, ready: "It resumes when you answer it, never by a drop.", doing: DAEMON_STARTS, ...CLOSE },
  failed: { backlog: HAS_STARTED, ready: move("retry"), doing: DAEMON_STARTS, ...CLOSE },
  humanBacklog: { ready: move("ready"), doing: move("start"), ...CLOSE },
  humanReady: { backlog: move("backlog"), doing: move("start"), ...CLOSE },
  humanDoing: { backlog: move("backlog"), ready: move("ready"), ...CLOSE },
  closed: { backlog: CLOSED, ready: CLOSED, doing: CLOSED, done: CLOSED, dropped: CLOSED },
};

// The row of a task; undefined for a human task in a state no move of the Board holds.
function rowOf(f: DropFacts): Row | undefined {
  if (f.state === "done" || f.state === "dropped") return "closed";
  if (f.developer) {
    if (f.state === "backlog") return "humanBacklog";
    if (f.state === "ready") return "humanReady";
    if (f.state === "doing") return "humanDoing";
    return undefined;
  }
  switch (f.state) {
    case "backlog":
      return "agentBacklog";
    case "ready":
      return f.neverStarted ? "agentReadyNeverStarted" : "agentReadyStarted";
    case "doing":
      return "agentDoing";
    case "failed":
      return "failed";
    case "attention":
      return f.approved ? "merging" : f.withLead ? "withLead" : f.leadWaiting ? "leadWaiting" : "attention";
  }
}

/**
 * The matrix: whether a task with these facts, dropped on `to`, is taken and which move it makes,
 * or why not. A drop on the lane the card is drawn in is refused as being there already (the page
 * sends none, m2); a lane that never takes a drop gives its own reason, also when it is the card's
 * state (a Merging card dropped on Attention); a card drawn under a condition's lane dropped on its
 * state's lane is told it is already in that state. A held human task's start is taken here: `startTask`
 * refuses it with its own words, and `dropLanes` leaves Doing out for it.
 */
export function dropRule(f: DropFacts, to: BoardLane): DropRule {
  if (to === laneOf(f)) return { taken: false, why: `It is already in ${LANE_TITLES[to]}.` };
  const never = NEVER_TAKES[to];
  if (never !== undefined) return { taken: false, why: never };
  // A card drawn under a condition's lane (a human task under Agents wait for you) dropped on its state's lane.
  if (to === f.state) return { taken: false, why: `It is already ${LANE_TITLES[to]}: it shows under ${LANE_TITLES[laneOf(f)]}.` };
  const row = rowOf(f);
  if (row === undefined) return { taken: false, why: `Your own task is ${f.state}, a state no drop moves a task from.` };
  const cell = MATRIX[row][to as Target];
  if (cell === undefined) return { taken: false, why: `It is already in ${LANE_TITLES[laneOf(f)]}.` };
  return typeof cell === "string" ? { taken: false, why: cell } : { taken: true, move: cell.move };
}

/** The lanes that take a task with these facts: what its card carries for the Board; Doing left out while a dependency holds it. */
export function dropLanes(f: DropFacts): BoardLane[] {
  return BOARD_LANES.filter((lane) => dropRule(f, lane).taken && !(lane === "doing" && f.held));
}
