import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { createAdaptorServer } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type MiddlewareHandler } from "hono";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { AwakeState } from "./awake.js";
import { PAGE_KEY_HEADER } from "./control.js";
import { holdText, isAutomaticAnswer, isSideWake, thresholdLine } from "./messages.js";
import type { TestResult } from "./notify.js";
import { BrowserNotices, type BrowserNotice } from "./browser-notices.js";
export type { BrowserNotice };
export type { TestResult };
import { versionString } from "../version.js";
import { ACTIVITY_MAX_BLOCKS, activityPositionText, parseActivityPosition, readActivity, type ActivityReading, type Block } from "../core/watch.js";
import {
  addDoc,
  addProject,
  archiveProject,
  DefaultProjectError,
  DependencyCircleError,
  SelfDependencyError,
  ProjectAlreadyArchivedError,
  ProjectExistsError,
  ProjectHasDocsError,
  ProjectHasOpenTasksError,
  ProjectHasTasksError,
  ProjectNameError,
  ProjectNotArchivedError,
  removeProject,
  renameProject,
  restoreProject,
  askLabel,
  AskNotWaitingError,
  PicksError,
  closeTask,
  countOpenTasks,
  claudeUsage,
  activeHold,
  holdShare,
  liftHold,
  shownHold,
  thresholdHold,
  usageSummary,
  type UsageSummary,
  taskUsage,
  taskUsageByModel,
  usageText,
  type ClaudeLimit,
  approvePullRequest,
  withdrawApproval,
  ApprovalRefusedError,
  dismissalReason,
  tasksWaitingToMerge,
  waitsToMerge,
  mergeQueuePlaces,
  queuePlaceWords,
  type MergeWait,
  type QueuePlace,
  type PullRequest,
  DocBodyError,
  DocChangedError,
  DocTitleError,
  DocTitleTakenError,
  DocOtherProjectError,
  HandBackDocMoveError,
  TaskDocFolderError,
  editDoc,
  createTask,
  EmptyMessageError,
  EmptyDescriptionError,
  editTask,
  EmptyModelError,
  UnknownPriorityError,
  type Priority,
  getDoc,
  getTask,
  listConversation,
  listDocs,
  compareWaiting,
  listOpenAsks,
  listPaused,
  listProjects,
  listPullRequests,
  listTaskDirs,
  listTasks,
  listHeld,
  waitedForBy,
  listDependencies,
  listDependents,
  heldBy,
  moveTask,
  NoAgentWorkingError,
  ProjectArchivedError,
  removeDoc,
  readyTask,
  backlogTask,
  TaskNotBackloggableError,
  BOARD_LANES,
  dropFacts,
  dropLanes,
  dropTask,
  DropRefusedError,
  type BoardLane,
  startTask,
  NotHumanTaskError,
  linkPullRequest,
  PullRequestUrlError,
  TaskClosedError,
  TaskNotReadyError,
  TaskHeldError,
  HumanTaskNoAgentError,
  DeveloperWorkingError,
  HumanTaskModelError,
  HumanTaskHasModelError,
  requestPause,
  retryTask,
  TaskAlreadyClosedError,
  TaskAlreadyInProjectError,
  TaskDoingError,
  TaskNotFailedError,
  TaskNotClosedError,
  TypeGoneError,
  reopenTask,
  reopenPreview,
  TaskIsClosedError,
  tellTask,
  noteTask,
  HumanTaskTellError,
  LeadAnsweringSlicesError,
  NotHumanNoteError,
  TaskNotInBacklogError,
  taskSituation,
  taskName,
  UnknownDocError,
  UnknownProjectError,
  UnknownTaskError,
  AttachmentError,
  attachmentPath,
  getAttachment,
  listAttachments,
  MAX_ATTACHMENTS,
  MAX_PDF_BYTES,
  type Attachment,
  type AttachmentKind,
  type Doc,
  type Task,
  WorkingDirectoryError,
  type DocAuthor,
  type AskKind,
  type CountedState,
  tasksWithLead,
  waitsForLead,
  leadWaits,
  leadsWaiting,
  leadsOfSlices,
  leadOf,
  sliceCounts,
  listSlices,
  type Slice,
  type Decision,
  type Message,
  type Project,
  type PullRequestState,
  type Situation,
  type TaskState,
  type TaskRef,
  TaskTypeFixedError,
  TaskDirFixedError,
  dirChangeable,
  TaskTypeRequiredError,
  TypeNeedsRepositoryError,
  TaskTitleError,
  UnknownTaskTypeError,
  triageSeenCount,
  triageSeenCounts,
  listSettings,
  setSetting,
  unsetSetting,
  settingValue,
  settingVariables,
  settingOption,
  originText,
  valueText,
  listEntries,
  listRepositories,
  UnknownSettingError,
  EntryPresentError,
  EntryAbsentError,
  RepositoryNameError,
  SettingLevelError,
  SettingValueError,
  ConfirmationNeededError,
  taskPermissions,
  taskRules,
  type PermissionLevel,
  type SettingOption,
  type EntryKind,
  type SettingOrigin,
  type SettingPlace,
  type SettingValue,
  type HoldKind,
} from "../core/index.js";
import {
  addCustomType,
  customType,
  CustomTypeError,
  CustomTypeInUseError,
  editCustomType,
  listTypes,
  removeCustomType,
  UnknownCustomTypeError,
} from "../core/custom-types.js";
import { isHuman } from "../core/task-types.js";
import { previewInstructions } from "./instructions.js";
import { phonePairing, phoneStatusLines, phoneWarns } from "../core/phone.js";

// The page listener: the web page's files, its JSON API under /api, and the event
// stream that tells the page to fetch again. Separate from the agent tool endpoint.

/** `GET /api/status`: what `sameboard status` shows. The front end imports this type. */
export interface StatusResponse {
  /** The daemon's data directory (SAMEBOARD_HOME, else ~/.sameboard), where its tasks are stored. */
  home: string;
  /** The version line of the running daemon, e.g. "sameboard 0.1.0 (0d2c00e)". */
  build: string;
  /** The version line of the build installed now, read from disk on each request: not `build` once a new one is installed under the running daemon. */
  installed: string;
  /** When the daemon started, as an ISO timestamp (UTC). */
  startedAt: string;
  /** How many agents it runs at the same time. */
  maxAgents: number;
  /**
   * Open tasks per state, states with none left out; `approved` counts the tasks in Attention that wait to merge, which `attention` leaves out.
   * `doing` counts only agents' tasks; `doing by you` the human tasks in Doing (ADR 0018).
   */
  counts: { state: CountedState; count: number }[];
  /** Whether the daemon is keeping the Mac awake right now. */
  awake: AwakeState;
  /** The paired phone's state: the lines `sameboard phone status` prints (`phoneStatusLines`), and whether one of them warns (`phoneWarns`). */
  phone: { lines: string[]; warning: boolean };
}

/** `GET /api/usage`: what `sameboard usage` shows, the limits of the Claude subscription as the agents last reported them. */
export type UsageResponse = ClaudeLimit[];

/** `GET /api/usage/totals`: the recorded usage in sums (`usageSummary`), whose `today` the Status screen shows. */
export type UsageTotalsResponse = UsageSummary;

/**
 * `GET /api/hold`: the hold acting on a limit of the Claude subscription, else a threshold's
 * (`shownHold`), or null; `POST /api/hold/lift` lifts every one and answers the same, null once
 * lifted. `text` is the wording every place shows (`holdText`): `Held: 5-hour limit reached,
 * resumes after 06:00`, or for a threshold, holding only tasks never started, `Held: 5-hour at
 * 92%, starts after 06:00`.
 */
export type HoldResponse = { key: string; kind: HoldKind; name: string; since: string; until: string; text: string } | null;

/**
 * One option of `GET /api/settings` (the user's level, or the repository or project the
 * query names), and what `POST /api/settings` and `POST /api/settings/reset` answer: the
 * option, the value that acts at that level and where it comes from.
 */
export interface SettingRow {
  key: string;
  kind: SettingOption["kind"];
  /** The option's one line. */
  about: string;
  /** The group the Settings screen shows it in. */
  group: string;
  /** For a `choice`: the values it takes. */
  choices: readonly string[] | null;
  /** For a `number`, and each number of a `levels`: its lowest and highest value. */
  range: { min: number; max: number } | null;
  /** For a `levels`: what each of its numbers is, in order. */
  parts: readonly string[] | null;
  /** The value that acts; null when the default is nothing sameboard chooses; a list's entries, every level's added up. */
  value: string | number | boolean | string[] | number[] | null;
  /** The value as shown: itself, or what the default means. */
  shown: string;
  /** Where it comes from, as `sameboard config list` says it. */
  origin: string;
  /** Where it comes from, for the screen to word against its level (`set here`, `from User`). */
  from: SettingOrigin;
  /** For a `list`: what one entry is (a host, a path, a server's name, a rule); null for another kind. */
  entryKind: EntryKind | null;
  /** For a `list`: each entry that acts and where it comes from; null for another kind. */
  entries: { entry: string; from: SettingOrigin }[] | null;
  /** True when a value is stored at this level, so a reset would change it. */
  stored: boolean;
  /** True when the value cannot be changed here: at the user level, it comes from a variable or the command's option of this daemon. */
  readOnly: boolean;
  /** A value set only once its warning is confirmed (`confirmed` in the body): the value as typed, and the warning. */
  confirm: { value: string; warning: string } | null;
}

/** The level a settings route reads or writes: the user's with neither, else the repository or the project named. */
const SettingLevelFields = { repo: z.string().optional(), project: z.string().optional() };
const oneLevel = (b: { repo?: string; project?: string }) => b.repo === undefined || b.project === undefined;
const ONE_LEVEL = { message: "Name a repository or a project, not both." };

/** The body of `POST /api/settings`: the option and its new value, as `sameboard config set` takes them, the level, and whether its warning was confirmed. */
export const SetSettingRequest = z
  .object({ key: z.string(), value: z.string(), ...SettingLevelFields, confirmed: z.boolean().optional() })
  .refine(oneLevel, ONE_LEVEL);
export type SetSettingRequest = z.infer<typeof SetSettingRequest>;

/** The body of `POST /api/settings/reset`: the option, as `sameboard config unset` takes it, the level, and for a list one entry to remove. */
export const ResetSettingRequest = z
  .object({ key: z.string(), ...SettingLevelFields, entry: z.string().optional() })
  .refine(oneLevel, ONE_LEVEL);
export type ResetSettingRequest = z.infer<typeof ResetSettingRequest>;

