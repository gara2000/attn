# Leads

## What the agent does on a lead task

A `lead` task's agent scopes a feature with you, in the same place as a designer, changing no code.
It records everything in a doc `Brief` on the task, in this order: `Outcome`, `Context`, `Boundaries`, `Decisions`, `Slices`, `Contracts`, `Delegation`, `Unknowns and assumptions`.
It adds a note to the task at each step it reaches and for each slice it releases.

1. It reads the repository's `CLAUDE.md` (or `README.md`).
2. It grounds the feature as a designer does; facts nobody has yet become its unknowns (step 8).
3. It restates the outcome, with the one demonstration that shows the feature done ("Reached when: you have …"), proposes the boundaries (what is in, what is out, what must not change), and asks you to confirm both in one ask.
4. It lists the decisions and asks the critical ones in rounds, as a designer does, then records each with why and what was rejected.
5. It cuts the slices, each with a type, a model and what it depends on.
6. It writes a contract per slice: acceptance criteria, "Test it yourself", out of scope, and the decisions its plan would need your approval for (a schema step, a dependency, a name you type or see, …), left open until step 9.
   Each acceptance criterion names the evidence that proves it: a test by name, a command and what it prints, or a picture of a named screen and state.
7. It writes a standard delegation, what it may answer in your place, which you confirm or correct when it reads the Brief back; whatever is agreed, it never approves a pull request, closes a slice, widens the scope or reverses a recorded decision.
8. It lists the unknowns; a blocking one becomes an `investigator` slice that runs first, the slices it blocks depending on it.
9. It rehearses: under each contract, the questions that slice's agent is expected to ask, answered from the Brief.
   The contracts' open plan decisions and the questions the Brief cannot answer come to you together, in one ask, naming each slice in a line, and none when nothing is left.
   Then it asks you to approve the Brief (a plan).
   With one round of decisions, that is at most 4 stops before the first slice.
10. Once you approve, it creates the slices, each description being its contract and naming the doc `Brief`, and makes Ready those that depend on nothing.
11. It waits for its slices, on an ask of kind `waiting` that is never in your queue, and sameboard wakes it when a slice's agent asks, or a slice is merged, fails, or is closed or dropped by you.
    Only what it must act on wakes it: an ask still with it, a failure not yet retried, a merge, close or drop that leaves a slice to release or to rethink, or its last slice ending; the rest is told at its next wake.
12. It answers each ask, or passes it on to you, with one note per answer saying what it rests on, then waits again.
13. After a merge it reads what was merged, revises the contracts of the slices that depend on it, and releases those whose dependencies are all Done.
    A revision that changes what was agreed comes to you first, as a plan.
14. It reports a failed slice to you, and asks what to do with the slices that depend on one you dropped.
15. It hands back once every slice is Done, or earlier when you ask it to.

## A lead answers its slices first

A task created by a lead is its slice.
When a slice's agent asks, whatever the kind, the ask goes to the lead first: it is not in `sameboard ask list`, not on the Attention screen, not in the `attention` count of `sameboard status`, and you are not notified.

```
sameboard task list              # default#9  attention  Add the flag  (from default#8)  (with its lead default#8)
                              # default#8  attention  [🧑‍✈️ lead] JSON output  (waiting for its slices)
sameboard ask list               # No open asks.
sameboard status                 # … with lead 1, leading 1
sameboard task show 9            # With its lead: default#8 …; later: Answered by lead default#8: …
sameboard task show 8            # Waiting for its slices; one note per answer, saying what it rests on
```

The lead reads the slice and its Brief, then:

- a `question`: it answers from the Brief, citing the line, or on its own judgement when the choice stays inside the slice and is cheap to undo; otherwise it passes it on.
- a `plan`: it approves a plan that fits the slice's contract, and passes on one that holds something the contract did not foresee.
  Before either, it sends the slice its corrections itself, twice at most: on a plan it approves, only those resting on the contract, the Brief or a written rule of the repository, or a detail inside the slice; on a plan that comes to you anyway, every correction it would otherwise have recommended.
  A plan passed on then lists the corrections the lead sent, says which were its own judgement, so that you can reverse one, and which are still not made.
  A choice the contract reserved to you, a change to a criterion, the scope or a recorded decision, and a plan whose whole approach it doubts come to you with nothing sent first.
