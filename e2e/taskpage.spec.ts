import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// The task page's layout: two columns on a wide window, the rail at the left; one column on a narrow one, the rail first.

let daemon: Sameboard;
let id: number;
let asked: number;
const SIXTY = Array.from({ length: 60 }, (_, i) => `Row ${i + 1} of sixty.`).join("\n");

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Ready to go?" });
  const long = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of a long description.`).join("\n\n");
  id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", `# Long task\n\n${long}`))![1]);
  // Started at once: its agent asks, and the task is in Attention. Each row is a paragraph's line of its own.
  asked = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", SIXTY.replaceAll("\n", "\n\n")))![1]);
});
test.afterAll(() => daemon.stop());

test("on a wide window the rail stays in view at the left of the main column, scrolled to the end", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page).toHaveTitle(`default#${id} Long task · Sameboard`);
  await expect(page.locator("header [data-field=title]")).toHaveText("Long task");
  const rail = page.getByRole("complementary", { name: "Task rail" });
  const description = page.getByRole("region", { name: "Description" });
  const [r, d] = [await rail.boundingBox(), await description.boundingBox()];
  expect(d!.x).toBeGreaterThan(r!.x + r!.width - 1);

  await page.getByText("Line 120 of a long description.").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.getByRole("region", { name: "Details" })).toBeInViewport();
  await expect(rail.getByRole("button", { name: "Make ready" })).toBeInViewport();

  // Directory and Worktree are shown with their values, not folded.
  const details = page.getByRole("region", { name: "Details" });
  const directory = details.locator("dt", { hasText: "Directory" }).locator("+ dd");
  await expect(directory).toBeVisible();
  await expect(directory.locator("[dir=rtl]")).toHaveAttribute("title", /^\//);
});

test("on a narrow window there is one column: heading, actions, the details closed, description", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const y = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!.y;
  const heading = await y(page.locator("header [data-field=title]"));
  const actions = await y(page.getByRole("button", { name: "Make ready" }));
  const fold = page.locator("aside > details");
  await expect(fold).not.toHaveAttribute("open", "");
  const details = await y(fold);
  const description = await y(page.getByRole("region", { name: "Description" }));
  expect([heading, actions, details, description]).toEqual([heading, actions, details, description].sort((a, b) => a - b));
  // The left column is the window's width, less the page's margins.
  const rail = (await page.getByRole("complementary", { name: "Task rail" }).boundingBox())!;
  expect(rail.width).toBeGreaterThan((await page.getByRole("region", { name: "Description" }).boundingBox())!.width - 1);
  await expect(page.getByRole("region", { name: "Details" })).toBeHidden();
  await fold.getByText("Details", { exact: true }).click();
  await expect(page.getByRole("region", { name: "Details" })).toBeVisible();
});

