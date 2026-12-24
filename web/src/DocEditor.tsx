import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Columns2, Eye, Pencil } from "lucide-react";
import { addDoc, addTaskDoc, docQuery, editDoc, isNotFound, tasksQuery, type DocDetail, type TaskCard } from "./api.js";
import { DocsLayout } from "./DocsView.js";
import { Markdown } from "./Markdown.js";

/**
 * Writing a doc: its title, its Markdown in a plain text box, and its preview, rendered here in the browser
 * without a request: Side by side (first), Write or Preview. `save` sends it; a refusal is shown as said and
 * what was typed stays. Cancel, then Save, at the form's end.
 */
export function DocEditor(props: {
  heading: string;
  /** The line under the heading: what is written, and where. */
  line: string;
  initial: { title: string; body: string };
  save: (title: string, body: string) => Promise<DocDetail>;
  onSaved: (doc: DocDetail) => void;
  cancelTo: string;
  /** Shown above the box, e.g. that the doc changed since it was opened. */
  notice?: string;
  /** Shown first in the form, above the title: where a new doc goes. */
  place?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(props.initial.title);
  const [body, setBody] = useState(props.initial.body);
  // Side by side first (the developer's choice); Write and Preview one click away. Not remembered.
  const [view, setView] = useState<View>("both");
  const save = useMutation({
    mutationFn: () => props.save(title, body),
    onSuccess: async (doc) => {
      props.onSaved(doc);
      await queryClient.invalidateQueries();
    },
  });
  const empty = title.trim() === "" || body.trim() === "";
  // Alone, the box or the preview fills the window under the form's head, at least 24 rem. Side by side needs the
  // form at least 40 rem wide (each column 19.5 rem); narrower, the preview goes under the text, each at least 16 rem.
  const tall =
    view === "both" ? "h-[max(16rem,calc(50vh-11rem))] @[40rem]:h-[max(24rem,calc(100vh-22rem))]" : "h-[max(24rem,calc(100vh-22rem))]";
  // One text box for the three views, always the first child of the same wrapper, so that Write and Side by side keep the
  // caret and the box's scroll. Preview alone hides it (`hidden`) and gives its scroll back when it returns.
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const scrolled = useRef(0);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (el !== null && view !== "preview") el.scrollTop = scrolled.current;
  }, [view]);
  const box = (
    <textarea
      ref={boxRef}
      hidden={view === "preview"}
      onScroll={(e) => {
        if (view !== "preview") scrolled.current = e.currentTarget.scrollTop;
      }}
      aria-label="Text (Markdown)"
      className={`field block w-full resize-none px-4 py-3 font-mono text-[13px] leading-relaxed ${tall}`}
      placeholder="Write in Markdown: # headings, - lists, ``` code blocks, | tables |"
      value={body}
      disabled={save.isPending}
      onChange={(e) => setBody(e.target.value)}
    />
  );
  const preview = (
    <div data-preview role="region" aria-label="Preview of the text" className={`overflow-y-auto overscroll-contain rounded-(--radius-control) border border-line bg-surface px-5 py-4 ${tall}`}>
      {body.trim() === "" ? <p className="text-sm text-ink-muted">Nothing to preview.</p> : <Markdown text={body} />}
    </div>
  );

  return (
    <form
      aria-label={props.heading}
      className="@container flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !save.isPending) save.mutate();
      }}
    >
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-strong">{props.heading}</h1>
        <p className="mt-0.5 text-sm text-ink-muted">{props.line}</p>
      </div>
      {props.notice !== undefined && (
        <p data-notice className="rounded-(--radius-card) border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn-ink">
          {props.notice}
        </p>
      )}
      {props.place}
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink">
        Title
        <input className="field text-base" value={title} disabled={save.isPending} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="flex items-center gap-2">
        <span className="text-[13px] font-medium text-ink">Text</span>
        <span className="text-xs text-ink-muted">Markdown</span>
        <span className="flex-1" />
        <div role="group" aria-label="Write or preview" className="segmented">
          {VIEWS.map(([key, label, Icon]) => (
            <button key={key} type="button" aria-pressed={view === key} className="segment relative focus-visible:z-10" onClick={() => setView(key)}>
              <Icon aria-hidden="true" className="size-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>
      <div data-view={view} className={view === "both" ? "grid grid-cols-1 gap-4 @[40rem]:grid-cols-2" : undefined}>
        {box}
        {view !== "write" && preview}
      </div>
      {save.error !== null && (
        <p role="alert" className="text-[13px] text-danger-ink">
          {save.error.message}
        </p>
      )}
      <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
        <Link className="btn btn-quiet" to={props.cancelTo}>
          Cancel
        </Link>
        <button type="submit" className="btn btn-primary" disabled={save.isPending || empty}>
          Save
        </button>
      </div>
    </form>
  );
}

type View = "write" | "both" | "preview";
const VIEWS: [View, string, typeof Pencil][] = [
  ["write", "Write", Pencil],
  ["both", "Side by side", Columns2],
  ["preview", "Preview", Eye],
];

/** A task as the Place and Move choices name it: `demo#12 Its title`. */
export const placeLabel = (project: string, task: Pick<TaskCard, "id" | "title">) => `${project}#${task.id} ${task.title}`;

/**
 * The places a doc of `project` can go, as a select: the project's own docs (value ""), then each of its tasks, open
 * and closed, newest first; `except` is left out (the doc's own place, when moving it).
 */
export function PlaceSelect(props: {
  project: string;
  value: string;
  onChange: (value: string) => void;
  except?: number | null;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  const tasks = useQuery(tasksQuery({ project: props.project, closed: true }));
  const list = [...(tasks.data ?? [])].filter((t) => t.id !== props.except).sort((a, b) => b.id - a.id);
  return (
    <select
      aria-label={props.label}
      className={props.className ?? "field text-base"}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.target.value)}
    >
      {props.except !== null && <option value="">Project {props.project}</option>}
      {/* A task named in the address is offered before the list is read, so the choice holds. */}
      {props.value !== "" && !list.some((t) => String(t.id) === props.value) && (
        <option value={props.value}>
          {props.project}#{props.value}
        </option>
      )}
      {list.map((t) => (
        <option key={t.id} value={String(t.id)}>
          {placeLabel(props.project, t)}
        </option>
      ))}
    </select>
  );
}

