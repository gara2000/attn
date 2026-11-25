# Switch

Switch is a task workspace for a developer who runs several Claude Code sessions in parallel. Agents pick up tasks on their own, and every point where an agent needs a human decision arrives in one attention queue. Instead of checking sessions one by one, the developer returns to a task only when it is their turn.

**Status:** The full loop runs from the command line. You create a task; `switch daemon` runs Claude Code on Ready tasks, one at a time. When the agent needs you, or believes the work is done, it asks: the task moves to Attention and `switch asks` shows the question. `switch answer` gives the agent your answer, and the daemon resumes the same session with it. When the work is accepted, `switch close` ends the task as Done; `switch close --drop` ends it as Dropped. A task can be closed whenever no agent is working on it. An agent that stops without asking ends Failed (`exited without asking`). See [ARCHITECTURE.md](ARCHITECTURE.md) for the plan.

## Run it

Needs Node 24 or newer, and the `claude` command for the daemon.

```bash
npm install
npm run build
export SWITCH_HOME=$(mktemp -d)        # optional: keep data out of ~/.switch
```

Start the daemon; it runs agents on Ready tasks:

```bash
mkdir /tmp/scratch && cd /tmp/scratch          # the agent works in this directory
SWITCH_MODEL=haiku node /path/to/switch/dist/cli.js daemon     # Ctrl-C stops it
```

Then, from another terminal (same `SWITCH_HOME`), take a task from creation to close:

```bash
node dist/cli.js create "Ask me apples or pears, then write my answer to fruit.txt"
node dist/cli.js tasks              # 1  doing  …
node dist/cli.js asks               # Ask 1: the agent's question
node dist/cli.js answer 1 "pears"   # the daemon resumes the agent with your answer
node dist/cli.js asks               # Ask 2: the agent says the work is done
node dist/cli.js close 1            # accept it: Closed task 1 (done).
node dist/cli.js tasks              # open tasks only: No open tasks.
node dist/cli.js tasks --all        # closed tasks too: 1  done  …
```

To abandon a task instead, `close <task-id> --drop` ends it as Dropped. A task can be closed whenever no agent is working on it (Attention, Ready or Failed); closing a Doing task is refused.

An answered task goes back to Ready and is resumed before any task not yet started, even if you answered while the daemon was stopped.

**Warning:** the agent runs with `--dangerously-skip-permissions`, so it has full permissions in the directory where the daemon is started. Start the daemon in an empty scratch directory, never in a real project. Each task's agent output is in `$SWITCH_HOME/logs/task-<id>.log` (default `~/.switch/logs`). `SWITCH_MODEL` picks the model; without it Claude Code's default is used.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts of the system and how they fit.
- [CLAUDE.md](CLAUDE.md): how agents work in this repository.
