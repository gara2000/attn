// The API's shapes are written once, in the server code, and imported here type-only.
import type { AskKind, Decision, Situation, TaskState } from "../../src/core/index.js";
import type {
  CloseRequest,
  DropRequest,
  AttachmentSummary,
  AttachmentUpload,
  ConversationMessage,
  CreateRequest,
  DeleteDocRequest,
  DependenciesRequest,
  DocDetail,
  DocSummary,
  MessageRequest,
  NoteRequest,
  MessageResponse,
  EditDocRequest,
  EditTaskRequest,
  ErrorResponse,
  MoveRequest,
  NewDocRequest,
  NewTaskDocRequest,
  MoveDocRequest,
  NewProjectRequest,
  OpenAskSummary,
  PausedSummary,
  PauseRequest,
  ProjectActionRequest,
  ProjectDetail,
  ProjectRemoved,
  ProjectSummary,
  RenameProjectRequest,
  ReadyRequest,
  RetryRequest,
  StartRequest,
  BacklogRequest,
  LinkRequest,
  ReopenRequest,
  ReopenPreview,
  TaskReopened,
  StatusResponse,
  UsageResponse,
  HoldResponse,
  UsageTotalsResponse,
  TaskCard,
  TaskChanged,
  TaskDetail,
  TaskDocSummary,
  TaskTypeSummary,
  TypeDefinition,
  NewTypeBody,
  ChangeTypeBody,
  WaitingSummary,
  ApprovalRequest,
  ApprovalResponse,
  SettingRow,
  SetSettingRequest,
  ResetSettingRequest,
  TestResult,
  NotifyNextRequest,
  NotifyNextResponse,
  BrowserNotice,
  ActivityResponse,
} from "../../src/daemon/page.js";
// Type-only: watch.ts reads files, which must not reach the browser's bundle.
import type { Block } from "../../src/core/watch.js";
// Type-only: the lanes a card can be dropped on (`dropLanes` on a card, `POST /api/tasks/<n>/drop`, ADR 0021).
import type { BoardLane } from "../../src/core/moves.js";
import { keyHeader } from "./key.js";

export type {
  ActivityResponse,
  Block,
  BoardLane,
  TypeDefinition,
  BrowserNotice,
  AttachmentSummary,
  SettingRow,
  AskKind,
  ConversationMessage,
  Situation,
  Decision,
  CreateRequest,
  DocDetail,
  DocSummary,
  OpenAskSummary,
  PausedSummary,
  ProjectDetail,
  ProjectSummary,
  StatusResponse,
  UsageResponse,
  HoldResponse,
  UsageTotalsResponse,
  TaskCard,
  TaskChanged,
  TaskReopened,
  TaskDetail,
  TaskDocSummary,
  TaskTypeSummary,
  WaitingSummary,
  TaskState,
};

/** A request the API refused; `status` is the HTTP status, so a screen can tell "not found" from a failure. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Whether `error` is the API refusing a browser that does not have the page's key. */
export const isNoKey = (error: unknown): boolean => error instanceof ApiError && error.status === 401;

/** The answer to a request, or an ApiError carrying what the API said when it refused. */
async function readJson<T>(path: string, response: Response): Promise<T> {
  if (!response.ok) throw await refusal(path, response);
  return (await response.json()) as T;
}

/** The ApiError for a refused request: a refusal says why in its body; anything else is named by its status. */
async function refusal(path: string, response: Response): Promise<ApiError> {
  const said = await response
    .json()
    .then((body: Partial<ErrorResponse>) => body.error)
    .catch(() => undefined);
  return new ApiError(typeof said === "string" ? said : `${path}: ${response.status} ${response.statusText}`, response.status);
}

async function getJson<T>(path: string): Promise<T> {
  return readJson<T>(path, await fetch(path, { headers: { Accept: "application/json", ...keyHeader() } }));
}

/**
 * A request that changes something. The daemon takes it only from this page: the
 * browser itself says where a request comes from (Sec-Fetch-Site, Origin), and the body must be JSON.
 * Like every request, it carries the page's key (`key.ts`).
 */
