import { expect, test } from "@playwright/test";
import { startSameboard, type Sameboard } from "./sameboard.js";

// Talking to a task from its page (ADR 0006, D7): a message to a working agent shows as yours,
// not handed over yet, then handed over by itself; Send now cuts in; Pause stops the agent and
// the next message resumes it. The box says each time what sending will do.

let daemon: Sameboard;
const sw = (...args: string[]) => daemon.sw(...args);

test.beforeAll(async () => {
  daemon = await startSameboard({
    FAKE_AGENT_RUNS: JSON.stringify([
      // A long action; cut short, it asks in the turn that follows.
      { sleepMs: 60_000, sleepAfterMs: 0, askAfter: "Wrote **early**. All right?" },
      // Approved, it works again until paused.
      { sleepMs: 60_000 },
      // Resumed, it reports.
      { ask: "Resumed and done." },
    ]),
    FAKE_AGENT_RECORD: "agent.jsonl",
  });
});
test.afterAll(() => daemon.stop());

test("tell a working task from its page, see it handed over, cut in, pause and resume", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const id = Number(/#(\d+)/.exec(sw("task", "create", "--type", "investigator", "# Sleep twice"))![1]);
  const doing = () => expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toContain(`default#${id}  doing`);
  await doing();
  await page.goto(`${daemon.url}/tasks/${id}`);

  const box = page.getByRole("form", { name: `Message to default#${id}` });
  const hint = box.locator("[data-field=hint]");
  const mine = (text: string) => page.locator("[data-message=developer]", { hasText: text });
  await expect(hint).toHaveText("The agent gets this when its current action ends");

  // A plain message waits for the end of the agent's action.
  await box.getByRole("textbox").fill("Skip the second sleep");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(mine("Skip the second sleep")).toContainText("not handed over yet");
  await expect(box.getByRole("textbox")).toHaveValue("");
  // Typed and left: it stays while the page reads the task again.
  await box.getByRole("textbox").fill("half a sent");
  await page.waitForTimeout(3_000);
  await expect(box.getByRole("textbox")).toHaveValue("half a sent");

  // Send now cuts in: both are handed over at once, and the task stays Doing until the agent asks.
  await box.getByRole("textbox").fill("Write early instead of done, right away");
  await box.getByRole("button", { name: "Send now" }).click();
  await expect(mine("Write early instead")).toContainText(/handed over at/, { timeout: 30_000 });
  await expect(mine("Write early instead")).toContainText("sent now");
  await expect(mine("Skip the second sleep")).toContainText(/handed over at/);
  await expect(page.locator(`[data-ask="${id}-1"]`)).toContainText("Wrote early", { timeout: 30_000 });
  await expect(hint).toHaveText("Answers the question above");

  await box.getByRole("button", { name: "Approve" }).click();
  await expect(page.locator(`[data-answer="${id}-1"]`)).toContainText("Approved.");
  await doing();
  await expect(hint).toHaveText("The agent gets this when its current action ends", { timeout: 30_000 });

  // Pause: no confirmation; sameboard's line arrives, and the next message resumes the agent.
  await box.getByRole("button", { name: "Pause" }).click();
  await expect(page.locator("[data-message=system]")).toHaveText(/Paused by you/, { timeout: 30_000 });
  await expect(hint).toHaveText("Resumes the paused agent");
  await expect(page.locator("[data-field=state]")).toHaveText("Attention · paused");
  expect(sw("ask", "list")).toContain(`default#${id}: Paused by you`);
  await box.getByRole("textbox").fill("go on");
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(`[data-ask="${id}-2"]`)).toContainText("Resumed and done.", { timeout: 30_000 });

  // The terminal tells the same story.
  const shown = sw("task", "show", String(id));
  for (const said of ["Your message (handed over at", "Your urgent message (handed over at", "Paused by you", "Approved."]) {
    expect(shown).toContain(said);
  }
  sw("task", "close", String(id));
  await expect(box).toHaveCount(0);
  await expect(page.locator("[data-message]")).not.toHaveCount(0);
  expect(problems).toEqual([]);
});
