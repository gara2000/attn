import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The Settings screen in a real browser: each step is checked through `sameboard config`, which
// reads the same database, and a `config set` in a terminal shows on the open screen.

let daemon: Sameboard;

test.beforeAll(async () => {
  daemon = await startSameboard();
});
test.afterAll(async () => {
  await daemon.stop();
});

test("settings are changed, reset and confirmed in the page at the user's and a project's level", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const { url, sw } = daemon;
  const row = (key: string) => page.locator(`[data-setting="${key}"]`);
  sw("project", "add", "demo");

  await page.goto(url);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "User" })).toBeVisible();
  await expect(row("model").locator("[data-field=origin]")).toHaveText("default");

  // The user's model.
  await row("model").getByRole("button", { name: "Change" }).click();
  await row("model").getByLabel("New value of model").fill("sonnet");
  await row("model").getByRole("button", { name: "Save" }).click();
  await expect(row("model").locator("[data-field=value]")).toHaveText("sonnet");
  await expect(row("model").locator("[data-field=origin]")).toHaveText("set here");
  expect(sw("config", "get", "model")).toBe("sonnet (user)\n");

  // The agent limit, a number within its range: a refused value stays typed, with the refusal.
  await row("agents.max").getByRole("button", { name: "Change" }).click();
  await row("agents.max").getByLabel("New value of agents.max").fill("0");
  await row("agents.max").getByRole("button", { name: "Save" }).click();
  await expect(row("agents.max").getByRole("alert")).toHaveText('agents.max must be a whole number from 1 to 1000, not "0".');
  await expect(row("agents.max").getByLabel("New value of agents.max")).toHaveValue("0");
  await row("agents.max").getByLabel("New value of agents.max").fill("2");
  await row("agents.max").getByRole("button", { name: "Save" }).click();
  await expect(row("agents.max").locator("[data-field=value]")).toHaveText("2");
  expect(sw("config", "get", "agents.max")).toBe("2 (user)\n");

  // A project: the user's model shows through, then one set here, then reset.
  await page.getByRole("group", { name: "Level" }).getByRole("button", { name: "Project" }).click();
  await page.getByLabel("Project", { exact: true }).selectOption("demo");
  await expect(page.getByRole("heading", { name: "Project demo" })).toBeVisible();
  expect(page.url()).toBe(`${url}/settings?project=demo`);
  await expect(row("model").locator("[data-field=origin]")).toHaveText("from User");
  await row("model").getByRole("button", { name: "Change" }).click();
  await row("model").getByLabel("New value of model").fill("opus");
  await row("model").getByRole("button", { name: "Save" }).click();
  await expect(row("model").locator("[data-field=origin]")).toHaveText("set here");
  expect(sw("config", "get", "model", "--project", "demo")).toBe("opus (project demo)\n");
  await row("model").getByRole("button", { name: "Reset" }).click();
  await expect(row("model").locator("[data-field=origin]")).toHaveText("from User");
  expect(sw("config", "get", "model", "--project", "demo")).toBe("sonnet (user)\n");

  // Full permissions: the warning is asked first; cancelled, nothing is set; confirmed, it is.
  await row("permissions").getByRole("button", { name: "Change" }).click();
  await row("permissions").getByLabel("New value of permissions").getByRole("button", { name: "full" }).click();
  await row("permissions").getByRole("button", { name: "Save" }).click();
  await expect(row("permissions").locator("[data-field=warning]")).toContainText("Full permissions:");
  await row("permissions").getByRole("group", { name: "Confirm permissions full" }).getByRole("button", { name: "Cancel" }).click();
  expect(sw("config", "get", "permissions", "--project", "demo")).toBe("confined (default)\n");
  await row("permissions").getByRole("button", { name: "Save" }).click();
  await row("permissions").getByRole("button", { name: "Yes, set permissions to full" }).click();
  await expect(row("permissions").locator("[data-field=value]")).toHaveText("full");
  expect(sw("config", "get", "permissions", "--project", "demo")).toBe("full (project demo)\n");

  // A list: an entry added here, the user's shown with its origin.
  sw("config", "set", "permissions.hosts", "example.com");
  await expect(row("permissions.hosts").locator("[data-entry='example.com'] [data-field=origin]")).toHaveText("from User");
  await row("permissions.hosts").getByRole("button", { name: "Add", exact: true }).click();
  await row("permissions.hosts").getByLabel("Entry to add to permissions.hosts").fill("x.dev");
  await row("permissions.hosts").getByRole("button", { name: "Add", exact: true }).click();
  await expect(row("permissions.hosts").locator("[data-entry='x.dev'] [data-field=origin]")).toHaveText("set here");
  await row("permissions.hosts").getByRole("button", { name: "Remove x.dev" }).click();
  await expect(row("permissions.hosts").locator("[data-entry='x.dev']")).toHaveCount(0);

  // A change in a terminal shows on the open screen.
  await page.getByRole("button", { name: "User" }).click();
  await expect(page.getByRole("heading", { name: "User" })).toBeVisible();
  sw("config", "set", "page.conversation-order", "oldest");
  await expect(row("page.conversation-order").locator("[data-field=value]")).toHaveText("oldest", { timeout: 30_000 });

  // The Projects screen links to a project's settings.
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await page.locator("[data-project=demo]").getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Project demo" })).toBeVisible();

  // The one refusal, the agent limit of 0, is the browser's only complaint.
  expect(problems.filter((p) => !p.includes("400"))).toEqual([]);
});
