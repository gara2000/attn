import type { DatabaseSync } from "node:sqlite";
import { setSetting } from "../src/core/index.js";

// The three numbers of `usage.hold-at` and `usage.hold-at-weekly` (task 345), set one at a time by
// the name the level had as a key of its own: `usage.hold-at` (level 1), `usage.hold-at.turns`
// (level 2), `usage.hold-at.stop` (level 3), and the same under `usage.hold-at-weekly`.
const LEVELS: Record<string, [string, number]> = {
  "usage.hold-at": ["usage.hold-at", 1],
  "usage.hold-at-weekly": ["usage.hold-at-weekly", 1],
  "usage.hold-at.turns": ["usage.hold-at", 2],
  "usage.hold-at.stop": ["usage.hold-at", 3],
  "usage.hold-at-weekly.turns": ["usage.hold-at-weekly", 2],
  "usage.hold-at-weekly.stop": ["usage.hold-at-weekly", 3],
};

export function setLevel(db: DatabaseSync, name: string, value: number): void {
  const [key, part] = LEVELS[name]!;
  setSetting(db, key, String(value), { level: "user" }, { part });
}
