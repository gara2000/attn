# Usage and where the time went

## Where the time went

`sameboard stats` shows where the time of the tasks you closed went, so you can see how much of it was spent waiting on you.
It only reads, and works with the daemon stopped.

```
sameboard stats                     # tasks closed as done in the last 7 days, every project
sameboard stats --days 30           # another period
sameboard stats --project demo      # one project
sameboard stats --lead 270          # a lead and its slices (see "A lead's figures" below)
```

```
Done in the last 7 days, all projects: 2 tasks (1 dropped task not counted)

Task       Lead        Not started  Agent        Waiting on you  Asks
demo#2     1 d         0 s          22 h         2 h             1     second task
default#1  1 h 40 min  20 min       30 min       50 min          2     first task
Total      1 d 1 h     20 min       22 h 30 min  2 h 50 min      3
Share                  1%           88%          11%

Waiting on you, by ask  Asks  Total   Share  Median
plan approval           1     30 min  2%     30 min
hand-back               1     20 min  1%     20 min
before kinds            1     2 h     8%     2 h

Median wait per ask: 30 min. Asks per task: 1.5. Answered by sameboard, not counted: 1.
Agent time includes queueing between runs and waiting for CI.
Waiting on you includes time paused and time Failed before a retry.
```

- **Which tasks:** those closed as Done in the period, by the time they were closed.
  Dropped tasks are not counted; the first line says how many there were.
- **Lead:** from the task's creation to its close.
  The next three columns add up to it.
- **Not started:** from creation to the agent's first start: time in the Backlog and in the queue.
  A task started before this was recorded counts as started when it was created.
- **Waiting on you:** for each ask, from the question to your answer, or to the task's close when you never answered it (a hand-back you accepted by merging).
  The time a hand-back spends approved, waiting to merge, is not counted: from your approval to its withdrawal or dismissal, or to the task's close.
  It includes the time a task stood paused, from your pause to the message that resumes it, or to the close; time paused while every pull request is approved is not counted.
  It includes the time a task stood Failed, from its failure to your retry, or to the close.
  Sameboard writes a line in the task's conversation when a task fails (`Failed: <reason>`) and when you retry it (`Retried by you`): a failure from before these lines is not seen, and its time stays in the agent's.
  A moment that is in two of these waits is counted once.
- **Agent:** the rest.
  It includes the queue between runs and the agent waiting for CI.
  It includes the time a task spent approved, waiting to merge.
- **Share:** each part in percent of the total lead time; the shares in the second table are of the same total.
- **By ask:** the waiting by the kind the agent gave the ask.
  "before kinds" are asks made before asks had a kind.
- **Answered by sameboard:** an ask sameboard answered itself (CI failed, a resolution of conflicts) was not waiting on you: it is in no count, and its time is in the agent's.
- **Answered by a lead:** an ask a slice's lead answered was not waiting on you either: it is in no count, its time is in the agent's, and the line says how many there were.
  An ask the lead passed on waits on you from the moment it was passed, and a lead's own `waiting` asks are in no count.

Below it, the section "Your tasks" is about the tasks of the type `human`, the ones you work yourself, which the table above leaves out.
It lists each one closed as Done in the same period, with three times and their sums:
- **Total:** from the task's creation to Done.
- **Not started:** from its creation to the first time you started it (`task start`); all of its time when you closed it without starting it.
- **In Doing:** the sum of its times in Doing, each from a start to the put back to Ready or to the close, so a task started, put back and started again adds both.
  A put back to the Backlog (`task backlog`) ends a time in Doing too, and the time it then spends in the Backlog is not counted as Doing.
  The times are read from the lines sameboard writes at each move (`Started by you`, `Put back to Ready by you`, `Closed as Done by you`), and a reopened task by its last close.
  `Put back to Backlog by you` is read as `Put back to Ready by you` is.

With no such task the section says so in a line.
A Dropped human task is not counted, and a human task has no cost: the usage tables never list it.
`--project` and `--days` apply to both.

