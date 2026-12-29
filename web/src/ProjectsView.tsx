import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "react-router";
import {
  Archive,
  ArchiveRestore,
  FileText,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings2,
  SquareKanban,
  Trash2,
  X,
} from "lucide-react";
import {
  addProject,
  allProjectsQuery,
  archiveProject,
  asksQuery,
  removeProject,
  renameProject,
  restoreProject,
  type ProjectDetail,
} from "./api.js";
import { age, useNow } from "./BoardView.js";
import { useDismiss } from "./TaskActions.js";

/** The rule for a project's name, as the core checks it. */
export const NAME_RULE = "1 to 32 lowercase letters, digits and hyphens";

type Request =
  | { action: "archive" | "restore" | "remove" }
  | { action: "rename"; name: string };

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

/** One project's request, each the same as a `sameboard project` command; every screen that offers projects reads again after it. */
function useProjectAction(name: string, done?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    // Keyed by the project, so its whole row knows a request of its own runs (`useRowBusy`).
    mutationKey: ["project", name],
    mutationFn: (request: Request) => perform(name, request),
    onSuccess: () => {
      done?.();
      return queryClient.invalidateQueries();
    },
  });
}

/** Whether a request about this project runs: its row's controls are disabled meanwhile, as today's whole row was. */
function useRowBusy(name: string): boolean {
  return useIsMutating({ mutationKey: ["project", name] }) > 0;
}

/** Asks waiting per project, counted as the sidebar counts them (from `/api/asks`, which the page already reads). */
function useWaiting(): Map<string, number> {
  const asks = useQuery(asksQuery).data ?? [];
  const by = new Map<string, number>();
  for (const a of asks) by.set(a.project, (by.get(a.project) ?? 0) + 1);
  return by;
}

/**
 * The dialog that adds a project, mounted while open, as New task's (`NewTaskDialog`): its name, kept when the daemon refuses it;
 * closed on success, by Close, Cancel or Escape, the focus going back to the New project button.
 */
