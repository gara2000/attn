import { existsSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { createAdaptorServer } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type MiddlewareHandler } from "hono";
import { streamSSE } from "hono/streaming";
import { countOpenTasks, type TaskState } from "../core/index.js";

// The page listener: the web page's files, its JSON API under /api, and the event
// stream that tells the page to fetch again. Separate from the agent tool endpoint.

/** `GET /api/status`: what `switch status` shows. The front end imports this type. */
export interface StatusResponse {
  /** The version line of the running daemon, e.g. "switch 0.1.0 (0d2c00e)". */
  build: string;
  /** When the daemon started, as an ISO timestamp (UTC). */
  startedAt: string;
  /** How many agents it runs at the same time. */
  maxAgents: number;
  /** Open tasks per state, states with none left out. */
  counts: { state: TaskState; count: number }[];
}

/** An unknown /api path or a refused request. */
export interface ErrorResponse {
  error: string;
}

/**
 * The events on `GET /api/events`, by name. `build` comes first on every stream,
 * with the version line as data; `changed` (empty data) says the database changed.
 */
export type PageEventName = "build" | "changed";

export class PortInUseError extends Error {
  constructor(port: number) {
    super(`port ${port} is in use`);
    this.name = "PortInUseError";
  }
}

export interface PageListenerOptions {
  /** The port on 127.0.0.1; 0 takes any free port. */
  port: number;
  build: string;
  startedAt: string;
  maxAgents: number;
  /**
   * A connection of its own, used only to watch the database for changes. It must
   * not be the one the daemon writes through: `PRAGMA data_version` moves only for
   * commits made through another connection. Closed with the listener.
   */
  watch: DatabaseSync;
  /** Milliseconds between checks of the database. Default 1000. */
  watchMs?: number;
  /** The built page's files. Default: dist/web of this package. */
  webRoot?: string;
}

export interface PageListener {
  port: number;
  /** The page's address, e.g. "http://127.0.0.1:4747". */
  url: string;
  close(): Promise<void>;
}

// From src/daemon or dist/daemon alike, two levels up is the package.
const DEFAULT_WEB_ROOT = fileURLToPath(new URL("../../dist/web", import.meta.url));

/** The content security policy: scripts, images, styles and requests from the page's own address only, never framed. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/**
 * Calls `onChange` each time the database has a commit made through a connection
 * other than `db`, checked every `ms`. Returns a function that stops watching.
 */
export function watchDatabase(db: DatabaseSync, onChange: () => void, ms = 1000): () => void {
  const version = () => (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  let last = version();
  const timer = setInterval(() => {
    let now: number;
    try {
      now = version();
    } catch {
      return; // busy or closing: look again next time
    }
    if (now !== last) {
      last = now;
      onChange();
    }
  }, ms);
  return () => clearInterval(timer);
}

const refuse = (status: 403 | 415, error: string): Response =>
  Response.json({ error } satisfies ErrorResponse, { status });

/**
 * The checks every request goes through, before any route. `port` is read per
 * request: with port 0 it is known only once the listener is up.
 */
function protection(port: () => number): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header("Host");
    const response = (() => {
      // DNS rebinding: a hostile name pointed at 127.0.0.1 carries its own Host.
      if (host !== `127.0.0.1:${port()}` && host !== `localhost:${port()}`) {
        return refuse(403, "This address is not served here.");
      }
      if (c.req.method === "GET") return undefined;
      // Cross-site requests: a browser says where a request comes from.
      const site = c.req.header("Sec-Fetch-Site");
      const origin = c.req.header("Origin");
      if (site !== undefined ? site !== "same-origin" : origin !== `http://${host}`) {
        return refuse(403, "Cross-site requests are refused.");
      }
      if (!/^application\/json\s*(;|$)/i.test(c.req.header("Content-Type") ?? "")) {
        return refuse(415, "The body must be JSON (Content-Type: application/json).");
      }
      return undefined;
    })();
    if (response !== undefined) c.res = response;
    else await next();
    c.res.headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    c.res.headers.set("X-Frame-Options", "DENY");
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  };
}

export function pageApp(
  db: DatabaseSync,
  options: Omit<PageListenerOptions, "watch" | "watchMs" | "port"> & {
    port: () => number;
    /** Registers a listener for database changes; returns a function that removes it. */
    onChange: (listener: () => void) => () => void;
  },
): Hono {
  const webRoot = options.webRoot ?? DEFAULT_WEB_ROOT;
  const app = new Hono();
  app.use(protection(options.port));

  app.get("/api/status", (c) =>
    c.json({
      build: options.build,
      startedAt: options.startedAt,
      maxAgents: options.maxAgents,
      counts: countOpenTasks(db),
    } satisfies StatusResponse),
  );

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      await stream.writeSSE({ event: "build" satisfies PageEventName, data: options.build });
      let wake!: () => void;
      const ended = new Promise<void>((resolve) => (wake = resolve));
      const off = options.onChange(() => {
        void stream.writeSSE({ event: "changed" satisfies PageEventName, data: "" }).catch(wake);
      });
      stream.onAbort(wake);
      await ended;
      off();
    }),
  );

  app.all("/api/*", (c) => c.json({ error: "Not found" } satisfies ErrorResponse, 404));
  app.all("/api", (c) => c.json({ error: "Not found" } satisfies ErrorResponse, 404));

  if (existsSync(webRoot)) {
    app.get("*", serveStatic({ root: webRoot }));
    // Any other address is a screen of the application: it routes in the browser.
    app.get(
      "*",
      serveStatic({ root: webRoot, path: "index.html", onFound: (_path, c) => c.header("Cache-Control", "no-cache") }),
    );
  } else {
    app.get("*", (c) => c.text("The page is not built: run npm run build.\n", 404));
  }
  app.notFound((c) => c.json({ error: "Not found" } satisfies ErrorResponse, 404));
  return app;
}

/** Start the page listener on 127.0.0.1. Throws PortInUseError when the port is taken. */
export async function startPageListener(db: DatabaseSync, options: PageListenerOptions): Promise<PageListener> {
  const listeners = new Set<() => void>();
  let port = options.port;
  const app = pageApp(db, {
    ...options,
    port: () => port,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port, "127.0.0.1", () => resolve());
    });
  } catch (err) {
    options.watch.close();
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") throw new PortInUseError(options.port);
    throw err;
  }
  port = (server.address() as AddressInfo).port;
  const unwatch = watchDatabase(
    options.watch,
    () => {
      for (const listener of listeners) listener();
    },
    options.watchMs,
  );
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close() {
      unwatch();
      options.watch.close();
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