/** The place a settings route names: the user, or a repository, or a project. */
function settingPlace(level: { repo?: string; project?: string }): SettingPlace {
  if (level.repo !== undefined) return { level: "repository", repository: level.repo };
  if (level.project !== undefined) return { level: "project", project: level.project };
  return { level: "user" };
}

/** Whether a value that acts at `place` was set there. */
function setHere(origin: SettingOrigin, place: SettingPlace): boolean {
  switch (place.level) {
    case "user":
      return origin.kind === "user";
    case "repository":
      return origin.kind === "repository";
    case "project":
      return origin.kind === "project";
  }
}

function settingRow(db: DatabaseSync, option: SettingOption, setting: SettingValue, place: SettingPlace): SettingRow {
  const entries = option.kind === "list" ? listEntries(db, option.key, place).map((e) => ({ entry: e.entry, from: e.origin })) : null;
  return {
    key: option.key,
    kind: option.kind,
    about: option.about,
    group: option.group,
    choices: option.choices ?? null,
    range: option.range ?? null,
    parts: option.parts ?? null,
    value: setting.value,
    shown: valueText(option, setting.value),
    origin: originText(setting.origin, option.key),
    from: setting.origin,
    entryKind: option.entries?.kind ?? null,
    entries,
    stored: entries !== null ? entries.some((e) => setHere(e.from, place)) : setHere(setting.origin, place),
    readOnly: place.level === "user" && setting.origin.kind === "variable",
    confirm: option.confirm === undefined ? null : { value: valueText(option, option.confirm.value), warning: option.confirm.warning },
  };
}

/** One entry of `GET /api/types`: a type a task can have, and what it hands back. */
export interface TaskTypeSummary {
  name: string;
  /** The emoji shown before the name: "👷". */
  icon: string;
  /** What the type's agent must hand back, in words: "a pull request". */
  handsBack: string;
  /** What the type is for, in one line: a custom type's; null for a built-in type. */
  summary?: string | null;
  /** Whether it is one of the developer's own (ADR 0016) and not built into sameboard. */
  custom?: boolean;
  /** Whether the developer works its tasks themselves (ADR 0018): no agent, model or usage. Read from the type's entry, never its name. */
  developer?: boolean;
}

/** One phase of a custom type, as the page's form reads and writes it. */
export interface TypePhase {
  title: string;
  text: string;
}

/** `GET /api/types/<name>`: a custom type's definition as stored, and the instructions its agent gets. */
export interface TypeDefinition {
  name: string;
  icon: string;
  summary: string;
  /** What it hands back, as the core takes it: `pull-request` or `doc`. */
  handsBack: "pull-request" | "doc";
  /** The title of the doc a doc type hands back; null for a pull request type. */
  docTitle: string | null;
  opening: string;
  phases: TypePhase[];
  /** Exactly what `sameboard type show <name> --instructions` prints. */
  instructions: string;
}

/** The body of `POST /api/types`: what `sameboard type add` takes. The core checks every rule. */
export const NewTypeRequest = z.object({
  name: z.string(),
  icon: z.string().optional(),
  summary: z.string(),
  handsBack: z.string(),
  docTitle: z.string().optional(),
  opening: z.string().optional(),
  phases: z.array(z.object({ title: z.string(), text: z.string() })),
});

/** The body of `PATCH /api/types/<name>`: what `sameboard type edit` takes; what is given changes. */
export const ChangeTypeRequest = NewTypeRequest.omit({ name: true }).partial();
export type NewTypeBody = z.infer<typeof NewTypeRequest>;
export type ChangeTypeBody = z.infer<typeof ChangeTypeRequest>;

/** One entry of `GET /api/projects`: an active project, as the board offers it. */
export interface ProjectSummary {
  name: string;
  isDefault: boolean;
  /** Its tasks that are not Done or Dropped. */
  openTasks: number;
}

/** One entry of `GET /api/projects?all=1`, and what each project route that writes answers: a project, archived or not. */
export interface ProjectDetail extends ProjectSummary {
  /** When it was archived, as an ISO timestamp (UTC); null while it is active. */
  archivedAt: string | null;
}

/** The body of `POST /api/projects`: the new project's name, as `sameboard project add` takes it. */
export const NewProjectRequest = z.object({ name: z.string() });
export type NewProjectRequest = z.infer<typeof NewProjectRequest>;

/** The body of `POST /api/projects/<name>/rename`: the new name, as `sameboard project rename` takes it. */
export const RenameProjectRequest = z.object({ name: z.string() });
export type RenameProjectRequest = z.infer<typeof RenameProjectRequest>;

/** The body of `POST /api/projects/<name>/archive`, `/restore` and `/remove`: nothing to say. */
export const ProjectActionRequest = z.object({});
export type ProjectActionRequest = z.infer<typeof ProjectActionRequest>;

/** What `POST /api/projects/<name>/remove` answers: the name of the project that is gone. */
export interface ProjectRemoved {
  name: string;
}

/** One entry of `GET /api/tasks`: a task as the board shows it on a card. */
export interface TaskCard {
  /** The task's global number; shown with its project, `demo#12`. */
  id: number;
  project: string;
  state: TaskState;
  /** How the task is named: its title, or the first line of its description, cut (`taskName` in the core). */
  title: string;
  /** The last folder name of the directory the agent works in; null when none is recorded. */
  folder: string | null;
  /** The model chosen for the task (`create`, `edit`); null when none is. */
  model: string | null;
  /** The model its run uses: its own, else the one the settings choose (`settingValue`); null when none is chosen. */
  modelUsed: string | null;
  /** Where `modelUsed` comes from, as `task show` says it (`project demo`); null for the task's own or when none is chosen. */
  modelFrom: string | null;
  /** The task's type (`GET /api/types`). */
  type: string;
  /** Whether it is a human task, the developer's to work and no agent's (ADR 0018): read from its type's entry. */
  developer: boolean;
  /**
   * The agents' tasks that wait for this human task (`waitedForBy` in the core, m6 of ADR 0018): held, depending on it
   * directly; empty for any other task. A task with some is shown under Needs you.
   */
  waitedForBy: TaskRef[];
  /** Its priority, a level's name in lower case (`PRIORITIES` in the core). */
  priority: Priority;
  /** When the task entered its state, as an ISO timestamp (UTC). */
  stateSince: string;
  /** Filed by an agent with `file_triage`. */
  triage: boolean;
  /** The task whose agent filed this triage task; null for a task that is not triage. */
  filedBy: { id: number; project: string } | null;
  /** How many times a triage task's problem was seen: 1 for the filing, plus one per sighting; 0 for a task that is not triage. */
  seen: number;
  /**
   * What holds the task: the tasks it depends on that are not Done, when it is Ready
   * and has never started. Empty when it is not held.
   */
  heldBy: TaskRef[];
  /** In the Backlog, or Ready and never started (`dirChangeable` in the core): what the ⋯ menu reads to offer Put back to Backlog on a Ready task. */
  dirChangeable: boolean;
  /** The lanes of the Board that take the card when it is dropped there (`dropLanes` in the core, ADR 0021), by the Board's names. */
  dropLanes: BoardLane[];
  /** Waits to merge, not for the developer (ADR 0009): in Attention on a hand-back or paused, every open pull request approved. */
  approved: boolean;
  /** The lead its open ask is with (ADR 0010): not in the developer's queue until the lead passes it on; null when it is with none. */
  withLead: { id: number; project: string } | null;
  /** A lead that waits for its slices, not for the developer: in Attention on its `waiting` ask. */
  leadWaiting: boolean;
  /** The lead it is a slice of (ADR 0010: created by a lead, not filed as triage), whatever its state; null when it is not a slice. */
  lead: { id: number; project: string } | null;
  /** A lead's slices: how many are Done, out of those not Dropped; null for a task that is not a lead, or has none. */
  slicesDone: { done: number; total: number } | null;
  /** Where its approved pull request is in its merge queue, in words ("2nd to merge", "waiting for CI"); the first in the queue of several; null when none is approved. */
  mergeQueue: string | null;
  /** Its approved pull request's nearest place in its merge queue (1 is next to merge), which orders the Merging column; null when none is approved. */
  mergePlace: number | null;
  /** The level its agent runs or would start at (`taskPermissions`, ADR 0013): a task at `full` carries the mark `full permissions` (decision 15). */
  permissions: PermissionLevel;
}

/** A task's docs with their bodies, in the order they were made. */
function taskDocs(db: DatabaseSync, task: number): TaskDocSummary[] {
  return listDocs(db, { task }).map(({ id, title, body, writtenBy, updatedAt }) => ({ id, title, body, writtenBy, updatedAt }));
}

function pullRequestSummary(
  { id, url, number, state, head, approvedHead, approvedAt }: PullRequest,
  places: Map<number, QueuePlace>,
): PullRequestSummary {
  const place = places.get(id);
  return {
    url,
    number,
    state,
    head,
    approvedHead,
    approvedAt,
    queue: place === undefined ? null : { place: place.place, wait: place.wait, words: queuePlaceWords(place) },
  };
}

// Each task's approved pull request nearest the merge: its words are what its card says, its place orders the Merging column.
function nearestByTask(places: Map<number, QueuePlace>): Map<number, QueuePlace> {
  const nearest = new Map<number, QueuePlace>();
  for (const p of places.values()) {
    const had = nearest.get(p.taskId);
    if (had === undefined || p.place < had.place) nearest.set(p.taskId, p);
  }
  return nearest;
}

/** The task that filed a triage task, named as it is now: it may be closed, or in another project. */
function filedBy(db: DatabaseSync, t: Task): TaskCard["filedBy"] {
  if (!t.triage || t.createdBy === null) return null;
  const { id, project } = getTask(db, t.createdBy);
  return { id, project };
}

/** A file attached to an entry, as the page shows it; its content is at `GET /api/attachments/<id>`. */
export interface AttachmentSummary {
  id: number;
  /** The name its sender gave it. */
  name: string;
  kind: AttachmentKind;
  /** In bytes. */
  size: number;
  /** Whether its file is missing behind its row: the entry still shows, and says so. */
  missing: boolean;
}

