// The one place the daemon talks to GitHub: `gh`, run with an argument array,
// never through a shell, and asynchronously, so a slow answer does not hold up
// the agent tool endpoint. SWITCH_GH_BIN names a program to run instead of `gh`.
import { execFile } from "node:child_process";
import type { PullRequestState } from "../core/index.js";

/** How long one `gh` call may take. */
const GH_TIMEOUT_MS = 30_000;

export class GhError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhError";
  }
}

/**
 * What GitHub says of a pull request, by `gh pr view <url> --json state`.
 * Throws GhError with gh's first line when gh is missing, fails, or answers
 * something else. `signal` abandons the call.
 */
export function pullRequestState(url: string, signal?: AbortSignal): Promise<PullRequestState> {
  const program = process.env.SWITCH_GH_BIN || "gh";
  return new Promise((resolve, reject) => {
    execFile(
      program,
      ["pr", "view", url, "--json", "state"],
      // Never wait on a prompt: there is nobody to answer it.
      { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout: GH_TIMEOUT_MS, signal },
      (err, stdout, stderr) => {
        if (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return reject(new GhError(`${program} was not found`));
          }
          const message = stderr.trim() || err.message;
          return reject(new GhError(message.split("\n")[0]!));
        }
        let state: unknown;
        try {
          state = (JSON.parse(stdout) as { state?: unknown }).state;
        } catch {
          // Reported below.
        }
        if (state === "OPEN") return resolve("open");
        if (state === "MERGED") return resolve("merged");
        if (state === "CLOSED") return resolve("closed");
        reject(new GhError(`unexpected answer from ${program}: ${stdout.trim().split("\n")[0] ?? ""}`));
      },
    );
  });
}