/**
 * The New doc screen, at `/docs/new?project=<name>[&task=<number>]`, beside the project's tree (the default project's
 * without a name): its Place says where the doc goes, the project's own docs or one of its tasks, preset from the address.
 * Saved, it returns where it was opened from (the task page passes it along), else opens the doc.
 */
export function NewDocView() {
  const [params] = useSearchParams();
  const project = params.get("project") ?? "";
  const { state } = useLocation() as { state: { back?: string } | null };
  const preset = params.get("task") ?? "";
  const [place, setPlace] = useState(preset);
  const navigate = useNavigate();
  const list = `/docs?project=${encodeURIComponent(project)}`;
  const task = place === "" ? null : Number(place);
  return (
    <DocsLayout>
      {() => (
        <section className="px-10 py-8">
          <DocEditor
            heading={task === null ? `New doc in ${project}` : `New doc on ${project}#${task}`}
            line={task === null ? "A doc of the project, in no folder" : `A doc of task ${project}#${task}`}
            place={
              <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink">
                Place
                <PlaceSelect project={project} value={place} onChange={setPlace} label="Place" />
              </label>
            }
            initial={{ title: "", body: "" }}
            save={(title, body) => (task === null ? addDoc(project, title, body) : addTaskDoc(task, title, body))}
            onSaved={(doc) => void navigate(state?.back !== undefined && place === preset ? state.back : `/docs/${doc.id}`, { replace: true })}
            cancelTo={state?.back ?? list}
          />
        </section>
      )}
    </DocsLayout>
  );
}

/**
 * Editing a doc as it was when the screen opened. That version goes with the save,
 * so a doc written meanwhile (by an agent, the CLI, another tab) is refused rather
 * than overwritten. The box is filled once: the page reading the doc again never
 * replaces what is being typed, it only says that the doc changed.
 */
function EditDoc({ opened, current, back }: { opened: DocDetail; current: DocDetail; back: string }) {
  const navigate = useNavigate();
  const [since] = useState(opened.updatedAt);
  return (
    <DocEditor
      heading={`Edit doc ${opened.id}`}
      line={
        opened.taskId === null
          ? `Project doc of ${opened.project}${opened.folder === null ? "" : `, folder ${opened.folder}`}`
          : `Task doc of ${opened.project}#${opened.taskId}`
      }
      initial={{ title: opened.title, body: opened.body }}
      save={(title, body) => editDoc(opened.id, title, body, since)}
      onSaved={() => void navigate(back, { replace: true })}
      cancelTo={back}
      notice={
        current.updatedAt !== since
          ? `This doc was written by ${current.writtenBy === "agent" ? "an agent" : "you, elsewhere"} since you opened it; saving will be refused.`
          : undefined
      }
    />
  );
}

/** The edit screen, at `/docs/<number>/edit`, beside the doc's project's tree. It returns where it was opened from (the task page passes it along), else to the doc. */
export function EditDocView() {
  const { id = "" } = useParams();
  const { state } = useLocation() as { state: { back?: string } | null };
  const doc = useQuery(docQuery(id));
  const [opened, setOpened] = useState<DocDetail>();
  if (opened === undefined && doc.data !== undefined) setOpened(doc.data);
  const back = state?.back ?? `/docs/${id}`;
  return (
    <DocsLayout project={doc.data?.project} current={doc.data?.id} pending={doc.isPending} opening={Number(id)}>
      {() => (
        <section className="px-10 py-8">
          {opened !== undefined ? (
            <EditDoc opened={opened} current={doc.data ?? opened} back={back} />
          ) : doc.error === null ? (
            <p className="text-ink-muted">Loading…</p>
          ) : isNotFound(doc.error) ? (
            <>
              <h1 className="mb-2 text-2xl font-semibold tracking-tight text-ink-strong">No such doc</h1>
              <p className="text-ink-muted">
                There is no doc numbered <span className="task-id">{id}</span>.
              </p>
            </>
          ) : (
            <p className="rounded-(--radius-card) bg-danger-soft px-3 py-2 text-danger-ink">Could not read the doc: {doc.error.message}</p>
          )}
        </section>
      )}
    </DocsLayout>
  );
}
