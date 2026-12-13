import { existsSync, readFileSync } from "node:fs";

/**
 * The records of a fake's append-only JSON-lines file, in order; none when it does not exist yet.
 * A line that does not parse is one the fake is still writing: it is not there yet, and the next read has it.
 */
export function jsonLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as T];
      } catch {
        return [];
      }
    });
}
