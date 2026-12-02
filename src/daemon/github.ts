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

/** A check that failed on a pull request's head commit. */
export interface FailedCheck {
  name: string;
  /** Where its details are, when GitHub gives an address. */
  link?: string;
}

/** What GitHub says of a pull request: its state, its head commit, and the checks that failed on it. */
export interface PullRequestStatus {
  state: PullRequestState;
  /** The head commit, or undefined when gh did not say. */
  head?: string;
  /** The base branch, or undefined when gh did not say. */
  base?: string;
  failedChecks: FailedCheck[];
  /** True only when GitHub says the pull request conflicts with its base; "unknown" is false and is asked again next round. */
  conflicting: boolean;
}

// How a finished check run, or a commit status, says it failed. Cancelled, skipped
// and neutral runs are not failures; neither is anything still running.
const FAILED_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"]);
const FAILED_STATUS_STATES = new Set(["FAILURE", "ERROR"]);

// The failed entries of gh's statusCheckRollup: check runs (GitHub Actions and
// other apps) and commit statuses (older integrations), which are shaped differently.
function failedChecksOf(rollup: unknown): FailedCheck[] {
  if (!Array.isArray(rollup)) return [];
  const failed: FailedCheck[] = [];
  for (const entry of rollup as Record<string, unknown>[]) {
    if (entry === null || typeof entry !== "object") continue;
    const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
    const isStatus = entry.__typename === "StatusContext";
    const outcome = isStatus ? entry.state : entry.conclusion;
    if (typeof outcome !== "string") continue;
    if (!(isStatus ? FAILED_STATUS_STATES : FAILED_CONCLUSIONS).has(outcome)) continue;
    failed.push({
      name: text(isStatus ? entry.context : entry.name) ?? "(unnamed check)",
      link: text(isStatus ? entry.targetUrl : entry.detailsUrl),
    });
  }
  return failed;
}

/**
 * What GitHub says of a pull request, by
 * `gh pr view <url> --json state,headRefOid,baseRefName,statusCheckRollup,mergeable`: one call for the
 * state, the head, the base branch, the checks and whether it conflicts. Throws GhError with gh's first line when gh is missing,
 * fails, or answers something else. `signal` abandons the call.
 */
export function pullRequestStatus(url: string, signal?: AbortSignal): Promise<PullRequestStatus> {
  const program = process.env.SWITCH_GH_BIN || "gh";
  return new Promise((resolve, reject) => {
    execFile(
      program,
      ["pr", "view", url, "--json", "state,headRefOid,baseRefName,statusCheckRollup,mergeable"],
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
        let answer: { state?: unknown; headRefOid?: unknown; baseRefName?: unknown; statusCheckRollup?: unknown; mergeable?: unknown } = {};
        try {
          const parsed: unknown = JSON.parse(stdout);
          if (parsed !== null && typeof parsed === "object") answer = parsed;
        } catch {
          // Reported below.
        }
        const state =
          answer.state === "OPEN" ? "open" : answer.state === "MERGED" ? "merged" : answer.state === "CLOSED" ? "closed" : undefined;
        if (state === undefined) {
          return reject(new GhError(`unexpected answer from ${program}: ${stdout.trim().split("\n")[0] ?? ""}`));
        }
        resolve({
          state,
          head: typeof answer.headRefOid === "string" && answer.headRefOid !== "" ? answer.headRefOid : undefined,
          base: typeof answer.baseRefName === "string" && answer.baseRefName !== "" ? answer.baseRefName : undefined,
          failedChecks: failedChecksOf(answer.statusCheckRollup),
          conflicting: answer.mergeable === "CONFLICTING",
        });
      },
    );
  });
}
