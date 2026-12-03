# ADR 0001 Stack

Formerly the note "Stack decision" in NoteCove.

Decided by Firas on 25 Nov 2026. Sized to `product/Walking skeleton` and nothing beyond it. This is the first entry for the Decisions list in the repository's ARCHITECTURE.md.

## The stack

| Need | Choice | Why |
| --- | --- | --- |
| Language | TypeScript on Node (current LTS) | One language for the CLI, the daemon and later the GUI; agents write it reliably; the MCP SDK is first-class in it |
| Store | SQLite through Node's built-in `node:sqlite`, plain SQL | Two tables need no ORM and no database server |
| Agent tool | MCP over HTTP, served by the daemon, with the official MCP SDK | Claude Code connects to it headless; a token per run identifies which task is calling |
| Launching the agent | `claude -p` with `--session-id` for the first turn, `--resume` after | The session survives restarts and long gaps |
| CLI | Node's built-in argument parser | Four commands need no framework |
| Tests | vitest | Fast, nearly no configuration |
| Layout | One package, npm, no monorepo | Split when the GUI arrives |

Dependencies beyond Node: the MCP SDK and vitest.

## The one structural rule

One core module owns the database and holds the operations: create a task, ask, answer, close, mark failed. The CLI and the daemon's MCP endpoint both call it; nothing else touches the tables. In the skeleton the CLI opens the SQLite file through the core, so there is no HTTP API yet. An API is added by the GUI slice.

## Evidence carried over from attendq

These were verified there and are reused, not re-decided:

- `node:sqlite` works without a flag on Node 24 and 26.
- HTTP MCP works with headless Claude Code, with a bearer token in the config passed by `--mcp-config`.
- `--resume` restores a session after restarts, long idle periods and a killed process.
- When launching `claude -p`: close stdin; never run two processes on one session; use `--output-format stream-json --verbose` if the output is to be read; flags that take lists (`--allowedTools`, `--mcp-config`) swallow a prompt placed after them.

## Alternative considered

Python (built-in `sqlite3` and `argparse`, the Python MCP SDK). Equally capable for the skeleton. Not chosen because the GUI would bring a second language.

## Not decided here

The GUI framework, an HTTP API, how the package is distributed. Each is decided by the slice that needs it.
