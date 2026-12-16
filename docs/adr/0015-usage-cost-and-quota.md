# ADR 0015 Usage, cost and quota

Status: **accepted**, 16 Dec 2026 (Firas). Decided in task 119, in three rounds, and confirmed on 16 Dec 2026 ("Approved.").
Written from the docs `Brief` and `Facts` of that task; the options and what was rejected are kept below.

## Context

The problem:

- **attn records nothing of what a task consumes**, and knows the subscription's limits only as numbers on the Status screen.
  In 19 days this store spent about 1,114 USD at list price.
  The 5-hour limit was hit in 5 episodes, and each time the running tasks failed one by one (13 runs, up to 5 at once), each to be retried by hand.
- **Who has it.**
  A developer on a Claude subscription (Pro, Max) running several agents, who pays no per-token price but shares a 5-hour and a weekly limit with their own interactive use.
  An API-key user gets the same record, with dollars that are real.
- **What will be different.**
  Each run's tokens and cost are recorded, and each task, project and day shows what it consumed.
  When the limit is near or reached, the daemon holds instead of failing: it says why once, with the reset time, and goes on by itself after the reset.
- **Reached when:** the developer has run a few tasks on their subscription and read on each task's page and in `task show` what it consumed, and read a total per project and per day in `attn stats`.
  Then, with the 5-hour limit reached, the daemon fails no task, says once that it holds until the reset time, and resumes the held tasks by itself after it.

### What exists today

Read on 16 Dec 2026 from Claude Code 2.1.332, the 241 task logs of the live store (28 Nov to 16 Dec 2026, read only), the session files and Claude Code's docs of that day.

- **No record of a run.**
  There is no `runs` table.
  A task row holds `session_id` and `started_at`, and a resumed run keeps its session.
- **One reader of Claude Code's output.**
  `src/daemon/channel.ts` keeps from the result line only the error text (and `num_turns`, to skip the no-turn line).
  `test/fixtures/fake-agent.mjs` emits a result line with no usage.
- **The logs keep everything.**
  Every run's raw output is appended to `logs/task-<id>.log`, never rotated or deleted.
  `task watch` already prints `duration_ms` and `total_cost_usd` from it.
- **The limits are known as numbers.**
  `rate_limit_event` lines go into the table `claude_usage` (one row per limit: `used`, `resets_at`, `status`, `seen_at`), shown by `attn usage` and the Status screen.
  The decision of 13 Dec 2026 says: no call to Anthropic, no reading of the login, numbers as fresh as the last agent message.
  `claudeUsage` already shows a limit whose reset time has passed as used 0.
- **Nothing recognises a limit.**
  A run at the limit fails like any error (`Failed: You've hit your 5-hour limit · resets 4:40am …`), one task at a time, each with a failure notification.
- **Retries are the developer's.**
  ARCHITECTURE.md says "no automatic retries", reversed only for `exited without asking` (decision of 2 Dec 2026).
  Pause is per task, the developer's, Attention with no question (decision of 1 Dec 2026).
- **The pick.**
  `claimNextReadyTask` has three passes: answered asks, retried or interrupted tasks, tasks never started.
  The poll loop fills it under `agents.max`, read live.
  Tasks held for their dependencies show "Held: waiting for …" in `task show`, on the card and on the task page.
- **Schema and notifications.**
  There are 44 steps in `MIGRATIONS`; a step needs a `BEFORE_…` link in `test/asks.ts`.
  The notification events are `ask`, `failure` and `dismissal`, all per task.
- **Nothing shows usage.**
  `attn stats` shows times and asks; `task show`, the card and the task page show no usage of a task.
- **ADR 0013** lists "a run time limit, quotas and cost" as out, deferred to this task, and `docs/roadmap/deferred-slices.md` lists "Cost" and "Pause on rate limit or expired login" as not built.

### What a run reports

Measured on the store and checked against Claude Code's documentation.

- **The result line** carries `total_cost_usd`, `modelUsage` (per model: input, output, cache-read and cache-creation tokens, `costUSD`, `contextWindow`), `usage`, `num_turns`, `duration_ms`, `session_id`, `api_error_status`, `api_error`, `terminal_reason` and `model_usage_since_last_result`.
  It has no timestamp.
