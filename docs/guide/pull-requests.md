# Pull requests

## Merging closes the task

Merge the pull request on GitHub and the task closes as Done, within about a minute: the daemon logs `Task 4: done — pull request merged (<url>)` and removes the worktree as for any closed task.
There is no need to run `sameboard task close`, which stays for work without a pull request, and for dropping a task.

- The daemon asks GitHub about each registered pull request about once a minute, and once when it starts, so a merge made while it was stopped is seen at the next `sameboard start`.
- A task closes only when no agent is working on it.
  If you merge while the agent is still running, the task closes when the agent stops.
- With several pull requests on one task, it closes when at least one is merged and none is still open.
  A pull request closed without merging never closes the task by itself.
- The task closes even if its last question is unanswered: merging is the answer.
- If `gh` is missing, not logged in, or fails, the daemon says so once (`Pull requests are not being checked: …`) and keeps trying; no task fails because of it.
  `sameboard task close` still works.

When a check fails on a registered pull request (a failed or timed-out GitHub Actions job, or a failed commit status), the daemon sends the agent back to work, within about a minute and without you: it answers the agent's open ask itself, and the agent resumes with that answer.
The daemon logs `Task 4: CI failed on <url> (ci, e2e), agent nudged (1 of 3, ask 4-2)`, and the answer shows wherever answers show (`sameboard ask show`, `sameboard task show`, the task's page).
Its first line says who wrote it:

```
Automatic (sameboard), not written by the developer: CI failed on <url> at commit 1a2b3c4.

Failed checks:
- ci: <link to the job>
```

The answer tells the agent to read the failed jobs' logs with its tool `check_log`.
The daemon, not the agent, then fetches them with `gh run view --job <id> --log-failed`: a confined agent cannot reach the host GitHub serves logs from, and this works the same at full permissions.
Each log is cut to its last 200 lines, at most 20 000 characters, with a first line saying how much was left out.
A log that cannot be fetched (no `gh`, logged out, the run's logs expired, a commit status rather than a GitHub Actions job) is one line saying why, with the check's link.
The agent calls the same tool when it watches its own checks before handing back.
Nothing is written to the repository or the worktree: the log is only in the tool's answer.

- One failed check is enough, even while others still run; cancelled and skipped checks do not count.
- Only a task waiting in Attention is nudged.
  If CI fails while the agent is still working, the nudge comes once it has handed back.
  The ask it answered leaves the Attention queue; the agent asks again when it has pushed a fix.
- A commit is nudged about once, and a pull request three times at most.
  After that the daemon says `CI still failing on <url> …, not nudged again (3 of 3)` and the agent's last ask waits for you.
  Re-running a failed job on the same commit nudges nobody.
- If you were answering the same ask at that moment, your answer is refused as already answered; the next ask is yours.

A pull request that has merge conflicts with its base is not sent back for them, unless it is approved and at the head of its merge queue (The merge queue, below).
If a check also failed on it, the CI nudge goes out as above, about the failed checks alone.

With `review.conflicts` on (`sameboard config set review.conflicts on`, or with `--repo <owner/repo>` for one repository; off by default), a pull request that is not approved and conflicts with its base sends its agent back too.
- The answer tells the agent to merge the base branch in, resolve the conflicts, run the checks, push and hand back.
- Only a task waiting in Attention is sent back, as with the CI nudge, and a head commit once: a new head that conflicts again (the base moved) is sent again.
- The CI nudge goes first: a conflict is sent at a round where no CI nudge is.
- An approved pull request is left to the merge queue, which resolves the head of the queue's conflicts (The merge queue, below).
- A human task is never sent back, and neither is a pull request of a repository whose `merge.method` is `rebase`: the daemon says so once.

## Checks at a hand-back

With `review.handback-checks` on (`sameboard config set review.handback-checks on`, or with `--repo <owner/repo>` for one repository; off by default), an agent's hand-back is checked by sameboard before it is recorded, so that you or a lead need not send it back for what a program can see.
- For each open pull request of the task that is not approved yet, the daemon reads its head and its base with `gh` (one limit of 10 seconds for all of them).
- If the head does not contain the base branch's tip, the hand-back is refused with the commit it lacks, and the agent merges the base in, runs its checks and hands back again.
  A repository whose `merge.method` is `rebase` is not checked for this.
- If the hand-back's text does not name the head commit (7 or more characters of it, or all), it is refused with the head's short name.
- A hand-back with `impossible`, a task with no pull request, an approved pull request, a failing or slow `gh`, and a pull request not open are never refused by this check.

## Comments on a pull request

With `review.comments` on (the default; `sameboard config set review.comments off`, or with `--repo <owner/repo>` for one repository, to review by hand), the comments you leave on GitHub on the lines of a task's pull request, or on a whole file, reach its agent without you copying them.
- At each round of the check, the daemon reads the pull request's review threads with `gh api graphql` and records each comment in the store.
- Once no new comment has appeared on the pull request for 2 minutes, it answers the task's open ask itself with all the new ones, as the CI nudge does, and the agent resumes.
  The answer starts with `Automatic (sameboard), not written by the developer:` and gives, for each thread with a new comment, its file and line (or that it is on the whole file), and each comment's author and text, the thread's earlier ones too.
- A comment is sent once: neither later rounds nor a restart send it again, and editing it sends nothing.
- Comments that come while the agent works, or while the task is paused, wait for its next ask.
- The comments already there the first time the daemon reads a pull request's comments are never sent: nor those of a review made while the setting was off.
- Not sent: a comment in a thread resolved on GitHub, a review you have started and not submitted (sent once you submit it), a comment in the pull request's conversation, and a review's summary.
- Not sent either: a comment by someone who is not the repository's owner, a member of the organisation owning it, or a collaborator invited to it (GitHub's author association, read with the comment), so that on a public repository a stranger cannot give your agents instructions.
  Such a comment is recorded and wakes nothing, and the task's conversation (`task show`, the task page) says it was held back: its number, author, association, file and line, never its text.
  In a thread sent for a newer comment, it stands as one line, `(a comment held back by sameboard: its author cannot write to this repository)`, with neither its author, its text nor its number, and `reply_comment` refuses it.
  A contributor whose earlier pull requests were merged, a first-time contributor and most review bots are held back too.
- Sending comments withdraws the task's approval, as a message does.
  When a check failed too at the same round, the comments go first and the CI nudge comes at the agent's next ask.
- The daemon logs `Task 4: 2 comments on <url> sent to its agent (ask 4-3)`.
  If `gh` fails for a pull request, it says `Comments on <owner>/<repo>#<n> are not being read: …` once for that pull request, and keeps checking it.
- The answer asks the agent to assess each new comment first, change the code and push where a comment is relevant and asks for a change, reply to every comment, addressed or not, and then hand back naming, comment by comment, what it did.
- The agent replies with its tool `reply_comment` (the comment's number, which the answer gives, and one or two sentences).
  The daemon posts the reply in the comment's thread on GitHub, under your login, with a blank line and the line `🤖 AI generated` under it.
  It refuses an empty reply, one over 500 characters (the footer apart), and a comment it did not send to that task; when GitHub refuses the post, the agent is told GitHub's message.
- A reply posted that way is never sent back to the agent; a comment you add later in the thread is, with the thread's earlier comments, sameboard's reply shown as `sameboard, your reply`.

Sameboard reads the pull request's state, head commit, base branch, checks and mergeability.
Sameboard also reads its comments on lines and files when `review.comments` is on.
The one thing it writes to GitHub is the merge of a pull request you approved, at the commit you approved (The merge queue, below).
It also posts the replies its agents write with `reply_comment` in the threads of comments on lines and files (above).
It never pushes, opens, closes, resolves a thread, comments otherwise or re-runs anything, and deletes no branch.

## Approving a pull request

When you have reviewed a task's pull request, approve it in sameboard: the task then stops waiting for you.
The daemon then merges it for you, at the commit you approved, once it is green (The merge queue, below).

```
sameboard task approve 4            # Approved acme/widgets#12 at 1a2b3c4.
sameboard task approve 4 --pr 12    # which one, when the task has several open pull requests
sameboard task unapprove 4          # Approval of acme/widgets#12 withdrawn.
```

- What you approve is one commit: the head the daemon last saw on GitHub, which it records with the base branch on every check, about once a minute.
  The command prints its short hash and the page's toggle names it (**Approve** beside the pull request, whose line says `Open, head 1a2b3c4`), so you can compare it with what you reviewed.
- On the page, one click on **Approve** approves.
  The green pill **Approved** (it reads **Withdraw** under the pointer or the keyboard) opens a confirmation under the pull request.
  It asks "Withdraw your approval of acme/fruit#8?" and says that the task comes back to you and its agent may push again.
  **Yes, withdraw** takes the approval back; **Keep it**, which has the focus, and Escape close the confirmation and leave it.
- It is refused, with the reason, when no head is known yet (the daemon has not asked GitHub since the pull request was registered), when the pull request is not open, and while the task's agent is working, since it may be about to push.
- The approval belongs to the pull request, and the task keeps its state.
  A task in Attention on a hand-back, or paused, whose open pull requests are all approved no longer waits for you: it is left out of `sameboard ask list`, of the Attention screen and its count, and `sameboard status` counts it as `approved`, not `attention`.
  Its card is in the board's Merging lane, not in Needs you, marked **✓ Approved**, and its page and `sameboard task show` say Approved.
  A task waiting on a question or a plan stays listed, whatever is approved.
- Telling the task anything withdraws the approval, since the agent may push: the reply says so (`Approval of acme/widgets#12 withdrawn.`), and the page's message box warns before you send.
- The daemon dismisses the approval when the head is no longer the commit you approved, or when the pull request was closed without merging.
  It adds a line to the task's conversation, `Approval dismissed: the head of acme/widgets#12 moved from 1a2b3c4, the commit approved, to 5d6e7f8`, and sends the notification `sameboard — task 4: approval dismissed`.
  The task is back among what waits for you, with that reason shown above its open hand-back in `sameboard ask list`, on the Attention screen and on its page, until you approve again or answer.
  No agent runs for a dismissal.
- Approving, withdrawing and dismissing each leave a line in the task's conversation, which is the approval's history.
- Everything is stored: a restart of the daemon changes none of it.

## The merge queue

The daemon merges an approved pull request itself, as a merge commit, and its task closes as Done as for any merge (ADR 0009).
A repository can ask for squash or rebase instead, with `sameboard config set merge.method squash --repo owner/repo` (below).

```
sameboard task approve 4 ; sameboard task approve 5
tail -f ~/.sameboard/daemon.log
# Task 4: merged acme/widgets#12 at 1a2b3c4, the commit approved
# Task 4: done — pull request merged (https://github.com/acme/widgets/pull/12)
# Task 5: merged acme/widgets#13 at 5d6e7f8, the commit approved
```

- There is one queue per repository and base branch, oldest approval first: you set the order by the order you approve in.
  An approval given again after a dismissal or a withdrawal is a new one and goes to the back.
  Two repositories, or two base branches, merge independently.
- Only the pull request at the head of its queue is merged, one per queue on each check of the pull requests (about once a minute).
- It is merged when GitHub says it can be and every check on the approved commit has finished with none failed.
  The call is `gh pr merge <url> --merge --match-head-commit <the commit approved>`: GitHub refuses it if the head is any other commit.
- `merge.method` of the pull request's repository, `merge` (the default), `squash` or `rebase`, replaces `--merge` in that call; it is read each time, so a change acts with no restart.
  Squashed or rebased, the commit on the base branch is not the approved one, though its content is, and a resolution's merge commit does not stay in its history.
  The line in the conversation then says how: `Merged acme/widgets#12 by squash at 1a2b3c4, the commit approved`.
  A method the repository forbids on GitHub is a refused merge, as below.
- In a `rebase` repository a conflict at the head of the queue is not resolved, since GitHub cannot rebase a resolution's merge commit: the approval is dismissed at once, with no agent run, `… and its repository merges by rebase, which sameboard cannot resolve: have the branch rebased, then approve again`.
  That GitHub refuses to rebase a resolution's merge commit is our reading of it, not tried.
  For the same reason, in a `rebase` repository a branch that merged its base in (as an agent does when its pull request conflicts) may be refused when merged: it is dismissed after two refusals, with GitHub's message, and the branch then needs rebasing.
- A commit is never merged on the check that first sees it, since its checks take a few seconds to appear.
  A repository with no checks at all is merged on the second check.
- The head of a queue waits, and the daemon says for what once (`Task 4: acme/widgets#12 waits to merge: checks are running (ci, e2e)`), while checks run, while GitHub has not said whether it can be merged, and while its task's agent is running.
- A pull request at the head of its queue that conflicts with its base is resolved, and the pull requests behind it wait (not in a `rebase` repository, above).
  Sameboard answers its task's open ask itself (`Automatic (sameboard), not written by the developer: the developer approved <url> at commit 1a2b3c4 and it is next to merge, but it conflicts with its base branch main.`), sending its agent to merge the base branch in as exactly one merge commit, resolve the conflicts, change nothing else, run the checks, push and hand back.
  The daemon logs `Task 4: acme/widgets#12 conflicts with its base at 1a2b3c4: agent sent to resolve it (ask 4-3)`, and that run is started before any other waiting run.
  Once the agent has handed back, the daemon fetches the new head in the task's repository and checks that it is one merge commit whose first parent is the commit you approved and whose second parent is a commit of the base branch.
  It then compares that merge commit with git's own merge of its two parents (`git merge-tree --write-tree`): outside the files git reports as conflicted, they must be the same.
  If so, the approval is carried to it, and it is merged once its checks are green, the task staying out of what waits for you meanwhile.
  The line this leaves in the task's conversation links the merge commit, since what the agent did inside the conflicted files is not checked: `Resolution of acme/widgets#12 accepted: merge commit 5d6e7f8 of main on 1a2b3c4, the commit approved; the approval is carried to it. Outside the conflicted files (src/a.ts) it is git's own merge; inside them it was not checked: https://github.com/acme/widgets/commit/5d6e7f8…`
  If not, the approval is dismissed with the reason, for example `… is not a merge commit`.
  The agent is sent once per approval: a resolved commit that conflicts again dismisses the approval, and so does a conflict when the agent cannot be sent (the task failed, or it has no open question).
  A resolution is not one of the 3 CI nudges and is not limited by them.
  An approved pull request further back in its queue, and one that is not approved, are left alone however much they conflict.
- A resolution that changes a file outside the conflicted ones is dismissed, showing the difference in the task's conversation: the files on the first line (which the notification and `sameboard ask list` show), then the merge commit's link and the diff from git's own merge, cut past 3000 characters with the `git diff` command that shows all of it in the task's repository.
  For example `Approval dismissed: the resolution of acme/widgets#12 changes 1 file outside the conflict: test/a.test.ts`.
  Look at the diff, then approve again (the merge commit is now the head) or answer the agent.
  On this repository's history about 1 resolution in 4 does this, mostly a test adapted to both sides.
- An agent sent to resolve that does not hand back a resolution has the approval dismissed, the question it asked staying open for you: `Approval dismissed: its agent did not hand back a resolution of acme/widgets#12: it asked a question instead, left open for you (ask 4-5)`.
  So do a task that failed or was paused during the resolution, and a hand-back that pushed nothing while the pull request still conflicts.
- Checks that have not finished `merge.checks-time-limit` minutes (30 unless the repository says otherwise) after the pull request reached the head of its queue with nothing else to wait for dismiss the approval: `Approval dismissed: checks on acme/widgets#12 have not finished 30 minutes after it reached the head of its queue, at 1a2b3c4 (ci)`.
  The time is kept in the store, so a restart does not reset it, and it starts again on a resolution's merge commit.
  A flaky or stuck CI therefore dismisses like a failure: approving again is one action, and nothing is re-run for you.
- After any dismissal the next approved pull request of the queue is its head, and is merged or resolved on the same or the next check.
- How often resolutions are dismissed is recorded only in those lines; to count them, run `sqlite3 ~/.sameboard/sameboard.db "SELECT body LIKE 'Approval dismissed: the resolution of % outside the conflict%', count(*) FROM messages WHERE kind = 'system' AND (body LIKE 'Resolution of % accepted:%' OR body LIKE 'Approval dismissed: the resolution of % outside the conflict%') GROUP BY 1"` (1: dismissed for a change outside the conflict, 0: accepted).
- A branch that does not conflict is never brought up to date with its base before merging.
- A check that failed on the approved commit dismisses the approval, wherever the pull request is in its queue: `Approval dismissed: CI failed on acme/widgets#12 at 1a2b3c4, the commit approved (ci)`.
  The agent is then sent back for the failed check as for any pull request.
- A merge GitHub refuses is tried again on the next check, and a second refusal in a row dismisses the approval with GitHub's message: `Approval dismissed: GitHub refused twice to merge acme/widgets#12 at 1a2b3c4: At least 1 approving review is required.`
  A repository that requires a review on GitHub therefore cannot use the queue.
- A `gh` that is missing or fails dismisses nothing: it is said once and tried again.
- The merge leaves a line in the task's conversation, `Merged acme/widgets#12 at 1a2b3c4, the commit approved`.
- The daemon never deletes the branch: GitHub does when the repository's setting "Automatically delete head branches" is on.
- The queue is read from the store on every check, so a daemon stopped and started carries on where it was.
- You can still merge on GitHub yourself at any time: the task closes the same way.
- Where each approved pull request is in its queue is shown on its task page, on its task's card and in `sameboard task show`, in the same words:
  - behind the head, its place: `2nd to merge`, `3rd to merge`;
  - at the head, what it waits for as the daemon last saw it: `waiting for CI`, `waiting for GitHub` (it has not said whether it can be merged), `conflicts with its base`, `waiting for its agent`, or `merging`;
  - `next to merge` at the head before the daemon's next check of it.
  The places move up as each pull request merges, or as an approval ahead is withdrawn or dismissed, and the page follows without a reload.
  A pull request that is not approved has no place.

