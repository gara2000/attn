import { customHandsBackText, customTypes, typeNames } from "../core/custom-types.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { isAutomaticAnswer, isSideWake, withAttached } from "./messages.js";
import { failedCheckLog, GhError, GhTimeoutError, handBackFacts, pullRequestStatus, replyToComment } from "./github.js";
import type { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  askDeveloper,
  answerTaskForLead,
  VerdictOnQuestionError,
  VerdictRequiredError,
  passToDeveloper,
  waitsForLead,
  leadWaits,
  NotLeadError,
  NotYourSliceError,
  NoSliceAskError,
  AskPassedOnError,
  SliceApprovedError,
  SlicesLeftWaitingError,
  EmptyRecommendationError,
  EmptyAnswerError,
  NoAgentWorkingError,
  WaitingNotLeadError,
  SlicesUnansweredError,
  type OpenAsk,
  AskAlreadyOpenError,
  SideRunAskError,
  AnswerOwedError,
  sideRunAsk,
  ASK_KINDS,
  DecisionsError,
  MAX_DECISIONS,
  MAX_DETAIL_LINES,
  MAX_OPTIONS,
  MIN_OPTIONS,
  createTaskForAgent,
  DEFAULT_PRIORITY,
  checkPriority,
  priorityLabel,
  UnknownPriorityError,
  DependencyCircleError,
  listDependencies,
  SelfDependencyError,
  type TaskRef,
  editTaskForAgent,
  readyTaskForAgent,
  closeTaskForAgent,
  OwnTaskError,
  TaskDoingError,
  TaskNotInBacklogError,
  readTaskForAgent,
  listTasksForAgent,
  NothingToEditError,
  TaskTypeFixedError,
  TaskTypeRequiredError,
  getTask,
  listConversation,
  listAttachments,
  type Attachment,
  listDependents,
  heldBy,
  listHeld,
  listDocs,
  listPullRequests,
  taskName,
  type Task,
  TaskAlreadyClosedError,
  TaskNotInProjectError,
  UnknownTaskError,
  fileTriageTask,
  addSighting,
  findCloseTriage,
  listOpenTriage,
  NotOpenTriageError,
  OwnSightingError,
  readTriage,
  type TriageDetail,
  type TriageSummary,
  EmptyDescriptionError,
  EmptyModelError,
  TASKS_PER_TASK_KEY,
  taskCreationLimit,
  TaskLimitError,
  UnknownProjectError,
  WorkingDirectoryError,
  type Ask,
  type AskKind,
  type Doc,
  DocBodyError,
  DocEditError,
  editAgentDoc,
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
  MAX_NOTES_PER_LEAD,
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
  HandBackCheckError,
  HandBackMissingError,
  handBackCheck,
  handBackTargets,
  type HandBackFacts,
  ImpossibleNotHandBackError,
  TypeNeedsRepositoryError,
  TaskTitleError,
  MAX_TASK_TITLE,
  UnknownTaskTypeError,
  article,
  AttachmentError,
  MAX_ATTACHMENTS,
  attachmentRefusal,
  tooManyForAgent,
  MAX_ATTACHMENT_NAME,
  MAX_PDF_BYTES,
  MAX_PICTURE_BYTES,
  type AttachmentInput,
  MAX_REPLY,
  NotYourCommentError,
  recordPostedReply,
  replyTried,
  replyTryEnded,
  AlreadyRepliedError,
  REPLY_FOOTER,
  replyBody,
  ReplyTextError,
  replyTarget,
  type ReplyTarget,
  agentTypeNames,
  DeveloperWorkingError,
  HumanTaskHasModelError,
  HumanTaskModelError,
  HumanTypeForAgentError,
} from "../core/index.js";
import { HUMAN_TYPE_LINE, HUMAN_TYPES, isHuman } from "../core/task-types.js";

export const ASK_DESCRIPTION =
  "Ask the developer a question, or tell them the work is finished and ready to check. This is the only way to reach the developer. Your turn must end right after calling it. kind says what you want from them: question (a decision or information; the default), plan (a plan waits for their approval) or handback (the work is finished, please check it). decisions (optional) are choices the developer can answer by picking: use them for a real choice between named alternatives, with the one you recommend. The developer can always answer in their own words instead. You get the answer as plain text.";

/** What the agent is told about the `kind` argument of `ask`. */
export const ASK_KIND_DESCRIPTION =
  "question: you need a decision or information (the default, so a plain question needs no kind). plan: a plan waits for the developer's approval. handback: the work is finished, please check it. waiting: only for a lead task, which waits for its slices; it is not for the developer, and sameboard answers it itself when a slice asks.";

/** What the agent is told about the `decisions` argument of `ask`. */
export const ASK_DECISIONS_DESCRIPTION = `At most ${MAX_DECISIONS} decisions. Each has a title (one line), ${MIN_OPTIONS} to ${MAX_OPTIONS} options (a label of one line, different from the others', and optionally a detail of at most ${MAX_DETAIL_LINES} lines), and optionally recommended: the number of the option you recommend, counted from 1.`;

/** What the agent is told about the `impossible` argument of `ask`. */
export const ASK_IMPOSSIBLE_DESCRIPTION =
  "Only with kind handback, and only when this task's type requires a deliverable (such as a pull request) that cannot be delivered: say why. Sameboard refuses a hand-back that lacks the deliverable unless this says why; the developer reads it with your hand-back.";

/** What the agent is told about the `attachments` argument of `ask` and `note`: the kinds and limits are the core's (`src/core/attachments.ts`). */
export const ATTACHMENTS_DESCRIPTION = `Files to attach to this entry, shown with it in the conversation: paths relative to your working directory, or absolute, each inside it (the worktree or the task's directory). Pictures (PNG, JPEG, GIF, WebP) of at most ${MAX_PICTURE_BYTES / 1_000_000} MB and PDFs of at most ${MAX_PDF_BYTES / 1_000_000} MB, judged by their content; at most ${MAX_ATTACHMENTS} per entry, each named by its file's name (at most ${MAX_ATTACHMENT_NAME} characters). If one is refused, the whole call is, and nothing is recorded.`;

export const ASK_RECORDED =
  "Recorded: the developer has been asked. End your turn now. Do not continue working and do not call ask again.";

/** The reply to a lead's ask of kind `waiting`. */
export const WAITING_RECORDED =
  "Recorded: you wait for your slices. The developer has not been asked. End your turn now: sameboard resumes you when a slice asks.";

export const PULL_REQUEST_DESCRIPTION =
  "Register a pull request you opened for this task, by its full link (https://github.com/<owner>/<repo>/pull/<number>). Sameboard then watches it and closes the task once it is merged. Call it once for each pull request, right after opening it. It does not reach the developer: report with ask as usual.";

/** How much of one failed check's log `check_log` gives: its last lines, at most this many. */
export const CHECK_LOG_MAX_LINES = 200;
/** …and at most this many characters of them. */
export const CHECK_LOG_MAX_CHARS = 20_000;

export const CHECK_LOG_DESCRIPTION = `The logs of the checks that failed on this task's pull request, fetched by sameboard with gh: use it instead of \`gh run view --log-failed\`, whose logs are on a host you cannot reach when you run confined. Without url, every open pull request registered for this task; with url, that one, which must be registered for it. For each failed check: its name, its link, and the failed steps' log, cut to its last ${CHECK_LOG_MAX_LINES} lines (at most ${CHECK_LOG_MAX_CHARS} characters) with a line saying so when it is longer; or one line saying why its log could not be fetched. It reads the checks of the pull request's head commit as GitHub has them now: checks still running are named, not waited for.`;

