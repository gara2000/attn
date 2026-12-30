import { expect, test, type Page } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// The task page's Activity view (task 384, slice 2 of the feature "attach to a task's session"): the agent's text and tool calls
// as they happen, read by the keyed long-poll of slice 1, with what waits and the message box above.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([
      // The demonstration: three steps of 5 s; cut short by Send now, it asks in the turn that follows.
      { activity: true, sleepMs: 15_000, sleepAfterMs: 0, askAfter: "Stopped as you asked. All right?" },
      // The scrolling: three steps of 5 s.
      { activity: true, sleepMs: 15_000 },
      // The scrolling task's next turn, after the nudge to ask: it asks, so that no earlier task is at work when the next one starts.
      { ask: "Anything else?" },
      // What waits as one line (task 395): its steps, then its question.
      { activity: true, ask: "Which port should it use?" },
    ]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

const create = (...args: string[]) => Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", ...args))![1]);
const doing = (id: number) => expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  doing`);
// The fake agent's reaction to the line it took: the daemon's words around the developer's, then the message itself.
const REACTION = /^Got your message: [\s\S]*Look at the notes too$/;
const views = (page: Page) => page.getByRole("group", { name: "View" });
const activity = (page: Page) => page.getByRole("region", { name: "Activity" }).getByRole("list", { name: "Activity" });
const block = (page: Page, kind: string, text?: string | RegExp) => activity(page).locator(`[data-block=${kind}]`, text === undefined ? {} : { hasText: text });

test("watch a working agent in Activity, send it a message from there and see its reaction", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const id = create("# Watch me");
  await doing(id);
  await page.goto(`${daemon.url}/tasks/${id}`);

  // Three views; choosing Activity attaches, and the address says so.
  await expect(views(page).getByRole("button")).toHaveText([/^Conversation/, "Activity", "Description"]);
  await views(page).getByRole("button", { name: "Activity" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=activity$`));

  // The run as it goes, without reloading: its start, the agent's text, its tool call.
  await expect(block(page, "run-start")).toHaveText(/Run started/);
  await expect(block(page, "text", "Looking at the files.")).toBeVisible();
  await expect(block(page, "action", "Bash")).toContainText("ls -la");

  // The box, with Pause and Send now, above the run's lines.
  const box = page.getByRole("form", { name: `Message to default#${id}` });
  await expect(box.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(box.getByRole("button", { name: "Send now" })).toBeVisible();
  const above = (await box.boundingBox())!;
  const lines = (await activity(page).boundingBox())!;
  expect(above.y + above.height).toBeLessThanOrEqual(lines.y);

  // A draft typed in Activity is still there in Conversation, and back.
  await typeInBox(box.getByRole("textbox"), "Look at the notes too");
  await views(page).getByRole("button", { name: /^Conversation/ }).click();
  await expect(box.getByRole("textbox")).toHaveText("Look at the notes too");
  await views(page).getByRole("button", { name: "Activity" }).click();
  await expect(box.getByRole("textbox")).toHaveText("Look at the notes too");

  // Sent from Activity: handed to the agent at the end of its step, and its reaction comes into the view.
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("textbox")).toHaveText("");
  await expect(block(page, "text", REACTION)).toBeVisible();
  // Its next step, with the failed read.
  await expect(block(page, "failure")).toContainText("notes/missing.md");

  // Send now cuts the turn short: the interruption, then the turn that follows, to its end.
  await typeInBox(box.getByRole("textbox"), "Stop there");
  await box.getByRole("button", { name: "Send now" }).click();
  await expect(block(page, "interrupted")).toHaveText(/Interrupted by you/);
  await expect(page.locator(`[data-ask="${id}-1"]`)).toContainText("Stopped as you asked.");
  // At rest, the last run stays, ending with its run's end.
  await expect(activity(page).locator("li").last()).toHaveAttribute("data-block", "run-end");
  const kinds = await activity(page).locator("li").evaluateAll((li) => li.map((l) => (l as HTMLElement).dataset.block));
  for (const kind of ["run-start", "text", "action", "failure", "interrupted", "run-end"]) expect(kinds, kind).toContain(kind);
  // Nothing twice: one start, one reaction.
  await expect(block(page, "run-start")).toHaveCount(1);
  await expect(block(page, "text", REACTION)).toHaveCount(1);
  expect(problems).toEqual([]);
});

