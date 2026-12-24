import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowRightLeft, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { deleteDoc, docQuery, isNotFound, moveDoc, tasksQuery, type DocDetail } from "./api.js";
import { PlaceSelect } from "./DocEditor.js";
import { agoText, DocsLayout, writer } from "./DocsView.js";
import { Markdown } from "./Markdown.js";

/** Where a doc lives in the page: its task's page, or its project's docs. */
export const homeOf = (doc: Pick<DocDetail, "project" | "taskId">) =>
  doc.taskId === null ? `/docs?project=${encodeURIComponent(doc.project)}` : `/tasks/${doc.taskId}`;

/** Where a popover may show: inside the `<dialog>` around it (which clips it), else the window. */
function roomOf(element: HTMLElement): { top: number; bottom: number } {
  const dialog = element.closest("dialog");
  if (dialog === null) return { top: 0, bottom: window.innerHeight };
  const box = dialog.getBoundingClientRect();
  return { top: Math.max(box.top, 0), bottom: Math.min(box.bottom, window.innerHeight) };
}

/**
 * Delete a doc, after confirming in a popover by the button (as a project's Delete is confirmed, not with the browser's
 * dialog): the question (cut to four lines, the title being in the heading above), Cancel (focused) then Delete doc, filled
 * in danger colour. It opens under Delete, or above it when it fits only there (a low window), and never moves the page.
 * Cancel, Escape (wherever the focus is in it) and a click outside close it, the focus going back to Delete; Escape closes
 * only the popover, not the doc viewer's dialog around it. A refusal is shown as said, beside Delete, the focus on Delete.
 * Used by the doc's page and by the doc viewer.
 */
export function DeleteDoc({ doc, onDeleted }: { doc: { id: number; title: string }; onDeleted?: () => void }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [above, setAbove] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLSpanElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const remove = useMutation({
    mutationFn: () => deleteDoc(doc.id),
    onSuccess: async () => {
      onDeleted?.();
      await queryClient.invalidateQueries();
    },
  });
  const back = () => trigger.current?.focus({ preventScroll: true });
  // Placed where it fits, then Cancel focused without scrolling anything (not `autoFocus`, which may move the page).
  useLayoutEffect(() => {
    if (!confirming) {
      setAbove(false);
      return;
    }
    const pop = popover.current;
    const button = trigger.current;
    if (pop === null || button === null) return;
    const room = roomOf(pop);
    const height = pop.getBoundingClientRect().height;
    const under = button.getBoundingClientRect();
    if (under.bottom + 4 + height > room.bottom && under.top - 4 - height >= room.top) setAbove(true);
    cancel.current?.focus({ preventScroll: true });
  }, [confirming]);
  // A refusal: Delete is enabled again, and takes the focus back from the popover that went.
  useEffect(() => {
    if (remove.isError) back();
  }, [remove.isError]);
  useEffect(() => {
    if (!confirming) return;
    // Escape is caught before anything else hears it (the viewer's dialog would close on it), wherever the focus is.
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setConfirming(false);
      back();
    };
    // A press outside closes it; the focus goes back to Delete unless the press gave it to something else.
    const outside = (e: MouseEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      setConfirming(false);
      setTimeout(() => {
        const now = document.activeElement;
        if (now === null || now === document.body || now instanceof HTMLDialogElement) back();
      }, 0);
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("mousedown", outside);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("mousedown", outside);
    };
  }, [confirming]);
  const close = () => {
    setConfirming(false);
    back();
  };
  return (
    <span ref={root} className="relative inline-flex flex-wrap items-center gap-2">
      <button
        ref={trigger}
        type="button"
        className="btn btn-quiet btn-danger"
        aria-expanded={confirming}
        disabled={remove.isPending}
        onClick={() => (confirming ? close() : setConfirming(true))}
      >
        <Trash2 aria-hidden="true" className="size-4" />
        Delete
      </button>
      {confirming && (
        <span
          ref={popover}
          role="group"
          aria-label={`Delete ${doc.title}`}
          // Focusable by a click (not by Tab), so that a click on its text keeps the focus, and Escape, inside it.
          tabIndex={-1}
          className={`popover absolute right-0 z-30 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3 text-left outline-none ${above ? "bottom-full mb-1" : "top-full mt-1"}`}
        >
          <span className="line-clamp-4 text-[13px] font-normal break-words text-ink">Delete “{doc.title}” for good?</span>
          <span className="flex justify-end gap-2">
            <button ref={cancel} type="button" className="btn btn-quiet h-8" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger-fill h-8"
              disabled={remove.isPending}
              onClick={() => {
                setConfirming(false);
                remove.mutate();
              }}
            >
              Delete doc
            </button>
          </span>
        </span>
      )}
      {remove.error !== null && (
        <span role="alert" className="text-[13px] text-danger-ink">
          {remove.error.message}
        </span>
      )}
    </span>
  );
}