/** One message of a task's conversation, as the task page shows it; `attachments` is empty for an entry without any. */
export type ConversationMessage = { id: number; text: string; createdAt: string; attachments: AttachmentSummary[] } & (
  | {
      kind: "question";
      /** The name `sameboard ask show` takes, e.g. "3-1". */
      label: string;
      /** What the ask wants from the developer, fixed when asked. */
      askKind: AskKind;
      /** The decisions attached to it, in order; empty when it has none. */
      decisions: Decision[];
      /** Whether a message answered it, it waits for one, or the task left Attention without one. */
      status: "answered" | "waiting" | "unanswered";
      /** When its task's lead passed it on to the developer; null when it was not. */
      passedAt: string | null;
      /** The lead's recommendation, shown above a question it passed on; null otherwise. */
      recommendation: string | null;
      /** Sameboard passed it on, not its lead, whose recommendation it is not (task 499). */
      passedBySameboard: boolean;
    }
  | {
      kind: "note";
      /** A sighting: the task whose agent saw this triage task's problem again; null for a note of the task's own agent. */
      seenBy: { id: number; project: string } | null;
    }
  | {
      kind: "developer";
      /** The label of the question it answered; null when it is context. */
      answers: string | null;
      /** The lead whose agent wrote this answer (`Answered by lead <project>#<n>`); null for the developer's and sameboard's own. */
      answeredBy: { id: number; project: string } | null;
      /** Whether sameboard wrote this answer itself (the CI nudge, a merge resolution, a lead's wake), not the developer. */
      automatic: boolean;
      /** Sent to cut in on a working agent. */
      urgent: boolean;
      /** Whether the agent has it. */
      handedOver: boolean;
      /**
       * When the agent got it; null until then, and for an answer, which is stamped only
       * when the run carrying it asks again or ends.
       */
      handedOverAt: string | null;
    }
  | { kind: "system" }
);

/** A task's messages as the task page shows them, in order; `state` and `situation` are the task's. */
function conversationOf(
  messages: Message[],
  state: TaskState,
  situation: Situation,
  attachments: Map<number, (Attachment & { missing: boolean })[]> = new Map(),
): ConversationMessage[] {
  const labels = new Map(messages.map((m) => [m.id, m.label]));
  const answered = new Set(messages.map((m) => m.answers));
  return messages.map((m): ConversationMessage => {
    const common = {
      id: m.id,
      text: m.body,
      createdAt: m.createdAt,
      attachments: (attachments.get(m.id) ?? []).map(({ id, name, kind, size, missing }) => ({ id, name, kind, size, missing })),
    };
    switch (m.kind) {
      case "question":
        return {
          ...common,
          kind: "question",
          label: m.label!,
          askKind: m.askKind!,
          decisions: m.decisions,
          status: answered.has(m.id) ? "answered" : situation === "question" ? "waiting" : "unanswered",
          passedAt: m.passedAt,
          recommendation: m.recommendation,
          passedBySameboard: m.passedBySameboard,
        };
      case "developer":
        return {
          ...common,
          kind: "developer",
          answers: m.answers === null ? null : labels.get(m.answers)!,
          answeredBy: m.answeredBy,
          // A side wake's message answers nothing and is sameboard's too (task 498).
          automatic: (m.answers !== null && isAutomaticAnswer(m.body)) || isSideWake(m.body),
          urgent: m.urgent,
          // An answer not stamped yet is with the agent while the run carrying it works.
          handedOver: m.deliveredAt !== null || (m.answers !== null && state === "doing"),
          handedOverAt: m.answers === null ? m.deliveredAt : null,
        };
      case "note":
        return { ...common, kind: "note", seenBy: m.seenBy };
      case "system":
        return { ...common, kind: "system" };
    }
  });
}

/** `GET /api/tasks/<number>`: everything the task page shows, what `sameboard task show` prints and more. */
export interface TaskDetail {
  id: number;
  project: string;
  state: TaskState;
  /** When the task entered its state, as an ISO timestamp (UTC). */
  stateSince: string;
  /** The task's type. */
  type: string;
  /** Whether the developer works it themselves (ADR 0018, `isHuman`): the page shows no agent's controls for it. */
  developer: boolean;
  /** Its priority, a level's name in lower case. */
  priority: Priority;
  /** Filed by an agent with `file_triage`. */
  triage: boolean;
  /** The task whose agent filed this triage task; null for a task that is not triage. */
  filedBy: { id: number; project: string } | null;
  /** How many times a triage task's problem was seen: 1 for the filing, plus one per sighting; 0 for a task that is not triage. */
  seen: number;
  /** The tasks it depends on, in any state, by number. */
  dependsOn: TaskRef[];
  /** The tasks that depend on it, in any state, by number. */
  neededBy: TaskRef[];
  /** Those of `dependsOn` that hold it (not Done), when it is Ready and has never started; empty when it is not held. */
  heldBy: TaskRef[];
  createdAt: string;
  /** How the task is named: its title, or the first line of its description, cut. */
  title: string;
  /** The title as given; null when it has none and `title` comes from its description. */
  givenTitle: string | null;
  /** The full description, Markdown as written. */
  description: string;
  /** The directory given to `create`, the agent's worktree and its branch; each null when not recorded. */
  dir: string | null;
  /** Whether `dir` may still change (`dirChangeable`): in the Backlog, or Ready and never started. */
  dirChangeable: boolean;
  worktree: string | null;
  branch: string | null;
  model: string | null;
  /** The model its run uses: its own, else the one the settings choose (`settingValue`); null when none is chosen. */
  modelUsed: string | null;
  /** Where `modelUsed` comes from, as `task show` says it (`project demo`); null for the task's own or when none is chosen. */
  modelFrom: string | null;
  /** The level its agent runs or would start at (`taskPermissions`, ADR 0013), as `task show` says it: `full` carries the mark `full permissions`. */
  permissions: PermissionLevel;
  /** The developer's rules its agent is told (`taskRules`), in that order, each with its level as `task show` says it (`project demo`); empty for a human task, which has no agent. */
  rules: { rule: string; from: string }[];
  /** Why the task failed; null unless it is Failed. */
  failureReason: string | null;
  /** The hold of every start it waits for (`holdText`), when it is Ready and held by no dependency; null otherwise. */
  limitHold: string | null;
  /** What a message sent to it now would be: what the message box says sending does. */
  situation: Situation;
  /** Its conversation: every message, oldest first. */
  conversation: ConversationMessage[];
  /** The task's docs with their Markdown bodies, in the order they were made. */
  docs: TaskDocSummary[];
  /** Its registered pull requests, in the order they were registered. */
  pullRequests: PullRequestSummary[];
  /** Waits to merge, not for the developer (ADR 0009): in Attention on a hand-back or paused, every open pull request approved. */
  approved: boolean;
  /** The lead its open ask is with (ADR 0010): not in the developer's queue until the lead passes it on; null when it is with none. */
  withLead: { id: number; project: string } | null;
  /** A lead that waits for its slices, not for the developer: in Attention on its `waiting` ask. */
  leadWaiting: boolean;
  /** The lead it is a slice of, whatever its state; null when it is not a slice. */
  lead: { id: number; project: string } | null;
  /** A lead's slices, in the order they were created, each with its state and conditions; empty for a task that is not a lead. */
  slices: Slice[];
  /** Why its approval was dismissed, while that is the last thing that happened to it; null otherwise. */
  dismissal: string | null;
  /** What the task consumed, in the core's wording (`usageText`); null when no turn is recorded. */
  usage: string | null;
  /** The part of each model, only when more than one model was used; otherwise empty. */
  usageModels: { model: string; estimate: string }[];
}

/** The usage a task's page shows, worded by the core. */
function usageShown(db: DatabaseSync, id: number): Pick<TaskDetail, "usage" | "usageModels"> {
  const total = taskUsage(db, id);
  if (total === undefined) return { usage: null, usageModels: [] };
  const models = taskUsageByModel(db, id);
  return { usage: usageText(total), usageModels: models.length > 1 ? models : [] };
}

/** A pull request registered on a task, as the task page shows it. */
export interface PullRequestSummary {
  url: string;
  /** Its number on GitHub: what `approve` and `unapprove` take as `pr`. */
  number: number;
  state: PullRequestState;
  /** The head commit the daemon last saw; null until its first check, and approval is refused until then. */
  head: string | null;
  /** The commit the developer approved, and when; null when it is not approved. */
  approvedHead: string | null;
  approvedAt: string | null;
  /**
   * Where it is in its merge queue (ADR 0009: one per repository and base branch, oldest
   * approval first): its place, 1 at the head; at the head what it waits for; and both
   * in words, as the card and `task show` say them. Null when it is not approved.
   */
  queue: { place: number; wait: MergeWait | null; words: string } | null;
}

/** The body of `POST /api/tasks/<number>/approve` and `/unapprove`: `pr`, the pull request's number, when the task has several. */
export const ApprovalRequest = z.strictObject({ pr: z.number().int().positive().optional() });
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;

/** What `approve` and `unapprove` answer: the pull request as it is now. */
export interface ApprovalResponse {
  id: number;
  project: string;
  pullRequest: PullRequestSummary;
}

/**
 * An entry of `GET /api/asks`, what waits for the developer as `sameboard ask list` shows
 * it: an ask, or a task they paused, which has no ask and so no label.
 */
export type WaitingSummary = OpenAskSummary | PausedSummary;

/** A task's doc with its Markdown body, as the task page and the attention queue give it. */
export interface TaskDocSummary {
  id: number;
  title: string;
  body: string;
  writtenBy: DocAuthor;
  updatedAt: string;
}

/** A paused task in the queue: `line` stands in place of a question. */
export interface PausedSummary {
  label: null;
  /** Its number, project and first line. */
  taskId: number;
  project: string;
  title: string;
  /** "Paused by you". */
  line: string;
  /** When it was paused. */
  createdAt: string;
  /** Its task's priority. */
  priority: Priority;
  /** Why its approval was dismissed, shown above it; null when none was, or something happened since. */
  dismissal: string | null;
  /** Its task's docs, in the order they were made: what the developer may read before resuming it. */
  docs: TaskDocSummary[];
}

/** An ask waiting for the developer. */
export interface OpenAskSummary {
  /** The name `sameboard ask show` takes, e.g. "3-1". */
  label: string;
  /** Its task's number, project and first line. */
  taskId: number;
  project: string;
  title: string;
  /** What the ask wants from the developer, fixed when asked. */
  kind: AskKind;
  /** The lead that passed it on to the developer, and its recommendation, shown above the question; null for an ask no lead passed on. */
  passedBy: { id: number; project: string } | null;
  recommendation: string | null;
  /** Sameboard passed it on, not a lead (task 499): `passedBy` is null, and `recommendation` is sameboard's reason. */
  passedBySameboard: boolean;
  /** The question, Markdown as the agent wrote it. */
  question: string;
  /** The decisions attached to it, in order; empty when it has none. */
  decisions: Decision[];
  /** The files its agent attached to it, shown under the question; empty when it has none. */
  attachments: AttachmentSummary[];
  createdAt: string;
  /** Its task's priority. */
  priority: Priority;
  /** Why the task's approval was dismissed, shown above the ask; null when none was, or something happened since. */
  dismissal: string | null;
  /** Its task's registered pull requests, as the task page gives them: what a hand-back can be approved by from the queue. */
  pullRequests: PullRequestSummary[];
  /** Its task's docs, in the order they were made: the plan or findings the ask is about, read in the queue. */
  docs: TaskDocSummary[];
}

