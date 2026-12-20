import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { fetchAttachment, isNotFound, type AttachmentSummary } from "./api.js";
import { sizeText } from "./MessageBox.js";
import { attachmentKindName } from "../../src/core/attachments.js";

// An entry's attachments, under its text. Every /api route needs the page's key in a
// header, which neither an <img> nor a link can send: the page fetches the file with it
// and shows it from a blob: address it makes itself (decision 3), the only addresses
// besides its own the policy lets an image come from.

const MISSING = "the file is missing";

/** A line naming an attachment whose file cannot be had, with why. */
function Missing({ attachment, why = MISSING }: { attachment: AttachmentSummary; why?: string }) {
  return (
    <span data-missing className="text-sm text-slate-500">
      {attachment.name}: {why}
    </span>
  );
}

/** A picture, fetched as the entry shows and shown from memory, as wide as the column at most. */
function Picture({ attachment }: { attachment: AttachmentSummary }) {
  const [shown, setShown] = useState<{ url: string } | { error: string }>();
  useEffect(() => {
    let url: string | undefined;
    let gone = false;
    fetchAttachment(attachment.id).then(
      (blob) => {
        if (gone) return;
        url = URL.createObjectURL(blob);
        setShown({ url });
      },
      (err: unknown) => !gone && setShown({ error: isNotFound(err) ? MISSING : (err as Error).message }),
    );
    return () => {
      gone = true;
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [attachment.id]);
  if (shown !== undefined && "error" in shown) return <Missing attachment={attachment} why={shown.error} />;
  return (
    <figure className="flex flex-col gap-1">
      {shown === undefined ? (
        <span className="text-sm text-slate-500">Loading {attachment.name}…</span>
      ) : (
        <img src={shown.url} alt={attachment.name} className="max-h-[32rem] max-w-full rounded border border-slate-200 object-contain" />
      )}
      <figcaption className="text-xs text-slate-500">
        {attachment.name} · {sizeText(attachment.size)}
      </figcaption>
    </figure>
  );
}

/**
 * A PDF, as a link named by its file: fetched only when clicked (up to 10 MB each), then
 * opened in a new tab from memory. The tab is opened at the click, before the fetch, so
 * that the browser does not take it for a pop-up.
 */
function Pdf({ attachment }: { attachment: AttachmentSummary }) {
  const [error, setError] = useState<string>();
  if (error !== undefined) return <Missing attachment={attachment} why={error} />;
  return (
    <span className="text-sm">
      <a
        href={`#attachment-${attachment.id}`}
        className="font-medium text-sky-700 underline"
        title={`Open ${attachment.name} in a new tab`}
        onClick={(e) => {
          e.preventDefault();
          openInTab(attachment, setError);
        }}
      >
        {attachment.name}
      </a>{" "}
      <span className="text-xs text-slate-500">PDF · {sizeText(attachment.size)}</span>
    </span>
  );
}

/**
 * A button that saves an attachment under the name in its row: the file is fetched with the page's key,
 * then saved from a blob: address the page makes (an <a download>), so nothing is served without the key.
 */
export function Download({ attachment, inRow = false }: { attachment: AttachmentSummary; inRow?: boolean }) {
  const [error, setError] = useState<string>();
  return (
    <>
      <button
        type="button"
        className={inRow ? "rounded-(--radius-control) text-xs font-medium text-link hover:underline" : "text-xs font-medium text-sky-700 underline"}
        aria-label={`Download ${attachment.name}`}
        onClick={() => {
          setError(undefined);
          fetchAttachment(attachment.id).then(
            (blob) => {
              const url = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = url;
              link.download = attachment.name;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            },
            (err: unknown) => setError(isNotFound(err) ? MISSING : (err as Error).message),
          );
        }}
      >
        Download
      </button>
      {error !== undefined && (
        <span role="alert" className={`ml-1 break-words text-xs ${inRow ? "text-danger-ink" : "text-red-700"}`}>
          {error}
        </span>
      )}
    </>
  );
}

/** Opens an attachment in a new tab from memory: the tab is opened at the click, before the fetch, so it is not taken for a pop-up. */
function openInTab(attachment: AttachmentSummary, fail: (why: string) => void) {
  const tab = window.open("", "_blank");
  fetchAttachment(attachment.id).then(
    (blob) => {
      const url = URL.createObjectURL(blob);
      if (tab === null) window.open(url, "_blank");
      else {
        tab.opener = null;
        tab.location.href = url;
      }
    },
    (err: unknown) => {
      tab?.close();
      fail(isNotFound(err) ? MISSING : (err as Error).message);
    },
  );
}

/** A small preview of a picture: the file itself, fetched with the key and scaled by the browser; nothing when it cannot be had. */
function Preview({ attachment }: { attachment: AttachmentSummary }) {
  const [state, setState] = useState<string | "failed">();
  useEffect(() => {
    let made: string | undefined;
    let gone = false;
    fetchAttachment(attachment.id).then(
      (blob) => {
        if (gone) return;
        made = URL.createObjectURL(blob);
        setState(made);
      },
      () => !gone && setState("failed"),
    );
    return () => {
      gone = true;
      if (made !== undefined) URL.revokeObjectURL(made);
    };
  }, [attachment.id]);
  if (state === "failed") return null;
  if (state === undefined) return <span className="size-6 shrink-0 rounded-(--radius-badge) bg-sunken" />;
  return <img src={state} alt="" className="size-6 shrink-0 rounded-(--radius-badge) border border-line object-cover" />;
}

/** One row of the left column: an icon (a 24 px preview for a picture), the name (opens it), kind and size, Download; a failed open is said under the row. */
function AttachmentRow({ attachment }: { attachment: AttachmentSummary }) {
  const [error, setError] = useState<string>();
  if (attachment.missing) {
    return (
      <li data-attachment={attachment.id} data-missing className="flex min-h-8 items-center px-2 text-[13px] break-all text-ink-muted">
        {attachment.name}: {MISSING}
      </li>
    );
  }
  return (
    <li data-attachment={attachment.id} className="flex min-h-8 flex-wrap items-center gap-x-2 rounded-(--radius-control) px-2 py-1 text-[13px] hover:bg-sunken/70">
      {attachment.kind === "application/pdf" ? <FileText aria-hidden="true" className="size-4 shrink-0 text-ink-muted" /> : <Preview attachment={attachment} />}
      <a
        href={`#attachment-${attachment.id}`}
        className="min-w-0 flex-1 truncate font-medium text-link hover:underline"
        title={`Open ${attachment.name} in a new tab`}
        onClick={(e) => {
          e.preventDefault();
          setError(undefined);
          openInTab(attachment, setError);
        }}
      >
        {attachment.name}
      </a>
      <span className="shrink-0 text-xs text-ink-muted">
        {attachmentKindName(attachment.kind)}, {sizeText(attachment.size)}
      </span>
      <Download attachment={attachment} inRow />
      {error !== undefined && (
        <span role="alert" className="basis-full break-words text-xs text-danger-ink">
          {error}
        </span>
      )}
    </li>
  );
}

/** The left column's list of a task's attachments in two parts, Input and Output, newest first, as rows; nothing when there are none. */
export function AttachmentRows({ messages }: { messages: readonly { kind: string; attachments: readonly AttachmentSummary[] }[] }) {
  const newest = [...messages].reverse();
  const parts = [
    { title: "Input", items: newest.filter((m) => m.kind === "developer").flatMap((m) => [...m.attachments].reverse()) },
    { title: "Output", items: newest.filter((m) => m.kind !== "developer").flatMap((m) => [...m.attachments].reverse()) },
  ].filter((p) => p.items.length > 0);
  if (parts.length === 0) return null;
  return (
    <>
      {parts.map((p) => (
        <div key={p.title}>
          <h3 className="px-2 pb-0.5 pt-1.5 text-xs font-medium text-ink-muted">{p.title}</h3>
          <ul aria-label={p.title}>
            {p.items.map((a) => (
              <AttachmentRow key={a.id} attachment={a} />
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

/** The attachments of an entry, in the order they were sent: pictures inline, PDFs as links, each with a Download where `download` is asked for (the task page); nothing when it has none. */
export function Attachments({ attachments, download = false }: { attachments: readonly AttachmentSummary[]; download?: boolean }) {
  if (attachments.length === 0) return null;
  return (
    <ul aria-label="Attached" className="mt-2 flex flex-col gap-2">
      {attachments.map((a) => (
        <li key={a.id} data-attachment={a.id}>
          {a.missing ? <Missing attachment={a} /> : a.kind === "application/pdf" ? <Pdf attachment={a} /> : <Picture attachment={a} />}
          {download && !a.missing && (
            <span className="ml-2">
              <Download attachment={a} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
