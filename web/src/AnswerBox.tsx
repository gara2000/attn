import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { closeTask, pickAnswer, tellTask, type AskKind, type Decision } from "./api.js";

/** The colours of each ask kind's badge: a question, a plan to approve, finished work to check. */
const KIND_COLOUR: Record<AskKind, string> = {
  question: "bg-slate-100 text-slate-700",
  plan: "bg-violet-100 text-violet-800",
  handback: "bg-emerald-100 text-emerald-800",
};

const KIND_TITLE: Record<AskKind, string> = {
  question: "The agent needs a decision or information",
  plan: "A plan waits for your approval",
  handback: "The work is finished: please check it",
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

/**
 * What the developer can do about what waits for them, the same in the attention queue and
 * on the task page: answer in their own words, approve (the answer "Approved."),
 * both sent as a message to the task, which the ask's being open makes its answer,
 * or close the task as Done after confirming. A refusal by the daemon is shown
 * as it was said, and what was typed stays.
 *
 * An ask with decisions is answered by choosing instead: one group per decision, the
 * box below them an optional comment. Send takes a choice for every decision, or a
 * comment (alone, it is an answer in words; beside some choices, it speaks for the
 * decisions left without one). Accept all recommended sends every recommended
 * option at once, and is absent when a decision recommends none. The daemon composes
 * the answer's text from the choices; Approve is absent, as it would not say which
 * options are meant.
 *
 * A paused task has no ask (`label` null): the box sends the message that resumes it.
 * Approve is absent, as there is nothing to approve.
 */
export function AnswerBox({
  ask,
}: {
  ask: { label: string | null; taskId: number; project: string; decisions?: readonly Decision[] };
}) {
  const queryClient = useQueryClient();
  const decisions = ask.decisions ?? [];
  const choosing = decisions.length > 0;
  const [text, setText] = useState("");
  const [picks, setPicks] = useState<(number | null)[]>(() => decisions.map(() => null));
  const [confirming, setConfirming] = useState(false);
  // The ask leaves by itself once the queries are read again; no waiting for the daemon's event.
  const onSuccess = () => queryClient.invalidateQueries();
  const answer = useMutation({
    mutationFn: (said: string | { picks: (number | null)[] | "recommended" }) =>
      typeof said === "string" ? tellTask(ask.taskId, said) : pickAnswer(ask.taskId, ask.label!, said.picks, text),
    onSuccess,
  });
  const close = useMutation({ mutationFn: () => closeTask(ask.taskId), onSuccess });
  const busy = answer.isPending || close.isPending;
  const error = answer.error ?? close.error;
  const name = `${ask.project}#${ask.taskId}`;
  const paused = ask.label === null;

  const send = (said: string | { picks: (number | null)[] | "recommended" }) => {
    close.reset();
    answer.mutate(said);
  };
  const chosen = picks.filter((pick) => pick !== null).length;
  // Send: a choice for every decision, or words; without decisions, words.
  const sendable = text.trim() !== "" || (choosing && chosen === decisions.length);

  return (
    <form
      aria-label={paused ? `Resume ${name}` : `Answer ask ${ask.label}`}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sendable || busy) return;
        send(chosen === 0 ? text : { picks });
      }}
    >
      {decisions.map((decision, i) => (
        <DecisionGroup
          key={i}
          ask={ask.label!}
          number={i + 1}
          decision={decision}
          pick={picks[i] ?? null}
          disabled={busy}
          onPick={(pick) => setPicks(decisions.map((_, j) => (j === i ? pick : (picks[j] ?? null))))}
        />
      ))}
      <textarea
        aria-label={paused ? `Your message to ${name}` : choosing ? `Your comment on ask ${ask.label}` : `Your answer to ask ${ask.label}`}
        className={`${choosing ? "min-h-12" : "min-h-20"} w-full rounded border border-slate-300 bg-white p-2 text-sm`}
        placeholder={paused ? "Your message, which resumes the agent" : choosing ? "Comment (optional)" : "Your answer"}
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
      {confirming ? (
        <div role="group" aria-label={`Close ${name}`} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Close {name} as Done? Its agent will not be resumed.</span>
          <button
            type="button"
            className={`${BUTTON} border-red-700 bg-red-700 text-white hover:bg-red-800`}
            disabled={busy}
            onClick={() => {
              setConfirming(false);
              answer.reset();
              close.mutate();
            }}
          >
            Close as Done
          </button>
          <button type="button" className={PLAIN} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`}
            disabled={busy || !sendable}
            title={`${choosing || paused ? "Send" : "Answer"} (⌘↵ or Ctrl+Enter)`}
          >
            {choosing || paused ? "Send" : "Answer"}
          </button>
          {paused ? null : !choosing ? (
            <button type="button" className={PLAIN} disabled={busy} onClick={() => send(APPROVED)}>
              Approve
            </button>
          ) : (
            decisions.every((d) => d.recommended !== undefined) && (
              <button type="button" className={PLAIN} disabled={busy} onClick={() => send({ picks: "recommended" })}>
                Accept all recommended
              </button>
            )
          )}
          <button type="button" className={`${PLAIN} ml-auto`} disabled={busy} onClick={() => setConfirming(true)}>
            Close task
          </button>
        </div>
      )}
      {error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {error.message}
        </p>
      )}
    </form>
  );
}