/** A failed check's log as `check_log` gives it: its end, cut to CHECK_LOG_MAX_LINES lines and CHECK_LOG_MAX_CHARS characters, with a first line saying how much was cut. */
export function cutLog(log: string): string {
  const lines = log.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  let kept = lines.slice(-CHECK_LOG_MAX_LINES);
  while (kept.length > 1 && kept.join("\n").length > CHECK_LOG_MAX_CHARS) kept = kept.slice(1);
  let text = kept.join("\n");
  const lineCut = text.length > CHECK_LOG_MAX_CHARS;
  if (lineCut) text = text.slice(-CHECK_LOG_MAX_CHARS);
  const cut = lines.length - kept.length;
  if (cut === 0 && !lineCut) return text;
  return `${CUT_LOG_START} ${cut} earlier line${cut === 1 ? "" : "s"} left out${lineCut ? ", and the start of the last one" : ""}: the limit is the last ${CHECK_LOG_MAX_LINES} lines, at most ${CHECK_LOG_MAX_CHARS} characters]\n${text}`;
}

/** How a log cut by `cutLog` begins. */
export const CUT_LOG_START = "[sameboard cut this log, keeping its end:";

/** The reply of `check_log` when the task has no open pull request registered. */
export const NO_PULL_REQUEST_FOR_LOG =
  "No open pull request is registered for this task: open it, register it with pull_request, then call check_log again.";

/** What `check_log` says of one pull request: its failed checks, each with its log or why it has none. */
async function checkLogText(url: string): Promise<string> {
  let status: Awaited<ReturnType<typeof pullRequestStatus>>;
  try {
    status = await pullRequestStatus(url);
  } catch (err) {
    if (!(err instanceof GhError)) throw err;
    return `Could not read the checks of ${url}: ${err.message}`;
  }
  const at = status.head === undefined ? "" : ` at commit ${status.head.slice(0, 7)}`;
  const running = status.pendingChecks.length === 0 ? "" : ` Still running: ${status.pendingChecks.join(", ")}.`;
  if (status.failedChecks.length === 0) return `No check has failed on ${url}${at}.${running}`;
  const n = status.failedChecks.length;
  const parts = [`${n} check${n === 1 ? "" : "s"} failed on ${url}${at}.${running}`];
  for (const check of status.failedChecks) {
    const link = check.link ?? "no link given";
    try {
      const log = await failedCheckLog(check.link);
      parts.push(`--- ${check.name}: ${link}\n${log.trim() === "" ? "(gh gave an empty log)" : cutLog(log)}`);
    } catch (err) {
      if (!(err instanceof GhError)) throw err;
      parts.push(`--- ${check.name}: its log could not be fetched (${err.message}); open ${link}`);
    }
  }
  return parts.join("\n\n");
}

export const REPLY_COMMENT_DESCRIPTION = `Reply in the thread of a comment left on a line or a file of this task's pull request on GitHub, one sameboard sent you in an automatic answer: comment is its number as that answer gives it, text your reply, one or two sentences, at most ${MAX_REPLY} characters. Sameboard posts it under the developer's GitHub login, adds a blank line and the line \`${REPLY_FOOTER}\` under it, and returns the reply's link. Use it for every comment you were sent, addressed or not, once each: a comment that already has sameboard's reply after it is refused. Never post on GitHub with gh yourself.`;

/** The reply of `reply_comment` once GitHub took the reply. */
export function replyPostedText(link: string): string {
  return `Posted: ${link}. Carry on: name it in your report with ask.`;
}

/** The reply of `reply_comment` when its time limit ran out: GitHub may have taken the reply (task 266). */
export function replyUnknownText(message: string): string {
  return `It is not known whether GitHub took the reply: ${message}. Do not call reply_comment again for this comment: the next pull request check reads its thread, and a reply that was posted is kept as sameboard's. Name it in your report with ask.`;
}

/** The reply of `reply_comment` when GitHub refused the post: nothing was recorded. */
export function replyRefusedText(message: string): string {
  return `GitHub refused the reply, so nothing was posted: ${message}. Name it in your report with ask.`;
}

export const PULL_REQUEST_RECORDED =
  "Recorded: this pull request is now watched, and merging it will close the task. Carry on: the developer has not been told, so report with ask as usual.";

export const DOC_EDIT_DESCRIPTION = `Change part of a doc without sending the rest: replace an exact text of it, as Claude Code's Edit tool does in a file. Give the doc's title, the old_text (exactly as it is in the doc, with its spaces and line breaks) and the new_text. It is refused, and nothing changes, when there is no doc of that title in that place, when old_text is not in it or is found more than once (give more text around it), when the two texts are the same, when the result would pass ${MAX_DOC_BODY} characters, or when the doc is another task's. scope "task" (the default) is this task's docs; scope "project" the project's own. Use doc_write to write a doc whole or when most of it changes.`;

export const DOC_WRITE_DESCRIPTION = `Write a doc: a titled Markdown text kept by sameboard, for anything too long for an ask (a plan, findings, a report). scope "task" (the default) attaches it to this task; scope "project" puts it among the project's own docs, for every task of the project; use it only when the developer or the task explicitly asks. A project doc can be put in a folder (folder: one name of lower case letters, digits and dashes, such as "adr" for decisions; a task doc has none); omitted when replacing, the doc keeps its folder. A doc with the same title in that place is replaced, titles being unique across the project's folders. At most ${MAX_DOC_BODY} characters. It does not reach the developer: name the doc in your ask when they should read it.`;

export const DOC_READ_DESCRIPTION =
  "Read a doc of this task's project by its number (from doc_list): this task's docs, the project's own docs, and other tasks' docs of the project.";

export const DOC_LIST_DESCRIPTION =
  "List the docs of this task's project: number, folder/title, where each belongs (this task, the project, or another task, which you can read but not write), and when it was last written. A project's own docs can be sorted into folders (for example adr for decisions); give folder to list only that folder's docs, without reading every doc.";

/** How the agent is told to choose the model of a task it creates, in create_task's and file_triage's descriptions. */
export const MODEL_CHOICE =
  "give model, the one best suited to the new task's work, rather than leaving the default: haiku for small, mechanical work (a typo, a rename, a one-line fix), sonnet for ordinary features and bug fixes, opus for hard design, investigation or changes across many parts. Any name Claude Code accepts works (an alias or a full id); left out, the task runs on the default model.";

/** What the agent is told about the `model` argument of create_task and file_triage. */
export const MODEL_ARGUMENT_DESCRIPTION =
  "The model the new task's agent runs on, chosen for its work: haiku (small, mechanical), sonnet (ordinary features and fixes), opus (hard design, investigation, wide changes), or a full model id. Left out: the default model.";

/** What the agent is told about the `title` argument of create_task and file_triage. */
export const TITLE_ARGUMENT_DESCRIPTION = `The new task's title: a short name for the board and the lists, on one line, at most ${MAX_TASK_TITLE} characters. It names the task; the description says the rest.`;

/** What each type is for, in a few words, for the tools that take a type. */
const BUILT_IN_TYPE_GUIDE =
  "builder: plan, build with tests, pull request, in a git repository; fixer: the same for a bug, found and fixed; investigator: findings in a doc; designer: a decision in a doc";

/** What the human type is, in the guide of the tools that offer it (create_task alone, slice H of human-tasks#362). */
const HUMAN_TYPE_GUIDE = HUMAN_TYPES.map((n) => `${n}: ${HUMAN_TYPE_LINE}, created with no model`).join("; ");

/**
 * The names of every type, built in and the developer's, as the store has them now: read each time a server is built, so a type added meanwhile is offered.
 * The human type (ADR 0018) is named only where `withHuman` says so: create_task offers it, file_triage and edit_task do not.
 */
const typeList = (db: DatabaseSync, withHuman = false): string => (withHuman ? typeNames(db) : agentTypeNames(db)).join(", ");

/** The developer's own types, each with its summary and what it hands back; "" when there is none. */
const customGuide = (db: DatabaseSync): string =>
  customTypes(db).map((t) => `${t.name}: ${t.summary} (hands back ${customHandsBackText(t)})`).join("; ");

/** What each type is for: the built-in guide, then each custom type with its summary and what it hands back. */
const typeGuide = (db: DatabaseSync, withHuman = false): string =>
  [BUILT_IN_TYPE_GUIDE, withHuman ? HUMAN_TYPE_GUIDE : "", customGuide(db)].filter((g) => g !== "").join("; ");

