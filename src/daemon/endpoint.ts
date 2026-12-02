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
  ASK_KINDS,
  DecisionsError,
  MAX_DECISIONS,
  MAX_DETAIL_LINES,
  MAX_OPTIONS,
  MIN_OPTIONS,
  createTaskForAgent,
  DependencyCircleError,
  listDependencies,
  SelfDependencyError,
  type TaskRef,
  editTaskForAgent,
  TaskAlreadyClosedError,
  TaskNotInProjectError,
  UnknownTaskError,
  fileTriageTask,
  EmptyDescriptionError,
  EmptyModelError,
  MAX_TASKS_CREATED_BY_TASK,
  TaskLimitError,
  UnknownProjectError,
  WorkingDirectoryError,
  type Ask,
  type AskKind,
  type Doc,
  DocBodyError,
  DocFolderError,
  docName,
  DocTitleError,
  listAgentDocs,
  MAX_DOC_BODY,
  ProjectArchivedError,
  readAgentDoc,
  TaskDocFolderError,
  UnknownDocError,
  writeAgentDoc,
  addNote,
  EmptyQuestionError,
  MAX_NOTE,
  MAX_NOTES_PER_TASK,
  NoteLimitError,
  NoteTaskNotDoingError,
  NoteTextError,
  type PullRequest,
  PullRequestUrlError,
  registerPullRequest,
  PullRequestNotExpectedError,
  TaskClosedError,
  TaskNotDoingError,
  HandBackMissingError,
  ImpossibleNotHandBackError,
  TASK_TYPES,
  TypeNeedsRepositoryError,
  UnknownTaskTypeError,
} from "../core/index.js";

export const ASK_DESCRIPTION =
  "Ask the developer a question, or tell them the work is finished and ready to check. This is the only way to reach the developer. Your turn must end right after calling it. kind says what you want from them: question (a decision or information; the default), plan (a plan waits for their approval) or handback (the work is finished, please check it). decisions (optional) are choices the developer can answer by picking: use them for a real choice between named alternatives, with the one you recommend. The developer can always answer in their own words instead. You get the answer as plain text.";

/** What the agent is told about the `kind` argument of `ask`. */
export const ASK_KIND_DESCRIPTION =
  "question: you need a decision or information (the default, so a plain question needs no kind). plan: a plan waits for the developer's approval. handback: the work is finished, please check it.";

/** What the agent is told about the `decisions` argument of `ask`. */
export const ASK_DECISIONS_DESCRIPTION = `At most ${MAX_DECISIONS} decisions. Each has a title (one line), ${MIN_OPTIONS} to ${MAX_OPTIONS} options (a label of one line, different from the others', and optionally a detail of at most ${MAX_DETAIL_LINES} lines), and optionally recommended: the number of the option you recommend, counted from 1.`;

/** What the agent is told about the `impossible` argument of `ask`. */
export const ASK_IMPOSSIBLE_DESCRIPTION =
  "Only with kind handback, and only when this task's type requires a deliverable (such as a pull request) that cannot be delivered: say why. Switch refuses a hand-back that lacks the deliverable unless this says why; the developer reads it with your hand-back.";

export const ASK_RECORDED =
  "Recorded: the developer has been asked. End your turn now. Do not continue working and do not call ask again.";

export const PULL_REQUEST_DESCRIPTION =
  "Register a pull request you opened for this task, by its full link (https://github.com/<owner>/<repo>/pull/<number>). Switch then watches it and closes the task once it is merged. Call it once for each pull request, right after opening it. It does not reach the developer: report with ask as usual.";

export const PULL_REQUEST_RECORDED =
  "Recorded: this pull request is now watched, and merging it will close the task. Carry on: the developer has not been told, so report with ask as usual.";

export const DOC_WRITE_DESCRIPTION = `Write a doc: a titled Markdown text kept by Switch, for anything too long for an ask (a plan, findings, a report). scope "task" (the default) attaches it to this task; scope "project" puts it among the project's own docs, for every task of the project; use it only when the developer or the task explicitly asks. A project doc can be put in a folder (folder: one name of lower case letters, digits and dashes, such as "adr" for decisions; a task doc has none); omitted when replacing, the doc keeps its folder. A doc with the same title in that place is replaced, titles being unique across the project's folders. At most ${MAX_DOC_BODY} characters. It does not reach the developer: name the doc in your ask when they should read it.`;