async function postJson<T>(path: string, body: unknown): Promise<T> {
  return readJson<T>(
    path,
    await fetch(path, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...keyHeader() },
      body: JSON.stringify(body),
    }),
  );
}

/** A POST's kin, `PATCH` and `DELETE`: the same checks (JSON, same origin, the page's key). */
async function sendJson<T>(method: "PATCH" | "DELETE", path: string, body: unknown): Promise<T> {
  return readJson<T>(
    path,
    await fetch(path, {
      method,
      headers: { Accept: "application/json", "Content-Type": "application/json", ...keyHeader() },
      body: JSON.stringify(body),
    }),
  );
}

export const statusQuery = {
  queryKey: ["status"],
  queryFn: () => getJson<StatusResponse>("/api/status"),
};

/** The limits of the Claude subscription, as the agents last reported them. */
export const usageQuery = {
  queryKey: ["usage"],
  queryFn: () => getJson<UsageResponse>("/api/usage"),
};

/**
 * The hold on a limit of the Claude subscription, or null. Read again every half-minute as
 * well as at each change: a hold ends at its reset time with nothing written.
 */
export const holdQuery = {
  queryKey: ["hold"],
  queryFn: () => getJson<HoldResponse>("/api/hold"),
  refetchInterval: 30_000,
};

/** Lift the hold: the daemon's next poll starts tasks again. */
export const liftHold = () => postJson<HoldResponse>("/api/hold/lift", {});

/** What the recorded usage came to; the Status screen shows today's. */
export const usageTotalsQuery = {
  queryKey: ["usage-totals"],
  queryFn: () => getJson<UsageTotalsResponse>("/api/usage/totals"),
};

/** The projects the board offers: active ones, in the order they were created. */
export const projectsQuery = {
  queryKey: ["projects"],
  queryFn: () => getJson<ProjectSummary[]>("/api/projects"),
};

/** The types a task can have, in the order they are offered: the New task form's choices and the board's filter. */
export const typesQuery = {
  queryKey: ["types"],
  queryFn: () => getJson<TaskTypeSummary[]>("/api/types"),
  staleTime: Infinity,
};

/** One custom type: its definition and the instructions its agent gets (`GET /api/types/<name>`). */
export const typeDefinitionQuery = (name: string) => ({
  queryKey: ["types", name],
  queryFn: () => getJson<TypeDefinition>(`/api/types/${encodeURIComponent(name)}`),
});

export const addType = (type: NewTypeBody) => postJson<TypeDefinition>("/api/types", type);
export const changeType = (name: string, change: ChangeTypeBody) =>
  sendJson<TypeDefinition>("PATCH", `/api/types/${encodeURIComponent(name)}`, change);
export const removeType = (name: string) => sendJson<{ removed: string }>("DELETE", `/api/types/${encodeURIComponent(name)}`, {});

/** Every project, archived ones too, in the order they were created: what the Projects screen lists. */
export const allProjectsQuery = {
  queryKey: ["projects", "all"],
  queryFn: () => getJson<ProjectDetail[]>("/api/projects?all=1"),
};

const projectPath = (name: string, action: string) => `/api/projects/${encodeURIComponent(name)}/${action}`;

/** Add an empty project, as `sameboard project add` does. */
export const addProject = (name: string) => postJson<ProjectDetail>("/api/projects", { name } satisfies NewProjectRequest);

/** Give a project a new name; its tasks and docs stay with it. */
export const renameProject = (name: string, newName: string) =>
  postJson<ProjectDetail>(projectPath(name, "rename"), { name: newName } satisfies RenameProjectRequest);

/** Hide a project that has no open task. */
export const archiveProject = (name: string) =>
  postJson<ProjectDetail>(projectPath(name, "archive"), {} satisfies ProjectActionRequest);

/** Make an archived project active again. */
export const restoreProject = (name: string) =>
  postJson<ProjectDetail>(projectPath(name, "restore"), {} satisfies ProjectActionRequest);

/** Delete a project that has no task and no doc. */
export const removeProject = (name: string) =>
  postJson<ProjectRemoved>(projectPath(name, "remove"), {} satisfies ProjectActionRequest);

