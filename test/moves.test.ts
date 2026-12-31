// The moves matrix of dragging on the Board (ADR 0021, S2 of dragging-tasks#476, task 478): every cell
// of the three tables of the doc `Moves matrix`, each on a real task in a store of its own, through
// `dropTask` (the move made, or refused with nothing changed) and `dropLanes` (what the card carries).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  approvePullRequest,
  askDeveloper,
  BOARD_LANES,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  DropRefusedError,
  dropFacts,
  dropLanes,
  dropRule,
  dropTask,
  failTask,
  getTask,
  LANE_TITLES,
  listConversation,
  openDatabase,
  readyTask,
  recordPullRequestStatus,
  registerPullRequest,
  startTask,
  TaskHeldError,
  tellTask,
  type BoardLane,
  type DropMove,
  type TaskState,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import { removeHome } from "./remove-home.js";

let home: string;
let work: string;
let db: DatabaseSync;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-moves-")));
  work = join(home, "work");
  mkdirSync(work);
  // A git repository: a builder opens pull requests, which needs one.
  execFileSync("git", ["init", "-q", work]);
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  removeHome(home);
});

const agent = (state: "ready" | "backlog" = "ready", dependsOn: number[] = []) =>
  createTask(db, "Say hello", work, "builder", undefined, state, undefined, dependsOn).id;
const human = (state: "ready" | "backlog" = "ready", dependsOn: number[] = []) =>
  createTask(db, "Rotate the deploy key", work, "human", undefined, state, undefined, dependsOn).id;
/** Claims tasks until `id` is Doing: its agent has started. */
function claim(id: number): number {
  while (getTask(db, id).state !== "doing") expect(claimNextReadyTask(db)).toBeDefined();
  return id;
}
/** A lead at work that created a slice, still in the Backlog. */
function leadWithSlice(): { lead: number; slice: number } {
  const lead = claim(createTask(db, "Lead the tags", work, "lead").id);
  const slice = createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type: "builder" }).id;
  return { lead, slice };
}

/** Each row of the matrix: the task it puts where the row says, and where its card is drawn. */
const ROWS: { name: string; lane: BoardLane; make: () => number }[] = [
  // An agent's task.
  { name: "Backlog", lane: "backlog", make: () => agent("backlog") },
  { name: "Ready, never started", lane: "ready", make: () => agent() },
  { name: "Ready, never started, held by a dependency", lane: "ready", make: () => agent("ready", [agent("backlog")]) },
  {
    name: "Ready, started before",
    lane: "ready",
    make: () => {
      const id = claim(agent());
      askDeveloper(db, id, "Tabs or spaces?");
      tellTask(db, id, "Tabs.");
      return id;
    },
  },
  { name: "Doing, an agent at work", lane: "doing", make: () => claim(agent()) },
  {
    name: "Doing lane, a lead waiting for its slices",
    lane: "doing",
    make: () => {
      const { lead } = leadWithSlice();
      askDeveloper(db, lead, "waiting for the slices", "waiting");
      return lead;
    },
  },
  {
    name: "With lead",
    lane: "withLead",
    make: () => {
      const { lead, slice } = leadWithSlice();
      readyTask(db, slice);
      claim(slice);
      askDeveloper(db, slice, "Tabs or spaces?");
      expect(getTask(db, lead).state).toBe("doing");
      return slice;
    },
  },
  {
    name: "Merging",
    lane: "merging",
    make: () => {
      const id = claim(agent());
      const { pullRequest } = registerPullRequest(db, id, "https://github.com/acme/gadgets/pull/1");
      recordPullRequestStatus(db, pullRequest.id, { state: "open", head: "abc123", base: "main" });
      askDeveloper(db, id, "Done, please check.", "handback");
      approvePullRequest(db, id);
      return id;
    },
  },
  {
    name: "Attention",
    lane: "attention",
    make: () => {
      const id = claim(agent());
      askDeveloper(db, id, "Tabs or spaces?");
      return id;
    },
  },
  {
    name: "Failed",
    lane: "failed",
    make: () => {
      const id = claim(agent());
      failTask(db, id, "it broke");
      return id;
    },
  },
  { name: "Done", lane: "done", make: () => closeTask(db, agent("backlog"), "done").id },
  { name: "Dropped", lane: "dropped", make: () => closeTask(db, agent("backlog"), "dropped").id },
  // A human task.
  { name: "human, Backlog", lane: "backlog", make: () => human("backlog") },
  { name: "human, Ready", lane: "ready", make: () => human() },
  { name: "human, Doing", lane: "doing", make: () => startTask(db, human()).id },
  { name: "human, Done", lane: "done", make: () => closeTask(db, human("backlog"), "done").id },
  { name: "human, Dropped", lane: "dropped", make: () => closeTask(db, human("backlog"), "dropped").id },
  // A human card under Agents wait for you moves by its state's row.
  {
    name: "human, Ready, under Agents wait for you",
    lane: "waited",
    make: () => {
      const id = human();
      agent("ready", [id]);
      return id;
    },
  },
  {
    name: "human, Doing, under Agents wait for you",
    lane: "waited",
    make: () => {
      const id = startTask(db, human()).id;
      agent("ready", [id]);
      return id;
    },
  },
];