- a `handback`: it checks each acceptance criterion against the pull request; it sends the work back to the slice's agent when one is unmet or unproved, and otherwise passes it on with what it checked.
  It checks by reading what the slice gives, never building or running the slice's work, and says so when it passes the work on.
  It also sends back work that does not follow a written rule of the repository; its other remarks stay in its recommendation.

An answer of the lead's shows as `Answered by lead default#8` in `sameboard task show` and `sameboard ask show`, and the slice's agent is told it is its lead's answer, not yours.
An ask passed on is in your queue from then, and you are notified then: `sameboard ask list`, `ask show` and `task show` print `Passed on by lead default#8, who recommends:` and its recommendation above the question.
You answer the slice directly, as any task (`sameboard task tell 9 …`), and the lead is told your answer the next time it is woken.

- You can always answer a slice yourself, even while its ask is with its lead: the lead's later answer is refused, and it is told yours.
- A lead that failed, is paused, hands back, or is closed, cannot answer: its slices' asks are in your queue at once.
- A lead whose run ends on a network error is started again by sameboard, up to 3 times, and keeps its slices' asks meanwhile; only when those fail too is it Failed.
- While a lead waits for you on a question or a plan of its own, its slices' asks stay with it, out of your queue, and it is told them when it next waits.
- A slice whose pull request you approved, and which waits to merge, is not its lead's: when the merge queue sends it to resolve a conflict and it hands back again, the lead is not woken and your approval stays.
- A message to a lead that waits (`sameboard task tell 8 …`) answers its `waiting` ask and resumes it.
- The lead never approves a pull request and never closes a slice.
- It releases the slices that depend on others itself, after the merge that unblocks them (below).

On the page (task 139):

- The board draws a slice whose ask is with its lead in a lane of its own, **With lead**, between Doing and Merging in In flight, shown only when it has a card; the card says `with its lead default#8`, a link to the lead.
  When the lead answers, the card goes back to Ready or Doing; when it passes the ask on, the card moves to Attention and the Attention count goes up, without a reload.
- A lead that waits for its slices is drawn in Doing, its card saying `leading: 2 of 5 slices done` (Dropped slices left out of the count).
- Every slice's card says `slice of default#8`, whatever its lane.
- On a slice's page, an answer of the lead's is headed `Answered by lead default#8`, with the lead's icon in its colour, never `You`.
- While a slice's ask is with its lead, its panel says `With its lead default#8, not with you`, and the message box's hint says `Answers the slice in its lead's place`.
- An ask passed on shows `Recommendation of lead default#8` and the recommendation above the question, in the panel, in the conversation and on the Attention screen.
- A lead's page lists its slices under **Slices**, each a row with its state's icon and name and the chips `with its lead`, `merging` or `held` when so; the section's count says `2/5` (`2 of 5 done` to a screen reader), and the list follows the slices as they move.
- A lead that waits for its slices shows as Doing on its page too, with a panel headed `Waits for its slices: nothing is asked of you`; its message box has no Approve, and its hint says `Resumes the lead with your message`.

## A lead follows its slices to the end

From your approval of the Brief to its hand-back, you answer what the lead passes on and approve pull requests; the lead does the rest.
Sameboard wakes the waiting lead when a slice is merged (closed Done by its pull request), fails, or is closed or dropped by you, as it does when a slice asks.
What happens while the lead is at work, paused or waiting on you is kept, and told at its next wait.

```
sameboard task show 8            # notes: Merge read: default#9 …; Contract of default#10 revised: …; Released default#10
sameboard task list              # default#10  ready  Second slice  (from default#8)
sameboard ask list               # default#8  handback  Built: … (once every slice is Done)
```

- After a merge, the lead brings its worktree to the tip of the default branch, reads what was merged, revises the contracts of the slices that depend on it (`edit_task`, possible because they have not started) and the Brief, with one note per contract revised.
- A revision that changes an acceptance criterion, the scope, a decision or the list of slices is asked of you as a plan on the lead's task, and nothing is released before your answer; a change of detail is a note.
- Then it makes Ready each slice whose dependencies are all Done, with one note per slice: a slice is never Ready before the lead's run, whatever its dependencies.
- A failed slice is reported to you by an ask on the lead's task, with what the lead read in its conversation; the lead does not retry it.
- A slice you drop makes the lead ask what to do with the slices that depend on it.
- A slice you close as Done is treated as a merge.
- The lead cannot wait again while a merge, a failure or a drop it was told of still needs it (a slice unblocked and not released, a slice still Failed, a slice depending on a dropped one) and it has not asked you since.
- If you edit or release a slice behind its back, the lead is told nothing: it reads each slice's state before revising or releasing it.
- If you close the lead, its open slices are untouched, and their asks come to you.
- Once every slice is Done, a lead in a worktree has a sub-agent run the Brief's "Reached when" on the merged default branch, and its hand-back quotes the output and the pictures with the commit, saying reached, not reached (with what failed and a recommendation, and no slice created to fix it) or not demonstrated (and why: a slice not Done, a directory with no repository, a refusal of the confinement, or a look only you can judge).
  Its check of each slice's plan and hand-back stays a reading.
