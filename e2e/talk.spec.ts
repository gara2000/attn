import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// Talking to a task from its page (ADR 0006, D7): a message to a working agent shows as yours,
// not handed over yet, then handed over by itself; Send now cuts in; Pause stops the agent and
// the next message resumes it. The box says each time what sending will do.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([
      // A long action; cut short, it asks in the turn that follows.
      { sleepMs: 60_000, sleepAfterMs: 0, askAfter: "Wrote **early**. All right?" },
      // Approved, it works again until paused.
      { sleepMs: 60_000 },
      // Resumed, it reports.
      { ask: "Resumed and done." },
    ]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

test("tell a working task from its page, see it handed over, cut in, pause and resume", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const id = Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", "# Sleep twice"))![1]);
  const doing = () => expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  doing`);
  await doing();
  await page.goto(`${daemon.url}/tasks/${id}`);

  const box = page.getByRole("form", { name: `Message to default#${id}` });
  const hint = box.locator("[data-field=hint]");
  const mine = (text: string) => page.locator("[data-message=developer]", { hasText: text });
  await expect(hint).toHaveText("The agent gets this when its current action ends");

  // A plain message waits for the end of the agent's action.
  await typeInBox(box.getByRole("textbox"), "Skip the second sleep");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(mine("Skip the second sleep")).toContainText("not handed over yet");
  await expect(box.getByRole("textbox")).toHaveText("");
  // Typed and left: it stays while the page reads the task again.
  await typeInBox(box.getByRole("textbox"), "half a sent");
  await page.waitForTimeout(3_000);
  await expect(box.getByRole("textbox")).toHaveText("half a sent");

  // Send now cuts in: both are handed over at once, and the task stays Doing until the agent asks.
  await typeInBox(box.getByRole("textbox"), "Write early instead of done, right away");
  await box.getByRole("button", { name: "Send now" }).click();
  await expect(mine("Write early instead")).toContainText(/handed over at/, { timeout: 30_000 });
  await expect(mine("Write early instead")).toContainText("sent now");
  await expect(mine("Skip the second sleep")).toContainText(/handed over at/);
  await expect(page.locator(`[data-ask="${id}-1"]`)).toContainText("Wrote early", { timeout: 30_000 });
  await expect(hint).toHaveText("Answers the question above");

  await box.getByRole("button", { name: "Approve" }).click();
  await expect(page.locator(`[data-answer="${id}-1"]`)).toContainText("Approved.");
  await doing();
  await expect(hint).toHaveText("The agent gets this when its current action ends", { timeout: 30_000 });

  // Pause: no confirmation; sameboard's line arrives, and the next message resumes the agent.
  await box.getByRole("button", { name: "Pause" }).click();
  await expect(page.locator("[data-message=system]")).toHaveText(/Paused by you/, { timeout: 30_000 });
  await expect(hint).toHaveText("Resumes the paused agent");
  await expect(page.locator("[data-field=state]")).toHaveText("Attention · paused");
  expect(sw("ask", "list")).toContain(`default#${id}: Paused by you`);
  await typeInBox(box.getByRole("textbox"), "go on");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(`[data-ask="${id}-2"]`)).toContainText("Resumed and done.", { timeout: 30_000 });

  // The terminal tells the same story.
  const shown = sw("task", "show", String(id));
  for (const said of ["Your message (handed over at", "Your urgent message (handed over at", "Paused by you", "Approved."]) {
    expect(shown).toContain(said);
  }
  sw("task", "close", String(id));
  await expect(box).toHaveCount(0);
  await expect(page.locator("[data-message]")).not.toHaveCount(0);
  expect(problems).toEqual([]);
});

