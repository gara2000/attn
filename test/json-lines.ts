import { existsSync, readFileSync } from "node:fs";

/** The records of a fake's append-only JSON-lines file, in order; none when it does not exist yet. */
export function jsonLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}
