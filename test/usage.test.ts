import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { CLAUDE_LIMITS, claudeUsage, openDatabase, recordClaudeUsage } from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";

// The limits of the Claude subscription (task 216): what the core keeps of them and how it reads them.
let home: string;
let db: DatabaseSync;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sameboard-usage-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const at = (iso: string) => new Date(iso);
const seconds = (iso: string) => at(iso).getTime() / 1000;
const NEVER = { used: null, resetsAt: null, seenAt: null, reset: false };

describe("Claude usage", () => {
  it("names the three limits, none seen before any agent reported one", () => {
    expect(CLAUDE_LIMITS.map((l) => l.name)).toEqual(["5-hour", "Weekly", "Fable weekly"]);
    expect(claudeUsage(db)).toEqual([
      { key: "five_hour", name: "5-hour", ...NEVER },
      { key: "seven_day", name: "Weekly", ...NEVER },
      { key: "seven_day_overage_included", name: "Fable weekly", ...NEVER },
    ]);
  });

  it("keeps each limit as last reported, with when; a limit a line does not name is left as it was", () => {
    recordClaudeUsage(
      db,
      [
        { key: "five_hour", used: 0.36, resetsAt: seconds("2026-12-13T14:30:00Z"), status: "allowed" },
        { key: "seven_day", used: 0.08, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
        { key: "seven_day_overage_included", used: 0.07, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
      ],
      at("2026-12-13T12:00:00Z"),
    );
    // A run on another model: it does not report the Fable limit.
    recordClaudeUsage(
      db,
      [
        { key: "five_hour", used: 0.41, resetsAt: seconds("2026-12-13T14:30:00Z"), status: "allowed" },
        { key: "seven_day", used: 0.09, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
      ],
      at("2026-12-13T12:20:00Z"),
    );
    expect(claudeUsage(db, at("2026-12-13T12:30:00Z"))).toEqual([
      { key: "five_hour", name: "5-hour", used: 0.41, resetsAt: "2026-12-13T14:30:00.000Z", seenAt: "2026-12-13T12:20:00.000Z", reset: false },
      { key: "seven_day", name: "Weekly", used: 0.09, resetsAt: "2026-12-18T10:00:00.000Z", seenAt: "2026-12-13T12:20:00.000Z", reset: false },
      { key: "seven_day_overage_included", name: "Fable weekly", used: 0.07, resetsAt: "2026-12-18T10:00:00.000Z", seenAt: "2026-12-13T12:00:00.000Z", reset: false },
    ]);
  });

  it("shows a limit whose reset time has passed as reset, with nothing used", () => {
    recordClaudeUsage(
      db,
      [
        { key: "five_hour", used: 0.9, resetsAt: seconds("2026-12-13T14:30:00Z"), status: "allowed" },
        { key: "seven_day", used: 0.5, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
      ],
      at("2026-12-13T12:00:00Z"),
    );
    const [fiveHour, weekly] = claudeUsage(db, at("2026-12-13T14:30:00Z"));
    expect(fiveHour).toMatchObject({ used: 0, reset: true, resetsAt: "2026-12-13T14:30:00.000Z", seenAt: "2026-12-13T12:00:00.000Z" });
    expect(weekly).toMatchObject({ used: 0.5, reset: false });
  });

  it("shows a limit it has no name for under Claude Code's key, after the named ones, and keeps nothing unreadable", () => {
    recordClaudeUsage(
      db,
      [
        { key: "seven_day_new", used: 0.2, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
        { key: "", used: 0.2, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
        { key: "negative", used: -1, resetsAt: seconds("2026-12-18T10:00:00Z"), status: "allowed" },
        { key: "no_time", used: 0.2, resetsAt: Number.NaN, status: "allowed" },
      ],
      at("2026-12-13T12:00:00Z"),
    );
    const usage = claudeUsage(db, at("2026-12-13T12:30:00Z"));
    expect(usage.map((l) => l.key)).toEqual(["five_hour", "seven_day", "seven_day_overage_included", "seven_day_new"]);
    expect(usage[3]).toEqual({ key: "seven_day_new", name: "seven_day_new", used: 0.2, resetsAt: "2026-12-18T10:00:00.000Z", seenAt: "2026-12-13T12:00:00.000Z", reset: false });
  });
});