export const DOC_READ_DESCRIPTION =
  "Read a doc of this task's project by its number (from doc_list): this task's docs, the project's own docs, and other tasks' docs of the project.";

export const DOC_LIST_DESCRIPTION =
  "List the docs of this task's project: number, folder/title, where each belongs (this task, the project, or another task, which you can read but not write), and when it was last written. A project's own docs can be sorted into folders (for example adr for decisions); give folder to list only that folder's docs, without reading every doc.";

/** create_task's description for the agent of task `taskId`, which it names so that a new task can depend on it. */
export const createTaskDescription = (taskId: number): string => `Create a new task for Switch: the description says what its agent is to do. It is created in the developer's backlog and does not start until the developer makes it ready. project, dir and model are optional: by default the new task is in this task's project, works in this task's directory, and runs on the default model. A relative dir is taken from this task's directory. depends_on (optional) lists the numbers of existing tasks, this one (number ${taskId}) included, that must be Done before the new task starts: use it when the new task needs an earlier one merged. type (optional) is one of ${TASK_TYPES.map((t) => t.name).join(", ")}; it chooses the new task's routine (feature: plan, build with tests, pull request, in a git repository); leave it out when unsure. To order several tasks, create them in order, naming in each call the numbers earlier replies gave you. At most ${MAX_TASKS_CREATED_BY_TASK} tasks per task. It does not reach the developer: report with ask as usual.`;

/** The reply to a task created by `create_task`; `label` is `<project>#<number>`, `dependsOn` the tasks it depends on. */
export function taskCreatedReply(label: string, dependsOn: readonly TaskRef[] = []): string {
  const depends =
    dependsOn.length > 0
      ? ` It depends on ${dependsOn.map((d) => `${d.project}#${d.id} (${d.state})`).join(", ")}.`
      : "";
  return `Created task ${label}.${depends} It waits in the backlog until the developer makes it ready; the developer has not been told, so mention it in your ask when it matters.`;
}

export const FILE_TRIAGE_DESCRIPTION = `File a problem you noticed that is outside your task (a bug, a wrong doc, something worth a look), for the developer to triage, instead of fixing it yourself. Give only the description: what is wrong, where, and how you saw it, written for someone without your context. Switch does the rest: the task is created in the developer's backlog, marked as triage filed by this task, in this task's project and directory, and does not start until the developer makes it ready. Counts towards the ${MAX_TASKS_CREATED_BY_TASK} tasks one task may create. It does not reach the developer: report with ask as usual.`;

export const EDIT_TASK_DESCRIPTION =
  "Change the description of a task of this task's project, this one included, by its number: the new description replaces the old one whole. Only an open task (not Done or Dropped). Its agent reads the description when the task first starts: a task that has started keeps the one it started with. It does not reach the developer: report with ask as usual.";

export const NOTE_DESCRIPTION = `Add a line to this task's conversation and carry on working: to acknowledge a message the developer sent while you worked, or for a milestone the task asked to be told about. It notifies nobody and does not end your turn; it is not an ask, and you must still call ask before you stop. Never for a question or the final report: those go through ask. At most ${MAX_NOTE} characters, and at most ${MAX_NOTES_PER_TASK} notes per task.`;

/** The reply to a note recorded by `note`. */
export const NOTE_RECORDED =
  "Recorded in the task's conversation. The developer has not been notified. Carry on with the task.";

/** The reply to a description changed by `edit_task`; `label` is `<project>#<number>`. */
export function taskEditedReply(label: string, started: boolean): string {
  return `Changed the description of task ${label}.${started ? " Its agent has started and keeps the description it started with." : ""} The developer has not been told, so mention it in your ask when it matters.`;
}

/** The reply to a task filed by `file_triage`; `label` is `<project>#<number>`. */
export function triageFiledReply(label: string): string {
  return `Filed triage task ${label}. It waits in the backlog; the developer has not been told, so mention it in your ask or pull request when it matters.`;
}

/** Where a doc belongs, as the agent of task `taskId` sees it. */
function agentPlace(doc: Doc, taskId: number): string {
  if (doc.taskId === null) return doc.folder === null ? "project" : `project, folder ${doc.folder}`;
  if (doc.taskId === taskId) return "this task";
  return `task ${doc.taskId} (read only)`;
}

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
  /** Called once for each pull request newly registered; not for a repeat or a refusal. */
  onPullRequest?: (pullRequest: PullRequest) => void;
}

