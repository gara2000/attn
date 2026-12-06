import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { createTask, dirsQuery, typesQuery, type ProjectSummary, type TaskChanged } from "./api.js";
import { taskNames, TaskNamesField } from "./TaskNamesField.js";

const FIELD = "rounded border border-slate-300 bg-white px-2 py-1 text-sm";

/**
 * The form behind the board's New task button, what `switch task create` takes:
 * a title (optional: a short name for the board; without one the first line of the description
 * serves, cut), the description (Markdown), the project (`project`, the board's, to begin with),
 * the directory (suggested from the project's earlier tasks), a model (optional), a type
 * (required: none is chosen to begin with) and the tasks it depends on (optional), and whether it starts in Ready (the default) or Backlog. A refusal by the daemon
 * is shown as it was said, and what was typed stays.
 */
export function NewTaskForm(props: {
  projects: ProjectSummary[];
  project: string;
  onCreated: (task: TaskChanged) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [project, setProject] = useState(props.project);
  const [dir, setDir] = useState("");
  const [model, setModel] = useState("");
  const [type, setType] = useState("");
  const types = useQuery(typesQuery).data ?? [];
  const [dependsOn, setDependsOn] = useState("");
  const [state, setState] = useState<"backlog" | "ready">("ready");
  const suggestions = useQuery(dirsQuery(project)).data ?? [];
  const listId = useId();
  const dependsOnId = useId();
  const create = useMutation({
    mutationFn: () =>
      createTask({
        ...(title.trim() !== "" && { title: title.trim() }),
        description,
        dir,
        project,
        ...(model.trim() !== "" && { model: model.trim() }),
        type,
        state,
        ...(taskNames(dependsOn).length > 0 && { dependsOn: taskNames(dependsOn) }),
      }),
    onSuccess: (task) => {
      props.onCreated(task);
      return queryClient.invalidateQueries();
    },
  });
  const busy = create.isPending;
  const names = props.projects.map((p) => p.name);
  if (!names.includes(project)) names.push(project);

  return (
    <form
      aria-label="New task"
      className="mb-6 flex max-w-3xl flex-col gap-3 rounded border border-slate-300 bg-slate-50 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && description.trim() !== "" && dir.trim() !== "") create.mutate();
      }}
    >
      <h2 className="text-base font-semibold">New task</h2>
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
