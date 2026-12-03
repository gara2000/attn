# ADR 0009 The approve and merge queue

**Status:** accepted, 2 Dec 2026 (Firas), in task conflict-resolution-optimization#100. Slices: tasks 101 to 105, approved the same day.
The idea, its boundaries and the measurements are in the docs `PR Approval` and `Findings` of task 95.

## Context

What existed before:

- **The daemon only read GitHub.** `src/daemon/github.ts` held one call, `gh pr view <url> --json state,headRefOid,statusCheckRollup,mergeable`, made about once a minute for each open pull request of an open task (ADR 0004). The rule of 2026-11-26 said the daemon "never pushes, opens, merges, closes or comments on pull requests".
- **Every merge sent the other pull requests back.** A pull request that GitHub reported `CONFLICTING` had its task's open ask answered by Switch itself (`conflictAnswer`), so its agent merged the base in. That nudge shared one counter with the CI nudge: 3 per pull request (`MAX_CI_NUDGES`, `pull_requests.nudges`).
- **A task was in Attention only through its agent's ask**, or paused (Attention with no open question and a `system` line, `Paused by you`).
- **A task closes as Done** when one of its pull requests is merged, none is open, and no agent runs on it.
- **Pull requests were merged by hand on GitHub**, as merge commits. Remote branches were never deleted (106 on `origin`).

What constrains the design:

- **GitHub cannot do it here.** Branch protection answers 403 on this repository's plan (private, free), so GitHub's auto-merge and merge queue are unavailable. One cannot approve one's own pull request on GitHub either.
- **`gh pr merge --merge --match-head-commit <sha>`** merges only if the head is that commit. The developer has admin rights and all three merge methods are allowed. It had not been tried from the daemon when this was written.
- **A new task state costs a rebuild of the tasks table** (the states are a CHECK constraint) and a change to every list of states.
- **Nothing lives in the daemon's memory** that a restart must not lose (ADR 0004).
- **Agents change files outside the conflict when resolving.** Replaying every merge-back of `main`'s history at `b42dfa1` against `git merge-tree --write-tree`: 79 of 83 conflicted, and 18 of those 79 (23%) differ from git's automatic merge outside the conflicted files. Each is small (1 to 7 files, mostly a test or fixture adapted to both sides).
- **Decided before, not reopened:** a pull request with no conflict is never brought up to date before merging (2 Dec 2026; the per repository option is task 98).

## Decisions

### 1. The daemon merges

**Chosen:** the daemon merges an approved pull request itself, with `gh pr merge <url> --merge --match-head-commit <sha>`, through `src/daemon/github.ts` only.

This reverses the rule of 2026-11-26. The new rule:

> The daemon merges a pull request only at a commit the developer approved in Switch, or at one derived from it by a merge the daemon has checked (decision 5).
> It still never pushes, opens, closes or comments on pull requests, and deletes no remote branch.

**Why:** a merge is a mechanical step that needs no agent. Naming the commit in the call ties what merges to what was approved, whatever happens to the branch in between.

### 2. No new state: approved is a fact of the pull request

**Chosen:**

- **Approval belongs to the pull request**, not to the task. The task's state stays what it is, normally Attention on its agent's hand-back.
- **While approved, the task leaves the Attention queue.** A task whose open ask is a hand-back (or that is paused) and whose open pull requests are all approved is not listed among what waits for you and is in no count. It shows "Approved", and later its place in the queue.
- **A dismissal is a line by Switch plus a notification.** Switch adds a `system` line to the task's conversation, `Approval dismissed: <reason>`, and sends a notification through `src/daemon/notify.ts`. The task is back in the Attention queue with the reason shown above its open hand-back. No agent runs for a dismissal.
- **You then answer** (the agent resumes, as for any answer) **or approve again.**
- Switch never writes a question of its own.

**Why:** at a dismissal the task nearly always has an open question already (the hand-back before, or after, a resolution), and a Failed task shows its reason. What was missing was only the words "approved" and "dismissed, because". The pause already works this way.

### 3. Oldest approval first

**Chosen:** one queue per repository and base branch, ordered by the time of approval. An approval given again after a dismissal is a new approval and goes to the back.

**Why:** you set the order by the order you approve in, and a place in the queue only ever moves forward.

### 4. A merge commit; GitHub deletes the branch

**Chosen:**