// The message box formats Markdown as it is typed (MarkdownField, slice 1 of task 455), and stores Markdown.
test.describe("the formatted box", () => {
  let daemon: Sameboard;
  const sw = (...args: string[]) => daemon.sw(...args);
  test.beforeAll(async () => {
    daemon = await startSameboard({ FAKE_AGENT_ASK: "Anything to add?" });
  });
  test.afterAll(() => daemon.stop());

  /** The message of the flows below: a heading, bold text, a list and a fenced code block, as a developer types it. */
  const TYPED = "# Title\n**bold** words\n- item\n\n```\nconst a = 1;";
  /** What it is stored as. */
  const STORED = "# Title\n\n**bold** words\n\n- item\n\n```\nconst a = 1;\n```";

  /** A task waiting with its question, its page open on the conversation; its message box. */
  async function waitingTask(page: import("@playwright/test").Page) {
    const id = Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", "Format me"))![1]);
    await expect.poll(() => sw("ask", "list"), { timeout: 30_000 }).toContain(`${id}-1`);
    await page.goto(`${daemon.url}/tasks/${id}?view=conversation`);
    return { id, field: page.getByRole("textbox", { name: `Your message to default#${id}` }) };
  }

  test("a message is formatted as it is typed and stored as Markdown", async ({ page }) => {
    const problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(e.message));
    const { id, field } = await waitingTask(page);
    await expect(field).toHaveAttribute("data-placeholder", "Your message");
    await typeInBox(field, TYPED);
    // Formatted as typed: the marks are gone, the blocks are there.
    await expect(field.getByRole("heading", { level: 1 })).toHaveText("Title");
    await expect(field.locator("strong")).toHaveText("bold");
    await expect(field.getByRole("listitem")).toHaveText("item");
    await expect(field.locator("pre code")).toHaveText("const a = 1;");
    await expect(field).not.toContainText("**");
    await field.press("ControlOrMeta+Enter");
    await expect(field).toHaveText("");
    // Stored as Markdown, shown in the conversation as any answer is.
    const answer = page.locator(`[data-answer="${id}-1"]`);
    await expect(answer.getByRole("heading", { level: 1 })).toHaveText("Title");
    await expect(answer.locator("strong")).toHaveText("bold");
    await expect(answer.getByRole("listitem")).toHaveText("item");
    await expect(answer.locator("pre code")).toHaveText("const a = 1;");
    // The very text stored, as the daemon gives it to the page.
    const detail = (await (await page.request.get(`${daemon.url}/api/tasks/${id}`)).json()) as { conversation: { text?: string }[] };
    expect(detail.conversation.map((entry) => entry.text)).toContain(STORED);
    expect(problems).toEqual([]);
  });

  test("the message box raises no policy refusal", async ({ page }) => {
    // Every refusal of the page's security policy, from the first script on.
    await page.addInitScript(() => {
      const w = window as unknown as { refusals: string[] };
      w.refusals = [];
      document.addEventListener("securitypolicyviolation", (e) => w.refusals.push(`${e.violatedDirective}: ${e.sample}`));
    });
    const refusals = () => page.evaluate(() => (window as unknown as { refusals: string[] }).refusals);
    const response = page.waitForResponse((r) => r.url().endsWith("/tasks/") || r.request().resourceType() === "document");
    const { field } = await waitingTask(page);
    // The daemon's own policy is the one in force.
    expect((await response).headers()["content-security-policy"]).toContain("style-src 'self'");
    await typeInBox(field, TYPED);
    await expect(field.locator("pre code")).toHaveText("const a = 1;");
    expect(await refusals()).toEqual([]);
    expect(await page.locator("style").count()).toBe(0);
    // The listener hears a refusal: an inline style set by hand is one.
    await field.evaluate((el) => el.setAttribute("style", "color: red"));
    await expect.poll(refusals).toEqual([expect.stringMatching(/^style-src-attr/)]);
  });

  test("a rich paste keeps its structure and raises no policy refusal", async ({ page }) => {
    // Rich paste and task items (slice 2 of task 455): every refusal of the policy and every console error, from the first script on.
    await page.addInitScript(() => {
      const w = window as unknown as { refusals: string[] };
      w.refusals = [];
      document.addEventListener("securitypolicyviolation", (e) => w.refusals.push(`${e.violatedDirective}: ${e.sample}`));
    });
    const refusals = () => page.evaluate(() => (window as unknown as { refusals: string[] }).refusals);
    const problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(e.message));
    const { id, field } = await waitingTask(page);
    // A task item typed at a line's start, ticked by a click.
    await typeInBox(field, "[ ] todo");
    const todo = field.getByRole("checkbox");
    await expect(todo).not.toBeChecked();
    await todo.click();
    await expect(todo).toBeChecked();
    // Out of the list (Enter on the new empty item leaves it), then HTML pasted as a web page gives it, styles and all.
    await field.press("End");
    await field.press("Enter");
    await field.press("Enter");
    const html =
      '<meta charset="utf-8"><style>td { color: red }</style>' +
      '<table><thead><tr><th>Name</th><th style="text-align:right">Size</th></tr></thead><tbody><tr><td>one</td><td style="text-align:right">1</td></tr></tbody></table>' +
      '<p>Some <b style="color:red">bold</b> text</p><ul style="margin:0"><li style="color:blue">first</li><li>second</li></ul>';
    const prevented = await field.evaluate((el, html) => {
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", "Name Size one 1 Some bold text first second");
      const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }, html);
    expect(prevented).toBe(true);
    await expect(field.locator("table td").first()).toHaveText("one");
    await expect(field.locator("strong")).toHaveText("bold");
    await expect(field.locator("[style]")).toHaveCount(0);
    await field.press("ControlOrMeta+Enter");
    await expect(field).toHaveText("");
    const detail = (await (await page.request.get(`${daemon.url}/api/tasks/${id}`)).json()) as { conversation: { text?: string }[] };
    const stored = detail.conversation.map((entry) => entry.text ?? "").find((text) => text.includes("todo"));
    expect(stored).toMatch(/^- \[x\] todo\n/);
    expect(stored).toMatch(/\| Name +\| Size +\|/);
    expect(stored).toMatch(/\| one +\| 1 +\|/);
    expect(stored).toContain("Some **bold** text");
    expect(stored).toContain("- first\n- second");
    expect(await refusals()).toEqual([]);
    expect(await page.locator("style").count()).toBe(0);
    expect(problems).toEqual([]);
  });
});
