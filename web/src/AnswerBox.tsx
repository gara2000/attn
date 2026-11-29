import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { closeTask, tellTask, type AskKind } from "./api.js";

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
 * What the developer can do about an open ask, the same in the attention queue and
 * on the task page: answer in their own words, approve (the answer "Approved."),
 * both sent as a message to the task, which the ask's being open makes its answer,
 * or close the task as Done after confirming. A refusal by the daemon is shown
 * as it was said, and what was typed stays.
 */
export function AnswerBox({ ask }: { ask: { label: string; taskId: number; project: string } }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState(false);
  // The ask leaves by itself once the queries are read again; no waiting for the daemon's event.
  const onSuccess = () => queryClient.invalidateQueries();
  const answer = useMutation({ mutationFn: (said: string) => tellTask(ask.taskId, said), onSuccess });
  const close = useMutation({ mutationFn: () => closeTask(ask.taskId), onSuccess });
  const busy = answer.isPending || close.isPending;
  const error = answer.error ?? close.error;
  const name = `${ask.project}#${ask.taskId}`;

  const send = (said: string) => {
    close.reset();
    answer.mutate(said);
  };

  return (
    <form
      aria-label={`Answer ask ${ask.label}`}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() !== "" && !busy) send(text);
      }}
    >
      <textarea
        aria-label={`Your answer to ask ${ask.label}`}
        className="min-h-20 w-full rounded border border-slate-300 bg-white p-2 text-sm"
        placeholder="Your answer"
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
            disabled={busy || text.trim() === ""}
            title="Answer (⌘↵ or Ctrl+Enter)"
          >
            Answer
          </button>
          <button type="button" className={PLAIN} disabled={busy} onClick={() => send(APPROVED)}>
            Approve
          </button>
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