## Your Claude usage

`sameboard usage` shows how much of each limit of your Claude subscription is used, so you can see how far your agents can still go.
It only reads, and works with the daemon stopped.

```sh
sameboard usage
```

```
Your Claude usage, as your agents last reported it:

Limit         Used  Resets        Last seen
5-hour        36%   in 2 h 5 min  3 min ago
Weekly        8%    in 4 d 3 h    3 min ago
Fable weekly  7%    in 4 d 3 h    1 h 12 min ago

sameboard reads these from its agents' output: they move only while an agent works.
```

- **Where the numbers come from:** Claude Code reports them in each agent's output, several times in a run, and the daemon keeps the last ones.
  Sameboard asks Anthropic nothing and reads no login.
- **How fresh they are:** as fresh as the last agent message, which `Last seen` says.
  What you use outside sameboard counts, as the limits are your account's, and is seen at the next agent message.
- **Fable weekly:** reported by runs on Fable alone, so it is as old as the last of them.
  Claude Code calls it `seven_day_overage_included` and documents none of these names: sameboard reads it as Fable's weekly limit because only Fable runs give it.
- **`reset since last seen`:** the limit's reset time has passed, so it shows 0% until an agent reports it again.
- **`not seen yet`:** no agent has reported that limit.
- A limit sameboard has no name for is shown under Claude Code's own name for it.
- **Past tasks:** `sameboard usage --from-logs` gives tasks run before sameboard recorded usage theirs, from the logs it keeps (`logs/task-<id>.log`).
  Run it by hand, with the daemon running or stopped: it takes only the sessions with no usage recorded yet, so a second run adds nothing, and it changes no log.
  It prints the tasks filled, the sessions and rows recorded, and the logs and lines it passed over.
  A task started before the upgrade and resumed after it has rows from the live recording, so its session is left alone and its earlier turns are not filled: run the command once, right after the upgrade, before held or waiting tasks resume.
  A result line with no `modelUsage` records nothing.

The Status screen of the page shows the same, with a bar per limit, and follows without a reload.

## When a limit is reached

When an agent's run reaches a limit of your Claude subscription, sameboard fails no task: it holds every start until the limit resets, and then carries on by itself.

- The task whose run reached it goes back to Ready on its session, with a line in its conversation: `Held: 5-hour limit reached, resumes after 06:00`.
- Until that time the daemon starts and resumes nothing, whatever `agents.max` says; agents already at work go on, and each that reaches the limit is held the same way.
- You are told once per hold: one notification (the event `hold`), a line in `sameboard status` and `sameboard usage`, at the top of the board and on the Status screen; `sameboard task show` and the task's page say `Held: 5-hour limit reached, resumes after 06:00` for each Ready task.
- After the reset time the held tasks resume by themselves, in the usual order, each on its session with a prompt saying it was held; one that reaches the limit again is held again.
- `sameboard usage --lift`, or the Lift the hold button on the Status screen, ends the hold at once: the daemon starts tasks at its next poll, and a run that reaches the limit again holds again.
- The reset time is the one Claude Code gives; when it gives none, sameboard holds until the latest reset of a rejected limit it knows (`sameboard usage`), else for an hour.
- The hold is kept in the store, so it survives a restart of the daemon.
- A pause you asked for still wins: that task is paused, and the hold stops the others.
- Every other failure still fails its task at once.
  An expired login is not recognised yet, and fails as before.

## Before the limit

To keep part of a window for your own use, sameboard can stop starting new tasks before the limit is reached.