- **Method:** a merge commit (`--merge`), as before. The approved commit itself lands on the base branch, and a resolution's merge commit stays in history.
- **Remote branch:** left to GitHub's repository setting "Automatically delete head branches". The daemon never deletes it. Firas turned the setting on for this repository on 2 Dec 2026.

**Why:** the daemon gains no power beyond merging. Where the setting is off, branches stay.

### 5. A resolution that touches more than the conflict dismisses the approval

**Chosen:** the daemon compares the agent's resolution with git's automatic merge of the same two commits (`git merge-tree --write-tree`, through `src/daemon/git.ts`). Any difference outside the conflicted files dismisses the approval, and the dismissal shows that difference (the files and their diff, or a link to it).

Inside the conflicted files nothing is checked: a resolution that passes is shown after the fact, as a line in the task's conversation linking its merge commit.

**Why:** nothing you did not see merges outside the conflict. On the history about 1 resolution in 4 will come back for a second look at a small diff; approving again is one action. It is the direction that is easy to relax later, with real numbers.

### 6. The cap of 3 is for CI nudges alone

**Chosen:**

- **The conflict nudge goes** when resolution at the head of the queue exists (task 103). An unapproved pull request is never sent back for conflicts. Until then it stays as it is.
- **The CI nudge stays**, with its 3 per pull request, now counting CI nudges only.
- **A resolution is counted apart:** one attempt per approval, not taken from the 3 and not limited by them. Its only overall limit is your approvals.

## Rejected

| Option | Why not |
|---|---|
| The agent merges, sent back by the daemon | One agent run per merge, the routine's "never merges" reversed for every agent, and nothing but the agent's care ties the merge to the approved commit. |
| GitHub's auto-merge or merge queue | Not available on this plan, and neither resolves conflicts. |
| A new state and column, Merging | A table rebuild, every list of states, and new rules for a resolution run (Merging, Doing, Merging), for what a badge says as well. |
| Restart the agent with the reason of a dismissal | Tokens for every dismissal, nothing to fix in several cases (a refused merge, a time limit), and the reason is buried in the next hand-back. |
| Switch writes a question itself | Not needed: a question is already open in nearly every case, and two open questions on a task do not exist. |
| Oldest pull request first | Approving an old pull request would put it ahead of ones already waiting; places would move back. |
| Squash | The commit on the base branch would not be the approved one, and a resolution's merge commit would vanish from history. |
| The daemon deletes the branch (`--delete-branch`) | A second power for the daemon, and the flag also acts on the local checkout, which the worktree cleanup owns. |
| Only show a resolution's changes outside the conflict | Code you did not see would reach the base branch with green CI as its only guard. |
| A resolution takes one of the 3 nudges | A pull request that used its 3 on CI could never be resolved by the queue. |

## Consequences

- **The daemon writes to GitHub**, in one call, in one module. `Daemon → gh` in ARCHITECTURE.md is no longer read only. The fake `gh` of the tests learns the merge.
- **"Attention" in the store covers two things**: waits for you, and waits to merge. Every list of what waits for you (the Attention screen, `ask list`, `GET /api/asks`, the counts) applies the one rule of decision 2, decided in one core function.
- **You review once per pull request in about 3 cases of 4** when it conflicts, and always when it does not. The fourth case is a second look at a small diff.
- **Unapproved pull requests are left alone** however much they conflict: an agent is run for conflicts at most once per approval, at the head of the queue.
- **A repository that requires a GitHub review cannot use the queue**: the merge is refused and the approval dismissed with GitHub's message.
- **Two changes that merge cleanly but break together** still reach the base branch; its own CI run shows it (accepted on 2 Dec 2026, task 98).
- **Flaky CI dismisses a good pull request**; approving again is one action. No automatic re-run.
- **Each slice records its part** as a file in `decisions/` and updates ARCHITECTURE.md and README.md.

## Smaller points, settled by the design's agent

Each can be changed in its slice's plan. None was asked of the developer as a decision; he read them with the slices.

**Where the approval is stored**

- On the pull request's row, as new columns of `pull_requests` (no table rebuild): the approved commit, the time of approval, the head and base branch last seen on GitHub, and what the queue needs for a resolution (the commit it started from, when it was asked).
- No table of approvals: a pull request has at most one approval at a time, and its history is the `system` lines in the task's conversation.
- The queue is read from the database on every round. Nothing is kept in memory.

