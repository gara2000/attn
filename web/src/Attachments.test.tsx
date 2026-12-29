import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Attachments, AttachmentRows } from "./Attachments.js";
import type { AttachmentSummary } from "./api.js";

/** Every attachment fetched, by path, with the key header it carried. */
let fetched: { path: string; key: string | null }[];
let made: number;

beforeEach(() => {
  fetched = [];
  made = 0;
  localStorage.setItem("sameboard.key", "the-key");
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    fetched.push({ path, key: new Headers(init.headers).get("X-Sameboard-Key") });
    if (path.endsWith("/9")) return Response.json({ error: "The file of gone.png is missing." }, { status: 404 });
    return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": path.endsWith("/2") ? "application/pdf" : "image/png" } });
  });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => `blob:http://localhost/${++made}`, revokeObjectURL: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const picture: AttachmentSummary = { id: 1, name: "shot.png", kind: "image/png", size: 120_000, missing: false };
const pdf: AttachmentSummary = { id: 2, name: "spec.pdf", kind: "application/pdf", size: 2_400_000, missing: false };

describe("an entry's attachments", () => {
  it("shows nothing for an entry without any", () => {
    const { container } = render(<Attachments attachments={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows a picture inline from a blob: address, fetched with the page's key, named with its size", async () => {
    render(<Attachments attachments={[picture]} />);
    const img = (await screen.findByRole("img", { name: "shot.png" })) as HTMLImageElement;
    expect(img.src).toMatch(/^blob:/);
    expect(fetched).toEqual([{ path: "/api/attachments/1", key: "the-key" }]);
    expect(screen.getByText("shot.png · 120 kB")).toBeTruthy();
  });

  it("names a PDF as a link, fetched only when clicked, then opened in a new tab from memory", async () => {
    const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    const open = vi.fn(() => tab);
    vi.stubGlobal("open", open);
    render(<Attachments attachments={[pdf]} />);
    const link = screen.getByRole("link", { name: "spec.pdf" });
    expect(screen.getByText("PDF · 2.4 MB")).toBeTruthy();
    expect(fetched).toEqual([]);
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith("", "_blank");
    await waitFor(() => expect(tab.location.href).toMatch(/^blob:/));
    expect(tab.opener).toBeNull();
    expect(fetched).toEqual([{ path: "/api/attachments/2", key: "the-key" }]);
  });

  it("says an attachment whose file is missing is missing, from its row or from its route, without breaking", async () => {
    render(
      <Attachments
        attachments={[
          { ...picture, id: 5, name: "lost.png", missing: true },
          { ...picture, id: 9, name: "gone.png" },
        ]}
      />,
    );
    expect(screen.getByText("lost.png: the file is missing")).toBeTruthy();
    expect(await screen.findByText("gone.png: the file is missing")).toBeTruthy();
    expect(fetched.map((f) => f.path)).toEqual(["/api/attachments/9"]);
  });
});

describe("the left column's attachments", () => {
  const msg = (kind: string, ...attachments: AttachmentSummary[]) => ({ kind, attachments });

  it("shows nothing when there are none", () => {
    const { container } = render(<AttachmentRows messages={[msg("question"), msg("developer")]} />);
    expect(container.innerHTML).toBe("");
  });

  it("splits Input from Output, newest first, leaving out an empty part, each with name, kind and size", async () => {
    const other = { ...picture, id: 3, name: "later.png" };
    render(<AttachmentRows messages={[msg("developer", pdf), msg("question", picture), msg("note", other)]} />);
    const input = screen.getByRole("list", { name: "Input" });
    expect(input.textContent).toContain("spec.pdf");
    expect(input.textContent).toContain("PDF, 2.4 MB");
    const output = screen.getByRole("list", { name: "Output" });
    expect([...output.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["later.png", "shot.png"]);
    expect(output.textContent).toContain("PNG, 120 kB");
    cleanup();
    render(<AttachmentRows messages={[msg("developer", pdf)]} />);
    expect(screen.queryByRole("list", { name: "Output" })).toBeNull();
  });

  it("lists a missing file as missing, with no preview and no download", () => {
    render(<AttachmentRows messages={[msg("note", { ...picture, missing: true })]} />);
    expect(screen.getByText("shot.png: the file is missing")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(fetched).toEqual([]);
  });

  it("downloads under the name in its row, from a blob: address, fetched with the key", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe("spec.pdf");
      expect(this.href).toMatch(/^blob:/);
    });
    render(<AttachmentRows messages={[msg("developer", pdf)]} />);
    fireEvent.click(screen.getByRole("button", { name: "Download spec.pdf" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(fetched).toEqual([{ path: "/api/attachments/2", key: "the-key" }]);
    click.mockRestore();
  });

  it("puts the same download control on an attachment of the conversation where asked, and none otherwise", () => {
    render(<Attachments attachments={[pdf]} download />);
    expect(screen.getByRole("button", { name: "Download spec.pdf" })).toBeTruthy();
    cleanup();
    render(<Attachments attachments={[pdf]} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names a WebP as the core does", () => {
    render(<AttachmentRows messages={[msg("note", { ...picture, kind: "image/webp" })]} />);
    expect(screen.getByText(/WebP, 120 kB/)).toBeTruthy();
  });

  it("keeps the row and its Download when opening fails, saying why beside it", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    render(<AttachmentRows messages={[msg("note", { ...pdf, id: 4 })]} />);
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down");
    });
    fireEvent.click(screen.getByRole("link", { name: "spec.pdf" }));
    expect((await screen.findByRole("alert")).textContent).toBe("network down");
    expect(screen.getByRole("button", { name: "Download spec.pdf" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "spec.pdf" })).toBeTruthy();
  });

  it("shows a picture without its preview when the preview cannot be fetched, keeping the row", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down");
    });
    const { container } = render(<AttachmentRows messages={[msg("note", picture)]} />);
    await waitFor(() => expect(container.querySelector("li > span.bg-sunken")).toBeNull());
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Download shot.png" })).toBeTruthy();
  });
});
