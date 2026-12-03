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
      { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout },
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

async function resolves(root: string, ref: string): Promise<boolean> {
  try {
    await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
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

/** Add a worktree at `path` on a new branch `branch` from `base`. Throws GitError. */
export async function addWorktree(
  root: string,
  path: string,
  branch: string,
  base: string,
): Promise<void> {
  await git(root, ["worktree", "add", "--quiet", "-b", branch, path, base]);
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