test("an Attention task opens on Conversation, its open ask on the first screen; Description shows the long text whole, with Edit", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // The view is settled when the page opens: opened once the agent has asked, it opens on the conversation.
  await expect.poll(() => daemon.sw("task", "show", String(asked)), { timeout: 30_000 }).toMatch(/^Task default#\d+ · attention/);
  await page.goto(`${daemon.url}/tasks/${asked}`);
  await expect(page.locator(`[data-ask="${asked}-1"]`)).toBeVisible({ timeout: 30_000 });
  const views = page.getByRole("group", { name: "View" });
  await expect(views.getByRole("button", { name: /^Conversation/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Description" })).toHaveCount(0);
  // The open ask is the first of the Conversation view, under the switch, so on the first screen.
  await expect(page.locator("[data-callout=attention]")).toBeInViewport();
  // What is typed in the box stays across a switch.
  await typeInBox(page.locator("[data-callout=attention]").getByRole("textbox"), "Half an answer");
  // By the keyboard, the focus stays on the button pressed.
  await views.getByRole("button", { name: /^Description/ }).focus();
  await page.keyboard.press("Enter");
  await expect(views.getByRole("button", { name: /^Description/ })).toBeFocused();
  await expect(views.getByRole("button", { name: /^Description/ })).toHaveAttribute("aria-pressed", "true");
  // Conversation is two buttons back, past Activity (task 384).
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Space");
  await expect(views.getByRole("button", { name: /^Conversation/ })).toBeFocused();
  await expect(views.getByRole("button", { name: /^Conversation/ })).toHaveAttribute("aria-pressed", "true");

  await views.getByRole("button", { name: /^Description/ }).click();
  const description = page.getByRole("region", { name: "Description" });
  await expect(description.getByText("Row 1 of sixty.")).toBeInViewport();
  // The whole text, never clipped: no fade, no Show all, the last row there once scrolled to.
  await expect(description.locator("[data-field=fade]")).toHaveCount(0);
  await expect(description.getByRole("button", { name: /^Show (all|less)$/ })).toHaveCount(0);
  await description.getByText("Row 60 of sixty.").scrollIntoViewIfNeeded();
  await expect(description.getByText("Row 60 of sixty.")).toBeInViewport();

  // Edit, at the view's top, holds the whole text.
  await page.evaluate(() => window.scrollTo(0, 0));
  await description.getByRole("button", { name: "Edit description" }).click();
  await expect(description.getByRole("textbox", { name: "Description" })).toContainText("Row 60 of sixty.");
  await description.getByRole("button", { name: "Cancel" }).click();

  await views.getByRole("button", { name: /^Conversation/ }).click();
  await expect(page.locator("[data-callout=attention]").getByRole("textbox")).toHaveText("Half an answer");
});

test("a Backlog task nothing has been said on opens on Description, its long text whole", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const views = page.getByRole("group", { name: "View" });
  await expect(views.getByRole("button", { name: /^Description/ })).toHaveAttribute("aria-pressed", "true");
  const description = page.getByRole("region", { name: "Description" });
  await expect(description.locator("[data-field=fade]")).toHaveCount(0);
  await expect(description.getByRole("button", { name: /^Show (all|less)$/ })).toHaveCount(0);
  await expect(description.getByText("Line 120 of a long description.")).toBeAttached();
  // The view picked is kept in the address (task 384): a reload stays on it; without it, it opens on Description once more.
  await views.getByRole("button", { name: /^Conversation/ }).click();
  await expect(page.getByRole("region", { name: "Conversation" }).getByText("No messages yet.")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}\\?view=conversation$`));
  await page.reload();
  await expect(views.getByRole("button", { name: /^Conversation/ })).toHaveAttribute("aria-pressed", "true");
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(views.getByRole("button", { name: /^Description/ })).toHaveAttribute("aria-pressed", "true");
});

test("actions are grouped: one filled next step, closing under it, project and model edited in the details", async ({ page }) => {
  daemon.sw("project", "add", "elsewhere");
  const n = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Grouped actions"))![1]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${n}`);
  const rail = page.getByRole("complementary", { name: "Task rail" });
  await expect(rail.locator("[data-next]")).toHaveText(["Make ready"]);
  await expect(page.getByRole("button", { name: "Move to project…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change model…" })).toHaveCount(0);

  // Drop confirms under itself, Close as done stays where it was.
  const close = rail.getByRole("button", { name: "Close as done" });
  const before = (await close.boundingBox())!.y;
  await rail.getByRole("button", { name: "Drop" }).click();
  await expect(rail.locator("[data-closing=drop]").getByText(`Drop default#${n}? It closes as Dropped.`)).toBeVisible();
  expect((await close.boundingBox())!.y).toBe(before);
  await rail.getByRole("button", { name: "Cancel" }).click();

  // The model: ✎, typed, then emptied back to the default.
  const details = page.getByRole("region", { name: "Details" });
  const model = details.locator("dt", { hasText: "Model" }).locator("+ dd");
  await expect(model).toContainText("default");
  await details.getByRole("button", { name: "Change the model" }).click();
  await details.getByRole("textbox", { name: "Model" }).fill("haiku");
  await details.getByRole("button", { name: "Save" }).click();
  await expect(model).toHaveText(/^haiku/);
  expect(daemon.sw("task", "show", String(n))).toContain("haiku");
  await details.getByRole("button", { name: "Change the model" }).click();
  await details.getByRole("textbox", { name: "Model" }).fill("");
  await details.getByRole("button", { name: "Save" }).click();
  await expect(model).toHaveText(/^default/);

  // The project: two clicks, moved at once.
  await details.getByRole("button", { name: "Change the project" }).click();
  await details.getByRole("listbox", { name: "Project" }).getByRole("option", { name: "elsewhere" }).click();
  await expect(page.locator("header h1")).toHaveText(`elsewhere#${n}`);
  expect(daemon.sw("task", "list", "--all")).toContain(`elsewhere#${n}`);
});

test("a Backlog task's type is changed in two clicks on Type in the details", async ({ page }) => {
  const n = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Change my type"))![1]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${n}`);
  const details = page.getByRole("region", { name: "Details" });
  await details.getByRole("button", { name: "Change the type" }).click();
  await details.getByRole("listbox", { name: "Type" }).getByRole("option", { name: /designer/ }).click();
  await expect(details.locator("[data-field=type]")).toContainText("designer");
  expect(daemon.sw("task", "show", String(n))).toContain("designer");
});

test("acting in the pinned left column never moves the window: the title's form, a list, Escape, Tab, a refusal", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page.locator("header [data-field=title]")).toHaveText("Long task");
  await page.evaluate(() => window.scrollTo(0, 2000));
  const y = () => page.evaluate(() => window.scrollY);
  const at = await y();
  expect(at).toBe(2000);
  const rail = page.getByRole("complementary", { name: "Task rail" });

  // The title's form, at the column's top, opens and closes in place.
  await rail.getByRole("button", { name: "Change the title" }).click();
  await expect(rail.getByRole("textbox", { name: "Title" })).toBeFocused();
  expect(await y()).toBe(at);
  await rail.getByRole("button", { name: "Cancel" }).click();
  expect(await y()).toBe(at);

  // A list: opened, walked, closed with Escape, the focus back on its value.
  const value = rail.getByRole("button", { name: "Change the priority" });
  await value.click();
  await expect(rail.getByRole("listbox", { name: "Priority" })).toBeVisible();
  expect(await y()).toBe(at);
  await page.keyboard.press("End");
  await page.keyboard.press("Escape");
  await expect(value).toBeFocused();
  expect(await y()).toBe(at);

  // Tab through the column, from its breadcrumb.
  await rail.getByRole("link", { name: "Board" }).focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await y()).toBe(at);
  }

  // A refusal of a long unbroken path: shown in the column, which neither scrolls sideways nor moves the window.
  await rail.getByRole("button", { name: "Change the directory" }).click();
  await rail.getByRole("combobox", { name: "Directory" }).fill(`/no/such/${"x".repeat(300)}`);
  await rail.getByRole("button", { name: "Save" }).click();
  await expect(rail.getByRole("alert")).toBeVisible();
  await expect(rail.getByRole("alert")).toBeInViewport({ ratio: 1 });
  expect(await y()).toBe(at);
  expect(await rail.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("a description is edited formatted and stored as Markdown", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const own = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Old text"))![1]);
  await page.goto(`${daemon.url}/tasks/${own}`);
  const description = page.getByRole("region", { name: "Description" });
  await description.getByRole("button", { name: "Edit description" }).click();
  const box = description.getByRole("textbox", { name: "Description" });
  await expect(box).toBeFocused();
  await typeInBox(box, "# Goal\n- one");
  await expect(box.getByRole("heading", { name: "Goal" })).toBeVisible();
  await expect(box.getByRole("listitem")).toHaveText("one");
  await description.getByRole("button", { name: "Save" }).click();
  await expect(description.getByRole("textbox")).toHaveCount(0);
  await expect(description.getByRole("heading", { name: "Goal" })).toBeVisible();
  expect(daemon.sw("task", "show", String(own))).toContain("# Goal\n\n- one");
});

test("a new task's description is typed formatted", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${daemon.url}/`);
  await page.getByRole("button", { name: "New task" }).click();
  const form = page.getByRole("form", { name: "New task" });
  const box = form.getByRole("textbox", { name: "Description (Markdown)" });
  await typeInBox(box, "# Goal\n- one");
  await expect(box.getByRole("heading", { name: "Goal" })).toBeVisible();
  await form.getByLabel("Directory").fill(daemon.home);
  await form.getByLabel("Type").selectOption("investigator");
  await form.getByLabel("Backlog").check();
  await form.getByRole("button", { name: "Create task" }).click();
  await expect(form).toHaveCount(0);
  const list = daemon.sw("task", "list");
  const created = Number(/#?(\d+)\s+.*Goal/.exec(list)?.[1]);
  expect(daemon.sw("task", "show", String(created))).toContain("# Goal\n\n- one");
});