// The doc `Moves matrix`, cell by cell: a move where the drop is taken, "no" where it is refused,
// "here" for the lane the card is drawn in (refused as being there already), "state" for its state's
// lane when it is drawn elsewhere (refused as being in that state already). With lead, Merging,
// Attention, Failed and Agents wait for you never take a drop (its third table).
type Cell = DropMove | "no" | "here" | "state";
const AGREED: Record<string, Record<"backlog" | "ready" | "doing" | "done" | "dropped", Cell>> = {
  Backlog: { backlog: "here", ready: "ready", doing: "no", done: "done", dropped: "dropped" },
  "Ready, never started": { backlog: "backlog", ready: "here", doing: "no", done: "done", dropped: "dropped" },
  "Ready, never started, held by a dependency": { backlog: "backlog", ready: "here", doing: "no", done: "done", dropped: "dropped" },
  "Ready, started before": { backlog: "no", ready: "here", doing: "no", done: "done", dropped: "dropped" },
  "Doing, an agent at work": { backlog: "no", ready: "no", doing: "here", done: "no", dropped: "no" },
  "Doing lane, a lead waiting for its slices": { backlog: "no", ready: "no", doing: "here", done: "done", dropped: "dropped" },
  "With lead": { backlog: "no", ready: "no", doing: "no", done: "done", dropped: "dropped" },
  Merging: { backlog: "no", ready: "no", doing: "no", done: "done", dropped: "dropped" },
  Attention: { backlog: "no", ready: "no", doing: "no", done: "done", dropped: "dropped" },
  Failed: { backlog: "no", ready: "retry", doing: "no", done: "done", dropped: "dropped" },
  Done: { backlog: "no", ready: "no", doing: "no", done: "here", dropped: "no" },
  Dropped: { backlog: "no", ready: "no", doing: "no", done: "no", dropped: "here" },
  "human, Backlog": { backlog: "here", ready: "ready", doing: "start", done: "done", dropped: "dropped" },
  "human, Ready": { backlog: "backlog", ready: "here", doing: "start", done: "done", dropped: "dropped" },
  "human, Doing": { backlog: "backlog", ready: "ready", doing: "here", done: "done", dropped: "dropped" },
  "human, Done": { backlog: "no", ready: "no", doing: "no", done: "here", dropped: "no" },
  "human, Dropped": { backlog: "no", ready: "no", doing: "no", done: "no", dropped: "here" },
  "human, Ready, under Agents wait for you": { backlog: "backlog", ready: "state", doing: "start", done: "done", dropped: "dropped" },
  "human, Doing, under Agents wait for you": { backlog: "backlog", ready: "ready", doing: "state", done: "done", dropped: "dropped" },
};

// The third table of the doc `Moves matrix`, as the sentences a refused drop on each of those lanes says.
const NEVER_TAKES_WORDS: Partial<Record<BoardLane, string>> = {
  withLead: "No drop puts a task in With lead: a task is there because its ask is with its lead.",
  merging: "No drop puts a task in Merging: a task is there because its pull request is approved; approve it on its page.",
  attention: "No drop puts a task in Attention: a task is there because its agent asked.",
  failed: "No drop puts a task in Failed: a task is there because its run failed.",
  waited: "No drop puts a task in Agents wait for you: a task is there because an agent's task depends on it.",
};

/** The state each move leaves the task in. */
const AFTER: Record<DropMove, TaskState> = { ready: "ready", backlog: "backlog", start: "doing", retry: "ready", done: "done", dropped: "dropped" };

