import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Markdown } from "./Markdown.js";

afterEach(cleanup);

const show = (text: string) => render(<Markdown text={text} />).container;

describe("Markdown", () => {
  it("renders headings, emphasis, lists and inline code", () => {
    const page = show("# Fruit\n\nAsk me **apples or pears**, then write `fruit.txt`.\n\n- one\n- two\n");
    expect(screen.getByRole("heading", { level: 1, name: "Fruit" })).toBeTruthy();
    expect(page.querySelector("strong")?.textContent).toBe("apples or pears");
    expect(page.querySelector("code")?.textContent).toBe("fruit.txt");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["one", "two"]);
  });

  it("renders a table", () => {
    show("| a | b |\n|---|---|\n| 1 | 2 |\n");
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["a", "b"]);
    expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2"]);
  });

  it("keeps a code block's text exactly, so a text diagram stays aligned", () => {
    const diagram = "CLI ──▶ Core ──▶ sameboard.db\n         ▲\n         │\nDaemon ──┘";
    const page = show("```\n" + diagram + "\n```\n");
    const block = page.querySelector("pre > code");
    expect(block?.textContent).toBe(diagram + "\n");
  });

  it("opens links in a new tab, without a way back to the page", () => {
    show("[the docs](https://example.com/docs) and https://example.com/bare");
    const links = screen.getAllByRole("link") as HTMLAnchorElement[];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.com/docs", "https://example.com/bare"]);
    for (const a of links) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toBe("noopener noreferrer");
    }
  });

  // ADR 0005 took these three from knowledge of react-markdown; here they are proved.
  describe("untrusted text", () => {
    it("shows a script tag as harmless text: no script element", () => {
      const page = show("before\n\n<script>alert(1)</script>\n\nafter <script>alert(2)</script> end");
      expect(page.querySelector("script")).toBeNull();
      expect(page.textContent).toContain("<script>alert(1)</script>");
      expect(page.textContent).toContain("<script>alert(2)</script>");
    });

    it("shows an img tag with an onerror handler as harmless text: no image, no handler", () => {
      const page = show('<img src=x onerror="alert(1)">\n\ninline <img src=x onerror=alert(2)> too');
      expect(page.querySelector("img")).toBeNull();
      expect(page.querySelector("[onerror]")).toBeNull();
      expect(page.textContent).toContain('<img src=x onerror="alert(1)">');
    });

    it("drops a javascript: link's address, however it is written", () => {
      const page = show(
        "[x](javascript:alert(1)) [y](JaVaScRiPt:alert(2)) [z](  javascript:alert(3)) <javascript:alert(4)> " +
          "[v](vbscript:x) [d](data:text/html,<script>alert(5)</script>)\n\n[r]: javascript:alert(6)\n\n[ref][r]",
      );
      for (const a of page.querySelectorAll("a")) {
        expect(a.getAttribute("href") ?? "", a.outerHTML).not.toMatch(/script:|data:/i);
      }
      expect(page.innerHTML).not.toMatch(/href="\s*(javascript|vbscript|data):/i);
      // The link's text still shows.
      expect(page.textContent).toContain("x");
    });

    it("builds no other active element from HTML in the text", () => {
      const page = show(
        '<iframe src="https://example.com"></iframe>\n\n<a href="javascript:alert(1)" onclick="alert(2)">click</a>\n\n' +
          "<style>body{display:none}</style>\n\n<form action=/api/x><button>go</button></form>\n\n<svg onload=alert(3)></svg>",
      );
      expect(page.querySelector("iframe, a, style, form, button, svg, [onclick], [onload]")).toBeNull();
    });

    it("drops a javascript: image address too", () => {
      const page = show("![alt](javascript:alert(1))");
      expect(page.querySelector("img")?.getAttribute("src") ?? "").not.toMatch(/javascript:/i);
    });
  });
});
