import { useEffect, useRef } from "react";
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, prosePluginsCtx, rootCtx, serializerCtx } from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import { commonmark, remarkPreserveEmptyLinePlugin } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { Plugin, type EditorState } from "@milkdown/kit/prose/state";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { replaceAll } from "@milkdown/kit/utils";

/**
 * The views of the fields on the page, by their editable element: for the tests' typing helper
 * (`web/src/typing.ts`) alone, which types through the view as the browser's input would.
 */
const views = new WeakMap<Element, EditorView>();

/** The editor view of a field's editable element (its `textbox`), for the tests' typing helper. */
export function viewOf(element: Element): EditorView | undefined {
  return views.get(element);
}

/** Whether a document holds nothing a developer typed: one empty paragraph. */
function isEmpty(state: EditorState): boolean {
  const { doc } = state;
  return doc.childCount === 1 && doc.firstChild!.type.name === "paragraph" && doc.firstChild!.content.size === 0;
}

/** The Markdown of a document, without the line end the serializer puts after the last block: an empty box is `""`. */
function serialize(editor: Editor, doc: ProseNode): string {
  return editor.action((ctx) => ctx.get(serializerCtx)(doc)).replace(/\n+$/, "");
}

/**
 * Commonmark without the plugin that writes an empty paragraph as `<br />`: an empty line typed
 * between two blocks is not stored, the blocks are written one blank line apart (Brief of #455,
 * decision 3). The page's renderer never parses HTML, so a `<br />` would show as its text.
 */
const markdown = commonmark.filter((plugin) => !remarkPreserveEmptyLinePlugin.includes(plugin));

/**
 * The page's one box that edits Markdown, formatted as it is typed (Milkdown: commonmark, GFM, history,
 * clipboard): a string in, a string out. Everything that speaks Milkdown lives here.
 *
 * `onChange` gets the Markdown at each change the developer makes, at once (never debounced, so that a send
 * right after typing sends what was typed), and never otherwise: not at mount, not for Milkdown's own
 * rewriting of the text it was given (a table re-padded, `*` bullets made `-`), not for a `value` the caller
 * sets. So a caller keeps the very string it gave until the developer types.
 *
 * A `value` different from the last Markdown the field gave or was given replaces what the box holds, its
 * history included (the empty text after a send, a kept draft on return).
 *
 * HTML in the text stays text: Milkdown's `html` node shows its source as text, never as elements.
 */
