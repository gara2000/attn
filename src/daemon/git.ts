// The git commands the daemon needs for task worktrees. Every command runs as
// `git -C <dir> ...` with an argument array, never through a shell, and
// asynchronously, so a slow fetch does not hold up the agent tool endpoint.
import { execFile } from "node:child_process";

/** How long a fetch may take before the daemon gives up on it and uses HEAD. */
const FETCH_TIMEOUT_MS = 60_000;

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitError";
  }
}

function git(dir: string, args: string[], timeout = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", dir, ...args],
      // Never wait on a credential prompt: there is nobody to answer it.
      { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const message = stderr.trim() || err.message;
          reject(new GitError(message.split("\n")[0]!));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

export interface Repository {
  /** The checkout's top-level directory. */
  root: string;
  /** Where `dir` is inside it, as `sub/dir/` (empty at the top). */
  prefix: string;
}

/** The repository `dir` is in, or undefined when it is in none. */
export async function repositoryOf(dir: string): Promise<Repository | undefined> {
  try {
    const [root, prefix] = (await git(dir, ["rev-parse", "--show-toplevel", "--show-prefix"]))
      .split("\n");
    if (!root) return undefined; // e.g. inside a .git directory
    return { root, prefix: prefix ?? "" };
  } catch {
    return undefined;
  }
}

/** The address of the remote `origin` of the repository at `root`, or undefined when it has none. */
export async function originUrl(root: string): Promise<string | undefined> {
  try {
    const url = (await git(root, ["remote", "get-url", "origin"])).trim();
    return url === "" ? undefined : url;
  } catch {
    return undefined;
  }
}

async function resolves(root: string, ref: string): Promise<boolean> {
  try {
    await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** Whether the repository at `root` has a commit: a worktree cannot be made from one with none. */
export async function hasCommit(root: string): Promise<boolean> {
  return resolves(root, "HEAD");
}

/**
 * The commit a task's branch starts from: the remote's default branch after a
 * fetch (`origin/HEAD`, else `origin/main`), or the checkout's `HEAD` when there
 * is no remote or the fetch fails.
 */
export async function baseRef(root: string): Promise<string> {
  try {
    await git(root, ["fetch", "--quiet", "origin"], FETCH_TIMEOUT_MS);
  } catch {
    return "HEAD";
  }
  for (const ref of ["origin/HEAD", "origin/main"]) {
    if (await resolves(root, ref)) return ref;
  }
  return "HEAD";
}

/** Why a task cannot start from the branch its repository's `worktree.base` names: the end of a sentence. */
export class BaseBranchError extends Error {
  constructor(why: string) {
    super(why);
    this.name = "BaseBranchError";
  }
}

/**
 * The commit a task starts from when its repository names a branch (`worktree.base`):
 * `origin/<branch>` after a fetch. A branch origin does not have is refused. When the
 * fetch fails, the checkout's `origin/<branch>` from an earlier fetch, possibly behind,
 * with the fetch's error in `fetchFailed`; refused when the checkout has none.
 * Throws BaseBranchError.
 */
export async function branchBaseRef(root: string, branch: string): Promise<{ ref: string; fetchFailed?: string }> {
  const ref = `refs/remotes/origin/${branch}`;
  try {
    await git(root, ["fetch", "--quiet", "origin"], FETCH_TIMEOUT_MS);
  } catch (err) {
    if (await resolves(root, ref)) return { ref, fetchFailed: (err as Error).message };
    throw new BaseBranchError(`the fetch from origin failed (${(err as Error).message}) and the checkout has no origin/${branch}`);
  }
  // A fetch keeps a branch deleted on origin as it was: origin itself is asked.
  try {
    await git(root, ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`], FETCH_TIMEOUT_MS);
  } catch {
    throw new BaseBranchError(`origin has no branch ${branch}`);
  }
  if (!(await resolves(root, ref))) throw new BaseBranchError(`origin has no branch ${branch}`);
  return { ref };
}

/** Add a worktree at `path` on a new branch `branch` from `base`. Throws GitError. */
export async function addWorktree(
  root: string,
  path: string,
  branch: string,
  base: string,
): Promise<void> {
  await git(root, ["worktree", "add", "--quiet", "-b", branch, path, base]);
}

/** Whether the repository at `root` has the local branch `branch`. */
export async function branchExists(root: string, branch: string): Promise<boolean> {
  return resolves(root, `refs/heads/${branch}`);
}

/**
 * Add a worktree at `path` on the existing branch `branch`: for a reopened task whose
 * branch was kept when its worktree was removed (M5 of the Brief of task-reopen#295).
 * Throws GitError.
 */
export async function addWorktreeOnBranch(root: string, path: string, branch: string): Promise<void> {
  await git(root, ["worktree", "add", "--quiet", path, branch]);
}

/**
 * Add a worktree at `path` at `base`, detached: no branch is created. For a task
 * that hands back a doc and never commits. Throws GitError.
 */
export async function addDetachedWorktree(root: string, path: string, base: string): Promise<void> {
  await git(root, ["worktree", "add", "--quiet", "--detach", path, base]);
}

/** Whether the worktree has no changes, untracked files included. Throws GitError. */
export async function isClean(path: string): Promise<boolean> {
  return (await git(path, ["status", "--porcelain"])).trim() === "";
}

/**
 * Remove a worktree. Without `force` git refuses a dirty one; with it, the worktree
 * goes with whatever is in it, changes and untracked files included (and even when
 * locked). The branch, if any, is not touched. Throws GitError.
 */
export async function removeWorktree(path: string, options: { force?: boolean } = {}): Promise<void> {
  const force = options.force ? ["--force", "--force"] : [];
  await git(path, ["worktree", "remove", ...force, path]);
}

/**
 * Delete a local branch with `git branch -d`: git refuses unless every commit on
 * it is already in its upstream, or in HEAD when it has none, so no work is lost.
 * Throws GitError with git's reason when it refuses.
 */
export async function deleteBranch(root: string, branch: string): Promise<void> {
  await git(root, ["branch", "-d", "--quiet", branch]);
}

/** Forget the worktrees of the repository at `root` whose directory is gone (`git worktree prune`). Throws GitError. */
export async function pruneWorktrees(root: string): Promise<void> {
  await git(root, ["worktree", "prune"]);
}

/**
 * Delete a local branch whatever is on it (`git branch -D`): only for a branch sameboard has
 * just created and no agent has worked on, such as one whose worktree's set-up command
 * failed. Throws GitError.
 */
export async function deleteNewBranch(root: string, branch: string): Promise<void> {
  await git(root, ["branch", "-D", "--quiet", branch]);
}

/**
 * Whether `head` is the shape of a resolution of conflicts (ADR 0009, task 103): one
 * merge commit whose first parent is `approved`, the commit the developer approved, and
 * whose second parent is a commit of the base branch `base` on the remote. Fetches the
 * remote first, in the repository at `root`, so the commits pushed are there to read.
 * Returns undefined when it is, else why not. Throws GitError when git fails (the
 * fetch, a commit not there yet): nothing is decided then.
 */
export async function resolutionShape(
  root: string,
  head: string,
  approved: string,
  base: string,
): Promise<string | undefined> {
  await git(root, ["fetch", "--quiet", "origin"], FETCH_TIMEOUT_MS);
  const [, ...parents] = (await git(root, ["rev-list", "--parents", "-n", "1", head])).trim().split(/\s+/);
  const short = (commit: string) => commit.slice(0, 7);
  if (parents.length !== 2) {
    return parents.length < 2
      ? `${short(head)} is not a merge commit`
      : `${short(head)} is a merge of ${parents.length} commits, not of two`;
  }
  const [first, second] = parents as [string, string];
  if (first !== approved) return `the first parent of ${short(head)} is ${short(first)}, not ${short(approved)}, the commit approved`;
  try {
    await git(root, ["merge-base", "--is-ancestor", second, `refs/remotes/origin/${base}`]);
  } catch (err) {
    // Exit 1 is "not an ancestor"; a missing branch is git failing.
    if (!(await resolves(root, `refs/remotes/origin/${base}`))) throw err;
    return `the second parent of ${short(head)}, ${short(second)}, is not a commit of ${base}`;
  }
  return undefined;
}

// Run git and return its exit code and output, for the commands whose exit code 1 is an
// answer rather than a failure. Throws GitError for any other failure.
function gitCode(dir: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", dir, ...args],
      { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err === null) return resolve({ code: 0, stdout });
        if (err.code === 1) return resolve({ code: 1, stdout });
        reject(new GitError((stderr.trim() || err.message).split("\n")[0]!));
      },
    );
  });
}

/** How a resolution's merge commit compares with git's automatic merge of its two parents. */
export interface ResolutionDifference {
  /** The tree of git's automatic merge (`git merge-tree --write-tree`), conflict markers included. */
  tree: string;
  /** The files git reports as conflicted: the resolution's content there is not checked. */
  conflicted: string[];
  /** The files the resolution changes outside the conflicted ones; empty when it is git's own merge there. */
  outside: string[];
  /** The diff of those files from git's automatic merge to the resolution; empty when there are none. */
  diff: string;
}

/**
 * Compare the merge commit `merge`, a resolution whose shape `resolutionShape` accepted,
 * with git's automatic merge of its two parents (ADR 0009, decision 5): the files git
 * reports as conflicted, and those the resolution changes outside them, with their diff.
 * The commits must be in the repository at `root` (fetched by `resolutionShape`).
 * Needs git 2.38 or newer. Throws GitError when git fails.
 */
export async function resolutionDifference(root: string, merge: string): Promise<ResolutionDifference> {
  // Exit 1: the merge has conflicts, still written as a tree; with --name-only the
  // conflicted files follow the tree, each once, NUL-separated with -z.
  const merged = await gitCode(root, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `${merge}^1`, `${merge}^2`]);
  const [tree, ...rest] = merged.stdout.split("\0").filter((l) => l !== "");
  if (tree === undefined) throw new GitError(`git merge-tree gave no tree for ${merge}`);
  const conflicted = merged.code === 1 ? rest : [];
  const changed = (await git(root, ["diff", "--no-renames", "--name-only", "-z", tree, merge])).split("\0").filter((f) => f !== "");
  const outside = changed.filter((f) => !conflicted.includes(f));
  const diff =
    outside.length === 0
      ? ""
      : await git(root, ["diff", "--no-color", "--no-ext-diff", "--no-renames", tree, merge, "--", ...outside.map((f) => `:(literal)${f}`)]);
  return { tree, conflicted, outside, diff };
}

/** What `git --version` says (`git version 2.46.0`), or undefined when git is not found. Throws GitError when git fails otherwise or takes longer than `timeout` ms. */
export function gitVersion(timeout: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    execFile("git", ["--version"], { timeout }, (err, stdout, stderr) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return resolve(undefined);
        return reject(new GitError(err.killed ? "git did not answer in time" : stderr.trim().split("\n")[0] || err.message));
      }
      resolve(stdout.trim());
    });
  });
}

/** A value of the user's global git configuration (`git config --global <key>`), or undefined when it is not set or git fails. */
export function globalConfig(key: string, timeout = 5_000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["config", "--global", "--get", key], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout }, (err, stdout) => {
      const value = err ? "" : stdout.trim();
      resolve(value === "" ? undefined : value);
    });
  });
}