- **`total_cost_usd` and `modelUsage` are cumulative for the whole session, across resumes**, per model, sub-agents and background Haiku calls included (since Claude Code 2.1.277).
  Claude Code's documentation says: "Read the latest result for the session total; summing results double-counts."
- **`usage`, `num_turns` and `duration_ms` are for that turn only**, and `usage` is for the main model only.
- **The right sum** is per session, the last `modelUsage`; a turn's share is its growth since the previous result of the session.
  A task's total is the sum over its sessions (a `retry --fresh` starts a second one).
- **`model_usage_since_last_result` runs 1.8% under**, because the spend between result lines is missed.
- **Assistant lines must not be summed.**
  A message id repeats once per content block and its `output_tokens` is not final (2,953 against 124,698 on one task).
- **The spend of a process killed before its next result line** is not in the stream; it appears in the next result of the session if the session is resumed.
- **The cost is an estimate.**
  `total_cost_usd` is computed in the client at list price from a table bundled in Claude Code, and on a subscription it "isn't your bill".
  It matches the public price list exactly.
- **The init line** carries `model` and `apiKeySource` (`none` means a subscription login, a bearer token or a cloud provider).
  No field names the plan.
- **Claude Code has `--max-budget-usd`** (print mode, checked against the estimate, ends `error_max_budget_usd`).

### What is known of the quota

- **`rate_limit_event`** comes about 4 times per turn, when a value changes.
  Its windows are `five_hour`, `seven_day` and `seven_day_overage_included` (shown as the Fable weekly limit), each with `utilization` (0 to 1, whole points), `resetsAt` (epoch seconds) and `status` (`allowed`, `allowed_warning` from 0.75 or 0.9, `rejected`).
  The binary's schema also names `seven_day_opus`, `seven_day_sonnet` and `overage`.
- **Numbers are as fresh as the last agent message.**
  With no agent running, attn sees nothing of the developer's interactive use.
  No CLI flag or file gives the quota; `/usage` sent as a prompt needs a scope not checked on 2.1.332.
- **How a run ends at the limit.**
  A `rate_limit_event` `rejected`, then a synthetic assistant line (`error: "rate_limit"`, `api_error: "usage_limit_reached"`, `api_error_status: 429`, `api_error_params.rate_limit_info` with `resetsAt` and `rateLimitType`), then a result line `subtype: "success"`, `is_error: true`, `api_error_status: 429`, `api_error: "usage_limit_reached"`, `terminal_reason: "api_error"`.
  The session is whole and resumable.
- **Seen:** 5 episodes of the 5-hour limit in 19 days (6, 8, 9, 10 and 15 Dec), 13 runs failed, up to 5 tasks at once.
  The weekly limit was never rejected (peak 0.64); the Fable weekly reached 0.99.
- **Headless Claude Code does not wait at the limit** unless `CLAUDE_CODE_RETRY_WATCHDOG=1`, and its structured wait needs 2.1.348, newer than the installed 2.1.332.
- **With usage credits on**, requests go on at API rates (`isUsingOverage`); never seen here.
- **API-key users** are billed per token and have per-minute limits (429, retried by Claude Code), no windows.
  Whether they get `rate_limit_event` is not documented.
- **Plans.**
  Pro and Max have a 5-hour and a weekly limit, Max a separate weekly Fable limit, Ultra no 5-hour limit.
  No absolute numbers are published.

### What was measured on this store

1,114 USD at list price over 19 days, 240 tasks, 819 turns.

| type | tasks | sum USD | cost median / p90 / max | processes median / max |
|---|---|---|---|---|
| builder | 164 | 528 | 1.96 / 7.88 / 23.43 | 2 / 8 |
| fixer | 41 | 42 | 0.80 / 1.61 / 9.44 | 1 / 3 |
| investigator | 21 | 98 | 1.41 / 9.36 / 37.98 | 2 / 16 |
| designer | 5 | 165 | 29.04 / 77.13 / 77.13 | 18 / 27 |
| lead | 9 | 281 | 26.42 / 37.56 / 122.04 | 17 / 76 |

