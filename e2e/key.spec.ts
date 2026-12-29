import { expect, test } from "@playwright/test";
import { E2E_PAGE_KEY, startSameboard, type Sameboard } from "./sameboard.js";

// The page's key (task 215): a browser gets it from the address `sameboard status` prints, once.
// Here the browser sends nothing by itself, unlike in the other flows.
test.use({ extraHTTPHeaders: {} });

let daemon: Sameboard;

test.beforeAll(async () => {
  daemon = await startSameboard();
  daemon.sw("task", "create", "--type", "investigator", "--backlog", "Kept from other programs");
});

test.afterAll(() => daemon.stop());

const LOCKED = "This browser does not have the page's key.";

test("a browser without the key sees nothing of the store; the address sameboard status prints gives it the key, once", async ({ page, browser }) => {
  // The plain address: one screen, and no task.
  await page.goto(daemon.url);
  await expect(page.getByText(LOCKED)).toBeVisible();
  await expect(page.getByText("sameboard status")).toBeVisible();
  await expect(page.getByText("Kept from other programs")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Board" })).toHaveCount(0);
  const refused = await page.request.get(`${daemon.url}/api/tasks`);
  expect(refused.status()).toBe(401);

  // The address `sameboard status` prints, in the tab already open: the board, and the key gone from the address.
  const printed = /^Page: (\S+)$/m.exec(daemon.sw("status"))![1]!;
  expect(printed).toBe(`${daemon.url}#key=${E2E_PAGE_KEY}`);
  await page.goto(printed);
  await expect(page.getByRole("region", { name: "Backlog" }).getByRole("listitem")).toContainText("Kept from other programs");
  await expect(page.getByText(LOCKED)).toHaveCount(0);
  expect(page.url()).not.toContain("key");

  // From then on the plain address works: a reload, another screen, a new tab, and after the daemon restarts.
  await page.reload();
  await expect(page.getByRole("region", { name: "Backlog" }).getByRole("listitem")).toContainText("Kept from other programs");
  const tab = await page.context().newPage();
  await tab.goto(`${daemon.url}/tasks/1`);
  await expect(tab.getByRole("heading", { name: "default#1" })).toBeVisible();
  await tab.close();
  await daemon.restart();
  await page.goto(`${daemon.url}/status`);
  await expect(page.getByText(daemon.home).first()).toBeVisible();

  // Another browser was given nothing; opened on a task's address with the key, it shows the task.
  const other = await browser.newContext({ extraHTTPHeaders: {} });
  const fresh = await other.newPage();
  await fresh.goto(`${daemon.url}/tasks/1`);
  await expect(fresh.getByText(LOCKED)).toBeVisible();
  await fresh.close();
  const direct = await other.newPage();
  await direct.goto(`${daemon.url}/tasks/1#key=${E2E_PAGE_KEY}`);
  await expect(direct.getByRole("heading", { name: "default#1" })).toBeVisible();
  expect(direct.url()).toBe(`${daemon.url}/tasks/1`);
  await other.close();
});