/** What the agent is told about the `type` argument of create_task (`withHuman`) and file_triage. */
export const typeArgumentDescription = (db: DatabaseSync, withHuman = false): string =>
  `The new task's type, required: one of ${typeList(db, withHuman)} (${typeGuide(db, withHuman)}).`;

/** create_task's description for the agent of task `taskId`, which it names so that a new task can depend on it. */
export const createTaskDescription = (db: DatabaseSync, taskId: number, limit: number): string => `Create a new task for sameboard: the title names it in a few words, and the description says what its agent is to do. It is created in the developer's backlog and does not start until it is made ready: by the developer, or by you with ready_task when the developer asked for it. project and dir are optional: by default the new task is in this task's project and works in this task's directory; a relative dir is taken from this task's directory. Choose its model: ${MODEL_CHOICE} depends_on (optional) lists the numbers of existing tasks, this one (number ${taskId}) included, that must be Done before the new task starts: use it when the new task needs an earlier one merged. type (required) is one of ${typeList(db, true)}; it chooses the new task's routine and what it hands back (${typeGuide(db, true)}). priority (optional) is one of highest, high, medium, low, lowest; left out, a task created by a lead gets the lead's priority as it is now, and any other task is medium. To order several tasks, create them in order, naming in each call the numbers earlier replies gave you. At most ${limit} tasks per task (the setting ${TASKS_PER_TASK_KEY}, closed and dropped ones counted). It does not reach the developer: report with ask as usual.`;

/** The reply to a task created by `create_task`; `label` is `<project>#<number>`, `dependsOn` the tasks it depends on. */
export function taskCreatedReply(label: string, dependsOn: readonly TaskRef[] = []): string {
  const depends =
    dependsOn.length > 0
      ? ` It depends on ${dependsOn.map((d) => `${d.project}#${d.id} (${d.state})`).join(", ")}.`
      : "";
  return `Created task ${label}.${depends} It waits in the backlog until it is made ready (by the developer, or with ready_task when the developer asked for it); the developer has not been told, so mention it in your ask when it matters.`;
}

export const fileTriageDescription = (db: DatabaseSync, limit: number): string => `File a problem you noticed that is outside your task (a bug, a wrong doc, something worth a look), for the developer to triage, instead of fixing it yourself. Look first: list the open triage tasks with triage_list, and when the problem is already there (the same cause, or the same symptom in the same place, not merely the same file), add what you saw to it with triage_seen instead of filing it again. Give the title, the problem in a few words, and the description: what is wrong, where, and how you saw it, written for someone without your context. Give its type, the kind of work it calls for: fixer for a bug, builder for something to build, investigator when the cause or the answer is still to be found, designer for a choice to weigh${customGuide(db) === "" ? "" : `; or one of the developer's own types (${customGuide(db)})`}. Choose its model: ${MODEL_CHOICE} priority (optional) is one of highest, high, medium, low, lowest; left out, it is medium. Sameboard does the rest: the task is created in the developer's backlog, marked as triage filed by this task, in this task's project and directory, and does not start until it is made ready: by the developer, or by you with ready_task when the developer asked for it. When the description is close to an open triage task, nothing is filed and the reply names that task: add a sighting with triage_seen if it is the same problem, or call file_triage again with confirm true if it is not. Counts towards the ${limit} tasks one task may create (the setting ${TASKS_PER_TASK_KEY}). It does not reach the developer: report with ask as usual.`;

/** What the agent is told about the `confirm` argument of `file_triage`. */
export const FILE_TRIAGE_CONFIRM_DESCRIPTION =
  "true: file it even though an open triage task looks close, because you checked and it is a different problem. Leave it out otherwise.";

export const TRIAGE_LIST_DESCRIPTION =
  "List the open triage tasks of every project (problems agents filed with file_triage; the same problem may have been filed from any project): for each, its number, its title, when it was filed and how many times it was seen. Read one in full with triage_read. Call it before file_triage, to see whether your problem is already filed.";

export const TRIAGE_READ_DESCRIPTION =
  "Read one open triage task in full by its number (from triage_list): its whole description and every sighting added to it.";

export const TRIAGE_SEEN_DESCRIPTION = `Say that you saw the problem of an open triage task again, instead of filing it a second time: the same cause, or the same symptom in the same place, not merely the same file. text is a short note: what you saw, where, on which commit, and anything new (a reproduction, a cause, a count), at most ${MAX_NOTE} characters. It is added to that task's conversation and counted as a sighting, which the developer sees. It starts nothing, notifies nobody and does not count towards the tasks this task may create. Once per triage task; not for a task this task filed. It does not reach the developer: mention it in your ask or pull request when it matters.`;

/** The reply to a sighting added by `triage_seen`. */
export function sightingAddedReply(label: string, seen: number): string {
  return `Added your sighting to triage task ${label}; it has now been seen ${seen} times. Nothing was filed; the developer has not been told, so mention it in your ask or pull request when it matters.`;
}

/** The reply of `file_triage` when the description is close to open triage tasks: nothing was filed. */
export function closeTriageReply(close: readonly TriageSummary[]): string {
  const lines = close.map((t) => `- ${triageLine(t)}`);
  return [
    "Not filed yet: your description is close to these open triage tasks.",
    ...lines,
    "Read one with triage_read if unsure. If it is the same problem, add what you saw with triage_seen. If it is a different problem, call file_triage again with the same description and confirm true.",
  ].join("\n");
}

/** One open triage task on one line, as triage_list gives it. */
export function triageLine(t: TriageSummary): string {
  const seen = t.seen === 1 ? "seen once" : `seen ${t.seen} times`;
  return `${t.project}#${t.id}: ${t.title} (filed ${t.createdAt}, ${seen})`;
}

/** One open triage task in full, as triage_read gives it. */
export function triageText(t: TriageDetail): string {
  const head = `${triageLine(t)}\nState: ${t.state}${t.filedBy === null ? "" : `; filed by task ${t.filedBy}`}`;
  const sightings = t.sightings.map((s) => `Seen again by ${s.by.project}#${s.by.id} (${s.createdAt}):\n${s.body}`);
  return [head, t.description, ...sightings].join("\n\n");
}

export const editTaskDescription = (db: DatabaseSync): string => `Change a task of this task's project, this one included, by its number: give at least one of description, title, model, type, priority and depends_on; what you leave out is kept. Only an open task (not Done or Dropped). description replaces the old one whole; its agent reads it when the task first starts, so a task that has started keeps the one it started with. title is its short name (one line, at most ${MAX_TASK_TITLE} characters), null to remove it. model is the model its agent runs on (an alias or a full id), null for the default; a working agent keeps its model until its next run. type is one of ${typeList(db)} (a task always has one${customGuide(db) === "" ? "" : `; the developer's own types: ${customGuide(db)}`}), and can change only until the task first starts, and never to or from ${HUMAN_TYPES.join(", ")} (${HUMAN_TYPE_LINE}): that change is the developer's. priority is one of highest, high, medium, low, lowest. depends_on replaces the list of the tasks it depends on (their numbers; [] clears it); a task never started waits until each is Done, and a list that would close a circle is refused. A refused call changes nothing. It does not reach the developer: report with ask as usual.`;

/** What the agent is told about the arguments of `edit_task`. */
export const EDIT_TASK_ARGUMENTS = {
  title: "The task's new title, or null to remove it.",
  model: "The model its agent runs on, or null for the default.",
  type: "Its new type; only until it first starts.",
  depends_on: "The numbers of the tasks it is to depend on, replacing the list; [] clears it.",
  priority: "Its new priority: highest, high, medium, low or lowest.",
};

/** What the agent is told about the `type` argument of `edit_task`: with the developer's own types, each named with its summary and what it hands back. */
export const editTaskTypeArgument = (db: DatabaseSync): string =>
  customGuide(db) === "" ? EDIT_TASK_ARGUMENTS.type : `${EDIT_TASK_ARGUMENTS.type} The developer's own types: ${customGuide(db)}.`;

/** What the agent is told about the `priority` argument of `create_task` and `file_triage`. */
export const PRIORITY_ARGUMENT_DESCRIPTION = "highest, high, medium, low or lowest; see the tool's description for what it is when left out.";