- **By model:** Fable 5.2 55%, Opus 5.5 40%, Sonnet 5.5 5%, Haiku 0.2%.
- **By component:** cache write 56% (almost all 1-hour), cache read 25.5%, output 18.5%, plain input 0.1%.
  A resume after a long idle rewrites the whole context: one turn of 282 output tokens cost 3.78 USD.
- **Per day:** 6 to 131 USD, median about 54.
- **The window in dollars.**
  A full 5-hour window is about 55 USD at list price (0.55 USD per point, ±30%, 32 windows), filled in as little as 1.2 hours.
  A full week is about 700 USD (3 weeks only).
  Both are lower bounds, since use outside attn is not in the logs.
- **Tokens alone mislead.**
  Cache reads are 95% of the tokens and a quarter of the cost.
  The list-price dollar is the one unit that tracks the quota, to ±30% per point.

## Decisions

### 1. The record: a table `runs`, one row per turn and per model

**Chosen:** a table `runs`, one row per turn (result line) and per model, added by schema step 45.

**Why:** per task, per day, per model and per type are then all sums in SQL.

### 2. What is shown: the estimated cost at list price, with the tokens beside it

**Chosen:** the estimated cost at list price, marked as an estimate, with the tokens beside it, the same for a subscriber and an API-key user.

**Why:** the list-price dollar is the one unit that tracks the quota, and one unit serves everyone.

### 3. Where: the task page, `task show`, and `attn stats`

**Chosen:** the task page, `task show`, and `attn stats` with totals per project, per day and per model; the day's total on the Status screen.
The card stays as it is.

**Rejected:** the estimate on each card (one more changing figure on the board); the task page and `task show` only (no totals).

### 4. Past tasks are filled once from the logs, by hand

**Chosen:** a command run by hand, `attn usage --from-logs`, reads the logs already in the store through channel.ts's reader and fills `runs`.

**Why:** 240 past tasks then show their usage from the first day.

### 5. A run that ends on the limit is held and resumed by itself

**Chosen:** a run that ends on `usage_limit_reached` does not fail its task: the task goes back to Ready, with one line in its conversation.
The daemon starts nothing until the reset time the rejection gives, says it once (the page, `attn status`, one notification for all), then resumes the held tasks on their sessions.
Only starts are held, no task state is added, and the developer can lift a hold by hand (`attn usage --lift`, and a button on the Status screen).
The hold is kept in a table `holds`, one row per hold (the limit, since when, until when, when it was told, when lifted), by the schema step after step 45.
It is told by a new notification event `hold`, on by default: one when a hold begins, none when it ends.

**Why:** the session is whole, and the 13 retries of 19 days were the developer's for something attn can do itself.
This reverses "no automatic retries" for this one reason, as was done for `exited without asking`.
A table keeps the history, and the threshold holds of decision 6 are rows of it too.

### 6. Before the limit: a threshold on the 5-hour window

**Chosen:** a setting, `usage.hold-at`, the share of the 5-hour window (default 90%) from which no task never started is started until the window's reset.
Tasks already begun still resume (answers, retries, interrupted) until the limit itself.

**Why:** it leaves headroom for the developer's own use without freezing work in hand.
The headroom is not guaranteed: agents at work carry on.

### 7. The weekly limits have a threshold of their own

**Chosen:** a second setting, `usage.hold-at-weekly`, for the weekly and Fable weekly windows, default 100% (no hold before the limit).
A rejection still holds until its reset time.

**Why:** a hold on a weekly window can last days, so it is the developer's to turn on.

### 8. The number of agents does not adapt

**Chosen:** `agents.max` stays the only limit on how many agents run.

**Rejected:** a lower limit above a share (two settings and a rule to explain); pacing by itself (unpredictable, on ±30% data).

### 9. No cap on a task

**Chosen:** the usage is shown, and the developer watches it.

**Rejected:** a cap checked when a turn ends; a hard cap through `--max-budget-usd` (cuts work in hand).

### 10. No cap on a day, for now

