import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MarkdownField, withoutStyles } from "./MarkdownField.js";
import { fieldReady, fieldText, pasteInto, pressKey, typeInto } from "./typing.js";

afterEach(cleanup);

/** A field held by a caller, as the message box holds it; `changes` is every text `onChange` gave. */
function Held({ initial = "", changes }: { initial?: string; changes: string[] }) {
  const [text, setText] = useState(initial);
  return (
    <>
      <MarkdownField
        value={text}
        label="Text"
        placeholder="Your text"
        onChange={(t) => {
          changes.push(t);
          setText(t);
        }}
      />
      <output data-testid="held">{text}</output>
      <button type="button" onClick={() => setText("")}>
        Empty
      </button>
    </>
  );
}

const box = () => screen.findByRole("textbox", { name: "Text" });
const held = () => screen.getByTestId("held").textContent;

describe("the Markdown field", () => {
  it("formats Markdown as it is typed and gives it back as Markdown", async () => {
    const changes: string[] = [];
    render(<Held changes={changes} />);
    const field = await box();
    await typeInto(field, "# Title\n**bold** words\n- item");
    expect(field.querySelector("h1")?.textContent).toBe("Title");
    expect(field.querySelector("strong")?.textContent).toBe("bold");
    expect(field.querySelector("ul li")?.textContent).toBe("item");
    expect(held()).toBe("# Title\n\n**bold** words\n\n- item");
  });

  it("makes a code block of a fence typed at a line's start", async () => {
    const changes: string[] = [];
    render(<Held changes={changes} />);
    const field = await box();
    await typeInto(field, "```\nconst a = 1;");
    expect(field.querySelector("pre code")?.textContent).toBe("const a = 1;");
    expect(held()).toBe("```\nconst a = 1;\n```");
  });

  it("says nothing until the developer types", async () => {
    const onChange = vi.fn();
    const rewritten = "| a | b |\n|-|-|\n| 1 | 2 |\n\n* one\n* two\n\nTitle\n=====\n\n__strong__ text\n";
    const { rerender } = render(<MarkdownField value={rewritten} label="Text" onChange={onChange} />);
    const field = await box();
    expect(field.querySelector("table")).not.toBeNull();
    expect(field.querySelector("h1")?.textContent).toBe("Title");
    // A caller giving the same text again, and the box's props changing, are not changes either.
    rerender(<MarkdownField value={rewritten} label="Text" placeholder="Other" onChange={onChange} />);
    rerender(<MarkdownField value={"* changed by the caller\n"} label="Text" onChange={onChange} />);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(onChange).not.toHaveBeenCalled();
    expect(field.querySelector("li")?.textContent?.trim()).toBe("changed by the caller");
    await typeInto(field, "!");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("stores no empty line", async () => {
    const changes: string[] = [];
    render(<Held changes={changes} />);
    const field = await box();
    await typeInto(field, "First\n\n\nSecond");
    expect(held()).toBe("First\n\nSecond");
    expect(changes.some((c) => c.includes("<br"))).toBe(false);
  });

  it("keeps HTML as text", async () => {
    const html = "<script>alert(1)</script> and <img src=x onerror=alert(1)>";
    // No element made of the text: no script, and no picture but ProseMirror's own empty separator (no source, no
    // handler), which it puts after an inline atom ending a line so that the caret can stand there.
    const noElement = (root: ParentNode) => {
      expect(root.querySelectorAll("script")).toHaveLength(0);
      for (const img of root.querySelectorAll("img")) {
        expect(img.className).toBe("ProseMirror-separator");
        expect(img.getAttributeNames().sort()).toEqual(["alt", "class"]);
      }
    };
    const onChange = vi.fn();
    render(<MarkdownField value={html} label="Text" onChange={onChange} />);
    const field = await box();
    expect(fieldText(field)).toBe(html);
    noElement(field);
    cleanup();
    const changes: string[] = [];
    render(<Held changes={changes} />);
    const typed = await box();
    await typeInto(typed, html);
    expect(fieldText(typed)).toBe(html);
    noElement(document);
    // Typed, it is text, stored escaped so that the page shows it as typed.
    expect(held()).toBe("\\<script>alert(1)\\</script> and \\<img src=x onerror=alert(1)>");
  });

  it("makes a new paragraph on Enter and a line break on Shift+Enter", async () => {
    const changes: string[] = [];
    render(<Held changes={changes} />);
    const field = await box();
    await typeInto(field, "one");
    await pressKey(field, "Enter", { shiftKey: true });
    await typeInto(field, "two");
    await pressKey(field, "Enter");
    await typeInto(field, "three");
    expect(field.querySelectorAll("p")).toHaveLength(2);
    expect(field.querySelector("p br")).not.toBeNull();
    expect(held()).toBe("one\\\ntwo\n\nthree");
  });

  it("calls onSubmit on Cmd+Enter and Ctrl+Enter, changing nothing", async () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    render(<MarkdownField value="ready" label="Text" onChange={onChange} onSubmit={onSubmit} />);
    const field = await box();
    await pressKey(field, "Enter", { metaKey: true });
    await pressKey(field, "Enter", { ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
    expect(fieldText(field)).toBe("ready");
  });

  it("shows a text its caller sets, and its placeholder while empty", async () => {
    const changes: string[] = [];
    render(<Held initial="**kept** draft" changes={changes} />);
    const field = await box();
    expect(field.querySelector("strong")?.textContent).toBe("kept");
    expect(field.classList.contains("is-empty")).toBe(false);
    screen.getByRole("button", { name: "Empty" }).click();
    await vi.waitFor(() => expect(fieldText(field)).toBe(""));
    expect(field.classList.contains("is-empty")).toBe(true);
    expect(field.getAttribute("data-placeholder")).toBe("Your text");
    expect(changes).toEqual([]);
  });

  it("cannot be typed in while disabled", async () => {
    const { rerender } = render(<MarkdownField value="" label="Text" onChange={() => {}} disabled />);
    const field = await box();
    await fieldReady(field);
    expect(field.getAttribute("contenteditable")).toBe("false");
    expect(field.getAttribute("aria-disabled")).toBe("true");
    rerender(<MarkdownField value="" label="Text" onChange={() => {}} />);
    await vi.waitFor(() => expect(field.getAttribute("contenteditable")).toBe("true"));
  });

  describe("a paste", () => {
    const styled =
      '<meta charset="utf-8"><style>td { color: red }</style><table><thead><tr><th style="text-align:right">Name</th><th>Size</th></tr></thead>' +
      '<tbody><tr><td style="text-align:right">one</td><td>1</td></tr></tbody></table>' +
      '<p>Some <b style="color:red">bold</b> text</p><ul style="margin:0"><li STYLE=\'x\'>first</li><li>second</li></ul>';

    it("of HTML keeps its structure, its styles taken out before it is parsed", async () => {
      const changes: string[] = [];
      render(<Held changes={changes} />);
      const field = await box();
      const event = await pasteInto(field, { html: styled, text: "Name Size one 1 Some bold text first second" });
      expect(event.defaultPrevented).toBe(true);
      expect(field.querySelector("table")).not.toBeNull();
      expect(field.querySelector("strong")?.textContent).toBe("bold");
      expect([...field.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["first", "second"]);
      expect(field.querySelector("[style]")).toBeNull();
      expect(document.querySelector("style")).toBeNull();
      const stored = held()!;
      expect(stored).toMatch(/\| Name +\| Size +\|/);
      expect(stored).toMatch(/\| one +\| 1 +\|/);
      expect(stored).toContain("Some **bold** text");
      expect(stored).toContain("- first");
      expect(stored).toContain("- second");
    });

    it("is cleaned on the string: style attributes and style and script elements out, the rest as written", () => {
      expect(withoutStyles('<p style="a:b" class=x>t</p>')).toBe('<p class=x>t</p>');
      expect(withoutStyles("<td STYLE = 'text-align:right' colspan=2>1</td>")).toBe("<td colspan=2>1</td>");
      expect(withoutStyles('<b style=color:red>bold</b>')).toBe("<b>bold</b>");
      expect(withoutStyles('<a href="x>y" style="c">l</a>')).toBe('<a href="x>y">l</a>');
      expect(withoutStyles("<br/><img src=a style=b />")).toBe("<br /><img src=a />");
      expect(withoutStyles("a<style>p{}</style>b<SCRIPT>x()</script>c")).toBe("abc");
      expect(withoutStyles("<!-- <b style=x> -->1 < 2")).toBe("<!-- <b style=x> -->1 < 2");
      expect(withoutStyles("<p data-style='s' title=\"style\">t</p>")).toBe("<p data-style='s' title=\"style\">t</p>");
    });

    it("a pasted script stays out", async () => {
      const ran = vi.fn();
      (window as unknown as { ran: () => void }).ran = ran;
      const changes: string[] = [];
      render(<Held changes={changes} />);
      const field = await box();
      await pasteInto(field, { html: '<p>before</p><script>window.ran()</script><img src="x" onerror="window.ran()"><p>after</p>', text: "before after" });
      expect(document.querySelectorAll("script")).toHaveLength(0);
      expect(field.querySelector("[onerror]")).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(ran).not.toHaveBeenCalled();
      expect(held()).toContain("before");
      expect(held()).toContain("after");
      expect(held()).not.toContain("ran");
    });

    it("pasted Markdown text is read as Markdown", async () => {
      const changes: string[] = [];
      render(<Held changes={changes} />);
      const field = await box();
      await pasteInto(field, { text: "| a | b |\n| - | - |\n| 1 | 2 |\n\n- one\n- two\n" });
      expect(field.querySelector("table")).not.toBeNull();
      expect([...field.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["one", "two"]);
      expect(held()).toMatch(/\| a +\| b +\|/);
      expect(held()).toContain("- one\n- two");
    });
  });

  describe("task items", () => {
    it("a task item is ticked by a click", async () => {
      const changes: string[] = [];
      render(<Held initial={"- [ ] todo\n- [x] done"} changes={changes} />);
      const field = await box();
      await vi.waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(2));
      const [todo, done] = screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(todo!.checked).toBe(false);
      expect(done!.checked).toBe(true);
      expect(field.querySelector("[style]")).toBeNull();
      expect(changes).toEqual([]);
      fireEvent.click(todo!);
      expect(held()).toBe("- [x] todo\n- [x] done");
      expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getAllByRole("checkbox")[1]!);
      expect(held()).toBe("- [x] todo\n- [ ] done");
      expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(1);
    });

    it("a typed task item is stored as one", async () => {
      const changes: string[] = [];
      render(<Held changes={changes} />);
      const field = await box();
      await typeInto(field, "[ ] todo");
      expect(held()).toBe("- [ ] todo");
      expect(screen.getByRole("checkbox", { checked: false })).toBeTruthy();
      await typeInto(field, "\nmore");
      expect(held()).toBe("- [ ] todo\n- [ ] more");
      cleanup();
      render(<Held changes={changes} />);
      const again = await box();
      await typeInto(again, "- [ ] todo\n[x] done");
      expect(held()).toBe("- [ ] todo\n- [x] done");
      expect(screen.getAllByRole("checkbox").map((c) => (c as HTMLInputElement).checked)).toEqual([false, true]);
    });

    it("cannot be ticked while the field is disabled", async () => {
      const onChange = vi.fn();
      render(<MarkdownField value={"- [ ] todo"} label="Text" onChange={onChange} disabled />);
      await box();
      const todo = (await screen.findByRole("checkbox")) as HTMLInputElement;
      expect(todo.disabled).toBe(true);
      fireEvent.click(todo);
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
