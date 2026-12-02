import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { BUTTON, PLAIN } from "./MessageBox.js";
import { deleteDoc, docQuery, isNotFound, type DocDetail } from "./api.js";
import { docName, writer } from "./DocsView.js";
import { Markdown } from "./Markdown.js";

/** Where a doc lives in the page: its task's page, or its project's docs. */
export const homeOf = (doc: Pick<DocDetail, "project" | "taskId">) =>
  doc.taskId === null ? `/docs?project=${encodeURIComponent(doc.project)}` : `/tasks/${doc.taskId}`;

/**
 * Delete a doc, after confirming in the page (as closing a task is confirmed, not
 * with the browser's dialog). A refusal is shown as said.
 */
export function DeleteDoc({ doc, onDeleted }: { doc: { id: number; title: string }; onDeleted?: () => void }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => deleteDoc(doc.id),
    onSuccess: async () => {
      onDeleted?.();
      await queryClient.invalidateQueries();
    },
  });
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {confirming ? (
        <span role="group" aria-label={`Delete ${doc.title}`} className="inline-flex flex-wrap items-center gap-2">
          <span className="text-sm">Delete “{doc.title}” for good?</span>
          <button
            type="button"
            className={`${BUTTON} border-red-700 bg-red-700 text-white hover:bg-red-800`}
            disabled={remove.isPending}
            onClick={() => {
              setConfirming(false);
              remove.mutate();
            }}
          >
            Delete doc
          </button>
          <button type="button" className={PLAIN} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </span>
      ) : (
        <button type="button" className={PLAIN} disabled={remove.isPending} onClick={() => setConfirming(true)}>
          Delete
        </button>
      )}
      {remove.error !== null && (
        <span role="alert" className="text-sm text-red-700">
          {remove.error.message}
        </span>
      )}
    </span>
  );
}

/** One doc: its title, where it belongs, who wrote it last, its text rendered, and Edit and Delete. */
export function Doc({ doc, onDeleted }: { doc: DocDetail; onDeleted?: () => void }) {
  return (
    <article className="max-w-4xl">
      <header className="mb-4">
        <h1 className="break-words text-xl font-semibold">{docName(doc)}</h1>
        <p className="mt-1 text-sm text-slate-500">
          doc {doc.id} ·{" "}
          {doc.taskId === null ? (
            <>
              project doc of {doc.project}
              {doc.folder !== null && <>, folder {doc.folder}</>}
            </>
          ) : (
            <>
              task doc of{" "}
              <Link className="font-mono text-sky-700 underline" to={`/tasks/${doc.taskId}`}>
                {doc.project}#{doc.taskId}
              </Link>
            </>
          )}{" "}
          · last written by <span data-field="written-by">{writer(doc.writtenBy)}</span>,{" "}
          <time dateTime={doc.updatedAt}>{new Date(doc.updatedAt).toLocaleString()}</time>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Link className={PLAIN} to={`/docs/${doc.id}/edit`}>
            Edit
          </Link>
          <DeleteDoc doc={doc} onDeleted={onDeleted} />
        </div>
      </header>
      <Markdown text={doc.body} />
    </article>
  );
}

/** The doc screen, at `/docs/<number>`. After a delete it goes back to where the doc lived. */
export function DocView() {
  const { id = "" } = useParams();
  const doc = useQuery(docQuery(id));
  const navigate = useNavigate();
  const back = doc.data === undefined ? "/docs" : homeOf(doc.data);
  return (
    <section>
      <p className="mb-4 text-sm">
        <Link className="text-sky-700 underline" to={back}>
          ← {doc.data === undefined ? "Docs" : doc.data.taskId === null ? `Docs of ${doc.data.project}` : `${doc.data.project}#${doc.data.taskId}`}
        </Link>
      </p>
      {doc.data !== undefined ? (
        <Doc doc={doc.data} onDeleted={() => void navigate(back, { replace: true })} />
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
  );
}
