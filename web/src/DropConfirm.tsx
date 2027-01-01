import { useEffect, useRef } from "react";
import type { Closing } from "./BoardDrag.js";
import { BUTTON, PLAIN } from "./MessageBox.js";

/**
 * The confirmation of a card dropped on Done or Dropped (ADR 0021, decision 5), in the browser's own modal `<dialog>`, with the
 * words of the menu's. The drop is sent only when confirmed; Cancel and Escape change nothing.
 */
export function DropConfirm({ closing, onConfirm, onCancel }: { closing: Closing; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { task, lane } = closing;
  const name = `${task.project}#${task.id}`;
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // jsdom has no showModal: there the dialog is only marked open.
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLElement>("button[data-cancel]")?.focus();
    return () => opener?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={lane === "done" ? "Confirm close" : "Confirm drop"}
      data-drop-confirm
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-(--radius-card) border border-line bg-raised p-5 text-ink shadow-raised backdrop:bg-ink-strong/50"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <p className="text-sm font-semibold text-ink-strong">{lane === "done" ? `Close ${name} as Done?` : `Drop ${name}? It closes as Dropped.`}</p>
      <p className="mt-1 text-sm text-ink-muted [overflow-wrap:anywhere]">{task.title}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" data-cancel className={PLAIN} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className={`${BUTTON} btn-danger-fill`} onClick={onConfirm}>
          {lane === "done" ? "Yes, close as Done" : "Yes, drop"}
        </button>
      </div>
    </dialog>
  );
}