/** The board's tasks: of one project or of every active one, open ones or closed ones too. */
export function tasksQuery(options: { project?: string; closed?: boolean } = {}) {
  const params = new URLSearchParams();
  if (options.project !== undefined) params.set("project", options.project);
  if (options.closed) params.set("closed", "1");
  const query = params.toString();
  return {
    queryKey: ["tasks", options.project ?? null, options.closed === true],
    queryFn: () => getJson<TaskCard[]>(`/api/tasks${query === "" ? "" : `?${query}`}`),
  };
}

/** Whether `error` is the API saying the thing asked for does not exist. */
export const isNotFound = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

/** One task in full, by the number in its address. "No such task" is an answer, so it is not asked again. */
export function taskQuery(id: string) {
  return {
    queryKey: ["task", id],
    queryFn: () => getJson<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`),
    retry: (failures: number, error: Error) => !isNotFound(error) && failures < 3,
  };
}

/** The attention queue: every ask waiting for the developer and every task they paused, oldest first, across projects. */
export const asksQuery = {
  queryKey: ["asks"],
  queryFn: () => getJson<WaitingSummary[]>("/api/asks"),
};

/** A file's content in base64, as the messages route takes it (m1). */
async function base64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  // In pieces: a spread of millions of bytes into one call overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Files picked in the message box, as the messages route takes them; nothing when there are none, so a message without any is sent as before. */
async function uploads(files: readonly File[]): Promise<{ attachments?: AttachmentUpload[] }> {
  if (files.length === 0) return {};
  return { attachments: await Promise.all(files.map(async (file) => ({ name: file.name, data: await base64(file) }))) };
}

/** Tell task `id` something: waiting on a question, it is the answer and the agent resumes; paused, it resumes the agent; with its agent at work, the agent gets it when its current action ends, or with `now` at once; otherwise it is kept for its next run. `files` go with it as its attachments. */
export const tellTask = async (id: number, text: string, now = false, files: readonly File[] = []) =>
  postJson<MessageResponse>(`/api/tasks/${id}/messages`, { text, ...(now && { now }), ...(await uploads(files)) } satisfies MessageRequest);

/** Write the developer's note on human task `id` (ADR 0018): kept in its conversation, changing nothing else. `files` go with it as its attachments. */
export const noteTask = async (id: number, text: string, files: readonly File[] = []) =>
  postJson<TaskChanged>(`/api/tasks/${id}/notes`, { text, ...(await uploads(files)) } satisfies NoteRequest);

/**
 * An attachment's content, fetched with the key (decision 3): the page shows it from
 * memory, through a `blob:` address it makes itself.
 */
export async function fetchAttachment(id: number): Promise<Blob> {
  const path = `/api/attachments/${id}`;
  const response = await fetch(path, { headers: keyHeader() });
  if (!response.ok) throw await refusal(path, response);
  return response.blob();
}

/** Approve the open pull request numbered `pr` of task `id`, at the head commit the daemon last saw. */
export const approvePullRequest = (id: number, pr: number) =>
  postJson<ApprovalResponse>(`/api/tasks/${id}/approve`, { pr } satisfies ApprovalRequest);

/** Withdraw the approval of the pull request numbered `pr` of task `id`. */
export const withdrawApproval = (id: number, pr: number) =>
  postJson<ApprovalResponse>(`/api/tasks/${id}/unapprove`, { pr } satisfies ApprovalRequest);

/** Pause a working task: its agent is stopped, and the next message resumes it. */
export const pauseTask = (id: number) => postJson<TaskChanged>(`/api/tasks/${id}/pause`, {} satisfies PauseRequest);

/**
 * Answer the ask `ask` of task `id` by choices: an option number per decision (null: left
 * to the comment) or every recommended one, with a comment if there is one. The daemon
 * composes the answer's text, and refuses when that ask is no longer the one waiting.
 */
export const pickAnswer = async (id: number, ask: string, picks: (number | null)[] | "recommended", comment: string, files: readonly File[] = []) =>
  postJson<MessageResponse>(`/api/tasks/${id}/messages`, {
    picks,
    ask,
    ...(comment.trim() !== "" && { text: comment }),
    ...(await uploads(files)),
  } satisfies MessageRequest);

/** The directories a project's tasks were created with, most recently used first: the new task form's suggestions. */
export function dirsQuery(project: string) {
  return {
    queryKey: ["dirs", project],
    queryFn: () => getJson<string[]>(`/api/dirs?project=${encodeURIComponent(project)}`),
  };
}

/** Create a task, as `sameboard task create` does. */
export const createTask = (request: CreateRequest) => postJson<TaskChanged>("/api/tasks", request);

/** Release a Backlog task: it goes to Ready. */
export const readyTask = (id: number) => postJson<TaskChanged>(`/api/tasks/${id}/ready`, {} satisfies ReadyRequest);

/** Drop a task on a lane of the Board (ADR 0021): the move of the matrix, or the daemon's refusal as an `ApiError`. */
export const dropTask = (id: number, to: BoardLane) =>
  postJson<TaskChanged>(`/api/tasks/${id}/drop`, { to } satisfies DropRequest);

/** Close a task as Done, or as Dropped with `drop`. */
export const closeTask = (id: number, drop = false) =>
  postJson<TaskChanged>(`/api/tasks/${id}/close`, (drop ? { drop } : {}) satisfies CloseRequest);

/** Start a human task, Ready or in the Backlog: it goes to Doing (the developer works it). */
export const startTask = (id: number) => postJson<TaskChanged>(`/api/tasks/${id}/start`, {} satisfies StartRequest);

/** Put a task back to the Backlog: a Ready task never started, or a human task in Doing. */
export const backlogTask = (id: number) => postJson<TaskChanged>(`/api/tasks/${id}/backlog`, {} satisfies BacklogRequest);

/** Link a pull request of the developer's, by its address, to the human task `id`. */
export const linkPullRequest = (id: number, url: string) =>
  postJson<TaskChanged>(`/api/tasks/${id}/link`, { url } satisfies LinkRequest);

/** Put a Failed task back to work, continuing its session, or starting over with `fresh`. */
export const retryTask = (id: number, fresh = false) =>
  postJson<TaskChanged>(`/api/tasks/${id}/retry`, (fresh ? { fresh } : {}) satisfies RetryRequest);

/** Bring a Done or Dropped task back; the answer names the tasks it holds again. */
export const reopenTask = (id: number) => postJson<TaskReopened>(`/api/tasks/${id}/reopen`, {} satisfies ReopenRequest);

/** The tasks reopening would hold again, read without changing anything. */
export function reopenPreviewQuery(id: number) {
  return { queryKey: ["reopen-preview", id], queryFn: () => getJson<ReopenPreview>(`/api/tasks/${id}/reopen-preview`) };
}

/** Move a task to another active project. */
export const moveTask = (id: number, project: string) =>
  postJson<TaskChanged>(`/api/tasks/${id}/move`, { project } satisfies MoveRequest);

/** Change an open task's model (null: the default), its title (null: none), its description, or several, as `sameboard task edit` does. */
export const editTask = (id: number, changes: EditTaskRequest) =>
  postJson<TaskChanged>(`/api/tasks/${id}/edit`, changes satisfies EditTaskRequest);

/** Add to or remove from the tasks an open task depends on; the others it depends on stay. */
export const changeDependencies = (id: number, changes: DependenciesRequest) =>
  postJson<TaskChanged>(`/api/tasks/${id}/dependencies`, changes satisfies DependenciesRequest);

/** A project's own docs, most recently written first. */
export function docsQuery(project: string) {
  return {
    queryKey: ["docs", project],
    queryFn: () => getJson<DocSummary[]>(`/api/projects/${encodeURIComponent(project)}/docs`),
    retry: (failures: number, error: Error) => !isNotFound(error) && failures < 3,
  };
}

/** One doc in full, by the number in its address. */
export function docQuery(id: string) {
  return {
    queryKey: ["doc", id],
    queryFn: () => getJson<DocDetail>(`/api/docs/${encodeURIComponent(id)}`),
    retry: (failures: number, error: Error) => !isNotFound(error) && failures < 3,
  };
}

/** Add a doc to a project's own docs. */
export const addDoc = (project: string, title: string, body: string) =>
  postJson<DocDetail>(`/api/projects/${encodeURIComponent(project)}/docs`, { title, body } satisfies NewDocRequest);

/** Add a doc to a task, in any state. */
export const addTaskDoc = (task: number, title: string, body: string) =>
  postJson<DocDetail>(`/api/tasks/${task}/docs`, { title, body } satisfies NewTaskDocRequest);

/** Move a doc onto a task of its project, or (`null`) back among the project's own docs. */
export const moveDoc = (id: number, task: number | null) =>
  postJson<DocDetail>(`/api/docs/${id}/move`, { task } satisfies MoveDocRequest);

/** Change a doc's title and text; refused (409) when it was written after `since`, the `updatedAt` the page opened. */
export const editDoc = (id: number, title: string, body: string, since: string) =>
  postJson<DocDetail>(`/api/docs/${id}/edit`, { title, body, since } satisfies EditDocRequest);

/** Delete a doc for good. */
export const deleteDoc = (id: number) => postJson<DocDetail>(`/api/docs/${id}/delete`, {} satisfies DeleteDocRequest);

/** A level of the settings: the user's (neither), a repository's (`repo`, `owner/repo`) or a project's. */
export interface SettingLevel {
  repo?: string;
  project?: string;
}

/** The settings of a level, as `sameboard config list` shows them; the user's with no level. */
export function levelSettingsQuery(level: SettingLevel = {}) {
  const query = level.repo !== undefined ? `?repo=${encodeURIComponent(level.repo)}` : level.project !== undefined ? `?project=${encodeURIComponent(level.project)}` : "";
  return {
    queryKey: query === "" ? ["settings"] : ["settings", query],
    queryFn: () => getJson<SettingRow[]>(`/api/settings${query}`),
    retry: (failures: number, error: Error) => !(error instanceof ApiError && error.status < 500) && failures < 3,
  };
}

/** The user's settings, as `sameboard config list` shows them. */
export const settingsQuery = levelSettingsQuery();

/** The repositories sameboard has seen, for the Settings screen's level picker. */
export const repositoriesQuery = {
  queryKey: ["repositories"],
  queryFn: () => getJson<string[]>("/api/repositories"),
};

/** Set a setting at a level (the user's by default), as `sameboard config set` does; `confirmed` once its warning was confirmed. */
export const setSetting = (key: string, value: string, level: SettingLevel = {}, confirmed?: boolean) =>
  postJson<SettingRow>("/api/settings", { key, value, ...level, ...(confirmed === true ? { confirmed } : {}) } satisfies SetSettingRequest);

/** Remove a setting's value at a level (the user's by default), as `sameboard config unset` does; for a list, `entry` removes that one entry. */
export const resetSetting = (key: string, level: SettingLevel = {}, entry?: string) =>
  postJson<SettingRow>("/api/settings/reset", { key, ...level, ...(entry !== undefined ? { entry } : {}) } satisfies ResetSettingRequest);

/** Ask the daemon to send a test notification through the notifier a real event uses; it says what happened. */
export const sendTestNotification = () => postJson<TestResult>("/api/notify/test", {});

/** A tab's long-held request for the notifications to show, saying which it showed since its last one; aborted with `signal`. */
export async function nextNotifications(request: NotifyNextRequest, signal: AbortSignal): Promise<NotifyNextResponse> {
  const path = "/api/notify/next";
  return readJson<NotifyNextResponse>(
    path,
    await fetch(path, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...keyHeader() },
      body: JSON.stringify(request),
      signal,
    }),
  );
}

/**
 * What follows `after` in a task's last run (`GET /api/tasks/<number>/activity`): held by the daemon while the task is Doing and
 * nothing follows, answered at once otherwise; aborted with `signal`.
 */
export async function taskActivity(id: number, after: string | null, signal: AbortSignal): Promise<ActivityResponse> {
  const path = `/api/tasks/${id}/activity${after === null ? "" : `?after=${encodeURIComponent(after)}`}`;
  return readJson<ActivityResponse>(path, await fetch(path, { headers: { Accept: "application/json", ...keyHeader() }, signal }));
}
