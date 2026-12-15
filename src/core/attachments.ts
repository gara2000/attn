// What a file attached to a conversation entry may be (Brief of media-support#128,
// decision 5 and m2): its kind, judged by its first bytes and never by its name or a
// type its sender declares, and the limits on its size and on how many go with one
// entry. The store's side (the table `attachments`, the files in `attachments/`) is in
// index.ts.

/** The kinds of file an entry can carry, as their media types: four kinds of picture and the PDF. SVG is not one: it can carry script. */
export const ATTACHMENT_KINDS = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/** The largest picture, in bytes: 5 MB, decimal (decision 5, m9). */
export const MAX_PICTURE_BYTES = 5_000_000;
/** The largest PDF, in bytes: 10 MB, decimal (decision 5 as amended after S1: the Read tool refuses about 18.9 MB). */
export const MAX_PDF_BYTES = 10_000_000;
/** How many attachments one entry carries at most. */
export const MAX_ATTACHMENTS = 5;
/** The longest name kept for an attachment, in characters. */
export const MAX_ATTACHMENT_NAME = 255;

/** A file sent with an entry: the name its sender gave it and its bytes. */
export interface AttachmentInput {
  name: string;
  content: Uint8Array;
}

/** Who attaches: the developer from the message box, or an agent through `ask` or `note`. Only the wording of a refusal differs. */
export type AttachmentSender = "developer" | "agent";

/** A file refused, or a set of files refused, with the reason; nothing was recorded. */
export class AttachmentError extends Error {
  constructor(message: string, from: AttachmentSender = "developer") {
    super(`${message} ${from === "agent" ? "Nothing was recorded." : "Nothing was sent."}`);
    this.name = "AttachmentError";
  }
}

const startsWith = (bytes: Uint8Array, at: number, text: string): boolean =>
  bytes.length >= at + text.length && [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

/** The kind of a file by its first bytes; undefined when it is none of the five. */
export function attachmentKind(bytes: Uint8Array): AttachmentKind | undefined {
  if (startsWith(bytes, 0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a")) return "image/gif";
  if (startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return "image/webp";
  if (startsWith(bytes, 0, "%PDF-")) return "application/pdf";
  return undefined;
}

/** A size as the refusals and the page say it: in MB, decimal, one decimal place under 10 MB. */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} kB`;
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** A kind as people name it: PNG, JPEG, GIF, WebP, PDF. */
export function attachmentKindName(kind: AttachmentKind): string {
  return { "image/png": "PNG", "image/jpeg": "JPEG", "image/gif": "GIF", "image/webp": "WebP", "application/pdf": "PDF" }[kind];
}

/** A file checked: its name as kept, its kind and its size. */
export interface CheckedAttachment {
  name: string;
  kind: AttachmentKind;
  content: Uint8Array;
}

/** The reason a message may not carry `count` attachments, or undefined when it may. */
export function tooManyAttachments(count: number): string | undefined {
  return count > MAX_ATTACHMENTS ? `A message carries at most ${MAX_ATTACHMENTS} attachments; this one has ${count}.` : undefined;
}

/** The reason an agent's call may not attach `count` files, worded for a tool call, or undefined when it may. */
export function tooManyForAgent(count: number): string | undefined {
  return count > MAX_ATTACHMENTS ? `An entry carries at most ${MAX_ATTACHMENTS} attachments; this call gives ${count}.` : undefined;
}

/**
 * The reason one file is refused, or undefined: its name empty or too long, a kind other
 * than the five, a picture or a PDF over its limit. `head` holds its first bytes (at
 * least 12, or all of it when shorter), `size` its size in bytes. The page asks it too.
 */
export function attachmentRefusal(given: string, head: Uint8Array, size: number): string | undefined {
  const name = given.trim();
  if (name === "") return "An attachment has no name.";
  if (name.length > MAX_ATTACHMENT_NAME) return `An attachment's name is at most ${MAX_ATTACHMENT_NAME} characters.`;
  const kind = attachmentKind(head);
  if (kind === undefined) return `${name} is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content.`;
  const limit = kind === "application/pdf" ? MAX_PDF_BYTES : MAX_PICTURE_BYTES;
  if (size > limit) {
    const what = kind === "application/pdf" ? "a PDF" : "a picture";
    return `${name} is over ${limit / 1_000_000} MB, the limit for ${what} (it is ${sizeText(size)}).`;
  }
  return undefined;
}

/**
 * The files of one entry checked, in order, or AttachmentError naming the first reason
 * to refuse them: too many, a name empty or too long, a kind other than the five, a
 * picture or a PDF over its limit.
 */
export function checkAttachments(files: readonly AttachmentInput[], from: AttachmentSender = "developer"): CheckedAttachment[] {
  const many = from === "agent" ? tooManyForAgent(files.length) : tooManyAttachments(files.length);
  if (many !== undefined) throw new AttachmentError(many, from);
  return files.map(({ name: given, content }) => {
    const reason = attachmentRefusal(given, content, content.length);
    if (reason !== undefined) throw new AttachmentError(reason, from);
    return { name: given.trim(), kind: attachmentKind(content)!, content };
  });
}

/** What refuses an entry that has attachments and no text (decision 6). */
export const ATTACHMENT_NEEDS_TEXT = "An attachment goes with a line of text: add a line saying what it is.";
