import { expect, test, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Pictures and PDFs attached from the message box (task 243): picked, listed, sent with a line,
// kept, and shown in the conversation after a reload: a picture inline from memory, a PDF
// opened in a new tab. The content security policy lets images come from blob: addresses only
// besides the page's own: a remote image in Markdown still does not load.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "What does the screen show?" });
});
test.afterAll(() => daemon.stop());
test.describe.configure({ mode: "serial" });
// Chromium itself, not its headless shell: the shell has no PDF viewer and downloads a PDF instead.
test.use({ channel: "chromium" });

// A 1×1 PNG and a one-page PDF.
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f5e8bb0000000049454e44ae426082",
  "hex",
);
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

function create(description: string): number {
  return Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", description))![1]);
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

test("answer an ask with a picture and a PDF picked in the box, see them after a reload, open the PDF", async ({ page, context }) => {
  const problems = watch(page);
  const id = create("Look at my screen");
  await expect.poll(() => sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);
  await page.goto(`${daemon.url}/tasks/${id}`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await expect(box.locator("[data-field=hint]")).toHaveText("Answers the question above");

  // Picked, listed by name, removable.
  await box.getByLabel("Attach files").setInputFiles([
    { name: "screen.png", mimeType: "image/png", buffer: PNG },
    { name: "spec.pdf", mimeType: "application/pdf", buffer: PDF },
    { name: "extra.png", mimeType: "image/png", buffer: PNG },
  ]);
  const picked = box.getByRole("list", { name: "Attachments" }).getByRole("listitem");
  await expect(picked).toHaveText([/screen\.png/, /spec\.pdf/, /extra\.png/]);
  await box.getByRole("button", { name: "Remove extra.png" }).click();
  await expect(picked).toHaveText([/screen\.png/, /spec\.pdf/]);

  await typeInBox(box.getByRole("textbox"), "The **header** overlaps the menu: see the screenshot and page 1.");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(`[data-answer="${id}-1"]`)).toContainText("overlaps the menu");

  // Kept: after a reload the entry shows the picture inline and the PDF as a named link.
  await page.reload();
  const answer = page.locator(`[data-answer="${id}-1"]`);
  const img = answer.getByRole("img", { name: "screen.png" });
  await expect(img).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
  const link = answer.getByRole("link", { name: "spec.pdf" });
  await expect(link).toBeVisible();

  // The PDF opens in a new tab, from memory, in the browser's PDF viewer, which the policy does not stop.
  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  const viewer: string[] = [];
  const tabProblems: string[] = [];
  tab.on("framenavigated", (f) => f.url().startsWith("chrome-extension://") && viewer.push(f.url()));
  tab.on("console", (m) => m.type() === "error" && tabProblems.push(m.text()));
  await expect.poll(() => tab.url()).toMatch(/^blob:http:\/\/(127\.0\.0\.1|localhost):\d+\//);
  await expect.poll(() => tab.evaluate(() => document.contentType)).toBe("application/pdf");
  await expect.poll(() => viewer.length).toBeGreaterThan(0);
  expect(tabProblems).toEqual([]);
  await tab.close();

  // The files are in the home, named by their ids.
  expect(readdirSync(join(daemon.home, "attachments")).sort()).toEqual(["1", "2"]);
  expect(problems).toEqual([]);
});

test("paste a picture and drop a PDF on the box, send, and see both after a reload", async ({ page }) => {
  const problems = watch(page);
  const id = create("Look at my pasted screen");
  await expect.poll(() => sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);
  await page.goto(`${daemon.url}/tasks/${id}`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  const textbox = box.getByRole("textbox");

  // Events built in the page with a real DataTransfer holding a real File, as the browser makes them.
  const fire = (kind: "paste" | "drop", name: string, type: string, bytes: number[]) =>
    textbox.evaluate(
      (el, { kind, name, type, bytes }) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], name, { type }));
        const event =
          kind === "paste"
            ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
            : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      },
      { kind, name, type, bytes },
    );
  expect(await fire("paste", "image.png", "image/png", [...PNG])).toBe(true);
  expect(await fire("drop", "spec.pdf", "application/pdf", [...PDF])).toBe(true);
  await expect(box.getByRole("list", { name: "Attachments" }).getByRole("listitem")).toHaveText([/Pasted picture 1\.png/, /spec\.pdf/]);

  await typeInBox(textbox, "The pasted screenshot and the dropped spec.");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(`[data-answer="${id}-1"]`)).toContainText("dropped spec");
  await page.reload();
  const answer = page.locator(`[data-answer="${id}-1"]`);
  await expect(answer.getByRole("img", { name: "Pasted picture 1.png" })).toHaveAttribute("src", /^blob:/);
  await expect(answer.getByRole("link", { name: "spec.pdf" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("the box refuses a file that is not a picture or a PDF by its content, saying why, and keeps what was typed", async ({ page }) => {
  const id = create("Refuse a fake picture");
  await expect.poll(() => sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);
  await page.goto(`${daemon.url}/tasks/${id}`);
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await box.getByLabel("Attach files").setInputFiles([{ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("plain text") }]);
  await typeInBox(box.getByRole("textbox"), "see this");
  await expect(box.getByRole("alert")).toHaveText("notes.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content.");
  await expect(box.getByLabel("Attachments")).toHaveCount(0);
  await expect(box.getByRole("textbox")).toHaveText("see this");
  expect(sw("ask", "list")).toContain(`${id}-1`);
});

test("the attention view's box picks files too", async ({ page }) => {
  const id = create("From the queue");
  await expect.poll(() => sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);
  await page.goto(`${daemon.url}/attention`);
  // Picked in the list: only the picked ask's box is shown.
  await page.locator(`[data-ask="${id}-1"]`).getByRole("button").click();
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await box.getByLabel("Attach files").setInputFiles([{ name: "queue.png", mimeType: "image/png", buffer: PNG }]);
  await typeInBox(box.getByRole("textbox"), "from the queue");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  // Answered: the ask leaves the queue.
  await expect(page.locator(`[data-ask="${id}-1"]`)).toHaveCount(0);
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.locator(`[data-answer="${id}-1"]`).getByRole("img", { name: "queue.png" })).toHaveAttribute("src", /^blob:/);
});

test("a remote image in Markdown still does not load", async ({ page }) => {
  const problems = watch(page);
  // Served if the browser ever asked for it: the policy stops it before.
  const served: string[] = [];
  await page.route("https://example.com/**", (route) => {
    served.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  const id = create("Remote image");
  sw("task", "tell", String(id), "![remote](https://example.com/remote.png)");
  await page.goto(`${daemon.url}/tasks/${id}`);
  // Nothing said yet, so the page opens on the description: the message kept for the agent is on the conversation's side.
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: /^Conversation/ }).click();
  const img = page.getByRole("img", { name: "remote" });
  await expect(img).toHaveAttribute("src", "https://example.com/remote.png");
  await expect.poll(() => problems.some((p) => /Content Security Policy/.test(p))).toBe(true);
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(0);
  expect(served).toEqual([]);
});

// An agent attaches a picture to its hand-back (task 246): shown under the question on the
// Attention screen and in the task's conversation, from memory.
test.describe("an agent's attachment", () => {
  let agent: Sameboard;
  test.beforeAll(async () => {
    agent = await startSameboard({
      FAKE_AGENT_RUNS: JSON.stringify([
        {
          write: { "shots/page.png": PNG.toString("base64") },
          calls: [{ name: "doc_write", arguments: { title: "Findings", body: "The page renders." } }],
          ask: "Done: the page, as it renders.",
          askKind: "handback",
          askAttachments: ["shots/page.png"],
        },
      ]),
    });
  });
  test.afterAll(() => agent.stop());

  test("a hand-back carrying a picture shows it on the Attention screen and on the task's page", async ({ page }) => {
    const problems = watch(page);
    const id = Number(/#(\d+)/.exec(agent.sw("task", "create", "--type", "investigator", "Show me the page"))![1]);
    await expect.poll(() => agent.sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);

    await page.goto(`${agent.url}/attention`);
    await page.locator(`[data-ask="${id}-1"]`).getByRole("button").click();
    const queued = page.locator(`[data-pane][data-open-ask="${id}-1"]`);
    await expect(queued).toContainText("Done: the page, as it renders.");
    const shown = queued.getByRole("list", { name: "Attached" }).getByRole("img", { name: "page.png" });
    await expect(shown).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => shown.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);

    await page.goto(`${agent.url}/tasks/${id}`);
    const question = page.locator(`[data-message="question"][data-ask="${id}-1"]`).first();
    await expect(question).toContainText("Done: the page, as it renders.");
    const inline = question.getByRole("img", { name: "page.png" });
    await expect(inline).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => inline.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);

    expect(readdirSync(join(agent.home, "attachments"))).toEqual(["1"]);
    expect(problems).toEqual([]);
  });

  test("the rail lists both under Input and Output, opens one, and downloads each under its name with its bytes", async ({ page }) => {
    const problems = watch(page);
    const id = Number(/#(\d+)/.exec(agent.sw("task", "create", "--type", "investigator", "Rail me the page"))![1]);
    await expect.poll(() => agent.sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);
    await page.goto(`${agent.url}/tasks/${id}`);
    const box = page.getByRole("form", { name: `Message to default#${id}` });
    await box.getByLabel("Attach files").setInputFiles([{ name: "brief.pdf", mimeType: "application/pdf", buffer: PDF }]);
    await typeInBox(box.getByRole("textbox"), "Thanks, see the brief.");
    await box.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.locator(`[data-answer="${id}-1"]`)).toContainText("see the brief");
    await page.reload();

    const rail = page.getByRole("complementary", { name: "Task rail" });
    const section = rail.getByRole("region", { name: "Attachments" });
    const input = section.getByRole("list", { name: "Input" });
    const output = section.getByRole("list", { name: "Output" });
    await expect(input.getByRole("listitem")).toHaveCount(1);
    await expect(input).toContainText("brief.pdf");
    await expect(output.getByRole("listitem")).toHaveCount(1);
    await expect(output).toContainText("page.png");
    await expect(output).toContainText("PNG");
    const preview = output.locator("img");
    await expect(preview).toHaveAttribute("src", /^blob:/);

    // Opened from the rail: a new tab, from memory, for a picture and for a PDF.
    for (const [list, name] of [
      [output, "page.png"],
      [input, "brief.pdf"],
    ] as const) {
      const [tab] = await Promise.all([page.context().waitForEvent("page"), list.getByRole("link", { name }).click()]);
      await expect.poll(() => tab.url()).toMatch(/^blob:/);
      await tab.close();
    }

    for (const [list, name, bytes] of [
      [input, "brief.pdf", PDF],
      [output, "page.png", PNG],
    ] as const) {
      const [download] = await Promise.all([page.waitForEvent("download"), list.getByRole("button", { name: `Download ${name}` }).click()]);
      expect(download.suggestedFilename()).toBe(name);
      const saved = await download.path();
      expect(readFileSync(saved)).toEqual(bytes);
    }
    // The conversation carries the same control.
    await expect(page.locator(`[data-answer="${id}-1"]`).getByRole("button", { name: "Download brief.pdf" })).toBeVisible();
    expect(problems).toEqual([]);
  });
});
