// The one place the daemon talks to GitHub: `gh`, run with an argument array,
// never through a shell, and asynchronously, so a slow answer does not hold up
// the agent tool endpoint. ATTN_GH_BIN names a program to run instead of `gh`.
import { execFile } from "node:child_process";
import type { PullRequestState } from "../core/index.js";
import { env } from "../core/env.js";
import type { MergeMethod } from "../core/settings.js";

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

/** What GitHub says of a pull request: its state, its head commit, the checks that failed on it and those still running. */
export interface PullRequestStatus {
  state: PullRequestState;
  /** The head commit, or undefined when gh did not say. */
  head?: string;
  /** The base branch, or undefined when gh did not say. */
  base?: string;
  failedChecks: FailedCheck[];
  /** The names of the checks that have not finished on the head commit: with none, and none failed, it is green. */
  pendingChecks: string[];
  /** What GitHub says of merging it into its base; "unknown" while GitHub works it out, and is asked again next round. */
  mergeable: "mergeable" | "conflicting" | "unknown";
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

// The entries of gh's statusCheckRollup that have not finished: a check run whose
// status is not COMPLETED (queued, in progress, waiting), or that gives neither a
// status nor a conclusion, and a commit status still PENDING or EXPECTED.
function pendingChecksOf(rollup: unknown): string[] {
  if (!Array.isArray(rollup)) return [];
  const pending: string[] = [];
  for (const entry of rollup as Record<string, unknown>[]) {
    if (entry === null || typeof entry !== "object") continue;
    const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
    const isStatus = entry.__typename === "StatusContext";
    const finished = isStatus
      ? text(entry.state) !== undefined && entry.state !== "PENDING" && entry.state !== "EXPECTED"
      : text(entry.status) !== undefined
        ? entry.status === "COMPLETED"
        : text(entry.conclusion) !== undefined;
    if (!finished) pending.push(text(isStatus ? entry.context : entry.name) ?? "(unnamed check)");
  }
  return pending;
}

/** GitHub refused to merge a pull request; the message is GitHub's. Not a failing gh, which is a GhError. */
export class MergeRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeRefusedError";
  }
}

// How gh says that GitHub refused a merge, as tried on 2 Dec 2026 (gh 2.105, the task
// doc "Trial of gh pr merge" of task 102): the refused call, `GraphQL: … (mergePullRequest)`,
// or gh's own check before it, `X Pull request … is not mergeable: …`. Anything else
// that fails is gh failing (the network, a timeout), and says nothing of the pull request.
const REFUSED_CALL = /^GraphQL: (.*) \(mergePullRequest\)$/;
const NOT_MERGEABLE = /^(?:X )?(Pull request .* is not mergeable.*)$/;

/**
 * Merge a pull request, only if its head is `commit` (ADR 0009, decision 1), by
 * `gh pr merge <url> --<method> --match-head-commit <commit>`: the repository's
 * `merge.method` (a merge commit unless it asks otherwise), and never
 * `--delete-branch`, the branch being GitHub's setting's business. The one call by
 * which the daemon writes to GitHub. Resolves when gh succeeds (a pull request already
 * merged included). Throws MergeRefusedError with GitHub's message when GitHub refuses,
 * and GhError when gh is missing or fails otherwise. `signal` abandons the call.
 */
export function mergePullRequest(url: string, commit: string, method: MergeMethod, signal?: AbortSignal): Promise<void> {
  const program = env("GH_BIN") || "gh";
  return new Promise((resolve, reject) => {
    execFile(
      program,
      ["pr", "merge", url, `--${method}`, "--match-head-commit", commit],
      { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout: GH_TIMEOUT_MS, signal },
      (err, _stdout, stderr) => {
        if (!err) return resolve();
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new GhError(`${program} was not found`));
        const line = (stderr.trim() || err.message).split("\n")[0]!;
        const refused = REFUSED_CALL.exec(line) ?? NOT_MERGEABLE.exec(line);
        reject(refused !== null ? new MergeRefusedError(refused[1]!) : new GhError(line));
      },
    );
  });
}

/**
 * What GitHub says of a pull request, by
 * `gh pr view <url> --json state,headRefOid,baseRefName,statusCheckRollup,mergeable`: one call for the
 * state, the head, the base branch, the checks and whether it conflicts. Throws GhError with gh's first line when gh is missing,
 * fails, or answers something else. `signal` abandons the call.
 */