function buildServer(db: DatabaseSync, taskId: number, options: ToolEndpointOptions): McpServer {
  const server = new McpServer({ name: "switch", version: "0.0.0" });
  server.registerTool(
    "ask",
    {
      description: ASK_DESCRIPTION,
      inputSchema: {
        question: z.string(),
        kind: z.enum(ASK_KINDS as [AskKind, ...AskKind[]]).optional().describe(ASK_KIND_DESCRIPTION),
        // The shape only: the limits are the core's. Strict inside, so a misspelt field
        // is refused rather than lost.
        decisions: z
          .array(
            z
              .object({
                title: z.string(),
                options: z.array(z.object({ label: z.string(), detail: z.string().optional() }).strict()),
                recommended: z.number().int().optional(),
              })
              .strict(),
          )
          .optional()
          .describe(ASK_DECISIONS_DESCRIPTION),
        impossible: z.string().optional().describe(ASK_IMPOSSIBLE_DESCRIPTION),
      },
    },
    async ({ question, kind, decisions, impossible }) => {
      let ask: Ask;
      try {
        ask = askDeveloper(db, taskId, question, kind, decisions, impossible);
      } catch (err) {
        const refused =
          err instanceof HandBackMissingError ||
          err instanceof ImpossibleNotHandBackError ||
          err instanceof AskAlreadyOpenError ||
          err instanceof TaskNotDoingError ||
          err instanceof EmptyQuestionError ||
          err instanceof DecisionsError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      options.onAsk?.(ask);
      return { content: [{ type: "text", text: ASK_RECORDED }] };
    },
  );
  server.registerTool(
    "pull_request",
    { description: PULL_REQUEST_DESCRIPTION, inputSchema: { url: z.string() } },
    async ({ url }) => {
      let registered: ReturnType<typeof registerPullRequest>;
      try {
        registered = registerPullRequest(db, taskId, url);
      } catch (err) {
        const refused =
          err instanceof PullRequestUrlError || err instanceof TaskClosedError || err instanceof PullRequestNotExpectedError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      if (registered.added) options.onPullRequest?.(registered.pullRequest);
      return { content: [{ type: "text", text: PULL_REQUEST_RECORDED }] };
    },
  );
  server.registerTool(
    "doc_write",
    {
      description: DOC_WRITE_DESCRIPTION,
      inputSchema: {
        title: z.string(),
        body: z.string(),
        scope: z.enum(["task", "project"]).optional(),
        folder: z.string().optional(),
      },
    },
    async ({ title, body, scope, folder }) => {
      let written: ReturnType<typeof writeAgentDoc>;
      try {
        written = writeAgentDoc(db, taskId, scope ?? "task", title, body, folder);
      } catch (err) {
        const refused =
          err instanceof DocTitleError ||
          err instanceof DocBodyError ||
          err instanceof DocFolderError ||
          err instanceof TaskDocFolderError ||
          err instanceof ProjectArchivedError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      const { doc, replaced } = written;
      const where = doc.taskId === null ? `the project's docs` : "this task";
      return {
        content: [
          {
            type: "text",
            text: `${replaced ? "Replaced" : "Saved"} doc ${doc.id}, "${docName(doc)}", on ${where}. The developer has not been told: name the doc in your ask when they should read it.`,
          },
        ],
      };
    },
  );
  server.registerTool(
    "doc_read",
    { description: DOC_READ_DESCRIPTION, inputSchema: { number: z.number().int() } },
    async ({ number }) => {
      let doc: Doc;
      try {
        doc = readAgentDoc(db, taskId, number);
      } catch (err) {
        if (!(err instanceof UnknownDocError)) throw err;
        return { content: [{ type: "text", text: `${err.message} Use doc_list to see the docs you can read.` }], isError: true };
      }
      const head = `Doc ${doc.id}: ${docName(doc)} (${agentPlace(doc, taskId)}; last written by ${doc.writtenBy}, ${doc.updatedAt})`;
      return { content: [{ type: "text", text: `${head}\n\n${doc.body}` }] };
    },
  );
  server.registerTool(
    "doc_list",
    { description: DOC_LIST_DESCRIPTION, inputSchema: { folder: z.string().optional() } },
    async ({ folder }) => {
      let docs: Doc[];
      try {
        docs = listAgentDocs(db, taskId, folder);
      } catch (err) {
        if (!(err instanceof DocFolderError)) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      const text =
        docs.length > 0
          ? docs.map((d) => `${d.id}. ${docName(d)} (${agentPlace(d, taskId)}; updated ${d.updatedAt})`).join("\n")
          : folder === undefined
            ? "The project has no docs yet."
            : `The project has no docs in folder ${folder}.`;
      return { content: [{ type: "text", text }] };
    },
  );
  server.registerTool(
    "create_task",
    {
      description: createTaskDescription(taskId),
      // Strict: a misspelt depends_on is refused rather than ignored, which would
      // create a task that does not wait.
      inputSchema: z
        .object({
          description: z.string(),
          project: z.string().optional(),
          dir: z.string().optional(),
          model: z.string().optional(),
          depends_on: z.array(z.number().int()).optional(),
          type: z.string().optional(),
        })
        .strict(),
    },
    async ({ description, project, dir, model, depends_on, type }) => {
      let task: ReturnType<typeof createTaskForAgent>;
      try {
        task = createTaskForAgent(db, taskId, { description, project, dir, model, dependsOn: depends_on, type });
      } catch (err) {
        const refused =
          err instanceof EmptyDescriptionError ||
          err instanceof EmptyModelError ||
          err instanceof WorkingDirectoryError ||
          err instanceof UnknownProjectError ||
          err instanceof ProjectArchivedError ||
          err instanceof TaskLimitError ||
          err instanceof UnknownTaskError ||
          err instanceof SelfDependencyError ||
          err instanceof DependencyCircleError ||
          err instanceof UnknownTaskTypeError ||
          err instanceof TypeNeedsRepositoryError;
        if (!refused) throw err;
        const message = err instanceof EmptyModelError ? "The model is blank: give a model name, or leave model out." : err.message;
        return { content: [{ type: "text", text: message }], isError: true };
      }
      return { content: [{ type: "text", text: taskCreatedReply(`${task.project}#${task.id}`, listDependencies(db, task.id)) }] };
    },
  );
  server.registerTool(
    "file_triage",
    // Strict: the description is all the agent gives, so a state, a project, a
    // directory or a model is refused rather than ignored.
    { description: FILE_TRIAGE_DESCRIPTION, inputSchema: z.object({ description: z.string() }).strict() },
    async ({ description }) => {
      let task: ReturnType<typeof fileTriageTask>;
      try {
        task = fileTriageTask(db, taskId, description);
      } catch (err) {
        const refused =
          err instanceof EmptyDescriptionError ||
          err instanceof WorkingDirectoryError ||
          err instanceof ProjectArchivedError ||
          err instanceof TaskLimitError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: triageFiledReply(`${task.project}#${task.id}`) }] };
    },
  );
  server.registerTool(
    "edit_task",
    {
      description: EDIT_TASK_DESCRIPTION,
      inputSchema: z.object({ task: z.number().int(), description: z.string() }).strict(),
    },
    async ({ task: id, description }) => {
      let task: ReturnType<typeof editTaskForAgent>["task"];
      try {
        task = editTaskForAgent(db, taskId, id, description).task;
      } catch (err) {
        const refused =
          err instanceof EmptyDescriptionError ||
          err instanceof UnknownTaskError ||
          err instanceof TaskNotInProjectError ||
          err instanceof TaskAlreadyClosedError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      const started = task.state !== "backlog" && task.state !== "ready";
      return { content: [{ type: "text", text: taskEditedReply(`${task.project}#${task.id}`, started) }] };
    },
  );
  server.registerTool(
    "note",
    { description: NOTE_DESCRIPTION, inputSchema: z.object({ text: z.string() }).strict() },
    async ({ text }) => {
      try {
        addNote(db, taskId, text);
      } catch (err) {
        const refused =
          err instanceof NoteTextError || err instanceof NoteLimitError || err instanceof NoteTaskNotDoingError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: NOTE_RECORDED }] };
    },
  );
  return server;
}

function reply(res: ServerResponse, status: number, message: string, headers = {}): void {
  res.writeHead(status, { "Content-Type": "text/plain", ...headers }).end(`${message}\n`);
}

// Serve the agent tools (`ask`, `pull_request`, `doc_write`, `doc_read`, `doc_list`, `create_task`, `file_triage`, `edit_task`, `note`) over MCP's streamable HTTP transport, stateless, at POST /mcp.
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