export function MarkdownField({
  value,
  onChange,
  label,
  placeholder,
  describedBy,
  disabled = false,
  onPaste,
  onSubmit,
  autoFocus = false,
  className = "",
}: {
  value: string;
  onChange: (markdown: string) => void;
  /** The box's accessible name, its `aria-label`. */
  label: string;
  /** Shown while the box is empty. */
  placeholder?: string;
  /** The id of what describes the box, its `aria-describedby`. */
  describedBy?: string;
  /** While true, the box cannot be typed in. */
  disabled?: boolean;
  /** A paste, before the editor reads it; the editor leaves alone a paste whose default it prevents. */
  onPaste?: (event: ClipboardEvent) => void;
  /** Cmd+Enter or Ctrl+Enter. */
  onSubmit?: () => void;
  /** Puts the caret in the box once it is made, as a `<textarea>`'s `autoFocus` does. */
  autoFocus?: boolean;
  /** Classes of the box around the editable element (its size). */
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  // The latest props, read by the editor's callbacks, which are made once.
  const props = useRef({ onChange, label, placeholder, describedBy, disabled, onPaste, onSubmit, autoFocus });
  props.current = { onChange, label, placeholder, describedBy, disabled, onPaste, onSubmit, autoFocus };
  // The Markdown the field last gave or was given: a `value` equal to it is what the box already holds.
  const known = useRef(value);
  // The Markdown of what the box holds as the field set it, typed nothing since: a change that writes it is not the developer's.
  const baseline = useRef<string>(undefined);
  // Set while the field itself changes the document (made, or a `value` set by the caller): such a change is not reported.
  const setting = useRef(true);
  // The value to show once the editor is ready, when the caller set one while it was being made.
  const pending = useRef<string>(undefined);
  const editor = useRef<Editor>(undefined);

  useEffect(() => {
    const element = root.current!;
    let destroyed = false;
    let made: Editor | undefined;
    const attributes = (state: EditorState): Record<string, string> => {
      const p = props.current;
      const shown: Record<string, string> = {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": p.label,
        // `markdown` gives it the look of rendered Markdown (index.css), so that it reads as it will be shown.
        class: `markdown markdown-field-input${isEmpty(state) ? " is-empty" : ""}`,
      };
      if (p.describedBy !== undefined) shown["aria-describedby"] = p.describedBy;
      if (p.placeholder !== undefined) shown["data-placeholder"] = p.placeholder;
      if (p.disabled) shown["aria-disabled"] = "true";
      return shown;
    };
    // Reports each change of the document to `onChange`, unless the field made it or it writes what the field set.
    const reporter = new Plugin({
      view: () => ({
        update: (v, previous) => {
          if (setting.current || v.state.doc.eq(previous.doc)) return;
          const text = serialize(made!, v.state.doc);
          if (text === baseline.current) return;
          baseline.current = undefined;
          known.current = text;
          props.current.onChange(text);
        },
      }),
    });
    made = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, element);
        ctx.set(defaultValueCtx, known.current);
        ctx.update(editorViewOptionsCtx, (options) => ({
          ...options,
          attributes,
          editable: () => !props.current.disabled,
          handleKeyDown: (_, event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return false;
            event.preventDefault();
            props.current.onSubmit?.();
            return true;
          },
          handleDOMEvents: {
            paste: (_, event) => {
              props.current.onPaste?.(event);
              return event.defaultPrevented;
            },
            // Files dropped are the caller's to take (the message box's form): the editor leaves them alone.
            dragover: (_, event) => [...(event.dataTransfer?.types ?? [])].includes("Files"),
            drop: (_, event) => [...(event.dataTransfer?.types ?? [])].includes("Files"),
          },
        }));
        ctx.update(prosePluginsCtx, (plugins) => [...plugins, reporter]);
      })
      .use(markdown)
      .use(gfm)
      .use(history)
      .use(clipboard);
    void made.create().then(() => {
      if (destroyed) {
        void made!.destroy();
        return;
      }
      editor.current = made;
      // What Milkdown dispatched while it made the editor (its own normalising) was not typed.
      setting.current = false;
      made!.action((ctx) => {
        const v = ctx.get(editorViewCtx);
        view.current = v;
        views.set(v.dom, v);
        baseline.current = serialize(made!, v.state.doc);
        if (props.current.autoFocus) v.focus();
      });
      if (pending.current !== undefined) {
        const text = pending.current;
        pending.current = undefined;
        show(text);
      }
    });
    return () => {
      destroyed = true;
      if (editor.current === made) {
        editor.current = undefined;
        view.current = undefined;
        void made!.destroy();
      }
    };
    // The editor is made once; its callbacks read the latest props through `props`.
  }, []);

  // Puts a text the caller set in the box, unreported.
  const show = (text: string) => {
    const made = editor.current;
    if (made === undefined) {
      pending.current = text;
      return;
    }
    setting.current = true;
    try {
      made.action(replaceAll(text, true));
      made.action((ctx) => {
        const v = ctx.get(editorViewCtx);
        views.set(v.dom, v);
        baseline.current = serialize(made, v.state.doc);
      });
    } finally {
      setting.current = false;
    }
  };

  useEffect(() => {
    if (value === known.current) return;
    known.current = value;
    show(value);
  });

  // The attributes and whether the box can be typed in follow the props.
  useEffect(() => {
    view.current?.setProps({});
  }, [label, placeholder, describedBy, disabled]);

  return <div ref={root} className={`markdown-field ${disabled ? "is-disabled" : ""} ${className}`} />;
}
