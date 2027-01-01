import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownField } from "./MarkdownField.js";
import { useUnsaved } from "./LeaveGuard.js";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { createTask, dirsQuery, levelSettingsQuery, settingsQuery, typesQuery, type ProjectSummary, type TaskChanged } from "./api.js";
import { DEFAULT_PRIORITY, type Priority } from "../../src/core/priority.js";
import { PRIORITY_CHOICES, PRIORITY_MARK } from "./PriorityMark.js";
import { taskNames, TaskNamesField } from "./TaskNamesField.js";

const FIELD = "field w-full";
const LABEL = "flex flex-col gap-1.5 text-[13px] font-medium text-ink-strong";
const HINT = "font-normal text-ink-muted";

/**
 * The form behind the board's New task button, what `sameboard task create` takes:
 * a title (optional: a short name for the board; without one the first line of the description
 * serves, cut), the description (Markdown), the project (`project`, the board's, to begin with),
 * the directory (suggested from the project's earlier tasks), a model (optional), a type
 * (required: none is chosen to begin with), the priority (five chips, one click each) and the tasks it depends on (optional), and whether it starts in Ready or Backlog. A refusal by the daemon
 * is shown as it was said, and what was typed stays.
 * The state starts on the user's `task.start` (Ready while it loads, or without one); choosing
 * a project (the board's, at opening) fills the directory with its `project.dir`, when it has one.
 */
export function NewTaskForm(props: {
  projects: ProjectSummary[];
  project: string;
  onCreated: (task: TaskChanged) => void;
  onCancel: () => void;
  /** Told when a create starts and ends, so the dialog around the form does not close meanwhile. */
  onBusy?: (busy: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [project, setProject] = useState(props.project);
  const [dir, setDir] = useState("");
  const [model, setModel] = useState("");
  const [priority, setPriority] = useState<Priority>(DEFAULT_PRIORITY);
  const [type, setType] = useState("");
  const types = useQuery(typesQuery).data ?? [];
  // The developer's own type has no agent: no model, and Ready means theirs to start (ADR 0018). Read from the type's entry, never its name.
  const developer = types.find((t) => t.name === type)?.developer === true;
  const [dependsOn, setDependsOn] = useState("");
  const [chosenState, setState] = useState<"backlog" | "ready" | null>(null);
  const userSettings = useQuery(settingsQuery).data;
  const start = Array.isArray(userSettings) ? userSettings.find((r) => r.key === "task.start")?.value : undefined;
  const state = chosenState ?? (start === "backlog" ? "backlog" : "ready");
  const projectSettings = useQuery(levelSettingsQuery({ project })).data;
  const projectDir = Array.isArray(projectSettings) ? projectSettings.find((r) => r.key === "project.dir")?.value : undefined;
  // Filled once per choice of a project, when its settings come: what is typed after stays.
  const filledFor = useRef<string | null>(null);
  useEffect(() => {
    if (projectSettings === undefined || filledFor.current === project) return;
    filledFor.current = project;
    if (typeof projectDir === "string") setDir(projectDir);
  }, [project, projectSettings, projectDir]);
  const suggestions = useQuery(dirsQuery(project)).data ?? [];
  const listId = useId();
  const dependsOnId = useId();
  const priorityId = useId();
  const { onBusy } = props;
  // Leaving the page with a title or a description typed asks first.
  useUnsaved(title.trim() !== "" || description.trim() !== "");
  const create = useMutation({
    mutationFn: () =>
      createTask({
        ...(title.trim() !== "" && { title: title.trim() }),
        description,
        dir,
        project,
        ...(!developer && model.trim() !== "" && { model: model.trim() }),
        type,
        priority,
        state,
        ...(taskNames(dependsOn).length > 0 && { dependsOn: taskNames(dependsOn) }),
      }),
    onSuccess: (task) => {
      props.onCreated(task);
      return queryClient.invalidateQueries();
    },
  });
  const busy = create.isPending;
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  const names = props.projects.map((p) => p.name);
  if (!names.includes(project)) names.push(project);

  return (
    <form
      aria-label="New task"
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && description.trim() !== "" && dir.trim() !== "") create.mutate();
      }}
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-5">
        <label className={LABEL}>
          <span>
            Title <span className={HINT}>(optional)</span>
          </span>
          <input
            className={FIELD}
            placeholder="A short name for the board; default: the first line of the description"
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div className={LABEL}>
          <span>
            Description <span className={HINT}>(Markdown)</span>
          </span>
          <MarkdownField label="Description (Markdown)" className="field min-h-36" value={description} disabled={busy} onChange={setDescription} />
        </div>
        <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2">
          <label className={LABEL}>
            Project
            <select className={FIELD} value={project} disabled={busy} onChange={(e) => setProject(e.target.value)}>
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            Type
            <select className={FIELD} value={type} required disabled={busy} onChange={(e) => setType(e.target.value)}>
              <option value="" disabled>
                Choose a type
              </option>
              {types.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.icon} {t.name}{t.summary ? `: ${t.summary}` : ""} {t.developer === true ? "(you work it yourself)" : `(hands back ${t.handsBack})`}
                </option>
              ))}
            </select>
          </label>
          <label className={`${LABEL} sm:col-span-2`}>
            Directory
            <input
              className={`${FIELD} font-mono text-[13px]`}
              list={listId}
              placeholder="/path/to/the/work"
              value={dir}
              disabled={busy}
              onChange={(e) => setDir(e.target.value)}
            />
            <datalist id={listId} data-field="dir-suggestions">
              {suggestions.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </label>
          <div className={`${LABEL} sm:col-span-2`}>
            <span id={priorityId}>Priority</span>
            <PriorityPicker value={priority} labelId={priorityId} disabled={busy} onChange={setPriority} />
          </div>
          {!developer && (
            <label className={LABEL}>
              <span>
                Model <span className={HINT}>(optional)</span>
              </span>
              <input className={FIELD} placeholder="default" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} />
            </label>
          )}
          {/* Not inside its label: a click on a suggestion would be a click on the label. */}
          <div className={`${LABEL} sm:col-span-2`}>
            <label htmlFor={dependsOnId}>
              Depends on <span className={HINT}>(optional)</span>
            </label>
            <TaskNamesField
              id={dependsOnId}
              className={`${FIELD} font-mono text-[13px]`}
              value={dependsOn}
              onChange={setDependsOn}
              project={project}
              disabled={busy}
            />
          </div>
        </div>
        <fieldset className="flex flex-col gap-2 text-sm text-ink" disabled={busy}>
          <legend className="mb-1.5 text-[13px] font-medium text-ink-strong">Starts in</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="state" className="size-4 accent-accent" checked={state === "backlog"} onChange={() => setState("backlog")} />
            Backlog
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="state" className="size-4 accent-accent" checked={state === "ready"} onChange={() => setState("ready")} />
            {developer ? "Ready (you start it)" : "Ready (an agent starts on it)"}
          </label>
        </fieldset>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-6 py-3">
        {/* In the pinned footer, so a refusal is seen however short the window and wherever the body is scrolled. */}
        {create.error !== null && (
          <p role="alert" className="mr-auto min-w-0 flex-1 text-[13px] text-danger-ink [overflow-wrap:anywhere]">
            {create.error.message}
          </p>
        )}
        <button type="button" className={`${PLAIN} shrink-0 whitespace-nowrap`} disabled={busy} onClick={props.onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className={`${BUTTON} btn-primary shrink-0 whitespace-nowrap`}
          disabled={busy || description.trim() === "" || dir.trim() === "" || type === ""}
        >
          Create task
        </button>
      </div>
    </form>
  );
}

