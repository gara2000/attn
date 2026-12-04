# Web stack: the options

Prepared for Firas by the investigation of slice C0. **Final version, 27 Nov 2026: every point is decided**, each as recommended here, except the web framework inside decision 3, where Hono replaced the first recommendation. The decisions are recorded in `adr/0005 The web interface`; this doc keeps the options and the reasons.

**In one look**

| # | Decision | State |
| --- | --- | --- |
| 1 | How pages are built | **Decided: a React application** built with Vite, talking to a JSON API |
| 1b | Inside the application | **Decided: React Router, TanStack Query, Tailwind** |
| 2 | Where the code lives | **Decided: one package**, the front end in a `web/` folder beside `src/` |
| 3 | HTTP interface | **Decided:** the daemon serves the built application and a JSON API that calls the core, with Hono for routing; the CLI keeps opening the database |
| 4 | Staying current | **Decided:** server-sent events that say only "something changed" |
| 5 | Port and protection | **Decided:** a fixed port with an override; header checks on every request |
| 6 | Markdown | **Decided:** `react-markdown`, plus a strict content security policy |
| 7 | Testing | **Decided:** API and component tests in `npm test`; a few real-browser flows as a separate job |

**What changed from the first version:** 2 gains a front-end folder and a second build step; 3 now includes a JSON API; 6 moves from the daemon to the browser and changes library; 7 needs component tests and a real-browser check from the first page. 4 and 5 keep their recommendation.

## What the code is today

- The daemon already runs an HTTP server (`src/daemon/endpoint.ts`): plain `node:http`, on 127.0.0.1, a free port at each start, serving only `POST /mcp`, protected by a random token per agent run. The port is written to `daemon.json`.
- The core (`src/core/index.ts`) is plain synchronous functions over one SQLite file. The CLI and the daemon each open that file themselves; the CLI works with the daemon stopped.
- The build is `tsc` alone, into `dist/`; the package ships `dist` only. Two runtime dependencies (the MCP SDK and zod). No bundler, no static files.
- Checks: build 0.3 s, 280 tests in 20 s (measured on this machine).

## 1. How pages are built — decided

**A React application** (React 19.3, TypeScript, built with Vite 8.4) that talks to a JSON API served by the daemon. Vite turns the application into static files; the daemon serves those files. Nothing of React runs in the daemon.

## 1b. Inside the application — decided

React leaves three library choices open. The slice tasks C3 to C7 are built "the way ADR 0005 says", so they are better fixed now than by whichever agent builds C3.

| Choice | Options | Decided |
| --- | --- | --- |
| **Moving between screens** | React Router (8.5); TanStack Router (1.170); wouter (3.13, very small) | **React Router**: the common choice, the one agents know best |
| **Fetching and caching data** | TanStack Query (5.108); SWR (2.5); hand-written hooks around `fetch` | **TanStack Query**: "the server says something changed, fetch again" (decision 4) is one call in it, and it handles loading and error states |
| **Styling** | Tailwind (4.3, a Vite plugin); plain CSS files per component (built into Vite, no dependency); a ready-made component library | **Tailwind**: agents produce consistent screens with it; a component library fixes the look early and is the heaviest to leave |

No state library beyond these: the server holds the state, and the page shows it.

## 2. Where the code lives — decided: A

A front end brings its own compiler settings (browser types, JSX), its own dependencies and a second build step. The install is a packed copy of one package (`npm pack`, then `npm install -g`), and must keep working.

