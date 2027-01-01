import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { APPROVED } from "../../src/core/approval.js";
import { Check, CheckCheck, Circle, GitPullRequest, Paperclip, Pause, SendHorizontal, X, Zap } from "lucide-react";
import { ATTACHMENT_KINDS, MAX_ATTACHMENTS, attachmentRefusal, sizeText, tooManyAttachments } from "../../src/core/attachments.js";
import { MarkdownField } from "./MarkdownField.js";
import { useUnsaved } from "./LeaveGuard.js";
import { approvePullRequest, closeTask, noteTask, pauseTask, pickAnswer, tellTask, type AskKind, type Decision, type Situation } from "./api.js";

/** An open pull request of a hand-back that can be approved now: its head commit is known and not yet approved. */
export type ApprovablePullRequest = { number: number; url: string; head: string };

/** A pull request's name as GitHub writes it, `owner/repo#91`; any other link as it is. */
function prName(url: string): string {
  const m = url.match(/^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  return m ? `${m[1]}/${m[2]}#${m[3]}` : url;
}

/** The colours of each ask kind's badge, on the theme's tokens: a question, a plan to approve (a lead's colours), finished work to check. */
const KIND_COLOUR: Record<AskKind, string> = {
  question: "bg-sunken text-ink-muted",
  plan: "bg-lead-soft text-lead-ink",
  handback: "bg-ok-soft text-ok-ink",
  waiting: "bg-sunken text-ink-muted",
};

export const KIND_TITLE: Record<AskKind, string> = {
  question: "The agent needs a decision or information",
  plan: "A plan waits for your approval",
  handback: "The work is finished: please check it",
  waiting: "A lead waits for its slices: nothing is asked of you",
};

/** What an ask wants from the developer, as a small label next to it, like the triage badge. */
export function AskKindBadge({ kind }: { kind: AskKind }) {
  return (
    <span data-field="ask-kind" title={KIND_TITLE[kind]} className={`badge ${KIND_COLOUR[kind]}`}>
      {kind}
    </span>
  );
}

/** What the file picker offers: the kinds an entry can carry (the daemon judges each file by its content all the same). */
const PICKABLE = ATTACHMENT_KINDS.join(",");

export { sizeText };

/** The extension a pasted picture is named with, by its type. */
const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf" };

/**
 * Files offered to the box, judged as the daemon will (`attachmentRefusal`, its own words):
 * those fit to add, in order, and the reasons for the others, one line for a count too high
 * as the daemon says it. A file that cannot be read (a folder) is refused, the others kept.
 * The daemon stays the judge.
 */
async function judge(offered: readonly File[], already: number): Promise<{ accepted: File[]; refused: string[] }> {
  const fit: File[] = [];
  const refused: string[] = [];
  for (const file of offered) {
    let head: Uint8Array;
    try {
      head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    } catch {
      refused.push(`${file.name} could not be read.`);
      continue;
    }
    const reason = attachmentRefusal(file.name, head, file.size);
    if (reason === undefined) fit.push(file);
    else refused.push(reason);
  }
  const many = tooManyAttachments(already + fit.length);
  if (many !== undefined) refused.push(many);
  return { accepted: fit.slice(0, Math.max(0, MAX_ATTACHMENTS - already)), refused };
}

/** The files picked to go with the message, as chips: each named with its size, and removable before it is sent. */
function PickedFiles({ files, disabled, onRemove }: { files: readonly File[]; disabled: boolean; onRemove: (i: number) => void }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="flex flex-wrap gap-2">
      {files.map((file, i) => (
        <li key={i} data-attachment={file.name} className="chip chip-plain gap-1.5 py-0.5 text-xs">
          <span className="break-all text-ink">{file.name}</span>
          <span className="text-ink-muted">{sizeText(file.size)}</span>
          <button
            type="button"
            className="rounded px-1 text-ink-muted hover:bg-sunken hover:text-ink-strong disabled:opacity-55"
            aria-label={`Remove ${file.name}`}
            title={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => onRemove(i)}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Button styles shared by the screens that change something. */
export const BUTTON = "btn";
export const PLAIN = BUTTON;

/**
 * One decision of an ask as a group to choose from: its title, then one line per option,
 * its detail after its label, the recommended one marked. Nothing is chosen until the
 * developer chooses; clicking the chosen option again takes the choice back.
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
      <legend className="mb-1.5 text-sm font-semibold text-ink-strong">
        {number}. {decision.title}
      </legend>
      {decision.options.map((option, i) => {
        const chosen = pick === i + 1;
        return (
          <label
            key={i}
            data-option={i + 1}
            className={`flex cursor-pointer items-start gap-2.5 rounded-(--radius-control) border px-3 py-1.5 text-sm ${chosen ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line-strong"}`}
          >
            {/* Drawn by the page, not the browser (whose ring was 2.8:1 in dark): a ring in ink-faint, filled with the accent when chosen. */}
            <input
              type="radio"
              className="mt-0.5 size-4 shrink-0 cursor-pointer appearance-none rounded-full border-[1.5px] border-ink-faint bg-surface checked:border-[5px] checked:border-accent disabled:cursor-not-allowed disabled:opacity-55"
              name={`ask-${ask}-decision-${number}`}
              checked={chosen}
              onChange={() => onPick(i + 1)}
              onClick={() => chosen && onPick(null)}
            />
            <span className="min-w-0 flex-1">
              <span data-field="label" className="font-medium text-ink-strong">{option.label}</span>
              {/* Spaces between the parts, so that the radio's spoken name keeps them apart ("No Wait on the page"). */}
              {decision.recommended === i + 1 && " "}
              {decision.recommended === i + 1 && (
                <span data-recommended className="badge ml-2 bg-ok-soft text-ok-ink">
                  recommended
                </span>
              )}
              {option.detail !== undefined && " "}
              {option.detail !== undefined && (
                <span data-field="detail" className="ml-2 whitespace-pre-line text-[13px] text-ink-muted">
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
      className="mb-2 whitespace-pre-wrap break-words rounded-(--radius-control) border border-danger/40 bg-danger-soft px-2 py-1 text-sm text-danger-ink"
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
 * closes it as Done after confirming (Cancel, or Escape, gives the focus back to Close
 * task). A question with decisions is answered by choosing instead: one group per
 * decision, the text an optional comment. Send takes a choice for every decision, or a
 * comment (alone, it is an answer in words; beside some choices, it speaks for the
 * decisions left without one). Accept all recommended sends every recommended option at
 * once, and is absent when a decision recommends none. The daemon composes the answer's
 * text from the choices; Approve is absent, as it would not say which options are meant.
 *
 * One primary that follows the answer: while nothing is typed and nothing chosen, the
 * answer that needs no typing leads (Accept all recommended, else Approve on a plan or a
 * hand-back) and Send is not shown, as it could send nothing; as soon as anything is
 * typed or any option chosen, Send leads and the quick answer stays beside it. On a plain
 * question, paused, at work, not running, or a lead's `waiting` ask, Send leads, disabled
 * until something is typed. Cmd+Enter sends only what Send would.
 *
 * Paused: Close task too. With the agent at work: Send now, which cuts in on it, and
 * Pause, neither asking for confirmation.
 *
 * Attach files picks pictures and PDFs, listed by name and removable until sent; they go
 * with what is typed (Send, Send now, or the choices' Send), never with Approve's fixed
 * answer. The daemon judges them, and a refusal is shown as said, the files kept.
 *
 * With `note`, on a task the developer works themselves (ADR 0018): the developer's note, kept on the task. It
 * offers Add note and Attach files only, whatever the task's state, and says it is kept for them.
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
  approvable = [],
  pinActions = false,
  note = false,
  onSend,
}: {
  task: { id: number; project: string };
  situation: Exclude<Situation, "closed">;
  /** The question waiting, when the situation is `question`, with its kind (on the task page the ask's `askKind`). */
  question?: { label: string; decisions: readonly Decision[]; kind: AskKind };
  /** Where the question is shown, from the box. */
  where: "above" | "below";
  /**
   * What is typed, held by the caller when the box can move on its screen (the task page puts it in its
   * callout or above the conversation), so that it stays while the box moves; held here otherwise.
   */
  draft?: [string, (text: string) => void];
  /** The approved pull requests of the task, by name: a message withdraws their approval, and the box says so. */
  withdraws?: readonly string[];
  /**
   * At 1024 px and wider, the row of buttons (or the Close confirmation in its place) sticks to the bottom of the scrolling
   * box around it, on the lane's background, so that the button that answers stays in view while the decisions scroll above
   * it (the Attention screen). Narrower, nothing sticks: the box does not scroll there.
   */
  pinActions?: boolean;
  /** What sending does, when the situation alone does not say it: a slice's ask with its lead, a lead's `waiting` ask (ADR 0010). */
  hint?: string;
  /** Whether a question open can be approved in one click: not a lead's `waiting` ask, which asks nothing to approve. */
  approve?: boolean;
  /**
   * On a hand-back, its open pull requests that can be approved (ADR 0009): each a row in the box, and Approve reads
   * "Approve PR #n" and approves that pull request at its head, sending nothing to the task.
   */
  approvable?: readonly ApprovablePullRequest[];
  /** The box writes the developer's note on a human task instead of a message to an agent. */
  note?: boolean;
  /**
   * Called as a message (words, files, Approve's answer or choices) starts to go, never for Approve PR, Pause or Close; what it
   * returns is called once it went and the queries were read again, or it was refused.
   */
  onSend?: () => (sent: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const hintId = useId();
  const label = question?.label;
  const decisions = question?.decisions ?? [];
  const choosing = decisions.length > 0;
  const own = useState("");
  const [text, setText] = draft ?? own;
  // The files picked to go with the message: kept until it is sent, like what is typed.
  const [files, setFiles] = useState<File[]>([]);
  // Leaving the screen with words or files not sent asks first.
  useUnsaved(text.trim() !== "" || files.length > 0);
  // Why the last files offered to the box were refused, until the next ones are offered or a send.
  const [refusals, setRefusals] = useState<string[]>([]);
  // How many pasted files were named by the page so far in this message.
  const pastes = useRef(0);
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
    mutationFn: ({ run }: { run: () => Promise<unknown>; sendsText?: boolean; sendsFiles?: boolean; message?: boolean }) => run(),
    onMutate: ({ message }) => ({ done: message ? onSend?.() : undefined }),
    onError: (_, __, context) => context?.done?.(false),
    onSuccess: async (_, { sendsText, sendsFiles }, context) => {
      if (sendsText) setText("");
      if (sendsFiles) setFiles([]);
      // What was refused belongs to the message being made, which is over.
      setRefusals([]);
      pastes.current = 0;
      // What changed shows once the queries are read again; no waiting for the daemon's event.
      await queryClient.invalidateQueries();
      context?.done?.(true);
    },
  });
  const busy = action.isPending;
  // Files offered by the picker, a paste or a drop: each kept when it would be accepted, the rest refused with the reason.
  const filesRef = useRef(files);
  filesRef.current = files;
  // Offers are judged one after the other, each against the list as the one before left it.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const offer = (offered: File[]) => {
    queue.current = queue.current.then(async () => {
      const { accepted, refused } = await judge(offered, filesRef.current.length);
      setRefusals(refused);
      if (accepted.length > 0) {
        filesRef.current = [...filesRef.current, ...accepted];
        setFiles(filesRef.current);
      }
    });
    return queue.current;
  };
  const formRef = useRef<HTMLFormElement>(null);
  const onPaste = (e: ClipboardEvent) => {
    const clipboard = e.clipboardData;
    const pasted = [...(clipboard?.files ?? [])];
    // A paste with text in it stays a paste of text, a picture beside it left out.
    if (pasted.length === 0 || busy || clipboard?.getData("text/plain")) return;
    e.preventDefault();
    // A file keeps the name it came with; a picture with none, or the browser's own "image.png", gets the page's.
    const named = pasted.map((file) => {
      const ext = EXTENSION[file.type];
      if (ext === undefined || !(file.name === "" || /^image\.[a-z]+$/i.test(file.name))) return file;
      return new File([file], `Pasted ${ext === "pdf" ? "PDF" : "picture"} ${++pastes.current}.${ext}`, { type: file.type });
    });
    void offer(named);
  };
  const carriesFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");
  const name = `${task.project}#${task.id}`;
  const working = !note && situation === "working";
  const closable = situation === "question" || situation === "paused";

  // What is typed carries the files picked; Approve's fixed answer carries none.
  const say = (said: string, now = false) => {
    const typed = said === text;
    const sent = typed ? files : [];
    action.mutate({ run: () => (note ? noteTask(task.id, said, sent) : tellTask(task.id, said, now, sent)), sendsText: typed, sendsFiles: sent.length > 0, message: true });
  };
  const choose = (said: (number | null)[] | "recommended") =>
    action.mutate({ run: () => pickAnswer(task.id, label!, said, text, files), sendsText: true, sendsFiles: files.length > 0, message: true });
  const chosen = picks.filter((pick) => pick !== null).length;
  // Send: a choice for every decision, or words; without decisions, words.
  const sendable = text.trim() !== "" || (choosing && chosen === decisions.length);

  const typed = text.trim() !== "";
  const allRecommended = choosing && decisions.every((d) => d.recommended !== undefined);
  const prs = situation === "question" && question?.kind === "handback" && approve ? approvable : [];
  const approvePr = (pr: ApprovablePullRequest) => action.mutate({ run: () => approvePullRequest(task.id, pr.number) });
  // With a pull request to approve, Approve approves it and sends no text: the "Approved." answer is not offered beside it.
  const canApprove = situation === "question" && !choosing && approve && prs.length === 0;
  // Approve leads only where approving is what is asked: a plan or a hand-back. On a plain question Send leads.
  const approveLeads = question?.kind === "plan" || question?.kind === "handback";
  // The one primary: Send once anything is typed or chosen; before that, the answer that needs no typing, where there is one.
  const primary: "send" | "recommended" | "approve" =
    typed || chosen > 0 ? "send" : allRecommended ? "recommended" : (canApprove || prs.length > 0) && approveLeads ? "approve" : "send";
  const confirming = closable && confirmingFor !== undefined;
  // Back from the confirmation by Cancel or Escape, the focus returns to Close task, drawn again in its place.
  const closeRef = useRef<HTMLButtonElement>(null);
  // Opening the confirmation puts the focus on Cancel without scrolling the page to it.
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus({ preventScroll: true });
  }, [confirming]);
  const refocus = useRef(false);
  const cancel = () => {
    refocus.current = true;
    setConfirmingFor(undefined);
  };
  useEffect(() => {
    if (confirming || !refocus.current) return;
    refocus.current = false;
    closeRef.current?.focus();
  }, [confirming]);

  // Its bottom margin takes back the box's own bottom padding, which the row's padding fills, so that nothing scrolls under it.
  const pinned = pinActions ? "lg:sticky lg:bottom-0 lg:z-10 lg:-mb-3 lg:bg-lane lg:pt-1 lg:pb-3" : undefined;
  return (
    <form
      ref={formRef}
      aria-label={note ? `Note on ${name}` : `Message to ${name}`}
      data-situation={situation}
      className="flex flex-col gap-2"
      onDragOver={(e) => {
        // Always, for files: left alone, the browser would open the dropped file in place of the page.
        if (carriesFiles(e)) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!carriesFiles(e)) return;
        e.preventDefault();
        if (!busy) void offer([...e.dataTransfer.files]);
      }}
      onSubmit={(e) => {
        // Send's rule, for Send and for Cmd+Enter alike: never Approve, never the recommendation.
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
      <div className="flex items-baseline gap-2">
        <p id={hintId} data-field="hint" className="text-xs text-ink-muted">
          {note ? "Kept on this task, for you" : (hint ?? hintFor(situation, where))}
        </p>
        {choosing && (
          <span data-field="chosen" className="ml-auto text-xs tabular-nums text-ink-muted">
            {chosen} of {decisions.length} chosen
          </span>
        )}
      </div>
      {withdraws.length > 0 && (
        <p data-field="withdraws" className="text-xs text-warn-ink">
          Sending withdraws your approval of {withdraws.join(", ")}: the agent may push.
        </p>
      )}
      {prs.length > 0 && (
        <div data-field="approvals" className="flex flex-col gap-2">
          {prs.map((pr) => {
            const name = prName(pr.url);
            return (
              <div key={pr.url} data-pr={pr.number} className="flex items-center gap-2.5 rounded-(--radius-control) border border-line bg-surface px-3 py-2">
                <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-ok" />
                <div className="min-w-0 flex-1">
                  <a className="text-sm font-medium break-all text-link hover:underline" title={pr.url} href={pr.url} target="_blank" rel="noopener noreferrer">
                    {name}
                  </a>
                  <p className="text-xs text-ink-muted">
                    Open, head <span className="tabular-nums">{pr.head.slice(0, 7)}</span>
                  </p>
                </div>
                <button
                  type="button"
                  className="approve-toggle"
                  disabled={busy}
                  aria-label={`Approve ${name} at ${pr.head.slice(0, 7)}`}
                  title={`Approve commit ${pr.head}: it may then merge without waiting for you`}
                  onClick={() => approvePr(pr)}
                >
                  <Circle aria-hidden="true" className="size-4" />
                  Approve
                </button>
              </div>
            );
          })}
        </div>
      )}
      <MarkdownField
        label={choosing ? `Your comment on ask ${label}` : note ? `Your note on ${name}` : `Your message to ${name}`}
        describedBy={hintId}
        className={`field ${choosing ? "min-h-12" : "min-h-20"} w-full`}
        placeholder={choosing ? "Comment (optional)" : note ? "Your note" : "Your message"}
        value={text}
        disabled={busy}
        onChange={setText}
        onPaste={onPaste}
        // Cmd+Enter (Ctrl+Enter off a Mac) sends, through the form's own rules; Enter alone is a new paragraph.
        onSubmit={() => formRef.current?.requestSubmit()}
      />
      {refusals.length > 0 && (
        <ul data-field="attachment-refusals" role="alert" className="text-sm text-danger-ink">
          {refusals.map((reason, i) => (
            <li key={i}>{reason}</li>
          ))}
        </ul>
      )}
      <PickedFiles files={files} disabled={busy} onRemove={(i) => setFiles(files.filter((_, j) => j !== i))} />
      <div data-field="actions" className={pinned}>
        {confirming ? (
          <div
            role="group"
            aria-label={`Close ${name}`}
            className="flex flex-wrap items-center gap-2 rounded-(--radius-control) border border-line bg-surface px-3 py-2"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
          >
            <span className="flex-1 text-sm text-ink">Close {name} as Done? Its agent will not be resumed.</span>
            {/* Cancel first and focused, the filled step last, as in the page's dialogs. */}
            <button type="button" className={`${PLAIN} btn-quiet h-8`} ref={cancelRef} onClick={cancel}>
              Cancel
            </button>
            <button
              type="button"
              className={`${BUTTON} btn-danger-fill h-8`}
              disabled={busy}
              onClick={() => {
                setConfirmingFor(undefined);
                action.mutate({ run: () => closeTask(task.id) });
              }}
            >
              Close as Done
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {closable && (
              <button ref={closeRef} type="button" className={`${PLAIN} btn-quiet btn-danger h-8 px-2`} disabled={busy} onClick={() => setConfirmingFor(wait)}>
                <X aria-hidden="true" className="size-4" />
                Close task
              </button>
            )}
            {working && (
              <button
                type="button"
                className={`${PLAIN} btn-quiet h-8 px-2`}
                disabled={busy}
                title="Stop the agent; your next message resumes it"
                onClick={() => action.mutate({ run: () => pauseTask(task.id) })}
              >
                <Pause aria-hidden="true" className="size-4" />
                Pause
              </button>
            )}
            {situation === "pausing" && (
              <span data-field="pausing" className="text-sm text-ink-muted">
                Pausing…
              </span>
            )}
            <span className="flex-1" />
            {/* A label over the file input, which it keeps focusable: a control to pick files, not one of the box's buttons. */}
            <label
              className={`${PLAIN} h-8 cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus ${busy ? "pointer-events-none opacity-55" : ""}`}
              title={`Attach pictures (PNG, JPEG, GIF, WebP) or PDFs to the ${note ? "note" : "message"}`}
            >
              <Paperclip aria-hidden="true" className="size-4" />
              Attach files
              <input
                type="file"
                multiple
                accept={PICKABLE}
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const picked = [...(e.currentTarget.files ?? [])];
                  // Emptied, so that picking the same file again after removing it is seen.
                  e.currentTarget.value = "";
                  void offer(picked);
                }}
              />
            </label>
            {working && (
              <button
                type="button"
                className={`${PLAIN} h-8`}
                disabled={busy || !typed}
                title="Stop the agent's current action and give it this at once"
                onClick={() => say(text, true)}
              >
                <Zap aria-hidden="true" className="size-4" />
                Send now
              </button>
            )}
            {/* The quick answer: the primary while nothing is typed or chosen, beside Send once something is. */}
            {canApprove && (
              <button
                type="button"
                className={`${primary === "approve" ? `${BUTTON} btn-primary` : PLAIN} h-8`}
                disabled={busy}
                title={'Sends "Approved."'}
                onClick={() => say(APPROVED)}
              >
                <Check aria-hidden="true" className="size-4" />
                Approve
              </button>
            )}
            {prs.map((pr) => (
              <button
                key={pr.url}
                type="button"
                className={`${primary === "approve" ? `${BUTTON} btn-primary` : PLAIN} h-8`}
                disabled={busy}
                title={`Approves commit ${pr.head.slice(0, 7)} of ${prName(pr.url)}; nothing is sent to the task`}
                onClick={() => approvePr(pr)}
              >
                <Check aria-hidden="true" className="size-4" />
                Approve PR #{pr.number}
              </button>
            ))}
            {allRecommended && (
              <button
                type="button"
                className={`${primary === "recommended" ? `${BUTTON} btn-primary` : PLAIN} h-8`}
                disabled={busy}
                title="Sends every recommended option"
                onClick={() => choose("recommended")}
              >
                <CheckCheck aria-hidden="true" className="size-4" />
                Accept all recommended
              </button>
            )}
            {primary === "send" && (
              <button type="submit" className={`${BUTTON} btn-primary h-8`} disabled={busy || !sendable} title={`${note ? "Add note" : "Send"} (⌘↵ or Ctrl+Enter)`}>
                {note ? "Add note" : "Send"}
                <SendHorizontal aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>
        )}
      </div>
      {action.error !== null && (
        <p role="alert" className="text-sm text-danger-ink">
          {action.error.message}
        </p>
      )}
    </form>
  );
}
