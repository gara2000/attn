import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { addReleaser, addReviewer } from "./custom-type-samples.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  addDoc,
  article,
  addProject,
  addNote,
  editTask,
  archiveProject,
  claimNextReadyTask,
  closeTask,
  createTask,
  fileTriageTask,
  getDoc,
  getTask,
  listDependencies,
  listDocs,
  recordWorktree,
  MAX_DOC_BODY,
  moveTask,
  listConversation,
  listOpenAsks,
  MAX_NOTE,
  MAX_NOTES_PER_TASK,
  listPullRequests,
  listTasks,
  openDatabase,
  type Ask,
  type OpenAsk,
  type PullRequest,
  listAsksForTask,
  tellTask,
  waitsForLead,
  wakeLead,
} from "../src/core/index.js";
import {
  ASK_DECISIONS_DESCRIPTION,
  ASK_IMPOSSIBLE_DESCRIPTION,
  ASK_DESCRIPTION,
  ASK_KIND_DESCRIPTION,
  ASK_RECORDED,
  ATTACHMENTS_DESCRIPTION,
  NO_PLACE_FOR_ATTACHMENTS,
  createTaskDescription,
  editTaskDescription,
  editTaskTypeArgument,
  READY_TASK_DESCRIPTION,
  CLOSE_TASK_DESCRIPTION,
  ONLY_WHEN_ASKED,
  taskReadiedReply,
  taskClosedReply,
  TASK_LIST_DESCRIPTION,
  TASK_READ_DESCRIPTION,
  noTasksReply,
  fileTriageDescription,
  MODEL_ARGUMENT_DESCRIPTION,
  TITLE_ARGUMENT_DESCRIPTION,
  typeArgumentDescription,
  MODEL_CHOICE,
  TRIAGE_LIST_DESCRIPTION,
  TRIAGE_READ_DESCRIPTION,
  TRIAGE_SEEN_DESCRIPTION,
  closeTriageReply,
  sightingAddedReply,
  taskEditedReply,
  triageFiledReply,
  taskCreatedReply,
  DOC_LIST_DESCRIPTION,
  DOC_READ_DESCRIPTION,
  DOC_WRITE_DESCRIPTION,
  DOC_EDIT_DESCRIPTION,
  NOTE_DESCRIPTION,
  NOTE_RECORDED,
  ANSWER_TASK_DESCRIPTION,
  PASS_TO_DEVELOPER_DESCRIPTION,
  WAITING_RECORDED,
  askPassedReply,
  taskAnsweredReply,
  taskText,
  PULL_REQUEST_DESCRIPTION,
  PULL_REQUEST_RECORDED,
  CHECK_LOG_DESCRIPTION,
  CHECK_LOG_MAX_CHARS,
  CHECK_LOG_MAX_LINES,
  CUT_LOG_START,
  NO_PULL_REQUEST_FOR_LOG,
  REPLY_COMMENT_DESCRIPTION,
  replyPostedText,
  replyRefusedText,
  cutLog,
  startToolEndpoint,
  type ToolEndpoint,
} from "../src/daemon/endpoint.js";
import { RUN_HOME } from "./run-home.js";
import { TWO_DECISIONS } from "./asks.js";
import { jsonLines } from "./json-lines.js";
import { recordPullRequestStatus, recordReviewComments, registerPullRequest, sendReviewComments, REPLY_FOOTER } from "../src/core/index.js";
import { setSetting } from "../src/core/settings.js";