function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: (typed: string) => addProject(typed),
    onSuccess: () => {
      onClose();
      return queryClient.invalidateQueries();
    },
  });
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    // jsdom has no showModal: there the dialog is only marked open.
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    dialog.querySelector<HTMLElement>("form input")?.focus();
    return () => opener?.focus();
  }, []);
  const close = () => {
    if (!add.isPending) onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate(name.trim());
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby="new-project-title"
      data-new-project
      className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-(--radius-card) border border-line bg-raised p-0 text-ink shadow-raised backdrop:bg-ink-strong/50"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <form aria-label="New project" onSubmit={submit}>
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <h2
            id="new-project-title"
            className="flex-1 text-lg font-semibold text-ink-strong"
          >
            New project
          </h2>
          <button
            type="button"
            aria-label="Close"
            title="Close"
            onClick={close}
            className="btn btn-quiet size-7 p-0"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        <div className="flex flex-col gap-1.5 px-5 py-4">
          <label
            htmlFor="new-project-name"
            className="text-[13px] font-medium text-ink"
          >
            Name
          </label>
          <input
            id="new-project-name"
            className="field font-mono"
            value={name}
            placeholder="my-project"
            disabled={add.isPending}
            onChange={(e) => setName(e.target.value)}
          />
          <p className="text-xs text-ink-muted">{NAME_RULE}.</p>
          {add.error !== null && (
            <p role="alert" className="text-[13px] text-danger-ink">
              {add.error.message}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button
            type="button"
            className="btn"
            disabled={add.isPending}
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={add.isPending || name.trim() === ""}
          >
            Add project
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A project's name with its swatch, as the sidebar draws it, and the default's mark. */
function ProjectName({ project }: { project: ProjectDetail }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className={`project-swatch ${project.archivedAt !== null ? "project-swatch-all" : ""}`}
      >
        {project.name.slice(0, 1).toUpperCase()}
      </span>
      <span
        className="truncate text-sm font-medium text-ink-strong"
        title={project.name}
      >
        {project.name}
      </span>
      {project.isDefault && (
        <span
          data-field="default"
          title="Tasks created without a project go here"
          className="chip chip-plain"
        >
          default
        </span>
      )}
    </span>
  );
}

/** The rename in the name's cell: the field starting from the name, Rename (refused while empty or unchanged), Cancel. */
function RenameForm({
  project,
  onDone,
}: {
  project: ProjectDetail;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState(project.name);
  const action = useProjectAction(project.name, onDone);
  const busy = useRowBusy(project.name);
  return (
    <form
      aria-label={`Rename ${project.name}`}
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        action.mutate({ action: "rename", name: typed.trim() });
      }}
    >
      <input
        aria-label="New name"
        className="field h-8 w-48 py-1 font-mono"
        value={typed}
        autoFocus
        disabled={busy}
        onChange={(e) => setTyped(e.target.value)}
      />
      <button
        type="submit"
        className="btn btn-primary h-8"
        disabled={busy || typed.trim() === "" || typed.trim() === project.name}
      >
        Rename
      </button>
      <button
        type="button"
        className="btn btn-quiet h-8"
        disabled={busy}
        onClick={onDone}
      >
        Cancel
      </button>
      {action.error !== null && (
        <p role="alert" className="w-full text-[13px] text-danger-ink">
          {action.error.message}
        </p>
      )}
    </form>
  );
}

/**
 * A project's ⋯ and its popover "Actions for <name>": Rename…, Archive… (active, not the default), Delete… (not the default).
 * Archive and Delete confirm inside the popover, Cancel first and focused; a refusal shows there, as the daemon said it.
 * A refusal shows in the popover while it is open; the row keeps it under itself (`Refusal`) once the popover is closed.
 * The request, the open state and the refusal belong to the row, which outlives the popover.
 */
function ProjectMenu({
  project,
  open,
  setOpen,
  action,
  onRename,
}: {
  project: ProjectDetail;
  open: boolean;
  setOpen: (open: boolean) => void;
  action: ReturnType<typeof useProjectAction>;
  onRename: () => void;
}) {
  const [confirm, setConfirm] = useState<"archive" | "remove" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  // Where the focus goes when the confirmation closes by Cancel: back to the action that opened it.
  const back = useRef<"archive" | "remove" | null>(null);
  const busy = useRowBusy(project.name);
  // The focus moves by effects, not `autoFocus`: in Chromium a click on the button that goes away left it on the page.
  useEffect(() => {
    if (confirm !== null) cancel.current?.focus();
    else if (back.current === "archive") archiveButton.current?.focus();
    else if (back.current === "remove") deleteButton.current?.focus();
    back.current = null;
  }, [confirm]);
  // Not closed while its request runs, so its refusal, when one comes, is shown where it was asked for.
  const close = () => {
    if (busy) return;
    setOpen(false);
    setConfirm(null);
    trigger.current?.focus();
  };
  const ask = (which: "archive" | "remove") => {
    action.reset();
    setConfirm(which);
  };
  useDismiss(open, close, root);
  const { name } = project;
  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label={`Menu of ${name}`}
        title={`Menu of ${name}`}
        aria-expanded={open}
        disabled={busy}
        onClick={() => (open ? close() : setOpen(true))}
        className="menu-btn grid size-7 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-sunken hover:text-ink-strong"
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>
      {open && (
        <div role="group" aria-label={`Actions for ${name}`} className="popover absolute right-0 top-8 z-30 w-64 p-1">
          <p className="px-2 pb-1 pt-1.5 text-xs font-medium text-ink-muted">
            Actions for {name}
          </p>
          {confirm !== null ? (
            <div
              role="group"
              aria-label={`Confirm ${confirm === "archive" ? "archiving" : "deleting"} ${name}`}
              className="flex flex-col gap-2 px-2 pb-2 pt-1"
            >
              <p className="text-[13px] text-ink">
                {confirm === "archive"
                  ? `Archive ${name}? It and its tasks are hidden until it is restored.`
                  : `Delete ${name}? This cannot be undone.`}
              </p>
              <div className="flex justify-end gap-2">
                <button
                  ref={cancel}
                  type="button"
                  className="btn btn-quiet h-8"
                  disabled={busy}
                  onClick={() => {
                    back.current = confirm;
                    setConfirm(null);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-danger-fill h-8"
                  disabled={busy}
                  onClick={() => action.mutate({ action: confirm })}
                >
                  {confirm === "archive" ? "Yes, archive" : "Yes, delete"}
                </button>
              </div>
              {action.error !== null && (
                <p className="text-[13px] text-danger-ink">
                  {action.error.message}
                </p>
              )}
            </div>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-quiet menu-row"
                disabled={busy}
                onClick={() => {
                  action.reset();
                  setOpen(false);
                  onRename();
                }}
              >
                <Pencil aria-hidden="true" className="size-4" />
                Rename…
              </button>
              {project.archivedAt === null && !project.isDefault && (
                <button
                  ref={archiveButton}
                  type="button"
                  className="btn btn-quiet menu-row"
                  disabled={busy}
                  onClick={() => ask("archive")}
                >
                  <Archive aria-hidden="true" className="size-4" />
                  Archive…
                </button>
              )}
              {!project.isDefault && (
                <button
                  ref={deleteButton}
                  type="button"
                  className="btn btn-quiet btn-danger menu-row"
                  disabled={busy}
                  onClick={() => ask("remove")}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                  Delete…
                </button>
              )}
              {action.error !== null && (
                <p className="px-2 pb-1.5 pt-1 text-[13px] text-danger-ink">
                  {action.error.message}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Restore, at once, on an archived project; its refusal under it. */
function RestoreButton({ project }: { project: ProjectDetail }) {
  const action = useProjectAction(project.name);
  const busy = useRowBusy(project.name);
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        className="btn h-8"
        disabled={busy}
        onClick={() => action.mutate({ action: "restore" })}
      >
        <ArchiveRestore aria-hidden="true" className="size-4" />
        Restore
      </button>
      {action.error !== null && (
        <span
          role="alert"
          className="max-w-72 text-right text-[13px] text-danger-ink"
        >
          {action.error.message}
        </span>
      )}
    </span>
  );
}

const OPEN_IN = [
  ["Board", "/", SquareKanban],
  ["Docs", "/docs", FileText],
  ["Settings", "/settings", Settings2],
] as const;

/** Board, Docs and Settings of a project, as quiet links with their icons. */
function OpenIn({ name }: { name: string }) {
  return (
    <span className="flex items-center gap-0.5">
      {OPEN_IN.map(([label, path, Icon]) => (
        <Link
          key={label}
          className="inline-flex h-7 items-center gap-1.5 rounded-(--radius-control) px-2 text-[13px] font-medium text-ink-muted hover:bg-sunken hover:text-ink-strong"
          to={{
            pathname: path,
            search: `?project=${encodeURIComponent(name)}`,
          }}
          aria-label={label}
          title={`${label} of ${name}`}
        >
          <Icon aria-hidden="true" className="size-3.5" />
          {/* The words go when the table is narrower than 56 rem (a window under about 1240 px): the icons, their names and tooltips stay. */}
          <span className="hidden @4xl:inline">{label}</span>
        </Link>
      ))}
    </span>
  );
}

const HEAD = "h-8 px-4 text-left text-xs font-medium text-ink-muted";

/** One project's row: its name (or its rename), its counts, its links, Restore when archived, and its ⋯. */
function ProjectRow({
  project: p,
  archived,
  now,
  waiting,
}: {
  project: ProjectDetail;
  archived: boolean;
  now: number;
  waiting: number;
}) {
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Archive's and Delete's request is the row's, not the popover's: its refusal outlives the popover (`Refusal`).
  const action = useProjectAction(p.name, () => setMenuOpen(false));
  return (
    // A tbody of its own, so that the refusal is a second row under this one, across the table: it moves nothing of this row.
    // Under a 36 rem table (a window under about 880 px) the row wraps: its name and open count on a line; its waiting count, links and ⋯ under them.
    <tbody
      data-project={p.name}
      className="border-b border-line last:border-b-0"
    >
      <tr className="group align-top hover:bg-lane/60 @max-xl:flex @max-xl:flex-wrap @max-xl:items-center @max-xl:py-1.5">
        <td className="px-4 py-2.5 @max-xl:min-w-0 @max-xl:basis-[calc(100%-8rem)] @max-xl:grow @max-xl:px-3">
          {renaming ? (
            <RenameForm project={p} onDone={() => setRenaming(false)} />
          ) : (
            <ProjectName project={p} />
          )}
        </td>
        <td className="px-4 py-2.5 text-right tabular-nums text-ink @max-xl:order-1 @max-xl:px-3 @max-xl:py-1 @max-xl:text-left">
          {archived ? (
            <span data-field="archived" className="text-ink-muted">
              <time
                dateTime={p.archivedAt!}
                title={new Date(p.archivedAt!).toLocaleString()}
              >
                {age(p.archivedAt!, now)}
              </time>{" "}
              ago
            </span>
          ) : (
            <>
              <span data-field="open">{p.openTasks}</span>
              <span className="hidden text-ink-muted @max-xl:inline">
                {" "}
                open
              </span>
            </>
          )}
        </td>
        {/* Under a 36 rem table, a break: the waiting count, the links and the ⋯ go to the row's second line. */}
        {!archived && <td aria-hidden="true" className="hidden @max-xl:order-1 @max-xl:block @max-xl:h-0 @max-xl:basis-full @max-xl:p-0" />}
        {!archived && (
          <td className="px-4 py-2.5 text-right @max-xl:order-2 @max-xl:px-1 @max-xl:py-1">
            {waiting > 0 ? (
              <span data-field="waiting" className="count-pill count-pill-warn">
                {waiting}
              </span>
            ) : (
              <span className="text-ink-muted @max-xl:hidden">–</span>
            )}
          </td>
        )}
        {!archived && (
          <td className="px-2 py-1.5 @max-xl:order-2 @max-xl:ml-auto @max-xl:py-0.5">
            <OpenIn name={p.name} />
          </td>
        )}
        <td
          className={`px-3 py-1.5 @max-xl:order-3 @max-xl:px-2 ${archived ? "@max-xl:ml-auto" : ""}`}
        >
          <span className="flex items-center justify-end gap-1">
            {/* One mode per row, as today: while it is renamed, its Restore and its ⋯ give way to the rename form. */}
            {!renaming && archived && <RestoreButton project={p} />}
            {!renaming && (
              <ProjectMenu
                project={p}
                open={menuOpen}
                setOpen={setMenuOpen}
                action={action}
                onRename={() => setRenaming(true)}
              />
            )}
          </span>
        </td>
      </tr>
      {action.error !== null && (
        <tr>
          {/* One node that stays mounted from the refusal to the row's next action, so it is announced once: while the popover is open
            the popover shows the text and this one is only for screen readers; closed, it is the refusal, full width under the row. */}
          <td
            colSpan={archived ? 3 : 5}
            className={
              menuOpen ? "p-0" : "px-4 pb-2.5 pl-[3.25rem] @max-xl:pl-3"
            }
          >
            <p
              role="alert"
              className={menuOpen ? "sr-only" : "text-[13px] text-danger-ink"}
            >
              {action.error.message}
            </p>
          </td>
        </tr>
      )}
    </tbody>
  );
}

/** A table of projects, active or archived; a row's actions are its ⋯ (and Restore when archived). */
function ProjectTable({
  label,
  rows,
  archived,
  now,
}: {
  label: string;
  rows: ProjectDetail[];
  archived: boolean;
  now: number;
}) {
  const waiting = useWaiting();
  return (
    <div className="rounded-(--radius-card) border border-line bg-surface @container">
      <table aria-label={label} className="w-full border-collapse text-sm">
        <thead className="border-b border-line bg-lane @max-xl:hidden">
          <tr>
            <th className={`${HEAD} rounded-tl-(--radius-card)`}>Project</th>
            <th className={`${HEAD} w-28 text-right`}>
              {archived ? "Archived" : "Open tasks"}
            </th>
            {!archived && (
              <th className={`${HEAD} w-24 text-right`}>Waiting</th>
            )}
            {!archived && <th className={`${HEAD} w-28 @4xl:w-72`}>Open</th>}
            <th className={`${HEAD} w-32 rounded-tr-(--radius-card)`}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        {rows.map((p) => (
          // Keyed by name: a renamed project is a new row, so nothing typed for the old name lingers.
          <ProjectRow
            key={p.name}
            project={p}
            archived={archived}
            now={now}
            waiting={waiting.get(p.name) ?? 0}
          />
        ))}
      </table>
    </div>
  );
}

/**
 * The Projects screen, at `/projects`: the active projects as a table, then the archived ones as a second table,
 * with New project (a dialog) and each project's actions in its ⋯.
 */
export function ProjectsView() {
  const projects = useQuery(allProjectsQuery);
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const active = (projects.data ?? []).filter((p) => p.archivedAt === null);
  const archived = (projects.data ?? []).filter((p) => p.archivedAt !== null);
  return (
    <div className="max-w-5xl">
      <div className="mb-6 flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-strong">
            Projects
          </h1>
          <p className="mt-0.5 text-sm text-ink-muted">
            {projects.data === undefined
              ? "Every project, active and archived"
              : `${active.length} ${active.length === 1 ? "project" : "projects"}${archived.length > 0 ? `, ${archived.length} archived` : ""}`}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setAdding(true)}
        >
          <Plus aria-hidden="true" className="size-4" />
          New project
        </button>
      </div>
      {adding && <NewProjectDialog onClose={() => setAdding(false)} />}
      {projects.data !== undefined ? (
        <>
          <ProjectTable
            label="Active projects"
            rows={active}
            archived={false}
            now={now}
          />
          {archived.length > 0 ? (
            <section aria-label="Archived" className="mt-8">
              <div className="mb-2 flex items-baseline gap-2">
                <h2 className="text-base font-semibold text-ink-strong">
                  Archived
                </h2>
                <span className="count-pill self-center">
                  {archived.length}
                </span>
                <span className="text-sm text-ink-muted">
                  hidden from the Board and the sidebar until restored
                </span>
              </div>
              <ProjectTable
                label="Archived projects"
                rows={archived}
                archived
                now={now}
              />
            </section>
          ) : (
            <p className="mt-4 text-[13px] text-ink-muted">
              No archived projects.
            </p>
          )}
        </>
      ) : projects.error !== null ? (
        <p className="rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">
          Could not read the projects: {projects.error.message}
        </p>
      ) : (
        <p className="text-sm text-ink-muted">Loading…</p>
      )}
    </div>
  );
}
