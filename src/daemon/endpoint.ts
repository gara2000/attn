import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  askDeveloper,
  AskAlreadyOpenError,
  type Ask,
  EmptyQuestionError,
  TaskNotDoingError,
} from "../core/index.js";

export const ASK_DESCRIPTION =
  "Ask the developer a question, or tell them the work is finished and ready to check. This is the only way to reach the developer. Your turn must end right after calling it.";

export const ASK_RECORDED =
  "Recorded: the developer has been asked. End your turn now. Do not continue working and do not call ask again.";

export interface ToolEndpoint {
  /** The port the endpoint listens on, on 127.0.0.1. */
  port: number;
  /** A new token that identifies calls from one agent run on this task. */
  issueToken(taskId: number): string;
  /** Stop accepting a token: its run is over. */
  revokeToken(token: string): void;
  close(): Promise<void>;
}

export interface ToolEndpointOptions {
  /** Called once for each ask recorded, right after it is recorded; not for a refused ask. */
  onAsk?: (ask: Ask) => void;
}

function buildServer(db: DatabaseSync, taskId: number, options: ToolEndpointOptions): McpServer {
  const server = new McpServer({ name: "switch", version: "0.0.0" });
  server.registerTool(
    "ask",
    { description: ASK_DESCRIPTION, inputSchema: { question: z.string() } },
    async ({ question }) => {
      let ask: Ask;
      try {
        ask = askDeveloper(db, taskId, question);
      } catch (err) {
        const refused =
          err instanceof AskAlreadyOpenError ||
          err instanceof TaskNotDoingError ||
          err instanceof EmptyQuestionError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      options.onAsk?.(ask);
      return { content: [{ type: "text", text: ASK_RECORDED }] };
    },
  );
  return server;
}

function reply(res: ServerResponse, status: number, message: string, headers = {}): void {
  res.writeHead(status, { "Content-Type": "text/plain", ...headers }).end(`${message}\n`);
}

// Serve the `ask` tool over MCP's streamable HTTP transport, stateless, at POST /mcp.
export async function startToolEndpoint(
  db: DatabaseSync,
  options: ToolEndpointOptions = {},
): Promise<ToolEndpoint> {
  const tokens = new Map<string, number>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== "/mcp") return reply(res, 404, "Not found");
    if (req.method !== "POST") return reply(res, 405, "Method not allowed", { Allow: "POST" });
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    const taskId = match ? tokens.get(match[1]!) : undefined;
    if (taskId === undefined) return reply(res, 401, "Unauthorized");

    const server = buildServer(db, taskId, options);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }

  const http = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) reply(res, 500, `Internal error: ${(err as Error).message}`);
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => resolve());
  });

  return {
    port: (http.address() as AddressInfo).port,
    issueToken(taskId) {
      const token = randomBytes(32).toString("hex");
      tokens.set(token, taskId);
      return token;
    },
    revokeToken(token) {
      tokens.delete(token);
    },
    close() {
      tokens.clear();
      http.closeAllConnections();
      return new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
