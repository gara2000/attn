# Skeleton roadmap

The five slices that build `product/Walking skeleton`, on the stack in `adr/0001 Stack`. One slice is one task and one pull request. A slice is created as a task only when the one before it is merged, so each can use what the previous one actually built.

Every slice task carries a **Test it yourself** section: how to go to the task's worktree and check by hand that the slice does what it claims, before merging.

| # | Slice | What it adds | How it is demonstrated |
| --- | --- | --- | --- |
| 1 | Create and list | The package, the core module, the SQLite file with the `tasks` table, `switch create`, `switch tasks` | Create two tasks, list them, both Ready |
| 2 | The daemon runs an agent | `switch daemon`: a polling loop that takes a Ready task to Doing and runs `claude -p` on it; a process that exits with the task still Doing makes it Failed | Start the daemon, create a task, watch it go Ready → Doing → Failed in `switch tasks` (Failed is the expected end here: the agent cannot ask yet) |
| 3 | The agent asks | The `ask` tool over MCP on the daemon, the `asks` table, the Attention state, `switch asks` | Create a task that needs a question answered; it lands in Attention and `switch asks` shows the question |
| 4 | You answer, the agent resumes | `switch answer`; the daemon resumes the same session with the answer | Answer the ask; the task returns to Doing and the agent carries on with what you said, then asks again |
| 5 | You close | `switch close` (Done) and `switch close --drop` (Dropped); `switch tasks` shows open tasks, `--all` shows everything | Close a task in Attention; it leaves the list and its ask leaves `switch asks`; the daemon leaves it alone |

## After slice 5

The loop runs end to end from the command line. Use it on a real task before adding anything. What comes next is chosen from what that use shows, one slice at a time.

## Status

All five slices are merged (25 Nov 2026). What came after is in `roadmap/Path to self-hosting`.