- `sameboard config set usage.hold-at 80 --level 1` holds new tasks while the 5-hour window is at 80% or more (default 90); `usage.hold-at-weekly` does the same for the weekly windows, weekly and Fable weekly (default 100).
- A threshold of 100 never holds: only the limit itself does, as above.
- While a window is at or over its threshold and its reset time is ahead, the daemon starts no task never started; answers, retried and interrupted tasks start as before, and agents at work go on, so the headroom is not guaranteed.
- You are told once per window held, as for the limit: one notification (the event `hold`), a line in `sameboard status` and `sameboard usage`, at the top of the board and on the Status screen.
- `sameboard task show` and the task's page say `Held: 5-hour at 92%, starts after 14:00` for a Ready task never started, with the window's share as last reported.
- The hold ends by itself at the window's reset time; `sameboard usage --lift`, or the Lift the hold button, ends it until that reset, and the window is not held again before it.
- The settings are read at each poll: raising one over the window's share ends the hold, with no restart.
- The share is the one your agents last reported: with no agent running it does not move, and your own use of Claude outside sameboard is not seen until an agent reports again.
- A limit reached while a window is held still holds every start, as above.
- Each window's setting holds three levels, each a share of its own, set independently: level 1, new tasks (as above), level 2, turns, and level 3, stop.
  `sameboard config set usage.hold-at 80,90,95` sets all three: from 80% new tasks wait, from 90% nothing starts or resumes, from 95% agents at work are stopped too.
  `sameboard config set usage.hold-at 92 --level 2` changes one alone; `sameboard config get usage.hold-at` says `80 / 92 / 95 (user)`, and the Settings screen has one field per level.
  Levels 2 and 3 default to 100, which never holds; the strongest level reached acts, so the three numbers need no order.
- Level 2 (`sameboard config set usage.hold-at 90 --level 2`) holds every start: answers, retried and interrupted tasks wait too, as at the limit.
  Agents at work are not stopped: each finishes its turn; one that asks waits for your answer, which is handed over after the hold, and one that stops without asking goes back to Ready and is resumed after the hold.
  It is said `Held: 5-hour at 92%, resumes after 14:00`.
- Level 3 (`sameboard config set usage.hold-at 95 --level 3`) does the same and stops every agent at work at once, as a pause does: its task goes back to Ready on its session with the line `Held: stopped at 96% of the 5-hour window, resumes after 14:00`, and after the reset it resumes by itself, told why.
  An agent that already asked is left as it is.
  It is said `Held: 5-hour at 96%, stopped until 14:00`.
- Levels 2 and 3 are said in `sameboard status`, `sameboard usage`, `sameboard task show`, the board and the Status screen, told once by the event `hold`, read at each poll, ended by the window's reset, and lifted like the others.

## What a task consumed

`sameboard task show <task-id>` says what the task's agent consumed, summed over every turn of every run, a `retry --fresh` included:

```
Usage: ≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached
```

- **The dollars:** Claude Code's own estimate at list price, not a bill; on a subscription it is notional, but it is the one unit that follows your limits.
- **out:** the tokens the model wrote.
- **in:** the tokens it read fresh, cache writes included.
- **cached:** the tokens it read from the cache.
- The daemon records each turn as it ends, from Claude Code's result line; a task with nothing recorded shows no such line.
- The task's page shows the same line as "Usage" among its details, bringing it up to date as it does for other changes.
- When more than one model ran, a list under it gives each model's estimate.
- The cards of the board show no usage.

## What your tasks consumed in total

`sameboard stats` ends with a section "Usage", whatever period or project it was given: the total of what the agents consumed, then the same per project, per day, per model and per type.
It has no option of its own: `--project` limits it to that project's tasks, and `--days` does not change it.

```
Usage (estimated cost, at API prices)

Total: ≈ $10.00 · 152k out · 804k in · 44M cached
```

- **Every figure is an estimate** (`≈ $`) at API prices, as in `task show`; the tokens stand beside the totals, per project and per day.
- **Per day:** the machine's local days, the last 14, those with something recorded.
- **Per type:** the number of tasks with something recorded, the median and the total of a task's estimate, so you can see what a kind of task costs.
  sameboard changes nothing by it: the model of a task stays your choice.
- **Nothing recorded yet:** the section says so.
- The Status screen of the page shows today's total beside your Claude limits.

