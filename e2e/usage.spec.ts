import { expect, test } from "@playwright/test";
import { startAttn, type Attn } from "./attn.js";

// The Claude subscription's usage (task 216): an agent's output reports it, `attn usage` and the Status screen show it.
let daemon: Attn;
const hours = (n: number) => Math.floor(Date.now() / 1000) + n * 3600;

test.beforeAll(async () => {
  daemon = await startAttn({
    FAKE_AGENT_ASK: "Done?",
    FAKE_AGENT_LIMITS: JSON.stringify({
      five_hour: { utilization: 0.36, resetsAt: hours(2), status: "allowed" },
      seven_day: { utilization: 0.08, resetsAt: hours(100), status: "allowed" },
      seven_day_overage_included: { utilization: 0.07, resetsAt: hours(100), status: "allowed" },
    }),
  });
});

test.afterAll(() => daemon.stop());

test("the Status screen and attn usage show the limits an agent reported, the page without a reload", async ({ page }) => {
  expect(daemon.sw("usage")).toContain("No agent has reported your Claude usage yet.");
  await page.goto(`${daemon.url}/status`);
  await expect(page.getByRole("heading", { name: "Claude usage" })).toBeVisible();
  await expect(page.getByText("No agent has reported your Claude usage yet.")).toBeVisible();
  await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));

  // An agent runs, and its output gives the three limits.
  daemon.sw("task", "create", "--type", "investigator", "Look at something");
  const items = page.getByRole("list", { name: "Claude usage" }).getByRole("listitem");
  await expect(items).toHaveCount(3, { timeout: 30_000 });
  await expect(items.nth(0)).toContainText("5-hour36%");
  await expect(items.nth(1)).toContainText("Weekly8%");
  await expect(items.nth(2)).toContainText("Fable weekly7%");
  await expect(page.getByRole("progressbar", { name: "5-hour used" })).toHaveAttribute("aria-valuenow", "36");
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);

  const out = daemon.sw("usage");
  expect(out).toMatch(/^5-hour +36% +in (1 h 5\d min|2 h) +\d+ s ago$/m);
  expect(out).toMatch(/^Weekly +8% +in 4 d [34] h +\d+ s ago$/m);
  expect(out).toMatch(/^Fable weekly +7% +in 4 d [34] h +\d+ s ago$/m);
});