let home: string;
/** The default of `agents.tasks-per-task`. */
const DEFAULT_TASKS_PER_TASK = 20;
let db: ReturnType<typeof openDatabase>;
let endpoint: ToolEndpoint;
let asked: Ask[];
let registered: PullRequest[];
let passed: OpenAsk[];
let answered: { lead: number; task: number; label: string }[];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "sameboard-endpoint-"));
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
  asked = [];
  registered = [];
  passed = [];
  answered = [];
  endpoint = await startToolEndpoint(db, {
    onAsk: (ask) => asked.push(ask),
    onPassed: (ask) => passed.push(ask),
    onAnswered: (a) => answered.push(a),
    onPullRequest: (pr) => registered.push(pr),
    replyTimeLimitMs: 1000,
  });
});
afterEach(async () => {
  await endpoint.close();
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const url = () => `http://127.0.0.1:${endpoint.port}/mcp`;

// A builder task, Doing, in home/code, marked as a git repository (the core only looks
// for .git), so that it may register pull requests.
function doingTask(description: string): number {
  mkdirSync(join(home, "code", ".git"), { recursive: true });
  createTask(db, description, join(home, "code"), "builder");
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

  it("offers twenty-one tools, none taking the calling task's id", async () => {
    const id = doingTask("x");
    const client = await connect(endpoint.issueToken(id));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "ask", "pull_request", "doc_write", "doc_read", "doc_list", "create_task",
      "file_triage", "triage_list", "triage_read", "triage_seen", "task_list", "task_read", "edit_task",
      "ready_task", "close_task", "note", "answer_task", "pass_to_developer", "check_log", "doc_edit", "reply_comment",
    ]);
    // reply_comment names a comment sameboard sent, never the calling task.
    expect(tools[20]!.description).toBe(REPLY_COMMENT_DESCRIPTION);
    expect(Object.keys(tools[20]!.inputSchema.properties ?? {})).toEqual(["comment", "text"]);
    expect(tools[20]!.inputSchema.required).toEqual(["comment", "text"]);
    expect(tools[20]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[19]!.description).toBe(DOC_EDIT_DESCRIPTION);
    expect(Object.keys(tools[19]!.inputSchema.properties ?? {})).toEqual(["title", "old_text", "new_text", "scope"]);
    expect(tools[19]!.inputSchema.required).toEqual(["title", "old_text", "new_text"]);
    // check_log reads the calling task's pull requests; its one argument picks one of them.
    expect(tools[18]!.description).toBe(CHECK_LOG_DESCRIPTION);
    expect(Object.keys(tools[18]!.inputSchema.properties ?? {})).toEqual(["url"]);
    expect(tools[18]!.inputSchema.required ?? []).toEqual([]);
    expect(tools[18]!.inputSchema.additionalProperties).toBe(false);
    // The two tools only a lead may call name the task they reach, one it created, never the caller.
    expect(tools[16]!.description).toBe(ANSWER_TASK_DESCRIPTION);
    expect(tools[16]!.inputSchema.required).toEqual(["task", "text"]);
    expect(tools[16]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[17]!.description).toBe(PASS_TO_DEVELOPER_DESCRIPTION);
    expect(tools[17]!.inputSchema.required).toEqual(["task", "recommendation"]);
    expect(tools[17]!.inputSchema.additionalProperties).toBe(false);
    expect((tools[0]!.inputSchema.properties as { kind: { enum: string[] } }).kind.enum).toEqual(["question", "plan", "handback", "waiting"]);
    expect(tools[15]!.description).toBe(NOTE_DESCRIPTION);
    expect(Object.keys(tools[15]!.inputSchema.properties ?? {})).toEqual(["text", "attachments"]);
    expect(tools[15]!.inputSchema.properties?.attachments).toMatchObject({ type: "array", items: { type: "string" }, description: ATTACHMENTS_DESCRIPTION });
    expect(tools[15]!.inputSchema.required).toEqual(["text"]);
    expect(tools[15]!.inputSchema.additionalProperties).toBe(false);
    // ready_task's and close_task's task is the task to release or close, never the caller.
    expect(tools[13]!.description).toBe(READY_TASK_DESCRIPTION);
    expect(Object.keys(tools[13]!.inputSchema.properties ?? {})).toEqual(["task"]);
    expect(tools[13]!.inputSchema.required).toEqual(["task"]);
    expect(tools[13]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[14]!.description).toBe(CLOSE_TASK_DESCRIPTION);
    expect(Object.keys(tools[14]!.inputSchema.properties ?? {})).toEqual(["task", "drop"]);
    expect(tools[14]!.inputSchema.required).toEqual(["task"]);
    expect(tools[14]!.inputSchema.additionalProperties).toBe(false);
    // edit_task's task is the task to change, not the caller, which the token says.
    expect(tools[12]!.description).toBe(editTaskDescription(db));
    expect(Object.keys(tools[12]!.inputSchema.properties ?? {})).toEqual(["task", "description", "title", "model", "type", "depends_on", "priority"]);
    expect(tools[12]!.inputSchema.required).toEqual(["task"]);
    expect(tools[12]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[12]!.inputSchema.properties!.depends_on).toMatchObject({ type: "array", items: { type: "integer" } });
    // task_read's task is the task to read; task_list takes no task at all.
    expect(tools[11]!.description).toBe(TASK_READ_DESCRIPTION);
    expect(Object.keys(tools[11]!.inputSchema.properties ?? {})).toEqual(["task", "part", "after"]);
    expect(tools[11]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[10]!.description).toBe(TASK_LIST_DESCRIPTION);
    expect(Object.keys(tools[10]!.inputSchema.properties ?? {})).toEqual(["closed"]);
    expect(tools[10]!.inputSchema.additionalProperties).toBe(false);
    // triage_seen's task is the triage task seen again, not the caller.
    expect(tools[9]!.description).toBe(TRIAGE_SEEN_DESCRIPTION);
    expect(Object.keys(tools[9]!.inputSchema.properties ?? {})).toEqual(["task", "text"]);
    expect(tools[9]!.inputSchema.required).toEqual(["task", "text"]);
    expect(tools[9]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[8]!.description).toBe(TRIAGE_READ_DESCRIPTION);
    expect(Object.keys(tools[8]!.inputSchema.properties ?? {})).toEqual(["task"]);
    expect(tools[8]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[7]!.description).toBe(TRIAGE_LIST_DESCRIPTION);
    expect(Object.keys(tools[7]!.inputSchema.properties ?? {})).toEqual([]);
    expect(tools[7]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[6]!.description).toBe(fileTriageDescription(db, DEFAULT_TASKS_PER_TASK));
    expect(Object.keys(tools[6]!.inputSchema.properties ?? {})).toEqual(["title", "description", "type", "model", "priority", "confirm"]);
    expect(tools[6]!.inputSchema.properties!.title).toMatchObject({ type: "string", description: TITLE_ARGUMENT_DESCRIPTION });
    expect(tools[6]!.inputSchema.properties!.model).toMatchObject({ type: "string", description: MODEL_ARGUMENT_DESCRIPTION });
    // Both tools ask the agent to choose the new task's model rather than keep the default.
    // Both take a type, required: there is no task without one.
    // create_task's names the developer's own type too (slice H of human-tasks#362); file_triage's does not.
    expect(tools[5]!.inputSchema.properties!.type).toMatchObject({ type: "string", description: typeArgumentDescription(db, true) });
    expect(tools[6]!.inputSchema.properties!.type).toMatchObject({ type: "string", description: typeArgumentDescription(db) });
    for (const t of [tools[5]!, tools[6]!]) {
      expect(t.description).toContain(MODEL_CHOICE);
      expect(t.description).toMatch(/haiku.*sonnet.*opus/);
    }
    expect(tools[6]!.inputSchema.required).toEqual(["title", "description", "type"]);
    expect(tools[6]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[5]!.description).toBe(createTaskDescription(db, id, DEFAULT_TASKS_PER_TASK));
    expect(Object.keys(tools[5]!.inputSchema.properties ?? {})).toEqual(["title", "description", "project", "dir", "model", "depends_on", "type", "priority"]);
    expect(tools[5]!.inputSchema.properties!.title).toMatchObject({ type: "string", description: TITLE_ARGUMENT_DESCRIPTION });
    expect(tools[5]!.inputSchema.properties!.model).toMatchObject({ type: "string", description: MODEL_ARGUMENT_DESCRIPTION });
    expect(tools[5]!.inputSchema.properties!.depends_on).toMatchObject({ type: "array", items: { type: "integer" } });
    expect(tools[5]!.inputSchema.required).toEqual(["title", "description", "type"]);
    expect(tools[5]!.inputSchema.additionalProperties).toBe(false);
    expect(tools[2]!.description).toBe(DOC_WRITE_DESCRIPTION);
    expect(Object.keys(tools[2]!.inputSchema.properties ?? {})).toEqual(["title", "body", "scope", "folder"]);
    expect(tools[2]!.inputSchema.required).toEqual(["title", "body"]);
    expect(tools[3]!.description).toBe(DOC_READ_DESCRIPTION);
    expect(Object.keys(tools[3]!.inputSchema.properties ?? {})).toEqual(["number"]);
    expect(tools[4]!.description).toBe(DOC_LIST_DESCRIPTION);
    expect(Object.keys(tools[4]!.inputSchema.properties ?? {})).toEqual(["folder"]);
    expect(tools[0]!.description).toBe(ASK_DESCRIPTION);
    expect(Object.keys(tools[0]!.inputSchema.properties ?? {})).toEqual(["question", "kind", "decisions", "impossible", "attachments"]);
    expect(tools[0]!.inputSchema.properties?.attachments).toMatchObject({ type: "array", items: { type: "string" }, description: ATTACHMENTS_DESCRIPTION });
    expect(tools[0]!.inputSchema.properties?.impossible).toMatchObject({ type: "string", description: ASK_IMPOSSIBLE_DESCRIPTION });
    expect(tools[0]!.inputSchema.properties?.decisions).toMatchObject({ type: "array", description: ASK_DECISIONS_DESCRIPTION });
    expect(tools[0]!.inputSchema.required).toEqual(["question"]);
    expect(tools[0]!.inputSchema.properties?.kind).toMatchObject({
      enum: ["question", "plan", "handback", "waiting"],
      description: ASK_KIND_DESCRIPTION,
    });
    expect(tools[1]!.description).toBe(PULL_REQUEST_DESCRIPTION);
    expect(Object.keys(tools[1]!.inputSchema.properties ?? {})).toEqual(["url"]);
    await client.close();
  });

  it("records the decisions attached to an ask", async () => {
    const client = await connect(endpoint.issueToken(doingTask("x")));
    const result = await client.callTool({ name: "ask", arguments: { question: "two choices", kind: "plan", decisions: TWO_DECISIONS } });
    expect(text(result)).toBe(ASK_RECORDED);
    expect(listOpenAsks(db)).toMatchObject([{ question: "two choices", kind: "plan", decisions: TWO_DECISIONS }]);
    await client.close();
  });

  it.each([
    ["outside the limits", [{ title: "Fruit", options: [{ label: "Apples" }] }], /^Decision 1 has 1 option: give 2 to 4\.$/],
    ["with a misspelt field", [{ title: "Fruit", options: [{ label: "a", details: "x" }, { label: "b" }] }], /details/],
    ["without a title", [{ options: [{ label: "a" }, { label: "b" }] }], /title/],
  ])("refuses decisions %s as a tool error, records nothing, and lets the agent ask again", async (_, decisions, message) => {
    const id = doingTask("x");
    const client = await connect(endpoint.issueToken(id));
    const bad = await client.callTool({ name: "ask", arguments: { question: "q", decisions } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(message);
    expect(asked).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
    expect(text(await client.callTool({ name: "ask", arguments: { question: "q" } }))).toBe(ASK_RECORDED);
    expect(listOpenAsks(db)).toMatchObject([{ decisions: [] }]);
    await client.close();
  });

  it("tells each agent, in create_task, the number of its own task, so a new task can depend on it", async () => {
    const one = doingTask("one");
    const two = doingTask("two");
    for (const [id, other] of [[one, two], [two, one]] as const) {
      const client = await connect(endpoint.issueToken(id));
      const description = (await client.listTools()).tools.find((t) => t.name === "create_task")!.description;
      expect(description).toContain(`this one (number ${id}) included`);
      expect(description).not.toContain(`number ${other}`);
      await client.close();
    }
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

  it("refuses a pull request on an investigation as a tool error, saying it hands back a doc", async () => {
    createTask(db, "why?", home, "investigator", undefined, "ready");
    const id = claimNextReadyTask(db)!.id;
    const client = await connect(endpoint.issueToken(id));
    const bad = await client.callTool({ name: "pull_request", arguments: { url: "https://github.com/acme/widgets/pull/7" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/an investigator task, which hands back a doc titled Findings, not a pull request/);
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

  it("records the kind given, question when none is", async () => {
    for (const kind of [undefined, "question", "plan", "handback"] as const) {
      const client = await connect(endpoint.issueToken(doingTask(`asks ${kind}`)));
      if (kind === "handback") await client.callTool({ name: "pull_request", arguments: { url: "https://github.com/o/r/pull/1" } });
      const result = await client.callTool({ name: "ask", arguments: kind ? { question: "q", kind } : { question: "q" } });
      expect(result.isError).toBeFalsy();
      await client.close();
    }
    expect(listOpenAsks(db).map((a) => a.kind)).toEqual(["question", "question", "plan", "handback"]);
  });

  it("refuses an unknown kind as a tool error, records nothing and leaves the task doing", async () => {
    const id = doingTask("x");
    const client = await connect(endpoint.issueToken(id));
    const result = await client.callTool({ name: "ask", arguments: { question: "q", kind: "review" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/kind/);
    expect(listOpenAsks(db)).toEqual([]);
    expect(asked).toEqual([]);
    expect(listTasks(db).map((t) => t.state)).toEqual(["doing"]);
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

  describe("docs", () => {
    // Task 1 (the caller) and task 2 in demo; task 3 in default.
    async function setUp(): Promise<Client> {
      addProject(db, "demo");
      createTask(db, "mine", home, "investigator", undefined, "ready", "demo");
      createTask(db, "sibling", home, "investigator", undefined, "ready", "demo");
      createTask(db, "other", home, "investigator");
      const mine = claimNextReadyTask(db)!.id;
      return connect(endpoint.issueToken(mine));
    }

    it("writes a task doc by default, replaces it under the same title, and never says to stop", async () => {
      const client = await setUp();
      const first = await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "v1" } });
      expect(first.isError).toBeFalsy();
      expect(text(first)).toBe('Saved doc 1, "Plan", on this task. The developer has not been told: name the doc in your ask when they should read it.');
      const again = await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "v2" } });
      expect(text(again)).toMatch(/^Replaced doc 1, "Plan", on this task\./);
      expect(getDoc(db, 1)).toMatchObject({ taskId: 1, project: "demo", body: "v2", writtenBy: "agent" });
      for (const r of [first, again]) expect(text(r)).not.toMatch(/end your turn|stop/i);
      expect(listTasks(db)[0]!.state).toBe("doing");
      await client.close();
    });

    describe("doc_edit", () => {
      const edit = (client: Client, args: Record<string, unknown>) => client.callTool({ name: "doc_edit", arguments: args });

      it("changes one place of a task doc, says so without the body, and bumps the time", async () => {
        const client = await setUp();
        await client.callTool({ name: "doc_write", arguments: { title: "Note", body: "one\ntwo\nthree" } });
        const before = getDoc(db, 1).updatedAt;
        const r = await edit(client, { title: "Note", old_text: "two", new_text: "2" });
        expect(r.isError).toBeFalsy();
        expect(text(r)).toMatch(/^Edited doc 1, "Note", on this task\./);
        expect(text(r)).not.toContain("three");
        expect(getDoc(db, 1)).toMatchObject({ body: "one\n2\nthree", writtenBy: "agent" });
        expect(getDoc(db, 1).updatedAt > before).toBe(true);
        await client.close();
      });

      it("reaches the project's docs with scope project, and not the task's without it", async () => {
        const client = await setUp();
        await client.callTool({ name: "doc_write", arguments: { title: "Rules", body: "a b", scope: "project" } });
        const missing = await edit(client, { title: "Rules", old_text: "a", new_text: "c" });
        expect(missing.isError).toBe(true);
        expect(text(missing)).toMatch(/no doc titled "Rules" on this task/);
        const r = await edit(client, { title: "Rules", old_text: "a", new_text: "c", scope: "project" });
        expect(text(r)).toMatch(/^Edited doc 1, "Rules", on the project's docs\./);
        expect(getDoc(db, 1).body).toBe("c b");
        await client.close();
      });

      it("changes nothing and says why: absent, repeated, same, too long, empty, another task's", async () => {
        const client = await setUp();
        await client.callTool({ name: "doc_write", arguments: { title: "Note", body: "x y x" } });
        addDoc(db, { task: 2 }, "Theirs", "secret");
        const refuse = async (args: Record<string, unknown>, re: RegExp) => {
          const r = await edit(client, args);
          expect(r.isError).toBe(true);
          expect(text(r)).toMatch(re);
        };
        await refuse({ title: "Nope", old_text: "x", new_text: "z" }, /no doc titled "Nope"/);
        await refuse({ title: "Note", old_text: "q", new_text: "z" }, /not in doc 1/);
        await refuse({ title: "Note", old_text: "x", new_text: "z" }, /found 2 times/);
        await refuse({ title: "Note", old_text: "x", new_text: "x" }, /are the same/);
        await refuse({ title: "Note", old_text: "y", new_text: "y".repeat(MAX_DOC_BODY) }, /at most 200000 characters/);
        await refuse({ title: "Note", old_text: "x y x", new_text: "  " }, /empty/);
        await refuse({ title: "Theirs", old_text: "secret", new_text: "z" }, /belongs to another task/);
        expect(getDoc(db, 1).body).toBe("x y x");
        expect(getDoc(db, 2).body).toBe("secret");
        await client.close();
      });
    });

    it("writes a project doc with scope project", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "doc_write", arguments: { title: "Rules", body: "r", scope: "project" } });
      expect(text(r)).toMatch(/^Saved doc 1, "Rules", on the project's docs\./);
      expect(getDoc(db, 1)).toMatchObject({ taskId: null, project: "demo" });
      await client.close();
    });

    it("refuses an empty title, an empty body and a body over the limit, as tool errors", async () => {
      const client = await setUp();
      const call = (title: string, body: string) => client.callTool({ name: "doc_write", arguments: { title, body } });
      const noTitle = await call(" ", "b");
      expect(noTitle.isError).toBe(true);
      expect(text(noTitle)).toMatch(/title is required/);
      expect(text(await call("T", ""))).toMatch(/doc is empty/);
      const big = await call("T", "x".repeat(MAX_DOC_BODY + 1));
      expect(big.isError).toBe(true);
      expect(text(big)).toMatch(/at most 200000 characters/);
      expect(listDocs(db)).toEqual([]);
      await client.close();
    });

    it("lists and reads every doc of its project, other tasks' marked read only, and nothing else", async () => {
      const client = await setUp();
      addDoc(db, { project: "demo" }, "House rules", "End with END.");
      addDoc(db, { task: 2 }, "Sibling plan", "s");
      addDoc(db, {}, "Default rules", "d");
      addDoc(db, { task: 3 }, "Other plan", "o");
      await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "mine" } });
      const list = text(await client.callTool({ name: "doc_list", arguments: {} }));
      expect(list.split("\n").map((l) => l.replace(/; updated .*\)$/, ")"))).toEqual([
        "1. House rules (project)",
        "2. Sibling plan (task 2 (read only))",
        "5. Plan (this task)",
      ]);
      const read = await client.callTool({ name: "doc_read", arguments: { number: 1 } });
      expect(text(read)).toMatch(/^Doc 1: House rules \(project; last written by developer, .*\)\n\nEnd with END\.$/);
      expect(text(await client.callTool({ name: "doc_read", arguments: { number: 2 } }))).toMatch(/Sibling plan/);
      for (const number of [3, 4, 99]) {
        const refused = await client.callTool({ name: "doc_read", arguments: { number } });
        expect(refused.isError).toBe(true);
        expect(text(refused)).toBe(`Doc ${number} does not exist. Use doc_list to see the docs you can read.`);
      }
      await client.close();
    });

    it("cannot write another task's doc: the same title lands on its own task", async () => {
      const client = await setUp();
      addDoc(db, { task: 2 }, "Plan", "sibling's");
      await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "mine" } });
      expect(getDoc(db, 1).body).toBe("sibling's");
      expect(getDoc(db, 2)).toMatchObject({ taskId: 1, body: "mine" });
      await client.close();
    });

    it("follows its task to another project", async () => {
      const client = await setUp();
      addDoc(db, { project: "demo" }, "Demo rules", "d");
      await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "p" } });
      moveTask(db, 1, "default");
      expect(getDoc(db, 2).project).toBe("default");
      const list = text(await client.callTool({ name: "doc_list", arguments: {} }));
      expect(list).toMatch(/^2\. Plan \(this task;/);
      expect(list).not.toMatch(/Demo rules/);
      await client.close();
    });

    it("puts a project doc in a folder; doc_list shows each folder and lists one folder only", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "doc_write", arguments: { title: "0001 Stack", body: "s", scope: "project", folder: "adr" } });
      expect(text(r)).toMatch(/^Saved doc 1, "adr\/0001 Stack", on the project's docs\./);
      expect(getDoc(db, 1)).toMatchObject({ taskId: null, folder: "adr" });
      const kept = await client.callTool({ name: "doc_write", arguments: { title: "0001 Stack", body: "v2", scope: "project" } });
      expect(text(kept)).toMatch(/^Replaced doc 1, "adr\/0001 Stack"/);
      addDoc(db, { project: "demo" }, "House rules", "h");
      addDoc(db, { project: "demo" }, "Stages", "s", "roadmap");
      await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "mine" } });
      const strip = (t: string) => t.split("\n").map((l) => l.replace(/; updated .*\)$/, ")"));
      expect(strip(text(await client.callTool({ name: "doc_list", arguments: {} })))).toEqual([
        "2. House rules (project)",
        "1. adr/0001 Stack (project, folder adr)",
        "3. roadmap/Stages (project, folder roadmap)",
        "4. Plan (this task)",
      ]);
      expect(strip(text(await client.callTool({ name: "doc_list", arguments: { folder: "adr" } })))).toEqual([
        "1. adr/0001 Stack (project, folder adr)",
      ]);
      expect(text(await client.callTool({ name: "doc_list", arguments: { folder: "nothing" } }))).toBe(
        "The project has no docs in folder nothing.",
      );
      expect(text(await client.callTool({ name: "doc_read", arguments: { number: 1 } }))).toMatch(
        /^Doc 1: adr\/0001 Stack \(project, folder adr; /,
      );
      await client.close();
    });

    it("refuses a folder on its task's doc and a bad folder name, as tool errors", async () => {
      const client = await setUp();
      const onTask = await client.callTool({ name: "doc_write", arguments: { title: "Plan", body: "p", folder: "adr" } });
      expect(onTask.isError).toBe(true);
      expect(text(onTask)).toBe("A task doc has no folder; folders are for a project's own docs.");
      const bad = await client.callTool({ name: "doc_write", arguments: { title: "R", body: "r", scope: "project", folder: "A B" } });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/is not a folder name/);
      const badList = await client.callTool({ name: "doc_list", arguments: { folder: "A B" } });
      expect(badList.isError).toBe(true);
      expect(listDocs(db)).toEqual([]);
      await client.close();
    });

    it("says so when the project has no docs", async () => {
      const client = await setUp();
      expect(text(await client.callTool({ name: "doc_list", arguments: {} }))).toBe("The project has no docs yet.");
      await client.close();
    });
  });

  describe("the hand-back check", () => {
    // Task 1, a builder task in a git repository, Doing.
    async function featureTask(): Promise<Client> {
      execFileSync("git", ["init", "-q", join(home, "repo")]);
      createTask(db, "build", join(home, "repo"), "builder", undefined, "ready");
      return connect(endpoint.issueToken(claimNextReadyTask(db)!.id));
    }

    it("refuses a builder task's hand-back without a pull request as the tool's error, naming what is missing", async () => {
      const client = await featureTask();
      const r = await client.callTool({ name: "ask", arguments: { question: "done", kind: "handback" } });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/needs a pull request, registered with the pull_request tool, and none is/);
      expect(text(r)).toMatch(/hand back with impossible set to why/);
      expect(getTask(db, 1).state).toBe("doing");
      await client.close();
    });

    it("lets it through once a pull request is registered", async () => {
      const client = await featureTask();
      await client.callTool({ name: "pull_request", arguments: { url: "https://github.com/o/r/pull/3" } });
      const r = await client.callTool({ name: "ask", arguments: { question: "done", kind: "handback" } });
      expect(text(r)).toBe(ASK_RECORDED);
      expect(getTask(db, 1).state).toBe("attention");
      await client.close();
    });

    it("lets it through with impossible, the reason shown with the question", async () => {
      const client = await featureTask();
      const r = await client.callTool({
        name: "ask",
        arguments: { question: "stuck", kind: "handback", impossible: "gh is not logged in" },
      });
      expect(text(r)).toBe(ASK_RECORDED);
      expect(listOpenAsks(db)[0]!.question).toBe("stuck\n\nHanded back without a pull request: gh is not logged in");
      await client.close();
    });

    it("never refuses a question or a plan, and refuses impossible on them", async () => {
      const client = await featureTask();
      const misused = await client.callTool({ name: "ask", arguments: { question: "which?", impossible: "x" } });
      expect(misused.isError).toBe(true);
      expect(text(misused)).toMatch(/goes only with kind handback/);
      const r = await client.callTool({ name: "ask", arguments: { question: "the plan", kind: "plan" } });
      expect(text(r)).toBe(ASK_RECORDED);
      await client.close();
    });

  });

  describe("create_task", () => {
    // Task 1, the caller, in demo, working in home/repo, Doing.
    async function setUp(): Promise<Client> {
      mkdirSync(join(home, "repo"));
      addProject(db, "demo");
      createTask(db, "caller", join(home, "repo"), "investigator", "opus", "ready", "demo");
      return connect(endpoint.issueToken(claimNextReadyTask(db)!.id));
    }

    it("takes the title, required, and refuses one over 80 characters as a tool error, creating nothing", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "create_task", arguments: { type: "investigator", title: " Write a.txt ", description: "A long explanation of the file." } });
      expect(r.isError).toBeFalsy();
      expect(getTask(db, 2)).toMatchObject({ title: "Write a.txt", description: "A long explanation of the file." });
      const long = await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "x".repeat(81), description: "d" } });
      expect(long.isError).toBe(true);
      expect(text(long)).toBe("The title has 81 characters. A task's title is one line of at most 80 characters.");
      const none = await client.callTool({ name: "create_task", arguments: { type: "investigator", description: "d" } });
      expect(none.isError).toBe(true);
      expect(text(none)).toContain("title");
      expect(listTasks(db)).toHaveLength(2);
      await client.close();
    });

    it("gives a lead's slice its lead's priority at that moment, and every other task Medium, unless the agent gives one", async () => {
      mkdirSync(join(home, "repo"));
      execFileSync("git", ["init", "-q", join(home, "repo")]);
      const create = (client: Client, args: Record<string, unknown> = {}) =>
        client.callTool({ name: "create_task", arguments: { type: "investigator", title: "t", description: "d", ...args } });
      // A lead at High: its slice is High, one given is kept, a bad one is refused naming the five.
      createTask(db, "lead", join(home, "repo"), "lead", undefined, "ready", undefined, [], undefined, "high");
      const lead = claimNextReadyTask(db)!.id;
      const client = await connect(endpoint.issueToken(lead));
      expect(text(await create(client))).toContain("Created");
      expect(getTask(db, 2).priority).toBe("high");
      await create(client, { priority: "low" });
      expect(getTask(db, 3).priority).toBe("low");
      const bad = await create(client, { priority: "urgent" });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toContain("highest, high, medium, low, lowest");
      expect(listTasks(db)).toHaveLength(3);
      // The lead's later change does not touch its slices.
      editTask(db, lead, { priority: "lowest" });
      expect(getTask(db, 2).priority).toBe("high");
      // A triage task filed by the lead is Medium, unless it gives one.
      await client.callTool({ name: "file_triage", arguments: { type: "fixer", title: "bug", description: "a unique typo in the readme zzz" } });
      expect(getTask(db, 4)).toMatchObject({ triage: true, priority: "medium" });
      await client.callTool({ name: "file_triage", arguments: { type: "fixer", title: "bug", description: "something else entirely qqq", priority: "highest", confirm: true } });
      expect(getTask(db, 5).priority).toBe("highest");
      const badTriage = await client.callTool({ name: "file_triage", arguments: { type: "fixer", title: "b", description: "other www", priority: "x", confirm: true } });
      expect(badTriage.isError).toBe(true);
      expect(text(badTriage)).toContain("highest, high, medium, low, lowest");
      await client.close();
    });

    it("makes a task created from a task that does not lead Medium, even from a High one", async () => {
      const id = doingTask("x");
      editTask(db, id, { priority: "high" });
      const client = await connect(endpoint.issueToken(id));
      await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "t", description: "d" } });
      expect(getTask(db, 2).priority).toBe("medium");
      // A priority given by a non-lead creator wins.
      await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "t", description: "d", priority: "lowest" } });
      expect(getTask(db, 3).priority).toBe("lowest");
      await client.close();
    });

    it("edits a priority with edit_task, refusing an unknown level, and names it in task_read and task_list when not Medium", async () => {
      const id = doingTask("x");
      const client = await connect(endpoint.issueToken(id));
      const bad = await client.callTool({ name: "edit_task", arguments: { task: id, priority: "urgent" } });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toContain("highest, high, medium, low, lowest");
      expect(text(await client.callTool({ name: "task_read", arguments: { task: id } }))).not.toContain("Priority:");
      expect(text(await client.callTool({ name: "task_list", arguments: {} }))).not.toMatch(/\[(Highest|High|Low|Lowest|Medium)\]/);
      const ok = await client.callTool({ name: "edit_task", arguments: { task: id, priority: "highest" } });
      expect(text(ok)).toContain("Its priority is Highest now.");
      expect(getTask(db, id).priority).toBe("highest");
      expect(text(await client.callTool({ name: "task_read", arguments: { task: id } }))).toContain("Priority: Highest");
      expect(text(await client.callTool({ name: "task_list", arguments: {} }))).toContain("[Highest]");
      // A closed task's priority is not changed.
      createTask(db, "other", join(home, "code"), "builder", undefined, "backlog");
      closeTask(db, 2, "dropped");
      const closed = await client.callTool({ name: "edit_task", arguments: { task: 2, priority: "low" } });
      expect(closed.isError).toBe(true);
      expect(getTask(db, 2).priority).toBe("medium");
      await client.close();
    });

    it("creates a backlog task from the caller's defaults, says where it waits, and never says to stop", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: "write a.txt" } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(taskCreatedReply("demo#2"));
      expect(text(r)).toMatch(/^Created task demo#2\. It waits in the backlog/);
      expect(text(r)).not.toMatch(/end your turn|stop/i);
      expect(getTask(db, 2)).toMatchObject({
        state: "backlog", project: "demo", dir: join(home, "repo"), model: null, createdBy: 1,
      });
      expect(getTask(db, 1).state).toBe("doing");
      expect(claimNextReadyTask(db)).toBeUndefined();
      await client.close();
    });

    it("takes project, dir and model when given", async () => {
      const client = await setUp();
      mkdirSync(join(home, "repo", "sub"));
      const r = await client.callTool({
        name: "create_task",
        arguments: { type: "investigator", title: "A title", description: "x", project: "default", dir: "sub", model: "sonnet" },
      });
      expect(text(r)).toBe(taskCreatedReply("default#2"));
      expect(getTask(db, 2)).toMatchObject({ project: "default", dir: join(home, "repo", "sub"), model: "sonnet" });
      await client.close();
    });

    it("takes a type, refusing an unknown one and builder outside a git repository as tool errors", async () => {
      const client = await setUp();
      const unknown = await client.callTool({ name: "create_task", arguments: { title: "A title", description: "x", type: "nonsense" } });
      expect(unknown.isError).toBe(true);
      expect(text(unknown)).toBe('"nonsense" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.');
      const outside = await client.callTool({ name: "create_task", arguments: { title: "A title", description: "x", type: "builder" } });
      expect(outside.isError).toBe(true);
      expect(text(outside)).toMatch(/^A builder task works in a git worktree on its own branch, and .* is not in a git repository\./);
      expect(listTasks(db, { all: true })).toHaveLength(1);
      execFileSync("git", ["init", "-q", join(home, "repo")]);
      const typed = await client.callTool({ name: "create_task", arguments: { title: "A title", description: "x", type: "builder" } });
      expect(typed.isError).toBeFalsy();
      expect(getTask(db, 2).type).toBe("builder");
      await client.close();
    });

    it("refuses an old type name as a tool error naming the new one", async () => {
      const client = await setUp();
      const created = await client.callTool({ name: "create_task", arguments: { title: "A title", description: "x", type: "investigation" } });
      expect(created.isError).toBe(true);
      expect(text(created)).toBe('"investigation" is no longer a type of task: it was renamed "investigator". The types are: builder, fixer, investigator, designer, lead, human.');
      expect(listTasks(db, { all: true })).toHaveLength(1);
      await client.close();
    });

    it("gives a task created from a worktree task the original directory", async () => {
      const client = await setUp();
      recordWorktree(db, 1, join(home, "worktrees", "task-1"), "switch/task-1");
      await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: "x" } });
      expect(getTask(db, 2).dir).toBe(join(home, "repo"));
      await client.close();
    });

    it("returns refusals as tool errors and creates nothing", async () => {
      const client = await setUp();
      addProject(db, "old");
      archiveProject(db, "old");
      const call = (args: Record<string, string>) => client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: "x", ...args } });
      const cases: [Record<string, string>, RegExp][] = [
        [{ description: " " }, /description is required/],
        [{ project: "nope" }, /no project named nope/],
        [{ project: "old" }, /Project old is archived/],
        [{ dir: "nowhere" }, /nowhere does not exist/],
        [{ model: " " }, /^The model is blank: give a model name, or leave model out\.$/],
      ];
      for (const [args, message] of cases) {
        const r = await call(args);
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(message);
      }
      expect(listTasks(db, { all: true })).toHaveLength(1);
      await client.close();
    });

    it(`refuses the task after the ${DEFAULT_TASKS_PER_TASK}th, saying so`, async () => {
      const client = await setUp();
      for (let i = 0; i < DEFAULT_TASKS_PER_TASK; i++) {
        expect((await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: `t${i}` } })).isError).toBeFalsy();
      }
      const r = await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: "one more" } });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(`already created ${DEFAULT_TASKS_PER_TASK} tasks, the most one task may create`);
      expect(listTasks(db)).toHaveLength(DEFAULT_TASKS_PER_TASK + 1);
      await client.close();
    });

    it("creates the 21st when agents.tasks-per-task is raised during the run, and names the new limit in its description and refusal", async () => {
      const client = await setUp();
      for (let i = 0; i < DEFAULT_TASKS_PER_TASK; i++) {
        expect((await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: `t${i}` } })).isError).toBeFalsy();
      }
      setSetting(db, "agents.tasks-per-task", "22", { level: "project", project: "demo" });
      for (const d of ["21st", "22nd"]) {
        expect((await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: d } })).isError).toBeFalsy();
      }
      const r = await client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: "23rd" } });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch("already created 22 tasks, the most one task may create (agents.tasks-per-task)");
      expect(listTasks(db)).toHaveLength(23);
      await client.close();
      const again = await connect(endpoint.issueToken(1));
      const tools = (await again.listTools()).tools;
      expect(tools.find((t) => t.name === "create_task")!.description).toMatch("At most 22 tasks per task (the setting agents.tasks-per-task");
      expect(tools.find((t) => t.name === "file_triage")!.description).toMatch("Counts towards the 22 tasks one task may create (the setting agents.tasks-per-task)");
      await again.close();
    });
  });

  describe("create_task with depends_on", () => {
    // Task 1, the caller, in demo, Doing; task 2 in default, Backlog.
    async function setUp(): Promise<Client> {
      addProject(db, "demo");
      createTask(db, "caller", home, "investigator", undefined, "ready", "demo");
      const caller = claimNextReadyTask(db)!.id;
      createTask(db, "elsewhere", home, "investigator", undefined, "backlog");
      return connect(endpoint.issueToken(caller));
    }
    const create = (client: Client, args: Record<string, unknown>) =>
      client.callTool({ name: "create_task", arguments: { type: "investigator", title: "A title", description: "x", ...args } });
    const dependencies = (id: number) => listDependencies(db, id).map((d) => d.id);

    it("creates a backlog task depending on the tasks named, the caller and another project's included, and says so", async () => {
      const client = await setUp();
      const r = await create(client, { depends_on: [2, 1, 2] });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toMatch(/^Created task demo#3\. It depends on demo#1 \(doing\), default#2 \(backlog\)\. It waits in the backlog/);
      expect(text(r)).toBe(taskCreatedReply("demo#3", listDependencies(db, 3)));
      expect(dependencies(3)).toEqual([1, 2]);
      expect(getTask(db, 3)).toMatchObject({ state: "backlog", createdBy: 1 });
      await client.close();
    });

    it("replies as without dependencies when the list is empty", async () => {
      const client = await setUp();
      expect(text(await create(client, { depends_on: [] }))).toBe(taskCreatedReply("demo#3"));
      expect(dependencies(3)).toEqual([]);
      await client.close();
    });

    it("builds a chain of three, each call naming the number in the reply before it", async () => {
      const client = await setUp();
      const made: number[] = [];
      for (const description of ["a", "b", "c"]) {
        const r = await create(client, { description, ...(made.length > 0 ? { depends_on: [made.at(-1)] } : {}) });
        made.push(Number(/^Created task demo#(\d+)\./.exec(text(r))![1]));
      }
      expect(made).toEqual([3, 4, 5]);
      expect(made.map(dependencies)).toEqual([[], [3], [4]]);
      expect(made.map((id) => getTask(db, id).state)).toEqual(["backlog", "backlog", "backlog"]);
      await client.close();
    });

    it("returns refusals as tool errors and creates nothing", async () => {
      const client = await setUp();
      const cases: [Record<string, unknown>, string][] = [
        [{ depends_on: [99] }, "Task 99 does not exist."],
        [{ depends_on: [2, 99] }, "Task 99 does not exist."],
        // The number the new task would get.
        [{ depends_on: [3] }, "Task 3 cannot depend on itself."],
      ];
      for (const [args, message] of cases) {
        const r = await create(client, args);
        expect(r.isError, JSON.stringify(args)).toBe(true);
        expect(text(r)).toBe(message);
      }
      for (const depends_on of ["2", 2, ["2"], [1.5]]) {
        expect((await create(client, { depends_on })).isError, JSON.stringify(depends_on)).toBe(true);
      }
      expect(listTasks(db, { all: true })).toHaveLength(2);
      await client.close();
    });

    it("refuses an argument it does not know, so a misspelt list is not lost", async () => {
      const client = await setUp();
      for (const extra of [{ dependsOn: [2] }, { state: "ready" }]) {
        const r = await create(client, extra);
        expect(r.isError).toBe(true);
        expect(text(r)).toContain(Object.keys(extra)[0]);
      }
      expect(listTasks(db, { all: true })).toHaveLength(2);
      await client.close();
    });

    it(`counts towards the ${DEFAULT_TASKS_PER_TASK} tasks of one task, a refused call aside`, async () => {
      const client = await setUp();
      expect((await create(client, { depends_on: [99] })).isError).toBe(true);
      for (let i = 0; i < DEFAULT_TASKS_PER_TASK; i++) {
        expect((await create(client, { depends_on: [2] })).isError).toBeFalsy();
      }
      const r = await create(client, { depends_on: [2] });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(`already created ${DEFAULT_TASKS_PER_TASK} tasks, the most one task may create`);
      await client.close();
    });

    it("is refused by file_triage, which files a problem and nothing else", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "x", description: "x", depends_on: [2] } });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("depends_on");
      expect(dependencies(1)).toEqual([]);
      await client.close();
    });
  });

  describe("file_triage", () => {
    // Task 1, the caller, in demo, working in home/repo on opus, Doing.
    async function setUp(): Promise<Client> {
      mkdirSync(join(home, "repo"));
      addProject(db, "demo");
      createTask(db, "caller", join(home, "repo"), "investigator", "opus", "ready", "demo");
      return connect(endpoint.issueToken(claimNextReadyTask(db)!.id));
    }

    it("takes the title, required, shown by triage_list, and refuses one over 80 characters, filing nothing", async () => {
      const client = await setUp();
      const r = await client.callTool({
        name: "file_triage",
        arguments: { type: "investigator", title: "README typo", description: "README.md spells daemon as deamon in the section on starting, which I saw while reading it." },
      });
      expect(r.isError).toBeFalsy();
      expect(getTask(db, 2)).toMatchObject({ title: "README typo", triage: true });
      expect(text(await client.callTool({ name: "triage_list", arguments: {} }))).toMatch(/^demo#2: README typo \(filed /);
      const long = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "x".repeat(81), description: "something else entirely" } });
      expect(long.isError).toBe(true);
      expect(text(long)).toBe("The title has 81 characters. A task's title is one line of at most 80 characters.");
      expect((await client.callTool({ name: "file_triage", arguments: { type: "investigator", description: "no title here" } })).isError).toBe(true);
      expect(listTasks(db)).toHaveLength(2);
      await client.close();
    });

    it("files a marked backlog task from the description alone, and never says to stop", async () => {
      const client = await setUp();
      recordWorktree(db, 1, join(home, "worktrees", "task-1"), "switch/task-1");
      const r = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: "README has a typo" } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(triageFiledReply("demo#2"));
      expect(text(r)).toMatch(/^Filed triage task demo#2\. It waits in the backlog/);
      expect(text(r)).not.toMatch(/end your turn|stop/i);
      expect(getTask(db, 2)).toMatchObject({
        description: "README has a typo",
        state: "backlog", triage: true, createdBy: 1, project: "demo", dir: join(home, "repo"), model: null,
      });
      expect(claimNextReadyTask(db)).toBeUndefined();
      await client.close();
    });

    it("files the task on the model the agent chose, and refuses a blank one, filing nothing", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: "README has a typo", model: "haiku" } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(triageFiledReply("demo#2"));
      expect(getTask(db, 2)).toMatchObject({ triage: true, model: "haiku" });
      const blank = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: "other", model: " " } });
      expect(blank.isError).toBe(true);
      expect(text(blank)).toBe("The model is blank: give a model name, or leave model out.");
      expect(listTasks(db, { all: true })).toHaveLength(2);
      await client.close();
    });

    it("refuses anything but a description, a model and confirm: no state, project, directory or mark to choose", async () => {
      const client = await setUp();
      const extras: Record<string, unknown>[] = [
        { state: "ready" }, { project: "default" }, { dir: "." }, { triage: false },
      ];
      for (const extra of extras) {
        const r = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: "x", ...extra } });
        expect(r.isError).toBe(true);
        expect(text(r)).toContain(Object.keys(extra)[0]);
      }
      expect((await client.callTool({ name: "file_triage", arguments: {} })).isError).toBe(true);
      expect(listTasks(db, { all: true })).toHaveLength(1);
      await client.close();
    });

    it("returns refusals as tool errors and files nothing", async () => {
      const client = await setUp();
      const blank = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: " " } });
      expect(blank.isError).toBe(true);
      expect(text(blank)).toMatch(/description is required/);
      expect(listTasks(db, { all: true })).toHaveLength(1);
      await client.close();
    });

    it(`shares the ${DEFAULT_TASKS_PER_TASK} tasks of one task with create_task`, async () => {
      const client = await setUp();
      for (let i = 0; i < DEFAULT_TASKS_PER_TASK; i++) {
        const name = i % 2 === 0 ? "create_task" : "file_triage";
        expect((await client.callTool({ name, arguments: { title: "A title", description: `t${i}`, type: "investigator" } })).isError).toBeFalsy();
      }
      for (const name of ["file_triage", "create_task"]) {
        const r = await client.callTool({ name, arguments: { title: "A title", description: "one more", type: "investigator" } });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(`already created ${DEFAULT_TASKS_PER_TASK} tasks, the most one task may create`);
      }
      expect(listTasks(db)).toHaveLength(DEFAULT_TASKS_PER_TASK + 1);
      await client.close();
    });
  });

  describe("triage_list, triage_read, triage_seen and the safety net of file_triage", () => {
    const FLAKY = "The test 'stops the daemon' in test/daemon.test.ts is flaky: it timed out once in five runs of npm test.";
    // Task 1 in demo filed task 2 (FLAKY); task 3 in other is the caller, Doing.
    async function setUp(): Promise<Client> {
      mkdirSync(join(home, "repo"));
      addProject(db, "demo");
      addProject(db, "other");
      createTask(db, "filer", join(home, "repo"), "investigator", undefined, "backlog", "demo");
      fileTriageTask(db, 1, FLAKY, "investigator");
      createTask(db, "caller", join(home, "repo"), "investigator", undefined, "ready", "other");
      return connect(endpoint.issueToken(claimNextReadyTask(db)!.id));
    }

    it("lists the open triage tasks of every project, and reads one in full", async () => {
      const client = await setUp();
      const list = await client.callTool({ name: "triage_list", arguments: {} });
      expect(text(list)).toMatch(/^demo#2: The test 'stops the daemon' in test\/daemon\.test\.ts is flaky.* \(filed .*, seen once\)$/);
      const read = await client.callTool({ name: "triage_read", arguments: { task: 2 } });
      expect(text(read)).toContain(FLAKY);
      expect(text(read)).toContain("filed by task 1");
      const notTriage = await client.callTool({ name: "triage_read", arguments: { task: 1 } });
      expect(notTriage.isError).toBe(true);
      closeTask(db, 2, "dropped");
      expect(text(await client.callTool({ name: "triage_list", arguments: {} }))).toBe("There are no open triage tasks.");
      await client.close();
    });

    it("adds a sighting from the calling task, counted, without creating a task or changing the triage task's state", async () => {
      const client = await setUp();
      const r = await client.callTool({
        name: "triage_seen",
        arguments: { task: 2, text: "Timed out again in npm test on commit abc123." },
      });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(sightingAddedReply("demo#2", 2));
      expect(getTask(db, 2).state).toBe("backlog");
      expect(listTasks(db, { all: true })).toHaveLength(3);
      expect(listConversation(db, 2).map((m) => [m.kind, m.seenBy, m.body])).toEqual([
        ["note", { id: 3, project: "other" }, "Timed out again in npm test on commit abc123."],
      ]);
      expect(text(await client.callTool({ name: "triage_list", arguments: {} }))).toMatch(/seen 2 times\)$/);
      const read = await client.callTool({ name: "triage_read", arguments: { task: 2 } });
      expect(text(read)).toMatch(/Seen again by other#3 \(.*\):\nTimed out again/);
      const again = await client.callTool({ name: "triage_seen", arguments: { task: 2, text: "again" } });
      expect(again.isError).toBe(true);
      expect(text(again)).toMatch(/already added a sighting/);
      for (const task of [1, 3, 99]) {
        expect((await client.callTool({ name: "triage_seen", arguments: { task, text: "x" } })).isError).toBe(true);
      }
      await client.close();
    });

    it("files nothing when the description is close to an open triage task, and names it", async () => {
      const client = await setUp();
      const close = "test/daemon.test.ts: 'stops the daemon' is flaky, timed out in npm test";
      const r = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: close } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toMatch(/^Not filed yet: your description is close to these open triage tasks\.\n- demo#2: /);
      expect(text(r)).toContain("triage_seen");
      expect(text(r)).toContain("confirm true");
      expect(listTasks(db, { all: true })).toHaveLength(3);
      const confirmed = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: close, confirm: true } });
      expect(text(confirmed)).toBe(triageFiledReply("other#4"));
      expect(getTask(db, 4)).toMatchObject({ triage: true, createdBy: 3 });
      await client.close();
    });

    it("files at once, in one call, when nothing is close", async () => {
      const client = await setUp();
      const r = await client.callTool({
        name: "file_triage",
        arguments: { type: "investigator", title: "A title", description: "README.md says the default port is 8080; src/daemon/page.ts uses 4747." },
      });
      expect(text(r)).toBe(triageFiledReply("other#4"));
      await client.close();
    });

    it("names a closed triage task never: a problem filed and dropped can be filed again", async () => {
      const client = await setUp();
      closeTask(db, 2, "done");
      const r = await client.callTool({ name: "file_triage", arguments: { type: "investigator", title: "A title", description: FLAKY } });
      expect(text(r)).toBe(triageFiledReply("other#4"));
      await client.close();
    });
  });

  describe("note", () => {
    const notesOf = (id: number) => listConversation(db, id).filter((m) => m.kind === "note").map((m) => m.body);

    it("adds a note to the token's task and no other, leaves it doing, tells the daemon nothing, and never says to stop", async () => {
      const mine = doingTask("mine");
      const other = doingTask("other");
      const client = await connect(endpoint.issueToken(mine));
      const r = await client.callTool({ name: "note", arguments: { text: " Starting. " } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(NOTE_RECORDED);
      expect(text(r)).not.toMatch(/end your turn|stop/i);
      expect(notesOf(mine)).toEqual(["Starting."]);
      expect(notesOf(other)).toEqual([]);
      expect(getTask(db, mine).state).toBe("doing");
      expect(asked).toEqual([]);
      expect(registered).toEqual([]);
      await client.close();
    });

    it("returns refusals as tool errors and records nothing", async () => {
      const id = doingTask("x");
      const client = await connect(endpoint.issueToken(id));
      const cases: [Record<string, unknown>, RegExp][] = [
        [{ text: " " }, /The note is empty/],
        [{ text: "a".repeat(MAX_NOTE + 1) }, /a note is at most 2000 characters/],
        [{ text: "x", task: 1 }, /task/],
        [{}, /text/],
      ];
      for (const [args, message] of cases) {
        const r = await client.callTool({ name: "note", arguments: args });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(message);
      }
      await client.callTool({ name: "ask", arguments: { question: "q" } });
      const late = await client.callTool({ name: "note", arguments: { text: "late" } });
      expect(late.isError).toBe(true);
      expect(text(late)).toMatch(/is attention, not doing, so its agent cannot add a note/);
      expect(notesOf(id)).toEqual([]);
      await client.close();
    });

    it(`refuses the note after the ${MAX_NOTES_PER_TASK}th, saying so`, async () => {
      const id = doingTask("x");
      const client = await connect(endpoint.issueToken(id));
      for (let i = 0; i < MAX_NOTES_PER_TASK; i++) {
        expect((await client.callTool({ name: "note", arguments: { text: `n${i}` } })).isError).toBeFalsy();
      }
      const r = await client.callTool({ name: "note", arguments: { text: "one more" } });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/already has 50 notes, the most one task may have; the note was not recorded/);
      expect(notesOf(id)).toHaveLength(MAX_NOTES_PER_TASK);
      await client.close();
    });
  });

  describe("edit_task", () => {
    // Task 1, the caller, in demo, Doing; task 2 in demo, Backlog; task 3 in default, Backlog.
    async function setUp(): Promise<Client> {
      addProject(db, "demo");
      createTask(db, "caller", home, "investigator", undefined, "ready", "demo");
      const caller = claimNextReadyTask(db)!.id;
      createTask(db, "sibling", home, "investigator", undefined, "backlog", "demo");
      createTask(db, "elsewhere", home, "investigator", undefined, "backlog");
      return connect(endpoint.issueToken(caller));
    }

    it("refuses an old type name as a tool error naming the new one, changing nothing", async () => {
      const client = await setUp();
      const edited = await client.callTool({ name: "edit_task", arguments: { task: 2, type: "bugfix" } });
      expect(edited.isError).toBe(true);
      expect(text(edited)).toBe('"bugfix" is no longer a type of task: it was renamed "fixer". The types are: builder, fixer, investigator, designer, lead.');
      expect(getTask(db, 2).type).toBe("investigator");
      await client.close();
    });

    it("changes the description of a task of its project, and of its own, and never says to stop", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "edit_task", arguments: { task: 2, description: "  sibling, clearer \n" } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(taskEditedReply(getTask(db, 2), ["description"]));
      expect(text(r)).not.toMatch(/end your turn|stop/i);
      expect(getTask(db, 2)).toMatchObject({ description: "sibling, clearer", state: "backlog" });
      const own = await client.callTool({ name: "edit_task", arguments: { task: 1, description: "caller, clearer" } });
      expect(text(own)).toBe(taskEditedReply(getTask(db, 1), ["description"]));
      expect(text(own)).toMatch(/keeps the description it started with/);
      expect(getTask(db, 1)).toMatchObject({ description: "caller, clearer", state: "doing" });
      await client.close();
    });

    it("changes the title, model, type and dependencies, and clears them with null and []", async () => {
      const client = await setUp();
      const r = await client.callTool({
        name: "edit_task",
        arguments: { task: 2, title: "Sibling", model: "haiku", type: "investigator", depends_on: [1] },
      });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(
        'Changed task demo#2. Its title is now "Sibling". It runs on model haiku now. It is an investigator task now. It depends on demo#1 (doing) now. The developer has not been told, so mention it in your ask when it matters.',
      );
      expect(getTask(db, 2)).toMatchObject({ title: "Sibling", model: "haiku", type: "investigator", description: "sibling" });
      expect(listDependencies(db, 2).map((d) => d.id)).toEqual([1]);
      const cleared = await client.callTool({
        name: "edit_task",
        arguments: { task: 2, title: null, model: null, depends_on: [] },
      });
      expect(text(cleared)).toMatch(/It has no title now\. It runs on the default model now\. It depends on nothing now\./);
      expect(getTask(db, 2)).toMatchObject({ title: null, model: null, type: "investigator" });
      expect(listDependencies(db, 2)).toEqual([]);
      // A working agent keeps its model until its next run.
      const own = await client.callTool({ name: "edit_task", arguments: { task: 1, model: "opus" } });
      expect(text(own)).toMatch(/keeps its model until its next run/);
      await client.close();
    });

    it("returns refusals as tool errors and changes nothing", async () => {
      const client = await setUp();
      createTask(db, "closed", home, "investigator", undefined, "backlog", "demo");
      closeTask(db, 4, "done");
      // Task 5 depends on task 2, so task 2 depending on 5 closes a circle.
      createTask(db, "after", home, "investigator", undefined, "backlog", "demo", [2]);
      const cases: [Record<string, unknown>, RegExp][] = [
        [{ task: 3, description: "x" }, /Task 3 is not in this task's project/],
        [{ task: 99, description: "x" }, /Task 99 does not exist/],
        [{ task: 4, description: "x" }, /Task 4 is already closed \(done\)/],
        [{ task: 2, description: " " }, /description is required/],
        [{ task: 2 }, /Nothing to change/],
        [{ task: 1, type: "investigator" }, /Task 1 has started, so its type can no longer change/],
        [{ task: 2, type: "nonsense" }, /nonsense/],
        [{ task: 2, type: null }, /expected string/],
        [{ task: 2, type: " " }, /A task needs a type/],
        [{ task: 2, title: "x".repeat(81) }, /at most 80 characters/],
        [{ task: 2, title: "two\nlines" }, /line break/],
        [{ task: 2, model: " " }, /model is blank/],
        [{ task: 2, depends_on: [2] }, /cannot depend on itself/],
        [{ task: 2, depends_on: [99] }, /Task 99 does not exist/],
        [{ task: 2, description: "changed?", depends_on: [5] }, /close a circle/],
      ];
      for (const [args, message] of cases) {
        const r = await client.callTool({ name: "edit_task", arguments: args });
        expect(r.isError, JSON.stringify(args)).toBe(true);
        expect(text(r), JSON.stringify(args)).toMatch(message);
      }
      for (const args of [{ description: "x" }, { task: 2, description: "x", state: "ready" }]) {
        expect((await client.callTool({ name: "edit_task", arguments: args })).isError, JSON.stringify(args)).toBe(true);
      }
      expect(listTasks(db, { all: true }).map((t) => t.description)).toEqual(["caller", "sibling", "elsewhere", "closed", "after"]);
      expect(getTask(db, 2)).toMatchObject({ title: null, model: null, type: "investigator" });
      expect(listDependencies(db, 2)).toEqual([]);
      await client.close();
    });
  });

  describe("ready_task and close_task", () => {
    // Task 1, the caller, in demo, Doing; task 2 in demo, Backlog; task 3 in default, Backlog.
    async function setUp(): Promise<Client> {
      addProject(db, "demo");
      createTask(db, "caller", home, "investigator", undefined, "ready", "demo");
      const caller = claimNextReadyTask(db)!.id;
      createTask(db, "sibling", home, "investigator", undefined, "backlog", "demo");
      createTask(db, "elsewhere", home, "investigator", undefined, "backlog");
      return connect(endpoint.issueToken(caller));
    }

    it("say to use them only when the developer asked for it", () => {
      for (const description of [READY_TASK_DESCRIPTION, CLOSE_TASK_DESCRIPTION]) {
        expect(description).toContain(ONLY_WHEN_ASKED);
        expect(description).toMatch(/never this task itself|this task itself: hand it back with ask/);
      }
      expect(createTaskDescription(db, 1, DEFAULT_TASKS_PER_TASK)).toMatch(/by you with ready_task when the developer asked for it/);
      expect(fileTriageDescription(db, DEFAULT_TASKS_PER_TASK)).toMatch(/by you with ready_task when the developer asked for it/);
      expect(createTaskDescription(db, 1, DEFAULT_TASKS_PER_TASK)).not.toMatch(/until the developer makes it ready/);
      expect(fileTriageDescription(db, DEFAULT_TASKS_PER_TASK)).not.toMatch(/until the developer makes it ready/);
    });

    it("make a Backlog task of the caller's project Ready, saying when it is held", async () => {
      const client = await setUp();
      const r = await client.callTool({ name: "ready_task", arguments: { task: 2 } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toBe(taskReadiedReply(getTask(db, 2)));
      expect(text(r)).toMatch(/^Task demo#2 is Ready\. The daemon starts its agent when it has room\./);
      expect(getTask(db, 2).state).toBe("ready");
      // Task 4 depends on task 2, which is not Done.
      createTask(db, "after", home, "investigator", undefined, "backlog", "demo", [2]);
      const held = await client.callTool({ name: "ready_task", arguments: { task: 4 } });
      expect(text(held)).toMatch(/^Task demo#4 is Ready\. It is held until demo#2 is Done\./);
      expect(getTask(db, 4).state).toBe("ready");
      await client.close();
    });

    it("close a task of the caller's project as Done, or as Dropped with drop", async () => {
      const client = await setUp();
      createTask(db, "another", home, "investigator", undefined, "backlog", "demo");
      const done = await client.callTool({ name: "close_task", arguments: { task: 2 } });
      expect(done.isError).toBeFalsy();
      expect(text(done)).toBe("Closed task demo#2 as Done. The developer has not been told, so mention it in your ask.");
      expect(getTask(db, 2).state).toBe("done");
      expect(listConversation(db, 2).map((m) => m.body)).toEqual(["Closed as Done by demo#1"]);
      const dropped = await client.callTool({ name: "close_task", arguments: { task: 4, drop: true } });
      expect(text(dropped)).toBe(taskClosedReply(getTask(db, 4)));
      expect(text(dropped)).toMatch(/as Dropped/);
      expect(getTask(db, 4).state).toBe("dropped");
      await client.close();
    });

    it("return refusals as tool errors and change nothing", async () => {
      const client = await setUp();
      // Task 4 in demo is Doing: another agent works on it. Task 5 in demo is closed.
      createTask(db, "working", home, "investigator", undefined, "ready", "demo");
      claimNextReadyTask(db);
      createTask(db, "closed", home, "investigator", undefined, "backlog", "demo");
      closeTask(db, 5, "done");
      const cases: [string, Record<string, unknown>, RegExp][] = [
        ["ready_task", { task: 3 }, /Task 3 is not in this task's project; an agent can only make Ready tasks of its own project/],
        ["ready_task", { task: 99 }, /Task 99 does not exist/],
        ["ready_task", { task: 1 }, /Task 1 is your own task: an agent cannot make Ready its own task; hand it back with ask/],
        ["ready_task", { task: 4 }, /Task 4 is doing, not in the backlog/],
        ["ready_task", { task: 5 }, /Task 5 is done, not in the backlog/],
        ["close_task", { task: 3 }, /Task 3 is not in this task's project; an agent can only close tasks of its own project/],
        ["close_task", { task: 99, drop: true }, /Task 99 does not exist/],
        ["close_task", { task: 1 }, /Task 1 is your own task: an agent cannot close its own task; hand it back with ask/],
        ["close_task", { task: 4, drop: true }, /An agent is working on task 4/],
        ["close_task", { task: 5 }, /Task 5 is already closed \(done\)/],
      ];
      for (const [name, args, message] of cases) {
        const r = await client.callTool({ name, arguments: args });
        expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
        expect(text(r), `${name} ${JSON.stringify(args)}`).toMatch(message);
      }
      for (const [name, args] of [["ready_task", { task: 2, state: "ready" }], ["close_task", { task: 2, drop: "yes" }]] as const) {
        expect((await client.callTool({ name, arguments: args })).isError, name).toBe(true);
      }
      expect(listTasks(db, { all: true }).map((t) => t.state)).toEqual(["doing", "backlog", "backlog", "doing", "done"]);
      await client.close();
    });
  });

  describe("task_list and task_read", () => {
    // Task 1, the caller, in demo, Doing; task 2 in demo, Backlog; task 3 in default, Backlog.
    async function setUp(): Promise<Client> {
      addProject(db, "demo");
      createTask(db, "caller", home, "investigator", undefined, "ready", "demo");
      const caller = claimNextReadyTask(db)!.id;
      createTask(db, "# Sibling\n\nThe longer text.", home, "investigator", undefined, "backlog", "demo");
      createTask(db, "elsewhere", home, "investigator", undefined, "backlog");
      return connect(endpoint.issueToken(caller));
    }

    it("lists the open tasks of the caller's project only, and the closed ones with closed true", async () => {
      const client = await setUp();
      createTask(db, "closed one", home, "investigator", undefined, "backlog", "demo");
      closeTask(db, 4, "dropped");
      // Task 5 is Ready and held by task 2.
      createTask(db, "held one", home, "investigator", undefined, "ready", "demo", [2]);
      const open = await client.callTool({ name: "task_list", arguments: {} });
      expect(open.isError).toBeFalsy();
      expect(text(open)).toBe(
        ["demo#1  doing  [investigator] caller", "demo#2  backlog  [investigator] Sibling", "demo#5  ready  [investigator] held one  (depends on demo#2)"].join("\n"),
      );
      const all = await client.callTool({ name: "task_list", arguments: { closed: true } });
      expect(text(all).split("\n").map((l) => l.split("  ")[0])).toEqual(["demo#1", "demo#2", "demo#4", "demo#5"]);
      expect(text(all)).toMatch(/demo#4  dropped  \[investigator\] closed one/);
      expect(text(all)).not.toMatch(/elsewhere/);
      await client.close();
    });

    it("says so when the project has no open task", async () => {
      addProject(db, "empty");
      createTask(db, "only", home, "investigator", undefined, "backlog", "empty");
      const client = await connect(endpoint.issueToken(1));
      closeTask(db, 1, "done");
      expect(text(await client.callTool({ name: "task_list", arguments: {} }))).toBe(noTasksReply(false));
      expect(text(await client.callTool({ name: "task_list", arguments: { closed: true } }))).toBe("empty#1  done  [investigator] only");
      await client.close();
    });

    it("reads a task of its project in full: its fields, dependencies, docs, pull requests and conversation", async () => {
      const client = await setUp();
      editTaskForCli(2);
      addDoc(db, { task: 2 }, "Findings", "body");
      addNote(db, 1, "working on it");
      const r = await client.callTool({ name: "task_read", arguments: { task: 2 } });
      expect(r.isError).toBeFalsy();
      const t = text(r);
      expect(t).toMatch(/^Task demo#2: Sib\nState: backlog \(since /);
      expect(t).toMatch(/\nTitle: Sib\nType: investigator\nModel: haiku\n/);
      expect(t).toMatch(/\nDepends on: demo#1 \(doing\)\n/);
      expect(t).toMatch(/\nDirectory: /);
      expect(t).toMatch(/\nDocs:\n  \d+\. Findings\n/);
      expect(t).toMatch(/\nDescription:\n# Sibling\n\nThe longer text\.\n\nThe conversation has no entry yet\.$/);
      // Its own task: Needed by, and the conversation with a note.
      const own = text(await client.callTool({ name: "task_read", arguments: { task: 1 } }));
      expect(own).toMatch(/\nNeeded by: demo#2 \(backlog\)\n/);
      expect(own).toMatch(/\n--- #\d+ Note from the agent, [^\n]+\nworking on it\n\nThe last entry is #\d+\.$/);
      await client.close();
    });

    it("reads less on request: the open ask alone, or the entries after a number, storing nothing", async () => {
      const client = await setUp();
      const read = async (args: Record<string, unknown>) => client.callTool({ name: "task_read", arguments: { task: 1, ...args } });
      addNote(db, 1, "first note");
      const full = text(await read({}));
      const last = Number(/The last entry is #(\d+)\.$/.exec(full)![1]);
      expect(full).toMatch(new RegExp(`--- #${last} Note from the agent`));
      // No open ask: heading and a line saying so, no description, no conversation.
      const none = text(await read({ part: "ask" }));
      expect(none).toMatch(/^Task demo#1: caller\nState: doing /);
      expect(none).toMatch(/\nType: investigator\n/);
      expect(none).toMatch(/\n\nOpen ask: none\.$/);
      expect(none).not.toMatch(/Description:|first note/);
      // After the last entry: nothing new; after an earlier one: only what follows.
      expect(text(await read({ after: last }))).toMatch(new RegExp(`\\n\\nNo entry after #${last}\\. The last entry is #${last}\\.$`));
      addNote(db, 1, "second note");
      const fresh = text(await read({ after: last }));
      expect(fresh).toMatch(/second note\n\nThe last entry is #\d+\.$/);
      expect(fresh).not.toMatch(/first note|Description:/);
      // part wins over after.
      expect(text(await read({ part: "ask", after: 1 }))).toMatch(/Open ask: none\.$/);
      // Unknown values are refused, naming the accepted one.
      const bad = await read({ part: "description" });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/"ask"/);
      await client.close();
    });

    it("refuses a task of another project and an unknown one as tool errors", async () => {
      const client = await setUp();
      const other = await client.callTool({ name: "task_read", arguments: { task: 3 } });
      expect(other.isError).toBe(true);
      expect(text(other)).toMatch(/Task 3 is not in this task's project; an agent can only read tasks of its own project/);
      const unknown = await client.callTool({ name: "task_read", arguments: { task: 99 } });
      expect(unknown.isError).toBe(true);
      expect(text(unknown)).toMatch(/Task 99 does not exist/);
      await client.close();
    });
  });

  function editTaskForCli(id: number): void {
    editTask(db, id, { title: "Sib", model: "haiku", type: "investigator", dependsOn: [1] });
  }

  describe("answer_task, pass_to_developer and the ask of kind waiting (a lead's)", () => {
    // A lead at work with a slice it created, which asked; the lead was told of it.
    async function led(question = "Tabs or spaces?", kind: "question" | "plan" | "handback" = "question") {
      const lead = createTask(db, "lead it", home, "lead").id;
      expect(claimNextReadyTask(db)!.id).toBe(lead);
      const client = await connect(endpoint.issueToken(lead));
      await client.callTool({ name: "create_task", arguments: { title: "Slice", description: "the contract", type: "investigator" } });
      const slice = lead + 1;
      await client.callTool({ name: "ready_task", arguments: { task: slice } });
      expect(text(await client.callTool({ name: "ask", arguments: { question: "waiting for the slice", kind: "waiting" } }))).toBe(WAITING_RECORDED);
      expect(claimNextReadyTask(db)!.id).toBe(slice);
      const sliceClient = await connect(endpoint.issueToken(slice));
      expect(text(await sliceClient.callTool({ name: "ask", arguments: { question, kind } }))).toBe(ASK_RECORDED);
      expect(wakeLead(db, lead, () => "woken")).toBeDefined();
      expect(claimNextReadyTask(db)!.id).toBe(lead);
      return { lead, slice, client, sliceClient };
    }

    it("records a lead's waiting ask and the slice's ask, neither in the developer's queue", async () => {
      const { lead, slice } = await led();
      expect(asked.map((a) => [a.taskId, a.kind])).toEqual([[lead, "waiting"], [slice, "question"]]);
      expect(listOpenAsks(db)).toEqual([]);
      expect(waitsForLead(db, slice)).toEqual({ id: lead, project: "default" });
    });

    it("refuses an ask of kind waiting from a task that is not a lead", async () => {
      const client = await connect(endpoint.issueToken(doingTask("x")));
      const result = await client.callTool({ name: "ask", arguments: { question: "waiting", kind: "waiting" } });
      expect(result.isError).toBe(true);
      expect(text(result)).toBe("Not recorded: kind waiting is only for a lead task, which waits for its slices. Ask with kind question, plan or handback.");
      expect(asked).toEqual([]);
    });

    it("refuses a lead's waiting ask while a slice's ask it was told of is left, then accepts it once answered", async () => {
      const { lead, slice, client } = await led();
      const refused = await client.callTool({ name: "ask", arguments: { question: "waiting", kind: "waiting" } });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain(`default#${slice} (ask ${slice}-1)`);
      expect(getTask(db, lead).state).toBe("doing");
      const result = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "Spaces (Brief, Decisions, line 2)." } });
      expect(result.isError).toBeFalsy();
      expect(text(result)).toBe(taskAnsweredReply({ id: slice, project: "default" }, `${slice}-1`));
      expect(answered).toEqual([{ lead, task: slice, label: `${slice}-1` }]);
      expect(getTask(db, slice).state).toBe("ready");
      expect(text(await client.callTool({ name: "ask", arguments: { question: "waiting", kind: "waiting" } }))).toBe(WAITING_RECORDED);
      // task_read says whose answer it is.
      expect(taskText(db, getTask(db, slice))).toMatch(new RegExp(`--- #\\d+ Answered by lead default#${lead}, `));
    });

    it("refuses answer_task on a plan without a verdict, naming the argument and its two values, so a lead started before it recovers in the same turn", async () => {
      const { slice, client } = await led("The plan.", "plan");
      const missing = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "It fits the contract." } });
      expect(missing.isError).toBe(true);
      expect(text(missing)).toBe(
        `Refused: ask ${slice}-1 of default#${slice} is a plan, so answer_task needs the argument verdict: "approved" when you approve it, or "sent_back" when you send it back. Call answer_task again with the same text and verdict. Nothing was changed.`,
      );
      const wrong = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "It fits the contract.", verdict: "yes" } });
      expect(wrong.isError).toBe(true);
      expect(text(wrong)).toContain(`answer_task needs the argument verdict ("yes" is not one of its values): "approved" when you approve it, or "sent_back" when you send it back.`);
      expect(getTask(db, slice).state).toBe("attention");
      const result = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "It fits the contract.", verdict: "approved" } });
      expect(result.isError).toBeFalsy();
      expect(db.prepare("SELECT verdict FROM messages WHERE answered_by IS NOT NULL").all()).toEqual([{ verdict: "approved" }]);
    });

    it("refuses a verdict on a question's answer", async () => {
      const { slice, client } = await led();
      const result = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "Spaces.", verdict: "approved" } });
      expect(result.isError).toBe(true);
      expect(text(result)).toBe(`Refused: ask ${slice}-1 of default#${slice} is a question, which takes no verdict. Call answer_task again without verdict. Nothing was changed.`);
    });

    it("passes an ask on with pass_to_developer: it is in the queue with the recommendation, and the daemon is told", async () => {
      const { lead, slice, client } = await led("The plan adds a table.", "plan");
      const result = await client.callTool({ name: "pass_to_developer", arguments: { task: slice, recommendation: "Approve; not foreseen by the contract." } });
      expect(result.isError).toBeFalsy();
      expect(text(result)).toBe(askPassedReply({ taskId: slice, taskProject: "default", seq: 1 }));
      expect(passed).toMatchObject([{ taskId: slice, question: "The plan adds a table.", recommendation: "Approve; not foreseen by the contract.", passedBy: { id: lead } }]);
      expect(listOpenAsks(db).map((a) => [a.taskId, a.recommendation])).toEqual([[slice, "Approve; not foreseen by the contract."]]);
      expect(taskText(db, getTask(db, slice))).toContain("with this recommendation\nApprove; not foreseen by the contract.");
      const openAsk = taskText(db, getTask(db, slice), { part: "ask" });
      expect(openAsk).toMatch(/\nOpen ask #\d+ \d+-1 \(plan\), [^\n]+\nThe plan adds a table\.$/);
      expect(openAsk).not.toMatch(/Description:/);
      const again = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "after all" } });
      expect(again.isError).toBe(true);
      expect(text(again)).toContain("you already passed ask");
    });

    it("refuses both tools for a caller that is not a lead, and for a task the lead did not create", async () => {
      const { slice, client, sliceClient } = await led();
      const other = createTask(db, "someone else's", home, "investigator", undefined, "backlog").id;
      for (const [name, args] of [["answer_task", { text: "x" }], ["pass_to_developer", { recommendation: "x" }]] as const) {
        const notLead = await sliceClient.callTool({ name, arguments: { task: slice, ...args } });
        expect(notLead.isError).toBe(true);
        expect(text(notLead)).toBe(`Refused: ${name} is only for a lead task, and this task is not one. Nothing was changed.`);
        const notMine = await client.callTool({ name, arguments: { task: other, ...args } });
        expect(notMine.isError).toBe(true);
        expect(text(notMine)).toBe(`Refused: task ${other} was not created by this task, so ${name} cannot reach it. A lead answers only the tasks it created. Nothing was changed.`);
      }
      expect(getTask(db, slice).state).toBe("attention");
      expect(passed).toEqual([]);
      expect(answered).toEqual([]);
    });

    it("refuses the lead's answer once the developer answered the slice themselves", async () => {
      const { slice, client } = await led();
      tellTask(db, slice, "Tabs.");
      const late = await client.callTool({ name: "answer_task", arguments: { task: slice, text: "Spaces." } });
      expect(late.isError).toBe(true);
      expect(text(late)).toContain(`its ask ${slice}-1 was answered meanwhile, by the developer or by sameboard itself`);
      expect(listAsksForTask(db, slice)[0]).toMatchObject({ answer: "Tabs.", answeredBy: null });
    });
  });

  describe("reply_comment (slice 3 of main#248)", () => {
    const PR = "https://github.com/acme/widgets/pull/7";
    const saved: Record<string, string | undefined> = {};
    let calls: string;
    let comments: string;
    beforeEach(() => {
      for (const k of ["FAKE_GH_COMMENTS", "FAKE_GH_RECORD"]) saved[k] = process.env[k];
      comments = join(home, "comments.json");
      process.env.FAKE_GH_COMMENTS = comments;
      calls = join(home, "gh-calls");
      process.env.FAKE_GH_RECORD = calls;
    });
    afterEach(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const ghComment = (databaseId: number, body: string) => ({
      databaseId,
      author: { login: "alice" },
      authorAssociation: "OWNER",
      body,
      createdAt: `2026-12-15T10:00:0${databaseId}Z`,
      state: "SUBMITTED",
    });
    const ghThreads = () => [
      { id: "T1", isResolved: false, isOutdated: false, path: "src/a.ts", line: 3, subjectType: "LINE", comments: [ghComment(1, "Use a map.")] },
      { id: "T2", isResolved: false, isOutdated: false, path: "README.md", line: null, subjectType: "FILE", comments: [ghComment(2, "Mention it.")] },
    ];
    const github = (more: object = {}) => writeFileSync(comments, JSON.stringify({ "acme/widgets#7": ghThreads(), ...more }));
    const gh = () => JSON.parse(readFileSync(comments, "utf8")) as Record<string, { id: string; comments: { databaseId: number; body: string }[] }[]>;
    const replyCalls = () => jsonLines<string[]>(calls).filter((a) => a[0] === "api");
    const call = (client: Client, comment: number, text: string) => client.callTool({ name: "reply_comment", arguments: { comment, text } });
    const postedRows = (pr: number) =>
      db.prepare("SELECT github_id, thread, path, line, posted FROM review_comments WHERE pull_request_id = ? AND posted = 1").all(pr);

    /** A Doing task whose pull request's comments 1 (line) and 2 (file) were sent to it. */
    async function sent(): Promise<{ task: number; pr: number; client: Client }> {
      github();
      const task = doingTask("x");
      const { pullRequest } = registerPullRequest(db, task, PR);
      recordPullRequestStatus(db, pullRequest.id, { state: "open", head: "b".repeat(40), base: "main" });
      recordReviewComments(db, pullRequest.id, []);
      const threads = ghThreads().map((t) => ({
        id: t.id,
        resolved: false,
        outdated: false,
        path: t.path,
        line: t.line,
        comments: t.comments.map((c) => ({ githubId: c.databaseId, author: "alice", association: c.authorAssociation, body: c.body, createdAt: c.createdAt })),
      }));
      recordReviewComments(db, pullRequest.id, threads);
      db.exec(`INSERT INTO messages (task_id, kind, body) VALUES (${task}, 'question', 'Done.')`);
      db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(task);
      expect(sendReviewComments(db, pullRequest.id, 0, () => "comments")).toMatchObject({ sent: true, comments: 2 });
      db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(task);
      return { task, pr: pullRequest.id, client: await connect(endpoint.issueToken(task)) };
    }

    it("posts the reply in the comment's thread with the footer, returns its link and records it as sameboard's", async () => {
      const { pr, client } = await sent();
      const result = await call(client, 1, "Done: a map now, in abc1234.");
      expect(result.isError).toBeFalsy();
      expect(text(result)).toBe(replyPostedText("https://github.com/acme/widgets/pull/7#discussion_r3"));
      expect(replyCalls()).toEqual([
        ["api", "repos/acme/widgets/pulls/7/comments/1/replies", "-f", `body=Done: a map now, in abc1234.\n\n${REPLY_FOOTER}`],
      ]);
      expect(gh()["acme/widgets#7"]![0]!.comments.map((c) => c.body)).toEqual(["Use a map.", `Done: a map now, in abc1234.\n\n🤖 AI generated`]);
      expect(postedRows(pr)).toEqual([{ github_id: 3, thread: "T1", path: "src/a.ts", line: 3, posted: 1 }]);
      await client.close();
    });

    it("replies in a file comment's thread as in a line's", async () => {
      const { pr, client } = await sent();
      expect(text(await call(client, 2, "Mentioned under Options."))).toBe(replyPostedText("https://github.com/acme/widgets/pull/7#discussion_r3"));
      expect(replyCalls()[0]!.slice(0, 2)).toEqual(["api", "repos/acme/widgets/pulls/7/comments/2/replies"]);
      expect(gh()["acme/widgets#7"]![1]!.comments).toHaveLength(2);
      expect(postedRows(pr)).toEqual([{ github_id: 3, thread: "T2", path: "README.md", line: null, posted: 1 }]);
      await client.close();
    });

    it("does not double a footer the agent wrote", async () => {
      const { client } = await sent();
      await call(client, 1, `Done.\n\n${REPLY_FOOTER}`);
      expect(replyCalls()[0]![3]).toBe(`body=Done.\n\n${REPLY_FOOTER}`);
      await client.close();
    });

    it("refuses, posting nothing: an empty text, one over 500 characters, a comment not sent to the task", async () => {
      const { pr, client } = await sent();
      const empty = await call(client, 1, "  ");
      expect(empty.isError).toBe(true);
      expect(text(empty)).toContain("The reply is empty");
      const long = await call(client, 1, "x".repeat(501));
      expect(long.isError).toBe(true);
      expect(text(long)).toBe(
        `The reply is 501 characters long; a reply is at most 500 characters, the line ${REPLY_FOOTER} apart. Shorten it to one or two sentences.`,
      );
      const unknown = await call(client, 9, "Done.");
      expect(unknown.isError).toBe(true);
      expect(text(unknown)).toBe("Comment 9 was not sent to this task: reply only to a comment whose number an automatic answer of sameboard gave you.");
      // Another task's comment.
      const other = await connect(endpoint.issueToken(doingTask("y")));
      expect((await call(other, 1, "Done.")).isError).toBe(true);
      expect(replyCalls()).toEqual([]);
      expect(postedRows(pr)).toEqual([]);
      await client.close();
      await other.close();
    });

    it("says GitHub's message when it refuses the post, and records nothing", async () => {
      const { pr, client } = await sent();
      github({ replyFails: "gh: Resource not accessible by integration (HTTP 403)" });
      const refused = await call(client, 1, "Done.");
      expect(refused.isError).toBe(true);
      expect(text(refused)).toBe(replyRefusedText("gh: Resource not accessible by integration (HTTP 403)"));
      // A comment gone from GitHub: its 404.
      github();
      writeFileSync(comments, JSON.stringify({ "acme/widgets#7": [] }));
      expect(text(await call(client, 2, "Done."))).toBe(replyRefusedText("gh: Parent comment not found (HTTP 404)"));
      expect(postedRows(pr)).toEqual([]);
      await client.close();
    });

    /** The pull request's threads as the next check reads them from the fake's file. */
    const readBack = (pr: number) =>
      recordReviewComments(
        db,
        pr,
        (gh()["acme/widgets#7"] as unknown as ReturnType<typeof ghThreads>).map((t) => ({
          id: t.id,
          resolved: false,
          outdated: false,
          path: t.path,
          line: t.line,
          comments: t.comments.map((c) => ({ githubId: c.databaseId, author: c.author.login, association: c.authorAssociation ?? "", body: c.body, createdAt: c.createdAt })),
        })),
      );
    /** Send what the next check found, as the daemon does, the task waiting with an ask. */
    function sendNext(task: number, pr: number) {
      db.exec(`INSERT INTO messages (task_id, kind, body) VALUES (${task}, 'question', 'Replied.')`);
      db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(task);
      return sendReviewComments(db, pr, 0, () => "comments");
    }

    it("on a time-out says it is not known whether the reply was posted, and not to retry", async () => {
      const { client } = await sent();
      github({ replyHangs: 5000 });
      const result = await call(client, 1, "Done.");
      expect(result.isError).toBe(true);
      expect(text(result)).not.toContain("nothing was posted");
      expect(text(result)).toContain("not known whether");
      expect(text(result)).toContain("Do not call reply_comment again");
      // GitHub took it all the same.
      expect(gh()["acme/widgets#7"]![0]!.comments).toHaveLength(2);
      await client.close();
    });

    it("does not send back as new a reply GitHub took when the time limit ran out", async () => {
      const { task, pr, client } = await sent();
      github({ replyHangs: 5000 });
      expect(text(await call(client, 1, "Done."))).toContain("not known whether");
      readBack(pr);
      expect(sendNext(task, pr)).toEqual({ sent: false, reason: "none" });
      expect(postedRows(pr)).toEqual([{ github_id: 3, thread: "T1", path: "src/a.ts", line: 3, posted: 1 }]);
      await client.close();
    });

    it("still sends a comment ending with the footer in a thread where no post was left unknown", async () => {
      const { task, pr, client } = await sent();
      const file = gh();
      (file["acme/widgets#7"]![0]!.comments as unknown[]).push({
        databaseId: 3,
        author: { login: "alice" },
      authorAssociation: "OWNER",
        body: `Copied by hand.\n\n${REPLY_FOOTER}`,
        createdAt: "2026-12-15T10:00:09Z",
        state: "SUBMITTED",
      });
      writeFileSync(comments, JSON.stringify(file));
      readBack(pr);
      expect(sendNext(task, pr)).toMatchObject({ sent: true, comments: 1 });
      await client.close();
    });

    it("refuses a second reply to a comment sameboard already replied to, until someone else writes after it", async () => {
      const { task, pr, client } = await sent();
      expect((await call(client, 1, "Done.")).isError).toBeFalsy();
      const again = await call(client, 1, "Done, again.");
      expect(again.isError).toBe(true);
      expect(text(again)).toContain("already");
      expect(replyCalls()).toHaveLength(1);
      expect(gh()["acme/widgets#7"]![0]!.comments).toHaveLength(2);
      // The other thread is not held by it.
      expect((await call(client, 2, "Mentioned.")).isError).toBeFalsy();
      // Alice answers in the thread: a reply to her is taken again.
      const file = gh();
      (file["acme/widgets#7"]![0]!.comments as unknown[]).push({
        databaseId: 9,
        author: { login: "alice" },
      authorAssociation: "OWNER",
        body: "Not quite.",
        createdAt: new Date().toISOString(),
        state: "SUBMITTED",
      });
      writeFileSync(comments, JSON.stringify(file));
      readBack(pr);
      expect(sendNext(task, pr)).toMatchObject({ sent: true, comments: 1 });
      expect((await call(client, 9, "Fixed now.")).isError).toBeFalsy();
      // Answered again: the thread ends with sameboard's reply, whichever of its comments is named.
      expect((await call(client, 1, "Fixed now, too.")).isError).toBe(true);
      expect(replyCalls()).toHaveLength(3);
      await client.close();
    });
  });

  // Task 432: with `review.handback-checks` on, a hand-back is refused while the pull request's head lacks the
  // base's tip, or the text does not name the head commit.
  describe("the hand-back's checks on its pull request (review.handback-checks)", () => {
    const PR = "https://github.com/acme/widgets/pull/9";
    const HEAD = "ab12cd3" + "0".repeat(33);
    const BASE_TIP = "f00dbee" + "1".repeat(33);
    const saved: Record<string, string | undefined> = {};
    let calls: string;
    let gh: Record<string, unknown>;
    beforeEach(() => {
      for (const k of ["FAKE_GH_STATES", "FAKE_GH_RECORD", "FAKE_GH_DELAY_MS"]) saved[k] = process.env[k];
      process.env.FAKE_GH_STATES = join(home, "states.json");
      calls = join(home, "gh-calls");
      process.env.FAKE_GH_RECORD = calls;
      gh = { [PR]: { state: "OPEN", headRefOid: HEAD, baseRefName: "main", statusCheckRollup: [], mergeable: "MERGEABLE" } };
      writeStates();
    });
    afterEach(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const writeStates = () => writeFileSync(process.env.FAKE_GH_STATES!, JSON.stringify(gh));
    const behind = () => {
      gh["compare:acme/widgets"] = { behindBy: 2, baseSha: BASE_TIP };
      writeStates();
    };
    const ghCalls = () => {
      try {
        return readFileSync(calls, "utf8").trim().split("\n").filter((l) => l !== "");
      } catch {
        return [];
      }
    };
    const on = () => setSetting(db, "review.handback-checks", "on", { level: "user" });
    async function builder(): Promise<Client> {
      const client = await connect(endpoint.issueToken(doingTask("x")));
      await client.callTool({ name: "pull_request", arguments: { url: PR } });
      return client;
    }
    const handBack = (client: Client, question: string) =>
      client.callTool({ name: "ask", arguments: { question, kind: "handback" } });

    it("refuses a head that lacks the base's tip, naming that commit, and records nothing", async () => {
      on();
      behind();
      const client = await builder();
      const r = await handBack(client, `Done at ${HEAD.slice(0, 7)}`);
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(
        `Not recorded: the head of ${PR} (ab12cd3) does not contain main at f00dbee. Merge main into the branch, run the checks again, push, then hand back again.`,
      );
      expect(getTask(db, 1).state).toBe("doing");
      expect(listOpenAsks(db)).toEqual([]);
      await client.close();
    });

    it("refuses a text that does not name the head commit, saying which it is", async () => {
      on();
      const client = await builder();
      for (const question of ["Done, verify passed", "Done at ab12cd, abc1234, deadbeef", "Done at ab12cd4"]) {
        const r = await handBack(client, question);
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(new RegExp(`must name the head commit of ${PR}, which is ab12cd3\\. `));
      }
      expect(getTask(db, 1).state).toBe("doing");
      await client.close();
    });

    it("records a hand-back that holds the base's tip and names the head, short, full or in capitals", async () => {
      on();
      for (const named of [HEAD.slice(0, 7), HEAD, HEAD.slice(0, 12).toUpperCase()]) {
        const client = await builder();
        const r = await handBack(client, `Evidence run on commit ${named} (verify green)`);
        expect(text(r)).toBe(ASK_RECORDED);
        await client.close();
        db.prepare("DELETE FROM messages").run();
        db.prepare("DELETE FROM pull_requests").run();
        db.prepare("UPDATE tasks SET state = 'doing'").run();
      }
    });

    it("changes nothing with the setting off, and runs no gh", async () => {
      behind();
      const client = await builder();
      const r = await handBack(client, "Done, no commit named");
      expect(text(r)).toBe(ASK_RECORDED);
      expect(ghCalls()).toEqual([]);
      await client.close();
    });

    it("can be set for one repository", async () => {
      setSetting(db, "review.handback-checks", "on", { level: "repository", repository: "acme/widgets" });
      const client = await builder();
      expect((await handBack(client, "Done")).isError).toBe(true);
      await client.close();
    });

    for (const [type, title] of [
      ["investigator", "Findings"],
      ["designer", "Decision"],
      ["lead", "Brief"],
    ] as const) {
      it(`changes nothing for ${article(type)} ${type} task, which has no pull request, and runs no gh`, async () => {
        on();
        behind();
        execFileSync("git", ["init", "-q", join(home, "repo")]);
        createTask(db, "study", join(home, "repo"), type, undefined, "ready");
        const id = claimNextReadyTask(db)!.id;
        addDoc(db, { task: id }, title, "x");
        const client = await connect(endpoint.issueToken(id));
        const r = await handBack(client, "Done, no commit named");
        expect(text(r)).toBe(ASK_RECORDED);
        expect(ghCalls()).toEqual([]);
        await client.close();
      });
    }

    it("refuses nothing when gh fails", async () => {
      on();
      gh = {};
      writeStates();
      const client = await builder();
      expect(text(await handBack(client, "Done"))).toBe(ASK_RECORDED);
      await client.close();
    });

    it("refuses nothing past its time limit for the whole reading", async () => {
      behind();
      on();
      await endpoint.close();
      endpoint = await startToolEndpoint(db, { handBackCheckMs: 300 });
      process.env.FAKE_GH_DELAY_MS = "5000";
      const client = await builder();
      const started = Date.now();
      expect(text(await handBack(client, "Done"))).toBe(ASK_RECORDED);
      expect(Date.now() - started).toBeLessThan(3000);
      await client.close();
    });

    it("does not check a pull request already approved", async () => {
      on();
      behind();
      const client = await builder();
      db.prepare("UPDATE pull_requests SET approved_head = ?").run(HEAD);
      expect(text(await handBack(client, "Done after the merge queue's resolution"))).toBe(ASK_RECORDED);
      expect(ghCalls()).toEqual([]);
      await client.close();
    });

    it("does not check the base of a repository merged by rebase, but still the head's name", async () => {
      on();
      behind();
      setSetting(db, "merge.method", "rebase", { level: "repository", repository: "acme/widgets" });
      const client = await builder();
      const r = await handBack(client, "Done");
      expect(text(r)).toMatch(/must name the head commit/);
      expect(text(await handBack(client, `Done at ${HEAD.slice(0, 7)}`))).toBe(ASK_RECORDED);
      expect(ghCalls().some((c) => c.includes("compare"))).toBe(false);
      await client.close();
    });

    it("refuses what is refused anyway before reading GitHub: an ask already open", async () => {
      on();
      const client = await builder();
      await client.callTool({ name: "ask", arguments: { question: "which?" } });
      const before = ghCalls().length;
      const r = await handBack(client, "Done");
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/already/i);
      expect(ghCalls().length).toBe(before);
      await client.close();
    });

    it("lets a hand-back with impossible through unchecked", async () => {
      on();
      behind();
      const client = await builder();
      const r = await client.callTool({ name: "ask", arguments: { question: "stuck", kind: "handback", impossible: "ci is down" } });
      expect(text(r)).toBe(ASK_RECORDED);
      expect(ghCalls()).toEqual([]);
      await client.close();
    });
  });
  describe("check_log", () => {
    const PR = "https://github.com/acme/widgets/pull/7";
    const job = (name: string, id: number, conclusion: string) => ({
      __typename: "CheckRun",
      name,
      status: conclusion === "" ? "IN_PROGRESS" : "COMPLETED",
      conclusion,
      detailsUrl: `https://github.com/acme/widgets/actions/runs/900/job/${id}?pr=7`,
    });
    const saved: Record<string, string | undefined> = {};
    let calls: string;
    beforeEach(() => {
      for (const k of ["FAKE_GH_STATES", "FAKE_GH_LOGS", "FAKE_GH_RECORD", "FAKE_GH_LOGGED_OUT", "SAMEBOARD_GH_BIN"]) saved[k] = process.env[k];
      process.env.FAKE_GH_STATES = join(home, "states.json");
      process.env.FAKE_GH_LOGS = join(home, "logs.json");
      calls = join(home, "gh-calls");
      process.env.FAKE_GH_RECORD = calls;
    });
    afterEach(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const github = (rollup: object[], logs: Record<string, unknown>) => {
      writeFileSync(process.env.FAKE_GH_STATES!, JSON.stringify({ [PR]: { state: "OPEN", headRefOid: "b".repeat(40), statusCheckRollup: rollup, mergeable: "MERGEABLE" } }));
      writeFileSync(process.env.FAKE_GH_LOGS!, JSON.stringify(logs));
    };
    async function withPullRequest(): Promise<Client> {
      const client = await connect(endpoint.issueToken(doingTask("x")));
      await client.callTool({ name: "pull_request", arguments: { url: PR } });
      return client;
    }

    it("gives the failed jobs' logs, fetched by the daemon with gh, and names checks still running", async () => {
      github([job("ci", 11, "FAILURE"), job("lint", 12, "SUCCESS"), job("e2e", 13, "")], {
        "11": "ci\tTest\t2026-12-10T10:00:00Z FAIL test/sum.test.ts > adds\nci\tTest\t2026-12-10T10:00:01Z expected 3, got 4\n",
      });
      const client = await withPullRequest();
      const result = await client.callTool({ name: "check_log", arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(text(result)).toBe(
        `1 check failed on ${PR} at commit bbbbbbb. Still running: e2e.\n\n` +
          "--- ci: https://github.com/acme/widgets/actions/runs/900/job/11?pr=7\n" +
          "ci\tTest\t2026-12-10T10:00:00Z FAIL test/sum.test.ts > adds\nci\tTest\t2026-12-10T10:00:01Z expected 3, got 4",
      );
      // One gh call for the checks, one for the failed job's log, in its repository: nothing else.
      const args = jsonLines<string[]>(calls);
      expect(args.slice(1)).toEqual([["run", "view", "--job", "11", "--log-failed", "-R", "acme/widgets"]]);
      // With the pull request named, the same; one not registered for the task is refused.
      expect(text(await client.callTool({ name: "check_log", arguments: { url: PR } }))).toBe(text(result));
      const other = await client.callTool({ name: "check_log", arguments: { url: "https://github.com/acme/widgets/pull/8" } });
      expect(other.isError).toBe(true);
      expect(text(other)).toBe("https://github.com/acme/widgets/pull/8 is not a pull request registered for this task.");
      await client.close();
    });

    it("says when no check failed, and when the task has no pull request", async () => {
      github([job("ci", 11, "SUCCESS")], {});
      const client = await withPullRequest();
      expect(text(await client.callTool({ name: "check_log", arguments: {} }))).toBe(`No check has failed on ${PR} at commit bbbbbbb.`);
      const bare = await connect(endpoint.issueToken(doingTask("y")));
      const none = await bare.callTool({ name: "check_log", arguments: {} });
      expect(none.isError).toBe(true);
      expect(text(none)).toBe(NO_PULL_REQUEST_FOR_LOG);
      await client.close();
      await bare.close();
    });

    it("cuts a long log to its end, saying so", async () => {
      const long = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n");
      github([job("ci", 11, "FAILURE")], { "11": long });
      const client = await withPullRequest();
      const reply = text(await client.callTool({ name: "check_log", arguments: {} }));
      const log = reply.split("--- ci: https://github.com/acme/widgets/actions/runs/900/job/11?pr=7\n")[1]!;
      const lines = log.split("\n");
      expect(lines[0]).toBe(`${CUT_LOG_START} 300 earlier lines left out: the limit is the last 200 lines, at most 20000 characters]`);
      expect(lines.slice(1)).toEqual(Array.from({ length: CHECK_LOG_MAX_LINES }, (_, i) => `line ${i + 301}`));
      await client.close();
    });

    it("cuts by characters too, keeping whole lines, and keeps a short log as it is", () => {
      const wide = Array.from({ length: 100 }, (_, i) => `${i}`.padEnd(999, "x")).join("\n");
      const cut = cutLog(wide).split("\n");
      expect(cut[0]).toBe(`${CUT_LOG_START} 80 earlier lines left out: the limit is the last 200 lines, at most 20000 characters]`);
      expect(cut.slice(1).join("\n").length).toBeLessThanOrEqual(CHECK_LOG_MAX_CHARS);
      expect(cut[1]!.startsWith("80x")).toBe(true);
      expect(cut.at(-1)!.startsWith("99x")).toBe(true);
      const one = cutLog("y".repeat(CHECK_LOG_MAX_CHARS + 5));
      expect(one).toBe(`${CUT_LOG_START} 0 earlier lines left out, and the start of the last one: the limit is the last 200 lines, at most 20000 characters]\n${"y".repeat(CHECK_LOG_MAX_CHARS)}`);
      expect(cutLog("a\r\nb\n\n")).toBe("a\nb");
    });

    it("says in one line with its link why a log could not be fetched", async () => {
      github(
        [
          job("ci", 11, "FAILURE"),
          job("e2e", 13, "FAILURE"),
          { __typename: "StatusContext", context: "deploy/preview", state: "ERROR", targetUrl: "https://vercel.example/deploy/1" },
        ],
        { "11": { fails: "failed to get run log: log not found" } },
      );
      const client = await withPullRequest();
      expect(text(await client.callTool({ name: "check_log", arguments: {} }))).toBe(
        [
          `3 checks failed on ${PR} at commit bbbbbbb.`,
          "--- ci: its log could not be fetched (failed to get run log: log not found); open https://github.com/acme/widgets/actions/runs/900/job/11?pr=7",
          "--- e2e: its log could not be fetched (failed to get run log: log not found); open https://github.com/acme/widgets/actions/runs/900/job/13?pr=7",
          "--- deploy/preview: its log could not be fetched (it is not a GitHub Actions job, so it has no log sameboard can fetch); open https://vercel.example/deploy/1",
        ].join("\n\n"),
      );
      // gh logged out: the checks cannot be read at all, in one line.
      process.env.FAKE_GH_LOGGED_OUT = "1";
      writeFileSync(process.env.FAKE_GH_STATES!, "{}");
      expect(text(await client.callTool({ name: "check_log", arguments: {} }))).toBe(
        `Could not read the checks of ${PR}: fake gh: could not resolve to a PullRequest`,
      );
      // No gh at all.
      process.env.SAMEBOARD_GH_BIN = join(home, "no-such-gh");
      expect(text(await client.callTool({ name: "check_log", arguments: {} }))).toBe(
        `Could not read the checks of ${PR}: ${join(home, "no-such-gh")} was not found`,
      );
      await client.close();
    });

    it("says why a log could not be fetched when gh can read the checks but is logged out for the logs", async () => {
      github([job("ci", 11, "FAILURE")], { "11": "never shown" });
      process.env.FAKE_GH_LOGGED_OUT = "1";
      const client = await withPullRequest();
      expect(text(await client.callTool({ name: "check_log", arguments: {} }))).toBe(
        `1 check failed on ${PR} at commit bbbbbbb.\n\n--- ci: its log could not be fetched (To get started with GitHub CLI, please run:  gh auth login); open https://github.com/acme/widgets/actions/runs/900/job/11?pr=7`,
      );
      await client.close();
    });
  });
});

describe("custom types in the agent tools (ADR 0016)", () => {
  it("leaves every text as it was while no custom type exists (pinned from main before slice C)", async () => {
    const old = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "tool-descriptions-no-custom-type.json"), "utf8")) as Record<string, string>;
    expect(createTaskDescription(db, 7, DEFAULT_TASKS_PER_TASK)).toBe(old.createTask);
    expect(fileTriageDescription(db, DEFAULT_TASKS_PER_TASK)).toBe(old.fileTriage);
    expect(editTaskDescription(db)).toBe(old.editTask);
    expect(typeArgumentDescription(db)).toBe(old.typeArgument);
    // Since slice H of human-tasks#362, create_task names the type human; the pin's createTask and editTask changed with it.
    expect(typeArgumentDescription(db, true)).toBe(old.createTaskTypeArgument);
    expect(editTaskTypeArgument(db)).toBe(old.editTaskType);
    const client = await connect(endpoint.issueToken(doingTask("x")));
    const tools = (await client.listTools()).tools;
    const arg = (tool: string) => (tools.find((t) => t.name === tool)!.inputSchema.properties!.type as { description: string }).description;
    expect(arg("create_task")).toBe(old.createTaskTypeArgument);
    expect(arg("file_triage")).toBe(old.typeArgument);
    expect(arg("edit_task")).toBe(old.editTaskType);
    await client.close();
  });

  const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const description = async (client: Client, tool: string) => (await client.listTools()).tools.find((t) => t.name === tool)!;

  it("names each custom type with its summary and what it hands back in the type argument and the tools' descriptions", async () => {
    addReviewer(db);
    addReleaser(db);
    const client = await connect(endpoint.issueToken(doingTask("x")));
    for (const tool of ["create_task", "file_triage"]) {
      const t = await description(client, tool);
      const type = (t.inputSchema.properties!.type as { description: string }).description;
      expect(type).toContain(tool === "create_task" ? "builder, fixer, investigator, designer, lead, human, releaser, reviewer" : "builder, fixer, investigator, designer, lead, releaser, reviewer");
      expect(type).toContain("reviewer: Reviews a pull request (hands back a doc titled Review)");
      expect(type).toContain("releaser: Prepares a release (hands back a pull request)");
      expect(t.description).toContain("reviewer: Reviews a pull request (hands back a doc titled Review)");
    }
    const edit = await description(client, "edit_task");
    expect(edit.description).toContain("reviewer: Reviews a pull request (hands back a doc titled Review)");
    const editType = (edit.inputSchema.properties!.type as { description: string }).description;
    expect(editType).toContain("reviewer: Reviews a pull request (hands back a doc titled Review)");
    expect(editType).toContain("releaser: Prepares a release (hands back a pull request)");
    expect(editType).not.toContain("builder:");
    // Only the custom types are "the developer's own".
    const triage = (await description(client, "file_triage")).description!;
    expect(triage).toContain("or one of the developer's own types (releaser: Prepares a release (hands back a pull request); reviewer: Reviews a pull request (hands back a doc titled Review))");
    expect(triage).not.toMatch(/developer's own types \(builder/);
    await client.close();
  });

  it("offers a type added while the daemon runs to the agents started after it, with no restart", async () => {
    const id = doingTask("x");
    const before = await connect(endpoint.issueToken(id));
    expect((await description(before, "create_task")).description).not.toContain("reviewer");
    await before.close();
    addReviewer(db);
    const after = await connect(endpoint.issueToken(id));
    expect((await description(after, "create_task")).description).toContain("reviewer: Reviews a pull request");
    await after.close();
  });

  it("accepts a custom type in create_task from a lead (its slice), file_triage and edit_task", async () => {
    mkdirSync(join(home, "repo"));
    execFileSync("git", ["init", "-q", join(home, "repo")]);
    addReviewer(db);
    addReleaser(db);
    createTask(db, "lead", join(home, "repo"), "lead", undefined, "ready");
    const lead = claimNextReadyTask(db)!.id;
    const client = await connect(endpoint.issueToken(lead));
    expect(text(await call(client, "create_task", { type: "reviewer", title: "Review it", description: "d" }))).toContain("Created");
    expect(getTask(db, 2)).toMatchObject({ type: "reviewer", createdBy: lead });
    expect(text(await call(client, "file_triage", { type: "releaser", title: "Release", description: "a unique release problem zzz" }))).toContain("Filed triage task");
    expect(getTask(db, 3)).toMatchObject({ type: "releaser", triage: true });
    expect(text(await call(client, "edit_task", { task: 2, type: "releaser" }))).not.toMatch(/not a type/);
    expect(getTask(db, 2).type).toBe("releaser");
    // An unknown type is refused naming the custom ones too.
    const bad = await call(client, "create_task", { type: "nosuch", title: "t", description: "d" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("releaser, reviewer");
    await client.close();
  });
});
