import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useBlocker } from "react-router";
import { BUTTON, PLAIN } from "./MessageBox.js";

/** The forms holding something typed and not saved, each by a token of its own. */
const Unsaved = createContext<{ add: (token: object) => void; remove: (token: object) => void } | null>(null);

/**
 * The page's one guard against leaving with something typed and not saved (task 495), around the whole application
 * (`main.tsx`): the router takes one blocker at a time, so the forms only say they hold something (`useUnsaved`).
 * While one does, the browser is asked to warn before the tab is closed, reloaded or sent to another site (its own
 * words, which no page can change), and a move to another screen of the page (Back, Forward, any link) waits for
 * `LeaveConfirm`. A move that keeps the screen (the same path, another search) is let through: the form stays.
 * It needs a data router (`createBrowserRouter`, `createMemoryRouter`), as `useBlocker` does.
 */
export function LeaveGuard({ children }: { children: ReactNode }) {
  const tokens = useRef(new Set<object>());
  const registry = useMemo(() => ({ add: (token: object) => void tokens.current.add(token), remove: (token: object) => void tokens.current.delete(token) }), []);
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: { pathname: string }; nextLocation: { pathname: string } }) =>
        tokens.current.size > 0 && currentLocation.pathname !== nextLocation.pathname,
      [],
    ),
  );
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (tokens.current.size > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  return (
    <Unsaved value={registry}>
      {children}
      {blocker.state === "blocked" && <LeaveConfirm onStay={() => blocker.reset()} onLeave={() => blocker.proceed()} />}
    </Unsaved>
  );
}

/**
 * Says that the form calling it holds something typed and not saved, while `dirty`. What it returns is called when
 * the form's own save is about to move to another screen, so that move is not held. Outside a `LeaveGuard` it does nothing.
 */
export function useUnsaved(dirty: boolean): () => void {
  const registry = useContext(Unsaved);
  const token = useRef<object>(null);
  token.current ??= {};
  useEffect(() => {
    if (!dirty || registry === null) return;
    const mine = token.current!;
    registry.add(mine);
    return () => registry.remove(mine);
  }, [dirty, registry]);
  return useCallback(() => registry?.remove(token.current!), [registry]);
}

/** The question asked before a screen holding unsaved text is left, in the browser's own modal `<dialog>`, as `DropConfirm`; Escape stays. */
function LeaveConfirm({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // jsdom has no showModal: there the dialog is only marked open.
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLElement>("button[data-stay]")?.focus();
    return () => opener?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Leave without saving?"
      data-leave-confirm
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-(--radius-card) border border-line bg-raised p-5 text-ink shadow-raised backdrop:bg-ink-strong/50"
      onCancel={(e) => {
        e.preventDefault();
        onStay();
      }}
    >
      <p className="text-sm font-semibold text-ink-strong">Leave without saving?</p>
      <p className="mt-1 text-sm text-ink-muted">What you wrote here is not saved, and will be lost.</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" data-stay className={PLAIN} onClick={onStay}>
          Keep writing
        </button>
        <button type="button" className={`${BUTTON} btn-danger-fill`} onClick={onLeave}>
          Leave without saving
        </button>
      </div>
    </dialog>
  );
}
