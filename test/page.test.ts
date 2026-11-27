import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createTask, listTasks, openDatabase, readyTask } from "../src/core/index.js";
import { DEFAULT_PAGE_PORT, PagePortError, pagePortFrom } from "../src/daemon/control.js";
import { startDaemon, type Daemon } from "../src/daemon/index.js";
import { CONTENT_SECURITY_POLICY, startPageListener, watchDatabase, type PageListener } from "../src/daemon/page.js";

const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const ENV_KEYS = ["SWITCH_HOME", "SWITCH_CLAUDE_BIN", "FAKE_AGENT_RECORD", "FAKE_AGENT_SLEEP_MS", "SWITCH_PORT"];
const BUILD = "switch 9.9.9 (test)";

let home: string;
let work: string;
let lines: string[];
let daemons: Daemon[];
let closers: (() => unknown)[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "switch-page-"))); // macOS: tmpdir is behind a symlink
  work = join(home, "work");
  mkdirSync(work);
  lines = [];
  daemons = [];
  closers = [];
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SWITCH_HOME = home;
  process.env.SWITCH_CLAUDE_BIN = FAKE_AGENT;
  process.env.FAKE_AGENT_RECORD = join(home, "record.jsonl");
  process.env.SWITCH_PORT = "0"; // as vitest.config.ts sets it
});
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  for (const d of daemons) await d.stop();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SWITCH_PORT = "0";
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
function send(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  const { port, pathname } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: options.method ?? "GET",
        headers: { ...(options.body !== undefined && { "Content-Length": Buffer.byteLength(options.body) }), ...options.headers },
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

describe("page listener", () => {
  it("answers GET /api/status with what switch status shows", async () => {
    const daemon = await start();
    expect(daemon.pageUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(lines).toContainEqual(expect.stringContaining(`Page: ${daemon.pageUrl}`));

    const empty = await fetch(`${daemon.pageUrl}/api/status`);
    expect(empty.status).toBe(200);
    const body = await empty.json();
    expect(body).toEqual({ build: BUILD, startedAt: expect.any(String), maxAgents: 1, counts: [] });
    expect(Date.parse(body.startedAt)).not.toBeNaN();

    withDb((db) => createTask(db, "later", work, undefined, "backlog"));
    expect((await (await fetch(`${daemon.pageUrl}/api/status`)).json()).counts).toEqual([
      { state: "backlog", count: 1 },
    ]);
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
    withDb((db) => createTask(db, "from the CLI", work, undefined, "backlog"));
    expect(await stream.next("changed")).toBe("");
  });

  it("says changed after the daemon's own write", async () => {
    process.env.FAKE_AGENT_SLEEP_MS = "1500";
    withDb((db) => createTask(db, "will fail", work));
    const daemon = await start();
    const stream = await listen(daemon.pageUrl!);
    await stream.next("build");
    // The task was claimed at start; the only write left is the daemon failing it when the agent exits.
    const before = stream.seen.length;
    await stream.next("changed");
    expect(stream.seen.length).toBeGreaterThan(before);
    await until(() => withDb((db) => listTasks(db, { all: true })[0]!.state === "failed"), "task 1 to fail");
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
      port: 0,
      build: BUILD,
      startedAt: new Date().toISOString(),
      maxAgents: 1,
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

  it("takes its port from SWITCH_PORT, else 4747", async () => {
    delete process.env.SWITCH_PORT;
    expect(pagePortFrom()).toBe(DEFAULT_PAGE_PORT);
    expect(DEFAULT_PAGE_PORT).toBe(4747);
    expect(pagePortFrom("")).toBe(4747);
    expect(pagePortFrom("4899")).toBe(4899);
    expect(pagePortFrom("0")).toBe(0);
    for (const bad of ["-1", "65536", "80a", "4.5", " 80"]) expect(() => pagePortFrom(bad)).toThrow(PagePortError);

    const port = await freePort();
    process.env.SWITCH_PORT = String(port);
    const daemon = await start();
    expect(daemon.pageUrl).toBe(`http://127.0.0.1:${port}`);
    expect((await fetch(`http://127.0.0.1:${port}/api/status`)).status).toBe(200);
  });

  it("still starts and runs agents when the port is taken, and says why the page is missing", async () => {
    const taken: Server = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => taken.close(resolve)));
    const { port } = taken.address() as AddressInfo;
    process.env.SWITCH_PORT = String(port);

    const daemon = await start();
    expect(daemon.pageUrl).toBeUndefined();
    expect(lines).toContainEqual(expect.stringContaining(`Page not available: port ${port} is in use`));
    expect(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"))).toMatchObject({
      pageError: `port ${port} is in use`,
    });
    expect(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8")).pageUrl).toBeUndefined();

    withDb((db) => readyTask(db, createTask(db, "still runs", work, undefined, "backlog").id));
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
    createTask(daemonDb, "the daemon's write", work);
    await until(() => changes === 1, "the daemon's write");
    createTask(cliDb, "the CLI's write", work);
    await until(() => changes === 2, "the CLI's write");
    // Its own commits do not move data_version: that is why it needs a connection of its own.
    createTask(watcher, "the watcher's write", work);
    await new Promise((r) => setTimeout(r, 100));
    expect(changes).toBe(2);
  });
});