**Chosen:** the thresholds of decisions 6 and 7 hold starts on the real limits, and the day's total is shown.

**Rejected:** a cap on the day's estimated total.

### 11. Cost and the model: shown, and the choice stays the developer's

**Chosen:** the cost is shown, and the choice of model stays the developer's.
`attn stats` gives the estimated cost per type and per model (median and total).
No text that agents read changes.

**Rejected:** telling agents the cost in `create_task`'s description (every agent reads it, the figures age); nothing per type or model.

## Minor decisions

Settled by the lead of task 119 inside the decisions above.

- **m1. A row of `runs` holds:** the task, the session, the time the turn ended, the model, input tokens, output tokens, cache-read tokens, cache-write tokens (5-minute and 1-hour together) and the estimated cost.
  The turn's `num_turns` and `duration_ms` are on one row of the turn only (null on the others), so that sums stay right.
- **m2. A turn's share per model** is the session's cumulative `modelUsage` less the sum of the rows already recorded for that session and model.
  No state is kept in the daemon's memory, it is right across restarts, and recording the same line twice adds nothing.
  A share that would be negative or zero writes no row.
- **m3. The time of a row** is the moment the daemon reads the result line.
  For a past log it is the last timestamp read before the line in the log, else the log file's time.
- **m4. One wording everywhere**, built in one place of the core: `≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached`.
  "in" is input plus cache write and "cached" is cache read; a task with no row shows nothing.
- **m5. Days are the machine's local days.**
  `attn stats` shows the last 14 days, with no new option.
- **m6. A rejection whose reset time cannot be read** holds until the latest reset time `claude_usage` gives for a rejected limit, else for one hour.
- **m7. Lifting a hold by hand** ends the hold of the current window, threshold included, until that window's reset; a new rejection holds again.
- **m8. Time held on the limit changes nothing in `flowStats`:** a held task is Ready, counted as a Ready task is today.
- **m9. The filling of past tasks takes only sessions with no row yet**, so it can be run again and beside a daemon.

## Names agreed