const cellOf = (row: string, lane: BoardLane): Cell => {
  const decided = AGREED[row]![lane as "backlog"];
  if (decided !== undefined) return decided;
  return ROWS.find((r) => r.name === row)!.lane === lane ? "here" : "no";
};

describe("the moves matrix, cell by cell (ADR 0021)", () => {
  for (const row of ROWS) {
    describe(row.name, () => {
      it(`is drawn in ${LANE_TITLES[row.lane]}, and its card carries the lanes that take it`, () => {
        const id = row.make();
        const facts = dropFacts(db, getTask(db, id));
        const taking = BOARD_LANES.filter((lane) => {
          const cell = cellOf(row.name, lane);
          return cell !== "no" && cell !== "here" && cell !== "state";
        });
        expect(dropLanes(facts)).toEqual(taking);
        // The board's facts, read for every task at once, say the same.
        expect(dropFacts(db, getTask(db, id), {
          approved: new Set(row.lane === "merging" ? [id] : []),
          withLead: new Map(row.lane === "withLead" ? [[id, null]] : []),
          leading: new Set(row.name.includes("lead waiting") ? [id] : []),
          waited: new Map(row.lane === "waited" ? [[id, null]] : []),
        })).toEqual(facts);
      });
      for (const lane of BOARD_LANES) {
        const cell = cellOf(row.name, lane);
        const label = cell === "here" ? "nothing, it is there" : cell === "state" ? "refused, already in that state" : cell === "no" ? "refused" : `taken: ${cell}`;
        it(`→ ${LANE_TITLES[lane]}: ${label}`, () => {
          const id = row.make();
          const before = getTask(db, id);
          const entries = listConversation(db, id).length;
          if (cell === "no" || cell === "here" || cell === "state") {
            let refusal: unknown;
            try {
              dropTask(db, id, lane);
            } catch (err) {
              refusal = err;
            }
            expect(refusal).toBeInstanceOf(DropRefusedError);
            const why = (refusal as Error).message;
            if (cell === "here") expect(why).toBe(`It is already in ${LANE_TITLES[row.lane]}.`);
            else if (cell === "state") expect(why).toBe(`It is already ${LANE_TITLES[lane]}: it shows under ${LANE_TITLES[row.lane]}.`);
            // A lane that never takes a drop gives its own reason, word for word, whatever the card's state.
            else if (NEVER_TAKES_WORDS[lane] !== undefined) expect(why).toBe(NEVER_TAKES_WORDS[lane]);
            else expect(why).toMatch(/^[A-Z].*\.$/);
            expect(getTask(db, id)).toEqual(before);
            expect(listConversation(db, id)).toHaveLength(entries);
          } else {
            expect(dropRule(dropFacts(db, before), lane)).toEqual({ taken: true, move: cell });
            expect(dropTask(db, id, lane).state).toBe(AFTER[cell]);
            expect(getTask(db, id).state).toBe(AFTER[cell]);
          }
        });
      }
    });
  }
});

describe("what the matrix leaves to the move's own function", () => {
  it("lets startTask refuse a held human task's start with its own words, and leaves Doing out of its card's lanes (m1)", () => {
    const base = agent("backlog");
    for (const state of ["backlog", "ready"] as const) {
      const id = human(state, [base]);
      expect(dropRule(dropFacts(db, getTask(db, id)), "doing")).toEqual({ taken: true, move: "start" });
      expect(dropLanes(dropFacts(db, getTask(db, id)))).not.toContain("doing");
      expect(() => dropTask(db, id, "doing")).toThrow(TaskHeldError);
      expect(() => dropTask(db, id, "doing")).toThrow(`default#${id} is held: it waits for default#${base} to be Done.`);
      expect(getTask(db, id).state).toBe(state);
    }
  });

  it("names the sentences of three refusals a person reads", () => {
    const doing = claim(agent());
    const ready = agent();
    const done = closeTask(db, agent("backlog"), "done").id;
    expect(() => dropTask(db, doing, "merging")).toThrow(
      "No drop puts a task in Merging: a task is there because its pull request is approved; approve it on its page.",
    );
    expect(() => dropTask(db, ready, "doing")).toThrow("The daemon starts an agent's task when it is Ready: no drop starts it.");
    expect(() => dropTask(db, done, "backlog")).toThrow("A closed task is reopened on its page, never by a drop.");
  });
});