| Option | Build, install, checks | Notes |
| --- | --- | --- |
| **A. One package, a **`**web/**`** folder beside **`**src/**` with its own tsconfig and Vite config | Build: `tsc`, then `vite build` into `dist/web`. Install: unchanged, the tarball already ships `dist`. Typecheck: two tsconfigs. React and the rest are development dependencies, because Vite bundles them: the installed copy gains no runtime dependency | The front end imports the core's types directly, so the API's shapes are written once |
| **B. Two workspaces: the present package, and **`**web**` (private, never packed; its built files are copied into the first one's `dist`) | Same build order; scripts run per workspace; install unchanged, because the packed package does not depend on `web` as a package | Two dependency lists kept apart; sharing types across the two needs a path setting |
| **C. Four workspaces** (core, daemon, cli, web) | `npm pack` packs one workspace and leaves out its siblings, so `install-global` must be redesigned | Hard boundaries; every import and test path moves while C1 and C2 are being built on the same files |

**Decided: A.** One tarball, one lockfile, one set of commands, and the server code is not touched. B is a small step from A if the two dependency lists start to get in each other's way. The line in `ARCHITECTURE.md` ("split when the GUI arrives") would be replaced by this decision.

## 3. The HTTP interface — decided: A, with Hono

ADR 0002 already says one daemon serves one page. With React the daemon serves two things: the built application (static files) and a JSON API. Open: whether the CLI moves onto that API.

| Option | Costs | Gives |
| --- | --- | --- |
| **A. The API calls the core directly**, as the MCP endpoint does; the CLI is unchanged | Two processes write the database, as today; the daemon learns of a CLI change only by looking (see 4) | The CLI works with the daemon stopped; its 900 lines of tests stand |
| **B. Everything through the API**: the CLI becomes its client | The CLI needs a running daemon; CLI and tests rewritten; an installed CLI and a running daemon of different versions must agree | One writer; the first step toward a shared server |
| **C. Both**: the CLI uses the API when the daemon runs, else the database | Two paths for every command, both to test | Little that A does not give |

**Decided: A.** The API exists either way now, so B stays open as a later step at no extra cost today.

What the daemon exposes under A:

- `GET /api/…` to read (tasks, one task with its asks, open asks, docs), never changing anything; `POST /api/…` actions that map one to one onto core operations (answer, create, ready, close, retry, move); the event stream of decision 4.
- Bodies are JSON, checked with zod (already a dependency). The core's named errors become status codes with the core's message.
- Any other `GET` returns the application's files, and `index.html` for an unknown path, so an address like `/tasks/42` can be opened directly.
- **No stability promise for the API.** The page and the API ship in the same tarball. A tab left open across an upgrade is the one mismatch: the event stream announces the build, and the page reloads when it changes.

Two smaller points:

- **A second listener, not the MCP one.** The page needs a stable port and browser checks; the agent endpoint needs a free port and tokens. Kept apart, a taken page port never stops agents.
- **Web framework: Hono** (4.13, with `@hono/node-server` 2.1), for the page's listener only. Both become declared runtime dependencies; they are already installed because the MCP SDK brings them. Hono gives routing with path parameters, JSON bodies checked with zod, middleware (the checks of decision 5 written once for every route), static file serving, a helper for server-sent events, a typed client for the React application, and tests that call routes without opening a port. The first version of this note recommended plain `node:http`; that was reasoned for server-rendered pages and did not hold for a JSON API that will grow. The MCP endpoint stays on `node:http`, untouched. Rejected: plain `node:http` with a hand-written route table; Express (5.3).

## 4. How the page stays current

Changes come from three places: the daemon itself, agents (through the daemon), and the CLI, which is another process. So the daemon cannot simply announce its own writes. SQLite's `PRAGMA data_version` changes whenever another connection commits, which gives a cheap "did anything change" check.

| Option | Costs | Gives |
| --- | --- | --- |
| **A. Polling**: the page re-asks every few seconds (one setting in TanStack Query) | A delay of up to the interval; steady requests | No server state; CLI changes are covered for free |
| **B. Server-sent events**: one stream that says "changed"; the page then fetches again what it shows | A change check in the daemon (a timer of about a second on `data_version`); browsers allow six connections per address on plain HTTP, so many open tabs can stall | Updates within a second; built into browsers, reconnects by itself; Hono has a helper for the stream |
| **C. A web socket** | A dependency (`ws` 8.23: Node 26 has a web socket client but no server); the server must check the origin itself, because web sockets bypass the same-origin rule | Two-way messages, which nothing in C3 to C7 needs |

**Decided: B**, with events that carry no data: the API stays the only way to read, and the same stream can carry live agent activity later. The tab limit is handled by closing the stream while a tab is hidden.

## 5. Port and protection

**Port.** The daemon restarts at every upgrade, so an address that changes each time breaks bookmarks and open tabs.

| Option | Costs | Gives |
| --- | --- | --- |
| **A. A fixed default port, with an override** (`SWITCH_PORT` or a setting) | Can be taken; a second `SWITCH_HOME` (ADR 0002, point 7) must set its own | A bookmark that survives restarts |
| **B. A free port at each start** | The address changes at every restart | Never a conflict |
| **C. Fixed, falling back to a free one** | Sometimes the bookmark is silently wrong | Always a page |

**Decided: A.** If the port is taken, the daemon says so and runs without the page. In every option the address is found the same way: written to `daemon.json`, printed by `switch status`, and a `switch open` command can open the browser.

**Protection.** Two attacks matter. A page on another site makes the browser send a request to `http://127.0.0.1:<port>/api/…`. Or a site re-points its own name at 127.0.0.1 (DNS rebinding), after which the browser treats our server as that site and lets it read and write everything.

| Option | Costs | Gives |
| --- | --- | --- |
| **A. Header checks, no secret.** Every request: `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>`. Every non-GET request: `Sec-Fetch-Site` must be `same-origin`; if a browser does not send it, `Origin` must be our own address; if neither is present, refuse. Non-GET bodies must be declared as JSON, which a plain cross-site form cannot do. No cross-origin (CORS) headers are ever sent. Pages refuse to be framed | One Hono middleware (it ships ready-made ones for cross-site checks and security headers, to be checked against this list) and a table of tests | Stops both attacks: a rebinding request carries the attacker's host name, a cross-site request carries its site |
| **B. A secret token**: made by the daemon, carried once in the address `switch open` opens, kept as a strict cookie | A bookmark without the cookie lands on a "run `switch open`" page; the token must survive restarts; more states to test | Also stops other users and processes on the same machine |
| **C. Both** | The sum | Two independent layers |

**Decided: A.** It is sufficient for the two attacks and has nothing to lose or expire. B becomes worth it on a machine shared with other users, or when the page is reached from another machine. Not relied on: Chrome asks permission before a public site may call a loopback address (since Chrome 142), but other browsers do not, and a prompt can be accepted. The agent endpoint needs no change: it is useless without a 256-bit token.

**While developing the front end**, Vite's own server shows the page on another port and forwards `/api` to the daemon. The checks should pass unchanged through that forwarding (the browser still sees one address); this is expected, not tried.

## 6. Rendering Markdown

Descriptions, asks and docs are Markdown, largely written by agents, which can be led to write anything. A script that ran in this page could start agents with full permissions. With React, the text is rendered in the browser.

| Option | Costs | Gives |
| --- | --- | --- |
| **A. **`**react-markdown**` (10.1) with `remark-gfm` (4.0) for tables and task lists | About ten small packages from the unified family, all bundled | Builds React elements directly and never an HTML string, so there is no cleaning step to forget; HTML written in the text is ignored and unsafe link addresses are dropped by default. The text is a tree, which makes later rewriting easy (turning `switch#42` into a link) |
| **B. markdown-it** (15.0) with raw HTML off, its output inserted as HTML | Uses React's escape hatch for raw HTML (`dangerouslySetInnerHTML`), in one component | One library; safe as long as its HTML option stays off |
| **C. marked** (18.3) **plus DOMPurify** (3.5), inserted the same way | Two libraries; marked's documentation says its output is not safe, so every use must pass through the cleaner | Allows a chosen subset of HTML in the text |

**Decided: A**, behind a second layer that holds whichever library is chosen: a content security policy, sent by the daemon, that allows scripts and images only from the page's own address. Its cost is that remote images in agent-written text do not show; its gain is that a script that slipped through cannot run and an image cannot leak data to another server. Code colouring is left out for now.

## 7. Testing the pages

Today `npm test` takes 20 seconds and needs nothing beyond Node. The daemon tests already start a daemon in the test process with a fake agent, and `endpoint.test.ts` already makes HTTP requests to it. Three things now need testing: the API, the components, and that the built application really loads from the daemon.

| Option | Costs | Gives |
| --- | --- | --- |
| **A. API tests and component tests, no real browser.** API: plain HTTP in vitest (JSON shapes, the protection table, an event after a change). Components: vitest with a simulated browser (jsdom 31) and Testing Library (16.3), the API replaced by fixed answers | Three development dependencies; the simulation lacks parts (no `EventSource`, to my knowledge); a build that produces a blank page passes | Fast: seconds added to `npm test` |
| **B. API tests and real-browser flows only**, with Playwright (1.65), Chromium only, against a real daemon with the fake agent | A browser download of a few hundred MB (cached in CI); every agent's machine needs it; slower, and a failure says less about where | Proves the real thing: the board loads, an answer sent from the page resumes the agent |
| **C. Both**: A inside `npm test`; B as a separate command and a separate CI job | The sum of both costs | Fast checks stay fast; the real page is still proven |

**Decided: C, grown in step with the slices.** From C3: API tests, component tests, and one browser flow ("the installed build shows the board with a task"), because a blank page is the typical failure of a bundled application and nothing else catches it. At C5, two or three more flows around answering. `npm test` stays the quick command agents run; the browser job runs in CI.

## What I verified and what I did not

**Verified**

- The code facts above, by reading `src/` and running the build and the tests.
- Every version number, from the npm registry, today.
- What the MCP SDK brings into `node_modules` (Hono, Express, cors).
- Node 26 has no built-in web socket server and no built-in `EventSource` (checked in the installed Node 26.13).
- From the web: checking `Host` against a fixed list as the defence against DNS rebinding (GitHub security blog, NCC Group); `Sec-Fetch-Site` with `Origin` as fallback against cross-site requests (MDN, OWASP, Filippo Valsorda's article, Go's `CrossOriginProtection`); the six-connection limit for event streams on plain HTTP (MDN); marked's statement that it does not clean its output; Chrome's permission prompt since version 142.

**Not verified**

- `react-markdown`'s safe defaults (no HTML string, raw HTML ignored, unsafe addresses dropped): from my knowledge of the library, not re-read today.
- markdown-it's safe default: confirmed from mirrors and older copies of its security document only.
- That a Vite production build contains no inline script, which the content security policy needs: expected, not tried.
- Hono's modules (cross-site check, security headers, streaming, typed client, static files) exist in the installed copy; how well each fits was not tried.
- That `npm pack` leaves out sibling workspaces: known behaviour, not tried here.
- Nothing was built or prototyped: line and route counts are estimates.
- No port number is proposed; one must be picked that common tools do not use.
