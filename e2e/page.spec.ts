import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

let daemon: Sameboard;
let url: string;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard();
  url = daemon.url;
});

test.afterAll(() => daemon.stop());

test("the page shows the board and the status, and follows changes made from the CLI without a reload", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));

  // The board is the first screen.
  await page.goto(url);
  await expect(page.getByText("Sameboard", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Board" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Connected");
  await expect(page.getByText("No open tasks.")).toBeVisible();

  // Marked so a reload would show: it would lose the mark.
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  const kept = () => page.evaluate(() => (window as unknown as { kept?: boolean }).kept);

  // A task created from the CLI appears as a card in its column.
  sw("project", "add", "demo");
  sw("task", "create", "--type", "investigator", "--backlog", "--project", "demo", "Waiting in the backlog");
  const backlog = page.getByRole("region", { name: "Backlog" });
  await expect(backlog.getByRole("listitem")).toHaveCount(1, { timeout: 30_000 });
  await expect(backlog.getByRole("listitem")).toContainText("demo#1");
  await expect(backlog.getByRole("listitem")).toContainText("Waiting in the backlog");
  expect(await kept()).toBe(true);

  // The project picked in the sidebar is part of the address.
  const projects = page.getByRole("navigation", { name: "Projects" });
  await projects.getByRole("link", { name: "default", exact: true }).click();
  await expect(page).toHaveURL(`${url}/?project=default`);
  await expect(page.getByText("No open tasks in default.")).toBeVisible();
  await projects.getByRole("link", { name: "demo", exact: true }).click();
  await expect(backlog.getByRole("listitem")).toHaveCount(1);

  // A closed task leaves the board; "Show closed" brings it back under Done.
  sw("task", "close", "1");
  await expect(page.getByText("No open tasks in demo.")).toBeVisible({ timeout: 30_000 });
  // click, not check: the box follows the address, which React Router changes a moment after the click.
  await page.getByRole("checkbox", { name: "Show closed" }).click();
  await expect(page.getByRole("checkbox", { name: "Show closed" })).toBeChecked();
  await expect(page.getByRole("region", { name: "Done" }).getByRole("listitem")).toContainText("demo#1");
  await expect(page).toHaveURL(`${url}/?project=demo&closed=1`);

  // The Status screen is reached from the header, and follows changes too.
  await page.getByRole("link", { name: "Status" }).click();
  await expect(page).toHaveURL(`${url}/status`);
  const version = sw("--version").trim();
  await expect(page.getByText(version)).toBeVisible();
  await expect(page.getByText("No open tasks.")).toBeVisible();
  sw("task", "create", "--type", "investigator", "--backlog", "Another one");
  await expect(page.getByRole("list", { name: "Open tasks" }).getByRole("listitem")).toHaveText("Backlog1", { timeout: 30_000 });
  expect(await kept()).toBe(true);

  // A screen's address can be opened directly.
  await page.goto(`${url}/?project=demo&closed=1`);
  await expect(page.getByRole("region", { name: "Done" }).getByRole("listitem")).toHaveCount(1);
  await page.goto(`${url}/no/such/screen`);
  await expect(page.getByText("No such page.")).toBeVisible();

  // Nothing refused by the content security policy, no script error.
  expect(problems).toEqual([]);
});
