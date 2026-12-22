import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { addDoc, docQuery, editDoc, isNotFound, type DocDetail } from "./api.js";
import { DocsLayout } from "./DocsView.js";
import { Markdown } from "./Markdown.js";

/**
 * Writing a doc: its title, its Markdown in a plain text box, and a switch to
 * Preview it, rendered here in the browser without a request. `save` sends it;
 * a refusal is shown as said and what was typed stays.
 */
export function DocEditor(props: {
  heading: string;
  initial: { title: string; body: string };
  save: (title: string, body: string) => Promise<DocDetail>;
  onSaved: (doc: DocDetail) => void;
  cancelTo: string;
  /** Shown above the box, e.g. that the doc changed since it was opened. */
  notice?: string;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(props.initial.title);
  const [body, setBody] = useState(props.initial.body);
  const [preview, setPreview] = useState(false);
  const save = useMutation({
    mutationFn: () => props.save(title, body),
    onSuccess: async (doc) => {
      props.onSaved(doc);
      await queryClient.invalidateQueries();
    },
  });
  const empty = title.trim() === "" || body.trim() === "";
  const tab = (on: boolean) =>
    `px-3 py-1 text-sm ${on ? "border-b-2 border-sky-700 font-semibold text-slate-900" : "text-slate-600 hover:text-slate-900"}`;

  return (
    <form
      aria-label={props.heading}
      className="flex max-w-4xl flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !save.isPending) save.mutate();
      }}
    >
      <h1 className="text-xl font-semibold">{props.heading}</h1>
      {props.notice !== undefined && (
        <p data-notice className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {props.notice}
        </p>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Title
        <input
          className="rounded border border-slate-300 bg-white px-2 py-1 text-base"
          value={title}
          disabled={save.isPending}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <div role="group" aria-label="Write or preview" className="flex gap-1 border-b border-slate-200">
        <button type="button" aria-pressed={!preview} className={tab(!preview)} onClick={() => setPreview(false)}>
          Write
        </button>
        <button type="button" aria-pressed={preview} className={tab(preview)} onClick={() => setPreview(true)}>
          Preview
        </button>
      </div>
      {preview ? (
        <div data-preview className="min-h-64 rounded border border-slate-200 p-3">
          {body.trim() === "" ? <p className="text-sm text-slate-500">Nothing to preview.</p> : <Markdown text={body} />}
        </div>
      ) : (
        <textarea
          aria-label="Text (Markdown)"
          className="min-h-64 w-full rounded border border-slate-300 bg-white p-2 font-mono text-sm"
          value={body}
          disabled={save.isPending}
          onChange={(e) => setBody(e.target.value)}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className={`${BUTTON} btn-primary`}
          disabled={save.isPending || empty}
        >
          Save
        </button>
        <Link className={PLAIN} to={props.cancelTo}>
          Cancel
        </Link>
      </div>
      {save.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {save.error.message}
        </p>
      )}
    </form>
  );
}

/** The New doc screen, at `/docs/new?project=<name>`: a project doc, beside the project's tree (the default project's without a name). */
export function NewDocView() {
  const [params] = useSearchParams();
  const project = params.get("project") ?? "";
  const navigate = useNavigate();
  const list = `/docs?project=${encodeURIComponent(project)}`;
  return (
    <DocsLayout>
      {() => (
        <section className="px-10 py-8">
          <p className="mb-4 text-sm">
            <Link className="text-sky-700 underline" to={list}>
              ← Docs of {project}
            </Link>
          </p>
          <DocEditor
            heading={`New doc in ${project}`}
            initial={{ title: "", body: "" }}
            save={(title, body) => addDoc(project, title, body)}
            onSaved={(doc) => void navigate(`/docs/${doc.id}`, { replace: true })}
            cancelTo={list}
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
          <p className="mb-4 text-sm">
            <Link className="text-sky-700 underline" to={back}>
              ← Back
            </Link>
          </p>
          {opened !== undefined ? (
            <EditDoc opened={opened} current={doc.data ?? opened} back={back} />
          ) : doc.error === null ? (
            <p className="text-slate-500">Loading…</p>
          ) : isNotFound(doc.error) ? (
            <>
              <h1 className="mb-2 text-xl font-semibold">No such doc</h1>
              <p className="text-slate-600">
                There is no doc numbered <span className="font-mono">{id}</span>.
              </p>
            </>
          ) : (
            <p className="text-red-600">Could not read the doc: {doc.error.message}</p>
          )}
        </section>
      )}
    </DocsLayout>
  );
}
