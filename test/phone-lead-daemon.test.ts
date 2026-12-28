import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTask, openDatabase } from "../src/core/index.js";
import { handleUpdate, recordBot, startPairing } from "../src/core/phone.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { writeTelegramToken } from "../src/daemon/telegram.js";
import { removeHome } from "./remove-home.js";
import { RUN_HOME } from "./run-home.js";
// @ts-expect-error: a plain JavaScript fixture
import { startFakeTelegram } from "./fixtures/fake-telegram.mjs";

// An ask with its lead is never sent; the daemon's `onPassed` path sends it once the lead passes it on (ADR 0017, task 321).
const TOKEN = "123456:FAKE-test-token_not-real";
const PHONE = 111;
const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");

type Fake = Awaited<ReturnType<typeof startFakeTelegram>>;
let home: string;
let fake: Fake;
let daemon: Daemon | undefined;
let lines: string[];

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-lead-")));
  mkdirSync(join(home, "work"));
  lines = [];
  process.env.SAMEBOARD_HOME = home;
  process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = join(home, "record.jsonl");
  fake = await startFakeTelegram({ tokens: { [TOKEN]: "sameboard_test_bot" } });
  process.env.SAMEBOARD_TELEGRAM_API = fake.url;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  await fake.close();
  for (const k of ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RUNS", "SAMEBOARD_TELEGRAM_API"]) delete process.env[k];
  process.env.SAMEBOARD_HOME = RUN_HOME;
  removeHome(home);
});

const until = async (check: () => boolean, what: string) => {
  const end = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}\n${lines.join("\n")}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("the phone and a lead's slice, with the daemon", () => {
  it("sends nothing while the ask is with its lead and the passed-on ask once the lead passes it on, saying so", async () => {
    process.env.FAKE_AGENT_RUNS = JSON.stringify([
      {
        calls: [
          { name: "create_task", arguments: { title: "Add a tag", description: "the contract", type: "investigator" } },
          { name: "ready_task", arguments: { task: 2 } },
        ],
        ask: "waiting for #2",
        askKind: "waiting",
      },
      { ask: "The plan adds a table.", askKind: "plan" },
      { calls: [{ name: "pass_to_developer", arguments: { task: 2, recommendation: "Approve; it is small." } }], ask: "waiting for #2", askKind: "waiting" },
    ]);
    const db = openDatabase();
    writeTelegramToken(home, TOKEN);
    recordBot(db, "sameboard_test_bot");
    const { code } = startPairing(db);
    handleUpdate(db, { update_id: 1, message: { chat: { id: PHONE, type: "private", first_name: "Firas" }, text: code } });
    createTask(db, "lead the tags", join(home, "work"), "lead");
    db.close();
    const started = await startDaemon({ pollMs: 20, print: (l) => lines.push(l), maxAgents: 1, noAskRetries: 0, telegram: { watchMs: 20, retryMs: 40, pollTimeoutS: 1, sendGapMs: 5 } });
    if ("alreadyRunning" in started) throw new Error("daemon already running");
    daemon = started.daemon;
    await until(() => lines.some((l) => l.includes("Task 2: waiting for its lead, task 1 (ask 2-1)")), "the slice to ask its lead");
    expect(fake.sent).toEqual([]);
    await until(() => lines.some((l) => l.includes("Task 2: passed on to the developer by its lead (ask 2-1)")), "the lead to pass it on");
    await until(() => fake.sent.length === 1, "the passed-on ask on the phone");
    expect(fake.sent[0].text).toBe(
      "<b>📋 Plan to approve, passed on by its lead default#1 · default#2 Add a tag</b>\nIts lead recommends: Approve; it is small.\n\nThe plan adds a table.\n\nApprove, or reply to this message to answer.",
    );
    // Once: the lead's later runs and the store's changes send it no more.
    await new Promise((r) => setTimeout(r, 700));
    expect(fake.sent).toHaveLength(1);
  });
});
