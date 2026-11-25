# Switch

Switch is a task workspace for a developer who runs several Claude Code sessions in parallel. Agents pick up tasks on their own, and every point where an agent needs a human decision arrives in one attention queue. Instead of checking sessions one by one, the developer returns to a task only when it is their turn.

**Status:** Tasks can be created and listed from the command line, and `switch daemon` runs Claude Code on Ready tasks, one at a time. When the agent needs you, or believes the work is done, it asks: the task moves to Attention and `switch asks` shows the question. `switch answer` gives the agent your answer: the daemon resumes the same session with it, and the agent carries on until it asks again. Closing a task is not built yet, so a task always ends up back in Attention; an agent that stops without asking ends Failed (`exited without asking`). See [ARCHITECTURE.md](ARCHITECTURE.md) for the plan.

## Run it

Needs Node 24 or newer.

```bash
npm install
npm run build
export SWITCH_HOME=$(mktemp -d)        # optional: keep data out of ~/.switch
node dist/cli.js create "fix the login bug"
node dist/cli.js tasks
```

Run agents on Ready tasks with the daemon (needs the `claude` command installed):

```bash
mkdir /tmp/scratch && cd /tmp/scratch          # the agent works in this directory
SWITCH_MODEL=haiku node /path/to/switch/dist/cli.js daemon     # Ctrl-C stops it
```

See what the agents are waiting on, from another terminal (same `SWITCH_HOME`):

```bash
node dist/cli.js asks          # each open question, oldest first, with its task
node dist/cli.js answer 1 "pears"   # answer ask 1; the daemon resumes its agent with it
```

An answered task goes back to Ready and is resumed before any task not yet started, even if you answered while the daemon was stopped.

**Warning:** the agent runs with `--dangerously-skip-permissions`, so it has full permissions in the directory where the daemon is started. Start the daemon in an empty scratch directory, never in a real project. Each task's agent output is in `$SWITCH_HOME/logs/task-<id>.log` (default `~/.switch/logs`). `SWITCH_MODEL` picks the model; without it Claude Code's default is used.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts of the system and how they fit.
- [CLAUDE.md](CLAUDE.md): how agents work in this repository.