/** The condition every tool that starts or discards work states, in its description. */
export const ONLY_WHEN_ASKED =
  "Use it only when the developer asked for it, in this task's description or in an answer to one of your asks; never on your own initiative.";

export const READY_TASK_DESCRIPTION = `Make a Backlog task of this task's project Ready, by its number, as the developer does with sameboard task ready: the daemon then starts its agent, or holds it until each task it depends on is Done. Only a task in the Backlog, and never this task itself. ${ONLY_WHEN_ASKED} It does not reach the developer: mention it in your ask.`;

export const CLOSE_TASK_DESCRIPTION = `Close a task of this task's project, by its number, as the developer does with sameboard task close: as Done (the work is accepted, or not needed any more), or with drop true as Dropped (abandoned). A task an agent is working on (Doing) is refused, and so is one already closed, and this task itself: hand it back with ask instead. Closing cannot be undone. ${ONLY_WHEN_ASKED} It does not reach the developer: mention it in your ask.`;

/** What the agent is told about the `drop` argument of `close_task`. */
export const CLOSE_TASK_DROP_DESCRIPTION = "true: close it as Dropped (abandoned). Left out: as Done.";

/** The reply to a task made Ready by `ready_task`; `holders` are the tasks it waits for. */
export function taskReadiedReply(task: Pick<Task, "id" | "project">, holders: readonly TaskRef[] = []): string {
  const start =
    holders.length === 0
      ? "The daemon starts its agent when it has room."
      : `It is held until ${holders.map(label).join(", ")} ${holders.length === 1 ? "is" : "are"} Done.`;
  return `Task ${label(task)} is Ready. ${start} The developer has not been told, so mention it in your ask.`;
}

/** The reply to a task closed by `close_task`. */
export function taskClosedReply(task: Pick<Task, "id" | "project" | "state">): string {
  return `Closed task ${label(task)} as ${task.state === "dropped" ? "Dropped" : "Done"}. The developer has not been told, so mention it in your ask.`;
}

export const TASK_READ_DESCRIPTION =
  "Read one task of this task's project, this one included, by its number (from task_list), in any state. Without part or after: its state, title, type, model, who created it, what it depends on and what needs it, its directory, worktree and branch, its pull requests, its docs (read them with doc_read), its description and its whole conversation (questions, answers, the developer's messages, notes, sightings, sameboard's lines), each entry numbered, the reply ending with the number of the last one. Use it when you need the task whole. With part \"ask\": only its state, title, type, pull requests and its open ask (kind and text), or that it has none; use it to answer or judge an ask. With after (an entry's number from an earlier read): the same heading and only the entries after that number, or that there is none; use it to read what is new since your last read. part \"ask\" given with after wins: after is ignored. Any other value of part is refused. Nothing is remembered of what you read. Tasks of other projects cannot be read.";

export const TASK_LIST_DESCRIPTION =
  "List the tasks of this task's project, oldest first, one per line: its number, its state, its type and its name, and when it is held, the tasks it waits for. Only open tasks (Backlog, Ready, Doing, Attention, Failed) unless closed is true, which adds Done and Dropped ones. Read one in full with task_read.";

const label = (t: { id: number; project: string }): string => `${t.project}#${t.id}`;
const refWithState = (r: TaskRef): string => `${label(r)} (${r.state})`;

/** One task on one line, as task_list gives it; `creator` labels the task that created it, `holders` what it waits for. */
export function taskListLine(t: Task, creator?: string, holders: readonly TaskRef[] = []): string {
  const type = `[${t.type}] `;
  const reason = t.state === "failed" && t.failureReason ? `  (${t.failureReason})` : "";
  const from = creator === undefined ? "" : `  (${t.triage ? "triage from" : "from"} ${creator})`;
  const depends = holders.length > 0 ? `  (depends on ${holders.map(label).join(", ")})` : "";
  const level = t.priority === DEFAULT_PRIORITY ? "" : `[${priorityLabel(t.priority)}] `;
  return `${label(t)}  ${t.state}  ${type}${level}${taskName(t)}${from}${depends}${reason}`;
}

/** The reply of `task_list` when the project has no task to list. */
export const noTasksReply = (closed: boolean): string =>
  closed ? "This project has no tasks." : "This project has no open tasks. Give closed true to list Done and Dropped ones too.";

/** One task in full, as task_read gives it, read from the database. */
export function taskText(db: DatabaseSync, task: Task, form: { part?: "ask"; after?: number } = {}): string {
  const conversation = listConversation(db, task.id);
  const short = form.part === "ask" || form.after !== undefined;
  const dependsOn = listDependencies(db, task.id);
  const neededBy = listDependents(db, task.id);
  const holders = heldBy(db, task.id);
  const lines = [`Task ${label(task)}: ${taskName(task)}`, `State: ${task.state} (since ${task.stateSince}); created ${task.createdAt}`];
  if (task.title !== null) lines.push(`Title: ${task.title}`);
  lines.push(`Type: ${task.type}`);
  lines.push(`Model: ${task.model ?? "default"}`);
  if (task.priority !== DEFAULT_PRIORITY) lines.push(`Priority: ${priorityLabel(task.priority)}`);
  if (task.createdBy !== null) {
    const creator = label(getTask(db, task.createdBy));
    const sightings = conversation.filter((m) => m.seenBy !== null).length;
    lines.push(task.triage ? `Triage: filed by ${creator}, seen ${sightings + 1} times` : `Created by: ${creator}`);
  }
  if (short) {
    if (task.failureReason) lines.push(`Failed: ${task.failureReason}`);
    const pullRequests = listPullRequests(db, task.id);
    if (pullRequests.length > 0) {
      lines.push("Pull requests:", ...pullRequests.map((p) => `  ${p.url}  ${p.state}${p.approvedHead === null ? "" : "  approved"}`));
    }
    if (form.part === "ask") {
      const answeredIds = new Set(conversation.map((m) => m.answers).filter((id) => id !== null));
      const open = conversation.filter((m) => m.kind === "question" && !answeredIds.has(m.id) && (task.state === "attention" || sideRunAsk(db, task.id)?.id === m.id)).at(-1);
      if (open === undefined) return [...lines, "", "Open ask: none."].join("\n");
      return [...lines, "", `Open ask #${open.id} ${open.label} (${open.askKind}), ${open.createdAt}`, withAttached(open.body, listAttachments(db, task.id).get(open.id))].join("\n");
    }
    return entriesText(task, conversation, lines, form.after!, listAttachments(db, task.id), sideRunAsk(db, task.id)?.id);
  }
  if (task.failureReason) lines.push(`Failed: ${task.failureReason}`);
  if (dependsOn.length > 0) lines.push(`Depends on: ${dependsOn.map(refWithState).join(", ")}`);
  if (holders.length > 0) lines.push(`Held: waiting for ${holders.map(label).join(", ")} to be Done.`);
  const lead = waitsForLead(db, task.id);
  if (lead !== undefined) lines.push(`With its lead: ${label(lead)} (the developer is not asked until the lead passes its ask on)`);
  if (leadWaits(db, task.id)) lines.push("Waiting for its slices");
  if (neededBy.length > 0) lines.push(`Needed by: ${neededBy.map(refWithState).join(", ")}`);
  if (task.dir) lines.push(`Directory: ${task.dir}`);
  if (task.worktree) lines.push(`Worktree: ${task.worktree}`);
  if (task.branch) lines.push(`Branch: ${task.branch}`);
  const pullRequests = listPullRequests(db, task.id);
  if (pullRequests.length > 0) {
    lines.push("Pull requests:", ...pullRequests.map((p) => `  ${p.url}  ${p.state}${p.approvedHead === null ? "" : "  approved"}`));
  }
  const docs = listDocs(db, { task: task.id });
  if (docs.length > 0) lines.push("Docs:", ...docs.map((d) => `  ${d.id}. ${d.title}`));
  lines.push("", "Description:", task.description);
  return entriesText(task, conversation, lines, 0, listAttachments(db, task.id), sideRunAsk(db, task.id)?.id);
}

