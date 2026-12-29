import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Bot, ChevronRight, FileText, Folder, ListTree, SquarePen, User } from "lucide-react";
import { docsQuery, isNotFound, projectsQuery, type DocSummary, type ProjectSummary } from "./api.js";
import { age, useNow } from "./BoardView.js";
import { FULL_BLEED } from "./shell.js";

/** Who last wrote a doc, as the page says it. */
export const writer = (writtenBy: DocSummary["writtenBy"]) => (writtenBy === "agent" ? "an agent" : "you");

/**
 * A doc's full name, `<folder>/<title>`, or the title alone (as the core's `docName`): "Written lately" and the tree's
 * tooltip show it, and the doc's heading writes it the same way, its folder muted; under its folder's row in the tree
 * a doc is named by its title alone.
 */
export const docName = (doc: { title: string; folder: string | null }) =>
  doc.folder === null ? doc.title : `${doc.folder}/${doc.title}`;

/**
 * A project's own docs grouped by folder, as `sameboard doc list` orders them: those
 * with no folder first, then each folder in alphabetical order; each group keeps
 * the order it is given (most recently written first).
 */
export function byFolder(docs: DocSummary[]): { folder: string | null; docs: DocSummary[] }[] {
  const groups = new Map<string | null, DocSummary[]>();
  for (const doc of docs) groups.set(doc.folder, [...(groups.get(doc.folder) ?? []), doc]);
  return [...groups.keys()]
    .sort((a, b) => (a === null ? -1 : b === null ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map((folder) => ({ folder, docs: groups.get(folder)! }));
}

/** A project's task docs grouped by task, the task written in last first; each group most recently written first. */
export function byTask(docs: DocSummary[]): { task: { id: number; title: string }; docs: DocSummary[] }[] {
  const groups = new Map<number, { task: { id: number; title: string }; docs: DocSummary[] }>();
  for (const doc of docs) {
    if (doc.task === null) continue;
    const group = groups.get(doc.task.id) ?? { task: doc.task, docs: [] };
    group.docs.push(doc);
    groups.set(doc.task.id, group);
  }
  return [...groups.values()];
}

/** The project the Docs screens show: the one in the address, else the default project (an empty name counts as none). */
export function chosenProject(projects: ProjectSummary[] | undefined, named: string | null): string | undefined {
  return named !== null && named !== "" ? named : projects?.find((p) => p.isDefault)?.name;
}

/** "12 docs: 8 of the project in 3 folders, 4 written for 3 tasks", or "No docs yet". */
export function countLine(docs: DocSummary[]): string {
  if (docs.length === 0) return "No docs yet";
  const own = docs.filter((d) => d.task === null);
  const folders = new Set(own.flatMap((d) => (d.folder === null ? [] : [d.folder]))).size;
  const tasks = byTask(docs).length;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const parts = [`${own.length} of the project${folders > 0 ? ` in ${plural(folders, "folder")}` : ""}`];
  if (tasks > 0) parts.push(`${docs.length - own.length} written for ${plural(tasks, "task")}`);
  return `${plural(docs.length, "doc")}: ${parts.join(", ")}`;
}

/** A doc's age in the tree: "5 min" shown, "5 min ago" read, the full date on hover. */
function TreeAge({ iso, now }: { iso: string; now: number }) {
  const shown = age(iso, now);
  return (
    <time className="tabular-nums" dateTime={iso} title={new Date(iso).toLocaleString()}>
      {shown}
      {shown !== "now" && <span className="sr-only"> ago</span>}
    </time>
  );
}

/** One doc of the tree: its title, then who last wrote it (an icon, the words for screen readers) and its age. */
function TreeDoc({ doc, current, now, nested, onPick }: { doc: DocSummary; current?: number; now: number; nested: boolean; onPick?: (doc: number) => void }) {
  const here = doc.id === current;
  const Writer = doc.writtenBy === "agent" ? Bot : User;
  return (
    <li data-doc={doc.id}>
      <Link
        to={`/docs/${doc.id}`}
        aria-current={here ? "page" : undefined}
        data-current={here ? "" : undefined}
        title={docName(doc)}
        onClick={() => onPick?.(doc.id)}
        // Named by its title; who wrote it and when are its description.
        aria-labelledby={`doc-${doc.id}-title`}
        aria-describedby={`doc-${doc.id}-meta`}
        className={`side-link h-8 gap-2 text-[13px] focus-visible:relative focus-visible:z-10 ${nested ? "pl-8" : ""}`}
      >
        <FileText aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
        <span id={`doc-${doc.id}-title`} data-field="title" className="min-w-0 flex-1 truncate">
          {doc.title}
        </span>
        <span id={`doc-${doc.id}-meta`} className="flex shrink-0 items-center gap-1 text-xs font-normal text-ink-muted">
          <Writer aria-hidden="true" className="size-3" />
          <span data-field="written-by" className="sr-only">
            {doc.writtenBy === "agent" ? "by an agent" : "by you"}
          </span>{" "}
          <TreeAge iso={doc.updatedAt} now={now} />
        </span>
      </Link>
    </li>
  );
}

// Every row of the tree raised while the keyboard is on it (`focus-visible:relative focus-visible:z-10`), so that its ring
// is drawn over the rows around it, the marked row's ground included.
const groupHeading = (title: string, count: number) => (
  <h2 className="mb-1 flex items-center gap-2 px-2.5 text-xs font-medium text-ink-muted">
    {title}
    <span className="count-pill">{count}</span>
  </h2>
);

/**
 * A project's docs as a tree: its own (no folder first, then each folder, folding), then its tasks' (each task a
 * link to it, its docs under it). The doc open is marked as the sidebar marks its screen.
 */
export function DocTree({
  docs,
  project,
  current,
  now,
  onPick,
}: {
  docs: DocSummary[];
  project: string;
  current?: number;
  now: number;
  /** Called with a doc's number when its row is clicked. */
  onPick?: (doc: number) => void;
}) {
  const own = docs.filter((d) => d.task === null);
  const tasks = byTask(docs);
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Project docs">
        {groupHeading("Project docs", own.length)}
        {own.length === 0 ? (
          <p className="px-2.5 py-1 text-[13px] text-ink-muted">No project docs yet.</p>
        ) : (
          byFolder(own).map(({ folder, docs: list }) =>
            folder === null ? (
              <ul key="" className="flex flex-col gap-px">
                {list.map((d) => (
                  <TreeDoc key={d.id} doc={d} current={current} now={now} nested={false} onPick={onPick} />
                ))}
              </ul>
            ) : (
              <section key={folder} aria-label={`Folder ${folder}`} data-folder={folder}>
                <details open className="group/folder">
                  <summary className="side-link h-8 cursor-pointer list-none gap-2 text-[13px] focus-visible:relative focus-visible:z-10 [&::-webkit-details-marker]:hidden">
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 group-open/folder:rotate-90 motion-safe:transition-transform" />
                    <Folder aria-hidden="true" className="size-3.5 shrink-0" />
                    <span data-field="folder" className="min-w-0 flex-1 truncate">
                      {folder}
                    </span>
                    <span className="count-pill">{list.length}</span>
                  </summary>
                  <ul className="flex flex-col gap-px">
                    {list.map((d) => (
                      <TreeDoc key={d.id} doc={d} current={current} now={now} nested onPick={onPick} />
                    ))}
                  </ul>
                </details>
              </section>
            ),
          )
        )}
      </section>
      <section aria-label="Task docs">
        {groupHeading("Task docs", docs.length - own.length)}
        {tasks.length === 0 ? (
          <p className="px-2.5 py-1 text-[13px] text-ink-muted">No task docs yet.</p>
        ) : (
          tasks.map(({ task, docs: list }) => (
            <div key={task.id} data-task-group={task.id}>
              <Link
                data-field="task"
                to={`/tasks/${task.id}`}
                title={`${project}#${task.id} ${task.title}`}
                className="side-link h-8 gap-2 text-[13px] focus-visible:relative focus-visible:z-10"
              >
                <span className="task-id shrink-0 text-ink-muted">
                  {project}#{task.id}
                </span>{" "}
                <span className="min-w-0 flex-1 truncate">{task.title}</span>
              </Link>
              <ul className="flex flex-col gap-px">
                {list.map((d) => (
                  <TreeDoc key={d.id} doc={d} current={current} now={now} nested onPick={onPick} />
                ))}
              </ul>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

/**
 * The doc last picked in a tree: its project and how far the tree was scrolled. Each Docs screen has a layout of its own,
 * so the tree is drawn anew when a doc opens. While the doc picked is being read (its project not known yet), its own
 * project's tree stays, and it comes back scrolled as it was; any other doc opening shows no tree until it is read.
 */
let picked: { project: string; doc: number; scrollTop: number } | null = null;

/**
 * The project the Docs screens show (the one given, else the address's, else the default), its docs and the names to pick
 * from. While `pending` (the doc `opening` is still being read), the project of the tree it was picked in, else none: no
 * other tree is read.
 */
export function useProjectDocs(given?: string, pending = false, opening?: number) {
  const [params] = useSearchParams();
  const projects = useQuery(projectsQuery);
  const project =
    given ?? (pending ? (picked !== null && picked.doc === opening ? picked.project : undefined) : chosenProject(projects.data, params.get("project")));
  const docs = useQuery({ ...docsQuery(project ?? ""), enabled: project !== undefined });
  const names = (projects.data ?? []).map((p) => p.name);
  if (project !== undefined && !names.includes(project)) names.push(project);
  return { project, docs, projects, names };
}

/**
 * Scrolls the tree's own box so that `row` is wholly inside it. Only that box moves, never the window
 * (`scrollIntoView` would scroll the window too where the pane is not pinned, below 1024 px).
 */
function showInPane(pane: HTMLElement, row: HTMLElement) {
  const box = pane.getBoundingClientRect();
  const own = row.getBoundingClientRect();
  // The room the focus ring needs around the row (2 px wide, 2 px off it), as the pane's `scroll-padding` keeps for the keyboard.
  const ring = RING_ROOM;
  if (own.top - ring < box.top) pane.scrollTop += own.top - ring - box.top;
  else if (own.bottom + ring > box.bottom) pane.scrollTop += Math.min(own.bottom + ring - box.bottom, own.top - ring - box.top);
}

/** Pixels kept free around a row of the tree for its focus ring: the pane's `scroll-py-1.5` (6 px), which Tab honours. */
const RING_ROOM = 6;

/**
 * Every Docs screen: the project's docs as a tree in a pane at the left (the project picked at its top, New doc
 * beside it, the count at its foot), and the screen's own content at the right, given the same `now` as the tree
 * so that both say the same age. The pane stays in view and scrolls by itself while the window scrolls the content;
 * below 1024 px it comes first, at most 20 rem tall, scrolling by itself. `pending` while the doc `opening` is still
 * being read: its project is not known yet, so only the tree it was picked in is shown (`picked`). The layout fills
 * `<main>` edge to edge (`FULL_BLEED`).
 */
export function DocsLayout({
  project: given,
  current,
  pending = false,
  opening,
  children,
}: {
  project?: string;
  current?: number;
  pending?: boolean;
  opening?: number;
  children: (now: number) => ReactNode;
}) {
  const navigate = useNavigate();
  const now = useNow();
  const { project, docs, projects, names } = useProjectDocs(given, pending, opening);
  const pane = useRef<HTMLDivElement>(null);
  const shown = useRef<string | undefined>(undefined);
  // A doc picked in the tree opens with the tree scrolled as it was; any other tree starts at its top. Then the doc open
  // is brought into the pane's view, without moving the window.
  useLayoutEffect(() => {
    const box = pane.current;
    if (box === null || docs.data === undefined) return;
    if (shown.current !== project) {
      const back = picked !== null && picked.project === project && (picked.doc === current || picked.doc === opening);
      box.scrollTop = back ? picked!.scrollTop : 0;
      shown.current = project;
    }
    const here = box.querySelector<HTMLElement>("[data-current]");
    if (here !== null) showInPane(box, here);
  }, [current, opening, docs.data, project]);
  const pick = (doc: number) => {
    if (project !== undefined) picked = { project, doc, scrollTop: pane.current?.scrollTop ?? 0 };
  };
  return (
    <div className={`${FULL_BLEED} flex min-h-screen flex-col lg:flex-row`}>
      <aside
        aria-label="Docs of the project"
        className="flex max-h-80 shrink-0 flex-col border-b border-line bg-lane lg:sticky lg:top-0 lg:h-screen lg:max-h-none lg:w-72 lg:border-b-0 lg:border-r"
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-3">
          {/* Named only once its project is known: never the name of another project than the doc's. */}
          {project === undefined ? (
            <div className="h-8 min-w-0 flex-1" />
          ) : (
          <select
            aria-label="Project"
            className="filter min-w-0 flex-1"
            value={project ?? ""}
            onChange={(e) => void navigate({ pathname: "/docs", search: `?project=${encodeURIComponent(e.target.value)}` })}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                Project: {name}
              </option>
            ))}
          </select>
          )}
          {project !== undefined && (
            <Link
              className="btn btn-quiet size-8 shrink-0 p-0"
              aria-label="New doc"
              title="New doc"
              to={{ pathname: "/docs/new", search: `?project=${encodeURIComponent(project)}` }}
            >
              <SquarePen aria-hidden="true" className="size-4" />
            </Link>
          )}
        </div>
        <div
          ref={pane}
          // `relative`: the rows' screen-reader-only words (absolutely placed) belong to this scrolling box, not to the pinned
          // pane around it, so they are clipped with the rows instead of stretching the page.
          className="relative min-h-0 flex-1 scroll-py-1.5 overflow-y-auto overscroll-contain px-2 py-3 [scrollbar-gutter:stable]"
        >
          {docs.data !== undefined ? (
            <DocTree docs={docs.data} project={project!} current={current} now={now} onPick={pick} />
          ) : docs.error !== null ? (
            isNotFound(docs.error) ? (
              <p className="px-2.5 text-[13px] text-ink-muted">{docs.error.message}</p>
            ) : (
              <p className="px-2.5 text-[13px] text-danger-ink">Could not read the docs: {docs.error.message}</p>
            )
          ) : projects.error !== null ? (
            <p className="px-2.5 text-[13px] text-danger-ink">Could not read the projects: {projects.error.message}</p>
          ) : (
            <p className="px-2.5 text-[13px] text-ink-muted">Loading…</p>
          )}
        </div>
        {docs.data !== undefined && (
          <p data-field="doc-count" className="border-t border-line px-4 py-2.5 text-xs text-ink-muted">
            {countLine(docs.data)}
          </p>
        )}
      </aside>
      <div className="min-w-0 flex-1">{children(now)}</div>
    </div>
  );
}

/** "11 min ago", or "just now" under a minute. */
export const agoText = (iso: string, now: number) => {
  const shown = age(iso, now);
  return shown === "now" ? "just now" : `${shown} ago`;
};

/**
 * The Docs screen, at `/docs?project=<name>`: the project's docs in the tree, and beside it the five written last.
 * Without a project in the address it shows the default project's.
 */
export function DocsView() {
  const { project, docs } = useProjectDocs();
  const recent = (docs.data ?? []).slice(0, 5);
  return (
    <DocsLayout>
      {(now) => (
        <section className="mx-auto max-w-[44rem] px-10 py-16">
          <h1 className="sr-only">Docs</h1>
          {docs.data !== undefined && docs.data.length === 0 ? (
            <div className="rounded-(--radius-card) border border-dashed border-line-strong px-6 py-10 text-center text-sm text-ink-muted">
              <FileText aria-hidden="true" className="mx-auto mb-3 size-6 text-ink-faint" />
              <p className="font-medium text-ink">No docs in {project} yet.</p>
              <p className="mt-1">Agents write their plans and findings here. Write one of the project's own with New doc, at the top of the list.</p>
            </div>
          ) : docs.data !== undefined ? (
            <>
              <ListTree aria-hidden="true" className="mb-3 size-6 text-ink-faint" />
              <h2 className="text-xl font-semibold tracking-tight text-ink-strong">Pick a doc to read it here</h2>
              <p className="mt-1 text-sm text-ink-muted">Written lately in {project}:</p>
              <ul aria-label="Written lately" className="mt-5 divide-y divide-line overflow-hidden rounded-(--radius-card) border border-line bg-surface">
                {recent.map((d) => (
                  <li key={d.id} className="relative flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-lane has-[a:focus-visible]:bg-lane">
                    <FileText aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
                    {/* The whole row is the link's target. A long name is cut: shown whole by its tooltip on hover, wrapping in place on focus. */}
                    <Link
                      to={`/docs/${d.id}`}
                      title={docName(d)}
                      className="min-w-0 flex-1 truncate font-medium focus-visible:whitespace-normal focus-visible:break-words text-ink-strong outline-none after:absolute after:inset-0 after:rounded-(--radius-card) hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
                    >
                      {docName(d)}
                    </Link>
                    {d.task !== null && (
                      <span className="task-id text-ink-muted">
                        {project}#{d.task.id}
                      </span>
                    )}
                    <time className="whitespace-nowrap tabular-nums text-ink-muted" dateTime={d.updatedAt} title={new Date(d.updatedAt).toLocaleString()}>
                      {agoText(d.updatedAt, now)}
                    </time>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      )}
    </DocsLayout>
  );
}