export function pullRequestStatus(url: string, signal?: AbortSignal): Promise<PullRequestStatus> {
  const program = env("GH_BIN") || "gh";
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
          pendingChecks: pendingChecksOf(answer.statusCheckRollup),
          mergeable: answer.mergeable === "MERGEABLE" ? "mergeable" : answer.mergeable === "CONFLICTING" ? "conflicting" : "unknown",
          conflicting: answer.mergeable === "CONFLICTING",
        });
      },
    );
  });
}

/**
 * Whether `gh` is there and logged in, by `gh auth status` (exit status non-zero when logged out):
 * "missing" when the program is not found, "logged-out", or "ok". Throws GhError when gh does not
 * answer within `timeout` ms.
 */
export function ghLogin(timeout: number): Promise<"ok" | "missing" | "logged-out"> {
  const program = env("GH_BIN") || "gh";
  return new Promise((resolve, reject) => {
    execFile(program, ["auth", "status"], { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout }, (err) => {
      if (!err) return resolve("ok");
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.code === "ENOENT") return resolve("missing");
      if (e.killed) return reject(new GhError(`${program} did not answer in time`));
      resolve("logged-out");
    });
  });
}

/**
 * The token `gh` is logged in with, by `gh auth token`, for a confined agent's `GH_TOKEN`
 * (ADR 0013, decision 17): its keychain is out of the agent's reach. Undefined when gh is
 * missing, logged out, slow or says nothing: the agent then gets no token.
 */
export function ghToken(timeout = 10_000): Promise<string | undefined> {
  const program = env("GH_BIN") || "gh";
  return new Promise((resolve) => {
    execFile(program, ["auth", "token"], { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout }, (err, stdout) => {
      const token = err ? "" : stdout.trim();
      resolve(token === "" || /\s/.test(token) ? undefined : token);
    });
  });
}

/** Where a GitHub Actions check's log is: its repository, its run, and its job when the link names one. */
export interface ActionsJob {
  repository: string;
  run: string;
  job?: string;
}

// A check run's link when GitHub Actions ran it: https://github.com/<owner>/<repo>/actions/runs/<run>/job/<job>,
// often with ?pr=<n> after it. Any other link (a commit status, another app) has no log gh can fetch.
const ACTIONS_LINK = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/actions\/runs\/(\d+)(?:\/job\/(\d+))?(?:[/?#]|$)/;

/** The GitHub Actions job a check's link points at, or undefined when it is not one. */
export function actionsJobOf(link: string | undefined): ActionsJob | undefined {
  const match = link === undefined ? null : ACTIONS_LINK.exec(link);
  if (match === null) return undefined;
  return { repository: match[1]!, run: match[2]!, job: match[3] };
}

/** How much of a failed log `failedCheckLog` reads from gh at most; more fails the fetch. */
const LOG_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * The failed steps' log of a GitHub Actions job, by `gh run view --job <job> --log-failed -R <owner>/<repo>`
 * (or `gh run view <run> --log-failed` when the link names no job). Run by the daemon, which is not confined:
 * gh follows the log's redirect to a storage host that a confined agent cannot reach (ADR 0013, decision 18).
 * Resolves with the log, or rejects with GhError saying why it could not be had: not an Actions job, gh missing,
 * or gh's first line (logged out, the run's logs expired, …).
 */
export function failedCheckLog(link: string | undefined, signal?: AbortSignal): Promise<string> {
  const program = env("GH_BIN") || "gh";
  const job = actionsJobOf(link);
  if (job === undefined) return Promise.reject(new GhError("it is not a GitHub Actions job, so it has no log attn can fetch"));
  const target = job.job !== undefined ? ["--job", job.job] : [job.run];
  return new Promise((resolve, reject) => {
    execFile(
      program,
      ["run", "view", ...target, "--log-failed", "-R", job.repository],
      { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout: GH_TIMEOUT_MS, maxBuffer: LOG_MAX_BUFFER, signal },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new GhError(`${program} was not found`));
        reject(new GhError((stderr.trim() || err.message).split("\n")[0]!));
      },
    );
  });
}
