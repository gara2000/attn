import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { BUTTON, PLAIN } from "./MessageBox.js";
import {
  addProject,
  allProjectsQuery,
  archiveProject,
  removeProject,
  renameProject,
  restoreProject,
  type ProjectDetail,
} from "./api.js";
import { age, useNow } from "./BoardView.js";

const PRIMARY = `${BUTTON} border-sky-700 bg-sky-700 text-white hover:bg-sky-800`;
const DANGER = `${BUTTON} border-red-700 bg-red-700 text-white hover:bg-red-800`;
const INPUT = "rounded border border-slate-300 bg-white px-2 py-1 font-mono text-sm";

/** The rule for a project's name, as the core checks it. */
export const NAME_RULE = "1 to 32 lowercase letters, digits and hyphens";

type Request = { action: "archive" | "restore" | "remove" } | { action: "rename"; name: string };

function perform(name: string, request: Request): Promise<unknown> {
  switch (request.action) {
    case "archive":
      return archiveProject(name);
    case "restore":
      return restoreProject(name);
    case "remove":
      return removeProject(name);
    case "rename":
      return renameProject(name, request.name);
  }
}

/**
 * One project and what can be done to it, each the same as a `attn project`
 * command: rename; archive (active) or restore (archived); delete. The default
 * project is only renamed. Archiving and deleting ask for confirmation in the
 * page; a refusal by the daemon is shown as it was said.
 */
function ProjectRow({ project, now }: { project: ProjectDetail; now: number }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"idle" | "rename" | "archive" | "remove">("idle");
  const [newName, setNewName] = useState("");
  const action = useMutation({
    mutationFn: (request: Request) => perform(project.name, request),
    onSuccess: () => {
      setMode("idle");
      // Every screen that offers projects reads again at once; the daemon's event would follow anyway.
      return queryClient.invalidateQueries();
    },
  });
  const busy = action.isPending;
  const { name } = project;
  const archived = project.archivedAt !== null;
  const start = (next: typeof mode) => {
    action.reset();
    setNewName(name);
    setMode(next);
  };
  const cancel = (
    <button type="button" className={PLAIN} disabled={busy} onClick={() => setMode("idle")}>
      Cancel
    </button>
  );

  const controls = () => {
    if (mode === "rename") {
      return (
        <form
          aria-label={`Rename ${name}`}
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate({ action: "rename", name: newName.trim() });
          }}
        >
          <input
            aria-label="New name"
            className={INPUT}
            value={newName}
            disabled={busy}
            autoFocus
            onChange={(e) => setNewName(e.target.value)}
          />
          <button type="submit" className={PRIMARY} disabled={busy || newName.trim() === "" || newName.trim() === name}>
            Rename
          </button>
          {cancel}
        </form>
      );
    }
    if (mode === "archive" || mode === "remove") {
      return (
        <div role="group" aria-label={`Confirm ${mode === "archive" ? "archiving" : "deleting"} ${name}`} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">
            {mode === "archive"
              ? `Archive ${name}? It and its tasks are hidden until it is restored.`
              : `Delete ${name}? This cannot be undone.`}
          </span>
          <button type="button" className={DANGER} disabled={busy} onClick={() => action.mutate({ action: mode })}>
            {mode === "archive" ? "Yes, archive" : "Yes, delete"}
          </button>
          {cancel}
        </div>
      );
    }
    return (
      <div role="group" aria-label={`Actions for ${name}`} className="flex flex-wrap items-center gap-2">
        <button type="button" className={PLAIN} disabled={busy} onClick={() => start("rename")}>
          Rename…
        </button>
        {archived ? (
          <button type="button" className={PLAIN} disabled={busy} onClick={() => action.mutate({ action: "restore" })}>
            Restore
          </button>
        ) : (
          !project.isDefault && (
            <button type="button" className={PLAIN} disabled={busy} onClick={() => start("archive")}>
              Archive
            </button>
          )
        )}
        {!project.isDefault && (
          <button type="button" className={PLAIN} disabled={busy} onClick={() => start("remove")}>
            Delete
          </button>
        )}
      </div>
    );
  };

  return (
    <li data-project={name} className="flex flex-col gap-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="font-mono font-medium">{name}</span>
        {project.isDefault && (
          <span data-field="default" title="Tasks created without a project go here" className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
            default
          </span>
        )}
        {archived ? (
          <span data-field="archived" className="text-xs text-slate-500">
            archived{" "}
            <time dateTime={project.archivedAt!} title={new Date(project.archivedAt!).toLocaleString()}>
              {age(project.archivedAt!, now)}
            </time>{" "}
            ago
          </span>
        ) : (
          <>
            <span data-field="open" className="text-xs text-slate-500">
              {project.openTasks} open
            </span>
            <Link className="text-sm text-sky-700 underline" to={{ pathname: "/", search: `?project=${encodeURIComponent(name)}` }}>
              Board
            </Link>
            <Link className="text-sm text-sky-700 underline" to={{ pathname: "/docs", search: `?project=${encodeURIComponent(name)}` }}>
              Docs
            </Link>
            <Link className="text-sm text-sky-700 underline" to={{ pathname: "/settings", search: `?project=${encodeURIComponent(name)}` }}>
              Settings
            </Link>
          </>
        )}
        <span className="flex-1" />
        {controls()}
      </div>
      {action.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {action.error.message}
        </p>
      )}
    </li>
  );
}

/** The form that adds a project: its name, kept when the daemon refuses it. */
function NewProjectForm() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: (typed: string) => addProject(typed),
    onSuccess: () => {
      setName("");
      return queryClient.invalidateQueries();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate(name.trim());
  };
  return (
    <form aria-label="New project" className="mb-6 flex max-w-4xl flex-col gap-2" onSubmit={submit}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          Name
          <input className={INPUT} value={name} disabled={add.isPending} placeholder="my-project" onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit" className={PRIMARY} disabled={add.isPending || name.trim() === ""}>
          Add project
        </button>
        <span className="text-xs text-slate-500">{NAME_RULE}.</span>
      </div>
      {add.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {add.error.message}
        </p>
      )}
    </form>
  );
}

/**
 * The Projects screen, at `/projects`: every project, the active ones then the
 * archived ones, with the form that adds one and each project's actions.
 */
export function ProjectsView() {
  const projects = useQuery(allProjectsQuery);
  const now = useNow();
  const list = (label: string, shown: ProjectDetail[]) => (
    <ul aria-label={label} className="flex max-w-4xl flex-col divide-y divide-slate-200 rounded border border-slate-200">
      {shown.map((p) => (
        // Keyed by name: a renamed project is a new row, so nothing typed for the old name lingers.
        <ProjectRow key={p.name} project={p} now={now} />
      ))}
    </ul>
  );
  const active = (projects.data ?? []).filter((p) => p.archivedAt === null);
  const archived = (projects.data ?? []).filter((p) => p.archivedAt !== null);
  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Projects</h1>
      <NewProjectForm />
      {projects.data !== undefined ? (
        <>
          {list("Active projects", active)}
          {archived.length > 0 && (
            <section aria-label="Archived" className="mt-8">
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-600">Archived</h2>
              {list("Archived projects", archived)}
            </section>
          )}
        </>
      ) : projects.error !== null ? (
        <p className="text-red-600">Could not read the projects: {projects.error.message}</p>
      ) : (
        <p className="text-slate-500">Loading…</p>
      )}
    </section>
  );
}