- **`attn usage --from-logs`** fills `runs` from the logs (decision 4); `attn usage` alone keeps printing the limits.
- **`attn usage --lift`** lifts the hold by hand (decision 5, m7); `attn usage` shows the hold with the limits.
- **The tables `runs`** (decision 1) **and `holds`** (decision 5).
- **The event `hold`** in `notify.events` (decision 5).
- **The settings `usage.hold-at`** (default 90) **and `usage.hold-at-weekly`** (default 100), numbers from 1 to 100, at the user level only (the quota is the account's), under a new group "Claude usage" on the Settings screen.

## Rejected

- **One row per process, with the per-model part as JSON; totals on the task row** (decision 1).
  The first gives no sum per model in SQL, and a run across midnight lands on one day; the second keeps no history per day or model.
- **Tokens only for a subscriber** (decision 2).
  Cache reads are 95% of the tokens and mislead, and `apiKeySource: none` does not tell a subscriber surely.
- **A share of the 5-hour window as the shown figure** (decision 2).
  It is good to ±30%, wrong with use outside attn, and a formula for attn to own.
- **The estimate on each card; the task page and `task show` only** (decision 3).
  The first is one more changing figure on the board; the second gives no totals.
- **Recording from now on only** (decision 4).
- **Failing the run and holding the rest** (decision 5), which leaves the retries to the developer.
  **Letting Claude Code wait inside the run** (decision 5): the task says Doing while nothing works, the agent keeps its place, and it needs a newer Claude Code.
- **Columns on `claude_usage`, or the daemon's memory, for the hold; a command of its own, or the button only, to lift it; a second notification event at its end, or the `failure` event, to tell it** (decision 5).
- **Holding every start at the threshold** (decision 6): an answer would wait up to 5 hours with 10% left.
  **No threshold** (decision 6).
- **The same threshold for all windows; no threshold at all for the weekly ones** (decision 7).
  **`quota.…` names and the group "Agents"** for the settings.
- **A lower `agents.max` above a share of the window; pacing by itself** (decision 8).
  The first is two settings and a rule to explain; the second is unpredictable on ±30% data.
- **A cap on a task checked when a turn ends; a hard cap through `--max-budget-usd`** (decision 9).
  The second cuts work in hand.
- **A cap on the day's estimated total** (decision 10).
- **Telling agents the cost in `create_task`'s description; nothing per type or model** (decision 11).
  Every agent would read the first and the figures age.
- **`attn stats --from-logs`, or a command of its own,** for the filling of past tasks (decision 4).
- **Summing `model_usage_since_last_result`**, which runs 1.8% under, and keeping `total_cost_usd` as a column, which is the sum of `costUSD` (m2).

## Consequences

- **"No automatic retries" has a second exception:** a run that ends on the subscription's limit is resumed by the daemon after the reset.
  Every other failure still fails at once.
  No count limits the resumes, since each follows a reset.
- **Only starts are held.**
  Agents at work are not stopped, and each that ends on the limit is held the same way.
  A pause requested by the developer wins over the hold.
- **The pick's order is unchanged** (the three passes, priority inside each), and so is what `agents.max` means; lowering it stops no running agent.
- **`src/daemon/channel.ts` stays the only reader** of Claude Code's output, and the fake agent speaks the same lines.
  The real lines of a rejection are kept as test fixtures, since the limit cannot be provoked on demand.
- **The numbers stay stale between agent messages.**
  The thresholds are best effort, and a hold rests on its own reset time, not on `claude_usage`.
- **The cost shown is an estimate**, and on a subscription it is notional.
  It is Claude Code's, never a price table of attn's own.
- **ARCHITECTURE.md** gains what the daemon now owns (the hold) and the amended retry rule, in the slices that build them.

## Unknowns and assumptions

1. **How a run ends on an expired login and on overload (529)** is not seen in any log.
   It is out of scope and blocks nothing; the expired login is filed as a triage task.
2. **A weekly or Fable weekly rejection was never seen.**
   Assumed: the same shape as the 5-hour one, with its own `rateLimitType` and `resetsAt`.
3. **Under a Fable weekly rejection, runs on other models may still be allowed.**
   Assumed for now: every start is held, and the developer lifts the hold by hand.
   To revisit when seen.
4. **Whether an API-key user's runs emit `rate_limit_event`** is not documented.
   Assumed: none, so no hold ever applies to them; the record does not depend on it.
5. **Use of the quota outside attn is invisible** while no agent runs.
   Accepted: the thresholds are best effort.
6. **The limit cannot be provoked on demand**, so `npm run check:claude` cannot check the hold's facts on the real `claude`.
   The hold rests on the real lines kept as fixtures.
7. **The doc `Findings` of task 116** could not be read (another project); what task 119 quotes from it is taken as given.

## Out, and staying out

- **Any call to Anthropic, reading of the login, or sending `/usage` to an agent** to learn the quota: the numbers stay those of `rate_limit_event` (decision of 13 Dec 2026).
- **Expired login and overload (529):** no run in the logs shows how they end, so nothing can be built to a fact.
- **A price table of attn's own, or billing-exact figures.**
- **Charts, forecasts of when the window will fill, exports.**
- **Changing a task's model by itself when the quota is low.**
- **Stopping or interrupting an agent that is working** because a threshold is passed.
- **A run time limit** (its own roadmap line), **OpenTelemetry, accounts of several users.**
- **A cap on a task or on a day** (decisions 9 and 10), **usage on the card** (decision 3), **any change to what agents read about models** (decision 11), **a number of agents that adapts** (decision 8).

## Slices

Built by the slices of task 119, each its own pull request:

1. Record each turn's usage in `runs`, shown by `task show` (decisions 1, 2; m1, m2, m3, m4).
2. Usage on the task page (decisions 2, 3).
3. Usage totals in `attn stats` and on the Status screen (decisions 3, 11; m5).
4. Fill `runs` for past tasks from the logs (decision 4; m3, m9).
5. Hold and resume by itself at the subscription's limit (decision 5; m6, m7, m8).
6. Thresholds that hold new tasks before the limit (decisions 6, 7; m7).
7. This ADR.
