import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  addNote,
  addDoc,
  listConversation,
  addProject,
  archiveProject,
  askDeveloper,
  claimNextReadyTask,
  editTask,
  listDependencies,
  closeTask,
  createTask,
  createTaskForAgent,
  failTask,
  fileTriageTask,
  addSighting,
  recordWorktree,
  registerPullRequest,
  writeAgentDoc,
  editDoc,
  getDoc,
  getTask,
  listAsksForTask,
  listDocs,
  listOpenAsks,
  pauseTask,
  requestPause,
  listProjects,
  listTasks,
  moveTask,
  openDatabase,
  markHandedOver,
  tellTask,
  readyTask,
  FULL_PERMISSIONS_WARNING,
  startTask,
  STARTED_LINE,
} from "../src/core/index.js";
import { customType, customTypes, removeCustomType } from "../src/core/custom-types.js";
import { addReviewer } from "./custom-type-samples.js";
import { previewInstructions } from "../src/daemon/instructions.js";
import * as core from "../src/core/index.js";
import { answerQuestion, TWO_DECISIONS } from "./asks.js";
import { DEFAULT_PAGE_PORT, PagePortError, pagePortFrom } from "../src/daemon/control.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { versionString } from "../src/version.js";
import { CONTENT_SECURITY_POLICY, startPageListener, watchDatabase, type ActivityResponse, type PageListener, type TaskCard, type TaskDetail } from "../src/daemon/page.js";
import { createRenderer, isRunStart } from "../src/core/watch.js";

import { keyedFetch, keyHeader, pageKey } from "./page-key.js";
import { NO_KEY } from "../src/daemon/page.js";
import { BrowserNotices } from "../src/daemon/browser-notices.js";
import { plainNotification } from "../src/daemon/notify.js";
import { ensurePageKey, keyedAddress, pageKeyPath, readPageKey } from "../src/daemon/control.js";
import { statSync } from "node:fs";

// Every request of this file is the developer's browser's, with the page's key, unless a test says otherwise.
const plainFetch = globalThis.fetch;
const fetch = keyedFetch;

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const ENV_KEYS = ["SAMEBOARD_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_SLEEP_MS", "FAKE_AGENT_HOLD_FILE", "FAKE_AGENT_ACTIVITY", "FAKE_AGENT_RUNS", "SAMEBOARD_PORT"];
const BUILD = "sameboard 9.9.9 (test)";

let home: string;
let work: string;
let lines: string[];
let daemons: Daemon[];
let closers: (() => unknown)[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-page-"))); // macOS: tmpdir is behind a symlink
  work = join(home, "work");
  mkdirSync(work);
  lines = [];
  daemons = [];
  closers = [];
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SAMEBOARD_HOME = home;
  process.env.SAMEBOARD_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = join(home, "record.jsonl");
  process.env.SAMEBOARD_PORT = "0"; // as vitest.config.ts sets it
});
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  for (const d of daemons) await d.stop();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SAMEBOARD_PORT = "0";
  rmSync(home, { recursive: true, force: true });
});

async function start(): Promise<Daemon> {
  const started = await startDaemon({ pollMs: 20, print: (l) => lines.push(l), version: BUILD, maxAgents: 1 });
  if ("alreadyRunning" in started) throw new Error("daemon already running");
  daemons.push(started.daemon);
  return started.daemon;
}

function withDb<T>(use: (db: DatabaseSync) => T): T {
  const db = openDatabase();
  try {
    return use(db);
  } finally {
    db.close();
  }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A port nothing listens on, at the moment of asking. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** An HTTP request with exactly the headers given (fetch would not let a test set Host). */
function send(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; /** Without the page's key: another program of this machine. */ keyless?: boolean } = {},
): Promise<Reply> {
  const { port, pathname } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: options.method ?? "GET",
        headers: {
          ...(options.body !== undefined && { "Content-Length": Buffer.byteLength(options.body) }),
          ...(options.keyless !== true && keyHeader()),
          ...options.headers,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** Listen to the event stream; `next(name)` resolves with the data of the next event of that name. */
async function listen(url: string) {
  const abort = new AbortController();
  const response = await fetch(`${url}/api/events`, { signal: abort.signal });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
  const seen: { event: string; data: string }[] = [];
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const field = (name: string) =>
            block.split("\n").find((l) => l.startsWith(`${name}:`))?.slice(name.length + 1).trimStart() ?? "";
          seen.push({ event: field("event"), data: field("data") });
        }
      }
    } catch {
      // aborted
    }
  })();
  let taken = 0;
  const stream = {
    seen,
    async next(event: string): Promise<string> {
      await until(() => seen.slice(taken).some((e) => e.event === event), `a "${event}" event`);
      const index = seen.findIndex((e, i) => i >= taken && e.event === event);
      taken = index + 1;
      return seen[index]!.data;
    },
    close: () => abort.abort(),
  };
  closers.push(stream.close);
  return stream;
}

/**
 * Requests every write route must refuse, changing nothing: from another site,
 * without proof of where they come from, not JSON, or for another host.
 */
function protectionRefusals(url: string): { why: string; headers: Record<string, string>; status: number; error: string }[] {
  const json = { "Content-Type": "application/json" };
  return [
    {
      why: "Sec-Fetch-Site: cross-site",
      headers: { ...json, "Sec-Fetch-Site": "cross-site", Origin: url },
      status: 403,
      error: "Cross-site requests are refused.",
    },
    {
      why: "Sec-Fetch-Site: same-site (another port of this machine)",
      headers: { ...json, "Sec-Fetch-Site": "same-site", Origin: url },
      status: 403,
      error: "Cross-site requests are refused.",
    },
    {
      why: "a foreign Origin without Sec-Fetch-Site",
      headers: { ...json, Origin: "http://evil.example" },
      status: 403,
      error: "Cross-site requests are refused.",
    },
    { why: "neither header", headers: json, status: 403, error: "Cross-site requests are refused." },
    {
      why: "a body not declared as JSON",
      headers: { "Content-Type": "text/plain", "Sec-Fetch-Site": "same-origin" },
      status: 415,
      error: "The body must be JSON (Content-Type: application/json).",
    },
    {
      why: "a form, as a page of another site can send without asking",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin" },
      status: 415,
      error: "The body must be JSON (Content-Type: application/json).",
    },
    {
      why: "no Content-Type",
      headers: { "Sec-Fetch-Site": "same-origin" },
      status: 415,
      error: "The body must be JSON (Content-Type: application/json).",
    },
    {
      why: "a wrong Host",
      headers: { ...json, "Sec-Fetch-Site": "same-origin", Host: `evil.example:${new URL(url).port}` },
      status: 403,
      error: "This address is not served here.",
    },
    // Another program of this machine writes the headers a browser would; it does not have the key (task 215).
    { why: "same-origin, not the page's key", headers: { ...json, "Sec-Fetch-Site": "same-origin", "X-Sameboard-Key": "another" }, status: 401, error: NO_KEY },
    { why: "the page's own Origin, not the page's key", headers: { ...json, Origin: url, "X-Sameboard-Key": "another" }, status: 401, error: NO_KEY },
  ];
}

/** The page listener alone: for tests that need no agent, and no daemon asking GitHub about a pull request. */
async function serve(onLinked?: () => void): Promise<string> {
  const db = openDatabase();
  const page = await startPageListener(db, {
    key: pageKey(),
    port: 0,
    home,
    build: BUILD,
    startedAt: new Date().toISOString(),
    maxAgents: () => 1,
    watch: openDatabase(),
    watchMs: 20,
    onLinked,
  });
  closers.push(() => db.close(), () => page.close());
  return page.url;
}

