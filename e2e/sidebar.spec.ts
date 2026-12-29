import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

let daemon: Sameboard;

test.beforeAll(async () => {
  daemon = await startSameboard();
  daemon.sw("project", "add", "demo");
});

test.afterAll(() => daemon.stop());

test("the sidebar opens the Board on a project picked from Status, and stays collapsed across a reload", async ({ page }) => {
  await page.goto(`${daemon.url}/status`);
  const projects = page.getByRole("navigation", { name: "Projects" });
  await projects.getByRole("link", { name: "demo", exact: true }).click();
  await expect(page).toHaveURL(/\/\?project=demo$/);
  await expect(projects.getByRole("link", { name: "demo", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("demo");

  await page.getByRole("button", { name: "Collapse the sidebar" }).click();
  expect(await page.evaluate(() => localStorage.getItem("sameboard.nav"))).toBe("collapsed");
  await expect(page.getByRole("link", { name: "Board" })).toHaveAttribute("title", "Board");
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Expand the sidebar" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Collapse the sidebar" })).toBeVisible();

  // A page that does not exist is framed by the sidebar.
  await page.goto(`${daemon.url}/nope`);
  await expect(page.getByText("No such page.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Screens" })).toBeVisible();
});
