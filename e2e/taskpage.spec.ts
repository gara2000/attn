import { expect, test } from "@playwright/test";
import { startSwitch, type Switch } from "./switch.js";

// The task page's layout: two columns with a rail on a wide window, one column on a narrow one.

let daemon: Switch;
let id: number;
let asked: number;
const SIXTY = Array.from({ length: 60 }, (_, i) => `Row ${i + 1} of sixty.`).join("\n");

test.beforeAll(async () => {
  daemon = await startSwitch({ FAKE_AGENT_ASK: "Ready to go?" });
  const long = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of a long description.`).join("\n\n");
  id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", `# Long task\n\n${long}`))![1]);
  // Started at once: its agent asks, and the task is in Attention. Each row is a paragraph's line of its own.
  asked = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", SIXTY.replaceAll("\n", "\n\n")))![1]);
});
test.afterAll(() => daemon.stop());

test("on a wide window the rail stays in view beside the main column, scrolled to the end", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  await expect(page).toHaveTitle(`default#${id} Long task · Switch`);
  await expect(page.locator("header [data-field=title]")).toHaveText("Long task");
  const rail = page.getByRole("complementary", { name: "Task rail" });
  const description = page.getByRole("region", { name: "Description" });
  const [r, d] = [await rail.boundingBox(), await description.boundingBox()];
  expect(r!.x).toBeGreaterThan(d!.x + d!.width - 1);

  await page.getByText("Line 120 of a long description.").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.getByRole("region", { name: "Details" })).toBeInViewport();
  await expect(rail.getByRole("button", { name: "Make ready" })).toBeInViewport();

  // Directory is folded until opened.
  const dir = rail.locator("details", { hasText: "Directory" });
  await expect(dir.locator("dd").first()).toBeHidden();
  await dir.locator("summary").click();
  await expect(dir.locator("dd").first()).toBeVisible();
});

test("on a narrow window there is one column: heading, actions, folded details, description", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const y = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!.y;
  const heading = await y(page.locator("header h1"));
  const actions = await y(page.getByRole("button", { name: "Make ready" }));
  const fold = page.locator("aside > details");
  await expect(fold).not.toHaveAttribute("open", "");
  const details = await y(fold);
  const description = await y(page.getByRole("region", { name: "Description" }));
  expect([heading, actions, details, description]).toEqual([heading, actions, details, description].sort((a, b) => a - b));
  await expect(page.getByRole("region", { name: "Details" })).toBeHidden();
  await fold.locator("summary").first().click();
  await expect(page.getByRole("region", { name: "Details" })).toBeVisible();
});

test("a long description on an Attention task is clipped, and its open ask is on the first screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${daemon.url}/tasks/${asked}`);
  await expect(page.locator(`[data-ask="${asked}-1"]`)).toBeVisible({ timeout: 10_000 });
  const description = page.getByRole("region", { name: "Description" });
  await expect(description.getByText("Row 1 of sixty.")).toBeInViewport();
  await expect(description.getByText("Row 60 of sixty.")).not.toBeInViewport();
  await expect(description.locator("[data-field=fade]")).toBeVisible();
  // The open ask is in the callout, above the description, so on the first screen whatever the description's length.
  await expect(page.locator("[data-callout=attention]")).toBeInViewport();

  await description.getByRole("button", { name: "Show all" }).click();
  await expect(description.locator("[data-field=fade]")).toHaveCount(0);
  await description.getByText("Row 60 of sixty.").scrollIntoViewIfNeeded();
  await expect(description.getByText("Row 60 of sixty.")).toBeInViewport();
  await description.getByRole("button", { name: "Show less" }).click();
  await expect(description.getByRole("button", { name: "Show all" })).toBeVisible();
  await expect(description.getByText("Row 60 of sixty.")).not.toBeInViewport();

  // Edit, in the section's heading, holds the whole text.
  await page.evaluate(() => window.scrollTo(0, 0));
  await description.getByRole("button", { name: "Edit description" }).click();
  await expect(description.getByRole("textbox", { name: "Description" })).toHaveValue(SIXTY.replaceAll("\n", "\n\n"));
});

test("a long description on a Backlog task is shown whole, with Show less", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${daemon.url}/tasks/${id}`);
  const description = page.getByRole("region", { name: "Description" });
  await expect(description.getByRole("button", { name: "Show less" })).toBeVisible();
  await expect(description.locator("[data-field=fade]")).toHaveCount(0);
  await description.getByRole("button", { name: "Show less" }).click();
  await expect(description.getByRole("button", { name: "Show all" })).toBeVisible();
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

  // The project: ✎, chosen, moved.
  await details.getByRole("button", { name: "Change the project" }).click();
  await details.getByLabel("Project to move to").selectOption("elsewhere");
  await details.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.locator("header h1")).toHaveText(`elsewhere#${n}`);
  expect(daemon.sw("task", "list", "--all")).toContain(`elsewhere#${n}`);
});

test("a Backlog task's type is changed with the ✎ beside Type in the details", async ({ page }) => {
  const n = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "--backlog", "Change my type"))![1]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/tasks/${n}`);
  const details = page.getByRole("region", { name: "Details" });
  await details.getByRole("button", { name: "Change the type" }).click();
  await details.getByRole("combobox", { name: "Type" }).selectOption("designer");
  await details.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("header [data-field=type]")).toContainText("designer");
  expect(daemon.sw("task", "show", String(n))).toContain("designer");
});
