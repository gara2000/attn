import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { closeTask, pauseTask, pickAnswer, tellTask, type AskKind, type Decision, type Situation } from "./api.js";

/** The colours of each ask kind's badge: a question, a plan to approve, finished work to check. */
const KIND_COLOUR: Record<AskKind, string> = {
  question: "bg-slate-100 text-slate-700",
  plan: "bg-violet-100 text-violet-800",
  handback: "bg-emerald-100 text-emerald-800",
  waiting: "bg-slate-100 text-slate-500",
};

const KIND_TITLE: Record<AskKind, string> = {
  question: "The agent needs a decision or information",
  plan: "A plan waits for your approval",
  handback: "The work is finished: please check it",
  waiting: "A lead waits for its slices: nothing is asked of you",
};

/** What an ask wants from the developer, as a small label next to it, like the triage badge. */
export function AskKindBadge({ kind }: { kind: AskKind }) {
  return (
    <span data-field="ask-kind" title={KIND_TITLE[kind]} className={`rounded px-1.5 py-0.5 text-xs font-medium ${KIND_COLOUR[kind]}`}>
      {kind}
    </span>
  );
}

/** The answer the Approve button sends. */
export const APPROVED = "Approved.";

/** Button styles shared by the screens that change something. */
export const BUTTON = "rounded border px-3 py-1 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
export const PLAIN = `${BUTTON} border-slate-300 bg-white text-slate-800 hover:bg-slate-50`;

/**
 * One decision of an ask as a group to choose from: its title, then its options with
 * their detail, the recommended one marked. Nothing is chosen until the developer
 * chooses; clicking the chosen option again takes the choice back.
 */
