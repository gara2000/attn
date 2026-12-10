import { rmSync } from "node:fs";

// A test's home, removed at its end.
export function removeHome(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
