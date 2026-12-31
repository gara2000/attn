import { useEffect, useRef } from "react";
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, prosePluginsCtx, rootCtx, serializerCtx } from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import { commonmark, remarkPreserveEmptyLinePlugin } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { InputRule, inputRules } from "@milkdown/kit/prose/inputrules";
import { Plugin, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { DOMSerializer, Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { canJoin, findWrapping } from "@milkdown/kit/prose/transform";
import type { EditorView, NodeView, ViewMutationRecord } from "@milkdown/kit/prose/view";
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

/** Selects the whole document of an editor view and deletes it, for the tests' typing helper. */
export function clearView(view: EditorView): void {
  const { doc } = view.state;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 0, doc.content.size)).deleteSelection());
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

/** The characters that end a tag's name or an attribute's name, by the HTML tokenizer. */
const tagName = /[a-zA-Z][^\t\n\f\r />]*/y;
const attributeName = /[^\t\n\f\r />][^\t\n\f\r />=]*/y;
const space = /[\t\n\f\r ]*/y;
const unquoted = /[^\t\n\f\r >]*/y;

/** The text matched by a sticky pattern at `at`, or `""`. */
function matchAt(pattern: RegExp, text: string, at: number): string {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? "";
}

/**
 * Pasted HTML without what the page's security policy (`style-src 'self'`) would refuse when the browser parses it:
 * every `style` attribute, and the `<style>` elements (and `<script>` ones, never kept anyway), taken out of the
 * string before any element is made of it (Brief of #455, decision 2). The structure (tables, lists, bold, links,
 * code) stays; colours and a table's column alignment go. Read as the HTML tokenizer reads a start tag, on the
 * string itself: a parse into elements, even in a detached document, is what the browser refuses.
 */
export function withoutStyles(html: string): string {
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      out += html.slice(at);
      break;
    }
    out += html.slice(at, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      const stop = end < 0 ? html.length : end + 3;
      out += html.slice(open, stop);
      at = stop;
      continue;
    }
    const name = matchAt(tagName, html, open + 1);
    if (name === "") {
      out += "<";
      at = open + 1;
      continue;
    }
    // The start tag's attributes, each kept as written but `style`.
    let i = open + 1 + name.length;
    let kept = "";
    let selfClosing = false;
    while (i < html.length) {
      i += matchAt(space, html, i).length;
      if (html[i] === ">") {
        i += 1;
        break;
      }
      if (html[i] === "/") {
        selfClosing = html[i + 1] === ">";
        i += 1;
        continue;
      }
      const attribute = matchAt(attributeName, html, i);
      if (attribute === "") break;
      let end = i + attribute.length;
      const afterName = end + matchAt(space, html, end).length;
      if (html[afterName] === "=") {
        const valueAt = afterName + 1 + matchAt(space, html, afterName + 1).length;
        const quote = html[valueAt];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, valueAt + 1);
          end = close < 0 ? html.length : close + 1;
        } else {
          end = valueAt + matchAt(unquoted, html, valueAt).length;
        }
      }
      if (attribute.toLowerCase() !== "style") kept += ` ${html.slice(i, end)}`;
      i = end;
    }
    const lower = name.toLowerCase();
    if (lower === "style" || lower === "script") {
      // The element whole, up to its end tag (the rest, when it has none).
      const close = html.toLowerCase().indexOf(`</${lower}`, i);
      const stop = close < 0 ? -1 : html.indexOf(">", close);
      at = stop < 0 ? html.length : stop + 1;
      continue;
    }
    out += `<${name}${kept}${selfClosing ? " /" : ""}>`;
    at = i;
  }
  return out;
}

/**
 * A list item shown by the field: a task item (`checked` true or false) as a checkbox the developer ticks by a click,
 * which sets `checked` on the item, then its content; any other item as the preset draws it. The checkbox is a native
 * `<input>`, so it has the role `checkbox` and its state, and no `style` attribute is set.
 */
