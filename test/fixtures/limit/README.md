# The end of a run on the Claude subscription's limit

`five-hour.jsonl` holds the last three lines of a real run of Claude Code 2.1.332 that hit the 5-hour limit
(lines 324 to 326 of the log of cost-tracking#272, 2026-12-16 01:45 UTC, quoted by its lead, task 119).
The limit cannot be provoked on demand, so these lines are what the channel's reading of it rests on.

Lines 1 and 2 are whole.
In line 3, four large values were cut and one put back:
`permission_denials`, `subagent_stats` and `model_usage_since_last_result` hold the string `"<cut>"`,
`usage.iterations` was removed,
and `modelUsage` was replaced by a small entry of the real shape (one model, its figures made up),
so that the reading of the usage (task 272) has something to read on the same line.
Everything else is as written, key order included.
