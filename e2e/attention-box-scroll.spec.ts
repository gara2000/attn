import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Task 469: on Attention at 1024 px and wider, the message box scrolls with its row of buttons pinned at its bottom.
// The comment box brought into view must lie above that row, not under it, and a click into it moves nothing.

const DECISIONS = [
  { title: "How the agent is nudged", options: [{ label: "Switch answers the open ask itself", detail: "No schema change." }, { label: "A new nudge concept" }], recommended: 1 },
  { title: "When CI counts as failed", options: [{ label: "As soon as any one check fails" }, { label: "When all are done" }], recommended: 2 },
];

let daemon: Sameboard;
let id: number;

test.beforeAll(async () => {
  daemon = await startSameboard({ FAKE_AGENT_ASK: "Two choices before the plan.", FAKE_AGENT_ASK_DECISIONS: JSON.stringify(DECISIONS) });
  id = Number(/#(\d+)/.exec(daemon.sw("task", "create", "--type", "investigator", "Two decisions"))![1]);
  await expect.poll(() => daemon.sw("task", "list"), { timeout: 30_000 }).toContain(`#${id}  attention`);
});
test.afterAll(() => daemon.stop());

for (const [width, height] of [
  [1440, 900],
  [1024, 900],
]) {
  test(`at ${width}×${height}, the comment box brought into view is above the pinned buttons, and a click into it scrolls nothing`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${daemon.url}/attention?ask=${id}-1`);
    const field = page.locator("[data-box]:not([hidden]) .markdown-field-input");
    await expect(field).toBeVisible();
    const frame = page.locator("[data-field=box-frame]");
    // The box scrolls at this size, from its top.
    expect(await frame.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20);
    await frame.evaluate((el) => (el.scrollTop = 0));

    await field.scrollIntoViewIfNeeded();
    const place = () =>
      page.evaluate(() => ({
        window: Math.round(window.scrollY),
        box: Math.round(document.querySelector("[data-field=box-frame]")!.scrollTop),
      }));
    // Nothing covers the field: what is drawn at its middle is the field itself.
    const covered = await field.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top !== null && !el.contains(top);
    });
    expect(covered, "the comment box lies under the pinned row of buttons").toBe(false);

    const before = await place();
    await field.click();
    await expect(field).toBeFocused();
    expect(await place()).toEqual(before);
  });
}