/**
 * The body of `POST /api/tasks/<number>/messages`: a message to the task. `now` cuts
 * in on the agent at work, as `sameboard task tell --now`; with none it changes nothing. With
 * `picks` (an option number per decision of the open question, null for one left
 * to the comment; or "recommended"), `text` is the comment beside them and may be
 * left out, and `ask` is the label of the question they were made for. Either form
 * may carry `attachments`, files in base64 (m1), judged by the core.
 */
const AttachmentUpload = z.strictObject({
  /** The file's name, as picked; kept, never used to name the stored file. */
  name: z.string(),
  /** Its content, in base64. */
  data: z.string(),
});
export type AttachmentUpload = z.infer<typeof AttachmentUpload>;
export const MessageRequest = z.union([
  z.strictObject({ text: z.string(), now: z.boolean().optional(), attachments: z.array(AttachmentUpload).optional() }),
  z.strictObject({
    picks: z.union([z.array(z.number().int().nullable()), z.literal("recommended")]),
    text: z.string().optional(),
    ask: z.string().optional(),
    attachments: z.array(AttachmentUpload).optional(),
  }),
]);
export type MessageRequest = z.infer<typeof MessageRequest>;

/** The body of `POST /api/tasks/<number>/notes`: the developer's note on a human task (ADR 0018), with its files in base64 as a message's. Answered with `TaskChanged`. */
export const NoteRequest = z.strictObject({ text: z.string(), attachments: z.array(AttachmentUpload).optional() });
export type NoteRequest = z.infer<typeof NoteRequest>;

/**
 * What `POST /api/tasks/<number>/messages` answers: what the message turned out to
 * be (`answered`: the answer to the question `label`, the task back in Ready;
 * `resumed`: what resumes a paused task, back in Ready too; `kept`:
 * context for the agent's next run) and the task as it is now.
 */
export type MessageResponse = (
  | { outcome: "answered"; label: string; id: number; project: string; state: TaskState }
  | { outcome: "resumed" | "kept"; id: number; project: string; state: TaskState }
) & {
  /** The pull requests whose approval the message withdrew, by name; empty when none was approved. */
  withdrawn: string[];
};

/** What every route that changes a task answers: the task as it is now. */
export interface TaskChanged {
  id: number;
  project: string;
  state: TaskState;
}

/** The body of `POST /api/tasks/<number>/reopen`. */
export const ReopenRequest = z.object({});
export type ReopenRequest = z.infer<typeof ReopenRequest>;

/** What reopening answers: the task as it is now, and the tasks it holds again (`reopenTask`). */
export interface TaskReopened extends TaskChanged {
  heldAgain: { id: number; project: string; title: string }[];
}

/** `GET /api/tasks/<number>/reopen-preview`: the tasks reopening would hold again, read without changing anything. */
export interface ReopenPreview {
  heldAgain: { id: number; project: string; title: string }[];
}

/** One entry of `GET /api/projects/<name>/docs`: a doc of the project (its own, or one of its tasks') as the Docs screen lists it. */
export interface DocSummary {
  id: number;
  title: string;
  /** For a task doc, its task's number and first line; null for a project doc. */
  task: { id: number; title: string } | null;
  /** The folder of a project doc; null when it has none (always for a task doc). */
  folder: string | null;
  writtenBy: DocAuthor;
  /** When it was last written, as an ISO timestamp (UTC); also its version, sent back as `since` to edit it. */
  updatedAt: string;
}

/** `GET /api/docs/<number>`, and what each doc route that writes answers: one doc in full. */
export interface DocDetail {
  id: number;
  title: string;
  /** Markdown as written. */
  body: string;
  project: string;
  /** The task it belongs to; null for a project doc. */
  taskId: number | null;
  /** The folder of a project doc; null when it has none. */
  folder: string | null;
  writtenBy: DocAuthor;
  createdAt: string;
  updatedAt: string;
}

/** The body of `POST /api/projects/<name>/docs`: a new project doc. */
export const NewDocRequest = z.object({ title: z.string(), body: z.string() });
export type NewDocRequest = z.infer<typeof NewDocRequest>;

/**
 * The body of `POST /api/docs/<number>/edit`: the new title and text, and `since`,
 * the `updatedAt` the page read when it opened the doc; a doc written since is refused (409).
 */
export const EditDocRequest = z.object({ title: z.string(), body: z.string(), since: z.string() });
export type EditDocRequest = z.infer<typeof EditDocRequest>;

/** The body of `POST /api/tasks/<number>/docs`: a new doc on that task. */
export const NewTaskDocRequest = z.object({ title: z.string(), body: z.string() });
export type NewTaskDocRequest = z.infer<typeof NewTaskDocRequest>;

/** The body of `POST /api/docs/<number>/move`: the task it goes onto, or null for the project's own docs. */
export const MoveDocRequest = z.object({ task: z.number().int().positive().nullable() });
export type MoveDocRequest = z.infer<typeof MoveDocRequest>;

/** The body of `POST /api/docs/<number>/delete`: nothing to say. */
export const DeleteDocRequest = z.object({});
export type DeleteDocRequest = z.infer<typeof DeleteDocRequest>;
/**
 * The body of `POST /api/tasks`, as `sameboard task create` takes it. `dir` is an
 * absolute path (a leading `~/` is the developer's home); `project` left out is
 * the default project, `model` left out is no choice, `state` left out is Backlog.
 * `dependsOn` names the tasks it depends on, each `25` or `default#25`; `type` is required (left out, refused with the list of types).
 */
export const CreateRequest = z.object({
  title: z.string().optional(),
  description: z.string(),
  dir: z.string(),
  project: z.string().optional(),
  model: z.string().optional(),
  /** A level's name in lower case (`PRIORITIES`); left out, Medium. */
  priority: z.string().optional(),
  type: z.string().optional(),
  state: z.enum(["backlog", "ready"]).optional(),
  dependsOn: z.array(z.string()).optional(),
});
export type CreateRequest = z.infer<typeof CreateRequest>;

/** The body of `POST /api/tasks/<number>/ready`: nothing to say. */
export const ReadyRequest = z.object({});
export type ReadyRequest = z.infer<typeof ReadyRequest>;

/** The body of `POST /api/tasks/<number>/start`: nothing to say. */
export const StartRequest = z.object({});
export type StartRequest = z.infer<typeof StartRequest>;

/** The body of `POST /api/tasks/<number>/backlog`: nothing to say. */
export const BacklogRequest = z.object({});
export type BacklogRequest = z.infer<typeof BacklogRequest>;
/** A drop on the Board (ADR 0021): the lane the card is dropped on, by the Board's names (`BOARD_LANES`). */
export const DropRequest = z.object({ to: z.enum(BOARD_LANES) });
export type DropRequest = z.infer<typeof DropRequest>;
/** The body of `POST /api/tasks/<number>/link`: the address of the pull request the developer links to a human task. */
export const LinkRequest = z.strictObject({ url: z.string() });
export type LinkRequest = z.infer<typeof LinkRequest>;
/** The body of `POST /api/tasks/<number>/pause`: nothing to say. */
export const PauseRequest = z.object({});
export type PauseRequest = z.infer<typeof PauseRequest>;

/** The body of `POST /api/tasks/<number>/close`: Done, or Dropped with `drop`, as `sameboard task close [--drop]`. */
export const CloseRequest = z.object({ drop: z.boolean().optional() });
export type CloseRequest = z.infer<typeof CloseRequest>;

/** The body of `POST /api/tasks/<number>/retry`: `fresh` starts over in a new session, as `sameboard task retry --fresh`. */
export const RetryRequest = z.object({ fresh: z.boolean().optional() });
export type RetryRequest = z.infer<typeof RetryRequest>;

/** The body of `POST /api/tasks/<number>/move`: the project to move the task to, as `sameboard task move`. */
export const MoveRequest = z.object({ project: z.string() });
export type MoveRequest = z.infer<typeof MoveRequest>;

/**
 * The body of `POST /api/tasks/<number>/edit`, as `sameboard task edit`: the model to run on
 * from the next run (null for the default), the new description, its type (only until it
 * first starts), or several; left out, unchanged.
 */
export const EditTaskRequest = z
  .object({
    model: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    description: z.string().optional(),
    type: z.string().optional(),
    /** A level's name in lower case; any open state. */
    priority: z.string().optional(),
    /** The directory its agent will work in, absolute or from `~/`; only while `dirChangeable`. */
    dir: z.string().optional(),
  })
  .refine((r) => r.model !== undefined || r.title !== undefined || r.description !== undefined || r.type !== undefined || r.dir !== undefined || r.priority !== undefined);
export type EditTaskRequest = z.infer<typeof EditTaskRequest>;

/**
 * The body of `POST /api/tasks/<number>/dependencies`: the tasks to add to those it
 * depends on, each named `25` or `default#25`, and the numbers of those to remove.
 * The rest of the list stays as it is, whatever the page last read.
 */
export const DependenciesRequest = z
  .strictObject({ add: z.array(z.string()).optional(), remove: z.array(z.number().int()).optional() })
  .refine((r) => r.add !== undefined || r.remove !== undefined);
export type DependenciesRequest = z.infer<typeof DependenciesRequest>;

/** A tab's request for what to show (`POST /api/notify/next`): its id for this page load, and the notifications it showed since its last request. */
export const NotifyNextRequest = z.strictObject({
  tab: z.string().min(1).max(100),
  shown: z.array(z.number().int()).max(100),
});
export type NotifyNextRequest = z.infer<typeof NotifyNextRequest>;

/** What a tab is to show. */
export interface NotifyNextResponse {
  notifications: BrowserNotice[];
}

/**
 * `GET /api/tasks/<number>/activity[?after=<position>]`: the task's last run as display blocks,
 * read from its log by `readActivity` of `src/core/watch.ts`. `run` names the run (a new one means
 * starting the view again), `position` is given back as `after` for what follows, opaque to the page.
 * No run (`null`, no block) when the task never ran or its log holds no run start.
 */
export interface ActivityResponse {
  run: number | null;
  position: string | null;
  doing: boolean;
  blocks: Block[];
}

