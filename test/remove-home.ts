import { rmSync } from "node:fs";

// A test's home, removed at its end. The daemon never waits for the notifier it starts
// (src/daemon/notify.ts), so the fake one may still be appending to its record in the home
// while it is removed, which then fails with ENOTEMPTY: tried again, with a growing delay
// (about 5 s in all), by which time it has written and exited. One that starts after the
// home is gone fails on its own and leaves nothing.
export function removeHome(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
