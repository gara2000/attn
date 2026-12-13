import { useEffect, useState } from "react";
import { fetchAttachment, isNotFound, type AttachmentSummary } from "./api.js";
import { sizeText } from "./MessageBox.js";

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
 * A PDF, as a link named by its file: fetched only when clicked (up to 20 MB each), then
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
              setError(isNotFound(err) ? MISSING : (err as Error).message);
            },
          );
        }}
      >
        {attachment.name}
      </a>{" "}
      <span className="text-xs text-slate-500">PDF · {sizeText(attachment.size)}</span>
    </span>
  );
}

/** The attachments of an entry, in the order they were sent: pictures inline, PDFs as links; nothing when it has none. */
export function Attachments({ attachments }: { attachments: readonly AttachmentSummary[] }) {
  if (attachments.length === 0) return null;
  return (
    <ul aria-label="Attached" className="mt-2 flex flex-col gap-2">
      {attachments.map((a) => (
        <li key={a.id} data-attachment={a.id}>
          {a.missing ? <Missing attachment={a} /> : a.kind === "application/pdf" ? <Pdf attachment={a} /> : <Picture attachment={a} />}
        </li>
      ))}
    </ul>
  );
}
