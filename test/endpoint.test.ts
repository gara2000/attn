import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  claimNextReadyTask,
  createTask,
  listOpenAsks,
  listTasks,
  openDatabase,
  type Ask,
} from "../src/core/index.js";
import {
  ASK_DESCRIPTION,
  ASK_RECORDED,
  startToolEndpoint,
  type ToolEndpoint,
} from "../src/daemon/endpoint.js";

let home: string;
let db: ReturnType<typeof openDatabase>;
let endpoint: ToolEndpoint;
let asked: Ask[];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "switch-endpoint-"));
  process.env.SWITCH_HOME = home;
  db = openDatabase();
  asked = [];
  endpoint = await startToolEndpoint(db, { onAsk: (ask) => asked.push(ask) });
});
afterEach(async () => {
  await endpoint.close();
  db.close();
  delete process.env.SWITCH_HOME;
  rmSync(home, { recursive: true, force: true });
});

const url = () => `http://127.0.0.1:${endpoint.port}/mcp`;

function doingTask(description: string): number {
  createTask(db, description, home);
  return claimNextReadyTask(db)!.id;
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url()), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

const initialize = (headers: Record<string, string>) =>
  fetch(url(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    }),
  });

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { type: string; text: string }[])[0]!.text;

describe("tool endpoint", () => {
  it("listens on a port picked by the system", () => {
    expect(endpoint.port).toBeGreaterThan(0);
  });

  it("answers 401 without a token or with an unknown one", async () => {
    endpoint.issueToken(doingTask("x"));
    expect((await initialize({})).status).toBe(401);
    expect((await initialize({ Authorization: "Bearer nope" })).status).toBe(401);
  });

  it("answers 405 to anything but POST", async () => {
    const token = endpoint.issueToken(doingTask("x"));
    for (const method of ["GET", "DELETE", "PUT"]) {
      const r = await fetch(url(), { method, headers: { Authorization: `Bearer ${token}` } });
      expect(r.status).toBe(405);
    }
  });

  it("offers one tool, ask, with a question and no task id", async () => {
    const client = await connect(endpoint.issueToken(doingTask("x")));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["ask"]);
    expect(tools[0]!.description).toBe(ASK_DESCRIPTION);
    expect(Object.keys(tools[0]!.inputSchema.properties ?? {})).toEqual(["question"]);
    await client.close();
  });

  it("records an ask on the token's task and no other", async () => {
    const one = doingTask("one");
    const two = doingTask("two");
    endpoint.issueToken(one);
    const client = await connect(endpoint.issueToken(two));
    const result = await client.callTool({ name: "ask", arguments: { question: "apples?" } });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toBe(ASK_RECORDED);
    expect(listOpenAsks(db)).toMatchObject([{ taskId: two, question: "apples?" }]);
    expect(listTasks(db).map((t) => t.state)).toEqual(["doing", "attention"]);
    await client.close();
  });

  it("returns refusals as tool errors in plain words", async () => {
    const client = await connect(endpoint.issueToken(doingTask("x")));
    const empty = await client.callTool({ name: "ask", arguments: { question: "  " } });
    expect(empty.isError).toBe(true);
    expect(text(empty)).toMatch(/question is empty/);
    await client.callTool({ name: "ask", arguments: { question: "first" } });
    const second = await client.callTool({ name: "ask", arguments: { question: "second" } });
    expect(second.isError).toBe(true);
    expect(text(second)).toMatch(/already has a question waiting/);
    expect(listOpenAsks(db)).toHaveLength(1);
    await client.close();
  });

  it("tells the daemon about each recorded ask, and not about a refused one", async () => {
    const id = doingTask("x");
    const client = await connect(endpoint.issueToken(id));
    await client.callTool({ name: "ask", arguments: { question: "  " } });
    expect(asked).toEqual([]);
    await client.callTool({ name: "ask", arguments: { question: "first" } });
    await client.callTool({ name: "ask", arguments: { question: "second" } });
    expect(asked).toMatchObject([{ id: 1, taskId: id, question: "first" }]);
    await client.close();
  });

  it("refuses a token once it is revoked", async () => {
    const token = endpoint.issueToken(doingTask("x"));
    expect((await initialize({ Authorization: `Bearer ${token}` })).status).toBe(200);
    endpoint.revokeToken(token);
    expect((await initialize({ Authorization: `Bearer ${token}` })).status).toBe(401);
  });
});
