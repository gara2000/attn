# ADR 0005 The web interface

Formerly ADR 3 in NoteCove.

Status: **accepted**, 27 Nov 2026. Options and their trade-offs: `explorations/Web stack: the options`. Related: `adr/0002 Where the data lives`, `adr/0003 Project, task and doc`.

## Context

Switch gets its first web interface in stage C: a local page that shows the board, a task, the attention queue and docs, and later acts on them. ADR 0002 fixed that one daemon serves one page. The page will be able to start agents that run with full permissions, and most of the text it shows is written by agents. The earlier decision "one package; split when the GUI arrives" left the stack open; slices C3 to C7 are built the way this ADR says.

## Decision

```
Browser ── React application ──▶ Daemon: page listener (Hono) ──▶ Core ──▶ switch.db
              ▲   files, /api, events        │                              ▲
              └──────────────────────────────┘                              │
CLI ────────────────────────────────────────────────────────────────────��───┘
Agents ──▶ Daemon: tool endpoint (MCP, node:http, unchanged) ──▶ Core
```

1. **Pages are a React application** (TypeScript, built with Vite) that talks to a JSON API. Vite turns it into static files; nothing of React runs in the daemon.
2. **Inside the application:** React Router for moving between screens, TanStack Query for fetching and caching, Tailwind for styling. No other state library: the server holds the state.
3. **One package.** The front end lives in a `web/` folder beside `src/`, with its own tsconfig and Vite configuration. The build is `tsc`, then `vite build` into `dist/web`. The install stays a packed copy of `dist`; React and the other front-end libraries are development dependencies, because they are bundled.
4. **The daemon serves the page** on a listener of its own, separate from the agent tool endpoint: the application's files, a JSON API under `/api`, and an event stream. The API calls the core directly. `GET` never changes anything; each `POST` maps onto one core operation. Bodies are JSON, checked with zod. The API carries no stability promise: page and API ship together.
5. **Hono** (with `@hono/node-server`) routes the page's listener; both are declared runtime dependencies. The tool endpoint stays on `node:http`.
6. **The CLI keeps opening the database directly** and works with the daemon stopped.
7. **The page stays current through server-sent events** that say only "something changed"; the page then fetches again through the API. The daemon notices changes made by other processes by watching the database (`PRAGMA data_version`). The stream is closed while a tab is hidden, and announces the build so a tab left open across an upgrade reloads.
8. **A fixed default port, with an override:** port **4747**, overridden by `SWITCH_PORT` (chosen in C3a). If it is taken, the daemon says so and runs without the page. The address is written to `daemon.json` and printed by `switch status`.
9. **Requests are protected by header checks, with no secret.** Every request: `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>` (refuses DNS rebinding). Every non-GET request: `Sec-Fetch-Site` must be `same-origin`, else `Origin` must be the page's own address, else it is refused; its body must be declared as JSON. No cross-origin (CORS) headers are sent, and the page refuses to be framed.
10. **Markdown is rendered in the browser with **`**react-markdown**` (and `remark-gfm`), which builds React elements and never an HTML string; HTML written in the text is ignored. Behind it, the daemon sends a content security policy that allows scripts and images only from the page's own address.
11. **Tests in two layers.** In `npm test`: API tests over HTTP and component tests in a simulated browser (jsdom, Testing Library). As a separate command and CI job: a few real-browser flows with Playwright (Chromium), one from C3 (the installed build shows the board), more from C5 (answering).

## Rejected

- **HTML rendered by the daemon** (plain, or with htmx): no bundler, but rich interaction later means rewriting every view.
- **npm workspaces now:** `npm pack` leaves out sibling workspaces, so the install would have to be redesigned, and every path would move while C1 and C2 are being built.
- **The CLI through the API:** it would need a running daemon and a rewrite of the CLI and its tests. Still possible later, since the API now exists.
- **Plain **`****node:http****`** or Express for the page:** hand-written routing, body and file handling where security bugs hide, and no typed client.
- **Polling, or a web socket:** polling is slower to show a change; a web socket needs a dependency and its own origin check, for two-way messages nothing needs.
- **A free port at each start:** the address would change at every upgrade.
- **A secret token in a cookie:** more states to lose and test; needed only on a shared machine or for access from another machine.
- **markdown-it, or marked with DOMPurify:** both insert an HTML string into the page, so safety depends on a setting or a cleaning step never being forgotten.
- **A real browser inside **`****npm test****`**:** a download of several hundred MB on every agent's machine and slower checks.

## Consequences

- The build gains a second step and the repository a second toolchain; `npm run typecheck` covers two tsconfigs, and CI gains a browser job.
- The installed copy gains two runtime dependencies (Hono and its Node adapter) and no others.
- Two processes still write the database; the page learns of a CLI change within about a second.
- Other users and processes on the same machine can reach the page. Sharing a machine, or reaching the page from another one, needs the token first.
- Remote images in Markdown do not show.
- The default port is 4747, chosen in C3a; 4747 is not in the system's list of known services.
- `ARCHITECTURE.md` changes with C3a, the slice that lays the foundation: the layout decision is replaced, and the page listener is added to the daemon.
