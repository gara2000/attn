// The one place the daemon talks to GitHub: `gh`, run with an argument array,
// never through a shell, and asynchronously, so a slow answer does not hold up
// the agent tool endpoint. SAMEBOARD_GH_BIN names a program to run instead of `gh`.
import { execFile } from "node:child_process";
import type { HandBackFacts, PullRequestState, ReviewThread } from "../core/index.js";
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

/** A `gh` call whose time limit ran out: what it asked of GitHub may have been done or not. */
export class GhTimeoutError extends GhError {
  constructor(program: string, ms: number) {
    super(`${program} did not answer within ${Math.round(ms / 1000)} seconds`);
    this.name = "GhTimeoutError";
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

// The comments on a pull request's lines and files: its review threads (slice 1's
// Findings, task 249), read through GraphQL, which alone says whether a thread is resolved
// and costs 1 point of 5000 an hour. Conversation comments and reviews' summaries are not in
// them. Each page is one call, the cursor passed by the function itself. Each comment comes
// with its author's association with the repository (task 371), which decides whether it may
// reach an agent (`trustedAuthor` in src/core/index.ts).
const THREAD_FIELDS = `id isResolved isOutdated path line originalLine subjectType`;
const COMMENT_FIELDS = `databaseId author{login} authorAssociation body createdAt state`;
const THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$after:String){
  repository(owner:$owner,name:$name){pullRequest(number:$number){
    reviewThreads(first:100,after:$after){
      pageInfo{hasNextPage endCursor}
      nodes{${THREAD_FIELDS}
        comments(first:100){pageInfo{hasNextPage endCursor} nodes{${COMMENT_FIELDS}}}}}}}}`;
const THREAD_COMMENTS_QUERY = `query($id:ID!,$after:String){
  node(id:$id){...on PullRequestReviewThread{
    comments(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{${COMMENT_FIELDS}}}}}}`;

interface Page<T> {
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  nodes?: T[];
}
interface CommentNode {
  databaseId?: number;
  author?: { login?: string } | null;
  authorAssociation?: string;
  body?: string;
  createdAt?: string;
  state?: string;
}
interface ThreadNode {
  id?: string;
  isResolved?: boolean;
  isOutdated?: boolean;
  path?: string;
  line?: number | null;
  originalLine?: number | null;
  subjectType?: string;
  comments?: Page<CommentNode>;
}

// Run `gh api graphql` with `variables` (-F: numbers typed, strings as they are) and give its `data`.
function graphql(query: string, variables: Record<string, string | number>, signal?: AbortSignal): Promise<unknown> {
  const program = env("GH_BIN") || "gh";
  const args = ["api", "graphql"];
  for (const [name, value] of Object.entries(variables)) args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  args.push("-f", `query=${query}`);
  return new Promise((resolve, reject) => {
    execFile(program, args, { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout: GH_TIMEOUT_MS, signal, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new GhError(`${program} was not found`));
        const message = stderr.trim() || err.message;
        return reject(new GhError(message.split("\n")[0]!));
      }
      try {
        const parsed = JSON.parse(stdout) as { data?: unknown };
        if (parsed.data !== undefined && parsed.data !== null) return resolve(parsed.data);
      } catch {
        // Reported below.
      }
      reject(new GhError(`unexpected answer from ${program}: ${stdout.trim().split("\n")[0] ?? ""}`));
    });
  });
}

const unexpected = (what: string) => new GhError(`unexpected answer from gh: no ${what}`);

// The owner, repository and number of the pull request at `url`; GhError when it is not one.
function pullRequestParts(url: string): [string, string, string] {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)$/.exec(url);
  if (m === null) throw new GhError(`not a GitHub pull request: ${url}`);
  return [m[1]!, m[2]!, m[3]!];
}

// The submitted comments of a page: those of a review not yet submitted (PENDING) are visible
// to their author's token and left out (m11).
function submitted(nodes: CommentNode[]): ReviewThread["comments"] {
  return nodes.flatMap((c) =>
    c.state === "PENDING" || typeof c.databaseId !== "number"
      ? []
      : [
          {
            githubId: c.databaseId,
            author: c.author?.login ?? "ghost",
            association: typeof c.authorAssociation === "string" ? c.authorAssociation : "",
            body: c.body ?? "",
            createdAt: c.createdAt ?? "",
          },
        ],
  );
}

/**
 * The review threads of the pull request at `url`, each with its submitted comments, oldest
 * first; a thread holding none is left out. Every page is read: threads 100 at a time, and the
 * rest of a thread over 100 comments by its own id. Throws GhError as `pullRequestStatus` does.
 */
export async function reviewThreads(url: string, signal?: AbortSignal): Promise<ReviewThread[]> {
  const [owner, name, number] = pullRequestParts(url);
  const threads: ReviewThread[] = [];
  let after: string | undefined;
  for (;;) {
    const data = (await graphql(THREADS_QUERY, { owner, name, number: Number(number), ...(after === undefined ? {} : { after }) }, signal)) as {
      repository?: { pullRequest?: { reviewThreads?: Page<ThreadNode> } | null } | null;
    };
    const page = data.repository?.pullRequest?.reviewThreads;
    if (page?.nodes === undefined) throw unexpected("review threads");
    for (const node of page.nodes) {
      if (typeof node.id !== "string") throw unexpected("thread id");
      const comments = submitted(node.comments?.nodes ?? []);
      let more = node.comments?.pageInfo;
      while (more?.hasNextPage === true && typeof more.endCursor === "string") {
        const rest = (await graphql(THREAD_COMMENTS_QUERY, { id: node.id, after: more.endCursor }, signal)) as {
          node?: { comments?: Page<CommentNode> } | null;
        };
        if (rest.node?.comments?.nodes === undefined) throw unexpected("thread comments");
        comments.push(...submitted(rest.node.comments.nodes));
        more = rest.node.comments.pageInfo;
      }
      if (comments.length === 0) continue;
      const file = node.subjectType === "FILE";
      threads.push({
        id: node.id,
        resolved: node.isResolved === true,
        outdated: node.isOutdated === true,
        path: node.path ?? "",
        line: file ? null : (node.line ?? node.originalLine ?? null),
        comments,
      });
    }
    if (page.pageInfo?.hasNextPage !== true || typeof page.pageInfo.endCursor !== "string") return threads;
    after = page.pageInfo.endCursor;
  }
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
  if (job === undefined) return Promise.reject(new GhError("it is not a GitHub Actions job, so it has no log sameboard can fetch"));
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

/** The reply GitHub made of `replyToComment`: its id, its link, its author and when it was written. */
export interface PostedReply {
  githubId: number;
  link: string;
  author: string;
  createdAt: string;
}

/**
 * Post `body` as a reply in the thread of the comment `commentId` (its `databaseId`, any comment
 * of the thread) on the pull request at `url`, on a line or on a whole file alike (slice 3 of
 * main#248, slice 1's Findings): `gh api repos/<owner>/<repo>/pulls/<n>/comments/<id>/replies
 * -f body=<body>`, `-f` so that the text is never read as a file. The only write to GitHub
 * besides the merge. Throws GhError with GitHub's message when it refuses, and GhTimeoutError
 * when `timeoutMs` ran out first, when GitHub may have taken the reply all the same.
 */
export function replyToComment(url: string, commentId: number, body: string, timeoutMs = GH_TIMEOUT_MS): Promise<PostedReply> {
  const [owner, name, number] = pullRequestParts(url);
  const program = env("GH_BIN") || "gh";
  const args = ["api", `repos/${owner}/${name}/pulls/${number}/comments/${commentId}/replies`, "-f", `body=${body}`];
  return new Promise((resolve, reject) => {
    execFile(program, args, { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new GhError(`${program} was not found`));
        if (err.killed) return reject(new GhTimeoutError(program, timeoutMs));
        const message = stderr.trim() || err.message;
        return reject(new GhError(message.split("\n")[0]!));
      }
      try {
        const reply = JSON.parse(stdout) as { id?: unknown; html_url?: unknown; user?: { login?: unknown } | null; created_at?: unknown };
        if (typeof reply.id === "number" && typeof reply.html_url === "string") {
          return resolve({
            githubId: reply.id,
            link: reply.html_url,
            author: typeof reply.user?.login === "string" ? reply.user.login : "ghost",
            createdAt: typeof reply.created_at === "string" ? reply.created_at : new Date().toISOString(),
          });
        }
      } catch {
        // Reported below.
      }
      reject(new GhError(`unexpected answer from ${program}: ${stdout.trim().split("\n")[0] ?? ""}`));
    });
  });
}

/**
 * What a hand-back's check needs of an open pull request (task 432): its head and base branch, and, when `base` is
 * asked, the base's tip if the head does not contain it. Undefined when the pull request is not open or GitHub
 * says too little; a failing gh, or the signal's end, rejects with GhError.
 */
export async function handBackFacts(url: string, base: boolean, signal?: AbortSignal): Promise<HandBackFacts | undefined> {
  const status = await pullRequestStatus(url, signal);
  if (status.state !== "open" || status.head === undefined || status.base === undefined) return undefined;
  const facts: HandBackFacts = { url, head: status.head, base: status.base };
  if (!base) return facts;
  const [owner, repo] = pullRequestParts(url);
  const program = env("GH_BIN") || "gh";
  const answer = await new Promise<string>((resolve, reject) => {
    execFile(
      program,
      ["api", `repos/${owner}/${repo}/compare/${encodeURIComponent(status.base!)}...${status.head}`],
      { env: { ...process.env, GH_PROMPT_DISABLED: "1" }, timeout: GH_TIMEOUT_MS, signal },
      (err, stdout, stderr) => {
        if (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new GhError(`${program} was not found`));
          return reject(new GhError((stderr.trim() || err.message).split("\n")[0]!));
        }
        resolve(stdout);
      },
    );
  });
  let parsed: { behind_by?: unknown; base_commit?: { sha?: unknown } };
  try {
    parsed = JSON.parse(answer) as typeof parsed;
  } catch {
    throw unexpected("comparison");
  }
  if (typeof parsed.behind_by !== "number") throw unexpected("comparison");
  if (parsed.behind_by > 0) {
    const sha = parsed.base_commit?.sha;
    if (typeof sha !== "string" || sha === "") throw unexpected("base commit");
    facts.missingBase = sha;
  }
  return facts;
}
