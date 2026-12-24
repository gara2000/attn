import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Copy, Pencil, type LucideIcon } from "lucide-react";
import { bringIntoView, InView, useDismiss } from "./TaskActions.js";

/**
 * A property of the Task page's details: an icon, a name and a value.
 * `edit` is the ✎ beside a typed value and `editor` the form it opens under the row;
 * `choices` make the value a two-click list (`pick` saves at once); `copy` is the value put on the clipboard.
 */
export type Fact = {
  name: string;
  icon: LucideIcon;
  value: ReactNode;
  /** A path: monospace, its end kept in view, the whole of it on hover. */
  path?: string;
  copy?: string;
  edit?: () => void;
  /** What the ✎ says it does; left out, "Change the <name>". */
  editLabel?: string;
  editor?: ReactNode;
  choices?: { value: string; label: ReactNode }[];
  current?: string;
  pick?: (value: string) => void;
  busy?: boolean;
};

/**
 * The properties, as rows of icon, name and value, those that can change first (`first`), then a hairline, then the rest.
 * A value that is a list opens on a click; a ✎ opens its form under its row.
 */
export function Properties({ first, rest }: { first: Fact[]; rest: Fact[] }) {
  // The ✎ of each row, and the row whose form was open: when the form closes, its ✎ takes the focus back.
  const pencils = useRef<Record<string, HTMLButtonElement | null>>({});
  const formOf = useRef<string | undefined>(undefined);
  useEffect(() => {
    const name = formOf.current;
    if (name !== undefined && [...first, ...rest].some((f) => f.name === name && f.editor === undefined)) {
      pencils.current[name]?.focus();
      formOf.current = undefined;
    }
  });
  const row = (fact: Fact, hairline: boolean) => {
    const { name, icon: Icon, value, path, copy, edit, editLabel, editor, choices, current, pick, busy } = fact;
    if (editor !== undefined) formOf.current = name;
    return (
      <div key={name} className={`group/prop ${hairline ? "mt-1.5 border-t border-line pt-1.5" : ""}`}>
        <div className="grid min-h-8 grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-2 rounded-(--radius-control) px-2 hover:bg-sunken">
          <dt className="flex items-center gap-2 text-ink-muted">
            <Icon aria-hidden="true" className="size-3.5 shrink-0" />
            {name}
          </dt>
          <dd className="flex min-w-0 items-center gap-1.5 py-1 text-ink-strong">
            {choices !== undefined && pick !== undefined ? (
              <ChoiceMenu name={name} value={value} choices={choices} current={current} pick={pick} busy={busy ?? false} />
            ) : path !== undefined ? (
              // Right to left, so a long path is cut at its start and its end stays in view; the path itself is isolated left to right.
              <span dir="rtl" title={path} className="min-w-0 truncate text-left font-mono text-xs">
                <bdi dir="ltr">{value}</bdi>
              </span>
            ) : (
              <span className="min-w-0 break-words">{value}</span>
            )}
            {copy !== undefined && <CopyIcon what={name.toLowerCase()} value={copy} />}
            {edit !== undefined && editor === undefined && (
              <button
                type="button"
                ref={(el) => void (pencils.current[name] = el)}
                aria-label={editLabel ?? `Change the ${name.toLowerCase()}`}
                title={editLabel ?? `Change the ${name.toLowerCase()}`}
                className="ml-auto grid size-6 shrink-0 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-surface hover:text-ink-strong"
                onClick={edit}
              >
                <Pencil aria-hidden="true" className="size-3.5" />
              </button>
            )}
          </dd>
        </div>
        {editor !== undefined && <InView className="mx-2 mt-1 mb-2 min-w-0 rounded-(--radius-control) border border-line bg-lane p-2">{editor}</InView>}
      </div>
    );
  };
  return (
    <dl className="flex flex-col text-[13px]">
      {first.map((f) => row(f, false))}
      {rest.map((f, i) => row(f, i === 0 && first.length > 0))}
    </dl>
  );
}

