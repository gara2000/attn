import { useEffect, useRef, type ReactNode } from "react";
import { Pencil, X } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router";
import type { TaskDocSummary } from "./api.js";
import { DeleteDoc } from "./DocView.js";
import { writer } from "./DocsView.js";
import { Markdown } from "./Markdown.js";

/** The address with `doc` set to a doc's number, or taken out; the page's other choices stay as they are. */
export function withDoc(search: string, doc: number | null): string {
  const params = new URLSearchParams(search);
  if (doc === null) params.delete("doc");
  else params.set("doc", String(doc));
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}

/** A link that opens a doc in the viewer, over the page it is on: the address gains `?doc=<n>`. */
export function DocLink({ doc, className, children }: { doc: { id: number }; className?: string; children: ReactNode }) {
  const { search } = useLocation();
  return (
    <Link className={className} to={{ search: withDoc(search, doc.id) }} state={{ viewer: true }} preventScrollReset>
      {children}
    </Link>
  );
}

/**
 * The doc named by `?doc=<n>` in the address, over the page in the browser's own modal `<dialog>`
 * (focus kept inside, the page dimmed behind and, by index.css, not scrolling), in the dialog language of the New task form.
 * Its header stays while the text scrolls. The X, Escape and a click outside close it, as Back does; a `doc` that is not one of
 * `docs` (the docs the page shows) shows nothing. Edit comes back to this page, the viewer open.
 */
export function DocViewer({ docs }: { docs: TaskDocSummary[] }) {
  const location = useLocation();
  const navigate = useNavigate();
  const ref = useRef<HTMLDialogElement>(null);
  const wanted = new URLSearchParams(location.search).get("doc");
  const doc = docs.find((d) => String(d.id) === wanted) ?? null;
  const opened = doc !== null;
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (opened && !dialog.open) {
      // jsdom has no showModal: there the dialog is only marked open.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } else if (!opened && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [opened]);
  const close = () => {
    // Opened by a click here: going back takes the entry off, so Back does not open it again.
    if ((location.state as { viewer?: boolean } | null)?.viewer === true) void navigate(-1);
    else void navigate({ search: withDoc(location.search, null) }, { replace: true, preventScrollReset: true });
  };
  return (
    <dialog
      ref={ref}
      aria-label={doc?.title ?? "Doc"}
      data-viewer
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-4xl overflow-hidden rounded-(--radius-card) border border-line bg-raised p-0 text-ink shadow-raised backdrop:bg-ink-strong/50"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog itself; one on its content, on the content.
        if (e.target === e.currentTarget) close();
      }}
    >
      {doc !== null && (
        <div className="flex max-h-[90vh] flex-col">
          <header className="shrink-0 border-b border-line px-6 pt-4 pb-3">
            <div className="flex items-start gap-3">
              <h2 className="min-w-0 flex-1 text-lg font-semibold tracking-tight break-words text-ink-strong">{doc.title}</h2>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {/* Editing returns here: this page, viewer open, goes along with the link. */}
                <Link className="btn" to={`/docs/${doc.id}/edit`} state={{ back: `${location.pathname}${withDoc(location.search, doc.id)}` }}>
                  <Pencil aria-hidden="true" className="size-3.5" />
                  Edit
                </Link>
                <DeleteDoc doc={doc} onDeleted={close} />
                <button type="button" className="btn btn-quiet size-7 p-0" aria-label="Close" title="Close (Esc)" onClick={close}>
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>
            </div>
            <p className="mt-1 text-[13px] text-ink-muted">
              doc {doc.id} · last written by <span data-field="written-by">{writer(doc.writtenBy)}</span>,{" "}
              <time dateTime={doc.updatedAt}>{new Date(doc.updatedAt).toLocaleString()}</time>
            </p>
          </header>
          <div data-field="doc-body" className="min-h-0 overflow-y-auto overscroll-contain px-6 py-5">
            <Markdown text={doc.body} />
          </div>
        </div>
      )}
    </dialog>
  );
}
