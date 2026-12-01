import { useId, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { tasksQuery, type TaskCard } from "./api.js";

/** A task as `project#number`. */
export const nameOf = (task: { id: number; project: string }) => `${task.project}#${task.id}`;

/** The task names typed in a field, separated by commas or spaces; what each names is the daemon's to say. */
export const taskNames = (text: string): string[] => text.split(/[\s,]+/).filter((name) => name !== "");

/** The name the caret is in: where it starts and ends in the text. Empty between two separators. */
function nameAt(text: string, caret: number): { start: number; end: number } {
  const start = caret - /[^\s,]*$/.exec(text.slice(0, caret))![0].length;
  const end = caret + /^[^\s,]*/.exec(text.slice(caret))![0].length;
  return { start, end };
}

/**
 * The tasks a name being typed can mean: by number (`2`) or by `project#number` (`def`, `default#`,
 * `default#2`). The exact number first, then those of `project`, then the newest.
 */
function matching(tasks: TaskCard[], typed: string, project: string): TaskCard[] {
  const name = typed.toLowerCase();
  const rank = (t: TaskCard) => (String(t.id) === name ? 0 : t.project === project ? 1 : 2);
  return tasks
    .filter((t) => String(t.id).startsWith(name) || nameOf(t).startsWith(name))
    .sort((a, b) => rank(a) - rank(b) || b.id - a.id);
}

/**
 * A field for task names, several separated by commas or spaces, that suggests open tasks for the
 * name the caret is in. A suggestion taken is written the way it was being typed: a number for a
 * number, else `project#number`. Nothing is highlighted until an arrow key does it, so Enter on a
 * typed name submits the form. Any name can be typed, suggested or not.
 */
export function TaskNamesField(props: {
  id?: string;
  label?: string;
  className: string;
  value: string;
  onChange: (value: string) => void;
  /** The project whose tasks come first. */
  project: string;
  /** Tasks not to suggest, by number. */
  exclude?: number[];
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const { value } = props;
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState<number>();
  // Where to put the caret once a suggestion taken is in the field.
  const caretAfter = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (caretAfter.current === undefined) return;
    input.current?.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = undefined;
  });

  const tasks = useQuery({ ...tasksQuery(), enabled: open }).data ?? [];
  const { start, end } = nameAt(value, Math.min(caret, value.length));
  const typed = value.slice(start, end);
  const others = taskNames(`${value.slice(0, start)} ${value.slice(end)}`);
  const offered = tasks.filter(
    (t) => !props.exclude?.includes(t.id) && !others.includes(String(t.id)) && !others.includes(nameOf(t)),
  );
  const options = open && !props.disabled ? matching(offered, typed, props.project) : [];
  const activeAt = options.findIndex((t) => t.id === active);

  const close = () => {
    setOpen(false);
    setActive(undefined);
  };
  const take = (task: TaskCard) => {
    const name = /^\d+$/.test(typed) && String(task.id).startsWith(typed) ? String(task.id) : nameOf(task);
    const rest = value.slice(end);
    const before = value.slice(0, start) + name + (rest.trim() === "" ? ", " : "");
    caretAfter.current = before.length;
    setCaret(before.length);
    props.onChange(before + (rest.trim() === "" ? "" : rest));
    close();
  };
  const move = (step: 1 | -1) => {
    if (!open) setOpen(true);
    if (options.length === 0) return;
    const from = activeAt === -1 && step === -1 ? 0 : activeAt;
    const next = (from + step + options.length) % options.length;
    setActive(options[next]!.id);
    document.getElementById(`${listId}-${options[next]!.id}`)?.scrollIntoView?.({ block: "nearest" });
  };

  return (
    <div className="relative">
      <input
        ref={input}
        id={props.id}
        aria-label={props.label}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls={listId}
        aria-activedescendant={activeAt === -1 ? undefined : `${listId}-${active}`}
        autoComplete="off"
        className={props.className}
        placeholder="25, default#30"
        value={value}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        onChange={(e) => {
          const at = e.target.selectionStart ?? e.target.value.length;
          const name = nameAt(e.target.value, at);
          setCaret(at);
          setActive(undefined);
          setOpen(name.end > name.start);
          props.onChange(e.target.value);
        }}
        onSelect={(e) => {
          const at = e.currentTarget.selectionStart ?? value.length;
          // Moving to another name in the field: what was listed is not for it.
          if (at < start || at > end) close();
          setCaret(at);
        }}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            move(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter" && activeAt !== -1) {
            e.preventDefault();
            take(options[activeAt]!);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            close();
          }
        }}
      />
      {options.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggested tasks"
          // The field keeps the focus, also while the list is scrolled.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute left-0 top-full z-10 mt-1 max-h-60 w-96 max-w-[80vw] overflow-y-auto rounded border border-slate-300 bg-white py-1 text-sm shadow-lg"
        >
          {options.map((t) => (
            <li
              key={t.id}
              id={`${listId}-${t.id}`}
              role="option"
              aria-selected={t.id === active}
              className={`flex cursor-pointer gap-2 px-2 py-1 ${t.id === active ? "bg-sky-100" : "hover:bg-slate-100"}`}
              onClick={() => take(t)}
            >
              <span className="shrink-0 font-mono">{nameOf(t)}</span>
              <span className="shrink-0 text-slate-500">({t.state})</span>
              <span className="truncate" title={t.title}>
                {t.title}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