/** How long a request for activity with nothing new is held, while its task is Doing. */
export const ACTIVITY_HOLD_MS = 25_000;
/** How often a held request for activity looks at the log's size. */
export const ACTIVITY_POLL_MS = 300;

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
  /** The daemon's data directory, shown by `GET /api/status`. */
  home: string;
  build: string;
  /** The version line of the build installed now. Default: read from this package's files on each call (`versionString`). */
  installed?: () => string;
  startedAt: string;
  maxAgents: () => number;
  /**
   * The settings' variables of this daemon: its environment's and `--max-agents` when given
   * (the daemon's `variables`). Default: the environment's alone (`settingVariables`).
   */
  variables?: () => Record<string, string>;
  /** Whether the daemon keeps the Mac awake right now. */
  awake: () => AwakeState;
  /** Whether a bot's token is kept (`telegramTokenKept`), for the phone's state on `GET /api/status`. Default: none is. */
  phoneTokenKept?: () => boolean;
  /** Sends a test notification through the notifier a real event uses and says what happened (`POST /api/notify/test`). Default: nothing can be sent. */
  testNotification?: () => Promise<TestResult>;
  /** The open tabs that can show notifications, told by `POST /api/notify/next`. Default: a set of its own, which nothing offers to. */
  browserNotices?: BrowserNotices;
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
  /** The page's key (`ensurePageKey`): what every request to `/api` but the event stream must carry. */
  key: string;
  /** Told when a pull request is newly linked to a human task (`POST /api/tasks/<n>/link`): the daemon checks it at once. */
  onLinked?: () => void;
  /** The activity route's numbers, shortened by tests. Default: `ACTIVITY_HOLD_MS`, `ACTIVITY_POLL_MS`, `ACTIVITY_MAX_BLOCKS`. */
  activity?: {
    holdMs?: number;
    pollMs?: number;
    maxBlocks?: number;
    /** Told how many requests for activity are held, at each change: how a test sees one end. */
    onHeld?: (count: number) => void;
  };
}

export interface PageListener {
  port: number;
  /** The page's address, e.g. "http://127.0.0.1:4747". */
  url: string;
  close(): Promise<void>;
}

// From src/daemon or dist/daemon alike, two levels up is the package.
const DEFAULT_WEB_ROOT = fileURLToPath(new URL("../../dist/web", import.meta.url));

/**
 * The content security policy: scripts, images, styles and requests from the page's own address only, never framed.
 * Images also from `blob:` addresses, which only the page itself can make: an attachment fetched with the key and shown from memory (decision 3).
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; " +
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

/** What a request without the page's key is told; the page shows it. */
export const NO_KEY = "This browser does not have the page's key. Run sameboard status and open the address it prints.";

const digest = (text: string) => createHash("sha256").update(text).digest();
/** Whether `given` is the key, in a time that does not depend on where they differ. */
const sameKey = (given: string | undefined, key: string): boolean => given !== undefined && timingSafeEqual(digest(given), digest(key));

/** What the key guards: everything under `/api`, but the event stream, which says only "changed" and the build, and which a browser's EventSource cannot send a header to. */
const guarded = (path: string): boolean => (path === "/api" || path.startsWith("/api/")) && path !== "/api/events";

/**
 * The largest body the messages route reads: five PDFs at their limit in base64
 * (decision 5, m1), and room for the text and the JSON around them.
 */
export const MESSAGE_BODY_LIMIT = MAX_ATTACHMENTS * Math.ceil(MAX_PDF_BYTES / 3) * 4 + 1_000_000;

/** What a message over that body limit is told. */
export const TOO_LARGE = "The message is too large to be sent, with its attachments. Nothing was sent.";

const refuse = (status: 401 | 403 | 415, error: string): Response =>
  Response.json({ error } satisfies ErrorResponse, { status });

/**
 * The checks every request goes through, before any route. `port` is read per
 * request: with port 0 it is known only once the listener is up. The first ones are
 * about other web sites, through the developer's browser; the last one, the key, is
 * about other programs of this machine.
 */
function protection(port: () => number, key: string): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header("Host");
    const response = (() => {
      // DNS rebinding: a hostile name pointed at 127.0.0.1 carries its own Host.
      if (host !== `127.0.0.1:${port()}` && host !== `localhost:${port()}`) {
        return refuse(403, "This address is not served here.");
      }
      // Another program of this machine (a confined agent's command reaches 127.0.0.1) writes any
      // header a browser would: only the key, which it cannot read, says the request is the developer's.
      const keyed = () => (guarded(c.req.path) && !sameKey(c.req.header(PAGE_KEY_HEADER), key) ? refuse(401, NO_KEY) : undefined);
      if (c.req.method === "GET") return keyed();
      // Cross-site requests: a browser says where a request comes from.
      const site = c.req.header("Sec-Fetch-Site");
      const origin = c.req.header("Origin");
      if (site !== undefined ? site !== "same-origin" : origin !== `http://${host}`) {
        return refuse(403, "Cross-site requests are refused.");
      }
      if (!/^application\/json\s*(;|$)/i.test(c.req.header("Content-Type") ?? "")) {
        return refuse(415, "The body must be JSON (Content-Type: application/json).");
      }
      return keyed();
    })();
    if (response !== undefined) c.res = response;
    else await next();
    c.res.headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    c.res.headers.set("X-Frame-Options", "DENY");
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  };
}

/**
 * The status a refusal by the core answers with; its message goes along as it is.
 * 404: the thing named does not exist. 409: it exists but is not in a state that
 * allows this (an agent at work, already closed). 400: the request itself is wrong.
 */
function refusalStatus(err: unknown): 400 | 404 | 409 | undefined {
  if (
    err instanceof UnknownCustomTypeError ||
    err instanceof UnknownTaskError ||
    err instanceof UnknownDocError ||
    err instanceof UnknownProjectError
  ) {
    return 404;
  }
  if (
    err instanceof TaskIsClosedError ||
    err instanceof HumanTaskTellError ||
    err instanceof LeadAnsweringSlicesError ||
    err instanceof NotHumanNoteError ||
    err instanceof ApprovalRefusedError ||
    err instanceof AskNotWaitingError ||
    err instanceof TaskDoingError ||
    err instanceof NoAgentWorkingError ||
    err instanceof TaskAlreadyClosedError ||
    err instanceof DocChangedError ||
    err instanceof DocTitleTakenError ||
    err instanceof DocOtherProjectError ||
    err instanceof HandBackDocMoveError ||
    err instanceof TaskNotInBacklogError ||
    err instanceof TaskNotFailedError ||
    err instanceof TaskNotClosedError ||
    err instanceof TypeGoneError ||
    err instanceof TaskAlreadyInProjectError ||
    err instanceof ProjectArchivedError ||
    err instanceof ProjectExistsError ||
    err instanceof DefaultProjectError ||
    err instanceof ProjectAlreadyArchivedError ||
    err instanceof ProjectNotArchivedError ||
    err instanceof ProjectHasOpenTasksError ||
    err instanceof ProjectHasTasksError ||
    err instanceof ProjectHasDocsError ||
    err instanceof DependencyCircleError ||
    err instanceof TaskTypeFixedError ||
    err instanceof CustomTypeInUseError ||
    err instanceof TaskDirFixedError ||
    err instanceof NotHumanTaskError ||
    err instanceof TaskNotReadyError ||
    err instanceof TaskNotBackloggableError ||
    err instanceof DropRefusedError ||
    err instanceof TaskHeldError ||
    err instanceof HumanTaskNoAgentError ||
    err instanceof DeveloperWorkingError ||
    err instanceof TaskClosedError
  ) {
    return 409;
  }
  if (
    err instanceof EmptyMessageError ||
    err instanceof CustomTypeError ||
    err instanceof AttachmentError ||
    err instanceof PicksError ||
    err instanceof EmptyDescriptionError ||
    err instanceof EmptyModelError ||
    err instanceof WorkingDirectoryError ||
    err instanceof RelativeDirectoryError ||
    err instanceof PullRequestUrlError ||
    err instanceof DocTitleError ||
    err instanceof DocBodyError ||
    err instanceof TaskDocFolderError ||
    err instanceof ProjectNameError ||
    err instanceof SelfDependencyError ||
    err instanceof UnknownTaskTypeError ||
    err instanceof TaskTypeRequiredError ||
    err instanceof TypeNeedsRepositoryError ||
    err instanceof TaskTitleError ||
    err instanceof UnknownPriorityError ||
    err instanceof UnknownSettingError ||
    err instanceof SettingLevelError ||
    err instanceof SettingValueError ||
    err instanceof ConfirmationNeededError ||
    err instanceof EntryPresentError ||
    err instanceof EntryAbsentError ||
    err instanceof RepositoryNameError ||
    err instanceof TaskNameError ||
    err instanceof HumanTaskModelError ||
    err instanceof HumanTaskHasModelError
  ) {
    return 400;
  }
  return undefined;
}

const docDetail = (d: Doc): DocDetail => ({
  id: d.id,
  title: d.title,
  body: d.body,
  project: d.project,
  taskId: d.taskId,
  folder: d.folder,
  writtenBy: d.writtenBy,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});

const projectDetail = ({ name, isDefault, openTasks, archivedAt }: Project): ProjectDetail => ({
  name,
  isDefault,
  openTasks,
  archivedAt,
});

/** A file's size, 0 when it is missing. */
const statSize = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/** A number in an address (a task's or a doc's); undefined when the text is not one. */
const taskNumber = (text: string): number | undefined => (/^[1-9]\d{0,14}$/.test(text) ? Number(text) : undefined);

/** A dependency typed in the page that names no task, or names one by another project than its own. */
class TaskNameError extends Error {}