- Once every slice is Done, the lead hands back with what was built, the Brief's "reached when", and each slice's criteria with their evidence; you close it.

## A lead's figures

`sameboard stats --lead <task-id>` shows, for a lead task and its slices over their whole life, whether the lead is getting slow, without reading the store by hand.
It takes no `--days` or `--project`, only reads, and works with the daemon stopped.

```
Lead default#1: lead the tags
2 slices, 6 asks.

With the lead (from a slice's ask to the lead's answer or its passing on)

                     Asks  Median      90th percentile  Longest  Total       Under a hold
2026-12-06           4     10 min      1 h              1 h      1 h 25 min  30 min
2026-12-07           2     3 min       4 min            4 min    6 min       0 s
All                  6     7 min 30 s  1 h              1 h      1 h 31 min  30 min
All, holds left out  6     7 min 30 s  30 min           30 min   1 h 1 min

With you (from the lead's passing an ask on to your answer)

Asks  Median  90th percentile  Longest  Total
2     25 min  30 min           30 min   50 min
Passed on: 3. Still open: 1.

Rounds per slice (asks, in brackets: sent back by the lead / corrected by you)

Slice      State      Plan     Hand-back  Questions  Cost
default#2  attention  2 (1/0)  2 (1/0)    0          ≈ $1.00  Slice A
default#3  ready      1 (0/1)  -          1          ≈ $0.50  Slice B

Cost (estimated, at API prices)

Who       Cost     Tokens
The lead  ≈ $3.00  2k out · 1.4k in · 30k cached
2 slices  ≈ $1.50  4k out · 2.8k in · 60k cached
The lead's share: 67%.
```

- **Slices:** the tasks the lead created, triage tasks left out.
- **With the lead:** for each ask of a slice the lead answered or passed on, from the ask to that answer or pass, per local day of the ask and in all.
  The 90th percentile is the nearest rank: of 10 asks, the 9th shortest.
  **Under a hold** is the part of those waits inside a hold that stops agents (a limit reached, or a level 2 or 3 threshold), until the hold ended or was lifted; a level 1 threshold holds only tasks never started, so it is not counted.
  An ask still with the lead, or one you or sameboard answered before the lead acted, is counted on a line of its own, not in the figures.
  An ask is still open only while its slice waits in Attention: one whose slice left it without an answer (approved and merged, closed or dropped) is counted as **Left without an answer, the slice closed**, not as open.
- **With you:** for each ask the lead passed on, from the pass to your answer; one still open, or answered by sameboard itself, is counted apart.
  So is one whose slice left Attention without your answer, such as a hand-back you approved with **Approve PR #n**, which sends no answer, then merged.
- **Rounds per slice:** a round is one ask of that kind.
  The lead sent a round back when its answer carried the verdict `sent_back`, which sameboard records with the answer.
  For an answer recorded before verdicts were kept, a round counts as sent back when the lead answered it and the slice asked again in that phase.
  You corrected a round when you answered it with anything but the Approve button's text.
- **Cost:** the lead's estimate and tokens beside its slices' together, as in the section "Usage".
- Where there is nothing to measure (no slice, no ask, nothing passed on, no usage), it says so in words instead of showing zeros.

## A lead's wake-up in a new session

A lead's session is resumed at each wake-up, and one that comes more than an hour after its last run pays for its whole conversation again.
The setting `lead.wake-up` (for you or a project, default `resume`) can start a new session instead: `sameboard config set lead.wake-up fresh-when-cold --project <name>`.