describe("page listener", () => {
  it("says on GET /api/status which build is installed, read on each request", async () => {
    const db = openDatabase();
    let installed = BUILD;
    const page = await startPageListener(db, {
    key: pageKey(),
      port: 0,
      home,
      build: BUILD,
      installed: () => installed,
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      awake: () => ({ holding: false, agents: 0 }),
      watch: openDatabase(),
      watchMs: 20,
    });
    closers.push(() => db.close(), () => page.close());
    expect((await (await fetch(`${page.url}/api/status`)).json()).installed).toBe(BUILD);
    installed = "sameboard 9.9.9 (newer00)";
    const body = await (await fetch(`${page.url}/api/status`)).json();
    expect(body.build).toBe(BUILD);
    expect(body.installed).toBe("sameboard 9.9.9 (newer00)");
  });

  it("answers GET /api/usage with the limits of the Claude subscription as last reported", async () => {
    const daemon = await start();
    const never = { used: null, resetsAt: null, seenAt: null, reset: false };
    expect(await (await fetch(`${daemon.pageUrl}/api/usage`)).json()).toEqual([
      { key: "five_hour", name: "5-hour", ...never },
      { key: "seven_day", name: "Weekly", ...never },
      { key: "seven_day_overage_included", name: "Fable weekly", ...never },
    ]);
    const resetsAt = Math.floor(Date.now() / 1000) + 7200;
    withDb((db) => core.recordClaudeUsage(db, [{ key: "five_hour", used: 0.36, resetsAt, status: "allowed" }]));
    const body = await (await fetch(`${daemon.pageUrl}/api/usage`)).json();
    expect(body[0]).toEqual({ key: "five_hour", name: "5-hour", used: 0.36, resetsAt: new Date(resetsAt * 1000).toISOString(), seenAt: expect.any(String), reset: false });
    expect(body[1]).toEqual({ key: "seven_day", name: "Weekly", ...never });
  });

  it("answers GET /api/hold with the hold on a limit, and POST /api/hold/lift lifts it (task 277)", async () => {
    const daemon = await start();
    expect(await (await fetch(`${daemon.pageUrl}/api/hold`)).json()).toBeNull();
    const resetsAt = Date.now() / 1000 + 7200;
    const { hold } = withDb((db) => core.recordHold(db, { key: "five_hour", resetsAt }));
    expect(await (await fetch(`${daemon.pageUrl}/api/hold`)).json()).toEqual({
      key: "five_hour",
      kind: "limit",
      name: "5-hour",
      since: hold.since,
      until: hold.until,
      text: expect.stringMatching(/^Held: 5-hour limit reached, resumes after /),
    });
    const lifted = await fetch(`${daemon.pageUrl}/api/hold/lift`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: "{}",
    });
    expect(lifted.status).toBe(200);
    expect(await lifted.json()).toBeNull();
    expect(withDb((db) => core.activeHold(db))).toBeUndefined();
    // As every route of /api, it answers no request without the page's key.
    expect((await plainFetch(`${daemon.pageUrl}/api/hold`)).status).toBe(401);
  });

  it("says on a Ready task's detail that it waits for the hold, unless a dependency holds it", async () => {
    const daemon = await start();
    withDb((db) => {
      core.createTask(db, "blocked", work, "investigator", undefined, "backlog");
      core.createTask(db, "free", work, "investigator", undefined, "backlog");
      core.createTask(db, "after blocked", work, "investigator", undefined, "backlog");
      core.editTask(db, 3, { dependsOn: [1] });
      core.recordHold(db, { key: "five_hour", resetsAt: Date.now() / 1000 + 7200 });
      core.readyTask(db, 2);
      core.readyTask(db, 3);
    });
    const detail = async (id: number) => (await (await fetch(`${daemon.pageUrl}/api/tasks/${id}`)).json()) as { limitHold: string | null };
    expect((await detail(2)).limitHold).toMatch(/^Held: 5-hour limit reached, resumes after /);
    expect((await detail(3)).limitHold).toBeNull();
    expect((await detail(1)).limitHold).toBeNull();
  });

  it("answers GET /api/hold with a threshold's hold when no limit is held, and says it on a task never started (task 278)", async () => {
    const daemon = await start();
    withDb((db) => {
      core.setSetting(db, "usage.hold-at", "50,100,100", { level: "user" });
      core.recordClaudeUsage(db, [{ key: "five_hour", used: 0.6, resetsAt: Date.now() / 1000 + 7200, status: "allowed" }]);
      core.recordThresholdHolds(db);
      core.createTask(db, "fresh", work, "investigator", undefined, "backlog");
      core.readyTask(db, 1);
    });
    expect(await (await fetch(`${daemon.pageUrl}/api/hold`)).json()).toMatchObject({
      key: "five_hour",
      kind: "threshold",
      text: expect.stringMatching(/^Held: 5-hour at 60%, starts after /),
    });
    const detail = (await (await fetch(`${daemon.pageUrl}/api/tasks/1`)).json()) as { limitHold: string | null };
    expect(detail.limitHold).toMatch(/^Held: 5-hour at 60%, starts after /);
    // A limit reached while it stands is the one said.
    withDb((db) => core.recordHold(db, { key: "five_hour", resetsAt: Date.now() / 1000 + 7200 }));
    expect(await (await fetch(`${daemon.pageUrl}/api/hold`)).json()).toMatchObject({ kind: "limit" });
  });

  it("answers GET /api/usage/totals with the recorded usage in sums, and GET /api/usage as before", async () => {
    const daemon = await start();
    const empty = await (await fetch(`${daemon.pageUrl}/api/usage/totals`)).json();
    expect(empty).toMatchObject({ empty: true, byDay: [], byProject: [], byModel: [], byType: [] });
    withDb((db) => {
      core.createTask(db, "spend", process.cwd(), "investigator");
      core.recordTurnUsage(db, 1, "s", { models: [{ model: "m", input: 1, output: 2000, cacheRead: 3, cacheWrite: 4, costUsd: 1.5 }] });
    });
    const body = await (await fetch(`${daemon.pageUrl}/api/usage/totals`)).json();
    expect(body).toMatchObject({ empty: false, total: { costUsd: 1.5 }, byModel: [{ model: "m", costUsd: 1.5 }] });
    expect(body.today.text).toMatch(/^≈ \$1\.50 at API prices · 2k out/);
    expect(Array.isArray(await (await fetch(`${daemon.pageUrl}/api/usage`)).json())).toBe(true);
  });

  it("answers GET /api/status with what sameboard status shows", async () => {
    const daemon = await start();
    expect(daemon.pageUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(lines).toContainEqual(expect.stringContaining(`Page: ${daemon.pageUrl}`));

    const empty = await fetch(`${daemon.pageUrl}/api/status`);
    expect(empty.status).toBe(200);
    const body = await empty.json();
    expect(body).toEqual({ home, build: BUILD, installed: versionString(), startedAt: expect.any(String), maxAgents: 1, counts: [], awake: { holding: false, agents: 0, mode: "off", unavailable: "off", offBy: "SAMEBOARD_KEEP_AWAKE=off" }, phone: { lines: ["Nothing is set up: run sameboard phone pair."], warning: false } });
    expect(Date.parse(body.startedAt)).not.toBeNaN();

    withDb((db) => createTask(db, "later", work, "investigator", undefined, "backlog"));
    expect((await (await fetch(`${daemon.pageUrl}/api/status`)).json()).counts).toEqual([
      { state: "backlog", count: 1 },
    ]);
  });

  it("reads, sets and resets the user's settings, refusing a value outside the choices", async () => {
    const daemon = await start();
    const url = `${daemon.pageUrl}/api/settings`;
    const send = async (path: string, body: unknown) => {
      const r = await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() };
    };
    const order = async () => ((await (await fetch(url)).json()) as { key: string; value: string; origin: string }[]).find((r) => r.key === "page.conversation-order")!;
    expect(await order()).toMatchObject({ value: "newest", origin: "default" });
    expect((await send("", { key: "page.conversation-order", value: "oldest" })).body).toMatchObject({
      value: "oldest",
      choices: ["newest", "oldest"],
      origin: "user",
      stored: true,
    });
    expect(await order()).toMatchObject({ value: "oldest" });
    const bad = await send("", { key: "page.conversation-order", value: "sideways" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("newest, oldest");
    expect((await send("", { key: "nope", value: "x" })).status).toBe(400);
    expect((await send("/reset", { key: "page.conversation-order" })).body).toMatchObject({ value: "newest", stored: false });
    expect(await order()).toMatchObject({ value: "newest", origin: "default" });
    // A list: a value adds one entry, an entry already there is refused, reset clears the user's list.
    expect((await send("", { key: "permissions.hosts", value: "example.com" })).body).toMatchObject({ kind: "list", value: ["example.com"], shown: "example.com" });
    expect((await send("", { key: "permissions.hosts", value: "x.dev" })).body).toMatchObject({ value: ["example.com", "x.dev"] });
    expect((await send("", { key: "permissions.hosts", value: "x.dev" })).status).toBe(400);
    expect((await send("", { key: "permissions.hosts", value: "https://x.dev" })).status).toBe(400);
    expect((await send("/reset", { key: "permissions.hosts" })).body).toMatchObject({ value: [], shown: "none added", stored: false });
  });

  it("reads, sets and resets settings at a repository and a project, refusing what the core refuses", async () => {
    // A daemon started with --max-agents (start() gives 1): the agent limit's row says so and is read only, as `sameboard config list` does.
    const daemon = await start();
    const url = `${daemon.pageUrl}/api/settings`;
    const send = async (path: string, body: unknown) => {
      const r = await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() };
    };
    const read = async (query = "") => {
      const r = await fetch(`${url}${query}`);
      return { status: r.status, body: await r.json() };
    };
    const rowOf = async (key: string, query = "") => ((await read(query)).body as { key: string }[]).find((r) => r.key === key);
    expect(await rowOf("agents.max")).toMatchObject({
      value: 1,
      origin: "set by --max-agents for this daemon",
      from: { kind: "variable", name: "--max-agents" },
      readOnly: true,
      range: { min: 1, max: 1000 },
      group: "Machine",
      about: "How many agents run at the same time",
    });
    expect(await rowOf("permissions")).toMatchObject({ confirm: { value: "full", warning: FULL_PERMISSIONS_WARNING }, readOnly: false });

    withDb((db) => addProject(db, "demo"));
    // A project lists only its options; the user's value shows through until one is set here.
    expect((await send("", { key: "model", value: "sonnet" })).status).toBe(200);
    const project = (await read("?project=demo")).body as { key: string }[];
    expect(project.map((r) => r.key)).toEqual(["model", "plan.approval", "lead.conversation-limit", "lead.wake-up", "lead.side-wake", "agents.tasks-per-task", "rules", "phone.asks", "permissions", "permissions.hosts", "permissions.read", "permissions.write", "permissions.mcp-servers", "project.dir"]);
    // project.dir: an existing directory, refused in the core's words otherwise.
    const nope = await send("", { key: "project.dir", value: "/nope-sameboard-test", project: "demo" });
    expect(nope.status).toBe(400);
    expect(nope.body.error).toBe('project.dir must be an existing directory, not "/nope-sameboard-test".');
    expect((await send("", { key: "project.dir", value: work, project: "demo" })).body).toMatchObject({ value: work, origin: "project demo", stored: true });
    expect(await rowOf("model", "?project=demo")).toMatchObject({ value: "sonnet", from: { kind: "user", key: "model" }, stored: false });
    expect((await send("", { key: "model", value: "opus", project: "demo" })).body).toMatchObject({
      value: "opus",
      origin: "project demo",
      from: { kind: "project", project: "demo" },
      stored: true,
    });
    // The user's level is untouched.
    expect(await rowOf("model")).toMatchObject({ value: "sonnet", stored: true });
    expect((await send("/reset", { key: "model", project: "demo" })).body).toMatchObject({ value: "sonnet", stored: false });

    // A repository: named by owner/repo, in any case.
    expect((await send("", { key: "model", value: "haiku", repo: "Acme/Demo" })).body).toMatchObject({ value: "haiku", from: { kind: "repository", repository: "acme/demo" }, stored: true });
    expect(await rowOf("model", "?repo=acme/demo")).toMatchObject({ value: "haiku", origin: "repository acme/demo" });
    expect(await (await fetch(`${daemon.pageUrl}/api/repositories`)).json()).toEqual(["acme/demo"]);

    // A list at a level: entries add up, each with its origin; an entry is removed alone.
    await send("", { key: "permissions.hosts", value: "example.com" });
    expect((await send("", { key: "permissions.hosts", value: "x.dev", project: "demo" })).body).toMatchObject({
      value: ["x.dev", "example.com"],
      entries: [
        { entry: "x.dev", from: { kind: "project", project: "demo" } },
        { entry: "example.com", from: { kind: "user", key: "permissions.hosts" } },
      ],
      stored: true,
    });
    expect((await send("/reset", { key: "permissions.hosts", project: "demo", entry: "x.dev" })).body).toMatchObject({ value: ["example.com"], stored: false });
    expect((await send("/reset", { key: "permissions.hosts", project: "demo", entry: "x.dev" })).status).toBe(400);

    // A value with a warning: refused without the confirmation, set with it.
    const unconfirmed = await send("", { key: "permissions", value: "full", project: "demo" });
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.body.error).toContain(FULL_PERMISSIONS_WARNING);
    expect(await rowOf("permissions", "?project=demo")).toMatchObject({ value: "confined" });
    expect((await send("", { key: "permissions", value: "full", project: "demo", confirmed: true })).body).toMatchObject({ value: "full", stored: true });

    // Refusals.
    expect((await read("?project=nope")).status).toBe(404);
    expect((await send("", { key: "model", value: "x", project: "nope" })).status).toBe(404);
    expect((await send("/reset", { key: "model", project: "nope" })).status).toBe(404);
    const badRepo = await read("?repo=not-a-repo");
    expect(badRepo.status).toBe(400);
    expect(badRepo.body.error).toContain("owner/repo");
    expect((await send("", { key: "model", value: "x", repo: "nope" })).status).toBe(400);
    expect((await read("?repo=acme/demo&project=demo")).status).toBe(400);
    expect((await send("", { key: "model", value: "x", repo: "acme/demo", project: "demo" })).status).toBe(400);
    expect((await send("", { key: "agents.max", value: "2", project: "demo" })).status).toBe(400);
    expect((await send("", { key: "agents.max", value: "0" })).status).toBe(400);
  });

  it("writes the page's address to daemon.json", async () => {
    const daemon = await start();
    expect(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"))).toMatchObject({ pageUrl: daemon.pageUrl });
  });

  it("starts its event stream with the build, then says changed after a commit through another connection", async () => {
    const daemon = await start();
    const stream = await listen(daemon.pageUrl!);
    expect(await stream.next("build")).toBe(BUILD);
    // Another process (the CLI) writing through its own connection.
    withDb((db) => createTask(db, "from the CLI", work, "investigator", undefined, "backlog"));
    expect(await stream.next("changed")).toBe("");
  });

  it("says changed after the daemon's own write", async () => {
    // The agent's run lasts until the stream is open, however slow the machine.
    const release = join(home, "release");
    process.env.FAKE_AGENT_HOLD_FILE = release;
    withDb((db) => createTask(db, "will be resumed", work, "investigator"));
    const daemon = await start();
    const stream = await listen(daemon.pageUrl!);
    await stream.next("build");
    // From here only the daemon writes: it resumes the agent, which exits without asking, or fails the task.
    const before = stream.seen.length;
    writeFileSync(release, "");
    await until(() => stream.seen.slice(before).some((e) => e.event === "changed"), "a \"changed\" event after the agent exits");
  });

  it("answers an unknown /api path with 404 as JSON", async () => {
    const daemon = await start();
    for (const path of ["/api", "/api/nope", "/api/status/extra"]) {
      const r = await fetch(`${daemon.pageUrl}${path}`);
      expect(r.status).toBe(404);
      expect(r.headers.get("content-type")).toMatch(/^application\/json/);
      expect(await r.json()).toEqual({ error: "Not found" });
    }
  });

  it("sends the security headers and no CORS headers, on answers and refusals alike", async () => {
    const daemon = await start();
    const ok = await send(`${daemon.pageUrl}/api/status`, { headers: { Host: new URL(daemon.pageUrl!).host, Origin: "http://evil.example" } });
    const refused = await send(`${daemon.pageUrl}/api/status`, { headers: { Host: "evil.example" } });
    for (const r of [ok, refused]) {
      expect(r.headers["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
      expect(r.headers["x-frame-options"]).toBe("DENY");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(Object.keys(r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    }
    expect(CONTENT_SECURITY_POLICY).toMatch(/script-src 'self'/);
    expect(CONTENT_SECURITY_POLICY).toMatch(/img-src 'self'/);
    expect(CONTENT_SECURITY_POLICY).toMatch(/frame-ancestors 'none'/);
  });

  describe("protection", () => {
    let url: string;
    let host: string;
    beforeEach(async () => {
      url = (await start()).pageUrl!;
      host = new URL(url).host;
    });

    it.each([
      ["127.0.0.1:<port>", (h: string) => h, 200],
      ["localhost:<port>", (h: string) => h.replace("127.0.0.1", "localhost"), 200],
      ["another name", () => "evil.example", 403],
      ["another name on the port", (h: string) => h.replace("127.0.0.1", "evil.example"), 403],
      ["another port", () => "127.0.0.1:1", 403],
      ["no port", () => "127.0.0.1", 403],
    ])("Host %s → %i", async (_name, hostFor, status) => {
      const r = await send(`${url}/api/status`, { headers: { Host: hostFor(host) } });
      expect(r.status).toBe(status);
      if (status === 403) expect(JSON.parse(r.body)).toEqual({ error: "This address is not served here." });
    });

    const json = { "Content-Type": "application/json" };
    it.each([
      ["a cross-site POST (Sec-Fetch-Site)", { "Sec-Fetch-Site": "cross-site", Origin: "http://evil.example", ...json }, 403],
      ["a same-site POST from another port", { "Sec-Fetch-Site": "same-site", ...json }, 403],
      ["a POST from another origin, without Sec-Fetch-Site", { Origin: "http://evil.example", ...json }, 403],
      ["a POST with neither header", { ...json }, 403],
      ["a same-origin POST that is not JSON", { "Sec-Fetch-Site": "same-origin", "Content-Type": "text/plain" }, 415],
      ["a same-origin POST with no body type", { "Sec-Fetch-Site": "same-origin" }, 415],
      ["a same-origin JSON POST (no such route)", { "Sec-Fetch-Site": "same-origin", ...json }, 404],
      ["a JSON POST from its own Origin (no such route)", { Origin: "<own>", "Content-Type": "application/json; charset=utf-8" }, 404],
    ])("%s → %i", async (_name, headers, status) => {
      const h: Record<string, string> = { Host: host, ...headers };
      if (h.Origin === "<own>") h.Origin = `http://${host}`;
      const r = await send(`${url}/api/status`, { method: "POST", headers: h, body: "{}" });
      expect(r.status).toBe(status);
    });

    // Task 215: a program that is not a browser (curl, run by a confined agent, which reaches
    // 127.0.0.1) writes whatever Host, Origin and Sec-Fetch-Site it likes. None of them proves
    // the request comes from the developer's page.
    it.each([
      ["the page's own Origin", (h: string): Record<string, string> => ({ Origin: `http://${h}` })],
      ["Sec-Fetch-Site: same-origin", (): Record<string, string> => ({ "Sec-Fetch-Site": "same-origin" })],
    ])("refuses a write by a program that only sends %s, as curl can", async (_name, forged) => {
      const r = await send(`${url}/api/settings`, {
        keyless: true,
        method: "POST",
        headers: { Host: host, ...json, ...forged(host) },
        body: JSON.stringify({ key: "permissions", value: "full", confirmed: true }),
      });
      expect(withDb((db) => core.settingValue(db, "permissions", { level: "user" }).value)).toBe("confined");
      expect(r.status).toBe(401);
      expect(JSON.parse(r.body)).toEqual({ error: NO_KEY });
    });

    it("refuses a wrong key as it does none", async () => {
      const body = JSON.stringify({ key: "permissions", value: "full", confirmed: true });
      for (const key of ["", "nope", pageKey().slice(0, -1), `${pageKey()}x`]) {
        const r = await send(`${url}/api/settings`, {
          method: "POST",
          headers: { Host: host, ...json, "Sec-Fetch-Site": "same-origin", "X-Sameboard-Key": key },
          body,
        });
        expect(r.status, key).toBe(401);
      }
      expect(withDb((db) => core.settingValue(db, "permissions", { level: "user" }).value)).toBe("confined");
    });

    it("refuses the right key under the old header X-Attn-Key alone", async () => {
      const r = await send(`${url}/api/settings`, {
        method: "POST",
        keyless: true,
        headers: { Host: host, ...json, "Sec-Fetch-Site": "same-origin", "X-Attn-Key": pageKey() },
        body: JSON.stringify({ key: "permissions", value: "full", confirmed: true }),
      });
      expect(r.status).toBe(401);
      expect(JSON.parse(r.body)).toEqual({ error: NO_KEY });
      expect(withDb((db) => core.settingValue(db, "permissions", { level: "user" }).value)).toBe("confined");
    });

    it("gives nothing of the store to a request without the key: every route under /api but the event stream", async () => {
      withDb((db) => {
        createTask(db, "Secret task", work, "investigator");
        addDoc(db, "default", "Secret doc", "secret");
      });
      const paths = [
        "/api",
        "/api/status",
        "/api/settings",
        "/api/repositories",
        "/api/types",
        "/api/types/reviewer",
        "/api/projects",
        "/api/tasks",
        "/api/tasks/1",
        "/api/dirs",
        "/api/asks",
        "/api/projects/default/docs",
        "/api/docs/1",
        "/api/nope",
      ];
      for (const path of paths) {
        const r = await send(`${url}${path}`, { keyless: true, headers: { Host: host } });
        expect(r.status, path).toBe(401);
        expect(JSON.parse(r.body), path).toEqual({ error: NO_KEY });
        expect((await send(`${url}${path}`, { headers: { Host: host } })).status, path).not.toBe(401);
      }
      // The page's files hold no data, and the stream says only that something changed.
      expect((await send(`${url}/`, { keyless: true, headers: { Host: host } })).status).not.toBe(401);
      const stream = await plainFetch(`${url}/api/events`);
      expect(stream.status).toBe(200);
      await stream.body!.cancel();
    });

    it("keeps one key per home, in a file only its owner reads, and makes a new one when the file is gone", async () => {
      const key = pageKey();
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(statSync(pageKeyPath()).mode & 0o777).toBe(0o600);
      expect(ensurePageKey()).toBe(key);
      expect(readPageKey()).toBe(key);
      expect(keyedAddress("http://127.0.0.1:1/tasks/2", key)).toBe(`http://127.0.0.1:1/tasks/2#key=${key}`);
      expect(keyedAddress("http://127.0.0.1:1", undefined)).toBe("http://127.0.0.1:1");
      rmSync(pageKeyPath());
      expect(readPageKey()).toBeUndefined();
      writeFileSync(pageKeyPath(), "not a key\n");
      expect(readPageKey()).toBeUndefined();
      const next = ensurePageKey();
      expect(next).not.toBe(key);
      expect(statSync(pageKeyPath()).mode & 0o777).toBe(0o600);
    });

    it("refuses other non-GET methods by the same rule", async () => {
      for (const method of ["PUT", "DELETE", "PATCH"]) {
        expect((await send(`${url}/api/status`, { method, headers: { Host: host }, body: "{}" })).status).toBe(403);
      }
    });
  });

  it("serves the built page's files, and index.html for any other GET outside /api", async () => {
    const web = join(home, "web");
    mkdirSync(join(web, "assets"), { recursive: true });
    writeFileSync(join(web, "index.html"), "<!doctype html><title>Switch</title>");
    writeFileSync(join(web, "assets", "app.js"), "console.log(1)");
    const db = openDatabase();
    const page: PageListener = await startPageListener(db, {
    key: pageKey(),
      port: 0,
      home,
      build: BUILD,
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      watch: openDatabase(),
      webRoot: web,
    });
    closers.push(() => db.close(), () => page.close());

    const js = await fetch(`${page.url}/assets/app.js`);
    expect(js.headers.get("content-type")).toMatch(/javascript/);
    expect(await js.text()).toBe("console.log(1)");
    for (const path of ["/", "/tasks/42", "/assets/missing.js"]) {
      const r = await fetch(`${page.url}${path}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await r.text()).toBe("<!doctype html><title>Switch</title>");
    }
    expect((await fetch(`${page.url}/api/nope`)).status).toBe(404);
  });

  it("takes its port from SAMEBOARD_PORT, else 4747", async () => {
    delete process.env.SAMEBOARD_PORT;
    expect(pagePortFrom()).toBe(DEFAULT_PAGE_PORT);
    expect(DEFAULT_PAGE_PORT).toBe(4747);
    expect(pagePortFrom("")).toBe(4747);
    process.env.SWITCH_PORT = "4899"; // the old name is not read
    expect(pagePortFrom()).toBe(4747);
    delete process.env.SWITCH_PORT;
    expect(pagePortFrom("4899")).toBe(4899);
    expect(pagePortFrom("0")).toBe(0);
    for (const bad of ["-1", "65536", "80a", "4.5", " 80"]) expect(() => pagePortFrom(bad)).toThrow(PagePortError);

    const port = await freePort();
    process.env.SAMEBOARD_PORT = String(port);
    const daemon = await start();
    expect(daemon.pageUrl).toBe(`http://127.0.0.1:${port}`);
    expect((await fetch(`http://127.0.0.1:${port}/api/status`)).status).toBe(200);
  });

  it("still starts and runs agents when the port is taken, and says why the page is missing", async () => {
    const taken: Server = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => taken.close(resolve)));
    const { port } = taken.address() as AddressInfo;
    process.env.SAMEBOARD_PORT = String(port);

    const daemon = await start();
    expect(daemon.pageUrl).toBeUndefined();
    expect(lines).toContainEqual(expect.stringContaining(`Page not available: port ${port} is in use`));
    expect(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"))).toMatchObject({
      pageError: `port ${port} is in use`,
    });
    expect(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8")).pageUrl).toBeUndefined();

    withDb((db) => readyTask(db, createTask(db, "still runs", work, "investigator", undefined, "backlog").id));
    await until(() => withDb((db) => listTasks(db, { all: true })[0]!.state === "failed"), "the agent to run");
  });
});

describe("watchDatabase", () => {
  it("sees commits made through any connection but its own: the daemon's and the CLI's alike", async () => {
    const daemonDb = openDatabase();
    const cliDb = openDatabase();
    const watcher = openDatabase();
    let changes = 0;
    const stop = watchDatabase(watcher, () => changes++, 10);
    closers.push(() => {
      stop();
      for (const db of [daemonDb, cliDb, watcher]) db.close();
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(changes).toBe(0);
    createTask(daemonDb, "the daemon's write", work, "investigator");
    await until(() => changes === 1, "the daemon's write");
    createTask(cliDb, "the CLI's write", work, "investigator");
    await until(() => changes === 2, "the CLI's write");
    // Its own commits do not move data_version: that is why it needs a connection of its own.
    createTask(watcher, "the watcher's write", work, "investigator");
    await new Promise((r) => setTimeout(r, 100));
    expect(changes).toBe(2);
  });
});

describe("the board's API", () => {
  /** Three projects (one archived) and tasks in several states; returns the ids by name. */
  function fixture() {
    return withDb((db) => {
      addProject(db, "demo");
      addProject(db, "old");
      const repo = join(work, "my-repo");
      // Marked as a git repository: the core only looks for .git, and a builder needs one.
      mkdirSync(join(repo, ".git"), { recursive: true });
      const ids = {
        backlog: createTask(db, "# Waiting in the backlog\n\nwith more below", repo, "builder", "haiku", "backlog", "demo").id,
        other: createTask(db, "In the default project", work, "investigator", undefined, "backlog").id,
        done: createTask(db, "Finished", work, "investigator", undefined, "backlog", "demo").id,
        dropped: createTask(db, "Abandoned", work, "investigator", undefined, "backlog").id,
        archived: createTask(db, "In an archived project", work, "investigator", undefined, "backlog", "old").id,
      };
      closeTask(db, ids.done, "done");
      closeTask(db, ids.dropped, "dropped");
      closeTask(db, ids.archived, "done");
      archiveProject(db, "old");
      return ids;
    });
  }
  const get = async (url: string) => {
    const response = await fetch(url);
    return { status: response.status, body: await response.json() };
  };
  const ids = (body: { id: number }[]) => body.map((t) => t.id);

  it("answers GET /api/projects with the active projects, in the order they were created", async () => {
    const daemon = await start();
    fixture();
    expect(await get(`${daemon.pageUrl}/api/projects`)).toEqual({
      status: 200,
      body: [
        { name: "default", isDefault: true, openTasks: 1 },
        { name: "demo", isDefault: false, openTasks: 1 },
      ],
    });
  });

  it("says on its card and in full that a task is triage", async () => {
    const daemon = await start();
    const made = fixture();
    const id = withDb((db) => fileTriageTask(db, made.backlog, "README has a typo", "investigator").id);
    const cards = (await get(`${daemon.pageUrl}/api/tasks?project=demo`)).body as TaskCard[];
    const filedBy = { id: made.backlog, project: "demo" };
    expect(cards.map((c) => [c.id, c.triage, c.filedBy])).toEqual([[made.backlog, false, null], [id, true, filedBy]]);
    expect((await get(`${daemon.pageUrl}/api/tasks/${id}`)).body).toMatchObject({ id, state: "backlog", triage: true, filedBy });
  });

  it("says on its card and in full the model a task runs on: its own, else the one the settings choose, and where it comes from", async () => {
    const daemon = await start();
    const made = fixture();
    withDb((db) => core.setSetting(db, "model", "opus", { level: "project", project: "demo" }));
    const own = { modelUsed: "haiku", modelFrom: null };
    const chosen = { modelUsed: "opus", modelFrom: "project demo" };
    const cards = (await get(`${daemon.pageUrl}/api/tasks`)).body as TaskCard[];
    const other = cards.find((c) => c.id === made.other)!;
    expect(other).toMatchObject({ model: null, modelUsed: null, modelFrom: null });
    const inDemo = withDb((db) => core.createTask(db, "Chosen by the project", work, "investigator", undefined, "backlog", "demo").id);
    expect((await get(`${daemon.pageUrl}/api/tasks/${made.backlog}`)).body).toMatchObject({ model: "haiku", ...own });
    expect((await get(`${daemon.pageUrl}/api/tasks/${inDemo}`)).body).toMatchObject({ model: null, ...chosen });
    const after = (await get(`${daemon.pageUrl}/api/tasks?project=demo`)).body as TaskCard[];
    expect(after.find((c) => c.id === inDemo)).toMatchObject({ model: null, ...chosen });
    expect(after.find((c) => c.id === made.backlog)).toMatchObject({ model: "haiku", ...own });
  });

  it("says in full the rules a task's agent is told, through taskRules, each with its level, under the key; none for a human task", async () => {
    const daemon = await start();
    const made = fixture();
    const human = withDb((db) => {
      core.setSetting(db, "rules", "Never mention sameboard outside it", { level: "user" });
      core.setSetting(db, "rules", "Write pull requests in English", { level: "project", project: "demo" });
      core.setSetting(db, "rules", "Use conventional commits", { level: "repository", repository: "acme/demo" });
      core.recordRepository(db, made.backlog, "acme/demo");
      return core.createTask(db, "Mine", work, "human", undefined, "backlog", "demo").id;
    });
    expect((await get(`${daemon.pageUrl}/api/tasks/${made.backlog}`)).body).toMatchObject({
      rules: [
        { rule: "Never mention sameboard outside it", from: "user" },
        { rule: "Write pull requests in English", from: "project demo" },
        { rule: "Use conventional commits", from: "repository acme/demo" },
      ],
    });
    expect(((await get(`${daemon.pageUrl}/api/tasks/${made.backlog}`)).body as TaskDetail).rules).toEqual(
      withDb((db) => core.taskRules(db, getTask(db, made.backlog)).map((r) => ({ rule: r.entry, from: core.originText(r.origin) }))),
    );
    expect((await get(`${daemon.pageUrl}/api/tasks/${human}`)).body).toMatchObject({ rules: [] });
    expect((await plainFetch(`${daemon.pageUrl}/api/tasks/${made.backlog}`)).status).toBe(401);
  });

  it("says on its card and in full the level each task runs at: the one recorded, else the setting it would start with (ADR 0013)", async () => {
    const daemon = await start();
    const made = fixture();
    const recorded = withDb((db) => {
      core.setSetting(db, "permissions", "full", { level: "project", project: "demo" }, { confirmed: true });
      // Started confined before the project was set to full: it keeps its level (m4).
      const id = createTask(db, "Started confined", work, "investigator", undefined, "backlog", "demo").id;
      core.recordPermissions(db, id, "confined");
      return id;
    });
    const cards = (await get(`${daemon.pageUrl}/api/tasks?project=demo`)).body as TaskCard[];
    expect(cards.map((c) => [c.id, c.permissions])).toEqual([[made.backlog, "full"], [recorded, "confined"]]);
    const others = (await get(`${daemon.pageUrl}/api/tasks?project=default`)).body as TaskCard[];
    expect(others.map((c) => [c.id, c.permissions])).toEqual([[made.other, "confined"]]);
    expect(((await get(`${daemon.pageUrl}/api/tasks/${made.backlog}`)).body as TaskDetail).permissions).toBe("full");
    expect(((await get(`${daemon.pageUrl}/api/tasks/${made.other}`)).body as TaskDetail).permissions).toBe("confined");
    expect(((await get(`${daemon.pageUrl}/api/tasks/${recorded}`)).body as TaskDetail).permissions).toBe("confined");
  });

  it("says how often a triage task was seen, on its card and in full, and marks each sighting in its conversation", async () => {
    const daemon = await start();
    const made = fixture();
    const id = withDb((db) => {
      const filed = fileTriageTask(db, made.backlog, "README has a typo", "investigator").id;
      addSighting(db, made.other, filed, "Seen again on main.");
      return filed;
    });
    const cards = (await get(`${daemon.pageUrl}/api/tasks?project=demo`)).body as TaskCard[];
    expect(cards.map((c) => [c.id, c.seen])).toEqual(cards.map((c) => [c.id, c.id === id ? 2 : 0]));
    const detail = (await get(`${daemon.pageUrl}/api/tasks/${id}`)).body as TaskDetail;
    expect(detail.seen).toBe(2);
    expect(detail.conversation).toMatchObject([{ kind: "note", text: "Seen again on main.", seenBy: { id: made.other, project: "default" } }]);
  });

  it("names the task that filed a triage task when it is closed and in another project, and no creator of a task that is not triage", async () => {
    const daemon = await start();
    const made = fixture();
    const [triage, plain] = withDb((db) => {
      const filed = fileTriageTask(db, made.backlog, "README has a typo", "investigator").id;
      const created = createTaskForAgent(db, made.backlog, { type: "investigator", description: "Follow-up" }).id;
      closeTask(db, made.backlog, "done");
      moveTask(db, made.backlog, "default");
      return [filed, created];
    });
    const cards = (await get(`${daemon.pageUrl}/api/tasks?project=demo`)).body as TaskCard[];
    const filedBy = { id: made.backlog, project: "default" };
    expect(cards.map((c) => [c.id, c.filedBy])).toEqual([[triage, filedBy], [plain, null]]);
    expect((await get(`${daemon.pageUrl}/api/tasks/${triage}`)).body).toMatchObject({ filedBy });
    expect((await get(`${daemon.pageUrl}/api/tasks/${plain}`)).body).toMatchObject({ filedBy: null });
  });

  it("says what holds a task on its card, and in full what it depends on and what needs it", async () => {
    const daemon = await start();
    const ids = withDb((db) => {
      addProject(db, "demo");
      const base = createTask(db, "# The base\n\nmore", work, "investigator", undefined, "backlog", "demo").id;
      const met = createTask(db, "Already done", work, "investigator", undefined, "backlog").id;
      closeTask(db, met, "done");
      const held = createTask(db, "Held", work, "investigator", undefined, "ready", undefined, [base, met]).id;
      const waiting = createTask(db, "In the backlog", work, "investigator", undefined, "backlog", undefined, [base]).id;
      return { base, met, held, waiting };
    });
    const ref = (id: number, project: string, state: string, title: string) => ({ id, project, state, title });
    const base = ref(ids.base, "demo", "backlog", "The base");

    const cards = (await get(`${daemon.pageUrl}/api/tasks`)).body as { id: number; heldBy: unknown[] }[];
    expect(cards.map((c) => [c.id, c.heldBy])).toEqual([[ids.base, []], [ids.held, [base]], [ids.waiting, []]]);

    expect((await get(`${daemon.pageUrl}/api/tasks/${ids.held}`)).body).toMatchObject({
      dependsOn: [base, ref(ids.met, "default", "done", "Already done")],
      neededBy: [],
      heldBy: [base],
    });
    expect((await get(`${daemon.pageUrl}/api/tasks/${ids.base}`)).body).toMatchObject({
      dependsOn: [],
      neededBy: [ref(ids.held, "default", "ready", "Held"), ref(ids.waiting, "default", "backlog", "In the backlog")],
      heldBy: [],
    });
    // A Backlog task depends on the base and is not held by it.
    expect((await get(`${daemon.pageUrl}/api/tasks/${ids.waiting}`)).body).toMatchObject({ dependsOn: [base], heldBy: [] });
  });

  it("answers GET /api/tasks with every active project's open tasks, each as its card", async () => {
    const daemon = await start();
    const made = fixture();
    const { status, body } = await get(`${daemon.pageUrl}/api/tasks`);
    expect(status).toBe(200);
    const since = withDb((db) => getTask(db, made.backlog).stateSince);
    expect(body).toEqual([
      {
        id: made.backlog,
        project: "demo",
        state: "backlog",
        title: "Waiting in the backlog",
        folder: "my-repo",
        model: "haiku",
        modelUsed: "haiku",
        modelFrom: null,
        stateSince: since,
        type: "builder",
        developer: false,
        waitedForBy: [],
        priority: "medium",
        triage: false,
        filedBy: null,
        seen: 0,
        heldBy: [],
        dirChangeable: true,
        approved: false,
        withLead: null,
        leadWaiting: false,
        dropLanes: ["ready", "done", "dropped"],
        lead: null,
        slicesDone: null,
        mergeQueue: null, mergePlace: null, permissions: "confined",
      },
      {
        id: made.other,
        project: "default",
        state: "backlog",
        title: "In the default project",
        folder: "work",
        model: null,
        modelUsed: null,
        modelFrom: null,
        stateSince: expect.any(String),
        type: "investigator",
        developer: false,
        waitedForBy: [],
        priority: "medium",
        triage: false,
        filedBy: null,
        seen: 0,
        heldBy: [],
        dirChangeable: true,
        approved: false,
        withLead: null,
        leadWaiting: false,
        dropLanes: ["ready", "done", "dropped"],
        lead: null,
        slicesDone: null,
        mergeQueue: null, mergePlace: null, permissions: "confined",
      },
    ]);
  });

  it("adds Done and Dropped with closed=1, still without archived projects", async () => {
    const daemon = await start();
    const made = fixture();
    const { body } = await get(`${daemon.pageUrl}/api/tasks?closed=1`);
    expect(ids(body)).toEqual([made.backlog, made.other, made.done, made.dropped]);
    expect(body.map((t: { state: string }) => t.state)).toEqual(["backlog", "backlog", "done", "dropped"]);
  });

  it("keeps to one project with project=<name>, with and without closed", async () => {
    const daemon = await start();
    const made = fixture();
    expect(ids((await get(`${daemon.pageUrl}/api/tasks?project=demo`)).body)).toEqual([made.backlog]);
    expect(ids((await get(`${daemon.pageUrl}/api/tasks?project=demo&closed=1`)).body)).toEqual([made.backlog, made.done]);
    expect(ids((await get(`${daemon.pageUrl}/api/tasks?project=default`)).body)).toEqual([made.other]);
    expect(ids((await get(`${daemon.pageUrl}/api/tasks?project=default&closed=1`)).body)).toEqual([
      made.other,
      made.dropped,
    ]);
  });

  it("answers an empty list for a project without tasks, and 404 for a project that does not exist", async () => {
    const daemon = await start();
    withDb((db) => addProject(db, "empty"));
    expect(await get(`${daemon.pageUrl}/api/tasks?project=empty`)).toEqual({ status: 200, body: [] });
    expect(await get(`${daemon.pageUrl}/api/tasks?project=nope`)).toEqual({
      status: 404,
      body: { error: "There is no project named nope." },
    });
  });

  it("follows a task through its states, the time it entered each one moving along", async () => {
    const daemon = await start();
    const id = withDb((db) => createTask(db, "later", work, "investigator", undefined, "backlog").id);
    const first = (await get(`${daemon.pageUrl}/api/tasks`)).body[0];
    expect(first).toMatchObject({ id, state: "backlog" });
    await new Promise((r) => setTimeout(r, 5));
    withDb((db) => closeTask(db, id, "done"));
    expect((await get(`${daemon.pageUrl}/api/tasks`)).body).toEqual([]);
    const closed = (await get(`${daemon.pageUrl}/api/tasks?closed=1`)).body[0];
    expect(closed).toMatchObject({ id, state: "done" });
    expect(Date.parse(closed.stateSince)).toBeGreaterThan(Date.parse(first.stateSince));
  });

  it("has no other route that changes anything: every method but GET on the board's routes is refused, POST /api/tasks and /api/projects aside", async () => {
    const daemon = await start();
    for (const path of ["/api/tasks", "/api/projects", "/api/dirs"]) {
      for (const method of path === "/api/dirs" ? ["POST", "PUT", "PATCH", "DELETE"] : ["PUT", "PATCH", "DELETE"]) {
        const response = await fetch(`${daemon.pageUrl}${path}`, {
          method,
          headers: { "Content-Type": "application/json", Origin: daemon.pageUrl!, "Sec-Fetch-Site": "same-origin" },
          body: "{}",
        });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
    expect(withDb((db) => listTasks(db, { all: true }))).toEqual([]);
    expect(withDb((db) => listProjects(db, { all: true })).map((p) => p.name)).toEqual(["default"]);
  });
});

describe("the task's API", () => {
  const get = async (url: string) => {
    const response = await fetch(url);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  const DESCRIPTION = "# Fruit\n\nAsk me **apples or pears**.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>";

  it("answers GET /api/tasks/<number> with everything about the task: asks answered and open, docs, pull requests", async () => {
    const id = withDb((db) => {
      addProject(db, "demo");
      // Marked as a git repository: the task is a builder, which opens a pull request.
      mkdirSync(join(work, ".git"));
      const other = createTask(db, "Another task", work, "investigator", undefined, "backlog", "demo").id;
      addDoc(db, { task: other }, "Not mine", "another task's doc");
      addDoc(db, { project: "demo" }, "Project doc", "the project's own doc");
      const id = createTask(db, DESCRIPTION, work, "builder", "haiku", "ready", "demo").id;
      expect(claimNextReadyTask(db)?.id).toBe(id);
      recordWorktree(db, id, join(home, "worktrees", `task-${id}`), `switch/task-${id}`);
      const first = askDeveloper(db, id, "Apples or **pears**?");
      answerQuestion(db, first.id, "pears");
      expect(claimNextReadyTask(db)?.id).toBe(id);
      writeAgentDoc(db, id, "task", "Plan", "## Steps\n\n1. Write the file");
      registerPullRequest(db, id, "https://github.com/acme/fruit/pull/7");
      addNote(db, id, "Writing the **file** now.");
      askDeveloper(db, id, "Done: see the pull request.", "handback");
      return id;
    });
    const url = await serve();
    const { status, body } = await get(`${url}/api/tasks/${id}`);
    expect(status).toBe(200);
    expect(body).toEqual({
      id,
      project: "demo",
      state: "attention",
      stateSince: expect.any(String),
      type: "builder",
      developer: false,
      priority: "medium",
      triage: false,
      filedBy: null,
      seen: 0,
      dependsOn: [],
      neededBy: [],
      heldBy: [],
      approved: false,
      withLead: null,
      leadWaiting: false,
      lead: null,
      slices: [],
      dismissal: null,
      usage: null,
      usageModels: [],
      createdAt: expect.any(String),
      title: "Fruit",
      givenTitle: null,
      description: DESCRIPTION,
      dir: work,
      dirChangeable: false,
      worktree: join(home, "worktrees", `task-${id}`),
      branch: `switch/task-${id}`,
      model: "haiku",
      modelUsed: "haiku",
      modelFrom: null,
      // Claimed here with no level recorded, as a task started before confinement: full (m6).
      permissions: "full",
      rules: [],
      failureReason: null,
      limitHold: null,
      situation: "question",
      conversation: [
        {
          id: expect.any(Number),
          kind: "question",
          label: `${id}-1`,
          askKind: "question",
          text: "Apples or **pears**?",
          decisions: [],
          createdAt: expect.any(String),
          attachments: [],
          status: "answered",
          passedAt: null,
          recommendation: null,
          passedBySameboard: false,
        },
        {
          id: expect.any(Number),
          kind: "developer",
          text: "pears",
          createdAt: expect.any(String),
          attachments: [],
          answers: `${id}-1`,
          answeredBy: null,
          automatic: false,
          urgent: false,
          handedOver: true,
          handedOverAt: null,
        },
        { id: expect.any(Number), kind: "note", text: "Writing the **file** now.", createdAt: expect.any(String), attachments: [], seenBy: null },
        {
          id: expect.any(Number),
          kind: "question",
          label: `${id}-2`,
          askKind: "handback",
          text: "Done: see the pull request.",
          decisions: [],
          createdAt: expect.any(String),
          attachments: [],
          status: "waiting",
          passedAt: null,
          recommendation: null,
          passedBySameboard: false,
        },
      ],
      docs: [
        { id: expect.any(Number), title: "Plan", body: "## Steps\n\n1. Write the file", writtenBy: "agent", updatedAt: expect.any(String) },
      ],
      pullRequests: [{ url: "https://github.com/acme/fruit/pull/7", number: 7, state: "open", head: null, approvedHead: null, approvedAt: null, queue: null }],
    });
    for (const time of [body.stateSince, body.createdAt, body.conversation[1].createdAt]) {
      expect(new Date(time).toISOString()).toBe(time);
    }
      // The queue gives the hand-back the same pull requests, which the Attention screen approves from.
    expect((await get(`${url}/api/asks`)).body).toMatchObject([{ label: `${id}-2`, kind: "handback", pullRequests: body.pullRequests }]);
  });

  it("answers empty lists for a task with no ask, doc or pull request, and the reason for a Failed one", async () => {
    const id = withDb((db) => createTask(db, "Just this", work, "investigator", undefined, "backlog").id);
    const url = await serve();
    const { body } = await get(`${url}/api/tasks/${id}`);
    expect(body).toMatchObject({
      id,
      project: "default",
      state: "backlog",
      title: "Just this",
      worktree: null,
      branch: null,
      model: null,
      modelUsed: null,
      modelFrom: null,
      failureReason: null,
      situation: "notRunning",
      conversation: [],
      docs: [],
      pullRequests: [],
    });

    const failedId = withDb((db) => {
      const failedId = createTask(db, "Breaks", work, "investigator").id;
      expect(claimNextReadyTask(db)?.id).toBe(failedId);
      expect(failTask(db, failedId, "exited without asking")).toBe(true);
      return failedId;
    });
    expect((await get(`${url}/api/tasks/${failedId}`)).body).toMatchObject({
      state: "failed",
      failureReason: "exited without asking",
    });
  });

  it("answers 404 as JSON for a number that is no task, and for anything that is not a number", async () => {
    const id = withDb((db) => createTask(db, "The only task", work, "investigator", undefined, "backlog").id);
    const url = await serve();
    expect(await get(`${url}/api/tasks/999`)).toEqual({ status: 404, body: { error: "No such task: 999" } });
    for (const text of ["0", "-1", "1.5", "abc", `${id}x`, "99999999999999999999"]) {
      expect((await get(`${url}/api/tasks/${text}`)).status, text).toBe(404);
    }
    expect((await get(`${url}/api/tasks/${id}`)).status).toBe(200);
  });

  it("follows the task: a new ask and its answer show on the next read, after a changed event", async () => {
    const id = withDb((db) => {
      const id = createTask(db, "Ask me", work, "investigator").id;
      claimNextReadyTask(db);
      return id;
    });
    const url = await serve();
    const events = await listen(url);
    await events.next("build");
    const ask = withDb((db) => askDeveloper(db, id, "Which one?"));
    await events.next("changed");
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({
      state: "attention",
      situation: "question",
      conversation: [{ kind: "question", label: `${id}-1`, status: "waiting" }],
    });
    withDb((db) => answerQuestion(db, ask.id, "this one"));
    await events.next("changed");
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({
      state: "ready",
      situation: "notRunning",
      conversation: [
        { kind: "question", label: `${id}-1`, status: "answered" },
        { kind: "developer", text: "this one", answers: `${id}-1`, handedOver: false, handedOverAt: null },
      ],
    });
  });

  it("has no route that changes anything", async () => {
    const id = withDb((db) => createTask(db, "Untouched", work, "investigator", undefined, "backlog").id);
    const url = await serve();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${url}/api/tasks/${id}`, {
        method,
        headers: { "Content-Type": "application/json", Origin: url, "Sec-Fetch-Site": "same-origin" },
        body: "{}",
      });
      expect(response.status, method).toBe(404);
    }
    expect(withDb((db) => getTask(db, id))).toMatchObject({ state: "backlog", description: "Untouched" });
  });
});

describe("the attention queue's API", () => {
  /** A task whose agent has asked `question`: in Attention, with one open ask. Returns the task's id. */
  function asking(db: DatabaseSync, question: string, description = "A task", project?: string): number {
    const id = createTask(db, description, work, "investigator", undefined, "ready", project).id;
    expect(claimNextReadyTask(db)?.id).toBe(id);
    askDeveloper(db, id, question);
    return id;
  }
  const get = async (url: string) => {
    const response = await fetch(url);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  /** A request as the page itself sends it: same origin, a JSON body. */
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  /** What a write could change: every task's state and every ask's answer. */
  const snapshot = () =>
    withDb((db) =>
      listTasks(db, { all: true }).map((t) => ({
        id: t.id,
        state: t.state,
        answers: listAsksForTask(db, t.id).map((a) => a.answer),
      })),
    );

  it("answers GET /api/asks with every ask waiting, oldest first across projects, each with its task", async () => {
    const ids = withDb((db) => {
      addProject(db, "demo");
      const first = asking(db, "Tea or **coffee**?", "# Drinks\n\nAsk me.", "demo");
      const second = asking(db, "Cats or dogs?", "Pets");
      const answered = asking(db, "Answered already", "Answered");
      const closed = asking(db, "Never answered", "Closed with its ask open");
      // Only now: an answered task is Ready again, and `asking` claims the oldest Ready task.
      answerQuestion(db, listOpenAsks(db).find((a) => a.taskId === answered)!.id, "yes");
      closeTask(db, closed, "done");
      createTask(db, "Has not asked", work, "investigator", undefined, "backlog");
      return { first, second };
    });
    const url = await serve();
    const { status, body } = await get(`${url}/api/asks`);
    expect(status).toBe(200);
    expect(body).toEqual([
      { label: `${ids.first}-1`, taskId: ids.first, project: "demo", title: "Drinks", kind: "question", passedBy: null, recommendation: null, passedBySameboard: false, question: "Tea or **coffee**?", decisions: [], attachments: [], createdAt: expect.any(String), priority: "medium", dismissal: null, pullRequests: [], docs: [] },
      { label: `${ids.second}-1`, taskId: ids.second, project: "default", title: "Pets", kind: "question", passedBy: null, recommendation: null, passedBySameboard: false, question: "Cats or dogs?", decisions: [], attachments: [], createdAt: expect.any(String), priority: "medium", dismissal: null, pullRequests: [], docs: [] },
    ]);
  });

  it("orders GET /api/asks by the task's priority, highest first, then oldest first, paused tasks among them", async () => {
    const ids = withDb((db) => {
      const low = asking(db, "Low?", "Low task");
      const medium = asking(db, "Medium?", "Medium task");
      const highest = asking(db, "Highest?", "Highest task");
      const pausedTask = (description: string): number => {
        const task = createTask(db, description, work, "investigator");
        expect(claimNextReadyTask(db)?.id).toBe(task.id);
        requestPause(db, task.id);
        pauseTask(db, task.id);
        return task.id;
      };
      const pausedHighest = pausedTask("Paused highest");
      const pausedEarly = pausedTask("Paused early");
      const pausedLate = pausedTask("Paused late");
      editTask(db, low, { priority: "low" });
      editTask(db, highest, { priority: "highest" });
      editTask(db, pausedHighest, { priority: "highest" });
      // Times fixed on purpose: at equal priority a pause before the ask comes before it, one after comes after.
      const at = (minute: number) => `2026-12-01T10:0${minute}:00.000Z`;
      db.prepare("UPDATE messages SET created_at = ? WHERE task_id = ?").run(at(3), highest);
      db.prepare("UPDATE tasks SET state_since = ? WHERE id = ?").run(at(5), pausedHighest);
      db.prepare("UPDATE tasks SET state_since = ? WHERE id = ?").run(at(1), pausedEarly);
      db.prepare("UPDATE messages SET created_at = ? WHERE task_id = ?").run(at(2), medium);
      db.prepare("UPDATE tasks SET state_since = ? WHERE id = ?").run(at(4), pausedLate);
      db.prepare("UPDATE messages SET created_at = ? WHERE task_id = ?").run(at(0), low);
      return { low, medium, highest, pausedHighest, pausedEarly, pausedLate };
    });
    const url = await serve();
    const { body } = await get(`${url}/api/asks`);
    expect(body.map((a: { taskId: number }) => a.taskId)).toEqual([
      ids.highest,
      ids.pausedHighest,
      ids.pausedEarly,
      ids.medium,
      ids.pausedLate,
      ids.low,
    ]);
    expect(body.map((a: { priority: string }) => a.priority)).toEqual(["highest", "highest", "medium", "medium", "medium", "low"]);
  });

  it("gives a paused task in the queue and on its own, without a label, and a message resumes it", async () => {
    const id = withDb((db) => {
      createTask(db, "# Fruit", work, "investigator");
      const task = claimNextReadyTask(db)!;
      requestPause(db, task.id);
      pauseTask(db, task.id);
      return task.id;
    });
    const url = await serve();
    expect((await get(`${url}/api/asks`)).body).toEqual([
      { label: null, taskId: id, project: "default", title: "Fruit", line: "Paused by you", createdAt: expect.any(String), priority: "medium", dismissal: null, docs: [] },
    ]);
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({
      state: "attention",
      situation: "paused",
      conversation: [{ kind: "system", text: "Paused by you" }],
    });
    expect(await post(`${url}/api/tasks/${id}/messages`, { text: "go on" })).toMatchObject({
      status: 200,
      body: { outcome: "resumed", id, project: "default", state: "ready", withdrawn: [] },
    });
    expect((await get(`${url}/api/asks`)).body).toEqual([]);
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({
      situation: "notRunning",
      conversation: [{ kind: "system" }, { kind: "developer", text: "go on", answers: null, handedOver: false }],
    });
  });

  it("gives each entry of GET /api/asks its own task's docs with their bodies, in the order they were made", async () => {
    const ids = withDb((db) => {
      addProject(db, "demo");
      const asked = asking(db, "Is the plan right?", "Plan me", "demo");
      const other = createTask(db, "# Fruit", work, "investigator", undefined, "ready", "demo").id;
      claimNextReadyTask(db);
      requestPause(db, other);
      pauseTask(db, other);
      const plan = addDoc(db, { task: asked }, "Plan", "## Acceptance criteria\n\n- works").id;
      const notes = addDoc(db, { task: asked }, "Notes", "more").id;
      const findings = addDoc(db, { task: other }, "Findings", "found").id;
      addDoc(db, { project: "demo" }, "Project doc", "not a task's");
      return { asked, other, plan, notes, findings };
    });
    const url = await serve();
    const doc = (id: number, title: string, body: string) => ({ id, title, body, writtenBy: "developer", updatedAt: expect.any(String) });
    expect((await get(`${url}/api/asks`)).body).toMatchObject([
      { taskId: ids.asked, docs: [doc(ids.plan, "Plan", "## Acceptance criteria\n\n- works"), doc(ids.notes, "Notes", "more")] },
      { taskId: ids.other, label: null, docs: [doc(ids.findings, "Findings", "found")] },
    ]);
  });

  it("answers an empty list when nothing is waiting", async () => {
    const url = await serve();
    expect(await get(`${url}/api/asks`)).toEqual({ status: 200, body: [] });
  });

  it("gives an ask's decisions, and still takes plain text as its answer", async () => {
    const id = withDb((db) => {
      createTask(db, "x", work, "investigator");
      const task = claimNextReadyTask(db)!;
      askDeveloper(db, task.id, "two choices", "question", TWO_DECISIONS);
      return task.id;
    });
    const url = await serve();
    expect((await get(`${url}/api/asks`)).body).toMatchObject([{ label: `${id}-1`, question: "two choices", decisions: TWO_DECISIONS }]);
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({
      conversation: [{ text: "two choices", decisions: TWO_DECISIONS, status: "waiting" }],
    });
    expect((await post(`${url}/api/tasks/${id}/messages`, { text: "in words" })).body).toMatchObject({ outcome: "answered" });
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({
      conversation: [{ decisions: TWO_DECISIONS, status: "answered" }, { text: "in words", answers: `${id}-1` }],
    });
  });

  it("gives an ask without decisions an empty list", async () => {
    const id = withDb((db) => asking(db, "Tea or coffee?"));
    const url = await serve();
    expect((await get(`${url}/api/asks`)).body).toMatchObject([{ decisions: [] }]);
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({ conversation: [{ decisions: [] }] });
  });

  describe("picks sent to POST /api/tasks/<number>/messages", () => {
    const deciding = () =>
      withDb((db) => {
        createTask(db, "x", work, "investigator");
        const task = claimNextReadyTask(db)!;
        askDeveloper(db, task.id, "two choices", "question", TWO_DECISIONS);
        return task.id;
      });
    const answerOf = (id: number) => withDb((db) => listAsksForTask(db, id)[0]!.answer);

    it.each([
      ["a pick per decision", { picks: [1, 3] }, "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: Never"],
      [
        "every recommended option, with a comment",
        { picks: "recommended", text: " go " },
        "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: When all are done\n\nComment: go",
      ],
      ["some picks beside a comment", { picks: [null, 1], text: "the first: neither" }, "2. When CI counts as failed: As soon as any one check fails\n\nComment: the first: neither"],
    ])("composes the answer in the core from %s", async (_, said, answer) => {
      const id = deciding();
      const url = await serve();
      expect(await post(`${url}/api/tasks/${id}/messages`, { ...said, ask: `${id}-1` })).toEqual({
        status: 200,
        body: { outcome: "answered", label: `${id}-1`, id, project: "default", state: "ready", withdrawn: [] },
      });
      expect(answerOf(id)).toBe(answer);
      expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({ conversation: [{ status: "answered" }, { text: answer }] });
    });

    it.each([
      ["too few picks", { picks: [1] }, 400, /2 decisions, but 1 was picked/],
      ["an option that does not exist", { picks: [1, 4] }, 400, /has no option 4/],
      ["a decision left open without a comment", { picks: [1, null] }, 400, /has no choice/],
      ["picks for another ask than the one waiting", { picks: [1, 1], ask: "1-2" }, 409, /Ask 1-2 is no longer waiting/],
      ["picks that are not numbers", { picks: ["1", "1"] }, 400, /The body is not what this address takes/],
      ["a field it does not know", { picks: [1, 1], comment: "c" }, 400, /The body is not what this address takes/],
      ["neither text nor picks", {}, 400, /The body is not what this address takes/],
    ])("refuses %s and stores nothing", async (_, said, status, error) => {
      const id = deciding();
      const url = await serve();
      const refused = await post(`${url}/api/tasks/${id}/messages`, said);
      expect(refused.status).toBe(status);
      expect((refused.body as { error: string }).error).toMatch(error);
      expect(answerOf(id)).toBeNull();
      expect(snapshot()).toMatchObject([{ id, state: "attention" }]);
    });

    it("refuses picks on a task that waits on nothing: with the ask's label as out of date, without it as nothing to pick", async () => {
      const id = withDb((db) => createTask(db, "Waiting", work, "investigator", undefined, "backlog").id);
      const url = await serve();
      expect(await post(`${url}/api/tasks/${id}/messages`, { picks: [1], ask: `${id}-1` })).toMatchObject({ status: 409 });
      expect(await post(`${url}/api/tasks/${id}/messages`, { picks: [1] })).toMatchObject({
        status: 400,
        body: { error: `default#${id} is not waiting on a question, so there is nothing to pick.` },
      });
      expect(withDb((db) => listConversation(db, id))).toEqual([]);
    });
  });

  it("answers a task waiting on a question with POST /api/tasks/<number>/messages, as sameboard task tell does", async () => {
    const id = withDb((db) => asking(db, "Tea or coffee?"));
    const url = await serve();
    const events = await listen(url);
    await events.next("build");
    const { status, body } = await post(`${url}/api/tasks/${id}/messages`, { text: "  tea\n" });
    expect(status).toBe(200);
    expect(body).toEqual({ outcome: "answered", label: `${id}-1`, id, project: "default", state: "ready", withdrawn: [] });
    expect(snapshot()).toEqual([{ id, state: "ready", answers: ["tea"] }]);
    // The page hears of its own write like of any other.
    await events.next("changed");
    expect((await get(`${url}/api/asks`)).body).toEqual([]);
  });

  it("keeps a message to a task not waiting on a question, the second message after an answer included", async () => {
    const ids = withDb((db) => ({
      asking: asking(db, "Tea or coffee?"),
      backlog: createTask(db, "Waiting", work, "investigator", undefined, "backlog").id,
    }));
    const url = await serve();
    expect((await post(`${url}/api/tasks/${ids.asking}/messages`, { text: "tea" })).body).toMatchObject({ outcome: "answered" });
    expect(await post(`${url}/api/tasks/${ids.asking}/messages`, { text: "with milk" })).toEqual({
      status: 200,
      body: { outcome: "kept", id: ids.asking, project: "default", state: "ready", withdrawn: [] },
    });
    expect(await post(`${url}/api/tasks/${ids.backlog}/messages`, { text: "later" })).toEqual({
      status: 200,
      body: { outcome: "kept", id: ids.backlog, project: "default", state: "backlog", withdrawn: [] },
    });
    expect(
      withDb((db) => listConversation(db, ids.asking).map((m) => ({ kind: m.kind, body: m.body, answer: m.answers !== null }))),
    ).toEqual([
      { kind: "question", body: "Tea or coffee?", answer: false },
      { kind: "developer", body: "tea", answer: true },
      { kind: "developer", body: "with milk", answer: false },
    ]);
    expect(snapshot().map((t) => t.state)).toEqual(["ready", "backlog"]);
  });

  it("resumes the agent with the answer: its next ask arrives in the queue", async () => {
    process.env.FAKE_AGENT_ASK = "Tea or coffee?";
    closers.push(() => delete process.env.FAKE_AGENT_ASK);
    const daemon = await start();
    const id = withDb((db) => createTask(db, "Ask me", work, "investigator").id);
    const waiting = async () => ((await get(`${daemon.pageUrl}/api/asks`)).body as { label: string }[]).map((a) => a.label);
    await until(() => withDb((db) => listOpenAsks(db)).length === 1, "the first ask");
    expect(await waiting()).toEqual([`${id}-1`]);
    expect((await post(`${daemon.pageUrl}/api/tasks/${id}/messages`, { text: "tea" })).status).toBe(200);
    await until(() => withDb((db) => listAsksForTask(db, id)).length === 2, "the second ask");
    expect(await waiting()).toEqual([`${id}-2`]);
    const runs = readFileSync(join(home, "record.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.includes('"event":"start"'))
      .map((l) => (JSON.parse(l) as { args: string[] }).args);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toContain("--resume");
    expect(runs[1]!.join("\n")).toContain("tea");
  });

  it("refuses a message with the core's own message: no such task, a closed task, empty, a body it does not take", async () => {
    const ids = withDb((db) => {
      const closed = asking(db, "Closed meanwhile");
      const open = asking(db, "Still open");
      closeTask(db, closed, "done");
      return { closed, open };
    });
    const url = await serve();
    const conversation = () => withDb((db) => [ids.closed, ids.open].map((id) => listConversation(db, id)));
    const before = { tasks: snapshot(), conversation: conversation() };
    const tell = (id: number | string, body: unknown = { text: "from the page" }) => post(`${url}/api/tasks/${id}/messages`, body);

    expect(await tell(999)).toEqual({ status: 404, body: { error: "Task 999 does not exist." } });
    for (const text of ["0", "-1", "1.5", "abc", `${ids.open}-1`]) expect((await tell(text)).status, text).toBe(404);
    expect(await tell(ids.closed)).toEqual({ status: 409, body: { error: `default#${ids.closed} is closed.` } });
    expect(await tell(ids.open, { text: "  \n" })).toEqual({
      status: 400,
      body: { error: "The message is empty. Write what the agent should know." },
    });
    for (const body of [{}, { text: 5 }, { answer: "tea" }, [], "null", '"tea"', "{not json"]) {
      expect((await tell(ids.open, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect({ tasks: snapshot(), conversation: conversation() }).toEqual(before);
  });

  it("no longer takes POST /api/asks/<label>/answer", async () => {
    const id = withDb((db) => asking(db, "Tea or coffee?"));
    const url = await serve();
    const before = snapshot();
    expect((await post(`${url}/api/asks/${id}-1/answer`, { text: "tea" })).status).toBe(404);
    expect(snapshot()).toEqual(before);
  });

  it("reopens a closed task on POST /api/tasks/<number>/reopen, previewing it first, refusing an open one and a request without the key", async () => {
    const ids = withDb((db) => {
      const base = createTask(db, "Base", work, "investigator", undefined, "backlog").id;
      closeTask(db, base, "done");
      const waits = createTask(db, "Waits", work, "investigator", undefined, "ready", undefined, [base]).id;
      const open = createTask(db, "Open", work, "investigator", undefined, "backlog").id;
      return { base, waits, open };
    });
    const url = await serve();
    const keyless = { Accept: "application/json" };
    expect((await fetch(`${url}/api/tasks/${ids.base}/reopen-preview`, { headers: { ...keyless, "X-Sameboard-Key": "another" } })).status).toBe(401);
    expect((await fetch(`${url}/api/tasks/${ids.base}/reopen`, { method: "POST", headers: { ...keyless, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "X-Sameboard-Key": "another" }, body: "{}" })).status).toBe(401);
    expect((await get(`${url}/api/tasks/${ids.base}/reopen-preview`)).body).toEqual({ heldAgain: [{ id: ids.waits, project: "default", title: "Waits" }] });
    expect(snapshot().find((t) => t.id === ids.base)!.state).toBe("done");
    expect(await post(`${url}/api/tasks/${ids.base}/reopen`, {})).toEqual({
      status: 200,
      body: { id: ids.base, project: "default", state: "backlog", heldAgain: [{ id: ids.waits, project: "default", title: "Waits" }] },
    });
    const refusal = { error: `Task ${ids.open} is in backlog, not closed; only a Done or Dropped task can be reopened.` };
    expect(await post(`${url}/api/tasks/${ids.open}/reopen`, {})).toEqual({ status: 409, body: refusal });
    expect(await get(`${url}/api/tasks/${ids.open}/reopen-preview`)).toEqual({ status: 409, body: refusal });
  });

  it("refuses to reopen a closed task whose custom type was removed, from the preview and the reopen, naming the type (ADR 0016, decision 6a)", async () => {
    const id = withDb((db) => {
      addReviewer(db);
      const task = createTask(db, "Review", work, "reviewer", undefined, "backlog").id;
      closeTask(db, task, "dropped");
      removeCustomType(db, "reviewer");
      return task;
    });
    const url = await serve();
    const refusal = { error: `Task ${id} cannot be reopened: its type "reviewer" no longer exists. Add it again with sameboard type add, then reopen the task.` };
    expect(await get(`${url}/api/tasks/${id}/reopen-preview`)).toEqual({ status: 409, body: refusal });
    expect(await post(`${url}/api/tasks/${id}/reopen`, {})).toEqual({ status: 409, body: refusal });
    expect(snapshot().find((t) => t.id === id)!.state).toBe("dropped");
  });

  it("closes a task as Done on POST /api/tasks/<number>/close, from Attention and from any state no agent works in", async () => {
    const ids = withDb((db) => ({
      asking: asking(db, "Done. Anything else?"),
      backlog: createTask(db, "Waiting", work, "investigator", undefined, "backlog").id,
    }));
    const url = await serve();
    expect(await post(`${url}/api/tasks/${ids.asking}/close`, {})).toEqual({
      status: 200,
      body: { id: ids.asking, project: "default", state: "done" },
    });
    expect((await post(`${url}/api/tasks/${ids.backlog}/close`, {})).status).toBe(200);
    expect(snapshot().map((t) => t.state)).toEqual(["done", "done"]);
    expect(withDb((db) => listConversation(db, ids.backlog).map((m) => [m.kind, m.body]))).toEqual([["system", "Closed as Done by you"]]);
    // Its ask leaves the queue, never answered.
    expect((await get(`${url}/api/asks`)).body).toEqual([]);
    expect(withDb((db) => listAsksForTask(db, ids.asking))[0]!.answer).toBeNull();
  });

  it("refuses to close with the core's own message: no such task, an agent at work, already closed", async () => {
    const ids = withDb((db) => {
      const closed = createTask(db, "Closed", work, "investigator", undefined, "backlog").id;
      closeTask(db, closed, "dropped");
      const doing = createTask(db, "Being worked on", work, "investigator").id;
      claimNextReadyTask(db);
      return { closed, doing };
    });
    const url = await serve();
    const before = snapshot();
    const close = (id: number | string, body: unknown = {}) => post(`${url}/api/tasks/${id}/close`, body);

    expect(await close(999)).toEqual({ status: 404, body: { error: "Task 999 does not exist." } });
    for (const text of ["0", "-1", "1.5", "abc"]) expect((await close(text)).status, text).toBe(404);
    expect(await close(ids.doing)).toEqual({
      status: 409,
      body: { error: `An agent is working on task ${ids.doing}; it can be closed once the agent hands it back.` },
    });
    expect(await close(ids.closed)).toEqual({
      status: 409,
      body: { error: `Task ${ids.closed} is already closed (dropped).` },
    });
    for (const body of [[], "null", "5", "{not json", { drop: "yes" }]) {
      expect((await close(ids.doing, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(snapshot()).toEqual(before);
  });

  it("answers POST /api/notify/test with what the daemon's test notification came to, and only with the page's key", async () => {
    const db = openDatabase();
    let sent = 0;
    const page = await startPageListener(db, {
      key: pageKey(),
      port: 0,
      home,
      build: BUILD,
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      testNotification: async () => ({ sent: ++sent > 0, tab: false, message: "Sent through /x" }),
      watch: openDatabase(),
      watchMs: 20,
    });
    closers.push(() => db.close(), () => page.close());
    const json = { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" };
    const keyless = await send(`${page.url}/api/notify/test`, { method: "POST", headers: json, body: "{}", keyless: true });
    expect(keyless.status).toBe(401);
    expect(sent).toBe(0);
    const reply = await send(`${page.url}/api/notify/test`, { method: "POST", headers: json, body: "{}" });
    expect({ status: reply.status, body: JSON.parse(reply.body) }).toEqual({ status: 200, body: { sent: true, tab: false, message: "Sent through /x" } });
    expect(sent).toBe(1);
  });

  it("answers POST /api/notify/next with what a tab is to show, and only with the page's key", async () => {
    const db = openDatabase();
    const notices = new BrowserNotices({ holdMs: 2000 });
    const page = await startPageListener(db, {
      key: pageKey(),
      port: 0,
      home,
      build: BUILD,
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      browserNotices: notices,
      watch: openDatabase(),
      watchMs: 20,
    });
    closers.push(() => db.close(), () => page.close());
    const json = { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" };
    const body = JSON.stringify({ tab: "t1", shown: [] });
    const keyless = await send(`${page.url}/api/notify/next`, { method: "POST", headers: json, body, keyless: true });
    expect(keyless.status).toBe(401);
    expect(notices.connected()).toBe(false);
    const crossSite = await send(`${page.url}/api/notify/next`, { method: "POST", headers: { ...json, "Sec-Fetch-Site": "cross-site" }, body });
    expect(crossSite.status).toBe(403);
    expect(notices.connected()).toBe(false);
    expect((await send(`${page.url}/api/notify/next`, { method: "POST", headers: json, body: JSON.stringify({ tab: "" , shown: [] }) })).status).toBe(400);

    const held = send(`${page.url}/api/notify/next`, { method: "POST", headers: json, body });
    await expect.poll(() => notices.connected()).toBe(true);
    const offered = notices.offer(plainNotification({ event: "test", title: "sameboard — test notification", message: "A test", pageUrl: page.url, screen: "/settings" }));
    const reply = await held;
    const [n] = (JSON.parse(reply.body) as { notifications: { id: number; path: string; tag: string; title: string }[] }).notifications;
    expect({ status: reply.status, path: n?.path, tag: n?.tag, title: n?.title }).toEqual({ status: 200, path: "/settings", tag: "test", title: "sameboard — test notification" });
    const ack = send(`${page.url}/api/notify/next`, { method: "POST", headers: json, body: JSON.stringify({ tab: "t1", shown: [n!.id] }) });
    expect(await offered).toBe(true);
    notices.close();
    expect(JSON.parse((await ack).body)).toEqual({ notifications: [] });
  });

  it("stops counting a tab as soon as the client holding POST /api/notify/next drops its connection, with no grace", async () => {
    const db = openDatabase();
    const notices = new BrowserNotices({ graceMs: 60_000 });
    const page = await startPageListener(db, {
      key: pageKey(),
      port: 0,
      home,
      build: BUILD,
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      browserNotices: notices,
      watch: openDatabase(),
      watchMs: 20,
    });
    closers.push(() => db.close(), () => page.close(), () => notices.close());
    const body = JSON.stringify({ tab: "closing", shown: [] });
    const req = request({
      host: "127.0.0.1",
      port: page.port,
      path: "/api/notify/next",
      method: "POST",
      headers: { ...keyHeader(), "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "Content-Length": Buffer.byteLength(body) },
    });
    req.on("error", () => {});
    req.end(body);
    await expect.poll(() => notices.connected()).toBe(true);
    req.destroy();
    await expect.poll(() => notices.connected(), { timeout: 2000 }).toBe(false);
  });

  it("protects both routes: a request from another site, without proof, not JSON, or for another host changes nothing", async () => {
    const id = withDb((db) => asking(db, "Tea or coffee?"));
    const url = await serve();
    const { host } = new URL(url);
    const before = snapshot();
    const routes = [
      { path: `/api/tasks/${id}/messages`, body: JSON.stringify({ text: "tea" }) },
      { path: `/api/tasks/${id}/close`, body: "{}" },
    ];
    const json = { "Content-Type": "application/json" };
    const refusals = protectionRefusals(url);
    for (const route of routes) {
      for (const { why, headers, status, error } of refusals) {
        const reply = await send(`${url}${route.path}`, { method: "POST", headers, body: route.body });
        expect({ status: reply.status, body: JSON.parse(reply.body) }, `${route.path}: ${why}`).toEqual({ status, body: { error } });
        expect(snapshot(), `${route.path}: ${why}`).toEqual(before);
      }
    }

    // The same requests with the proof pass: Sec-Fetch-Site: same-origin, or the page's own Origin
    // from a browser that sends no Sec-Fetch-Site, either way with a JSON body.
    const answered = await send(`${url}${routes[0]!.path}`, {
      method: "POST",
      headers: { ...json, "Sec-Fetch-Site": "same-origin" },
      body: routes[0]!.body,
    });
    expect(answered.status).toBe(200);
    expect(snapshot()).toEqual([{ id, state: "ready", answers: ["tea"] }]);
    const closed = await send(`${url}${routes[1]!.path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", Origin: `http://${host}` },
      body: routes[1]!.body,
    });
    expect(closed.status).toBe(200);
    expect(snapshot()).toEqual([{ id, state: "done", answers: ["tea"] }]);
  });

  it("changes nothing on GET: the write addresses answer only to POST", async () => {
    const id = withDb((db) => asking(db, "Tea or coffee?"));
    const url = await serve();
    const before = snapshot();
    for (const path of [`/api/tasks/${id}/messages`, `/api/tasks/${id}/close`]) {
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
        const response = await fetch(`${url}${path}`, {
          method,
          headers: { "Sec-Fetch-Site": "same-origin", ...(method !== "GET" && { "Content-Type": "application/json" }) },
          ...(method !== "GET" && { body: "{}" }),
        });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
    expect(snapshot()).toEqual(before);
  });
});

describe("the actions' API", () => {
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  const get = async (url: string) => {
    const response = await fetch(url);
    return { status: response.status, body: await response.json() };
  };
  /** Every task as a write could change it: number, project, state, directory, model, description, session. */
  const snapshot = () =>
    withDb((db) =>
      listTasks(db, { all: true }).map((t) => ({
        id: t.id,
        project: t.project,
        state: t.state,
        dir: t.dir,
        model: t.model,
        description: t.description,
        sessionId: t.sessionId,
      })),
    );

  describe("POST /api/tasks", () => {
    it("creates a task as sameboard task create does: in Backlog unless asked for Ready, in the project named", async () => {
      withDb((db) => addProject(db, "demo"));
      const url = await serve();
      expect(await post(`${url}/api/tasks`, { type: "investigator", description: "  # First\n\nDo it.  ", dir: work, project: "demo" })).toEqual({
        status: 200,
        body: { id: 1, project: "demo", state: "backlog" },
      });
      expect(
        (await post(`${url}/api/tasks`, { type: "investigator", description: "Second", dir: work, model: "haiku", state: "ready" })).body,
      ).toEqual({ id: 2, project: "default", state: "ready" });
      expect(snapshot()).toEqual([
        { id: 1, project: "demo", state: "backlog", dir: work, model: null, description: "# First\n\nDo it.", sessionId: null },
        { id: 2, project: "default", state: "ready", dir: work, model: "haiku", description: "Second", sessionId: null },
      ]);
    });

    it("takes a title, which names the task on the board, its page and the Attention screen; refuses one too long", async () => {
      const url = await serve();
      const long = "A sentence that goes on well past the eighty characters a title may hold, and then some more.";
      expect((await post(`${url}/api/tasks`, { type: "investigator", title: "  Short name ", description: `${long}\n\nDo it.`, dir: work })).status).toBe(200);
      expect((await post(`${url}/api/tasks`, { type: "investigator", description: `${long}\n\nDo it.`, dir: work })).status).toBe(200);
      const cards = (await get(`${url}/api/tasks`)).body as { id: number; title: string }[];
      expect(cards.map((c) => c.title)).toEqual(["Short name", `${long.slice(0, 79)}…`]);
      expect((await get(`${url}/api/tasks/1`)).body).toMatchObject({ title: "Short name", givenTitle: "Short name" });
      expect((await get(`${url}/api/tasks/2`)).body).toMatchObject({ title: `${long.slice(0, 79)}…`, givenTitle: null });
      expect(await post(`${url}/api/tasks`, { type: "investigator", title: "x".repeat(81), description: "d", dir: work })).toEqual({
        status: 400,
        body: { error: "The title has 81 characters. A task's title is one line of at most 80 characters." },
      });
      expect((await get(`${url}/api/tasks`)).body).toHaveLength(2);
    });

    it("changes and removes the title of a task with POST /api/tasks/<number>/edit, started or not", async () => {
      const url = await serve();
      await post(`${url}/api/tasks`, { type: "investigator", description: "First line\n\nrest", dir: work, state: "ready" });
      withDb((db) => claimNextReadyTask(db));
      expect((await post(`${url}/api/tasks/1/edit`, { title: "Named" })).status).toBe(200);
      expect((await get(`${url}/api/tasks/1`)).body).toMatchObject({ title: "Named", givenTitle: "Named", description: "First line\n\nrest" });
      expect((await post(`${url}/api/tasks/1/edit`, { title: "two\nlines" })).body).toEqual({
        error: "The title holds a line break. A task's title is one line of at most 80 characters.",
      });
      expect((await post(`${url}/api/tasks/1/edit`, { title: null })).status).toBe(200);
      expect((await get(`${url}/api/tasks/1`)).body).toMatchObject({ title: "First line", givenTitle: null });
    });

    it("takes a priority, by its name: Medium unless given, named on the card and the page, changed by edit; another level is refused", async () => {
      const url = await serve();
      await post(`${url}/api/tasks`, { type: "investigator", description: "Plain", dir: work });
      expect((await post(`${url}/api/tasks`, { type: "investigator", description: "Urgent", dir: work, priority: "high" })).status).toBe(200);
      const refused = { status: 400, body: { error: '"urgent" is not a priority: it is one of highest, high, medium, low, lowest.' } };
      expect(await post(`${url}/api/tasks`, { type: "investigator", description: "Bad", dir: work, priority: "urgent" })).toEqual(refused);
      expect(((await get(`${url}/api/tasks`)).body as { priority: string }[]).map((c) => c.priority)).toEqual(["medium", "high"]);
      expect((await get(`${url}/api/tasks/2`)).body).toMatchObject({ priority: "high" });
      expect((await post(`${url}/api/tasks/2/edit`, { priority: "low" })).status).toBe(200);
      expect((await get(`${url}/api/tasks/2`)).body).toMatchObject({ priority: "low" });
      expect(await post(`${url}/api/tasks/2/edit`, { priority: "urgent" })).toEqual(refused);
    });

    it("takes ~/ as the developer's home", async () => {
      const url = await serve();
      const { status, body } = await post(`${url}/api/tasks`, { type: "investigator", description: "At home", dir: "~/" });
      expect(status).toBe(200);
      expect(withDb((db) => getTask(db, body.id).dir)).toBe(homedir());
    });

    it("refuses with the core's own message and creates nothing: no description, no such directory, a file, empty model, unknown or archived project", async () => {
      withDb((db) => {
        addProject(db, "old");
        archiveProject(db, "old");
      });
      writeFileSync(join(work, "file.txt"), "");
      const url = await serve();
      const create = (body: object) => post(`${url}/api/tasks`, { type: "investigator", ...body });
      const missing = join(work, "missing");

      expect(await create({ description: "  \n", dir: work })).toEqual({
        status: 400,
        body: { error: "A task description is required" },
      });
      expect(await create({ description: "x", dir: missing })).toEqual({
        status: 400,
        body: { error: `${missing} does not exist; a task's directory must be an existing directory.` },
      });
      expect((await create({ description: "x", dir: join(work, "file.txt") })).body.error).toMatch(/is not a directory/);
      expect(await create({ description: "x", dir: "relative/path" })).toEqual({
        status: 400,
        body: { error: "relative/path: give the directory as an absolute path, starting with / or ~/." },
      });
      expect((await create({ description: "x", dir: "" })).status).toBe(400);
      expect((await create({ description: "x", dir: work, model: " " })).status).toBe(400);
      expect(await create({ description: "x", dir: work, project: "nope" })).toEqual({
        status: 404,
        body: { error: "There is no project named nope." },
      });
      expect(await create({ description: "x", dir: work, project: "old" })).toEqual({
        status: 409,
        body: { error: "Project old is archived; restore it first (sameboard project restore old)." },
      });
      for (const body of [{}, { description: "x" }, { dir: work }, { description: 5, dir: work }, { description: "x", dir: work, state: "doing" }, [], "{not json"]) {
        expect((await create(body)).status, JSON.stringify(body)).toBe(400);
      }
      expect(snapshot()).toEqual([]);
    });
  });

  describe("the type of a task", () => {
    it("lists the types on GET /api/types", async () => {
      const url = await serve();
      expect(await get(`${url}/api/types`)).toEqual({ status: 200, body: [
          { name: "builder", icon: "👷", handsBack: "a pull request", summary: null, custom: false, developer: false },
          { name: "fixer", icon: "🧑‍🚒", handsBack: "a pull request", summary: null, custom: false, developer: false },
          { name: "investigator", icon: "🕵️", handsBack: "a doc titled Findings", summary: null, custom: false, developer: false },
          { name: "designer", icon: "🧙", handsBack: "a doc titled Decision (or one whose title starts with ADR)", summary: null, custom: false, developer: false },
          { name: "lead", icon: "🧑‍✈️", handsBack: "a doc titled Brief", summary: null, custom: false, developer: false },
          { name: "human", icon: "🙋", handsBack: "nothing: you work it yourself", summary: null, custom: false, developer: true },
        ],
      });
    });

    it("reads, adds, changes and removes a custom type as `sameboard type` does, with the core's refusals as they are said", async () => {
      const url = await serve();
      const send = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${url}${path}`, {
          method,
          headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: await response.json() };
      };
      const definition = {
        name: "writer",
        summary: "Writes a draft",
        handsBack: "doc",
        docTitle: "Draft",
        phases: [{ title: "Write", text: "Write it.\n" }],
      };
      const added = await send("POST", "/api/types", definition);
      expect(added.status).toBe(201);
      expect(added.body).toMatchObject({ name: "writer", icon: "🧩", handsBack: "doc", docTitle: "Draft", opening: "" });
      // The text an agent gets is the one `type show --instructions` prints: one function.
      const stored = withDb((db) => customType(db, "writer"));
      expect(added.body.instructions).toBe(previewInstructions("writer", stored));
      expect((await send("GET", "/api/types/writer")).body).toEqual(added.body);
      expect((await get(`${url}/api/types`)).body.at(-1)).toMatchObject({ name: "writer", custom: true });

      for (const [name, why] of [
        ["new", `"new" is kept for the page's form that adds a type`],
        ["builder", `"builder" is built into sameboard`],
        ["writer", `A type named "writer" already exists.`],
      ] as const) {
        expect(await send("POST", "/api/types", { ...definition, name })).toEqual({ status: 400, body: { error: expect.stringContaining(why) } });
      }
      expect((await send("POST", "/api/types", { ...definition, name: "empty", phases: [] })).body.error).toBe("A type needs one phase at least.");
      expect((await send("POST", "/api/types", { name: "x" })).status).toBe(400);
      expect(withDb((db) => customTypes(db).map((t) => t.name))).toEqual(["writer"]);

      const changed = await send("PATCH", "/api/types/writer", { summary: "Drafts", phases: [{ title: "B", text: "b" }, { title: "A", text: "a" }] });
      expect(changed.body).toMatchObject({ summary: "Drafts", phases: [{ title: "B", text: "b" }, { title: "A", text: "a" }] });
      expect((await send("PATCH", "/api/types/nosuch", { summary: "x" })).status).toBe(404);
      expect((await send("GET", "/api/types/builder")).status).toBe(404);

      withDb((db) => createTask(db, "x", work, "writer"));
      const open = await send("DELETE", "/api/types/writer");
      expect(open.status).toBe(409);
      expect(open.body.error).toContain("open tasks have it (default#1)");
      expect(withDb((db) => customTypes(db))).toHaveLength(1);
      withDb((db) => db.exec("UPDATE tasks SET state = 'dropped'"));
      expect(await send("DELETE", "/api/types/writer")).toEqual({ status: 200, body: { removed: "writer" } });
      expect(withDb((db) => customTypes(db))).toEqual([]);
    });

    it("answers the routes that write a type only with the page's key, a JSON body and the page's origin", async () => {
      const url = await serve();
      const host = new URL(url).host;
      withDb((db) => addReviewer(db));
      for (const method of ["POST", "PATCH", "DELETE"]) {
        const path = method === "POST" ? "/api/types" : "/api/types/reviewer";
        const keyless = await send(`${url}${path}`, { method, keyless: true, headers: { Host: host, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: "{}" });
        expect(keyless.status, method).toBe(401);
        const text = await send(`${url}${path}`, { method, headers: { Host: host, "Content-Type": "text/plain", "Sec-Fetch-Site": "same-origin" }, body: "{}" });
        expect(text.status, method).toBe(415);
        const cross = await send(`${url}${path}`, { method, headers: { Host: host, "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" }, body: "{}" });
        expect(cross.status, method).toBe(403);
      }
      expect(withDb((db) => customTypes(db).map((t) => t.name))).toEqual(["reviewer"]);
    });

    it("lists the custom types after the built-in ones, marked, and one added while it serves at once", async () => {
      const url = await serve();
      expect((await get(`${url}/api/types`)).body).toHaveLength(6);
      const db = openDatabase();
      addReviewer(db);
      db.close();
      const types = (await get(`${url}/api/types`)).body;
      expect(types).toHaveLength(7);
      expect(types[6]).toEqual({ name: "reviewer", icon: "🔎", handsBack: "a doc titled Review", summary: "Reviews a pull request", custom: true, developer: false });
      // A task of it is created like any other.
      expect((await post(`${url}/api/tasks`, { description: "look", dir: work, type: "reviewer" })).status).toBe(200);
      expect((await get(`${url}/api/tasks/1`)).body.type).toBe("reviewer");
    });

    it("creates a typed task, shows the type on its card and page, and changes it until it starts", async () => {
      const repo = join(work, "repo");
      execFileSync("git", ["init", "-q", repo]);
      const url = await serve();
      expect((await post(`${url}/api/tasks`, { description: "typed", dir: repo, type: "builder" })).status).toBe(200);
      expect((await post(`${url}/api/tasks`, { type: "investigator", description: "why?", dir: work })).status).toBe(200);
      expect((await get(`${url}/api/tasks`)).body.map((t: { type: string }) => t.type)).toEqual(["builder", "investigator"]);
      expect((await get(`${url}/api/tasks/1`)).body.type).toBe("builder");
      expect((await post(`${url}/api/tasks/1/edit`, { type: "fixer" })).status).toBe(200);
      expect(withDb((db) => getTask(db, 1).type)).toBe("fixer");
      expect((await post(`${url}/api/tasks/1/edit`, { type: null })).status).toBe(400);
      expect((await post(`${url}/api/tasks/1/edit`, { type: "builder" })).status).toBe(200);
      withDb((db) => db.exec("UPDATE tasks SET started_at = '2026-12-02T00:00:00.000Z' WHERE id = 1"));
      expect(await post(`${url}/api/tasks/1/edit`, { type: "fixer" })).toEqual({
        status: 409,
        body: { error: "Task 1 has started, so its type can no longer change: its agent follows the routine the type chose." },
      });
    });

    it("changes a task's directory with POST /api/tasks/<number>/edit while it is unstarted, and says on its page whether it may", async () => {
      const repo = join(work, "repo");
      const other = join(work, "other");
      execFileSync("git", ["init", "-q", repo]);
      execFileSync("git", ["init", "-q", other]);
      const url = await serve();
      expect((await post(`${url}/api/tasks`, { description: "x", dir: repo, type: "builder" })).status).toBe(200);
      expect((await get(`${url}/api/tasks/1`)).body.dirChangeable).toBe(true);
      expect((await post(`${url}/api/tasks/1/edit`, { dir: other })).status).toBe(200);
      expect(withDb((db) => getTask(db, 1).dir)).toBe(other);
      expect(await post(`${url}/api/tasks/1/edit`, { dir: "repo" })).toEqual({
        status: 400,
        body: { error: "repo: give the directory as an absolute path, starting with / or ~/." },
      });
      expect((await post(`${url}/api/tasks/1/edit`, { dir: work })).status).toBe(400);
      withDb((db) => db.exec("UPDATE tasks SET started_at = '2026-12-02T00:00:00.000Z' WHERE id = 1"));
      expect((await get(`${url}/api/tasks/1`)).body.dirChangeable).toBe(false);
      expect(await post(`${url}/api/tasks/1/edit`, { dir: repo })).toEqual({
        status: 409,
        body: { error: "Task 1 has started or left the Backlog and Ready, so its directory can no longer change: its agent works there." },
      });
      expect(withDb((db) => getTask(db, 1).dir)).toBe(other);
    });

    it("refuses a task with no type, an unknown type and builder outside a repository with the core's message", async () => {
      const url = await serve();
      expect(await post(`${url}/api/tasks`, { description: "x", dir: work })).toEqual({
        status: 400,
        body: { error: "A task needs a type. The types are: builder, fixer, investigator, designer, lead, human." },
      });
      expect(await post(`${url}/api/tasks`, { description: "x", dir: work, type: "nonsense" })).toEqual({
        status: 400,
        body: { error: '"nonsense" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.' },
      });
      expect((await post(`${url}/api/tasks`, { description: "x", dir: work, type: "builder" })).body.error).toMatch(
        /is not in a git repository/,
      );
      expect(snapshot()).toEqual([]);
    });
  });

  describe("GET /api/dirs", () => {
    it("offers a project's directories, the most recently used first, and refuses an unknown or missing project", async () => {
      const other = join(home, "other");
      mkdirSync(other);
      withDb((db) => {
        addProject(db, "demo");
        createTask(db, "a", work, "investigator", undefined, "backlog", "demo");
        createTask(db, "b", other, "investigator", undefined, "backlog", "demo");
        createTask(db, "c", home, "investigator", undefined, "backlog");
      });
      const url = await serve();
      expect(await get(`${url}/api/dirs?project=demo`)).toEqual({ status: 200, body: [other, work] });
      expect(await get(`${url}/api/dirs?project=default`)).toEqual({ status: 200, body: [home] });
      expect(await get(`${url}/api/dirs?project=nope`)).toEqual({ status: 404, body: { error: "There is no project named nope." } });
      expect((await get(`${url}/api/dirs`)).status).toBe(400);
    });
  });

  describe("the task actions", () => {
    it("makes a Backlog task ready", async () => {
      const id = withDb((db) => createTask(db, "Waiting", work, "investigator", undefined, "backlog").id);
      const url = await serve();
      expect(await post(`${url}/api/tasks/${id}/ready`, {})).toEqual({
        status: 200,
        body: { id, project: "default", state: "ready" },
      });
    });

    it("starts a human task, puts it back to Ready and closes it, saying the type is the developer's, and refuses what the core refuses", async () => {
      const { human, agent, base } = withDb((db) => {
        const base = createTask(db, "The base", work, "investigator", undefined, "backlog").id;
        return {
          base,
          human: createTask(db, "Mine", work, "human", undefined, "ready").id,
          agent: createTask(db, "Theirs", work, "investigator", undefined, "backlog").id,
        };
      });
      const url = await serve();
      expect((await get(`${url}/api/types`)).body).toContainEqual(expect.objectContaining({ name: "human", developer: true }));
      expect(((await get(`${url}/api/types`)).body as { name: string; developer: boolean }[]).filter((t) => t.developer).map((t) => t.name)).toEqual(["human"]);
      expect((await get(`${url}/api/tasks/${human}`)).body).toMatchObject({ developer: true, state: "ready" });
      expect((await get(`${url}/api/tasks/${agent}`)).body).toMatchObject({ developer: false });
      // Ready: a second ready is refused (409), a start goes to Doing, a put back returns to Ready.
      expect((await post(`${url}/api/tasks/${human}/ready`, {})).status).toBe(409);
      expect((await post(`${url}/api/tasks/${human}/start`, {})).body).toEqual({ id: human, project: "default", state: "doing" });
      expect((await post(`${url}/api/tasks/${human}/ready`, {})).body).toEqual({ id: human, project: "default", state: "ready" });
      expect((await post(`${url}/api/tasks/${human}/start`, {})).status).toBe(200);
      // An agent's task is not started by the page, a Backlog or Doing one neither; a held human task cannot be started.
      const notHuman = await post(`${url}/api/tasks/${agent}/start`, {});
      expect(notHuman.status).toBe(409);
      expect(notHuman.body).toEqual({ error: expect.stringContaining("the daemon starts it") });
      expect((await post(`${url}/api/tasks/${human}/start`, {})).status).toBe(409);
      const held = withDb((db) => {
        const id = createTask(db, "Held", work, "human", undefined, "ready", undefined, [base]).id;
        return id;
      });
      const refused = await post(`${url}/api/tasks/${held}/start`, {});
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: expect.stringContaining("is held") });
      // Closed from Doing, as Done.
      expect((await post(`${url}/api/tasks/${human}/close`, {})).body).toEqual({ id: human, project: "default", state: "done" });
      // A model is refused for it (400), as on the CLI.
      const model = await post(`${url}/api/tasks`, { description: "x", dir: work, type: "human", model: "opus" });
      expect(model.status).toBe(400);
    });

    // Task 477 (S1 of dragging-tasks#476): back to the Backlog, and a human task started from it.
    it("puts a Ready task never started and a human task in Doing back to the Backlog, starts a human task from the Backlog, and refuses what the core refuses", async () => {
      const { agent, human, mine, base, held } = withDb((db) => {
        const base = createTask(db, "The base", work, "investigator", undefined, "backlog").id;
        return {
          base,
          agent: createTask(db, "Theirs", work, "investigator", undefined, "ready").id,
          human: createTask(db, "Mine", work, "human", undefined, "backlog").id,
          mine: createTask(db, "Mine too", work, "human", undefined, "ready").id,
          held: createTask(db, "Held", work, "human", undefined, "backlog", undefined, [base]).id,
        };
      });
      const url = await serve();
      // The cards say which Ready task never started, for the ⋯ menu.
      const cards = (await get(`${url}/api/tasks`)).body as { id: number; dirChangeable: boolean }[];
      expect(cards.find((c) => c.id === agent)).toMatchObject({ dirChangeable: true });
      expect((await post(`${url}/api/tasks/${agent}/backlog`, {})).body).toEqual({ id: agent, project: "default", state: "backlog" });
      // A human task in the Backlog starts in one move, and goes back from Doing to the Backlog.
      expect((await post(`${url}/api/tasks/${human}/start`, {})).body).toEqual({ id: human, project: "default", state: "doing" });
      expect((await post(`${url}/api/tasks/${human}/backlog`, {})).body).toEqual({ id: human, project: "default", state: "backlog" });
      expect((await post(`${url}/api/tasks/${mine}/backlog`, {})).status).toBe(200);
      // A task already in the Backlog is refused, with the core's words; so is a held start, which stays in the Backlog.
      const again = await post(`${url}/api/tasks/${agent}/backlog`, {});
      expect(again).toEqual({ status: 409, body: { error: `default#${agent} is in backlog: only a Ready task never started, or your own task in Doing, can go back to the Backlog.` } });
      const refused = await post(`${url}/api/tasks/${held}/start`, {});
      expect(refused).toEqual({ status: 409, body: { error: `default#${held} is held: it waits for default#${base} to be Done.` } });
      expect((await get(`${url}/api/tasks/${held}`)).body).toMatchObject({ state: "backlog" });
      expect((await post(`${url}/api/tasks/999/backlog`, {})).status).toBe(404);
    });

    // Task 478 (S2 of dragging-tasks#476): the moves matrix on the cards, and one route for a drop (ADR 0021).
    it("carries on each card the lanes that take it: an agent's Backlog card and a human Doing card", async () => {
      const { agent, human } = withDb((db) => ({
        agent: createTask(db, "Theirs", work, "investigator", undefined, "backlog").id,
        human: startTask(db, createTask(db, "Mine", work, "human", undefined, "ready").id).id,
      }));
      const url = await serve();
      const cards = (await get(`${url}/api/tasks`)).body as { id: number; dropLanes: string[] }[];
      expect(cards.find((c) => c.id === agent)?.dropLanes).toEqual(["ready", "done", "dropped"]);
      expect(cards.find((c) => c.id === human)?.dropLanes).toEqual(["backlog", "ready", "done", "dropped"]);
    });

    it("makes the matrix's move for a taken drop, one per kind of move, through the core's function for it", async () => {
      const ids = withDb((db) => {
        const failed = createTask(db, "Broke", work, "investigator", undefined, "ready").id;
        expect(claimNextReadyTask(db)).toMatchObject({ id: failed });
        failTask(db, failed, "it broke");
        return {
          failed,
          backlog: createTask(db, "Theirs", work, "investigator", undefined, "backlog").id,
          ready: createTask(db, "Ready", work, "investigator", undefined, "backlog").id,
          human: createTask(db, "Mine", work, "human", undefined, "backlog").id,
          done: createTask(db, "Close me", work, "investigator", undefined, "backlog").id,
          dropped: createTask(db, "Drop me", work, "investigator", undefined, "backlog").id,
        };
      });
      const url = await serve();
      const drop = (id: number, to: string) => post(`${url}/api/tasks/${id}/drop`, { to });
      expect((await drop(ids.backlog, "ready")).body).toEqual({ id: ids.backlog, project: "default", state: "ready" });
      expect((await drop(ids.backlog, "backlog")).body).toEqual({ id: ids.backlog, project: "default", state: "backlog" });
      expect((await drop(ids.human, "doing")).body).toEqual({ id: ids.human, project: "default", state: "doing" });
      expect((await drop(ids.failed, "ready")).body).toEqual({ id: ids.failed, project: "default", state: "ready" });
      expect((await drop(ids.done, "done")).body).toEqual({ id: ids.done, project: "default", state: "done" });
      expect((await drop(ids.dropped, "dropped")).body).toEqual({ id: ids.dropped, project: "default", state: "dropped" });
      // Each move wrote its core function's line: the retry is never from scratch, the session kept.
      withDb((db) => {
        expect(getTask(db, ids.failed).sessionId).not.toBeNull();
        expect(listConversation(db, ids.human).filter((m) => m.kind === "system").map((m) => m.body)).toEqual([STARTED_LINE]);
      });
    });

    it("refuses a drop the matrix refuses with its sentence, changing nothing, and a body or task it does not take", async () => {
      const ids = withDb((db) => {
        const doing = createTask(db, "At work", work, "investigator", undefined, "ready").id;
        expect(claimNextReadyTask(db)).toMatchObject({ id: doing });
        return {
          doing,
          ready: createTask(db, "Ready", work, "investigator", undefined, "ready").id,
          done: closeTask(db, createTask(db, "Done", work, "investigator", undefined, "backlog").id, "done").id,
        };
      });
      const url = await serve();
      const before = snapshot();
      const drop = (id: number, to: string) => post(`${url}/api/tasks/${id}/drop`, { to });
      expect(await drop(ids.doing, "merging")).toEqual({
        status: 409,
        body: { error: "No drop puts a task in Merging: a task is there because its pull request is approved; approve it on its page." },
      });
      expect(await drop(ids.ready, "doing")).toEqual({
        status: 409,
        body: { error: "The daemon starts an agent's task when it is Ready: no drop starts it." },
      });
      expect(await drop(ids.done, "backlog")).toEqual({ status: 409, body: { error: "A closed task is reopened on its page, never by a drop." } });
      expect(snapshot()).toEqual(before);
      expect((await drop(ids.ready, "in-review")).status).toBe(400);
      expect((await post(`${url}/api/tasks/${ids.ready}/drop`, {})).status).toBe(400);
      expect((await drop(999, "ready")).status).toBe(404);
      expect(snapshot()).toEqual(before);
    });

    // Task 397: the daemon checks a linked pull request at once, as it does one an agent registers.
    it("tells the daemon when a pull request is linked to a human task, once, and not for a refused or repeated link", async () => {
      const PR = "https://github.com/acme/widgets/pull/7";
      const human = withDb((db) => createTask(db, "Mine", work, "human", undefined, "ready").id);
      let told = 0;
      const url = await serve(() => void (told += 1));
      expect((await post(`${url}/api/tasks/${human}/link`, { url: "https://example.com/x" })).status).toBe(400);
      expect(told).toBe(0);
      expect((await post(`${url}/api/tasks/${human}/link`, { url: PR })).status).toBe(200);
      expect(told).toBe(1);
      expect((await post(`${url}/api/tasks/${human}/link`, { url: PR })).status).toBe(200);
      expect(told).toBe(1);
    });

    it("links a pull request to a human task (slice F of human-tasks#362), shown on its page, and refuses what the core refuses", async () => {
      const PR = "https://github.com/acme/widgets/pull/7";
      const { human, agent } = withDb((db) => ({
        human: createTask(db, "Mine", work, "human", undefined, "ready").id,
        agent: createTask(db, "Theirs", work, "investigator", undefined, "backlog").id,
      }));
      const url = await serve();
      expect((await post(`${url}/api/tasks/${human}/link`, { url: PR })).body).toEqual({ id: human, project: "default", state: "ready" });
      expect((await post(`${url}/api/tasks/${human}/link`, { url: PR })).status).toBe(200); // The same link again changes nothing.
      expect((await get(`${url}/api/tasks/${human}`)).body).toMatchObject({ pullRequests: [{ url: PR, number: 7, state: "open", head: null, approvedHead: null }] });
      const bad = await post(`${url}/api/tasks/${human}/link`, { url: "https://github.com/acme/widgets/issues/7" });
      expect(bad.status).toBe(400);
      expect(bad.body).toEqual({ error: expect.stringContaining("is not a pull request link") });
      const notHuman = await post(`${url}/api/tasks/${agent}/link`, { url: PR });
      expect(notHuman.status).toBe(409);
      expect(notHuman.body).toEqual({ error: "default#2 is an investigator task: its agent registers its own pull requests. sameboard task link is for a task you work yourself." });
      expect((await post(`${url}/api/tasks/${human}/link`, {})).status).toBe(400);
      withDb((db) => closeTask(db, human, "dropped"));
      expect((await post(`${url}/api/tasks/${human}/link`, { url: "https://github.com/acme/widgets/pull/8" })).status).toBe(409);
    });

    it("drops a task with drop: true", async () => {
      const id = withDb((db) => createTask(db, "Abandoned", work, "investigator", undefined, "backlog").id);
      const url = await serve();
      expect((await post(`${url}/api/tasks/${id}/close`, { drop: true })).body).toEqual({ id, project: "default", state: "dropped" });
    });

    it("retries a Failed task, keeping its session, or from scratch with fresh: true", async () => {
      const ids = withDb((db) => {
        const ids = [createTask(db, "One", work, "investigator").id, createTask(db, "Two", work, "investigator").id];
        for (const id of ids) {
          claimNextReadyTask(db);
          db.prepare("UPDATE tasks SET session_id = ? WHERE id = ?").run(`session-${id}`, id);
          failTask(db, id, "exited without asking");
        }
        return ids;
      });
      const url = await serve();
      expect((await post(`${url}/api/tasks/${ids[0]}/retry`, {})).body).toEqual({ id: ids[0], project: "default", state: "ready" });
      expect((await post(`${url}/api/tasks/${ids[1]}/retry`, { fresh: true })).body).toMatchObject({ state: "ready" });
      expect(snapshot().map((t) => t.sessionId)).toEqual([`session-${ids[0]}`, null]);
      expect(withDb((db) => getTask(db, ids[0]!).failureReason)).toBeNull();
    });

    it("moves a task to another project", async () => {
      const id = withDb((db) => {
        addProject(db, "demo");
        return createTask(db, "Moving", work, "investigator", undefined, "backlog", "demo").id;
      });
      const url = await serve();
      expect((await post(`${url}/api/tasks/${id}/move`, { project: "default" })).body).toEqual({
        id,
        project: "default",
        state: "backlog",
      });
    });

    it("changes a task's model, and clears it with null", async () => {
      const id = withDb((db) => createTask(db, "Thinking", work, "investigator", "sonnet", "backlog").id);
      const url = await serve();
      expect(await post(`${url}/api/tasks/${id}/edit`, { model: " opus " })).toEqual({
        status: 200,
        body: { id, project: "default", state: "backlog" },
      });
      expect(withDb((db) => getTask(db, id).model)).toBe("opus");
      expect((await post(`${url}/api/tasks/${id}/edit`, { model: null })).status).toBe(200);
      expect(withDb((db) => getTask(db, id).model)).toBeNull();
      withDb((db) => closeTask(db, id, "done"));
      expect(await post(`${url}/api/tasks/${id}/edit`, { model: "opus" })).toEqual({
        status: 409,
        body: { error: `Task ${id} is already closed (done).` },
      });
    });

    it("changes a task's description, alone or with its model", async () => {
      const id = withDb((db) => createTask(db, "Old", work, "investigator", "sonnet", "backlog").id);
      const url = await serve();
      expect(await post(`${url}/api/tasks/${id}/edit`, { description: " New \n" })).toEqual({
        status: 200,
        body: { id, project: "default", state: "backlog" },
      });
      expect(withDb((db) => getTask(db, id))).toMatchObject({ description: "New", model: "sonnet" });
      expect((await post(`${url}/api/tasks/${id}/edit`, { description: "Newer", model: null })).status).toBe(200);
      expect(withDb((db) => getTask(db, id))).toMatchObject({ description: "Newer", model: null });
      expect(await post(`${url}/api/tasks/${id}/edit`, { description: " " })).toEqual({
        status: 400,
        body: { error: "A task description is required" },
      });
      expect((await post(`${url}/api/tasks/${id}/edit`, { description: 5 })).status).toBe(400);
      expect(withDb((db) => getTask(db, id).description)).toBe("Newer");
    });

    describe("POST /api/tasks/<number>/dependencies", () => {
      /** Three Backlog tasks: 1 and 3 in default, 2 in demo. */
      const three = () =>
        withDb((db) => {
          addProject(db, "demo");
          for (const project of [undefined, "demo", undefined]) createTask(db, "A task", work, "investigator", undefined, "backlog", project);
        });
      const dependencies = (id: number) => withDb((db) => listDependencies(db, id).map((d) => d.id));

      it("adds by number or project#number and removes, leaving one set meanwhile elsewhere", async () => {
        three();
        const url = await serve();
        expect(await post(`${url}/api/tasks/3/dependencies`, { add: ["demo#2"] })).toEqual({
          status: 200,
          body: { id: 3, project: "default", state: "backlog" },
        });
        expect(dependencies(3)).toEqual([2]);
        withDb((db) => editTask(db, 3, { dependsOn: [1, 2] })); // from the terminal, unseen by the page
        expect((await post(`${url}/api/tasks/3/dependencies`, { remove: [2] })).status).toBe(200);
        expect(dependencies(3)).toEqual([1]);
        expect((await post(`${url}/api/tasks/3/dependencies`, { add: [" 2 ", "default#1"] })).status).toBe(200);
        expect(dependencies(3)).toEqual([1, 2]);
        // Removing what is not there changes nothing.
        expect((await post(`${url}/api/tasks/3/dependencies`, { remove: [99] })).status).toBe(200);
        expect(dependencies(3)).toEqual([1, 2]);
      });

      it("refuses, with its message and nothing changed: no such task, itself, a circle, a name that is none, another project's", async () => {
        three();
        withDb((db) => editTask(db, 3, { dependsOn: [1] }));
        const url = await serve();
        for (const [id, add, status, error] of [
          [3, "99", 404, "Task 99 does not exist."],
          [3, "3", 400, "Task 3 cannot depend on itself."],
          [1, "3", 409, "That would close a circle: default#1 depends on default#3, which depends on default#1. Nothing was changed."],
          [3, "x", 400, "x: name a task by its number or as project#number, as in 25 or default#25."],
          [3, "0", 400, "0: name a task by its number or as project#number, as in 25 or default#25."],
          [3, "", 400, "The dependency: name a task by its number or as project#number, as in 25 or default#25."],
          [3, "default#2", 400, "Task 2 is demo#2, not default#2."],
          [99, "1", 404, "Task 99 does not exist."],
        ] as const) {
          // Beside one that is accepted: none of it is applied.
          expect(await post(`${url}/api/tasks/${id}/dependencies`, { add: ["2", add] }), `${id} on ${add}`).toEqual({ status, body: { error } });
        }
        for (const body of [{}, { add: "2" }, { add: [2] }, { remove: ["1"] }, { dependsOn: [] }, "{not json"]) {
          expect((await post(`${url}/api/tasks/3/dependencies`, body)).status, JSON.stringify(body)).toBe(400);
        }
        withDb((db) => closeTask(db, 3, "done"));
        expect(await post(`${url}/api/tasks/3/dependencies`, { remove: [1] })).toEqual({
          status: 409,
          body: { error: "Task 3 is already closed (done)." },
        });
        expect([1, 2, 3].map(dependencies)).toEqual([[], [], [1]]);
      });

      it("is on the create route too: a refused dependency creates no task", async () => {
        three();
        const url = await serve();
        const create = (dependsOn: unknown) => post(`${url}/api/tasks`, { type: "investigator", description: "Next", dir: work, state: "ready", dependsOn });
        expect(await create(["99"])).toEqual({ status: 404, body: { error: "Task 99 does not exist." } });
        expect(await create(["demo#1"])).toEqual({ status: 400, body: { error: "Task 1 is default#1, not demo#1." } });
        expect((await create([1])).status).toBe(400);
        expect(snapshot()).toHaveLength(3);
        expect(await create(["1", "demo#2"])).toEqual({ status: 200, body: { id: 4, project: "default", state: "ready" } });
        expect(dependencies(4)).toEqual([1, 2]);
      });
    });

    it("refuses each action with the core's own message, and changes nothing", async () => {
      const ids = withDb((db) => {
        addProject(db, "old");
        archiveProject(db, "old");
        const ready = createTask(db, "Ready", work, "investigator").id;
        const backlog = createTask(db, "Waiting", work, "investigator", undefined, "backlog").id;
        return { ready, backlog };
      });
      const url = await serve();
      const before = snapshot();
      const act = (id: number | string, action: string, body: unknown = {}) => post(`${url}/api/tasks/${id}/${action}`, body);

      expect(await act(ids.ready, "ready")).toEqual({
        status: 409,
        body: { error: `Task ${ids.ready} is ready, not in the backlog; only a backlog task can be made ready.` },
      });
      expect(await act(ids.backlog, "retry")).toEqual({
        status: 409,
        body: { error: `Task ${ids.backlog} is backlog, not failed; only a failed task can be retried.` },
      });
      expect(await act(ids.backlog, "move", { project: "default" })).toEqual({
        status: 409,
        body: { error: `Task ${ids.backlog} is already in default.` },
      });
      expect(await act(ids.backlog, "move", { project: "old" })).toEqual({
        status: 409,
        body: { error: "Project old is archived; restore it first (sameboard project restore old)." },
      });
      expect(await act(ids.backlog, "move", { project: "nope" })).toEqual({
        status: 404,
        body: { error: "There is no project named nope." },
      });
      expect(await act(ids.backlog, "edit", { model: "  " })).toEqual({
        status: 400,
        body: { error: "A model name is required: pass --model <name>, or leave --model out." },
      });
      for (const action of ["ready", "retry", "move", "edit"]) {
        const body = action === "move" ? { project: "default" } : action === "edit" ? { model: "opus" } : {};
        expect(await act(999, action, body), action).toEqual({ status: 404, body: { error: "Task 999 does not exist." } });
        for (const text of ["0", "-1", "abc"]) expect((await act(text, action, body)).status, `${action} ${text}`).toBe(404);
      }
      for (const [action, body] of [
        ["ready", []],
        ["retry", { fresh: "yes" }],
        ["move", {}],
        ["move", { project: 5 }],
        ["move", "{not json"],
        ["edit", {}],
        ["edit", { model: 5 }],
      ] as const) {
        expect((await act(ids.backlog, action, body)).status, `${action} ${JSON.stringify(body)}`).toBe(400);
      }
      expect(snapshot()).toEqual(before);
    });
  });

  it("protects every new route: a request from another site, without proof, not JSON, or for another host changes nothing", async () => {
    const { id, base } = withDb((db) => {
      addProject(db, "demo");
      const base = createTask(db, "The base", work, "investigator", undefined, "backlog").id;
      return { base, id: createTask(db, "Waiting", work, "investigator", undefined, "backlog", undefined, [base]).id };
    });
    const url = await serve();
    const { host, port } = new URL(url);
    const before = snapshot();
    const routes = [
      { path: "/api/tasks", body: JSON.stringify({ description: "From elsewhere", dir: work, type: "investigator" }) },
      { path: `/api/tasks/${id}/ready`, body: "{}" },
      { path: `/api/tasks/${id}/close`, body: JSON.stringify({ drop: true }) },
      { path: `/api/tasks/${id}/retry`, body: "{}" },
      { path: `/api/tasks/${id}/move`, body: JSON.stringify({ project: "demo" }) },
      { path: `/api/tasks/${id}/edit`, body: JSON.stringify({ model: "opus" }) },
      { path: `/api/tasks/${id}/dependencies`, body: JSON.stringify({ remove: [base] }) },
    ];
    const json = { "Content-Type": "application/json" };
    const refusals: { why: string; headers: Record<string, string>; status: number }[] = [
      { why: "Sec-Fetch-Site: cross-site", headers: { ...json, "Sec-Fetch-Site": "cross-site", Origin: url }, status: 403 },
      { why: "Sec-Fetch-Site: same-site", headers: { ...json, "Sec-Fetch-Site": "same-site", Origin: url }, status: 403 },
      { why: "a foreign Origin", headers: { ...json, Origin: "http://evil.example" }, status: 403 },
      { why: "neither header", headers: json, status: 403 },
      { why: "a form", headers: { "Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin" }, status: 415 },
      { why: "text", headers: { "Content-Type": "text/plain", "Sec-Fetch-Site": "same-origin" }, status: 415 },
      { why: "a wrong Host", headers: { ...json, "Sec-Fetch-Site": "same-origin", Host: `evil.example:${port}` }, status: 403 },
    ];
    for (const route of routes) {
      for (const { why, headers, status } of refusals) {
        const reply = await send(`${url}${route.path}`, { method: "POST", headers, body: route.body });
        expect(reply.status, `${route.path}: ${why}`).toBe(status);
        expect(snapshot(), `${route.path}: ${why}`).toEqual(before);
        expect(withDb((db) => listDependencies(db, id)), `${route.path}: ${why}`).toHaveLength(1);
      }
    }
    // With the proof, the page's own Origin: create, then move the new task, then drop it.
    const proof = { "Content-Type": "application/json", Origin: `http://${host}` };
    expect((await send(`${url}${routes[0]!.path}`, { method: "POST", headers: proof, body: routes[0]!.body })).status).toBe(200);
    expect((await send(`${url}/api/tasks/3/move`, { method: "POST", headers: proof, body: routes[4]!.body })).status).toBe(200);
    expect((await send(`${url}/api/tasks/3/close`, { method: "POST", headers: proof, body: routes[2]!.body })).status).toBe(200);
    expect(snapshot().map((t) => [t.id, t.project, t.state])).toEqual([
      [base, "default", "backlog"],
      [id, "default", "backlog"],
      [3, "demo", "dropped"],
    ]);
  });

  it("changes nothing on GET: the action addresses answer only to POST", async () => {
    const id = withDb((db) => createTask(db, "Waiting", work, "investigator", undefined, "backlog").id);
    const url = await serve();
    const before = snapshot();
    for (const action of ["ready", "retry", "move", "edit"]) {
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
        const response = await fetch(`${url}/api/tasks/${id}/${action}`, {
          method,
          headers: { "Sec-Fetch-Site": "same-origin", ...(method !== "GET" && { "Content-Type": "application/json" }) },
          ...(method !== "GET" && { body: "{}" }),
        });
        expect(response.status, `${method} ${action}`).toBe(404);
      }
    }
    expect(snapshot()).toEqual(before);
  });
});

describe("the docs' API", () => {
  const get = async (url: string) => {
    const response = await fetch(url);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  /** A request as the page itself sends it: same origin, a JSON body. */
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  /** Every doc as stored, for proving a refused request changed nothing. */
  const snapshot = () => withDb((db) => listDocs(db).concat(listDocs(db, { project: "old" })));

  /** demo: two project docs (one by an agent) and a task doc; default: one doc; old (archived): one doc. */
  function fixture() {
    return withDb((db) => {
      addProject(db, "demo");
      addProject(db, "old");
      const task = createTask(db, "A task", work, "investigator", undefined, "backlog", "demo").id;
      const rules = addDoc(db, { project: "demo" }, "House rules", "# Rules\n\nBe kind.").id;
      const glossary = writeAgentDoc(db, task, "project", "Glossary", "- term").doc.id;
      const plan = writeAgentDoc(db, task, "task", "Plan", "1. step").doc.id;
      const elsewhere = addDoc(db, {}, "Elsewhere", "e").id;
      const archived = addDoc(db, { project: "old" }, "Old", "o").id;
      archiveProject(db, "old");
      return { task, rules, glossary, plan, elsewhere, archived };
    });
  }

  it("lists a project's docs, its own and its tasks' (each with its task), most recently written first, without bodies", async () => {
    const ids = fixture();
    const url = await serve();
    const listed = await get(`${url}/api/projects/demo/docs`);
    expect(listed.status).toBe(200);
    expect(listed.body.map((d: { id: number }) => d.id)).toEqual([ids.plan, ids.glossary, ids.rules]);
    expect(Object.keys(listed.body[0]).sort()).toEqual(["folder", "id", "task", "title", "updatedAt", "writtenBy"]);
    expect(listed.body[0]).toMatchObject({ title: "Plan", task: { id: ids.task, title: "A task" }, writtenBy: "agent" });
    expect(listed.body[1]).toMatchObject({ title: "Glossary", task: null, writtenBy: "agent" });
    expect(listed.body[2]).toMatchObject({ title: "House rules", task: null, writtenBy: "developer" });

    // Written again, it comes first.
    withDb((db) => editDoc(db, ids.rules, { body: "Be very kind." }));
    expect((await get(`${url}/api/projects/demo/docs`)).body.map((d: { id: number }) => d.id)).toEqual([
      ids.rules,
      ids.plan,
      ids.glossary,
    ]);

    expect((await get(`${url}/api/projects/default/docs`)).body.map((d: { id: number }) => d.id)).toEqual([ids.elsewhere]);
    expect(await get(`${url}/api/projects/nope/docs`)).toEqual({ status: 404, body: { error: "There is no project named nope." } });
  });

  it("gives each doc its folder, in the list and in full; an edit from the page keeps the folder", async () => {
    const ids = fixture();
    const adr = withDb((db) => addDoc(db, { project: "demo" }, "0001 Stack", "s", "adr")).id;
    const url = await serve();
    const listed = (await get(`${url}/api/projects/demo/docs`)).body as { id: number; folder: string | null }[];
    expect(listed.find((d) => d.id === adr)?.folder).toBe("adr");
    expect(listed.find((d) => d.id === ids.rules)?.folder).toBeNull();
    const one = await get(`${url}/api/docs/${adr}`);
    expect(one.body).toMatchObject({ title: "0001 Stack", folder: "adr" });
    const edited = await post(`${url}/api/docs/${adr}/edit`, { title: "0001 Stack v2", body: "s2", since: one.body.updatedAt });
    expect(edited.body).toMatchObject({ title: "0001 Stack v2", folder: "adr" });
  });

  it("shows a doc as an agent's doc_edit left it, and moves its written time", async () => {
    const ids = fixture();
    const url = await serve();
    const before = (await get(`${url}/api/docs/${ids.plan}`)).body;
    const edited = withDb((db) => core.editAgentDoc(db, ids.task, "task", "Plan", "step", "changed step"));
    const after = (await get(`${url}/api/docs/${ids.plan}`)).body;
    expect(after).toMatchObject({ id: ids.plan, body: "1. changed step", writtenBy: "agent" });
    expect(after.updatedAt).toBe(edited.updatedAt);
    expect(after.updatedAt > before.updatedAt).toBe(true);
  });

  it("reads one doc in full, a project's or a task's; 404 for a number that is no doc", async () => {
    const ids = fixture();
    const url = await serve();
    const stored = withDb((db) => getDoc(db, ids.plan));
    expect(await get(`${url}/api/docs/${ids.plan}`)).toEqual({
      status: 200,
      body: {
        id: ids.plan,
        title: "Plan",
        body: "1. step",
        project: "demo",
        taskId: ids.task,
        folder: null,
        writtenBy: "agent",
        createdAt: stored.createdAt,
        updatedAt: stored.updatedAt,
      },
    });
    expect((await get(`${url}/api/docs/${ids.rules}`)).body).toMatchObject({ taskId: null, project: "demo", body: "# Rules\n\nBe kind." });
    expect(await get(`${url}/api/docs/999`)).toEqual({ status: 404, body: { error: "Doc 999 does not exist." } });
    for (const text of ["abc", "0", "1x", "-1"]) expect((await get(`${url}/api/docs/${text}`)).status, text).toBe(404);
  });

  it("adds a project doc, written by the developer, as sameboard doc add does", async () => {
    fixture();
    const url = await serve();
    const added = await post(`${url}/api/projects/demo/docs`, { title: "  Notes ", body: "\nSome *notes*.\n" });
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ title: "Notes", body: "Some *notes*.", project: "demo", taskId: null, writtenBy: "developer" });
    expect(withDb((db) => getDoc(db, added.body.id))).toMatchObject({ title: "Notes", project: "demo" });
  });

  it("refuses a new doc with the core's own message: no such project, archived, title taken, empty title or text", async () => {
    fixture();
    const url = await serve();
    const before = snapshot();
    const add = (project: string, body: unknown) => post(`${url}/api/projects/${project}/docs`, body);
    expect(await add("nope", { title: "T", body: "b" })).toEqual({ status: 404, body: { error: "There is no project named nope." } });
    expect((await add("old", { title: "T", body: "b" })).status).toBe(409);
    expect(await add("demo", { title: "House rules", body: "again" })).toEqual({
      status: 409,
      body: { error: expect.stringMatching(/^Project demo already has a doc titled "House rules" \(doc \d+\)\.$/) },
    });
    expect(await add("demo", { title: " ", body: "b" })).toEqual({ status: 400, body: { error: "A doc title is required." } });
    expect(await add("demo", { title: "a\nb", body: "b" })).toEqual({
      status: 400,
      body: { error: "A doc title is one line; it cannot contain a line break." },
    });
    expect(await add("demo", { title: "T", body: " \n" })).toEqual({ status: 400, body: { error: "The doc is empty. Write its text." } });
    for (const body of [{}, { title: "T" }, { title: 1, body: "b" }, [], "null", "{not json"]) {
      expect((await add("demo", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(snapshot()).toEqual(before);
  });

  it("edits a doc an agent wrote, given the version the page opened; the doc is then the developer's", async () => {
    const ids = fixture();
    const url = await serve();
    const opened = (await get(`${url}/api/docs/${ids.glossary}`)).body;
    const edited = await post(`${url}/api/docs/${ids.glossary}/edit`, { title: "Terms", body: "- term\n- more", since: opened.updatedAt });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ id: ids.glossary, title: "Terms", body: "- term\n- more", writtenBy: "developer" });
    expect(edited.body.updatedAt > opened.updatedAt).toBe(true);
    expect(withDb((db) => getDoc(db, ids.glossary))).toMatchObject({ title: "Terms", writtenBy: "developer" });
  });

  it("refuses to save a doc written since the page opened it, by an agent or the CLI, keeping what they wrote", async () => {
    const ids = fixture();
    const url = await serve();
    const opened = (await get(`${url}/api/docs/${ids.glossary}`)).body;
    withDb((db) => writeAgentDoc(db, ids.task, "project", "Glossary", "the agent's"));
    const edit = { title: "Glossary", body: "mine", since: opened.updatedAt };
    expect(await post(`${url}/api/docs/${ids.glossary}/edit`, edit)).toEqual({
      status: 409,
      body: { error: `Doc ${ids.glossary} changed since you opened it (last written by an agent); your text was not saved.` },
    });
    const reopened = (await get(`${url}/api/docs/${ids.glossary}`)).body;
    withDb((db) => editDoc(db, ids.glossary, { body: "from the CLI" }));
    expect(await post(`${url}/api/docs/${ids.glossary}/edit`, { ...edit, since: reopened.updatedAt })).toEqual({
      status: 409,
      body: { error: `Doc ${ids.glossary} changed since you opened it (last written by you, elsewhere); your text was not saved.` },
    });
    expect(withDb((db) => getDoc(db, ids.glossary).body)).toBe("from the CLI");
  });

  it("refuses other edits with the core's own message: no such doc, title taken, empty, a body it does not take", async () => {
    const ids = fixture();
    const url = await serve();
    const before = snapshot();
    const since = before.find((d) => d.id === ids.rules)!.updatedAt;
    const edit = (id: number | string, body: unknown) => post(`${url}/api/docs/${id}/edit`, body);
    expect(await edit(999, { title: "T", body: "b", since })).toEqual({ status: 404, body: { error: "Doc 999 does not exist." } });
    expect((await edit("abc", { title: "T", body: "b", since })).status).toBe(404);
    expect(await edit(ids.rules, { title: "Glossary", body: "b", since })).toEqual({
      status: 409,
      body: { error: `Project demo already has a doc titled "Glossary" (doc ${ids.glossary}).` },
    });
    expect((await edit(ids.rules, { title: "", body: "b", since })).status).toBe(400);
    expect((await edit(ids.rules, { title: "T", body: "", since })).status).toBe(400);
    for (const body of [{ title: "T", body: "b" }, { title: "T", since }, {}, "{not json"]) {
      expect((await edit(ids.rules, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(snapshot()).toEqual(before);
  });

  it("deletes a doc, a project's or a task's; 404 once it is gone", async () => {
    const ids = fixture();
    const url = await serve();
    expect(await post(`${url}/api/docs/${ids.rules}/delete`, {})).toMatchObject({ status: 200, body: { id: ids.rules, title: "House rules" } });
    expect(await post(`${url}/api/docs/${ids.plan}/delete`, {})).toMatchObject({ status: 200, body: { id: ids.plan, taskId: ids.task } });
    expect(withDb((db) => listDocs(db, { project: "demo" }).map((d) => d.id))).toEqual([ids.glossary]);
    expect(await post(`${url}/api/docs/${ids.rules}/delete`, {})).toEqual({ status: 404, body: { error: `Doc ${ids.rules} does not exist.` } });
    expect((await post(`${url}/api/docs/${ids.glossary}/delete`, "{not json")).status).toBe(400);
  });

  it("follows the docs: a doc an agent writes shows on the next read, after a changed event", async () => {
    const ids = fixture();
    const url = await serve();
    const stream = await listen(url);
    await stream.next("build");
    withDb((db) => writeAgentDoc(db, ids.task, "project", "Written meanwhile", "w"));
    await stream.next("changed");
    expect((await get(`${url}/api/projects/demo/docs`)).body[0]).toMatchObject({ title: "Written meanwhile", writtenBy: "agent" });
  });

  it("protects the three write routes: a request from another site, without proof, not JSON, or for another host changes nothing", async () => {
    const ids = fixture();
    const url = await serve();
    const since = snapshot().find((d) => d.id === ids.rules)!.updatedAt;
    const routes = [
      { path: "/api/projects/demo/docs", body: JSON.stringify({ title: "New", body: "n" }) },
      { path: `/api/docs/${ids.rules}/edit`, body: JSON.stringify({ title: "House rules", body: "changed", since }) },
      { path: `/api/docs/${ids.rules}/delete`, body: "{}" },
    ];
    const before = snapshot();
    for (const route of routes) {
      for (const { why, headers, status, error } of protectionRefusals(url)) {
        const reply = await send(`${url}${route.path}`, { method: "POST", headers, body: route.body });
        expect({ status: reply.status, body: JSON.parse(reply.body) }, `${route.path}: ${why}`).toEqual({ status, body: { error } });
        expect(snapshot(), `${route.path}: ${why}`).toEqual(before);
      }
    }
    // With the proof, each passes.
    for (const route of routes) {
      const reply = await send(`${url}${route.path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
        body: route.body,
      });
      expect(reply.status, route.path).toBe(200);
    }
  });

  it("changes nothing on other methods: the write addresses answer only to POST", async () => {
    const ids = fixture();
    const url = await serve();
    const before = snapshot();
    for (const path of [`/api/docs/${ids.rules}/edit`, `/api/docs/${ids.rules}/delete`]) {
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
        const response = await fetch(`${url}${path}`, {
          method,
          headers: { "Sec-Fetch-Site": "same-origin", ...(method !== "GET" && { "Content-Type": "application/json" }) },
          ...(method !== "GET" && { body: "{}" }),
        });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${url}/api/docs/${ids.rules}`, {
        method,
        headers: { "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status, `${method} /api/docs/${ids.rules}`).toBe(404);
    }
    expect(snapshot()).toEqual(before);
  });

  it("adds a doc to a task, open or closed, as doc add --task does; refuses an unknown task and a taken title (task 374)", async () => {
    const ids = fixture();
    const closed = withDb((db) => {
      const id = createTask(db, "Closed", work, "investigator", undefined, "backlog", "demo").id;
      closeTask(db, id, "done");
      return id;
    });
    const url = await serve();
    const added = await post(`${url}/api/tasks/${ids.task}/docs`, { title: " Notes ", body: "# N\n" });
    expect(added).toMatchObject({ status: 200, body: { title: "Notes", body: "# N", project: "demo", taskId: ids.task, folder: null, writtenBy: "developer" } });
    expect(withDb((db) => listDocs(db, { task: ids.task }).map((d) => d.title))).toEqual(["Plan", "Notes"]);
    expect((await post(`${url}/api/tasks/${closed}/docs`, { title: "After", body: "a" })).body).toMatchObject({ taskId: closed });
    expect(await post(`${url}/api/tasks/${ids.task}/docs`, { title: "Notes", body: "again" })).toEqual({
      status: 409,
      body: { error: `Task ${ids.task} already has a doc titled "Notes" (doc ${added.body.id}).` },
    });
    expect(await post(`${url}/api/tasks/999/docs`, { title: "X", body: "x" })).toEqual({ status: 404, body: { error: "Task 999 does not exist." } });
    expect((await post(`${url}/api/tasks/x/docs`, { title: "X", body: "x" })).status).toBe(404);
    expect((await post(`${url}/api/tasks/${ids.task}/docs`, { title: "", body: "x" })).status).toBe(400);
    expect((await post(`${url}/api/tasks/${ids.task}/docs`, { title: "X" })).status).toBe(400);
  });

  it("moves a doc onto a task, onto another, and back, with the core's refusals (task 374)", async () => {
    const ids = fixture();
    const second = withDb((db) => createTask(db, "B task", work, "investigator", undefined, "backlog", "demo").id);
    const inDefault = withDb((db) => createTask(db, "Elsewhere", work, "investigator", undefined, "backlog").id);
    const url = await serve();
    expect(await post(`${url}/api/docs/${ids.rules}/move`, { task: ids.task })).toMatchObject({ status: 200, body: { id: ids.rules, taskId: ids.task } });
    expect((await post(`${url}/api/docs/${ids.rules}/move`, { task: second })).body).toMatchObject({ taskId: second });
    expect((await post(`${url}/api/docs/${ids.rules}/move`, { task: null })).body).toMatchObject({ taskId: null, folder: null });
    // The project has a Glossary already; a task of another project; a task or doc that does not exist.
    withDb((db) => addDoc(db, { task: ids.task }, "Glossary", "g"));
    const before = snapshot();
    expect(await post(`${url}/api/docs/${ids.glossary}/move`, { task: ids.task })).toEqual({
      status: 409,
      body: { error: `Task ${ids.task} already has a doc titled "Glossary" (doc ${before.find((d) => d.taskId === ids.task && d.title === "Glossary")!.id}).` },
    });
    expect(await post(`${url}/api/docs/${ids.rules}/move`, { task: inDefault })).toEqual({
      status: 409,
      body: { error: `Task ${inDefault} is in project default; doc ${ids.rules} is in project demo. A doc moves only within its project.` },
    });
    expect((await post(`${url}/api/docs/${ids.rules}/move`, { task: 999 })).status).toBe(404);
    expect((await post(`${url}/api/docs/999/move`, { task: null })).status).toBe(404);
    expect((await post(`${url}/api/docs/${ids.rules}/move`, { task: "1" })).status).toBe(400);
    expect((await post(`${url}/api/docs/${ids.rules}/move`, {})).status).toBe(400);
    // The doc an open investigator hands back stays on it.
    const findings = withDb((db) => addDoc(db, { task: ids.task }, "Findings", "f")).id;
    expect(await post(`${url}/api/docs/${findings}/move`, { task: null })).toEqual({
      status: 409,
      body: { error: `Doc ${findings}, "Findings", is what task ${ids.task} hands back; it stays on the task until the task is closed (Done or Dropped).` },
    });
    expect(snapshot().filter((d) => d.id !== findings)).toEqual(before);
  });

  it("answers the new doc routes only with the page's key (task 374)", async () => {
    const ids = fixture();
    const url = await serve();
    const before = snapshot();
    const json = { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" };
    for (const [path, body] of [
      [`/api/tasks/${ids.task}/docs`, { title: "Sneaky", body: "s" }],
      [`/api/docs/${ids.rules}/move`, { task: ids.task }],
    ] as const) {
      const keyless = await plainFetch(`${url}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
      expect(keyless.status, path).toBe(401);
      const wrong = await fetch(`${url}${path}`, { method: "POST", headers: { ...json, "X-Sameboard-Key": "another" }, body: JSON.stringify(body) });
      expect(wrong.status, path).toBe(401);
    }
    expect(snapshot()).toEqual(before);
    const keyed = await fetch(`${url}/api/docs/${ids.rules}/move`, { method: "POST", headers: json, body: JSON.stringify({ task: ids.task }) });
    expect(keyed.status).toBe(200);
  });
});

describe("the projects' API", () => {
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  const get = async (url: string) => {
    const response = await fetch(url);
    return { status: response.status, body: await response.json() };
  };
  /** Every project as a write could change it: name, whether it is archived, its open tasks. */
  const snapshot = () =>
    withDb((db) => listProjects(db, { all: true }).map((p) => [p.name, p.archivedAt !== null, p.openTasks]));

  it("answers GET /api/projects?all=1 with archived projects too, each with when it was archived", async () => {
    withDb((db) => {
      addProject(db, "demo");
      addProject(db, "old");
      createTask(db, "Open", work, "investigator", undefined, "backlog", "demo");
      archiveProject(db, "old");
    });
    const url = await serve();
    const { status, body } = await get(`${url}/api/projects?all=1`);
    expect(status).toBe(200);
    expect(body).toEqual([
      { name: "default", isDefault: true, openTasks: 0, archivedAt: null },
      { name: "demo", isDefault: false, openTasks: 1, archivedAt: null },
      { name: "old", isDefault: false, openTasks: 0, archivedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
    ]);
    // Without it, the board's answer is unchanged: active projects, no archive time.
    expect((await get(`${url}/api/projects`)).body).toEqual([
      { name: "default", isDefault: true, openTasks: 0 },
      { name: "demo", isDefault: false, openTasks: 1 },
    ]);
  });

  it("adds a project, and refuses a bad or taken name with the core's message", async () => {
    const url = await serve();
    expect(await post(`${url}/api/projects`, { name: "demo" })).toEqual({
      status: 200,
      body: { name: "demo", isDefault: false, openTasks: 0, archivedAt: null },
    });
    const before = snapshot();
    expect(before).toEqual([["default", false, 0], ["demo", false, 0]]);
    expect(await post(`${url}/api/projects`, { name: "demo" })).toEqual({
      status: 409,
      body: { error: "A project named demo already exists." },
    });
    expect(await post(`${url}/api/projects`, { name: "My Project" })).toEqual({
      status: 400,
      body: { error: '"My Project" is not a valid project name: use 1 to 32 lowercase letters, digits and hyphens.' },
    });
    for (const body of [{}, { name: 3 }, "not json", "[]"]) {
      expect((await post(`${url}/api/projects`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(snapshot()).toEqual(before);
  });

  it("renames a project, its tasks staying with it, and refuses a bad, taken or unknown name", async () => {
    const id = withDb((db) => {
      addProject(db, "demo");
      addProject(db, "other");
      return createTask(db, "Stays", work, "investigator", undefined, "backlog", "demo").id;
    });
    const url = await serve();
    expect(await post(`${url}/api/projects/demo/rename`, { name: "shop" })).toEqual({
      status: 200,
      body: { name: "shop", isDefault: false, openTasks: 1, archivedAt: null },
    });
    expect(withDb((db) => getTask(db, id).project)).toBe("shop");
    // The default project keeps its role under a new name.
    expect((await post(`${url}/api/projects/default/rename`, { name: "inbox" })).body).toMatchObject({ name: "inbox", isDefault: true });
    const before = snapshot();
    expect(await post(`${url}/api/projects/shop/rename`, { name: "other" })).toEqual({
      status: 409,
      body: { error: "A project named other already exists." },
    });
    expect((await post(`${url}/api/projects/shop/rename`, { name: "Shop!" })).status).toBe(400);
    expect(await post(`${url}/api/projects/demo/rename`, { name: "again" })).toEqual({
      status: 404,
      body: { error: "There is no project named demo." },
    });
    expect((await post(`${url}/api/projects/shop/rename`, {})).status).toBe(400);
    expect(snapshot()).toEqual(before);
  });

  it("archives and restores a project, and refuses what the core refuses", async () => {
    const id = withDb((db) => {
      addProject(db, "demo");
      return createTask(db, "Open", work, "investigator", undefined, "backlog", "demo").id;
    });
    const url = await serve();
    expect(await post(`${url}/api/projects/demo/archive`, {})).toEqual({
      status: 409,
      body: { error: "Project demo has 1 open task; close them or move them to another project first." },
    });
    expect(await post(`${url}/api/projects/default/archive`, {})).toEqual({
      status: 409,
      body: { error: "default is the default project; it cannot be archived." },
    });
    expect((await post(`${url}/api/projects/nope/archive`, {})).status).toBe(404);
    expect(await post(`${url}/api/projects/demo/restore`, {})).toEqual({
      status: 409,
      body: { error: "Project demo is not archived." },
    });
    expect(snapshot()).toEqual([["default", false, 0], ["demo", false, 1]]);

    withDb((db) => closeTask(db, id, "done"));
    const archived = await post(`${url}/api/projects/demo/archive`, {});
    expect(archived.status).toBe(200);
    expect(archived.body).toMatchObject({ name: "demo", openTasks: 0 });
    expect(archived.body.archivedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((await get(`${url}/api/projects`)).body.map((p: { name: string }) => p.name)).toEqual(["default"]);
    expect(await post(`${url}/api/projects/demo/archive`, {})).toEqual({
      status: 409,
      body: { error: "Project demo is already archived." },
    });

    expect(await post(`${url}/api/projects/demo/restore`, {})).toEqual({
      status: 200,
      body: { name: "demo", isDefault: false, openTasks: 0, archivedAt: null },
    });
    expect((await post(`${url}/api/projects/nope/restore`, {})).status).toBe(404);
    expect(snapshot()).toEqual([["default", false, 0], ["demo", false, 0]]);
  });

  it("removes only a project with no task and no doc", async () => {
    withDb((db) => {
      addProject(db, "empty");
      addProject(db, "tasks");
      addProject(db, "docs");
      closeTask(db, createTask(db, "Closed", work, "investigator", undefined, "backlog", "tasks").id, "done");
      addDoc(db, { project: "docs" }, "Notes", "Some notes.");
    });
    const url = await serve();
    const before = snapshot();
    expect(await post(`${url}/api/projects/tasks/remove`, {})).toEqual({
      status: 409,
      body: { error: "Project tasks has tasks, so it cannot be removed; archive it instead." },
    });
    expect(await post(`${url}/api/projects/docs/remove`, {})).toEqual({
      status: 409,
      body: { error: "Project docs has docs, so it cannot be removed; remove them (sameboard doc remove) or archive it instead." },
    });
    expect(await post(`${url}/api/projects/default/remove`, {})).toEqual({
      status: 409,
      body: { error: "default is the default project; it cannot be removed." },
    });
    expect((await post(`${url}/api/projects/nope/remove`, {})).status).toBe(404);
    expect((await post(`${url}/api/projects/empty/remove`, { extra: 1 })).status).toBe(200); // unknown keys are ignored, as on the other routes
    expect(snapshot()).toEqual(before.filter(([name]) => name !== "empty"));
  });

  it("takes a write only from the page itself", async () => {
    withDb((db) => {
      addProject(db, "demo");
      addProject(db, "empty");
    });
    const url = await serve();
    const { host, port } = new URL(url);
    const before = snapshot();
    const routes = [
      { path: "/api/projects", body: JSON.stringify({ name: "elsewhere" }) },
      { path: "/api/projects/demo/rename", body: JSON.stringify({ name: "renamed" }) },
      { path: "/api/projects/demo/archive", body: "{}" },
      { path: "/api/projects/demo/restore", body: "{}" },
      { path: "/api/projects/empty/remove", body: "{}" },
    ];
    const json = { "Content-Type": "application/json" };
    const refusals: { why: string; headers: Record<string, string>; status: number }[] = [
      { why: "Sec-Fetch-Site: cross-site", headers: { ...json, "Sec-Fetch-Site": "cross-site", Origin: url }, status: 403 },
      { why: "a foreign Origin", headers: { ...json, Origin: "http://evil.example" }, status: 403 },
      { why: "neither header", headers: json, status: 403 },
      { why: "a form", headers: { "Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin" }, status: 415 },
      { why: "a wrong Host", headers: { ...json, "Sec-Fetch-Site": "same-origin", Host: `evil.example:${port}` }, status: 403 },
    ];
    for (const route of routes) {
      for (const { why, headers, status } of refusals) {
        const reply = await send(`${url}${route.path}`, { method: "POST", headers, body: route.body });
        expect(reply.status, `${route.path}: ${why}`).toBe(status);
        expect(snapshot(), `${route.path}: ${why}`).toEqual(before);
      }
      // The addresses answer only to POST.
      for (const method of ["PUT", "DELETE"]) {
        const reply = await send(`${url}${route.path}`, { method, headers: { ...json, "Sec-Fetch-Site": "same-origin" }, body: route.body });
        expect(reply.status, `${method} ${route.path}`).toBe(404);
      }
    }
    expect(snapshot()).toEqual(before);
    const proof = { "Content-Type": "application/json", Origin: `http://${host}` };
    expect((await send(`${url}/api/projects/empty/remove`, { method: "POST", headers: proof, body: "{}" })).status).toBe(200);
    expect(snapshot().map(([name]) => name)).toEqual(["default", "demo"]);
  });
});

describe("talking to a task from the page", () => {
  const get = async (url: string) => {
    const response = await fetch(url);
    return { status: response.status, body: await response.json() };
  };
  /** A request as the page itself sends it: same origin, a JSON body. */
  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    return { status: response.status, body: await response.json() };
  };
  /** A task whose agent is at work. */
  const working = (db: DatabaseSync, description = "Working") => {
    const id = createTask(db, description, work, "investigator").id;
    expect(claimNextReadyTask(db)?.id).toBe(id);
    return id;
  };
  /** Each task's state, pause request and messages: what a write could change. */
  const snapshot = () =>
    withDb((db) =>
      listTasks(db, { all: true }).map((t) => ({
        id: t.id,
        state: t.state,
        pause: db.prepare("SELECT pause_requested_at AS at FROM tasks WHERE id = ?").get(t.id),
        messages: listConversation(db, t.id).map((m) => [m.kind, m.body, m.urgent]),
      })),
    );

  it("gives each task's situation, so that the page can say what a message will do", async () => {
    const ids = withDb((db) => {
      const backlog = createTask(db, "Backlog", work, "investigator", undefined, "backlog").id;
      const doing = working(db);
      const pausing = working(db);
      requestPause(db, pausing);
      const paused = working(db);
      requestPause(db, paused);
      pauseTask(db, paused);
      const asking = working(db);
      askDeveloper(db, asking, "Which?");
      const closed = createTask(db, "Closed", work, "investigator", undefined, "backlog").id;
      closeTask(db, closed, "done");
      return { backlog, doing, pausing, paused, asking, closed };
    });
    const url = await serve();
    const situations = Object.fromEntries(
      await Promise.all(Object.entries(ids).map(async ([name, id]) => [name, (await get(`${url}/api/tasks/${id}`)).body.situation])),
    );
    expect(situations).toEqual({
      backlog: "notRunning",
      doing: "working",
      pausing: "pausing",
      paused: "paused",
      asking: "question",
      closed: "closed",
    });
  });

  it("gives the whole conversation in order: a question, its answer, context handed over or not, a note, sameboard's line", async () => {
    const id = withDb((db) => {
      const id = working(db, "Talk");
      tellTask(db, id, "early");
      const [early] = listConversation(db, id);
      markHandedOver(db, [early!.id]);
      tellTask(db, id, "now please", { now: true });
      addNote(db, id, "Understood.");
      requestPause(db, id);
      pauseTask(db, id);
      return id;
    });
    const url = await serve();
    const { body } = await get(`${url}/api/tasks/${id}`);
    expect(body.conversation).toEqual([
      { id: expect.any(Number), kind: "developer", text: "early", createdAt: expect.any(String), attachments: [], answers: null, answeredBy: null, automatic: false, urgent: false, handedOver: true, handedOverAt: expect.any(String) },
      { id: expect.any(Number), kind: "developer", text: "now please", createdAt: expect.any(String), attachments: [], answers: null, answeredBy: null, automatic: false, urgent: true, handedOver: false, handedOverAt: null },
      { id: expect.any(Number), kind: "note", text: "Understood.", createdAt: expect.any(String), attachments: [], seenBy: null },
      { id: expect.any(Number), kind: "system", text: "Paused by you", createdAt: expect.any(String), attachments: [] },
    ]);
    expect(new Date(body.conversation[0].handedOverAt).toISOString()).toBe(body.conversation[0].handedOverAt);
  });

  it("calls an answer handed over while the run carrying it works, and not before", async () => {
    const id = withDb((db) => {
      const id = working(db);
      askDeveloper(db, id, "Which?");
      tellTask(db, id, "this");
      return id;
    });
    const url = await serve();
    const answer = async () => (await get(`${url}/api/tasks/${id}`)).body.conversation[1];
    expect(await answer()).toMatchObject({ answers: `${id}-1`, handedOver: false, handedOverAt: null });
    withDb((db) => claimNextReadyTask(db));
    expect(await answer()).toMatchObject({ handedOver: true, handedOverAt: null });
  });

  it("sends a message now to a working agent: kept as urgent, the task still Doing", async () => {
    const ids = withDb((db) => ({ doing: working(db), backlog: createTask(db, "Later", work, "investigator", undefined, "backlog").id }));
    const url = await serve();
    expect(await post(`${url}/api/tasks/${ids.doing}/messages`, { text: "stop that", now: true })).toEqual({
      status: 200,
      body: { outcome: "kept", id: ids.doing, project: "default", state: "doing", withdrawn: [] },
    });
    expect(await post(`${url}/api/tasks/${ids.doing}/messages`, { text: "plain", now: false })).toMatchObject({ status: 200 });
    // With no agent at work, now changes nothing.
    expect(await post(`${url}/api/tasks/${ids.backlog}/messages`, { text: "later", now: true })).toMatchObject({
      status: 200,
      body: { outcome: "kept", state: "backlog" },
    });
    expect(snapshot().map((t) => t.messages)).toEqual([
      [
        ["developer", "stop that", true],
        ["developer", "plain", false],
      ],
      [["developer", "later", false]],
    ]);
  });

  it("refuses now beside picks, and a now that is not true or false", async () => {
    const id = withDb((db) => {
      const id = working(db);
      askDeveloper(db, id, "two choices", "question", TWO_DECISIONS);
      return id;
    });
    const url = await serve();
    const before = snapshot();
    for (const body of [{ picks: [1, 1], now: true }, { text: "x", now: "yes" }]) {
      expect(await post(`${url}/api/tasks/${id}/messages`, body), JSON.stringify(body)).toEqual({
        status: 400,
        body: { error: "The body is not what this address takes." },
      });
    }
    expect(snapshot()).toEqual(before);
  });

  it("pauses a working task on POST /api/tasks/<number>/pause: asked for, the daemon then stops its agent", async () => {
    const id = withDb((db) => working(db));
    const url = await serve();
    expect(await post(`${url}/api/tasks/${id}/pause`, {})).toEqual({ status: 200, body: { id, project: "default", state: "doing" } });
    expect((await get(`${url}/api/tasks/${id}`)).body.situation).toBe("pausing");
    // Asked twice, it stays asked once.
    expect((await post(`${url}/api/tasks/${id}/pause`, {})).status).toBe(200);
    withDb((db) => pauseTask(db, id));
    expect((await get(`${url}/api/tasks/${id}`)).body).toMatchObject({ state: "attention", situation: "paused" });
  });

  it("refuses to pause with the core's own message, and changes nothing", async () => {
    const ids = withDb((db) => {
      const backlog = createTask(db, "Backlog", work, "investigator", undefined, "backlog").id;
      const asking = working(db);
      askDeveloper(db, asking, "Which?");
      const closed = createTask(db, "Closed", work, "investigator", undefined, "backlog").id;
      closeTask(db, closed, "dropped");
      return { backlog, asking, closed };
    });
    const url = await serve();
    const before = snapshot();
    const pause = (id: number | string, body: unknown = {}) => post(`${url}/api/tasks/${id}/pause`, body);
    expect(await pause(ids.backlog)).toEqual({ status: 409, body: { error: `default#${ids.backlog} is in backlog, no agent is working.` } });
    expect(await pause(ids.asking)).toEqual({ status: 409, body: { error: `default#${ids.asking} is in attention, no agent is working.` } });
    expect(await pause(ids.closed)).toEqual({ status: 409, body: { error: `default#${ids.closed} is dropped, no agent is working.` } });
    expect(await pause(999)).toEqual({ status: 404, body: { error: "Task 999 does not exist." } });
    for (const text of ["0", "abc"]) expect((await pause(text)).status, text).toBe(404);
    for (const body of [[], "null", "{not json"]) expect((await pause(ids.backlog, body)).status, JSON.stringify(body)).toBe(400);
    expect(snapshot()).toEqual(before);
  });

  it("protects pause and a message now: a request from another site, without proof, not JSON, or for another host changes nothing", async () => {
    const id = withDb((db) => working(db));
    const url = await serve();
    const before = snapshot();
    const routes = [
      { path: `/api/tasks/${id}/pause`, body: "{}" },
      { path: `/api/tasks/${id}/messages`, body: JSON.stringify({ text: "stop", now: true }) },
    ];
    for (const route of routes) {
      for (const { why, headers, status, error } of protectionRefusals(url)) {
        const reply = await send(`${url}${route.path}`, { method: "POST", headers, body: route.body });
        expect({ status: reply.status, body: JSON.parse(reply.body) }, `${route.path}: ${why}`).toEqual({ status, body: { error } });
        expect(snapshot(), `${route.path}: ${why}`).toEqual(before);
      }
      for (const method of ["GET", "PUT", "DELETE"]) {
        const response = await fetch(`${url}${route.path}`, {
          method,
          headers: { "Sec-Fetch-Site": "same-origin", ...(method !== "GET" && { "Content-Type": "application/json" }) },
          ...(method !== "GET" && { body: route.body }),
        });
        expect(response.status, `${method} ${route.path}`).toBe(404);
      }
    }
    expect(snapshot()).toEqual(before);
  });
});

describe("a lead and its slices, in the API (ADR 0010, task 137)", () => {
  const get = async (url: string) => (await fetch(url)).json();

  it("leaves an ask with its lead out of GET /api/asks until it is passed on, and says who answered and what was recommended", async () => {
    const ids = withDb((db) => {
      const lead = createTask(db, "lead the tags", work, "lead").id;
      expect(claimNextReadyTask(db)?.id).toBe(lead);
      const slice = core.createTaskForAgent(db, lead, { title: "Add a tag", description: "the contract", type: "investigator" }).id;
      core.readyTask(db, slice);
      askDeveloper(db, lead, "waiting for the slice", "waiting");
      expect(claimNextReadyTask(db)?.id).toBe(slice);
      askDeveloper(db, slice, "Tabs or spaces?");
      return { lead, slice };
    });
    const url = await serve();
    const who = { id: ids.lead, project: "default" };
    expect(await get(`${url}/api/asks`)).toEqual([]);
    expect(await get(`${url}/api/tasks/${ids.slice}`)).toMatchObject({ state: "attention", withLead: who, leadWaiting: false });
    expect(await get(`${url}/api/tasks/${ids.lead}`)).toMatchObject({ state: "attention", withLead: null, leadWaiting: true });
    expect((await get(`${url}/api/tasks`)).map((t: { id: number; withLead: unknown; leadWaiting: boolean }) => [t.id, t.withLead, t.leadWaiting])).toEqual([
      [ids.lead, null, true],
      [ids.slice, who, false],
    ]);
    // What GET /api/status counts: neither is in `attention`.
    expect(withDb((db) => core.countOpenTasks(db))).toEqual([{ state: "with lead", count: 1 }, { state: "leading", count: 1 }]);

    // The lead answers: the answer says whose it is.
    withDb((db) => {
      core.wakeLead(db, ids.lead, () => "woken");
      expect(claimNextReadyTask(db)?.id).toBe(ids.lead);
      core.answerTaskForLead(db, ids.lead, ids.slice, "Spaces.");
      askDeveloper(db, ids.lead, "waiting", "waiting");
      expect(claimNextReadyTask(db)?.id).toBe(ids.slice);
      askDeveloper(db, ids.slice, "The plan adds a table.", "plan");
      core.wakeLead(db, ids.lead, () => "woken");
      expect(claimNextReadyTask(db)?.id).toBe(ids.lead);
    });
    expect((await get(`${url}/api/tasks/${ids.slice}`)).conversation[1]).toMatchObject({ kind: "developer", text: "Spaces.", answers: `${ids.slice}-1`, answeredBy: who });
    expect(await get(`${url}/api/asks`)).toEqual([]);

    // The lead passes the plan on: it is in the queue, the recommendation with it.
    withDb((db) => core.passToDeveloper(db, ids.lead, ids.slice, "Approve; not foreseen."));
    expect(await get(`${url}/api/asks`)).toMatchObject([{ label: `${ids.slice}-2`, kind: "plan", passedBy: who, recommendation: "Approve; not foreseen.", question: "The plan adds a table." }]);
    const detail = await get(`${url}/api/tasks/${ids.slice}`);
    expect(detail.withLead).toBeNull();
    expect(detail.conversation[2]).toMatchObject({ kind: "question", status: "waiting", recommendation: "Approve; not foreseen.", passedAt: expect.any(String) });
  });

  it("names a slice's lead whatever its state, counts a lead's Done slices and lists its slices with their conditions (task 139)", async () => {
    const ids = withDb((db) => {
      const lead = createTask(db, "lead the tags", work, "lead").id;
      expect(claimNextReadyTask(db)?.id).toBe(lead);
      const asking = core.createTaskForAgent(db, lead, { title: "Asks", description: "c1", type: "investigator" }).id;
      const done = core.createTaskForAgent(db, lead, { title: "Done one", description: "c2", type: "investigator" }).id;
      const held = core.createTaskForAgent(db, lead, { title: "Held one", description: "c3", type: "investigator", dependsOn: [asking] }).id;
      const dropped = core.createTaskForAgent(db, lead, { title: "Dropped one", description: "c4", type: "investigator" }).id;
      const triage = core.fileTriageTask(db, lead, "seen while leading", "investigator", undefined, "A problem").id;
      core.closeTask(db, done, "done");
      core.closeTask(db, dropped, "dropped");
      core.readyTask(db, held);
      core.readyTask(db, asking);
      askDeveloper(db, lead, "waiting for the slices", "waiting");
      expect(claimNextReadyTask(db)?.id).toBe(asking);
      askDeveloper(db, asking, "Tabs or spaces?");
      return { lead, asking, done, held, dropped, triage };
    });
    const url = await serve();
    const who = { id: ids.lead, project: "default" };
    const cards = (await get(`${url}/api/tasks?closed=1`)) as { id: number; lead: unknown; slicesDone: unknown }[];
    expect(cards.map((t) => [t.id, t.lead, t.slicesDone])).toEqual([
      [ids.lead, null, { done: 1, total: 3 }],
      [ids.asking, who, null],
      [ids.done, who, null],
      [ids.held, who, null],
      [ids.dropped, who, null],
      [ids.triage, null, null],
    ]);
    const lead = await get(`${url}/api/tasks/${ids.lead}`);
    expect(lead.lead).toBeNull();
    expect(lead.slices).toEqual([
      { id: ids.asking, project: "default", state: "attention", title: "Asks", withLead: true, approved: false, held: false },
      { id: ids.done, project: "default", state: "done", title: "Done one", withLead: false, approved: false, held: false },
      { id: ids.held, project: "default", state: "ready", title: "Held one", withLead: false, approved: false, held: true },
      { id: ids.dropped, project: "default", state: "dropped", title: "Dropped one", withLead: false, approved: false, held: false },
    ]);
    const slice = await get(`${url}/api/tasks/${ids.done}`);
    expect([slice.lead, slice.slices]).toEqual([who, []]);
  });
});

describe("GET /api/tasks/<number>/activity", () => {
  const logOf = (id: number) => join(home, "logs", `task-${id}.log`);
  const activity = async (url: string, id: number | string, after?: string) => {
    const r = await fetch(`${url}/api/tasks/${id}/activity${after === undefined ? "" : `?after=${encodeURIComponent(after)}`}`);
    return { status: r.status, body: (await r.json()) as ActivityResponse };
  };
  /** The blocks `createRenderer` gives for the log's last run, as `task watch` prints them. */
  const rendered = (id: number) => {
    const lines = readFileSync(logOf(id), "utf8").split("\n");
    const r = createRenderer();
    return lines.slice(lines.findLastIndex(isRunStart)).flatMap((l) => r.render(l));
  };
  const INIT = (model: string) => JSON.stringify({ type: "system", subtype: "init", model });
  const SAY = (text: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const ENDED = JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 2000 });

  /** A task with a log written by hand, and a listener with the activity numbers given; the task is Doing with `doing`. */
  async function handTask(lines: string[], opts: { doing?: boolean; holdMs?: number; maxBlocks?: number; onHeld?: (n: number) => void } = {}) {
    const id = withDb((db) => {
      const t = createTask(db, "watch me", work, "investigator", undefined, "backlog");
      if (opts.doing) db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(t.id);
      return t.id;
    });
    mkdirSync(join(home, "logs"), { recursive: true });
    if (lines.length > 0) writeFileSync(logOf(id), lines.map((l) => l + "\n").join(""));
    const db = openDatabase();
    const page = await startPageListener(db, {
      key: pageKey(),
      port: 0,
      home,
      build: BUILD,
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      watch: openDatabase(),
      watchMs: 20,
      activity: { holdMs: opts.holdMs ?? 10_000, pollMs: 20, maxBlocks: opts.maxBlocks, onHeld: opts.onHeld },
    });
    let closed: Promise<void> | undefined;
    const close = () => (closed ??= page.close());
    closers.push(() => db.close(), close);
    return { id, url: page.url, close, port: page.port };
  }

  it("answers the blocks of a task's last run from its start, the same the renderer gives for its lines", async () => {
    // It ends on a question, so no other run follows to change the log while it is compared.
    process.env.FAKE_AGENT_RUNS = JSON.stringify([{ activity: true, sleepMs: 30, ask: "Tea or coffee?" }]);
    const daemon = await start();
    const id = withDb((db) => createTask(db, "watch me", work, "investigator").id);
    await until(() => withDb((db) => listOpenAsks(db).some((a) => a.taskId === id) && getTask(db, id).state !== "doing") && rendered(id).at(-1)?.kind === "run-end", "the run's end");
    const { status, body } = await activity(daemon.pageUrl!, id);
    expect(status).toBe(200);
    expect(body.blocks).toEqual(rendered(id));
    expect(body.blocks.map((b) => b.kind)).toEqual(["run-start", "text", "action", "text", "action", "failure", "text", "action", "run-end"]);
    expect(body).toMatchObject({ doing: false, run: expect.any(Number), position: expect.any(String) });
  });

  it("with the position of an earlier answer, answers only the later blocks", async () => {
    const { id, url } = await handTask([INIT("m1"), SAY("first")]);
    const first = (await activity(url, id)).body;
    expect(first.blocks.map((b) => b.text)).toEqual(["Run started on m1", "first"]);
    writeFileSync(logOf(id), [INIT("m1"), SAY("first"), SAY("second"), ENDED].map((l) => l + "\n").join(""));
    const next = (await activity(url, id, first.position!)).body;
    expect(next.run).toBe(first.run);
    expect(next.blocks.map((b) => b.text)).toEqual(["second", "Run ended · 2s"]);
  });

  it("holds a request while the task is Doing and answers it when the fake agent writes its next line", async () => {
    const hold = join(home, "hold");
    process.env.FAKE_AGENT_ACTIVITY = "1";
    process.env.FAKE_AGENT_HOLD_FILE = hold;
    // Each step lasts a second: the held request is answered by the second step's line, well before the run ends.
    process.env.FAKE_AGENT_SLEEP_MS = "3000";
    const daemon = await start();
    const url = daemon.pageUrl!;
    const id = withDb((db) => createTask(db, "watch me", work, "investigator").id);
    await until(() => existsSync(logOf(id)) && rendered(id).some((b) => b.kind === "action"), "the first action");
    const first = (await activity(url, id)).body;
    expect(first.doing).toBe(true);
    expect(first.blocks.map((b) => b.kind)).toEqual(["run-start", "text", "action"]);
    let settled = false;
    const held = activity(url, id, first.position!).then((r) => ((settled = true), r));
    await new Promise((r) => setTimeout(r, 600));
    expect(settled).toBe(false);
    writeFileSync(hold, "");
    const { body } = await held;
    expect(body.run).toBe(first.run);
    expect(body.blocks[0]).toEqual({ kind: "text", text: "Reading the notes." });
  });

  it("after the hold's time, answers no block and the same position", async () => {
    const { id, url } = await handTask([INIT("m1"), SAY("first")], { doing: true, holdMs: 300 });
    const first = (await activity(url, id)).body;
    const began = Date.now();
    const { status, body } = await activity(url, id, first.position!);
    expect(Date.now() - began).toBeGreaterThanOrEqual(290);
    expect({ status, body }).toEqual({ status: 200, body: { run: first.run, position: first.position, doing: true, blocks: [] } });
  });

  it("answers at once when the task is not Doing, with no block and the same position", async () => {
    const { id, url } = await handTask([INIT("m1"), SAY("first")], { holdMs: 10_000 });
    const first = (await activity(url, id)).body;
    const began = Date.now();
    const { body } = await activity(url, id, first.position!);
    expect(Date.now() - began).toBeLessThan(2000);
    expect(body).toEqual({ run: first.run, position: first.position, doing: false, blocks: [] });
  });

  it("names the new run and gives its blocks from its start when the task ran again since the position", async () => {
    process.env.FAKE_AGENT_RUNS = JSON.stringify([{ activity: true, ask: "Tea or coffee?" }, { activity: true, ask: "Milk?" }]);
    const daemon = await start();
    const url = daemon.pageUrl!;
    const id = withDb((db) => createTask(db, "watch me", work, "investigator").id);
    await until(() => withDb((db) => listOpenAsks(db).some((a) => a.taskId === id)), "the question");
    await until(() => existsSync(logOf(id)) && rendered(id).at(-1)?.kind === "run-end", "the first run's end");
    const first = (await activity(url, id)).body;
    withDb((db) => tellTask(db, id, "Tea."));
    await until(() => readFileSync(logOf(id), "utf8").split("\n").filter(isRunStart).length === 2, "the second run's start");
    await until(() => withDb((db) => listOpenAsks(db).some((a) => a.taskId === id) && getTask(db, id).state !== "doing") && rendered(id).at(-1)?.kind === "run-end", "the second run's end");
    const { body } = await activity(url, id, first.position!);
    expect(body.run).not.toBe(first.run);
    expect(body.blocks).toEqual(rendered(id));
    expect(body.blocks[0]?.kind).toBe("run-start");
  });

  it("refuses a request without the page's key, as every keyed route", async () => {
    const { id, url } = await handTask([INIT("m1"), SAY("first")]);
    const r = await plainFetch(`${url}/api/tasks/${id}/activity`);
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain("first");
  });

  it("answers no run and no block for a task that never ran, or whose log holds no run start; 404 for no task", async () => {
    const never = await handTask([]);
    expect((await activity(never.url, never.id)).body).toEqual({ run: null, position: null, doing: false, blocks: [] });
    const old = await handTask([SAY("from before"), ENDED]);
    expect((await activity(old.url, old.id)).body).toEqual({ run: null, position: null, doing: false, blocks: [] });
    expect(await activity(never.url, 999)).toEqual({ status: 404, body: { error: "No such task: 999" } });
    expect((await activity(never.url, "abc")).status).toBe(404);
    expect((await activity(never.url, never.id, "nonsense")).status).toBe(400);
  });

  it("answers a long run in parts, none lost, none twice", async () => {
    const lines = [INIT("m1"), ...Array.from({ length: 12 }, (_, i) => SAY(`line ${i}`)), ENDED];
    const { id, url } = await handTask(lines, { maxBlocks: 5 });
    const parts: number[] = [];
    const seen: string[] = [];
    let position: string | undefined;
    for (;;) {
      const { body } = await activity(url, id, position);
      if (body.blocks.length === 0) break;
      parts.push(body.blocks.length);
      seen.push(...body.blocks.map((b) => b.text));
      position = body.position!;
    }
    expect(parts).toEqual([5, 5, 4]);
    expect(seen).toEqual(rendered(id).map((b) => b.text));
  });

  it("ends a held request when its client goes away, and when the listener closes", async () => {
    const counts: number[] = [];
    const { id, url, port, close } = await handTask([INIT("m1"), SAY("first")], { doing: true, holdMs: 60_000, onHeld: (n) => counts.push(n) });
    const first = (await activity(url, id)).body;
    const path = `/api/tasks/${id}/activity?after=${encodeURIComponent(first.position!)}`;
    const hold = () => {
      const req = request({ host: "127.0.0.1", port, path, headers: keyHeader() });
      const ended = new Promise<void>((resolve) => {
        req.on("error", () => resolve());
        req.on("close", () => resolve());
      });
      req.end();
      return { req, ended };
    };
    const gone = hold();
    await expect.poll(() => counts.at(-1)).toBe(1);
    gone.req.destroy();
    await expect.poll(() => counts.at(-1), { timeout: 2000 }).toBe(0);
    const left = hold();
    await expect.poll(() => counts.at(-1)).toBe(1);
    const began = Date.now();
    await close();
    await left.ended;
    await expect.poll(() => counts.at(-1), { timeout: 2000 }).toBe(0);
    expect(Date.now() - began).toBeLessThan(2000);
  });

  it("lets the daemon stop in its usual time with a request held", async () => {
    const hold = join(home, "hold");
    process.env.FAKE_AGENT_ACTIVITY = "1";
    process.env.FAKE_AGENT_HOLD_FILE = hold;
    const daemon = await start();
    const id = withDb((db) => createTask(db, "watch me", work, "investigator").id);
    await until(() => existsSync(logOf(id)) && rendered(id).some((b) => b.kind === "action"), "the first action");
    const first = (await activity(daemon.pageUrl!, id)).body;
    const held = fetch(`${daemon.pageUrl}/api/tasks/${id}/activity?after=${first.position}`).then(
      () => "answered",
      () => "closed",
    );
    await new Promise((r) => setTimeout(r, 300));
    const began = Date.now();
    await daemon.stop();
    expect(Date.now() - began).toBeLessThan(5000);
    expect(await held).toBe("closed");
  });
});