const atBottom = (page: Page) =>
  page.evaluate(() => {
    const el = document.scrollingElement!;
    return window.innerHeight + el.scrollTop >= el.scrollHeight - 48;
  });

test("follows the latest line at the bottom; scrolled up, stays put and offers Jump to latest", async ({ page }) => {
  // A short window, so that the run's lines go past its foot.
  await page.setViewportSize({ width: 1280, height: 360 });
  const id = create("# Scroll me");
  await doing(id);
  await page.goto(`${daemon.url}/tasks/${id}?view=activity`);
  await expect(block(page, "action", "Bash")).toBeVisible();
  // At the bottom it follows: the next step's lines come into view by themselves.
  await expect.poll(() => atBottom(page)).toBe(true);
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toHaveCount(0);
  await expect(block(page, "text", "Reading the notes.")).toBeVisible();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(block(page, "failure")).toBeInViewport();

  // Scrolled up, it stays where it is when the next step comes, and offers the way back.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(jump).toBeVisible();
  await expect(block(page, "text", "Writing it down.")).toHaveCount(1);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(jump).toBeVisible();
  await jump.click();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(jump).toHaveCount(0);
  await expect(block(page, "text", "Writing it down.")).toBeInViewport();
});

test("the view is in the address; the breadcrumb's Board goes without it; a task that never ran says so", async ({ page }) => {
  const id = create("--backlog", "# Not yet");
  await page.goto(`${daemon.url}/tasks/${id}?view=activity`);
  await expect(views(page).getByRole("button", { name: "Activity" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Activity" })).toContainText("The agent has not run on this task yet.");

  await views(page).getByRole("button", { name: "Description" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=description$`));
  await views(page).getByRole("button", { name: /^Conversation/ }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=conversation$`));
  await page.reload();
  await expect(views(page).getByRole("button", { name: /^Conversation/ })).toHaveAttribute("aria-pressed", "true");

  // Without the parameter, today's default: a Backlog task nothing was said on opens on its description.
  await page.goto(`${daemon.url}/tasks/${id}?project=default`);
  await expect(views(page).getByRole("button", { name: "Description" })).toHaveAttribute("aria-pressed", "true");
  await views(page).getByRole("button", { name: "Activity" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?project=default&view=activity$`));
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Board" }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?project=default$`));
});

test("on a task in Attention, what waits is one line above the run, which Open in Conversation leaves for the whole panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The runs are taken in order: wait until the scrolling task's turns are over, so that this one gets its own.
  await expect.poll(() => sw("task", "list"), { timeout: 60_000 }).not.toContain("  doing");
  const id = create("# Ask me");
  await expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  attention`);
  await page.goto(`${daemon.url}/tasks/${id}?view=activity`);

  // One line in the panel's place, with the panel's heading; the ask and its box are not shown.
  const line = page.locator("[data-waits-line]");
  await expect(line).toContainText("Waiting for you");
  await expect(line.getByRole("link", { name: "Open in Conversation" })).toBeVisible();
  await expect(page.getByText("Which port should it use?")).toBeHidden();
  await expect(page.getByRole("textbox")).toHaveCount(0);

  // The run starts right under it: its first line is in the window without scrolling.
  await expect(block(page, "run-start")).toBeInViewport({ ratio: 1 });
  const bar = (await line.boundingBox())!;
  const first = (await activity(page).boundingBox())!;
  expect(first.y - (bar.y + bar.height)).toBeLessThan(32);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // The link goes to Conversation, with the panel whole.
  await line.getByRole("link", { name: "Open in Conversation" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=conversation$`));
  await expect(views(page).getByRole("button", { name: /^Conversation/ })).toHaveAttribute("aria-pressed", "true");
  await expect(line).toHaveCount(0);
  await expect(page.getByText("Which port should it use?")).toBeVisible();
  await expect(page.getByRole("textbox", { name: `Your message to default#${id}` })).toBeVisible();
});
