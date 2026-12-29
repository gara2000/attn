import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { taskActivity, type Block } from "./api.js";
import { BUTTON } from "./MessageBox.js";

/** How long after a failed request the view asks again, from the same position. */
export const ACTIVITY_RETRY_MS = 2000;
/** How long the view waits before asking again for a Doing task whose run has not started in its log yet (`run: null`). */
export const ACTIVITY_START_WAIT_MS = 2000;

/** What the view shows: the run it follows (null when there is none yet), its blocks so far, and how the last request went. */
export interface ActivityState {
  run: number | null;
  blocks: Block[];
  /** An answer has come since the view was first opened. */
  loaded: boolean;
  /** What the last answer said of the task. */
  doing: boolean;
  /** The last request failed: the next one is on its way after a pause. */
  failing: boolean;
}

// Resolves after `ms`, or at once when `signal` aborts.
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/** Whether the tab is shown: a hidden tab asks nothing. */
function useTabShown(): boolean {
  return useSyncExternalStore(
    (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    () => document.visibilityState !== "hidden",
  );
}

/**
 * Follows a task's last run through the keyed long-poll (`taskActivity`), while `on`: each request carries the position of the
 * previous answer, so what was shown is kept and nothing comes twice, across a stop, a return and a failed request alike.
 * An answer naming another run starts the view again with it. While the task is Doing the next request is held by the daemon;
 * otherwise the view asks again only while answers bring blocks (a long run comes in parts), and once after the answer that says
 * the task left Doing (it may lack the run's last blocks), then stops until `doing` (the task's own query) says Doing again.
 * A Doing task whose run has not started in its log yet is asked again after a pause. Nothing else restarts it: the task's
 * refetch at each change of the store leaves `taskId`, `on` and `doing` as they were.
 */
export function useActivity(
  taskId: number,
  doing: boolean,
  on: boolean,
  { retryMs = ACTIVITY_RETRY_MS, startWaitMs = ACTIVITY_START_WAIT_MS }: { retryMs?: number; startWaitMs?: number } = {},
): ActivityState {
  const [state, setState] = useState<ActivityState>({ run: null, blocks: [], loaded: false, doing, failing: false });
  const where = useRef<{ run: number | null; position: string | null }>({ run: null, position: null });
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      // What the previous answer said of the task: an answer saying it left Doing, to a request held while it was, may lack
      // the run's last blocks, which one more request gives.
      let wasDoing = false;
      while (!signal.aborted) {
        let answer;
        try {
          answer = await taskActivity(taskId, where.current.position, signal);
        } catch {
          if (signal.aborted) return;
          setState((s) => ({ ...s, failing: true }));
          await pause(retryMs, signal);
          continue;
        }
        if (signal.aborted) return;
        const { run, position, blocks } = answer;
        const another = run !== where.current.run;
        where.current = { run, position };
        setState((s) => ({ run, blocks: another ? blocks : [...s.blocks, ...blocks], loaded: true, doing: answer.doing, failing: false }));
        if (run === null) {
          if (!answer.doing) return;
          await pause(startWaitMs, signal);
          continue;
        }
        if (!answer.doing && blocks.length === 0 && !wasDoing) return;
        wasDoing = answer.doing;
      }
    })();
    return () => controller.abort();
  }, [taskId, on, doing, retryMs, startWaitMs]);
  return state;
}

/** How far from the page's end still counts as at the bottom, in pixels. */
const BOTTOM_SLACK = 48;
const scroller = () => document.scrollingElement ?? document.documentElement;
const atPageBottom = () => {
  const el = scroller();
  return window.innerHeight + el.scrollTop >= el.scrollHeight - BOTTOM_SLACK;
};