/**
 * Move a doc, from a popover by the button (as Delete's, the same keys): Move to, a choice of the places of its project
 * other than its own (the project's own docs, each of its tasks, open and closed, newest first), then Cancel and Move doc.
 * Escape and a click outside close it, the focus going back to Move. A refusal (a title taken there, the doc a task hands
 * back) is shown as the core says it, beside Move. Moved, the doc stays open, in its new place.
 */
export function MoveDoc({ doc }: { doc: DocDetail }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<string>();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSpanElement>(null);
  const tasks = useQuery({ ...tasksQuery({ project: doc.project, closed: true }), enabled: open });
  const others = (tasks.data ?? []).filter((t) => t.id !== doc.taskId).sort((a, b) => b.id - a.id);
  // The first place offered: the project's own docs for a task doc, else the newest task.
  const value = choice ?? (doc.taskId !== null ? "" : others[0] === undefined ? "" : String(others[0].id));
  const nowhere = doc.taskId === null && tasks.data !== undefined && others.length === 0;
  const move = useMutation({
    mutationFn: () => moveDoc(doc.id, value === "" ? null : Number(value)),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
    },
  });
  const back = () => trigger.current?.focus({ preventScroll: true });
  const close = () => {
    setOpen(false);
    back();
  };
  useLayoutEffect(() => {
    if (open) select.current?.querySelector("select")?.focus({ preventScroll: true });
  }, [open, tasks.data]);
  useEffect(() => {
    if (move.isError) back();
  }, [move.isError]);
  useEffect(() => {
    if (!open) return;
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const outside = (e: MouseEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("mousedown", outside);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("mousedown", outside);
    };
  }, [open]);
  return (
    <span ref={root} className="relative inline-flex flex-wrap items-center gap-2">
      <button
        ref={trigger}
        type="button"
        className="btn"
        aria-expanded={open}
        disabled={move.isPending}
        onClick={() => {
          if (open) return close();
          move.reset();
          setChoice(undefined);
          setOpen(true);
        }}
      >
        <ArrowRightLeft aria-hidden="true" className="size-4" />
        Move
      </button>
      {open && (
        <span
          ref={select}
          role="group"
          aria-label={`Move ${doc.title}`}
          tabIndex={-1}
          className="popover absolute right-0 top-full z-30 mt-1 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3 text-left outline-none"
        >
          <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink">
            Move to
            {nowhere ? (
              <span className="font-normal text-ink-muted">{doc.project} has no task to move it to.</span>
            ) : (
              <PlaceSelect project={doc.project} value={value} onChange={setChoice} except={doc.taskId} label="Move to" className="field" />
            )}
          </label>
          <span className="flex justify-end gap-2">
            <button type="button" className="btn btn-quiet h-8" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary h-8"
              disabled={move.isPending || nowhere || tasks.data === undefined}
              onClick={() => {
                setOpen(false);
                move.mutate();
              }}
            >
              Move doc
            </button>
          </span>
        </span>
      )}
      {move.error !== null && (
        <span role="alert" className="text-[13px] text-danger-ink">
          {move.error.message}
        </span>
      )}
    </span>
  );
}

/**
 * One doc: a bar that stays at the top while the text scrolls (where it belongs, its title, Edit and Delete), except in a
 * window under 500 px high, where a long title would leave little of the text: there it scrolls away with the text;
 * then the line of where it belongs, who wrote it last and when, and its text rendered.
 */
