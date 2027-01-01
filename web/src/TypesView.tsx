import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowDown, ArrowUp, ChevronRight, FileText, GitPullRequest, Lock, Plus, Trash2, X } from "lucide-react";
import { addType, changeType, removeType, typeDefinitionQuery, typesQuery, type TaskTypeSummary, type TypeDefinition } from "./api.js";
import { useUnsaved } from "./LeaveGuard.js";

/** A section's heading: 16 px semibold, a count pill and a muted line on the same line. */
function SectionHeading({ children, count, about }: { children: ReactNode; count?: number; about?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
      <h2 className="text-base font-semibold text-ink-strong">{children}</h2>
      {count !== undefined && <span className="count-pill self-center">{count}</span>}
      {about !== undefined && <span className="text-sm text-ink-muted">{about}</span>}
    </div>
  );
}

const HEAD = "h-8 px-4 text-left text-xs font-medium text-ink-muted";
// A card's text never pushes it wider: a long unbroken name breaks anywhere.
const WRAP = "min-w-0 [overflow-wrap:anywhere]";

/** The types of the screen: the developer's own and the built-in ones, one table each (the core's words as they are). */
function TypeTable({ label, rows, custom, empty }: { label: string; rows: TaskTypeSummary[]; custom: boolean; empty?: string }) {
  return (
    <div className="@container rounded-(--radius-card) border border-line bg-surface">
      <table aria-label={label} className="w-full table-fixed border-collapse text-sm">
        <thead className="border-b border-line bg-lane @max-3xl:sr-only">
          <tr>
            <th className={`${HEAD} w-52 rounded-tl-(--radius-card)`}>Type</th>
            <th className={`${HEAD} ${custom ? "w-44" : ""}`} colSpan={custom ? 1 : 2}>Hands back</th>
            {custom && <th className={HEAD}>Summary</th>}
            <th className={`${HEAD} w-28 rounded-tr-(--radius-card)`}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr
              key={t.name}
              data-type={t.name}
              className={`relative border-b border-line last:border-b-0 @max-3xl:grid @max-3xl:grid-cols-[minmax(0,1fr)_auto] @max-3xl:gap-x-3 @max-3xl:gap-y-1 @max-3xl:px-4 @max-3xl:py-2.5 ${custom ? "hover:bg-lane/60" : ""}`}
            >
              <td className={`px-4 py-2.5 @max-3xl:col-start-1 @max-3xl:row-start-1 @max-3xl:p-0 ${WRAP}`}>
                <span className="flex items-center gap-2 font-medium text-ink-strong">
                  <span aria-hidden="true" className="text-lg leading-none">{t.icon}</span>
                  <span className={WRAP}>{t.name}</span>
                </span>
              </td>
              <td className={`px-4 py-2.5 @max-3xl:col-start-1 @max-3xl:row-start-2 @max-3xl:p-0 ${WRAP}`} colSpan={custom ? 1 : 2}>
                <span className="text-[13px] text-ink">{t.handsBack}</span>
              </td>
              {custom && <td className={`px-4 py-2.5 text-ink-muted @max-3xl:col-start-1 @max-3xl:row-start-3 @max-3xl:p-0 ${WRAP}`}>{t.summary ?? ""}</td>}
              <td className="px-4 py-2.5 text-right @max-3xl:col-start-2 @max-3xl:row-start-1 @max-3xl:p-0">
                {custom ? (
                  <Link className="text-link underline-offset-2 hover:underline after:absolute after:inset-0" to={`/types/${encodeURIComponent(t.name)}`}>Edit</Link>
                ) : (
                  <span className="chip chip-plain"><Lock aria-hidden="true" className="size-3" />built in</span>
                )}
              </td>
            </tr>
          ))}
          {/* An empty table keeps its name and says so in one row, as the list held "None yet.". */}
          {empty !== undefined && (
            <tr>
              <td colSpan={4} className="px-4 py-3 text-sm text-ink-muted">{empty}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** The Types screen: the developer's own types, each opening its form, then the five built-in types (read only). */
export function TypesView() {
  const types = useQuery(typesQuery);
  const list = types.data ?? [];
  const builtIn = list.filter((t) => t.custom !== true);
  const own = list.filter((t) => t.custom === true);
  return (
    <div className="max-w-5xl" data-screen="types">
      <div className="mb-6 flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-strong">Types</h1>
          <p className="mt-0.5 text-sm text-ink-muted">{types.data ? `${builtIn.length} built into sameboard, ${own.length} of your own` : "The types a task can have"}</p>
        </div>
        <Link className="btn btn-primary shrink-0" to="/types/new">
          <Plus aria-hidden="true" className="size-4" />
          Add a type
        </Link>
      </div>
      {types.isError && <p role="alert" className="mb-4 rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">{(types.error as Error).message}</p>}
      <section aria-label="Your own" className="mb-8">
        <SectionHeading count={own.length} about="their phases and texts are yours; each opens its form">Your own</SectionHeading>
        <TypeTable label="Your own types" rows={own} custom empty={types.isSuccess && own.length === 0 ? "None yet. Add a type, at the top, gives tasks a routine of your own." : undefined} />
      </section>
      <section aria-label="Built into sameboard">
        <SectionHeading count={builtIn.length} about="read only">Built into sameboard</SectionHeading>
        <TypeTable label="Built-in types" rows={builtIn} custom={false} />
      </section>
    </div>
  );
}

/** One phase in the form; `key` keeps its place in the list while it moves. */
interface PhaseDraft {
  key: number;
  title: string;
  text: string;
}

interface Draft {
  icon: string;
  summary: string;
  handsBack: "pull-request" | "doc";
  docTitle: string;
  opening: string;
  phases: PhaseDraft[];
}

let nextKey = 0;
const blankPhase = (): PhaseDraft => ({ key: nextKey++, title: "", text: "" });

function draftOf(type: TypeDefinition | undefined): Draft {
  if (type === undefined) return { icon: "", summary: "", handsBack: "pull-request", docTitle: "", opening: "", phases: [blankPhase()] };
  return {
    icon: type.icon,
    summary: type.summary,
    handsBack: type.handsBack,
    docTitle: type.docTitle ?? "",
    opening: type.opening,
    phases: type.phases.map((p) => ({ key: nextKey++, ...p })),
  };
}

/** What a draft holds, without the keys the page gives its phases. */
const content = (draft: Draft) => ({ ...draft, phases: draft.phases.map(({ title, text }) => ({ title, text })) });

/**
 * Set when a save's answer arrives, naming the type: the form of that type that shows next (it starts again from what was stored)
 * puts the focus on Save. It is cleared a moment after the forms the answer rebuilds have shown, so a save that changed nothing
 * leaves nothing behind, and a later visit never takes the focus.
 */
let focusSaveNext: { name: string } | null = null;

/** The form that adds a type (`/types/new`) or changes one (`/types/<name>`), with its removal and the instructions its agent gets. */
export function TypeFormView() {
  const { name } = useParams();
  const existing = name !== undefined && name !== "new" ? name : undefined;
  const definition = useQuery({ ...typeDefinitionQuery(existing ?? ""), enabled: existing !== undefined });
  if (existing !== undefined && definition.isError) {
    return (
      <div className="max-w-3xl">
        <Crumbs name={existing} />
        <p role="alert" className="mt-4 rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">{(definition.error as Error).message}</p>
        <Link className="mt-3 inline-block text-sm text-link underline underline-offset-2" to="/types">Back to the types</Link>
      </div>
    );
  }
  if (existing !== undefined && definition.data === undefined) return <p className="text-sm text-ink-muted">Loading…</p>;
  // Keyed by the stored text, so the form starts again from what a save stored.
  return <TypeForm key={JSON.stringify(definition.data) ?? "new"} type={definition.data} />;
}

function Crumbs({ name }: { name: string }) {
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-[13px] text-ink-muted">
      <Link className="text-link hover:underline" to="/types">Types</Link>
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
      <span className={`text-ink ${WRAP}`}>{name}</span>
    </nav>
  );
}

function useTypeForm(type: TypeDefinition | undefined) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [newName, setNewName] = useState("");
  const [draft, setDraft] = useState<Draft>(() => draftOf(type));
  const [confirming, setConfirming] = useState(false);
  // What the form started from: leaving with anything else in it asks first (the phases' keys are the page's own).
  const [started] = useState(() => JSON.stringify(content(draft)));
  const kept = useUnsaved(newName !== "" || JSON.stringify(content(draft)) !== started);
  // Where the focus was when a request started: a control disabled meanwhile loses it, so it goes back there when a refusal ends the request.
  const returnTo = useRef<HTMLElement | null>(null);
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const setPhase = (i: number, change: Partial<PhaseDraft>) =>
    setDraft((d) => ({ ...d, phases: d.phases.map((p, j) => (j === i ? { ...p, ...change } : p)) }));
  const movePhase = (i: number, by: -1 | 1) =>
    setDraft((d) => {
      const phases = [...d.phases];
      [phases[i], phases[i + by]] = [phases[i + by]!, phases[i]!];
      return { ...d, phases };
    });

  const body = () => ({
    ...(draft.icon.trim() !== "" && { icon: draft.icon.trim() }),
    summary: draft.summary,
    handsBack: draft.handsBack,
    ...(draft.handsBack === "doc" && { docTitle: draft.docTitle }),
    opening: draft.opening,
    phases: draft.phases.map(({ title, text }) => ({ title, text })),
  });
  const save = useMutation({
    mutationFn: () => (type === undefined ? addType({ name: newName.trim(), ...body() }) : changeType(type.name, body())),
    onSuccess: async (saved) => {
      focusSaveNext = { name: saved.name };
      // The list, the New task form and the filter read the cached types: they show this save at once.
      await queryClient.invalidateQueries();
      if (type === undefined) {
        kept();
        navigate(`/types/${encodeURIComponent(saved.name)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      focusSaveNext = null;
    },
  });
  const remove = useMutation({
    mutationFn: () => removeType(type!.name),
    onSuccess: async () => {
      kept();
      navigate("/types");
      await queryClient.invalidateQueries();
    },
  });
  const busy = save.isPending || remove.isPending;
  const refusal = save.error ?? remove.error;
  // A request that ends leaves the focus where it was: the field or button pressed was disabled meanwhile and lost it.
  useEffect(() => {
    if (busy) return;
    const el = returnTo.current;
    returnTo.current = null;
    if (el?.isConnected && document.activeElement === document.body) el.focus({ preventScroll: true });
  }, [busy]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    remove.reset();
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    save.mutate();
  };
  return { newName, setNewName, draft, set, setPhase, movePhase, confirming, setConfirming, save, remove, busy, refusal, submit, returnTo };
}

type F = ReturnType<typeof useTypeForm>;

/** Hands back as two segments, each a radio (the role and the labels "A pull request", "A doc" kept). */
function HandsBackField({ f }: { f: F }) {
  const seg = "segment relative cursor-pointer has-[:checked]:bg-sunken has-[:checked]:text-ink-strong has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus";
  const radio = "absolute inset-0 m-0 cursor-pointer appearance-none rounded-[inherit] opacity-0";
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="segmented">
        <label className={seg}>
          <input type="radio" className={radio} name="hands-back" checked={f.draft.handsBack === "pull-request"} onChange={() => f.set({ handsBack: "pull-request" })} />
          <GitPullRequest aria-hidden="true" className="size-3.5" />A pull request
        </label>
        <label className={seg}>
          <input type="radio" className={radio} name="hands-back" checked={f.draft.handsBack === "doc"} onChange={() => f.set({ handsBack: "doc" })} />
          <FileText aria-hidden="true" className="size-3.5" />A doc
        </label>
      </div>
      {f.draft.handsBack === "doc" && (
        <label className="flex min-w-[16rem] flex-1 items-center gap-2 text-[13px] font-medium text-ink">
          <span className="shrink-0 whitespace-nowrap">Doc title</span>
          <input className="field h-8 w-full min-w-0 max-w-56 py-1" value={f.draft.docTitle} onChange={(e) => f.set({ docTitle: e.target.value })} />
        </label>
      )}
    </div>
  );
}

function Phases({ f }: { f: F }) {
  return (
    <ol className="flex flex-col gap-3">
      {f.draft.phases.map((phase, i) => (
        <li key={phase.key}>
          <div role="group" aria-label={`Phase ${i + 1}`} className="card min-w-0 px-3 py-3">
            <div className="flex items-center gap-2">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-sunken text-xs font-semibold tabular-nums text-ink-strong">{i + 1}</span>
              <input aria-label={`Title of phase ${i + 1}`} placeholder="Title" className="field h-8 min-w-0 flex-1 py-1 font-medium" value={phase.title} onChange={(e) => f.setPhase(i, { title: e.target.value })} />
              <button type="button" className="btn btn-quiet size-7 shrink-0 p-0" aria-label={`Move phase ${i + 1} up`} title="Move up" disabled={i === 0} onClick={() => f.movePhase(i, -1)}>
                <ArrowUp aria-hidden="true" className="size-4" />
              </button>
              <button type="button" className="btn btn-quiet size-7 shrink-0 p-0" aria-label={`Move phase ${i + 1} down`} title="Move down" disabled={i === f.draft.phases.length - 1} onClick={() => f.movePhase(i, 1)}>
                <ArrowDown aria-hidden="true" className="size-4" />
              </button>
              <button type="button" className="btn btn-quiet btn-danger size-7 shrink-0 p-0" aria-label={`Remove phase ${i + 1}`} title="Remove" onClick={() => f.set({ phases: f.draft.phases.filter((_, j) => j !== i) })}>
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
            <textarea
              aria-label={`Text of phase ${i + 1}`}
              placeholder="What the agent does in this phase, in Markdown"
              className="field mt-2 max-h-[32rem] min-h-20 w-full font-mono text-[13px] [field-sizing:content]"
              value={phase.text}
              onChange={(e) => f.setPhase(i, { text: e.target.value })}
            />
          </div>
        </li>
      ))}
      <li>
        <button type="button" className="btn" onClick={() => f.set({ phases: [...f.draft.phases, blankPhase()] })}>
          <Plus aria-hidden="true" className="size-4" />
          Add a phase
        </button>
      </li>
    </ol>
  );
}

/** A held Enter repeats its keydown onto whatever has the focus by then: a repeat never presses a button. */
const noRepeat = (e: KeyboardEvent) => {
  if (e.repeat && e.key === "Enter") e.preventDefault();
};

function Actions({ f, type }: { f: F; type: TypeDefinition | undefined }) {
  const removeButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(f.confirming);
  // "Yes, remove" ignores clicks for a moment after it appears: a confirmation is never answered by the click that opened it
  // (a double click on Remove would land its second click where "Yes, remove" has just appeared).
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    setArmed(false);
    if (!f.confirming) return;
    const timer = setTimeout(() => setArmed(true), 700);
    return () => clearTimeout(timer);
  }, [f.confirming]);
  // The focus moves by an effect, not `autoFocus` (in Chromium a click on Remove, which goes away, left it on the page):
  // to Cancel when the confirmation opens; back to Remove when it closes (Cancel, or a refusal such as a type in use).
  useEffect(() => {
    if (!wasConfirming.current && f.confirming) cancelButton.current?.focus({ preventScroll: true });
    if (wasConfirming.current && !f.confirming) removeButton.current?.focus({ preventScroll: true });
    wasConfirming.current = f.confirming;
  }, [f.confirming]);
  // A save that went through starts the form again from what it stored: its new Save takes the focus.
  useEffect(() => {
    const next = focusSaveNext;
    if (next === null || type === undefined || next.name !== type.name) return;
    focusSaveNext = null;
    saveButton.current?.focus({ preventScroll: true });
  }, [type]);
  if (type !== undefined && f.confirming) {
    return (
      <div key="confirm" role="group" aria-label={`Confirm removing ${type.name}`} className="flex flex-wrap items-center justify-end gap-2 rounded-(--radius-control) border border-danger/40 bg-danger-soft px-3 py-1.5">
        <span className={`text-[13px] text-danger-ink ${WRAP}`}>Remove {type.name}?</span>
        <button key="cancel" ref={cancelButton} type="button" className="btn btn-quiet h-8" disabled={f.busy} onKeyDown={noRepeat} onClick={() => f.setConfirming(false)}>
          Cancel
        </button>
        <button
          key="yes"
          type="button"
          className="btn btn-danger-fill h-8"
          disabled={f.busy || !armed}
          onKeyDown={noRepeat}
          onClick={() => {
            f.save.reset();
            f.remove.mutate(undefined, { onSettled: () => f.setConfirming(false) });
          }}
        >
          Yes, remove
        </button>
      </div>
    );
  }
  return (
    <div key="actions" className="flex shrink-0 items-center gap-2">
      {type !== undefined && (
        <button key="remove" ref={removeButton} type="button" className="btn btn-quiet btn-danger" disabled={f.busy} onKeyDown={noRepeat} onClick={() => f.setConfirming(true)}>
          <Trash2 aria-hidden="true" className="size-4" />
          Remove
        </button>
      )}
      <button key="save" ref={saveButton} type="submit" className="btn btn-primary" disabled={f.busy}>
        {type === undefined ? "Add the type" : "Save"}
      </button>
    </div>
  );
}

// Under a 32 rem card (a window under about 880 px) the label goes above its field.
function Row({ label, hint, children, htmlFor }: { label: string; hint?: string; children: ReactNode; htmlFor: string }) {
  return (
    <div className="grid grid-cols-1 items-start gap-x-4 gap-y-1 border-b border-line px-4 py-3 last:border-b-0 @lg:grid-cols-[12rem_minmax(0,1fr)] @lg:gap-y-0">
      <label htmlFor={htmlFor} className="pt-1.5 text-[13px] font-medium text-ink">
        {label}
        {hint && <span className="sr-only"> {hint}</span>}
      </label>
      <div className="min-w-0">
        {children}
        {hint && <p aria-hidden="true" className="mt-1 text-xs text-ink-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** The instructions its agent gets, as saved (`previewInstructions`, through `GET /api/types/<name>`), in a box that scrolls. */
function Instructions({ type }: { type: TypeDefinition }) {
  return (
    <div>
      <p className="mb-2 text-xs text-ink-muted">
        As saved: what <code className="rounded bg-sunken px-1 font-mono">sameboard type show {type.name} --instructions</code> prints.
      </p>
      {/* A box that scrolls is a Tab stop in Chromium; it is made one everywhere, a named region, so its text scrolls by the keyboard and its name is read. */}
      <pre
        data-field="instructions"
        role="region"
        tabIndex={0}
        aria-label="Instructions its agent gets"
        className="card max-h-[32rem] overflow-auto whitespace-pre-wrap bg-lane px-4 py-3 font-mono text-xs leading-relaxed text-ink"
      >
        {type.instructions}
      </pre>
    </div>
  );
}

/**
 * A control the keyboard reaches whose top lies under the pinned bar (Chromium scrolls a text box to its caret and ignores the
 * scroll margins) is brought just below it: the window's own scroll, and nothing else, moves.
 */
function clearOfBar(bar: HTMLElement | null, target: EventTarget) {
  if (bar === null || !(target instanceof HTMLElement) || bar.contains(target)) return;
  requestAnimationFrame(() => {
    const below = bar.getBoundingClientRect().bottom;
    const box = target.getBoundingClientRect();
    if (box.height > 0 && box.top < below) window.scrollBy(0, box.top - below - 8);
  });
}

function TypeForm({ type }: { type: TypeDefinition | undefined }) {
  const f = useTypeForm(type);
  const title = type === undefined ? "Add a type" : `${type.icon} ${type.name}`;
  // The pinned bar's height, followed as its line, its buttons or a refusal wrap: what the keyboard brings into view stops just under it.
  const bar = useRef<HTMLDivElement>(null);
  // Whether the next focus is Tab's: a click into a text box, or a focus the page gives back, is left where it is.
  const byKeyboard = useRef(false);
  const [barHeight, setBarHeight] = useState(0);
  useLayoutEffect(() => {
    const el = bar.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setBarHeight(el.getBoundingClientRect().height));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <form
      aria-label={type === undefined ? "Add a type" : `Change ${type.name}`}
      onSubmit={f.submit}
      onKeyDownCapture={(e) => (byKeyboard.current = e.key === "Tab")}
      onPointerDownCapture={() => (byKeyboard.current = false)}
      onFocus={(e) => {
        // Only a focus that Tab or Shift+Tab moved: one the page gives back (after a refusal) never moves the window.
        if (byKeyboard.current) clearOfBar(bar.current, e.target);
        byKeyboard.current = false;
      }}
      data-screen="type"
      style={{ "--types-bar": `${barHeight + 8}px` } as CSSProperties}
      className="[&_button]:scroll-mb-2 [&_button]:scroll-mt-(--types-bar) [&_input]:scroll-mb-2 [&_input]:scroll-mt-(--types-bar) [&_pre]:scroll-mb-2 [&_pre]:scroll-mt-(--types-bar) [&_summary]:scroll-mb-2 [&_summary]:scroll-mt-(--types-bar) [&_textarea]:scroll-mb-2 [&_textarea]:scroll-mt-(--types-bar)"
    >
      {/* The pinned bar, as the Board's (95% and a blur), across the content's whole width: its line runs from the sidebar to the window's edge. */}
      <div ref={bar} className="sticky top-0 z-20 -mx-8 -mt-6 mb-6 border-b border-line bg-canvas/95 px-8 pb-3 pt-6 backdrop-blur">
        <div className="max-w-4xl">
          <Crumbs name={type === undefined ? "New type" : type.name} />
          <div className="mt-1 flex flex-wrap items-end gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-60">
              <h1 className={`text-2xl font-semibold tracking-tight text-ink-strong ${WRAP}`}>{title}</h1>
              <p className="mt-0.5 text-sm text-ink-muted">
                {type === undefined
                  ? "A type of your own: its agent follows your phases."
                  : `Hands back ${type.handsBack === "doc" ? `a doc titled "${type.docTitle}"` : "a pull request"}. ${type.phases.length} ${type.phases.length === 1 ? "phase" : "phases"}.`}
              </p>
            </div>
            <Actions f={f} type={type} />
          </div>
          {/* A refusal sits in the pinned bar, under the buttons that caused it, so it is seen however far the form is scrolled. */}
          {f.refusal !== null && (
            <p role="alert" className="mt-3 max-h-[20vh] overflow-y-auto rounded-(--radius-control) border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-danger-ink [overflow-wrap:anywhere]">
              {(f.refusal as Error).message}
            </p>
          )}
        </div>
      </div>
      <div className="max-w-4xl">
        <div className="flex flex-col gap-8">
          <fieldset disabled={f.busy} className="contents">
            <section>
              <SectionHeading>About</SectionHeading>
              <div className="card @container">
                <Row label="Name" hint="Lower-case letters, digits and dashes. A type is not renamed." htmlFor="type-name">
                  {type === undefined ? (
                    <input id="type-name" className="field h-8 w-full max-w-72 py-1 font-mono" value={f.newName} onChange={(e) => f.setNewName(e.target.value)} />
                  ) : (
                    <input id="type-name" className="field h-8 w-full max-w-72 bg-lane py-1 font-mono text-ink-muted" value={type.name} readOnly />
                  )}
                </Row>
                <Row label="Icon" htmlFor="type-icon">
                  <input id="type-icon" className="field h-8 w-20 py-1 text-center text-lg" value={f.draft.icon} placeholder="🧩" onChange={(e) => f.set({ icon: e.target.value })} />
                </Row>
                <Row label="Summary" hint="One line saying what the type is for." htmlFor="type-summary">
                  <input id="type-summary" className="field h-8 w-full py-1" value={f.draft.summary} onChange={(e) => f.set({ summary: e.target.value })} />
                </Row>
                <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1 px-4 py-3 @lg:grid-cols-[12rem_minmax(0,1fr)] @lg:gap-y-0">
                  <span id="hands-back" className="text-[13px] font-medium text-ink">Hands back</span>
                  <div role="radiogroup" aria-labelledby="hands-back" className="min-w-0">
                    <HandsBackField f={f} />
                  </div>
                </div>
              </div>
            </section>
            <section>
              <SectionHeading about="what its agent reads first, in Markdown">Opening text</SectionHeading>
              <textarea
                aria-label="Opening text"
                className="field max-h-[32rem] min-h-28 w-full font-mono text-[13px] [field-sizing:content]"
                value={f.draft.opening}
                onChange={(e) => f.set({ opening: e.target.value })}
              />
            </section>
            <section>
              <SectionHeading count={f.draft.phases.length} about="in order; its agent works through them one by one">Phases</SectionHeading>
              <Phases f={f} />
            </section>
          </fieldset>
        </div>
        {type !== undefined && (
          <details className="group/ins mt-10">
            <summary className="mb-2 flex cursor-pointer list-none items-center gap-2 rounded-(--radius-control) [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden="true" className="size-4 text-ink-muted transition-transform group-open/ins:rotate-90" />
              <h2 className="text-base font-semibold text-ink-strong">Instructions its agent gets</h2>
              <span className="text-sm text-ink-muted">as saved</span>
            </summary>
            <Instructions type={type} />
          </details>
        )}
      </div>
    </form>
  );
}
