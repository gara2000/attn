import { expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSameboard, type Sameboard } from "./sameboard.js";

// The three moves of S1 of dragging-tasks#476 (task 477), each made from a card's ⋯ menu:
// an agent's Ready task never started back to the Backlog, a human task started from the
// Backlog, and a human task in Doing back to the Backlog.

let daemon: Sameboard;
let dir: string;

test.beforeAll(async () => {
  daemon = await startSameboard();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-e2e-dir-")));
});
test.afterAll(async () => {
  await daemon.stop();
  rmSync(dir, { recursive: true, force: true });
});

const created = (out: string): string => /#(\d+)/.exec(out)![1]!;

test("makes each new move from the menu: an agent's Ready card to the Backlog, a human card from the Backlog to Doing and back", async ({ page }) => {
  // The agent's task is held by a Backlog task, so that the daemon does not start it: Ready, never started.
  const base = created(daemon.sw("task", "create", "--type", "investigator", "--backlog", "--dir", dir, "--title", "The base", "x"));
  const agent = created(daemon.sw("task", "create", "--type", "investigator", "--ready", "--dir", dir, "--depends-on", base, "--title", "Read the logs", "y"));
  const mine = created(daemon.sw("task", "create", "--type", "human", "--backlog", "--dir", dir, "--title", "Rotate the key", "z"));
  await page.goto(daemon.url);
  const lane = (name: string) => page.getByRole("region", { name });

  // An agent's Ready card never started: Put back to Backlog.
  const agentCard = page.locator(`li[data-task='${agent}']`);
  await agentCard.getByRole("button", { name: `Menu of default#${agent}` }).click();
  await expect(agentCard.locator("[data-menu]").getByRole("button")).toHaveText(["Put back to Backlog", "Close as done", "Drop", "Change model…"]);
  await agentCard.locator("[data-menu]").getByRole("button", { name: "Put back to Backlog" }).click();
  await expect(lane("Backlog").locator(`li[data-task='${agent}']`)).toBeVisible();
  expect(daemon.sw("task", "show", agent)).toContain("Put back to Backlog by you");

  // A human card in the Backlog: Start, in one move to Doing.
  const card = page.locator(`li[data-task='${mine}']`);
  await card.getByRole("button", { name: `Menu of default#${mine}` }).click();
  await expect(card.locator("[data-menu]").getByRole("button")).toHaveText(["Make ready", "Start", "Close as done", "Drop", "Hand to an agent…"]);
  await card.locator("[data-menu]").getByRole("button", { name: "Start" }).click();
  await expect(lane("Doing").locator(`li[data-task='${mine}']`)).toBeVisible();

  // The human card in Doing: Put back to Backlog.
  await card.getByRole("button", { name: `Menu of default#${mine}` }).click();
  await card.locator("[data-menu]").getByRole("button", { name: "Put back to Backlog" }).click();
  await expect(lane("Backlog").locator(`li[data-task='${mine}']`)).toBeVisible();
  const shown = daemon.sw("task", "show", mine);
  expect(shown).toContain("Started by you");
  expect(shown).toContain("Put back to Backlog by you");
});
