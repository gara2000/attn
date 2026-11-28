import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { BUTTON } from "./AnswerBox.js";
import { docsQuery, isNotFound, projectsQuery, type DocSummary, type ProjectSummary } from "./api.js";
import { age, useNow } from "./BoardView.js";

/** Who last wrote a doc, as the page says it. */
export const writer = (writtenBy: DocSummary["writtenBy"]) => (writtenBy === "agent" ? "an agent" : "you");

/** Docs, most recently written first, each a link to its page; a task doc also links to its task. */
export function DocList({ docs, project, now, label }: { docs: DocSummary[]; project: string; now: number; label: string }) {
  return (
    <ul aria-label={label} className="flex max-w-4xl flex-col divide-y divide-slate-200 rounded border border-slate-200">
      {docs.map((doc) => (
        <li key={doc.id} data-doc={doc.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
          <Link className="min-w-0 break-words font-medium text-sky-700 underline" to={`/docs/${doc.id}`}>
            {doc.title}
          </Link>
          {doc.task !== null && (
            <Link data-field="task" className="min-w-0 break-words text-sm text-slate-600 hover:underline" to={`/tasks/${doc.task.id}`}>
              <span className="font-mono">
                {project}#{doc.task.id}
              </span>{" "}
              {doc.task.title}
            </Link>
          )}
          <span className="flex-1" />
          <span data-field="written-by" className={`text-xs ${doc.writtenBy === "agent" ? "text-indigo-700" : "text-slate-500"}`}>
            {doc.writtenBy === "agent" ? "by an agent" : "by you"}
          </span>
          <time className="text-xs text-slate-500" dateTime={doc.updatedAt} title={new Date(doc.updatedAt).toLocaleString()}>
            {age(doc.updatedAt, now)} ago
          </time>
        </li>
      ))}
    </ul>
  );
}

/** A project's docs in two groups: its own, then its tasks', each most recently written first. */
export function ProjectDocs({ docs, project, now }: { docs: DocSummary[]; project: string; now: number }) {
  const own = docs.filter((d) => d.task === null);
  const tasks = docs.filter((d) => d.task !== null);
  const group = (title: string, list: DocSummary[], none: string) => (
    <section aria-label={title} className="mb-8">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-600">{title}</h2>
      {list.length === 0 ? <p className="text-sm text-slate-500">{none}</p> : <DocList docs={list} project={project} now={now} label={title} />}
    </section>
  );
  return (
    <>
      {group("Project docs", own, "No project docs yet.")}
      {group("Task docs", tasks, "No task docs yet.")}
    </>
  );
}

/** The project the Docs screen shows: the one in the address, else the default project. */
export function chosenProject(projects: ProjectSummary[] | undefined, named: string | null): string | undefined {
  return named ?? projects?.find((p) => p.isDefault)?.name;
}

/**
 * The Docs screen, at `/docs?project=<name>`: a project's docs, its own and its
 * tasks' in two groups, and the way to write a new project doc. Without a project
 * in the address it shows the default project's.
 */
export function DocsView() {
  const [params, setParams] = useSearchParams();
  const projects = useQuery(projectsQuery);
  const project = chosenProject(projects.data, params.get("project"));
  const docs = useQuery({ ...docsQuery(project ?? ""), enabled: project !== undefined });
  const now = useNow();
  const names = (projects.data ?? []).map((p) => p.name);
  if (project !== undefined && !names.includes(project)) names.push(project);
  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center gap-6">
        <h1 className="text-xl font-semibold">Docs</h1>
        <label className="flex items-center gap-2 text-sm">
          Project
          <select
            className="rounded border border-slate-300 bg-white px-2 py-1"
            value={project ?? ""}
            onChange={(e) => setParams({ project: e.target.value })}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {project !== undefined && (
          <Link
            className={`${BUTTON} ml-auto border-sky-700 bg-sky-700 text-white hover:bg-sky-800`}
            to={{ pathname: "/docs/new", search: `?project=${encodeURIComponent(project)}` }}
          >
            New doc
          </Link>
        )}
      </div>
      {docs.data !== undefined ? (
        <ProjectDocs docs={docs.data} project={project!} now={now} />
      ) : docs.error !== null ? (
        isNotFound(docs.error) ? (
          <p className="text-slate-600">{docs.error.message}</p>
        ) : (
          <p className="text-red-600">Could not read the docs: {docs.error.message}</p>
        )
      ) : projects.error !== null ? (
        <p className="text-red-600">Could not read the projects: {projects.error.message}</p>
      ) : (
        <p className="text-slate-500">Loading…</p>
      )}
    </section>
  );
}