function listItemView(node: ProseNode, view: EditorView, getPos: () => number | undefined): NodeView {
  const task = node.attrs.checked != null;
  if (!task) {
    const { dom, contentDOM } = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
    let shown = node;
    return {
      dom,
      contentDOM,
      update: (next) => {
        if (!next.sameMarkup(shown)) return false;
        shown = next;
        return true;
      },
    };
  }
  const dom = document.createElement("li");
  const mark = document.createElement("span");
  mark.className = "task-item-mark";
  mark.contentEditable = "false";
  const box = document.createElement("input");
  box.type = "checkbox";
  mark.appendChild(box);
  const contentDOM = document.createElement("div");
  contentDOM.className = "task-item-text";
  dom.append(mark, contentDOM);
  let current = node;
  const show = (item: ProseNode) => {
    dom.setAttribute("data-item-type", "task");
    dom.setAttribute("data-list-type", String(item.attrs.listType));
    dom.setAttribute("data-checked", String(item.attrs.checked));
    box.checked = item.attrs.checked === true;
    box.disabled = !view.editable;
  };
  show(node);
  // The selection stays where it was: a click on the box ticks it, nothing else.
  box.addEventListener("mousedown", (event) => event.preventDefault());
  box.addEventListener("change", () => {
    const pos = getPos();
    if (pos === undefined || !view.editable) {
      box.checked = current.attrs.checked === true;
      return;
    }
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, checked: box.checked }));
  });
  return {
    dom,
    contentDOM,
    update: (next) => {
      if (next.type !== node.type || next.attrs.checked == null) return false;
      current = next;
      show(next);
      return true;
    },
    stopEvent: (event) => event.target === box,
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.type !== "selection" && mark.contains(mutation.target),
  };
}

/**
 * `[ ] ` or `[x] ` typed at the start of a paragraph that is in no list makes it a task item of a new bullet list,
 * unticked or ticked, so that it is stored as `- [ ] ` and not as the text `\[ ] ` (Brief of #455, decision 4).
 * At the start of a task item it sets the item's state; inside any other list item, the gfm preset's own rule does it.
 */
const taskItemRule = new InputRule(/^\[([ xX])\] $/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  const { schema } = state;
  if ($start.parent.type !== schema.nodes.paragraph) return null;
  const checked = match[1]!.toLowerCase() === "x";
  for (let depth = $start.depth; depth > 0; depth--) {
    const item = $start.node(depth);
    if (item.type !== schema.nodes.list_item) continue;
    // A task item already (the one Enter made after another): its first line's `[x] ` ticks or unticks it.
    if (item.attrs.checked == null || depth !== $start.depth - 1 || $start.index(depth) !== 0) return null;
    return state.tr.delete(start, end).setNodeMarkup($start.before(depth), undefined, { ...item.attrs, checked });
  }
  const tr = state.tr.delete(start, end);
  const range = tr.doc.resolve(start).blockRange();
  const wrapping = range && findWrapping(range, schema.nodes.bullet_list!);
  if (!range || !wrapping) return null;
  const wrappers = wrapping.map((w) =>
    w.type === schema.nodes.list_item ? { type: w.type, attrs: { ...w.attrs, checked } } : w.type === schema.nodes.bullet_list ? { type: w.type, attrs: { ...w.attrs, marker: "-" } } : w,
  );
  tr.wrap(range, wrappers);
  // Right below a bullet list, the item goes on with it, as Milkdown's own `- ` does.
  if (tr.doc.resolve(range.start).nodeBefore?.type === schema.nodes.bullet_list && canJoin(tr.doc, range.start)) tr.join(range.start);
  return tr;
});

/**
 * A pasted slice with no table cell aligned: a pasted cell reads as aligned left (gfm's parse rule), and an aligned
 * cell is drawn with a `style` attribute, which the page's policy refuses. Pasted tables lose their alignment
 * (Brief of #455, decision 2). A pasted bullet list is written with `-`, as one typed.
 */
function unaligned(fragment: Fragment): Fragment {
  const nodes: ProseNode[] = [];
  fragment.forEach((node) => {
    const content = unaligned(node.content);
    const attrs =
      "alignment" in node.attrs && node.attrs.alignment != null
        ? { ...node.attrs, alignment: null }
        : node.type.name === "bullet_list" && node.attrs.marker == null
          ? { ...node.attrs, marker: "-" }
          : node.attrs;
    nodes.push(attrs === node.attrs && content === node.content ? node : node.type.create(attrs, content, node.marks));
  });
  return nodes.every((node, i) => node === fragment.child(i)) ? fragment : Fragment.from(nodes);
}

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
 *
 * A paste of HTML keeps its structure, its `style` attributes and `<style>` elements taken out first
 * (`withoutStyles`); a paste of plain text is read as Markdown. Task items (`- [ ]`, `- [x]`) are checkboxes
 * ticked by a click, and `[ ] ` typed at a line's start makes one.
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
    // Pasted HTML cleaned before ProseMirror parses it; task items drawn as checkboxes.
    const pasteAndTasks = new Plugin({
      props: {
        transformPastedHTML: (html) => withoutStyles(html),
        transformPasted: (slice) => new Slice(unaligned(slice.content), slice.openStart, slice.openEnd),
        nodeViews: { list_item: listItemView },
      },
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
        ctx.update(prosePluginsCtx, (plugins) => [...plugins, reporter, pasteAndTasks, inputRules({ rules: [taskItemRule] })]);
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