/** The entries of the conversation after number `after`, each numbered by its id (stable as the conversation grows), appended to `lines`, ending with a line naming the last entry. */
function entriesText(task: Task, conversation: ReturnType<typeof listConversation>, lines: string[], after: number, attachments: Map<number, Attachment[]>, sideAsk?: number): string {
  const last = conversation.at(-1)?.id;
  const shown = conversation.filter((m) => m.id > after);
  if (after > 0 && shown.length === 0) return [...lines, "", `No entry after #${after}.${last === undefined ? "" : ` The last entry is #${last}.`}`].join("\n");
  const answered = new Set(conversation.map((m) => m.answers).filter((id) => id !== null));
  for (const m of shown) {
    let heading: string;
    if (m.kind === "question") {
      // The ask of a lead in a side run is open too, its task Ready or Doing (task 498).
      const status = answered.has(m.id) ? "" : task.state === "attention" || sideAsk === m.id ? ", waiting for an answer" : ", never answered";
      heading = `Ask ${m.label} (${m.askKind}${status}), ${m.createdAt}`;
      if (m.recommendation !== null) {
        lines.push("", `--- Passed on to the developer by its lead, ${m.passedAt}, with this recommendation`, m.recommendation);
      }
    } else if (m.answeredBy !== null) {
      heading = `Answered by lead ${label(m.answeredBy)}, ${m.createdAt}`;
    } else if (m.kind === "developer" && m.answers !== null && isAutomaticAnswer(m.body)) {
      heading = `Sameboard's automatic answer, ${m.createdAt}`;
    } else if (m.kind === "developer" && isSideWake(m.body)) {
      heading = `Sameboard's automatic message, ${m.createdAt}`;
    } else if (m.kind === "developer") {
      heading = `${m.answers !== null ? "The developer's answer" : `The developer's ${m.urgent ? "urgent " : ""}message`}, ${m.createdAt}`;
    } else if (m.seenBy !== null) {
      heading = `Seen again by ${label(m.seenBy)}, ${m.createdAt}`;
    } else {
      heading = `${m.kind === "note" ? "Note from the agent" : "Sameboard"}, ${m.createdAt}`;
    }
    const decisions = m.decisions.flatMap((d, i) => [
      `${i + 1}. ${d.title}`,
      ...d.options.map((o, j) => `   ${j + 1}) ${o.label}${d.recommended === j + 1 ? " (recommended)" : ""}`),
    ]);
    lines.push("", `--- #${m.id} ${heading}`, withAttached(m.body, attachments.get(m.id)), ...decisions);
  }
  lines.push("", last === undefined ? "The conversation has no entry yet." : `The last entry is #${last}.`);
  return lines.join("\n");
}

export const ANSWER_TASK_DESCRIPTION =
  "Only for a lead task: answer the open ask of a task you created, by its number, in the developer's place. text is your whole answer, written for that task's agent: it gets it marked as its lead's, not the developer's, and resumes. Use it for what the Brief settles, for a detail that stays inside the slice and is cheap to undo, to approve a plan that fits its contract, to send a plan back with your corrections before you approve it or pass it on, or to send a hand-back back when a criterion is unmet or unproved or a written rule of the repository is not followed. verdict is required for a plan or a hand-back and refused for a question: \"approved\" when you approve it, \"sent_back\" when you send it back. Refused when the caller is not a lead, when the task was not created by it, when it has no ask waiting (the developer or sameboard answered it meanwhile), and when you already passed the ask on. It does not reach the developer.";

export const PASS_TO_DEVELOPER_DESCRIPTION =
  "Only for a lead task: pass the open ask of a task you created, by its number, on to the developer, instead of answering it. recommendation says what you recommend and why you did not answer yourself (for a hand-back you checked: what you checked, criterion by criterion); the developer reads it above the ask. The ask then appears in the developer's queue and they are notified; they answer the task directly, and you are told their answer with a later event. Refused when the caller is not a lead, when the task was not created by it, when it has no ask waiting, and when the ask was already passed on.";

/** The reply to an ask answered by `answer_task`. */
export function taskAnsweredReply(task: Pick<Task, "id" | "project">, askLabel: string, withdrawn: readonly string[] = []): string {
  const approvals = withdrawn.length === 0 ? "" : ` The developer's approval of ${withdrawn.join(", ")} was withdrawn, as its agent may push.`;
  return `Answered ask ${askLabel} of ${label(task)}: its agent resumes with your answer, marked as its lead's.${approvals} Add a note saying what the answer rests on.`;
}

/** The reply to an ask passed on by `pass_to_developer`. */
export function askPassedReply(ask: Pick<OpenAsk, "taskId" | "taskProject" | "seq">): string {
  return `Passed ask ${ask.taskId}-${ask.seq} of ${ask.taskProject}#${ask.taskId} on to the developer, with your recommendation: it is in their queue and they were notified. They answer the task directly; you are told their answer with a later event. Add a note saying why you passed it on.`;
}

export const NOTE_DESCRIPTION = `Add a line to this task's conversation and carry on working: to acknowledge a message the developer sent while you worked, or for a milestone the task asked to be told about. It notifies nobody and does not end your turn; it is not an ask, and you must still call ask before you stop. Never for a question or the final report: those go through ask. At most ${MAX_NOTE} characters, and at most ${MAX_NOTES_PER_TASK} notes per task (${MAX_NOTES_PER_LEAD} for a lead).`;

/** The reply to a note recorded by `note`. */
export const NOTE_RECORDED =
  "Recorded in the task's conversation. The developer has not been notified. Carry on with the task.";

/** The reply to a task changed by `edit_task`; `changed` names the fields given, `dependsOn` its list now. */
export function taskEditedReply(
  task: Pick<Task, "id" | "project" | "state" | "title" | "model" | "type" | "priority">,
  changed: readonly ("description" | "title" | "model" | "type" | "priority" | "depends_on")[],
  dependsOn: readonly TaskRef[] = [],
): string {
  const started = task.state !== "backlog" && task.state !== "ready";
  const parts: string[] = [];
  for (const field of changed) {
    if (field === "description") {
      parts.push(`Changed the description.${started ? " Its agent has started and keeps the description it started with." : ""}`);
    } else if (field === "title") {
      parts.push(task.title === null ? "It has no title now." : `Its title is now "${task.title}".`);
    } else if (field === "model") {
      parts.push(
        `It runs on ${task.model === null ? "the default model" : `model ${task.model}`} now.${task.state === "doing" ? " Its working agent keeps its model until its next run." : ""}`,
      );
    } else if (field === "type") {
      parts.push(`It is ${article(task.type)} ${task.type} task now.`);
    } else if (field === "priority") {
      parts.push(`Its priority is ${priorityLabel(task.priority)} now.`);
    } else {
      parts.push(dependsOn.length === 0 ? "It depends on nothing now." : `It depends on ${dependsOn.map(refWithState).join(", ")} now.`);
    }
  }
  return `Changed task ${label(task)}. ${parts.join(" ")} The developer has not been told, so mention it in your ask when it matters.`;
}

/** The text of a refusal by create_task or file_triage: the error's own, but a blank model's says how to leave it out. */
function refusalText(err: Error): string {
  return err instanceof EmptyModelError ? "The model is blank: give a model name, or leave model out." : err.message;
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

/**
 * Where a run's agent works: the directory it starts in, from which a relative path is read,
 * and the directory no attached file may be outside of (the worktree's root, else the task's
 * directory). `store` is sameboard's home: no file inside it is attached unless `root` is inside it
 * too (a worktree), so that the store stays hidden whole even from a task whose directory holds it.
 */
export interface RunPlace {
  cwd: string;
  root: string;
  store?: string;
}

/** What refuses attachments on a call that knows no working directory (a token issued without a place). */
export const NO_PLACE_FOR_ATTACHMENTS = "This run has no working directory to attach files from.";

/** What a test may do between the check of a path and the open of the file: swap a directory for a link. */
export interface ReadHooks {
  beforeOpen?: (real: string) => void;
}

/** Whether `path` is strictly inside the directory `dir`, both real paths. */
const within = (dir: string, path: string) => path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Read the files an agent attaches, from inside its working directory. The daemon is not
 * confined, so this check is what stops an agent making sameboard copy a file it may not read
 * itself (decision 4 of the Brief of media-support#128): each path, followed through its
 * links, must be a regular file inside `place.root`, and outside sameboard's home unless the
 * root is in it. A path missing, outside, or in the store gets one answer, so that whether
 * a file exists outside is not told. The file is opened by the real path checked, without
 * blocking (a named pipe would wait for a writer), and the file held is then proved to be the
 * one inside: its real path checked again and its device and inode compared with the
 * descriptor's, so a directory swapped for a link in between changes nothing. Its kind and size
 * are judged from its first bytes before it is read whole, by the developer's own check
 * (`attachmentRefusal`), and the core judges all again (`checkAttachments`), the count
 * included. Each is named by its path's last part.
 */
export function readAttachments(paths: readonly string[], place: RunPlace | undefined, hooks: ReadHooks = {}): AttachmentInput[] {
  if (paths.length === 0) return [];
  const refuse = (message: string) => new AttachmentError(message, "agent");
  const many = tooManyForAgent(paths.length);
  if (many !== undefined) throw refuse(many);
  if (place === undefined) throw refuse(NO_PLACE_FOR_ATTACHMENTS);
  const real = (path: string): string | undefined => {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  };
  const root = real(place.root);
  if (root === undefined) throw refuse(NO_PLACE_FOR_ATTACHMENTS);
  const store = place.store === undefined ? undefined : real(place.store);
  const allowed = (path: string | undefined): path is string =>
    path !== undefined && within(root, path) && (store === undefined || !within(store, path) || within(store, root));
  return paths.map((given) => {
    const path = isAbsolute(given) ? given : resolve(place.cwd, given);
    const notInside = () => refuse(`${given} is not a file inside the working directory ${place.root}.`);
    const checked = real(path);
    if (!allowed(checked)) throw notInside();
    hooks.beforeOpen?.(checked);
    let fd: number;
    try {
      fd = openSync(checked, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
      throw notInside();
    }
    try {
      const held = fstatSync(fd);
      // The file held is the one a real path inside still names: nothing was swapped since the check.
      const again = real(checked);
      if (!allowed(again)) throw notInside();
      const there = statSync(again);
      if (there.dev !== held.dev || there.ino !== held.ino) throw notInside();
      if (!held.isFile()) throw refuse(`${given} is not a file.`);
      const name = basename(path);
      // Its kind and size judged from its first bytes, before it is read whole.
      const head = Buffer.alloc(16);
      const reason = attachmentRefusal(name, head.subarray(0, readSync(fd, head, 0, head.length, 0)), held.size);
      if (reason !== undefined) throw refuse(reason);
      return { name, content: readFileSync(fd) };
    } finally {
      closeSync(fd);
    }
  });
}

export interface ToolEndpoint {
  /** The port the endpoint listens on, on 127.0.0.1. */
  port: number;
  /** A new token that identifies calls from one agent run on this task; `place`, where the run works, is where its attachments are read from. */
  issueToken(taskId: number, place?: RunPlace): string;
  /** Stop accepting a token: its run is over. */
  revokeToken(token: string): void;
  close(): Promise<void>;
}

export interface ToolEndpointOptions {
  /** Called once for each ask recorded, right after it is recorded; not for a refused ask. */
  onAsk?: (ask: Ask) => void;
  /** Called once for each ask a lead answered with `answer_task`. */
  onAnswered?: (answered: { lead: number; task: number; label: string }) => void;
  /** Called once for each ask a lead passed on to the developer with `pass_to_developer`: it is in their queue from then. */
  onPassed?: (ask: OpenAsk) => void;
  /** Called once for each pull request newly registered; not for a repeat or a refusal. */
  onPullRequest?: (pullRequest: PullRequest) => void;
  /** The time limit of `reply_comment`'s post, in milliseconds; tests shorten it (default `replyToComment`'s). */
  replyTimeLimitMs?: number;
  /** The time limit of the whole hand-back check's reading of GitHub (task 432), in milliseconds; tests shorten it (default `HAND_BACK_CHECK_MS`). */
  handBackCheckMs?: number;
}

/** How long the hand-back check may read GitHub in all; past it, nothing is refused. */
export const HAND_BACK_CHECK_MS = 10_000;

// The facts of the pull requests whose hand-back is checked, read at once under one limit.
// A failing gh, a slow one or a pull request not open refuses nothing: the check is only done when its facts are all known.
async function readHandBackFacts(targets: { url: string; checkBase: boolean }[], limitMs: number): Promise<HandBackFacts[]> {
  if (targets.length === 0) return [];
  try {
    const signal = AbortSignal.timeout(limitMs);
    const read = await Promise.all(targets.map((t) => handBackFacts(t.url, t.checkBase, signal)));
    return read.filter((f): f is HandBackFacts => f !== undefined);
  } catch {
    return [];
  }
}

function buildServer(db: DatabaseSync, taskId: number, options: ToolEndpointOptions, place?: RunPlace): McpServer {
  const server = new McpServer({ name: "sameboard", version: "0.0.0" });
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
        attachments: z.array(z.string()).optional().describe(ATTACHMENTS_DESCRIPTION),
      },
    },
    async ({ question, kind, decisions, impossible, attachments }) => {
      let ask: Ask;
      try {
        const files = readAttachments(attachments ?? [], place);
        // The cheap refusals first, then GitHub is read, outside the transaction (task 432).
        const targets = handBackTargets(db, taskId, question, kind ?? "question", impossible);
        handBackCheck(question, await readHandBackFacts(targets, options.handBackCheckMs ?? HAND_BACK_CHECK_MS));
        ask = askDeveloper(db, taskId, question, kind, decisions, impossible, files);
      } catch (err) {
        const refused =
          err instanceof AttachmentError ||
          err instanceof HandBackMissingError ||
          err instanceof HandBackCheckError ||
          err instanceof ImpossibleNotHandBackError ||
          err instanceof AskAlreadyOpenError ||
          err instanceof SideRunAskError ||
          err instanceof AnswerOwedError ||
          err instanceof TaskNotDoingError ||
          err instanceof EmptyQuestionError ||
          err instanceof WaitingNotLeadError ||
          err instanceof SlicesUnansweredError ||
          err instanceof SlicesLeftWaitingError ||
          err instanceof DecisionsError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      options.onAsk?.(ask);
      return { content: [{ type: "text", text: ask.kind === "waiting" ? WAITING_RECORDED : ASK_RECORDED }] };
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
      description: createTaskDescription(db, taskId, taskCreationLimit(db, getTask(db, taskId))),
      // Strict: a misspelt depends_on is refused rather than ignored, which would
      // create a task that does not wait.
      inputSchema: z
        .object({
          title: z.string().describe(TITLE_ARGUMENT_DESCRIPTION),
          description: z.string(),
          project: z.string().optional(),
          dir: z.string().optional(),
          model: z.string().optional().describe(MODEL_ARGUMENT_DESCRIPTION),
          depends_on: z.array(z.number().int()).optional(),
          type: z.string().describe(typeArgumentDescription(db, true)),
          priority: z.string().optional().describe(PRIORITY_ARGUMENT_DESCRIPTION),
        })
        .strict(),
    },
    async ({ title, description, project, dir, model, depends_on, type, priority }) => {
      let task: ReturnType<typeof createTaskForAgent>;
      try {
        task = createTaskForAgent(db, taskId, { title, description, project, dir, model, dependsOn: depends_on, type, priority });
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
          err instanceof TaskTypeRequiredError ||
          err instanceof TypeNeedsRepositoryError ||
          err instanceof TaskTitleError ||
          err instanceof HumanTypeForAgentError ||
          err instanceof HumanTaskModelError ||
          err instanceof UnknownPriorityError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: refusalText(err) }], isError: true };
      }
      return { content: [{ type: "text", text: taskCreatedReply(`${task.project}#${task.id}`, listDependencies(db, task.id)) }] };
    },
  );
  server.registerTool(
    "file_triage",
    // Strict: the title, the description, the type, the model and confirm are all the agent gives, so a
    // state, a project or a directory is refused rather than ignored.
    {
      description: fileTriageDescription(db, taskCreationLimit(db, getTask(db, taskId))),
      inputSchema: z
        .object({
          title: z.string().describe(TITLE_ARGUMENT_DESCRIPTION),
          description: z.string(),
          type: z.string().describe(typeArgumentDescription(db)),
          model: z.string().optional().describe(MODEL_ARGUMENT_DESCRIPTION),
          priority: z.string().optional().describe(PRIORITY_ARGUMENT_DESCRIPTION),
          confirm: z.boolean().optional().describe(FILE_TRIAGE_CONFIRM_DESCRIPTION),
        })
        .strict(),
    },
    async ({ title, description, type, model, priority, confirm }) => {
      // The safety net: a description close to an open triage task files nothing
      // until the agent confirms it is a different problem.
      // The developer's own type is refused before the safety net, so the refusal is not hidden behind it.
      if (isHuman(type.trim())) return { content: [{ type: "text", text: refusalText(new HumanTypeForAgentError(type.trim(), "create")) }], isError: true };
      if (confirm !== true && description.trim() !== "") {
        const close = findCloseTriage(db, `${title}\n${description}`);
        if (close.length > 0) return { content: [{ type: "text", text: closeTriageReply(close) }] };
      }
      let task: ReturnType<typeof fileTriageTask>;
      try {
        task = fileTriageTask(db, taskId, description, type, model, title, priority);
      } catch (err) {
        const refused =
          err instanceof EmptyDescriptionError ||
          err instanceof EmptyModelError ||
          err instanceof UnknownTaskTypeError ||
          err instanceof TaskTypeRequiredError ||
          err instanceof TypeNeedsRepositoryError ||
          err instanceof WorkingDirectoryError ||
          err instanceof ProjectArchivedError ||
          err instanceof TaskLimitError ||
          err instanceof TaskTitleError ||
          err instanceof HumanTypeForAgentError ||
          err instanceof UnknownPriorityError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: refusalText(err) }], isError: true };
      }
      return { content: [{ type: "text", text: triageFiledReply(`${task.project}#${task.id}`) }] };
    },
  );
  server.registerTool(
    "triage_list",
    { description: TRIAGE_LIST_DESCRIPTION, inputSchema: z.object({}).strict() },
    async () => {
      const open = listOpenTriage(db);
      const text = open.length > 0 ? open.map(triageLine).join("\n") : "There are no open triage tasks.";
      return { content: [{ type: "text", text }] };
    },
  );
  server.registerTool(
    "triage_read",
    { description: TRIAGE_READ_DESCRIPTION, inputSchema: z.object({ task: z.number().int() }).strict() },
    async ({ task: id }) => {
      let detail: TriageDetail;
      try {
        detail = readTriage(db, id);
      } catch (err) {
        if (!(err instanceof UnknownTaskError || err instanceof NotOpenTriageError)) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: triageText(detail) }] };
    },
  );
  server.registerTool(
    "triage_seen",
    {
      description: TRIAGE_SEEN_DESCRIPTION,
      inputSchema: z.object({ task: z.number().int(), text: z.string() }).strict(),
    },
    async ({ task: id, text }) => {
      let detail: TriageDetail;
      try {
        detail = addSighting(db, taskId, id, text);
      } catch (err) {
        const refused =
          err instanceof NoteTextError ||
          err instanceof UnknownTaskError ||
          err instanceof NotOpenTriageError ||
          err instanceof OwnSightingError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: sightingAddedReply(`${detail.project}#${detail.id}`, detail.seen) }] };
    },
  );
  server.registerTool(
    "task_list",
    { description: TASK_LIST_DESCRIPTION, inputSchema: z.object({ closed: z.boolean().optional() }).strict() },
    async ({ closed }) => {
      const tasks = listTasksForAgent(db, taskId, closed === true);
      if (tasks.length === 0) return { content: [{ type: "text", text: noTasksReply(closed === true) }] };
      const held = listHeld(db);
      const creators = new Map<number, string>();
      for (const t of tasks) {
        if (t.createdBy !== null && !creators.has(t.createdBy)) creators.set(t.createdBy, label(getTask(db, t.createdBy)));
      }
      const text = tasks
        .map((t) => taskListLine(t, t.createdBy === null ? undefined : creators.get(t.createdBy), held.get(t.id)))
        .join("\n");
      return { content: [{ type: "text", text }] };
    },
  );
  server.registerTool(
    "task_read",
    { description: TASK_READ_DESCRIPTION, inputSchema: z.object({ task: z.number().int(), part: z.enum(["ask"]).optional(), after: z.number().int().min(0).optional() }).strict() },
    async ({ task: id, part, after }) => {
      let task: Task;
      try {
        task = readTaskForAgent(db, taskId, id);
      } catch (err) {
        if (!(err instanceof UnknownTaskError || err instanceof TaskNotInProjectError)) throw err;
        return { content: [{ type: "text", text: `${err.message} Use task_list to see the tasks you can read.` }], isError: true };
      }
      return { content: [{ type: "text", text: taskText(db, task, part === "ask" ? { part } : { after }) }] };
    },
  );
  server.registerTool(
    "edit_task",
    {
      description: editTaskDescription(db),
      // Strict: a misspelt field is refused rather than ignored, which would change nothing.
      inputSchema: z
        .object({
          task: z.number().int(),
          description: z.string().optional(),
          title: z.string().nullable().optional().describe(EDIT_TASK_ARGUMENTS.title),
          model: z.string().nullable().optional().describe(EDIT_TASK_ARGUMENTS.model),
          type: z.string().optional().describe(editTaskTypeArgument(db)),
          depends_on: z.array(z.number().int()).optional().describe(EDIT_TASK_ARGUMENTS.depends_on),
          priority: z.string().optional().describe(EDIT_TASK_ARGUMENTS.priority),
        })
        .strict(),
    },
    async ({ task: id, description, title, model, type, depends_on, priority }) => {
      let task: Task;
      try {
        task = editTaskForAgent(db, taskId, id, {
          description,
          title,
          model,
          type,
          dependsOn: depends_on,
          priority: priority === undefined ? undefined : checkPriority(priority),
        }).task;
      } catch (err) {
        const refused =
          err instanceof NothingToEditError ||
          err instanceof EmptyDescriptionError ||
          err instanceof EmptyModelError ||
          err instanceof TaskTitleError ||
          err instanceof TaskTypeFixedError ||
          err instanceof TaskTypeRequiredError ||
          err instanceof UnknownTaskTypeError ||
          err instanceof TypeNeedsRepositoryError ||
          err instanceof SelfDependencyError ||
          err instanceof DependencyCircleError ||
          err instanceof UnknownTaskError ||
          err instanceof TaskNotInProjectError ||
          err instanceof TaskAlreadyClosedError ||
          err instanceof HumanTypeForAgentError ||
          err instanceof HumanTaskModelError ||
          err instanceof HumanTaskHasModelError ||
          err instanceof UnknownPriorityError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: refusalText(err) }], isError: true };
      }
      const changed = (
        [
          ["description", description],
          ["title", title],
          ["model", model],
          ["type", type],
          ["depends_on", depends_on],
          ["priority", priority],
        ] as const
      ).flatMap(([field, value]) => (value === undefined ? [] : [field]));
      return { content: [{ type: "text", text: taskEditedReply(task, changed, listDependencies(db, task.id)) }] };
    },
  );
  server.registerTool(
    "ready_task",
    { description: READY_TASK_DESCRIPTION, inputSchema: z.object({ task: z.number().int() }).strict() },
    async ({ task: id }) => {
      let task: Task;
      try {
        task = readyTaskForAgent(db, taskId, id);
      } catch (err) {
        const refused =
          err instanceof UnknownTaskError ||
          err instanceof TaskNotInProjectError ||
          err instanceof OwnTaskError ||
          err instanceof DeveloperWorkingError ||
          err instanceof TaskNotInBacklogError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: taskReadiedReply(task, heldBy(db, task.id)) }] };
    },
  );
  server.registerTool(
    "close_task",
    {
      description: CLOSE_TASK_DESCRIPTION,
      inputSchema: z
        .object({ task: z.number().int(), drop: z.boolean().optional().describe(CLOSE_TASK_DROP_DESCRIPTION) })
        .strict(),
    },
    async ({ task: id, drop }) => {
      let task: Task;
      try {
        task = closeTaskForAgent(db, taskId, id, drop === true ? "dropped" : "done");
      } catch (err) {
        const refused =
          err instanceof UnknownTaskError ||
          err instanceof TaskNotInProjectError ||
          err instanceof OwnTaskError ||
          err instanceof DeveloperWorkingError ||
          err instanceof TaskDoingError ||
          err instanceof TaskAlreadyClosedError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: taskClosedReply(task) }] };
    },
  );
  server.registerTool(
    "note",
    {
      description: NOTE_DESCRIPTION,
      inputSchema: z.object({ text: z.string(), attachments: z.array(z.string()).optional().describe(ATTACHMENTS_DESCRIPTION) }).strict(),
    },
    async ({ text, attachments }) => {
      try {
        addNote(db, taskId, text, readAttachments(attachments ?? [], place));
      } catch (err) {
        const refused =
          err instanceof AttachmentError ||
          err instanceof NoteTextError || err instanceof NoteLimitError || err instanceof NoteTaskNotDoingError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      return { content: [{ type: "text", text: NOTE_RECORDED }] };
    },
  );
  // Refusals of the two tools only a lead may call, as text for the agent.
  const leadRefusal = (err: unknown): string | undefined =>
    err instanceof NotLeadError ||
    err instanceof NotYourSliceError ||
    err instanceof NoSliceAskError ||
    err instanceof AskPassedOnError ||
    err instanceof SliceApprovedError ||
    err instanceof NoAgentWorkingError ||
    err instanceof EmptyAnswerError ||
    err instanceof EmptyRecommendationError ||
    err instanceof VerdictRequiredError ||
    err instanceof VerdictOnQuestionError
      ? err.message
      : undefined;
  server.registerTool(
    "answer_task",
    { description: ANSWER_TASK_DESCRIPTION, inputSchema: z.object({ task: z.number().int(), text: z.string(), verdict: z.string().optional() }).strict() },
    async ({ task: id, text, verdict }) => {
      let answered: ReturnType<typeof answerTaskForLead>;
      try {
        answered = answerTaskForLead(db, taskId, id, text, verdict);
      } catch (err) {
        const refusal = leadRefusal(err);
        if (refusal === undefined) throw err;
        return { content: [{ type: "text", text: refusal }], isError: true };
      }
      options.onAnswered?.({ lead: taskId, task: id, label: answered.label });
      return { content: [{ type: "text", text: taskAnsweredReply(answered.task, answered.label, answered.withdrawn) }] };
    },
  );
  server.registerTool(
    "pass_to_developer",
    {
      description: PASS_TO_DEVELOPER_DESCRIPTION,
      inputSchema: z.object({ task: z.number().int(), recommendation: z.string() }).strict(),
    },
    async ({ task: id, recommendation }) => {
      let passed: OpenAsk;
      try {
        passed = passToDeveloper(db, taskId, id, recommendation);
      } catch (err) {
        const refusal = leadRefusal(err);
        if (refusal === undefined) throw err;
        return { content: [{ type: "text", text: refusal }], isError: true };
      }
      options.onPassed?.(passed);
      return { content: [{ type: "text", text: askPassedReply(passed) }] };
    },
  );
  server.registerTool(
    "check_log",
    { description: CHECK_LOG_DESCRIPTION, inputSchema: z.object({ url: z.string().optional() }).strict() },
    async ({ url }) => {
      const open = listPullRequests(db, taskId).filter((pr) => pr.state === "open");
      const chosen = url === undefined ? open : listPullRequests(db, taskId).filter((pr) => pr.url === url.trim());
      if (chosen.length === 0) {
        const text = url === undefined ? NO_PULL_REQUEST_FOR_LOG : `${url} is not a pull request registered for this task.`;
        return { content: [{ type: "text", text }], isError: true };
      }
      const texts: string[] = [];
      for (const pr of chosen) texts.push(await checkLogText(pr.url));
      return { content: [{ type: "text", text: texts.join("\n\n") }] };
    },
  );
  server.registerTool(
    "doc_edit",
    {
      description: DOC_EDIT_DESCRIPTION,
      inputSchema: {
        title: z.string(),
        old_text: z.string(),
        new_text: z.string(),
        scope: z.enum(["task", "project"]).optional(),
      },
    },
    async ({ title, old_text, new_text, scope }) => {
      let doc: Doc;
      try {
        doc = editAgentDoc(db, taskId, scope ?? "task", title, old_text, new_text);
      } catch (err) {
        const refused =
          err instanceof DocEditError ||
          err instanceof DocTitleError ||
          err instanceof DocBodyError ||
          err instanceof ProjectArchivedError;
        if (!refused) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      const where = doc.taskId === null ? `the project's docs` : "this task";
      return {
        content: [
          {
            type: "text",
            text: `Edited doc ${doc.id}, "${docName(doc)}", on ${where}. The developer has not been told: name the doc in your ask when they should read it.`,
          },
        ],
      };
    },
  );
  server.registerTool(
    "reply_comment",
    {
      description: REPLY_COMMENT_DESCRIPTION,
      inputSchema: z.object({ comment: z.number().int(), text: z.string() }).strict(),
    },
    async ({ comment, text }) => {
      let body: string;
      let target: ReplyTarget;
      try {
        body = replyBody(text);
        target = replyTarget(db, taskId, comment);
      } catch (err) {
        if (!(err instanceof ReplyTextError || err instanceof NotYourCommentError || err instanceof AlreadyRepliedError)) throw err;
        return { content: [{ type: "text", text: err.message }], isError: true };
      }
      let posted: Awaited<ReturnType<typeof replyToComment>>;
      replyTried(db, target);
      try {
        posted = await replyToComment(target.url, target.githubId, body, options.replyTimeLimitMs);
      } catch (err) {
        if (err instanceof GhTimeoutError) return { content: [{ type: "text", text: replyUnknownText(err.message) }], isError: true };
        replyTryEnded(db, target);
        if (!(err instanceof GhError)) throw err;
        return { content: [{ type: "text", text: replyRefusedText(err.message) }], isError: true };
      }
      recordPostedReply(db, target, { githubId: posted.githubId, author: posted.author, body, createdAt: posted.createdAt });
      return { content: [{ type: "text", text: replyPostedText(posted.link) }] };
    },
  );
  return server;
}

function reply(res: ServerResponse, status: number, message: string, headers = {}): void {
  res.writeHead(status, { "Content-Type": "text/plain", ...headers }).end(`${message}\n`);
}

// Serve the agent tools (`ask`, `pull_request`, `doc_write`, `doc_read`, `doc_list`, `create_task`, `file_triage`, `triage_list`, `triage_read`, `triage_seen`, `task_list`, `task_read`, `edit_task`, `ready_task`, `close_task`, `note`, `answer_task`, `pass_to_developer`, `check_log`, `doc_edit`, `reply_comment`) over MCP's streamable HTTP transport, stateless, at POST /mcp.
export async function startToolEndpoint(
  db: DatabaseSync,
  options: ToolEndpointOptions = {},
): Promise<ToolEndpoint> {
  const tokens = new Map<string, { taskId: number; place?: RunPlace }>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== "/mcp") return reply(res, 404, "Not found");
    if (req.method !== "POST") return reply(res, 405, "Method not allowed", { Allow: "POST" });
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    const run = match ? tokens.get(match[1]!) : undefined;
    if (run === undefined) return reply(res, 401, "Unauthorized");

    const server = buildServer(db, run.taskId, options, run.place);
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
    issueToken(taskId, place) {
      const token = randomBytes(32).toString("hex");
      tokens.set(token, place === undefined ? { taskId } : { taskId, place });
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
