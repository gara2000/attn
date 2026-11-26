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
  listPullRequests,
  listTasks,
  openDatabase,
  type Ask,
  type PullRequest,
} from "../src/core/index.js";
import {
  ASK_DESCRIPTION,
  ASK_RECORDED,
  PULL_REQUEST_DESCRIPTION,
  PULL_REQUEST_RECORDED,
  startToolEndpoint,
  type ToolEndpoint,
} from "../src/daemon/endpoint.js";

let home: string;
let db: ReturnType<typeof openDatabase>;
let endpoint: ToolEndpoint;
let asked: Ask[];
let registered: PullRequest[];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "switch-endpoint-"));
  process.env.SWITCH_HOME = home;
  db = openDatabase();
  asked = [];
  registered = [];
  endpoint = await startToolEndpoint(db, {
    onAsk: (ask) => asked.push(ask),
    onPullRequest: (pr) => registered.push(pr),
  });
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

  it("offers two tools, ask with a question and pull_request with a url, neither with a task id", async () => {
    const client = await connect(endpoint.issueToken(doingTask("x")));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["ask", "pull_request"]);
    expect(tools[0]!.description).toBe(ASK_DESCRIPTION);
    expect(Object.keys(tools[0]!.inputSchema.properties ?? {})).toEqual(["question"]);
    expect(tools[1]!.description).toBe(PULL_REQUEST_DESCRIPTION);
    expect(Object.keys(tools[1]!.inputSchema.properties ?? {})).toEqual(["url"]);
    await client.close();
  });

  it("registers a pull request on the token's task, leaves it doing, and does not tell the agent to stop", async () => {
    const one = doingTask("one");
    const two = doingTask("two");
    endpoint.issueToken(one);
    const client = await connect(endpoint.issueToken(two));
    const link = "https://github.com/acme/widgets/pull/7";
    const result = await client.callTool({ name: "pull_request", arguments: { url: link } });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toBe(PULL_REQUEST_RECORDED);
    expect(PULL_REQUEST_RECORDED).not.toMatch(/end your turn|stop/i);
    expect(listPullRequests(db, two)).toMatchObject([{ url: link, state: "open" }]);
    expect(listPullRequests(db, one)).toEqual([]);
    expect(listTasks(db).map((t) => t.state)).toEqual(["doing", "doing"]);
    // The agent can still ask afterwards.
    expect(text(await client.callTool({ name: "ask", arguments: { question: "check it" } }))).toBe(ASK_RECORDED);
    await client.close();
  });

  it("takes the same pull request twice without an error, and tells the daemon once", async () => {
    const id = doingTask("x");
    const client = await connect(endpoint.issueToken(id));
    const link = "https://github.com/acme/widgets/pull/7";
    await client.callTool({ name: "pull_request", arguments: { url: link } });
    const again = await client.callTool({ name: "pull_request", arguments: { url: link } });
    expect(again.isError).toBeFalsy();
    expect(text(again)).toBe(PULL_REQUEST_RECORDED);
    expect(listPullRequests(db, id)).toHaveLength(1);
    expect(registered).toMatchObject([{ taskId: id, url: link }]);
    await client.close();
  });

  it("refuses a link that is not a GitHub pull request as a tool error", async () => {
    const id = doingTask("x");
    const client = await connect(endpoint.issueToken(id));
    const bad = await client.callTool({ name: "pull_request", arguments: { url: "acme/widgets#7" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/not a pull request link.*https:\/\/github\.com\/<owner>\/<repo>\/pull\/<number>/);
    expect(listPullRequests(db, id)).toEqual([]);
    expect(registered).toEqual([]);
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