/** Each kind's mark, as `task watch` prints it, and its look. */
const LOOK: Record<Block["kind"], { mark: string; markClass: string; textClass: string }> = {
  "run-start": { mark: "▶", markClass: "text-state-doing-ink", textClass: "text-[13px] font-semibold text-ink-strong" },
  text: { mark: "", markClass: "", textClass: "text-sm text-ink" },
  action: { mark: "→", markClass: "text-ink-muted", textClass: "font-mono text-[13px] text-ink-muted" },
  failure: { mark: "✗", markClass: "text-danger-ink", textClass: "font-mono text-[13px] text-danger-ink" },
  "run-end": { mark: "■", markClass: "text-state-doing-ink", textClass: "text-[13px] font-medium text-ink-muted" },
  interrupted: { mark: "⏸", markClass: "text-state-attention-ink", textClass: "text-[13px] font-medium text-ink-muted" },
};

function BlockRow({ block }: { block: Block }) {
  const failed = block.kind === "run-end" && block.ok === false;
  const look = LOOK[block.kind];
  return (
    <li data-block={block.kind} data-failed={failed || undefined} className="flex gap-2 px-4 py-1.5 data-[block=run-start]:pt-3">
      <span aria-hidden="true" className={`w-4 shrink-0 text-center font-mono text-[13px] leading-5 ${failed ? "text-danger-ink" : look.markClass}`}>
        {failed ? "✗" : look.mark}
      </span>
      {/* React text: the agent's words as they are, line breaks kept, nothing rendered from them. */}
      <span className={`min-w-0 flex-1 leading-5 break-words whitespace-pre-wrap ${failed ? "text-[13px] font-medium text-danger-ink" : look.textClass}`}>{block.text}</span>
    </li>
  );
}

/**
 * The Activity view: the task's last run as `task watch` shows it, live while the task is Doing. Following starts when the view
 * is chosen (`shown`) and stops when it is left or the tab hidden. It follows the page's bottom while the reader is there;
 * scrolled up, it stays put and offers Jump to latest.
 */
export function Activity({ taskId, doing, shown }: { taskId: number; doing: boolean; shown: boolean }) {
  const tabShown = useTabShown();
  const { run, blocks, loaded, doing: doingSaid, failing } = useActivity(taskId, doing, shown && tabShown);
  // Whether the reader was at the bottom when they last scrolled: what decides following.
  const following = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useEffect(() => {
    if (!shown) return;
    const look = () => {
      following.current = atPageBottom();
      setAtBottom(following.current);
    };
    look();
    window.addEventListener("scroll", look, { passive: true });
    window.addEventListener("resize", look);
    return () => {
      window.removeEventListener("scroll", look);
      window.removeEventListener("resize", look);
    };
  }, [shown]);
  const toBottom = () => {
    const el = scroller();
    el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    if (!shown) return;
    if (following.current) toBottom();
    else setAtBottom(atPageBottom());
  }, [blocks, shown]);

  if (!loaded) {
    return (
      <p role="status" className="rounded-(--radius-card) border border-dashed border-line-strong px-4 py-5 text-sm text-ink-muted">
        {failing ? "Could not reach sameboard: trying again." : "Reading the activity…"}
      </p>
    );
  }
  if (run === null) {
    return (
      <p data-field="no-run" className="rounded-(--radius-card) border border-dashed border-line-strong px-4 py-5 text-sm text-ink-muted">
        {doingSaid ? "The agent is starting." : "The agent has not run on this task yet."}
      </p>
    );
  }
  return (
    <div className="relative">
      <ol aria-label="Activity" className="card overflow-hidden py-1.5">
        {blocks.map((block, i) => (
          <BlockRow key={i} block={block} />
        ))}
      </ol>
      {failing && (
        <p role="status" className="mt-2 text-xs text-danger-ink">
          Lost the connection to sameboard: trying again.
        </p>
      )}
      {!atBottom && (
        <div className="pointer-events-none sticky bottom-4 mt-3 flex justify-center">
          <button type="button" className={`${BUTTON} pointer-events-auto shadow-(--shadow-raised)`} onClick={toBottom}>
            Jump to latest
          </button>
        </div>
      )}
    </div>
  );
}