export function Doc({ doc, now, onDeleted }: { doc: DocDetail; now: number; onDeleted?: () => void }) {
  // Another doc picked in the tree opens at its top: the window, not the pane, scrolls the text.
  // (scrollTop rather than scrollTo, which jsdom does not have.)
  useEffect(() => {
    (document.scrollingElement ?? document.documentElement).scrollTop = 0;
  }, [doc.id]);
  return (
    <article>
      <header className="sticky top-0 z-10 flex [@media(height<500px)]:static flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-canvas/95 px-10 py-3 backdrop-blur">
        <div className="min-w-0 flex-1">
          <nav aria-label="Where it belongs" className="flex items-center gap-1 text-xs text-ink-muted">
            <Link className="hover:text-ink-strong hover:underline" to={`/docs?project=${encodeURIComponent(doc.project)}`}>
              Docs of {doc.project}
            </Link>
            {doc.taskId !== null && (
              <>
                <ChevronRight aria-hidden="true" className="size-3" />
                <Link className="task-id hover:text-ink-strong hover:underline" to={`/tasks/${doc.taskId}`}>
                  {doc.project}#{doc.taskId}
                </Link>
              </>
            )}
          </nav>
          {/* The heading names a doc in a folder `<folder>/<title>`, the folder muted; it wraps when long. */}
          <h1 className="break-words text-lg font-semibold tracking-tight text-ink-strong">
            {doc.folder !== null && <span className="font-normal text-ink-muted">{doc.folder}/</span>}
            {doc.title}
          </h1>
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          <Link className="btn" to={`/docs/${doc.id}/edit`}>
            <Pencil aria-hidden="true" className="size-4" />
            Edit
          </Link>
          <MoveDoc doc={doc} />
          <DeleteDoc doc={doc} onDeleted={onDeleted} />
        </div>
      </header>
      <div className="mx-auto max-w-[48rem] px-10 pb-16 pt-6">
        <p data-field="doc-line" className="mb-6 text-sm text-ink-muted">
          {doc.taskId === null ? (
            <>
              Project doc of {doc.project}
              {doc.folder !== null && <>, folder {doc.folder}</>}
            </>
          ) : (
            <>
              Task doc of {doc.project}#{doc.taskId}
            </>
          )}
          , last written by <span data-field="written-by">{writer(doc.writtenBy)}</span>{" "}
          <time dateTime={doc.updatedAt} title={new Date(doc.updatedAt).toLocaleString()}>
            {agoText(doc.updatedAt, now)}
          </time>
          , doc {doc.id}
        </p>
        <Markdown text={doc.body} />
      </div>
    </article>
  );
}

/**
 * The doc screen, at `/docs/<number>`, beside its project's tree. After a delete it goes back to where the doc lived.
 * A number that is no doc shows "No such doc" beside the default project's tree (or the address's `?project=`).
 */
export function DocView() {
  const { id = "" } = useParams();
  const doc = useQuery(docQuery(id));
  const navigate = useNavigate();
  const back = doc.data === undefined ? "/docs" : homeOf(doc.data);
  return (
    <DocsLayout project={doc.data?.project} current={doc.data?.id} pending={doc.isPending} opening={Number(id)}>
      {(now) =>
        doc.data !== undefined ? (
          <Doc doc={doc.data} now={now} onDeleted={() => void navigate(back, { replace: true })} />
        ) : (
          <div className="px-10 py-8">
            {doc.error === null ? (
              <p className="text-ink-muted">Loading…</p>
            ) : isNotFound(doc.error) ? (
              <>
                <h1 className="mb-2 text-2xl font-semibold tracking-tight text-ink-strong">No such doc</h1>
                <p className="text-ink-muted">
                  There is no doc numbered <span className="task-id">{id}</span>.
                </p>
              </>
            ) : (
              <p className="rounded-(--radius-card) bg-danger-soft px-3 py-2 text-danger-ink">Could not read the doc: {doc.error.message}</p>
            )}
          </div>
        )
      }
    </DocsLayout>
  );
}
