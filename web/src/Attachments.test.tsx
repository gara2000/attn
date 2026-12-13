import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Attachments } from "./Attachments.js";
import type { AttachmentSummary } from "./api.js";

/** Every attachment fetched, by path, with the key header it carried. */
let fetched: { path: string; key: string | null }[];
let made: number;

beforeEach(() => {
  fetched = [];
  made = 0;
  localStorage.setItem("attn.key", "the-key");
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    fetched.push({ path, key: new Headers(init.headers).get("X-Attn-Key") });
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