**Approving**

- **The commit approved is the head the daemon last saw**, recorded on every round of the check. The button and the command show its short hash, so you can compare it with what you reviewed. With no head recorded yet, approval is refused.
- **Refused while the task's agent is working** (Doing): it may be about to push.
- **Per pull request.** A task with several has each approved apart.
- **CLI:** `switch task approve <task-id>` and `switch task unapprove <task-id>`, with `--pr <number>` when the task has several open pull requests. The slice's plan may rename them.

**What withdraws an approval, without a dismissal line**

- You withdraw it.
- You answer or tell the task something: the agent may push, so the approval goes, and the reply says so.

**What dismisses an approval (line and notification)**

| Case | When | Task |
|---|---|---|
| The head is no longer the approved commit, other than by the queue's resolution | Any place in the queue | 101 |
| The pull request was closed without merging | Any place | 101 |
| A check failed on the approved commit | Any place in the queue; the CI nudge then acts as before | 102 |
| GitHub refuses the merge twice in a row while it reports the pull request mergeable and green | At the head | 102 |
| It conflicts at the head and its agent cannot be sent (no open ask, task Failed) | At the head | 103 |
| The resolution is not one merge commit on the approved commit with the base branch as second parent | After the resolution | 103 |
| The agent did not hand back a resolution: it asked a question, failed, or the conflict remains | After the one attempt | 104 |
| The resolution differs from git's automatic merge outside the conflicted files | After the resolution | 104 |
| Checks have not finished 30 minutes after it reached the head with nothing else to wait for | At the head (CI here takes about 6 minutes, 7.3 at most) | 104 |

**Merging**

- **Green means every check finished and none failed** on the exact commit. `github.ts` learns to tell a running check from a finished one.
- **A commit is never merged on the round it is first seen**: checks take a few seconds to appear after a push, and an empty list must not be read as green.
- **A repository with no checks at all** merges on the second round.
- **`mergeable: UNKNOWN`** is waited for, as before.
- **A first refused merge is not a dismissal**: the base may just have moved. The next round reads the pull request again and takes the conflicting path if that is what it is.
- **A failing `gh`** (network, missing program) dismisses nothing: said once per outage and tried again, as before.

**Resolving**

- Only the head of a queue is resolved, and the queue waits for it.
- The resolution answer is automatic (`AUTOMATIC_ANSWER_START`), lives in `src/daemon/messages.ts`, and asks for exactly one merge commit of the base branch, nothing else changed, then a hand-back.
- The daemon fetches the commits it compares through `src/daemon/git.ts`, in the task's repository.
- A resolution run is claimed before new Ready tasks.
- A resolution that passes carries the approval to its commit, and CI is waited for on it.

**Not counted**

- The time a task spends approved is not counted as your wait in the stats.

## Slices

The five tasks were created by task 95 and their descriptions rewritten by task 100 to match these decisions.

| Task | Slice | Depends on | After it you can |
|---|---|---|---|
| 101 | Approve a pull request in Switch (with the dismissal line, the notification and the Attention rule) | 100 | Approve a pull request, see it marked and gone from your queue, push a commit and get it back with the reason. Nothing merges yet. |
| 102 | The daemon merges an approved pull request | 101 | Approve two green pull requests and see them merged one after the other, their tasks Done. |
| 103 | A conflicting pull request at the head of the queue is resolved | 102 | Approve three pull requests that conflict with each other and see each resolved once and merged; an unapproved one is left alone. |
| 104 | Dismissal of a resolution: its guardrails | 103 | See a resolution that edits a file outside the conflict come back to you with that diff, the next pull request merged meanwhile. |
| 105 | The merge queue on the page | 102 | Watch each approved pull request's place in the queue move up. |

```
100 design
 └─ 101 approve, dismissal line, Attention rule
     └─ 102 the daemon merges
         ├─ 103 resolution at the head
         │    └─ 104 guardrails of a resolution
         └─ 105 the queue on the page

later, outside this path: 98 (bring up to date before merging, per repository)
```

Between 103 and 104 a resolution's content outside the conflict is not yet checked, and one whose agent does not hand back holds its queue. 104 should follow 103 closely, and until it lands the approvals given to conflicting pull requests deserve a look at the merge commit.
