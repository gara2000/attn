import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MarkdownField } from "./MarkdownField.js";
import { fieldReady, fieldText, pressKey, typeInto } from "./typing.js";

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
});