function DecisionGroup({
  ask,
  number,
  decision,
  pick,
  disabled,
  onPick,
}: {
  ask: string;
  number: number;
  decision: Decision;
  pick: number | null;
  disabled: boolean;
  onPick: (pick: number | null) => void;
}) {
  return (
    <fieldset data-decision={number} className="flex flex-col gap-1" disabled={disabled}>
      <legend className="mb-1 text-sm font-semibold">
        {number}. {decision.title}
      </legend>
      {decision.options.map((option, i) => {
        const chosen = pick === i + 1;
        return (
          <label
            key={i}
            data-option={i + 1}
            className={`flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 text-sm ${chosen ? "border-sky-700 bg-sky-50" : "border-slate-300 bg-white hover:bg-slate-50"}`}
          >
            <input
              type="radio"
              className="mt-1"
              name={`ask-${ask}-decision-${number}`}
              checked={chosen}
              onChange={() => onPick(i + 1)}
              onClick={() => chosen && onPick(null)}
            />
            <span className="min-w-0 flex-1">
              <span data-field="label" className="font-medium">{option.label}</span>
              {decision.recommended === i + 1 && (
                <span data-recommended className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-medium text-emerald-800">
                  recommended
                </span>
              )}
              {option.detail !== undefined && (
                <span data-field="detail" className="block whitespace-pre-line text-slate-600">
                  {option.detail}
                </span>
              )}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** What sending a message will do, by the task's situation; `where` is the open question's place on the screen. */
function hintFor(situation: Exclude<Situation, "closed">, where: "above" | "below"): string {
  switch (situation) {
    case "question":
      return `Answers the question ${where}`;
    case "paused":
      return "Resumes the paused agent";
    case "working":
      return "The agent gets this when its current action ends";
    case "pausing":
    case "notRunning":
      return "Kept until the agent next runs";
  }
}

/** Why the task's approval was dismissed, above what it waits on (ADR 0009); nothing when there is no reason to show. */
export function Dismissal({ reason }: { reason: string | null }) {
  return reason === null ? null : (
    <p
      data-field="dismissal"
      role="status"
      className="mb-2 whitespace-pre-wrap break-words rounded border border-red-200 bg-red-50 px-2 py-1 text-sm text-red-900"
    >
      <span className="font-semibold">Approval dismissed:</span> {reason}
    </p>
  );
}

/**
 * The one way to talk to a task, the same on its page and in the attention queue: a
 * message, whose hint says what sending it will do. The daemon decides what it is, from
 * the task's situation when it arrives. A refusal is shown as it was said, and what was
 * typed stays until it is sent, whatever the task does meanwhile.
 *
 * With a question open: Approve sends "Approved." (what is typed stays), and Close task
 * closes it as Done after confirming. A question with decisions is answered by choosing
 * instead: one group per decision, the text an optional comment. Send takes a choice for
 * every decision, or a comment (alone, it is an answer in words; beside some choices, it
 * speaks for the decisions left without one). Accept all recommended sends every
 * recommended option at once, and is absent when a decision recommends none. The daemon
 * composes the answer's text from the choices; Approve is absent, as it would not say
 * which options are meant.
 *
 * Paused: Close task too. With the agent at work: Send now, which cuts in on it, and
 * Pause, neither asking for confirmation.
 */
export function MessageBox({
  task,
  situation,
  question,
  where,
  draft,
  withdraws = [],
  hint,
  approve = true,
}: {
  task: { id: number; project: string };
  situation: Exclude<Situation, "closed">;
  /** The question waiting, when the situation is `question`. */
  question?: { label: string; decisions: readonly Decision[] };
  /** Where the question is shown, from the box. */
  where: "above" | "below";
  /**
   * What is typed, held by the caller when the box can move on its screen (the task page puts it in its
   * callout or above the conversation), so that it stays while the box moves; held here otherwise.
   */
  draft?: [string, (text: string) => void];
  /** The approved pull requests of the task, by name: a message withdraws their approval, and the box says so. */
  withdraws?: readonly string[];
  /** What sending does, when the situation alone does not say it: a slice's ask with its lead, a lead's `waiting` ask (ADR 0010). */
  hint?: string;
  /** Whether a question open can be approved in one click: not a lead's `waiting` ask, which asks nothing to approve. */
  approve?: boolean;
}) {
  const queryClient = useQueryClient();
  const hintId = useId();
  const label = question?.label;
  const decisions = question?.decisions ?? [];
  const choosing = decisions.length > 0;
  const own = useState("");
  const [text, setText] = draft ?? own;
  // Choices are for one question, and a confirmation for one wait: neither carries over to the next.
  const [chosenFor, setChosenFor] = useState<{ label: string; picks: (number | null)[] }>();
  const picks = decisions.map((_, i) => (chosenFor?.label === label ? (chosenFor?.picks[i] ?? null) : null));
  const wait = `${situation} ${label ?? ""}`;
  const [confirmingFor, setConfirmingFor] = useState<string>();
  const [lastWait, setLastWait] = useState(wait);
  if (wait !== lastWait) {
    // Adjusted while rendering, as React advises for state that follows a prop.
    setLastWait(wait);
    setConfirmingFor(undefined);
  }
  const action = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; sendsText?: boolean }) => run(),
    onSuccess: (_, { sendsText }) => {
      if (sendsText) setText("");
      // What changed shows once the queries are read again; no waiting for the daemon's event.
      return queryClient.invalidateQueries();
    },
  });
  const busy = action.isPending;
  const name = `${task.project}#${task.id}`;
  const working = situation === "working";
  const closable = situation === "question" || situation === "paused";

  const say = (said: string, now = false) =>
    action.mutate({ run: () => tellTask(task.id, said, now), sendsText: said === text });
  const choose = (said: (number | null)[] | "recommended") =>
    action.mutate({ run: () => pickAnswer(task.id, label!, said, text), sendsText: true });
  const chosen = picks.filter((pick) => pick !== null).length;
  // Send: a choice for every decision, or words; without decisions, words.
  const sendable = text.trim() !== "" || (choosing && chosen === decisions.length);

  return (
    <form
      aria-label={`Message to ${name}`}
      data-situation={situation}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sendable || busy) return;
        if (chosen === 0) say(text);
        else choose(picks);
      }}
    >
      {decisions.map((decision, i) => (
        <DecisionGroup
          key={`${label} ${i}`}
          ask={label!}
          number={i + 1}
          decision={decision}
          pick={picks[i] ?? null}
          disabled={busy}
          onPick={(pick) => setChosenFor({ label: label!, picks: picks.map((p, j) => (j === i ? pick : p)) })}
        />
      ))}
      <p id={hintId} data-field="hint" className="text-xs text-slate-600">
        {hint ?? hintFor(situation, where)}
      </p>
      {withdraws.length > 0 && (
        <p data-field="withdraws" className="text-xs text-amber-800">
          Sending withdraws your approval of {withdraws.join(", ")}: the agent may push.
        </p>
      )}
      <textarea
        aria-label={choosing ? `Your comment on ask ${label}` : `Your message to ${name}`}
        aria-describedby={hintId}
        className={`${choosing ? "min-h-12" : "min-h-20"} w-full rounded border border-slate-300 bg-white p-2 text-sm`}
        placeholder={choosing ? "Comment (optional)" : "Your message"}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Cmd+Enter (Ctrl+Enter off a Mac) sends, through the form's own rules; Enter alone is a new line.
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {closable && confirmingFor !== undefined ? (
        <div role="group" aria-label={`Close ${name}`} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Close {name} as Done? Its agent will not be resumed.</span>
          <button
            type="button"
            className={`${BUTTON} border-red-700 bg-red-700 text-white hover:bg-red-800`}
            disabled={busy}
            onClick={() => {
              setConfirmingFor(undefined);
              action.mutate({ run: () => closeTask(task.id) });
            }}
          >
            Close as Done
          </button>
          <button type="button" className={PLAIN} onClick={() => setConfirmingFor(undefined)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`}
            disabled={busy || !sendable}
            title="Send (⌘↵ or Ctrl+Enter)"
          >
            Send
          </button>
          {working && (
            <>
              <button
                type="button"
                className={PLAIN}
                disabled={busy || text.trim() === ""}
                title="Stop the agent's current action and give it this at once"
                onClick={() => say(text, true)}
              >
                Send now
              </button>
              <button
                type="button"
                className={`${PLAIN} ml-auto`}
                disabled={busy}
                title="Stop the agent; your next message resumes it"
                onClick={() => action.mutate({ run: () => pauseTask(task.id) })}
              >
                Pause
              </button>
            </>
          )}
          {situation === "pausing" && (
            <span data-field="pausing" className="ml-auto text-sm text-slate-600">
              Pausing…
            </span>
          )}
          {situation === "question" && !choosing && approve && (
            <button type="button" className={PLAIN} disabled={busy} onClick={() => say(APPROVED)}>
              Approve
            </button>
          )}
          {choosing && decisions.every((d) => d.recommended !== undefined) && (
            <button type="button" className={PLAIN} disabled={busy} onClick={() => choose("recommended")}>
              Accept all recommended
            </button>
          )}
          {closable && (
            <button type="button" className={`${PLAIN} ml-auto`} disabled={busy} onClick={() => setConfirmingFor(wait)}>
              Close task
            </button>
          )}
        </div>
      )}
      {action.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {action.error.message}
        </p>
      )}
    </form>
  );
}
