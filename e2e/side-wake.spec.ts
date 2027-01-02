import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSameboard, type Sameboard, typeInBox } from "./sameboard.js";

// A lead woken for its slices beside its own open ask (task 498), on the page, whose code is not
// changed: Attention keeps the lead's ask while the lead runs (it reads the core's list), and a
// send during that run shows the core's refusal as it is.
// One agent at a time: task 1 is the lead, task 2 its slice. Every action of the fake agent lasts
// until the release file exists: it does from the start, is removed before the side run, and is
// written again to end it.

const REFUSAL = "default#1 is answering its slices: sameboard woke it while its ask 1-1 waits for you. Nothing was sent. Send it again in a moment.";

let daemon: Sameboard;
let release: string;
const sw = (...args: string[]) => daemon.sw(...args);
const recorded = (what: string, run: number) => {
  const record = join(daemon.home, "agent.jsonl");
  return existsSync(record) && readFileSync(record, "utf8").split("\n").some((l) => l.includes(`"event":"${what}"`) && l.includes(`"run":${run},`));
};

test.beforeAll(async () => {
  daemon = await startSameboard((home) => {
    release = join(home, "release");
    writeFileSync(release, "");
    return {
      SAMEBOARD_MAX_AGENTS: "1",
      FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
      FAKE_AGENT_HOLD_FILE: release,
      FAKE_AGENT_RUNS: JSON.stringify([
        // 1, the lead: it creates its slice, releases it, and asks you a question of its own.
        {
          calls: [
            { name: "create_task", arguments: { title: "Add a tag", description: "the contract", type: "investigator" } },
            { name: "ready_task", arguments: { task: 2 } },
          ],
          ask: "Which colour for the tags?",
        },
        // 2, the slice: a question, with its lead.
        { ask: "Tabs or spaces?" },
        // 3, the lead, woken beside its ask: it answers its slice and ends its turn without asking.
        { calls: [{ name: "answer_task", arguments: { task: 2, text: "Spaces, as the Brief says." } }] },
      ]),
    };
  });
});
test.afterAll(() => daemon.stop());

test("Attention keeps the lead's ask while the lead answers its slices, a send then shows the core's refusal, and the same send answers once the run has ended", async ({ page }) => {
  sw("task", "create", "--type", "lead", "--title", "Lead the tags", "lead the tags");
  await page.goto(`${daemon.url}/attention`);
  const ask = page.locator('[data-ask="1-1"]');
  await expect(ask).toBeVisible({ timeout: 30_000 });
  // The slice asks: its ask is with its lead, which waits for you.
  await expect.poll(() => recorded("end", 2), { timeout: 30_000 }).toBe(true);
  expect(sw("task", "show", "2")).toContain("with its lead default#1");

  // The side wake: the lead runs, its ask still in Attention.
  rmSync(release);
  sw("config", "set", "lead.side-wake", "on", "--project", "default");
  await expect.poll(() => recorded("call", 3), { timeout: 30_000 }).toBe(true);
  expect(sw("task", "list")).toMatch(/#1\s+doing/);
  await expect(ask).toBeVisible();
  await expect(page.locator("[data-ask]")).toHaveCount(1);
  const pane = page.locator('[data-pane][data-open-ask="1-1"]');
  await typeInBox(pane.getByRole("textbox"), "Blue");
  await pane.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(REFUSAL)).toBeVisible();
  await expect(ask).toBeVisible();
  expect(sw("ask", "show", "1-1")).toContain("Waiting for your answer.");

  // The run ends: the lead is back in Attention on the same ask, and the same send answers it.
  writeFileSync(release, "");
  await expect.poll(() => sw("task", "list"), { timeout: 30_000 }).toMatch(/#1\s+attention/);
  await expect(ask).toBeVisible();
  await pane.getByRole("button", { name: "Send" }).click();
  await expect(ask).toHaveCount(0);
  expect(sw("ask", "show", "1-1")).toContain("Blue");
});