/**
 * The New task form over the board, in the browser's own modal `<dialog>`, as the doc viewer is:
 * the board dimmed behind and, by index.css, not scrolling; the form scrolls inside it.
 * ✕, Escape and Cancel close it (not while a create is on its way); a click on the backdrop does not,
 * so a stray click never loses what was typed.
 */
export function NewTaskDialog(props: Parameters<typeof NewTaskForm>[0]) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    // What had the focus (the New task button) gets it back when the dialog goes.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // jsdom has no showModal: there the dialog is only marked open.
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    // The focus goes in, to the first field, not to the Close button the browser would pick.
    dialog.querySelector<HTMLElement>("form input")?.focus();
    return () => opener?.focus();
  }, []);
  const close = () => {
    if (!busy) props.onCancel();
  };
  return (
    <dialog
      ref={ref}
      aria-label="New task"
      data-new-task
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-3xl overflow-hidden rounded-(--radius-card) border border-line bg-raised p-0 text-ink shadow-raised backdrop:bg-ink-strong/50"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="flex max-h-[90vh] flex-col">
        <header className="flex shrink-0 items-center gap-3 px-6 pb-1 pt-4">
          <h2 className="flex-1 text-lg font-semibold tracking-tight text-ink-strong">New task</h2>
          <button type="button" className="btn btn-quiet size-7 p-0" aria-label="Close" title="Close (Esc)" disabled={busy} onClick={close}>
            <X aria-hidden="true" className="size-4" />
          </button>
        </header>
        <NewTaskForm {...props} onBusy={setBusy} />
      </div>
    </dialog>
  );
}


/**
 * The priority as five chips, highest first, one click choosing a level: a radio group, the chosen chip
 * in its level's soft colour as on the Board's filter. Tab reaches the chosen chip alone; the arrows move
 * the choice, as a group of radios does.
 */
function PriorityPicker(props: { value: Priority; labelId: string; disabled: boolean; onChange: (p: Priority) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, by: number) => {
    const to = (from + by + PRIORITY_CHOICES.length) % PRIORITY_CHOICES.length;
    props.onChange(PRIORITY_CHOICES[to]!.value);
    refs.current[to]?.focus();
  };
  return (
    <div role="radiogroup" aria-labelledby={props.labelId} className="flex flex-wrap items-center gap-1.5">
      {PRIORITY_CHOICES.map(({ value, label }, i) => {
        const { icon: Icon, tone } = PRIORITY_MARK[value];
        const chosen = props.value === value;
        return (
          <button
            key={value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={chosen ? 0 : -1}
            data-priority={value}
            disabled={props.disabled}
            className={`level-chip items-center gap-1 px-3 ${chosen ? "is-chosen" : ""}`}
            onClick={() => props.onChange(value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") move(i, 1);
              else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(i, -1);
              else return;
              e.preventDefault();
            }}
          >
            <Icon aria-hidden="true" className={`size-3.5 ${tone}`} strokeWidth={2.5} />
            {label}
          </button>
        );
      })}
    </div>
  );
}
