import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { addType, changeType, removeType, typeDefinitionQuery, typesQuery, type TypeDefinition } from "./api.js";
import { TypeBadge } from "./TypeBadge.js";

const PRIMARY = "btn btn-primary";

/** The Types screen: the five built-in types (read only) and the developer's own, each opening its form. */
export function TypesView() {
  const types = useQuery(typesQuery);
  const list = types.data ?? [];
  const row = (t: (typeof list)[number]) => (
    <li key={t.name} data-type={t.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <TypeBadge type={t.name} icon={t.icon} />
      <span className="text-ink-muted">hands back {t.handsBack}</span>
      {t.summary !== null && t.summary !== undefined && <span className="min-w-0 flex-1 text-ink-muted">{t.summary}</span>}
      {t.custom === true ? (
        <Link className="ml-auto text-link underline underline-offset-2" to={`/types/${encodeURIComponent(t.name)}`}>
          Edit
        </Link>
      ) : (
        <span className="chip chip-plain ml-auto">built in</span>
      )}
    </li>
  );
  return (
    <div className="mx-auto max-w-3xl" data-screen="types">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-bold text-ink-strong">Types</h1>
        <Link className={PRIMARY} to="/types/new">
          Add a type
        </Link>
      </div>
      {types.isError && <p role="alert" className="mt-4 text-danger-ink">{(types.error as Error).message}</p>}
      <h2 className="mt-5 mb-1 text-xs font-medium text-ink-muted">Built into attn</h2>
      <ul className="card divide-y divide-line" aria-label="Built-in types">
        {list.filter((t) => t.custom !== true).map(row)}
      </ul>
      <h2 className="mt-6 mb-1 text-xs font-medium text-ink-muted">Your own</h2>
      <ul className="card divide-y divide-line" aria-label="Your own types">
        {list.filter((t) => t.custom === true).map(row)}
        {types.isSuccess && !list.some((t) => t.custom === true) && <li className="px-3 py-2 text-ink-muted">None yet.</li>}
      </ul>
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

/** The form that adds a type (`/types/new`) or changes one (`/types/<name>`), with its removal and the instructions its agent gets. */
export function TypeFormView() {
  const { name } = useParams();
  const existing = name !== undefined && name !== "new" ? name : undefined;
  const definition = useQuery({ ...typeDefinitionQuery(existing ?? ""), enabled: existing !== undefined });
  if (existing !== undefined && definition.isError) {
    return (
      <div className="mx-auto max-w-3xl">
        <p role="alert" className="text-danger-ink">{(definition.error as Error).message}</p>
        <Link className="text-link underline underline-offset-2" to="/types">Back to the types</Link>
      </div>
    );
  }
  if (existing !== undefined && definition.data === undefined) return <div className="mx-auto max-w-3xl text-ink-muted">Loading…</div>;
  // Keyed by the stored text, so the form starts again from what a save stored.
  return <TypeForm key={JSON.stringify(definition.data) ?? "new"} type={definition.data} />;
}

function TypeForm({ type }: { type: TypeDefinition | undefined }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [newName, setNewName] = useState("");
  const [draft, setDraft] = useState<Draft>(() => draftOf(type));
  const [confirming, setConfirming] = useState(false);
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
      // The list, the New task form and the filter read the cached types: they show this save at once.
      await queryClient.invalidateQueries();
      if (type === undefined) navigate(`/types/${encodeURIComponent(saved.name)}`);
    },
  });
  const remove = useMutation({
    mutationFn: () => removeType(type!.name),
    onSuccess: async () => {
      navigate("/types");
      await queryClient.invalidateQueries();
    },
  });
  const busy = save.isPending || remove.isPending;
  const refusal = save.error ?? remove.error;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    remove.reset();
    save.mutate();
  };

  return (
    <div className="mx-auto max-w-3xl" data-screen="type">
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" to="/types">
          Types
        </Link>
      </p>
      <h1 className="mt-1 text-lg font-bold text-ink-strong">{type === undefined ? "Add a type" : `${type.icon} ${type.name}`}</h1>
      <form aria-label={type === undefined ? "Add a type" : `Change ${type.name}`} className="card mt-4 flex flex-col gap-4 px-5 py-4" onSubmit={submit}>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium">Name</span>
          {type === undefined ? (
            <input className="field font-mono" value={newName} disabled={busy} onChange={(e) => setNewName(e.target.value)} />
          ) : (
            <input className="field font-mono" value={type.name} readOnly />
          )}
          <span className="text-xs text-ink-muted">Lower-case letters, digits and dashes. A type is not renamed.</span>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium">Icon</span>
          <input className="field w-24" value={draft.icon} placeholder="🧩" disabled={busy} onChange={(e) => set({ icon: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium">Summary</span>
          <input className="field" value={draft.summary} disabled={busy} onChange={(e) => set({ summary: e.target.value })} />
          <span className="text-xs text-ink-muted">One line saying what the type is for.</span>
        </label>
        <fieldset className="flex flex-col gap-1" disabled={busy}>
          <legend className="text-sm font-medium">Hands back</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="hands-back" checked={draft.handsBack === "pull-request"} onChange={() => set({ handsBack: "pull-request" })} />A pull request
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="hands-back" checked={draft.handsBack === "doc"} onChange={() => set({ handsBack: "doc" })} />A doc
          </label>
          {draft.handsBack === "doc" && (
            <label className="mt-1 flex flex-col gap-1">
              <span className="text-sm font-medium">Doc title</span>
              <input className="field" value={draft.docTitle} onChange={(e) => set({ docTitle: e.target.value })} />
            </label>
          )}
        </fieldset>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium">Opening text</span>
          <textarea className="field min-h-24 font-mono" value={draft.opening} disabled={busy} onChange={(e) => set({ opening: e.target.value })} />
        </label>
        <fieldset className="flex flex-col gap-3" disabled={busy}>
          <legend className="text-sm font-medium">Phases</legend>
          {draft.phases.map((phase, i) => (
            <div key={phase.key} role="group" aria-label={`Phase ${i + 1}`} className="card flex flex-col gap-2 px-3 py-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{i + 1}.</span>
                <input aria-label={`Title of phase ${i + 1}`} className="field min-w-0 flex-1" value={phase.title} onChange={(e) => setPhase(i, { title: e.target.value })} />
                <button type="button" className="btn btn-quiet" aria-label={`Move phase ${i + 1} up`} disabled={i === 0} onClick={() => movePhase(i, -1)}>
                  <ArrowUp aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-label={`Move phase ${i + 1} down`}
                  disabled={i === draft.phases.length - 1}
                  onClick={() => movePhase(i, 1)}
                >
                  <ArrowDown aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  className="btn btn-quiet btn-danger"
                  aria-label={`Remove phase ${i + 1}`}
                  onClick={() => set({ phases: draft.phases.filter((_, j) => j !== i) })}
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>
              <textarea aria-label={`Text of phase ${i + 1}`} className="field min-h-24 font-mono" value={phase.text} onChange={(e) => setPhase(i, { text: e.target.value })} />
            </div>
          ))}
          <div>
            <button type="button" className="btn" onClick={() => set({ phases: [...draft.phases, blankPhase()] })}>
              <Plus aria-hidden="true" className="size-4" />
              Add a phase
            </button>
          </div>
        </fieldset>
        {refusal !== null && (
          <p role="alert" className="text-danger-ink">
            {(refusal as Error).message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={PRIMARY} disabled={busy}>
            {type === undefined ? "Add the type" : "Save"}
          </button>
          {type !== undefined &&
            (confirming ? (
              <>
                <span className="text-sm">Remove {type.name}?</span>
                <button
                  type="button"
                  className="btn btn-danger-fill"
                  disabled={busy}
                  onClick={() => {
                    save.reset();
                    remove.mutate(undefined, { onSettled: () => setConfirming(false) });
                  }}
                >
                  Yes, remove
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setConfirming(true)}>
                Remove
              </button>
            ))}
        </div>
      </form>
      {type !== undefined && (
        <section aria-label="Instructions" className="mt-6">
          <h2 className="mb-1 text-sm font-medium">Instructions its agent gets</h2>
          <p className="mb-2 text-xs text-ink-muted">As saved: what `attn type show {type.name} --instructions` prints.</p>
          <pre data-field="instructions" className="card overflow-x-auto whitespace-pre-wrap px-4 py-3 font-mono text-xs">
            {type.instructions}
          </pre>
        </section>
      )}
    </div>
  );
}