/** The task named by `25` or `default#25`, as typed in the page; numbers are global, so a project is only checked. */
function namedTask(db: DatabaseSync, typed: string): number {
  const [, project, digits] = /^(?:([^#]+)#)?(\d+)$/.exec(typed.trim()) ?? [];
  const id = digits === undefined ? undefined : taskNumber(digits);
  if (id === undefined) {
    throw new TaskNameError(`${typed.trim() || "The dependency"}: name a task by its number or as project#number, as in 25 or default#25.`);
  }
  const task = getTask(db, id);
  if (project !== undefined && project !== task.project) {
    throw new TaskNameError(`Task ${id} is ${task.project}#${id}, not ${project}#${id}.`);
  }
  return id;
}

/** A directory typed in the page as an absolute path: `~` and `~/…` are the developer's home. Undefined when it is relative. */
/** A directory typed on the page that is neither absolute nor from `~/`. */
class RelativeDirectoryError extends Error {
  constructor(dir: string) {
    super(`${dir.trim() || "The directory"}: give the directory as an absolute path, starting with / or ~/.`);
    this.name = "RelativeDirectoryError";
  }
}

function absoluteDir(text: string): string | undefined {
  const typed = text.trim();
  const expanded = typed === "~" ? homedir() : typed.startsWith("~/") ? join(homedir(), typed.slice(2)) : typed;
  return isAbsolute(expanded) ? expanded : undefined;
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
  app.use(protection(options.port, options.key));

  // The same lines as `sameboard phone status` (src/phone-command.ts): only whether a token is kept reaches the page, never the token.
  const phoneState = (): StatusResponse["phone"] => {
    const row = phonePairing(db);
    const tokenKept = (options.phoneTokenKept ?? (() => false))();
    const asksOn = settingValue(db, "phone.asks", { level: "user" }).value !== false;
    return { lines: phoneStatusLines(row, tokenKept, new Date(), asksOn), warning: tokenKept && phoneWarns(row) };
  };

  app.get("/api/status", (c) =>
    c.json({
      home: options.home,
      build: options.build,
      installed: (options.installed ?? versionString)(),
      startedAt: options.startedAt,
      maxAgents: options.maxAgents(),
      counts: countOpenTasks(db),
      awake: options.awake(),
      phone: phoneState(),
    } satisfies StatusResponse),
  );

  // The hold a Ready task waits for, unless a dependency holds it: that says its own line.
  // A limit's, or a level 2 or 3 of a window's thresholds, holds every task; a threshold's only tasks never started.
  const limitHoldOf = (t: { id: number; state: string; sessionId: string | null }): string | null => {
    if (t.state !== "ready" || heldBy(db, t.id).length > 0) return null;
    const hold = activeHold(db);
    if (hold !== undefined) return holdText(hold, holdShare(db, hold));
    const threshold = t.sessionId === null ? thresholdHold(db) : undefined;
    return threshold === undefined ? null : thresholdLine(threshold, holdShare(db, threshold));
  };
  app.get("/api/usage", (c) => c.json(claudeUsage(db) satisfies UsageResponse));
  app.get("/api/usage/totals", (c) => c.json(usageSummary(db) satisfies UsageTotalsResponse));

  const holdShown = (): HoldResponse => {
    const hold = shownHold(db);
    if (hold === undefined) return null;
    const text = holdText(hold, holdShare(db, hold));
    return { key: hold.key, kind: hold.kind, name: hold.name, since: hold.since, until: hold.until, text };
  };
  app.get("/api/hold", (c) => c.json(holdShown() satisfies HoldResponse));
  // The developer lifts the hold (m7 of the Brief of cost-tracking#119): the daemon's next poll starts tasks again.
  app.post("/api/hold/lift", (c) => {
    liftHold(db);
    return c.json(holdShown() satisfies HoldResponse);
  });

  /** A task's attachments by entry, each with whether its file is there. */
  const attachmentsOf = (taskId: number) =>
    new Map(
      [...listAttachments(db, taskId)].map(([entry, list]) => [
        entry,
        list.map((a) => ({ ...a, missing: !existsSync(attachmentPath(db, a.id)) })),
      ]),
    );

  const variables = options.variables ?? (() => settingVariables(process.env));
  /** The model a task runs on and where it comes from, as `task show` says it. */
  const modelShown = (t: Parameters<typeof settingValue>[2] extends infer P ? (P extends { task: infer T } ? T : never) : never) => {
    const m = settingValue(db, "model", { task: t }, variables());
    const own = m.origin.kind === "task" || m.origin.kind === "default";
    return { modelUsed: m.value as string | null, modelFrom: own ? null : originText(m.origin, "model") };
  };

  // The settings of a level, as `sameboard config list` shows them: the user's, or with `repo` or `project` that one's.
  app.get("/api/settings", (c) => {
    const level = { repo: c.req.query("repo"), project: c.req.query("project") };
    if (!oneLevel(level)) return c.json({ error: ONE_LEVEL.message } satisfies ErrorResponse, 400);
    const place = settingPlace(level);
    try {
      return c.json(listSettings(db, place, variables()).map(({ option, setting }) => settingRow(db, option, setting, place)) satisfies SettingRow[]);
    } catch (err) {
      return refused(err);
    }
  });

  // The repositories sameboard has seen, for the Settings screen's level picker.
  app.get("/api/repositories", (c) => c.json(listRepositories(db) satisfies string[]));

  // The types a task can have, in the order they are offered.
  app.get("/api/types", (c) =>
    c.json(listTypes(db).map((t) => ({ name: t.name, icon: t.icon, handsBack: t.handsBack, summary: t.summary, custom: t.custom, developer: isHuman(t.name) })) satisfies TaskTypeSummary[]),
  );

  // The developer's own types (ADR 0016), written by the page as `sameboard type …` does: the core's rules and refusals, nothing else.
  // Under the page's key like every route; no agent tool reaches them.
  const typeDefinition = (name: string): TypeDefinition => {
    const type = customType(db, name);
    if (type === undefined) throw new UnknownCustomTypeError(name);
    return {
      name: type.name,
      icon: type.icon,
      summary: type.summary,
      handsBack: type.handsBack,
      docTitle: type.docTitle,
      opening: type.opening,
      phases: type.phases,
      instructions: previewInstructions(name, type)!,
    };
  };
  app.get("/api/types/:name", (c) => {
    try {
      return c.json(typeDefinition(c.req.param("name")));
    } catch (err) {
      return refused(err);
    }
  });
  app.post("/api/types", async (c) => {
    const parsed = NewTypeRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    try {
      const { name, ...input } = parsed.data;
      addCustomType(db, name, input);
      return c.json(typeDefinition(name), 201);
    } catch (err) {
      return refused(err);
    }
  });
  app.patch("/api/types/:name", async (c) => {
    const parsed = ChangeTypeRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    try {
      editCustomType(db, c.req.param("name"), parsed.data);
      return c.json(typeDefinition(c.req.param("name")));
    } catch (err) {
      return refused(err);
    }
  });
  app.delete("/api/types/:name", (c) => {
    try {
      removeCustomType(db, c.req.param("name"));
      return c.json({ removed: c.req.param("name") });
    } catch (err) {
      return refused(err);
    }
  });

  // Active projects, in the order they were created; `?all=1` adds the archived ones, each with when it was archived.
  app.get("/api/projects", (c) =>
    c.req.query("all") === "1"
      ? c.json(listProjects(db, { all: true }).map(projectDetail) satisfies ProjectDetail[])
      : c.json(
          listProjects(db).map(({ name, isDefault, openTasks }) => ({ name, isDefault, openTasks })) satisfies ProjectSummary[],
        ),
  );

  // The board's tasks, oldest first: `?project=<name>` for one project, else every
  // active project's; `?closed=1` adds Done and Dropped.
  app.get("/api/tasks", (c) => {
    const project = c.req.query("project");
    const closed = c.req.query("closed") === "1";
    db.exec("BEGIN");
    try {
      const held = listHeld(db);
      const seen = triageSeenCounts(db);
      const approved = tasksWaitingToMerge(db);
      const withLead = tasksWithLead(db);
      const leading = leadsWaiting(db);
      const leads = leadsOfSlices(db);
      const counts = sliceCounts(db);
      const queued = nearestByTask(mergeQueuePlaces(db));
      const waited = waitedForBy(db);
      return c.json(
        listTasks(db, { project, closed }).map((t) => ({
          id: t.id,
          project: t.project,
          state: t.state,
          title: taskName(t),
          folder: t.dir === null ? null : basename(t.dir),
          model: t.model,
          // A human task has no agent: no model it runs on, no level it runs at (criterion 5 of slice D).
          ...(isHuman(t.type) ? { modelUsed: null, modelFrom: null } : modelShown(t)),
          type: t.type,
          developer: isHuman(t.type),
          waitedForBy: waited.get(t.id) ?? [],
          priority: t.priority,
          stateSince: t.stateSince,
          triage: t.triage,
          filedBy: filedBy(db, t),
          seen: seen.get(t.id) ?? 0,
          heldBy: held.get(t.id) ?? [],
          dirChangeable: dirChangeable(t),
          approved: approved.has(t.id),
          withLead: withLead.get(t.id) ?? null,
          leadWaiting: leading.has(t.id),
          dropLanes: dropLanes(dropFacts(db, t, { approved, withLead, leading, waited })),
          lead: leads.get(t.id) ?? null,
          slicesDone: counts.get(t.id) ?? null,
          mergeQueue: queued.has(t.id) ? queuePlaceWords(queued.get(t.id)!) : null,
          mergePlace: queued.get(t.id)?.place ?? null,
          permissions: taskPermissions(db, t, variables()).level,
        })) satisfies TaskCard[],
      );
    } catch (err) {
      if (err instanceof UnknownProjectError) return c.json({ error: err.message } satisfies ErrorResponse, 404);
      throw err;
    } finally {
      db.exec("COMMIT");
    }
  });

  // One task in full. Read in one transaction, so the parts agree with each other.
  app.get("/api/tasks/:id", (c) => {
    const text = c.req.param("id");
    const noSuchTask = () => c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    const id = taskNumber(text);
    if (id === undefined) return noSuchTask();
    db.exec("BEGIN");
    try {
      const t = getTask(db, id);
      const situation = taskSituation(db, t);
      const places = mergeQueuePlaces(db);
      return c.json({
        id: t.id,
        project: t.project,
        state: t.state,
        stateSince: t.stateSince,
        type: t.type,
        developer: isHuman(t.type),
        priority: t.priority,
        triage: t.triage,
        filedBy: filedBy(db, t),
        seen: triageSeenCount(db, id),
        dependsOn: listDependencies(db, id),
        neededBy: listDependents(db, id),
        heldBy: heldBy(db, id),
        createdAt: t.createdAt,
        title: taskName(t),
        givenTitle: t.title,
        description: t.description,
        dir: t.dir,
        dirChangeable: dirChangeable(t),
        worktree: t.worktree,
        branch: t.branch,
        model: t.model,
        ...modelShown(t),
        permissions: taskPermissions(db, t, variables()).level,
        rules: isHuman(t.type) ? [] : taskRules(db, t).map((r) => ({ rule: r.entry, from: originText(r.origin) })),
        failureReason: t.state === "failed" ? t.failureReason : null,
        limitHold: limitHoldOf(t),
        situation,
        conversation: conversationOf(listConversation(db, id), t.state, situation, attachmentsOf(id)),
        docs: taskDocs(db, id),
        pullRequests: listPullRequests(db, id).map((pr) => pullRequestSummary(pr, places)),
        approved: waitsToMerge(db, id),
        withLead: waitsForLead(db, id) ?? null,
        leadWaiting: leadWaits(db, id),
        lead: leadOf(db, id) ?? null,
        slices: listSlices(db, id),
        dismissal: dismissalReason(db, id),
        ...usageShown(db, id),
      } satisfies TaskDetail);
    } catch (err) {
      if (err instanceof UnknownTaskError) return noSuchTask();
      throw err;
    } finally {
      db.exec("COMMIT");
    }
  });

  // The directories a project's tasks were created with, most recently used first: what the new task form suggests.
  app.get("/api/dirs", (c) => {
    const project = c.req.query("project");
    if (project === undefined) return c.json({ error: "Name the project: /api/dirs?project=<name>." } satisfies ErrorResponse, 400);
    try {
      return c.json(listTaskDirs(db, project) satisfies string[]);
    } catch (err) {
      if (err instanceof UnknownProjectError) return c.json({ error: err.message } satisfies ErrorResponse, 404);
      throw err;
    }
  });

  // The attention queue: every open ask whose task waits in Attention and every paused
  // task, by their task's priority, highest first, then oldest first (`compareWaiting`), across projects, less the tasks that wait to merge (the core's rule). Read in one transaction, so a task resumed and
  // asking again meanwhile is there once.
  app.get("/api/asks", (c) => {
    let waiting: WaitingSummary[];
    db.exec("BEGIN");
    try {
      const places = mergeQueuePlaces(db);
      const asks = listOpenAsks(db).map((a): OpenAskSummary => ({
        label: askLabel(a),
        taskId: a.taskId,
        project: a.taskProject,
        title: a.taskName,
        kind: a.kind,
        passedBy: a.passedBy,
        recommendation: a.recommendation,
        passedBySameboard: a.passedBySameboard,
        question: a.question,
        decisions: a.decisions,
        attachments: (attachmentsOf(a.taskId).get(a.id) ?? []).map(({ id, name, kind, size, missing }) => ({ id, name, kind, size, missing })),
        createdAt: a.createdAt,
        priority: a.priority,
        dismissal: a.dismissal,
        pullRequests: listPullRequests(db, a.taskId).map((pr) => pullRequestSummary(pr, places)),
        docs: taskDocs(db, a.taskId),
      }));
      const paused = listPaused(db).map((p): PausedSummary => ({
        label: null,
        taskId: p.taskId,
        project: p.taskProject,
        title: p.taskName,
        line: p.line,
        createdAt: p.createdAt,
        priority: p.priority,
        dismissal: p.dismissal,
        docs: taskDocs(db, p.taskId),
      }));
      waiting = [...asks, ...paused].sort(compareWaiting);
    } finally {
      db.exec("COMMIT");
    }
    return c.json(waiting);
  });

  const refused = (err: unknown): Response => {
    const status = refusalStatus(err);
    if (status === undefined) throw err;
    return Response.json({ error: (err as Error).message } satisfies ErrorResponse, { status });
  };
  const badBody = () => Response.json({ error: "The body is not what this address takes." } satisfies ErrorResponse, { status: 400 });
  /** The request's body as JSON; undefined when it is not JSON at all, which no schema accepts. */
  const body = (c: { req: { json(): Promise<unknown> } }) => c.req.json().catch(() => undefined);

  // Set and reset a setting at a level, as `sameboard config set` and `unset` do.
  const settingAnswer = (key: string, place: SettingPlace) =>
    Response.json(settingRow(db, settingOption(key), settingValue(db, key, place, variables()), place) satisfies SettingRow);
  app.post("/api/settings", async (c) => {
    const parsed = SetSettingRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const place = settingPlace(parsed.data);
    try {
      setSetting(db, parsed.data.key, parsed.data.value, place, { confirmed: parsed.data.confirmed === true });
      return settingAnswer(parsed.data.key, place);
    } catch (err) {
      return refused(err);
    }
  });
  // A test notification, sent by this daemon so that it tests what really sends.
  app.post("/api/notify/test", async (c) =>
    c.json(
      (await (options.testNotification?.() ?? Promise.resolve({ sent: false, tab: false, message: "This daemon cannot send notifications." }))) satisfies TestResult,
    ),
  );
  // A tab that can show notifications holds this request open: it says what it showed, and is
  // answered with what to show next. Keyed like every route: only the page can stand for a tab.
  const notices = options.browserNotices ?? new BrowserNotices();
  app.post("/api/notify/next", async (c) => {
    const parsed = NotifyNextRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const notifications = await notices.next(parsed.data.tab, parsed.data.shown, c.req.raw.signal);
    return c.json({ notifications } satisfies NotifyNextResponse);
  });
  app.post("/api/settings/reset", async (c) => {
    const parsed = ResetSettingRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const place = settingPlace(parsed.data);
    try {
      unsetSetting(db, parsed.data.key, place, parsed.data.entry);
      return settingAnswer(parsed.data.key, place);
    } catch (err) {
      return refused(err);
    }
  });

  // Tell a task something, as `sameboard task tell` does: the answer to its open
  // question (the daemon resumes its agent), else context: handed to its agent when its current action ends (with `now`, at once), or kept for its next run.
  app.post("/api/tasks/:number/messages", bodyLimit({ maxSize: MESSAGE_BODY_LIMIT, onError: (c) => c.json({ error: TOO_LARGE } satisfies ErrorResponse, 413) }), async (c) => {
    const parsed = MessageRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const text = c.req.param("number");
    const number = taskNumber(text);
    if (number === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    try {
      const said = parsed.data;
      const told = tellTask(
        db,
        number,
        "picks" in said ? { picks: said.picks, comment: said.text, ask: said.ask } : said.text,
        {
          now: !("picks" in said) && said.now === true,
          ...(said.attachments !== undefined && {
            attachments: said.attachments.map(({ name, data }) => ({ name, content: Buffer.from(data, "base64") })),
          }),
        },
      );
      const { id, project, state } = told.task;
      return c.json(
        (told.outcome === "answered"
          ? { outcome: "answered", label: told.label, id, project, state, withdrawn: told.withdrawn }
          : { outcome: told.outcome, id, project, state, withdrawn: told.withdrawn }) satisfies MessageResponse,
      );
    } catch (err) {
      return refused(err);
    }
  });

  // The developer's note on a human task, as `sameboard task note` writes it: kept in its conversation, changing nothing else.
  app.post("/api/tasks/:number/notes", bodyLimit({ maxSize: MESSAGE_BODY_LIMIT, onError: (c) => c.json({ error: TOO_LARGE } satisfies ErrorResponse, 413) }), async (c) => {
    const parsed = NoteRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const text = c.req.param("number");
    const number = taskNumber(text);
    if (number === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    try {
      const { attachments } = parsed.data;
      const { task } = noteTask(db, number, parsed.data.text, {
        ...(attachments !== undefined && { attachments: attachments.map(({ name, data }) => ({ name, content: Buffer.from(data, "base64") })) }),
      });
      return c.json({ id: task.id, project: task.project, state: task.state } satisfies TaskChanged);
    } catch (err) {
      return refused(err);
    }
  });

  // An attachment's content, under the key like every /api route (decision 3): the page
  // fetches it and shows it from memory. Served with its stored kind, never sniffed.
  app.get("/api/attachments/:id", (c) => {
    const text = c.req.param("id");
    const id = taskNumber(text);
    const attachment = id === undefined ? undefined : getAttachment(db, id);
    if (attachment === undefined) return c.json({ error: `No such attachment: ${text}` } satisfies ErrorResponse, 404);
    let content: Buffer;
    try {
      content = readFileSync(attachmentPath(db, attachment.id));
    } catch {
      return c.json({ error: `The file of ${attachment.name} is missing.` } satisfies ErrorResponse, 404);
    }
    return c.body(new Uint8Array(content), 200, {
      "Content-Type": attachment.kind,
      "Content-Length": String(content.length),
      "Cache-Control": "private, no-store",
    });
  });

  // Approve a task's open pull request at the head last seen, and withdraw that
  // approval, as `sameboard task approve` and `unapprove` do.
  for (const [action, change] of [
    ["approve", approvePullRequest],
    ["unapprove", withdrawApproval],
  ] as const) {
    app.post(`/api/tasks/:number/${action}`, async (c) => {
      const parsed = ApprovalRequest.safeParse(await body(c));
      if (!parsed.success) return badBody();
      const text = c.req.param("number");
      const number = taskNumber(text);
      if (number === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
      try {
        const { task, pullRequest } = change(db, number, parsed.data.pr);
        return c.json({ id: task.id, project: task.project, pullRequest: pullRequestSummary(pullRequest, mergeQueuePlaces(db)) } satisfies ApprovalResponse);
      } catch (err) {
        return refused(err);
      }
    });
  }

  const changed = (task: { id: number; project: string; state: TaskState }) =>
    Response.json({ id: task.id, project: task.project, state: task.state } satisfies TaskChanged);

  // Create a task, as `sameboard task create` does: Backlog unless the body says Ready.
  app.post("/api/tasks", async (c) => {
    const parsed = CreateRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const { title, description, dir, project, model, type, priority, state = "backlog", dependsOn = [] } = parsed.data;
    const absolute = absoluteDir(dir);
    if (absolute === undefined) {
      return c.json({ error: `${dir.trim() || "The directory"}: give the directory as an absolute path, starting with / or ~/.` } satisfies ErrorResponse, 400);
    }
    try {
      return changed(createTask(db, description, absolute, type, model, state, project, dependsOn.map((d) => namedTask(db, d)), title, priority as Priority | undefined));
    } catch (err) {
      return refused(err);
    }
  });

  /**
   * A route that changes one task: its body checked by `schema`, then `change`
   * called with the task's number and the body, the core's refusals answered as such.
   */
  const taskAction = <S extends z.ZodType>(
    action: string,
    schema: S,
    change: (id: number, request: z.infer<S>) => { id: number; project: string; state: TaskState },
  ) =>
    app.post(`/api/tasks/:id/${action}`, async (c) => {
      const parsed = schema.safeParse(await body(c));
      if (!parsed.success) return badBody();
      const text = c.req.param("id");
      const id = taskNumber(text);
      if (id === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
      try {
        return changed(change(id, parsed.data));
      } catch (err) {
        return refused(err);
      }
    });

  // Bring a Done or Dropped task back, as `sameboard task reopen` does, saying which tasks it holds again.
  app.post("/api/tasks/:id/reopen", async (c) => {
    if (!ReopenRequest.safeParse(await body(c)).success) return badBody();
    const text = c.req.param("id");
    const id = taskNumber(text);
    if (id === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    try {
      const { task, heldAgain } = reopenTask(db, id);
      const refs = heldAgain.map((r) => ({ id: r.id, project: r.project, title: r.title }));
      return c.json({ id: task.id, project: task.project, state: task.state, heldAgain: refs } satisfies TaskReopened);
    } catch (err) {
      return refused(err);
    }
  });
  // What reopening would hold again, for the page's confirm.
  app.get("/api/tasks/:id/reopen-preview", (c) => {
    const text = c.req.param("id");
    const id = taskNumber(text);
    if (id === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    try {
      const heldAgain = reopenPreview(db, id).map((r) => ({ id: r.id, project: r.project, title: r.title }));
      return c.json({ heldAgain } satisfies ReopenPreview);
    } catch (err) {
      return refused(err);
    }
  });

  // A task's last run as blocks, from a position: answered at once when there is more, or when the
  // task is not Doing; else held until its log gives more, a new run starts, the task leaves Doing,
  // the hold's time is up (no block, the same position) or the client goes away.
  const holdMs = options.activity?.holdMs ?? ACTIVITY_HOLD_MS;
  const pollMs = options.activity?.pollMs ?? ACTIVITY_POLL_MS;
  const maxBlocks = options.activity?.maxBlocks ?? ACTIVITY_MAX_BLOCKS;
  let held = 0;
  const holding = (change: number) => options.activity?.onHeld?.((held += change));
  app.get("/api/tasks/:id/activity", async (c) => {
    const text = c.req.param("id");
    const noSuchTask = () => c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    const id = taskNumber(text);
    if (id === undefined) return noSuchTask();
    const afterText = c.req.query("after");
    const after = afterText === undefined ? undefined : parseActivityPosition(afterText);
    if (afterText !== undefined && after === undefined) return c.json({ error: "after is not a position this route gave." } satisfies ErrorResponse, 400);
    const doing = (): boolean | undefined => {
      try {
        return getTask(db, id).state === "doing";
      } catch (err) {
        if (err instanceof UnknownTaskError) return undefined;
        throw err;
      }
    };
    let isDoing = doing();
    if (isDoing === undefined) return noSuchTask();
    const logPath = join(options.home, "logs", `task-${id}.log`);
    const nothingNew = (r: ActivityReading) => after !== undefined && r.run === after.run && r.blocks.length === 0;
    let reading = readActivity(logPath, after, maxBlocks);
    if (isDoing && nothingNew(reading)) {
      const signal = c.req.raw.signal;
      const deadline = Date.now() + holdMs;
      holding(1);
      try {
        while (!signal.aborted && Date.now() < deadline) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, Math.min(pollMs, Math.max(0, deadline - Date.now())));
            function done() {
              clearTimeout(timer);
              signal.removeEventListener("abort", done);
              resolve();
            }
            signal.addEventListener("abort", done);
          });
          // The client went away, or the listener is closing: nothing more is read, the store included.
          if (signal.aborted) break;
          if (statSize(logPath) !== reading.size) {
            reading = readActivity(logPath, after, maxBlocks);
            if (!nothingNew(reading)) break;
          }
          isDoing = doing();
          if (isDoing !== true) break;
        }
      } finally {
        holding(-1);
      }
    }
    return c.json({
      run: reading.run,
      position: reading.position === null ? null : activityPositionText(reading.position),
      doing: isDoing === true,
      blocks: reading.blocks,
    } satisfies ActivityResponse);
  });

  // Release a Backlog task, as `sameboard task ready` does.
  taskAction("ready", ReadyRequest, (id) => readyTask(db, id));
  // Start a human task, Ready or in the Backlog, as `sameboard task start` does: the developer's own task goes to Doing.
  taskAction("start", StartRequest, (id) => startTask(db, id));
  // Put a task back to the Backlog, as `sameboard task backlog` does: a Ready task never started, or a human task in Doing.
  taskAction("backlog", BacklogRequest, (id) => backlogTask(db, id));
  // A drop on the Board (ADR 0021): the matrix's move for the task and the lane, or its refusal (`dropTask`).
  taskAction("drop", DropRequest, (id, { to }) => dropTask(db, id, to));
  // Link a pull request of the developer's to a human task, as `sameboard task link` does.
  taskAction("link", LinkRequest, (id, { url }) => {
    const linked = linkPullRequest(db, id, url);
    if (linked.added) options.onLinked?.();
    return linked.task;
  });
  // Pause a working task, as `sameboard task pause` does: the daemon stops its agent on its next poll.
  taskAction("pause", PauseRequest, (id) => requestPause(db, id));
  // Close a task as Done, or Dropped with `drop`, as `sameboard task close [--drop]` does.
  taskAction("close", CloseRequest, (id, { drop }) => closeTask(db, id, drop === true ? "dropped" : "done"));
  // Put a Failed task back to work, as `sameboard task retry [--fresh]` does.
  taskAction("retry", RetryRequest, (id, { fresh }) => retryTask(db, id, { fresh: fresh === true }));
  // Move a task to another active project, as `sameboard task move` does.
  taskAction("move", MoveRequest, (id, { project }) => moveTask(db, id, project).task);
  // Change an open task's model, title, description or type, as `sameboard task edit` does.
  taskAction("edit", EditTaskRequest, (id, { model, title, description, type, dir, priority }) => {
    const absolute = dir === undefined ? undefined : absoluteDir(dir);
    if (dir !== undefined && absolute === undefined) throw new RelativeDirectoryError(dir);
    return editTask(db, id, { model, title, description, type, priority: priority as Priority | undefined, ...(absolute === undefined ? {} : { dir: absolute }) }).task;
  });
  // Add to and remove from the tasks an open task depends on: the list as it is now, so one set meanwhile elsewhere stays.
  taskAction("dependencies", DependenciesRequest, (id, { add = [], remove = [] }) => {
    const kept = listDependencies(db, id)
      .map((d) => d.id)
      .filter((d) => !remove.includes(d));
    return editTask(db, id, { dependsOn: [...kept, ...add.map((d) => namedTask(db, d))] }).task;
  });

  // Add an empty project, as `sameboard project add` does.
  app.post("/api/projects", async (c) => {
    const parsed = NewProjectRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    try {
      return c.json(projectDetail(addProject(db, parsed.data.name)) satisfies ProjectDetail);
    } catch (err) {
      return refused(err);
    }
  });

  /** A route that changes one project, named in the address: its body checked by `schema`, the core's refusals answered as such. */
  const projectAction = <S extends z.ZodType, R>(action: string, schema: S, change: (name: string, request: z.infer<S>) => R) =>
    app.post(`/api/projects/:name/${action}`, async (c) => {
      const parsed = schema.safeParse(await body(c));
      if (!parsed.success) return badBody();
      try {
        return Response.json(change(c.req.param("name"), parsed.data));
      } catch (err) {
        return refused(err);
      }
    });

  // Give a project a new name, as `sameboard project rename` does.
  projectAction("rename", RenameProjectRequest, (name, request): ProjectDetail => projectDetail(renameProject(db, name, request.name)));
  // Hide a project with no open task, as `sameboard project archive` does.
  projectAction("archive", ProjectActionRequest, (name): ProjectDetail => projectDetail(archiveProject(db, name)));
  // Make an archived project active again, as `sameboard project restore` does.
  projectAction("restore", ProjectActionRequest, (name): ProjectDetail => projectDetail(restoreProject(db, name)));
  // Delete a project that has no task and no doc, as `sameboard project remove` does.
  projectAction("remove", ProjectActionRequest, (name): ProjectRemoved => {
    removeProject(db, name);
    return { name };
  });

  // A project's docs, its own and its tasks', most recently written first, each task doc with its task.
  // Read in one transaction, so a task named by a doc is there to be read.
  app.get("/api/projects/:name/docs", (c) => {
    db.exec("BEGIN");
    try {
      const titles = new Map<number, string>();
      const taskOf = (id: number) => {
        if (!titles.has(id)) titles.set(id, taskName(getTask(db, id)));
        return { id, title: titles.get(id)! };
      };
      const docs = listDocs(db, { project: c.req.param("name") })
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : b.id - a.id))
        .map(({ id, title, taskId, folder, writtenBy, updatedAt }) => ({
          id,
          title,
          task: taskId === null ? null : taskOf(taskId),
          folder,
          writtenBy,
          updatedAt,
        }));
      return c.json(docs satisfies DocSummary[]);
    } catch (err) {
      return refused(err);
    } finally {
      db.exec("COMMIT");
    }
  });

  // One doc, a project's or a task's.
  app.get("/api/docs/:id", (c) => {
    const text = c.req.param("id");
    const id = taskNumber(text);
    try {
      if (id === undefined) throw new UnknownDocError(text);
      return c.json(docDetail(getDoc(db, id)) satisfies DocDetail);
    } catch (err) {
      return refused(err);
    }
  });

  // Add a project doc, as `sameboard doc add --project <name>` does.
  app.post("/api/projects/:name/docs", async (c) => {
    const parsed = NewDocRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    try {
      const doc = addDoc(db, { project: c.req.param("name") }, parsed.data.title, parsed.data.body);
      return c.json(docDetail(doc) satisfies DocDetail);
    } catch (err) {
      return refused(err);
    }
  });

  // Add a doc to a task, as `sameboard doc add --task <number>` does, in any state of the task.
  app.post("/api/tasks/:id/docs", async (c) => {
    const parsed = NewTaskDocRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const text = c.req.param("id");
    const id = taskNumber(text);
    if (id === undefined) return c.json({ error: `No such task: ${text}` } satisfies ErrorResponse, 404);
    try {
      const doc = addDoc(db, { task: id }, parsed.data.title, parsed.data.body);
      return c.json(docDetail(doc) satisfies DocDetail);
    } catch (err) {
      return refused(err);
    }
  });

  // Move a doc onto a task of its project, or back among the project's own docs, as `sameboard doc edit --task / --no-task` does.
  app.post("/api/docs/:id/move", async (c) => {
    const parsed = MoveDocRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const text = c.req.param("id");
    const id = taskNumber(text);
    try {
      if (id === undefined) throw new UnknownDocError(text);
      return c.json(docDetail(editDoc(db, id, { task: parsed.data.task })) satisfies DocDetail);
    } catch (err) {
      return refused(err);
    }
  });

  // Change a doc's title and text, as `sameboard doc edit` does, unless it was written since the page opened it.
  app.post("/api/docs/:id/edit", async (c) => {
    const parsed = EditDocRequest.safeParse(await body(c));
    if (!parsed.success) return badBody();
    const text = c.req.param("id");
    const id = taskNumber(text);
    try {
      if (id === undefined) throw new UnknownDocError(text);
      return c.json(docDetail(editDoc(db, id, parsed.data)) satisfies DocDetail);
    } catch (err) {
      return refused(err);
    }
  });

  // Delete a doc for good, as `sameboard doc remove` does.
  app.post("/api/docs/:id/delete", async (c) => {
    if (!DeleteDocRequest.safeParse(await body(c)).success) return badBody();
    const text = c.req.param("id");
    const id = taskNumber(text);
    try {
      if (id === undefined) throw new UnknownDocError(text);
      return c.json(docDetail(removeDoc(db, id)) satisfies DocDetail);
    } catch (err) {
      return refused(err);
    }
  });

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