/** Copy, shown with its row's hover or focus; after a click a check for 1.5 s, named and announced "Copied". */
export function CopyIcon({ what, value }: { what: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : `Copy the ${what}`}
      title={copied ? "Copied" : `Copy the ${what}`}
      className={`grid size-6 shrink-0 place-items-center rounded-(--radius-control) hover:bg-surface hover:text-ink-strong ${copied ? "text-ok-ink" : "reveal text-ink-muted"}`}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check aria-hidden="true" className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />}
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

/**
 * A value changed in two clicks: the value opens the list, a choice saves at once.
 * The list opens with focus on the current choice; ↑ ↓ move, Home and End go to the ends, Enter or Space picks;
 * Escape, Tab or a click outside close it without saving; focus goes back to the value.
 */
export function ChoiceMenu({
  name,
  value,
  choices,
  current,
  pick,
  busy,
}: {
  name: string;
  value: ReactNode;
  choices: { value: string; label: ReactNode }[];
  current: string | undefined;
  pick: (value: string) => void;
  busy: boolean;
}) {
  const [shown, setShown] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const what = name.toLowerCase();
  const close = () => {
    setShown(false);
    trigger.current?.focus();
  };
  // A click outside closes it and leaves the focus where the click put it; Escape is handled with the other keys, giving focus back.
  const dismiss = useCallback(() => setShown(false), []);
  useDismiss(shown, dismiss, root);
  const options = () => [...(list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
  useLayoutEffect(() => {
    if (!shown) return;
    const all = options();
    // The whole list brought into view first (the column scrolls by itself), then the focus on the current choice.
    if (list.current !== null) bringIntoView(list.current);
    (all.find((o) => o.getAttribute("aria-selected") === "true") ?? all[0])?.focus({ preventScroll: true });
  }, [shown]);
  const choose = (chosen: string) => {
    close();
    if (chosen !== current) pick(chosen);
  };
  const keys = (e: KeyboardEvent<HTMLUListElement>) => {
    const all = options();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, i))]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        return go(at + 1);
      case "ArrowUp":
        return go(at - 1);
      case "Home":
        return go(0);
      case "End":
        return go(all.length - 1);
      case "Enter":
      case " ": {
        e.preventDefault();
        const chosen = all[at]?.dataset.value;
        if (chosen !== undefined) choose(chosen);
        return;
      }
      case "Escape":
      case "Tab":
        e.preventDefault();
        close();
        return;
    }
  };
  return (
    <div ref={root} className="relative flex min-w-0">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-label={`Change the ${what}`}
        title={`Change the ${what}`}
        // Not disabled while saving, which would take the focus away from it: a click then does nothing.
        aria-disabled={busy || undefined}
        className="-mx-1.5 inline-flex min-w-0 items-center gap-1 rounded-(--radius-control) px-1.5 py-0.5 text-left hover:bg-surface hover:ring-1 hover:ring-line-strong aria-disabled:opacity-55"
        onClick={() => busy || setShown(!shown)}
      >
        <span className="min-w-0 break-words">{value}</span>
        <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-ink-muted" />
      </button>
      {shown && (
        <ul ref={list} role="listbox" aria-label={name} className="popover absolute top-8 left-0 z-30 max-h-72 w-52 overflow-y-auto p-1" onKeyDown={keys}>
          {choices.map((c) => (
            <li
              key={c.value}
              role="option"
              aria-selected={c.value === current}
              data-value={c.value}
              tabIndex={-1}
              className="flex cursor-pointer items-center gap-2 rounded-(--radius-control) px-2 py-1.5 text-[13px] text-ink-strong outline-offset-0 hover:bg-sunken focus:bg-sunken"
              onClick={() => choose(c.value)}
            >
              <span className="min-w-0 flex-1 break-words">{c.label}</span>
              {c.value === current && <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
