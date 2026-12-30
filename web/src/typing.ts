import { act, createEvent, fireEvent, waitFor } from "@testing-library/react";
import { TextSelection } from "@milkdown/kit/prose/state";
import { viewOf } from "./MarkdownField.js";

/**
 * The component tests' one way to type into a `MarkdownField` (CLAUDE.md): jsdom has no input of its own
 * for a `contenteditable`, so this does what the browser's typing does to the editor. Each character goes
 * through the editor's `handleTextInput` (where Milkdown's input rules turn `# ` into a heading and
 * `**bold**` into bold), else is inserted; a `\n` is the Enter key, given to the editor's keymap.
 * Never `fireEvent.change`, which a `contenteditable` ignores.
 */
export async function typeInto(box: HTMLElement, text: string): Promise<void> {
  const view = await editorOf(box);
  await act(async () => {
    view.focus();
    for (const char of text) {
      if (char === "\n") {
        fireEvent.keyDown(view.dom, { key: "Enter", code: "Enter", keyCode: 13 });
        continue;
      }
      const { from, to } = view.state.selection;
      const handled = view.someProp("handleTextInput", (f) => f(view, from, to, char, () => view.state.tr.insertText(char, from, to)));
      if (!handled) view.dispatch(view.state.tr.insertText(char, from, to));
    }
  });
}

/** Empties a field as a developer would: everything selected, then deleted. */
export async function clearField(box: HTMLElement): Promise<void> {
  const view = await editorOf(box);
  await act(async () => {
    const { doc } = view.state;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 0, doc.content.size)).deleteSelection());
  });
}

/** A key pressed in a field (Enter, with its modifiers), given to the editor as the browser would. */
export async function pressKey(box: HTMLElement, key: string, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean } = {}): Promise<void> {
  const view = await editorOf(box);
  await act(async () => {
    fireEvent.keyDown(view.dom, { key, code: key, keyCode: key === "Enter" ? 13 : 0, ...modifiers });
  });
}

/**
 * A paste into a field, as the browser gives it: a `paste` event on its editable element whose `clipboardData`
 * holds the HTML, the plain text and the files given. Returns the event, to read whether its default was prevented.
 */
export async function pasteInto(box: HTMLElement, data: { html?: string; text?: string; files?: File[] }): Promise<Event> {
  const view = await editorOf(box);
  const files = data.files ?? [];
  const types = [...(data.html ? ["text/html"] : []), ...(data.text ? ["text/plain"] : []), ...(files.length ? ["Files"] : [])];
  const clipboardData = { files, types, getData: (type: string) => (type === "text/html" ? (data.html ?? "") : type === "text/plain" ? (data.text ?? "") : "") };
  const event = createEvent.paste(view.dom, { clipboardData });
  await act(async () => {
    view.focus();
    fireEvent(view.dom, event);
  });
  return event;
}

/** What a field shows, as text: its editable element's text, line by line per block. */
export function fieldText(box: HTMLElement): string {
  const view = viewOf(box);
  if (view === undefined) return "";
  // An `html` node shows its source as text; a line break is a new line.
  return view.state.doc.textBetween(0, view.state.doc.content.size, "\n", (node) =>
    node.type.name === "html" ? String(node.attrs.value) : node.type.name === "hardbreak" ? "\n" : "",
  );
}

/** The editor of a field once it is made (Milkdown makes it asynchronously). */
async function editorOf(box: HTMLElement) {
  await waitFor(() => {
    if (viewOf(box) === undefined) throw new Error("the field's editor is not made yet");
  });
  return viewOf(box)!;
}

/** Waits until a field's editor is made, so that its text can be read. */
export async function fieldReady(box: HTMLElement): Promise<void> {
  await editorOf(box);
}