- A wake-up starts a new session when sameboard answers it itself (an event of a slice), the lead's last run ended more than 55 minutes before, it is not the lead's first wake-up after scoping, and its doc `Brief` has a section `In flight`.
- Any other wake-up resumes the lead's latest session: a warm one, the first after scoping, one whose Brief has no `In flight`, and every answer or message of yours.
- The new session is given a paragraph saying it is new and to read the doc `Brief`, `In flight` above all, then the events, then the lead's last answer to each task they name (its last answer, or its recommendation and your answer to it), each cut to 2000 characters, with its entry number to read on from with `task_read`.
- A line in the lead's conversation says the wake-up started a new session, and `task show` still heads the wake-up as sameboard's automatic answer.
- Such a wake-up is not told of `lead.conversation-limit` and is not renewed: the new session's size starts again.
- The session before it is no longer resumed; what it knew and did not write in the Brief is lost to the lead, though each slice's conversation still holds what was said there.
- Unset it at any time (`sameboard config unset lead.wake-up --project <name>`): the next wake-up resumes the latest session.

## A lead woken for its slices while it waits for you

A lead that waits for you on a question or a plan of its own holds its slices' asks: they are with it, not in your queue, and nothing wakes it until you answer.
The setting `lead.side-wake` (for you or a project, default `off`) wakes it for them meanwhile: `sameboard config set lead.side-wake on --project <name>`.

- When a slice asks, fails, or a merge, close or drop needs the lead, sameboard wakes the lead with those events and leaves the lead's own ask open.
- The lead answers each ask or passes it on to you, then ends its turn without asking; its task goes back to Attention on the same ask, and you are not notified again.
- The run always resumes the session that asked, whatever `lead.wake-up` says; it is told nothing of `lead.conversation-limit` and is not renewed.
- The lead's ask stays in `sameboard ask list`, on the page's Attention and on the phone while the lead runs.
- A message to the lead during that run is refused, and nothing is stored: `<project>#<n> is answering its slices: sameboard woke it while its ask <label> waits for you. Nothing was sent. Send it again in a moment.`
- An `ask` the lead calls during that run is refused, naming its open ask.
- `task show` heads what the lead was told as `Sameboard's automatic message:`, and a line in its conversation says it was woken: `Woken by sameboard for its slices (2 events); its ask <label> still waits for you`.
- A lead that waits for you on a hand-back is not woken: its slices' asks are already yours.
- If that run fails, the lead is Failed as any task, its ask still open but not in your queue; `sameboard task retry <n>` resumes the run, and the ask is listed again.
- A pause during that run stops it and puts the lead back in Attention on its ask: your next message answers the ask.
- A daemon stopped during that run resumes it when it starts again.
- Turn it off at any time (`sameboard config unset lead.side-wake --project <name>`): a run already started ends as above, and no other starts.
- Whenever the lead ends its turn with its own ask open and a slice's ask still with it (it has just asked you, or ended a side run without dealing with it), sameboard wakes it again at the next poll with every ask still with it, whether it was told of them before or not.
  The message says to answer or pass on each before it comes back, and names each ask it had already been told of as sent back: ``Ask 12-3 of <project>#12 (<name>), kind `plan`: sent back 1 of 2.``
  Its line says so: `Woken by sameboard for its slices (1 event, 1 ask sent back); its ask <label> still waits for you`.
- An ask the lead leaves after two send-backs in a row is passed on to you by sameboard: an ask is named in at most three wakes (when the lead is first told, then two send-backs), and the poll after the second passes it instead of waking the lead for it.
  The count is per ask and only goes up; an ask the lead answers or passes on meanwhile is no longer counted.
  It comes to your queue and is notified as `Passed on by sameboard: …`, with sameboard's reason in place of a lead's recommendation: `Passed on by sameboard, not by its lead: lead <project>#<n> was woken for this ask while it waited for your answer to its own ask <label>, sent back for it twice, and left it each time. Its lead has not judged it.`
  `ask show`, `task show`, the page and the phone show that reason, and the slice's conversation says `Ask <label> passed on to you by sameboard: its lead <project>#<n> left it after 2 send-backs`.
  The lead's own ask is left as it is, the lead's `answer_task` and `pass_to_developer` refuse the passed ask, and the lead is told of the pass at its next wake.
  `sameboard stats --lead <n>` counts such an ask on a line of its own, `Passed on by sameboard, its lead having left them after two send-backs (not counted above): 1.`, and leaves it out of the lead's passed asks and of those answered `Approved.` alone.
