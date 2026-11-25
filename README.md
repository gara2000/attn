# Switch

Switch is a task workspace for a developer who runs several Claude Code sessions in parallel. Agents pick up tasks on their own, and every point where an agent needs a human decision arrives in one attention queue. Instead of checking sessions one by one, the developer returns to a task only when it is their turn.

**Status:** Tasks can be created and listed from the command line. Agents, the daemon and the attention queue are not built yet; see [ARCHITECTURE.md](ARCHITECTURE.md) for the plan.

## Run it

Needs Node 24 or newer.

```bash
npm install
npm run build
export SWITCH_HOME=$(mktemp -d)        # optional: keep data out of ~/.switch
node dist/cli.js create "fix the login bug"
node dist/cli.js tasks
```

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts of the system and how they fit.
- [CLAUDE.md](CLAUDE.md): how agents work in this repository.
