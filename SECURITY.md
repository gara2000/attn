# Security policy

## Reporting a vulnerability

Report it privately, not in a public issue.
Open the repository's Security tab and choose "Report a vulnerability" (GitHub's private vulnerability reporting): <https://github.com/sameboard/sameboard/security/advisories/new>.
Say which version (`sameboard --version`), what you did and what happened.
You will get an answer from the maintainer; please keep the report private until a fix is out.

## What is in scope

sameboard runs on your machine and starts Claude Code agents there, so what matters is what an agent or a web page could do that it should not.

- **The confinement of agents**: a way for an agent started confined (the default) to read, write or reach a network host outside what its settings allow, or to reach sameboard's home, the page's key or the Telegram token.
- **The page's key**: a way to use the daemon's page and its `/api` routes without the key, to read the key from outside the daemon's owner, or to make the daemon serve or log it.
- **The daemon's use of `gh` and `git`**: a way to make the daemon run a command, merge a pull request or post a comment that the developer did not ask for.

Out of scope: an agent started with `permissions` set to `full` doing what that setting allows, a vulnerability in Claude Code, `gh`, `git` or Node themselves (report those to their projects), and anything that needs access to your account on the machine already.
