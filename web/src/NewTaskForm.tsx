import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { createTask, dirsQuery, levelSettingsQuery, settingsQuery, typesQuery, type ProjectSummary, type TaskChanged } from "./api.js";
import { DEFAULT_PRIORITY } from "../../src/core/priority.js";
import { PRIORITY_CHOICES } from "./PriorityMark.js";
import { taskNames, TaskNamesField } from "./TaskNamesField.js";

const FIELD = "rounded border border-slate-300 bg-white px-2 py-1 text-sm";

/**
 * The form behind the board's New task button, what `attn task create` takes:
 * a title (optional: a short name for the board; without one the first line of the description
 * serves, cut), the description (Markdown), the project (`project`, the board's, to begin with),
 * the directory (suggested from the project's earlier tasks), a model (optional), a type
 * (required: none is chosen to begin with) and the tasks it depends on (optional), and whether it starts in Ready or Backlog. A refusal by the daemon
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
  const [priority, setPriority] = useState<string>(DEFAULT_PRIORITY);
  const [type, setType] = useState("");
  const types = useQuery(typesQuery).data ?? [];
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
  const { onBusy } = props;
  const create = useMutation({
    mutationFn: () =>
      createTask({
        ...(title.trim() !== "" && { title: title.trim() }),
        description,
        dir,
        project,
        ...(model.trim() !== "" && { model: model.trim() }),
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
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && description.trim() !== "" && dir.trim() !== "") create.mutate();
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        Title (optional)
        <input
          className={FIELD}
          placeholder="A short name for the board; default: the first line of the description"
          value={title}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Description (Markdown)
        <textarea
          className={`${FIELD} min-h-48 font-mono`}
          value={description}
          disabled={busy}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 text-sm">
          Project
          <select className={FIELD} value={project} disabled={busy} onChange={(e) => setProject(e.target.value)}>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-80 flex-1 flex-col gap-1 text-sm">
          Directory
          <input
            className={`${FIELD} font-mono`}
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
        <label className="flex flex-col gap-1 text-sm">
          Model (optional)
          <input className={FIELD} placeholder="default" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Priority
          <select className={FIELD} value={priority} disabled={busy} onChange={(e) => setPriority(e.target.value)}>
            {PRIORITY_CHOICES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Type
          <select className={FIELD} value={type} required disabled={busy} onChange={(e) => setType(e.target.value)}>
            <option value="" disabled>
              Choose a type
            </option>
            {types.map((t) => (
              <option key={t.name} value={t.name}>
                {t.icon} {t.name} (hands back {t.handsBack})
              </option>
            ))}
          </select>
        </label>
        {/* Not inside its label: a click on a suggestion would be a click on the label. */}
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={dependsOnId}>Depends on (optional)</label>
          <TaskNamesField
            id={dependsOnId}
            className={`${FIELD} font-mono`}
            value={dependsOn}
            onChange={setDependsOn}
            project={project}
            disabled={busy}
          />
        </div>
      </div>
      <fieldset className="flex gap-4 text-sm" disabled={busy}>
        <legend className="mb-1">Starts in</legend>
        <label className="flex items-center gap-1">
          <input type="radio" name="state" checked={state === "backlog"} onChange={() => setState("backlog")} />
          Backlog
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="state" checked={state === "ready"} onChange={() => setState("ready")} />
          Ready (an agent starts on it)
        </label>
      </fieldset>
      <div className="flex gap-2">
        <button
          type="submit"
          className={`${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`}
          disabled={busy || description.trim() === "" || dir.trim() === "" || type === ""}
        >
          Create task
        </button>
        <button type="button" className={PLAIN} disabled={busy} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
      {create.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {create.error.message}
        </p>
      )}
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
    // jsdom has no showModal: there the dialog is only marked open.
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }, []);
  const close = () => {
    if (!busy) props.onCancel();
  };
  return (
    <dialog
      ref={ref}
      aria-label="New task"
      data-new-task
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-3xl overflow-hidden rounded-lg border border-slate-300 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="flex max-h-[90vh] flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-5 py-3">
          <h2 className="flex-1 text-lg font-semibold">New task</h2>
          <button type="button" className={PLAIN} aria-label="Close" title="Close (Esc)" disabled={busy} onClick={close}>
            ✕
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4">
          <NewTaskForm {...props} onBusy={setBusy} />
        </div>
      </div>
    </dialog>
  );
}
