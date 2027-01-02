import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { delimiter, join, relative, resolve as resolvePath, sep } from "node:path";
import { homedir, tmpdir } from "node:os";
import { claudeConfigPath, namedServers, packageRunner, runnerRefusal, writableReference, type ServerDefinition } from "../core/claude-servers.js";
import {
  AGENT_HOME_MARKER,
  claimNextReadyTask,
  countOpenTasks,
  leadsToWake,
  leadsToSideWake,
  sideWakeLead,
  endSideRun,
  endAnsweredSideRun,
  recordClaudeUsage,
  recordTurnUsage,
  activeHold,
  holdTask,
  holdShare,
  markHoldTold,
  recordHold,
  recordLevelHolds,
  stopHold,
  recordThresholdHolds,
  waitingOverThreshold,
  type Hold,
  recordConversationSize,
  leadRenewal,
  recordRenewal,
  recordRenewalFailure,
  wakeLead,
  waitsForLead,
  closeTask,
  TaskAlreadyClosedError,
  TaskDoingError,
  openPullRequestsOfOpenTasks,
  recordPullRequestStatus,
  dismissApproval,
  mergeQueues,
  getTask,
  listPullRequests,
  recordMerged,
  recordMergeRefusal,
  recordMergeWait,
  type MergeWait,
  askResolution,
  carryApproval,
  checksTimeLimitMinutes,
  ciNudgeLimit,
  reviewCommentsOn,
  conflictsSentBack,
  sendBackForConflict,
  startChecksWait,
  openAskFor,
  pullRequestName,
  shortHash,
  tasksClosableByMerge,
  clearBranch,
  clearWorktree,
  askLabel,
  closedTasksWithWorktree,
  countTasksToResume,
  failTask,
  recordAutomaticRetry,
  recordNetworkRetry,
  interruptDoingTasks,
  interruptTask,
  pauseRequested,
  pauseTask,
  isDirectory,
  markDelivered,
  markHandedOver,
  undeliveredContext,
  nudgeForFailedChecks,
  recordReviewComments,
  sendReviewComments,
  stopReadingReviewComments,
  openDatabase,
  renewSession,
  recordRepository,
  recordWorktree,
  repositoryFromRemote,
  sameboardHome,
  type ClaimedTask,
  type PullRequest,
  type KeptMessage,
  attachmentPath,
  attachmentsOfEntries,
  listConversation,
  type Attachment,
  listAttachments,
  type Task,
  settingValue,
  mergeMethod,
  taskMcpServers,
  taskRules,
  addedPermissions,
  type ListEntry,
  settingVariables,
  recordPermissions,
  type PermissionLevel,
  type KeepAwakeMode,
} from "../core/index.js";
import { env } from "../core/env.js";
import { isHuman } from "../core/task-types.js";
import { phonePairing } from "../core/phone.js";
import { queueAskForPhone } from "../core/phone-asks.js";
import { startTelegram, telegramTokenKept, telegramTokenPath, type TelegramLoop, type TelegramLoopOptions } from "./telegram.js";
import { type DaemonInfo, ensurePageKey, pageKeyPath, isAlive, pagePortFrom, removeDaemonInfo, writeDaemonInfo } from "./control.js";
import type { PageListener } from "./page.js";
import { isDaemonProcess, processInfo } from "../core/processes.js";
import { removeEntry, writeEntry } from "./registry.js";
import {
  addDetachedWorktree,
  addWorktree,
  addWorktreeOnBranch,
  branchExists,
  baseRef,
  branchBaseRef,
  deleteBranch,
  isClean,
  hasCommit,
  originUrl,
  removeWorktree,
  deleteNewBranch,
  pruneWorktrees,
  repositoryOf,
  resolutionDifference,
  resolutionShape,
  type ResolutionDifference,
} from "./git.js";
import { startToolEndpoint, type ToolEndpoint } from "./endpoint.js";
import { GhError, MergeRefusedError, ghToken, mergePullRequest, pullRequestStatus, reviewThreads } from "./github.js";
import { NODE_PROXY_VARIABLES, cacheVariables, confinedSettings, readMachine, settingsText } from "./confinement.js";
import { CHANNEL_ARGS, RESUME_ARGS, openChannel, type Channel, type LimitReached, type MessageContent, type Picture, type TurnResult } from "./channel.js";
import { agentInstructions, hasPlanStep } from "./instructions.js";
import { withRules } from "./instructions/rules.js";
import { customType, typeRules } from "../core/custom-types.js";
import { CONFINED_LINE, attachedPdfLine, lostPdfsLine, unreadableAttachmentLine, baseBranchLine, setupFailed, mcpServerMissing, mcpServerRunner, mcpServerWritable, subdirectoryLine, NO_ASK_PROMPT, NETWORK_RETRY_PROMPT, RETRY_PROMPT, HELD_PARAGRAPH, HELD_RESUME_PROMPT, STOPPED_PARAGRAPH, STOPPED_RESUME_PROMPT, heldLine, holdText, levelNotification, stoppedLine, holdNotification, holdTime, phoneNotification, thresholdNotification, noAskHeldLine, firstPrompt, ciFailureAnswer, contextMessage, leadAnswerPrompt, leadWakeAnswer, conversationLimitLine, isAutomaticAnswer, isFreshWake, isSideWake, sideWakeMessage, sideWakeLine, sideRetryPrompt, sideAnsweredParagraph, freshWakePrompt, freshSessionLine, RENEWAL_INSTRUCTIONS, renewedParagraph, renewedLine, renewalFailedLine, outsideConflictReason, humanConflictReason, pauseMessage, planApprovalLine, resolutionAnswer, conflictAnswer, resumePrompt, reviewCommentsAnswer, urgentMessage, askNotification } from "./messages.js";
import { createKeepAwake } from "./awake.js";
import { runSetup } from "./setup.js";
import type { NotifyKind } from "./notify.js";
import { BrowserNotices } from "./browser-notices.js";
import { askNotice, createNotifier, notifySettings, plainNotification, sendTest, taskNotification } from "./notify.js";

/** Where an agent runs: its directory, and whether that is a worktree, on which branch. */
interface Place {
  cwd: string;
  worktree: boolean;
  branch: string | null;
}

export interface DaemonOptions {
  /** Milliseconds between polls. Default 2000. */
  pollMs?: number;
  /** Milliseconds between checks of the registered pull requests. Default 60000. */
  pullRequestCheckMs?: number;
  /** How long a worktree's set-up command may run (`worktree.setup`); default 10 minutes. */
  setupTimeLimitMs?: number;
  /** How long no new comment must appear on a pull request before its new comments are sent (`REVIEW_QUIET_MS`); tests shorten it. */
  reviewQuietMs?: number;
  /** Where event lines go. Default: standard output. */
  print?: (line: string) => void;
  /** The version line to print when starting, e.g. "sameboard 0.1.0 (0d2c00e)". Default "sameboard". */
  version?: string;
  /** How many agents may run at the same time. Default 10. */
  /** The limit given with `--max-agents`: it wins over the variable and the stored `agents.max`. Absent: those say. */
  maxAgents?: number;
  /** The web page's port on 127.0.0.1; 0 takes any free port. Default: SAMEBOARD_PORT, else 4747. */
  pagePort?: number;
  /** Milliseconds an agent has to exit once its turn is over and its input closed, before it is stopped. Default 10000. */
  exitGraceMs?: number;
  /** Milliseconds an interrupt (an urgent message, a pause) has to end the agent's turn, before the agent is stopped; for an urgent message it is then resumed. Default 5000. */
  interruptMs?: number;
  /** How many times in a row an agent that ended its turn without asking is resumed before its task fails. Default 2. */
  noAskRetries?: number;
  /** How many times in a row a run that ended on a network error is started again before its task fails. Default 3. */
  transientRetries?: number;
  /** For tests only: the wait before each of those tries, in milliseconds (the last is used for any later). Default 30 s, 2 min, 5 min. */
  transientWaitsMs?: number[];
  /** For tests only, never set by a command: shorter waits of the phone's loops (`watchMs`, `retryMs`, `pollTimeoutS`, `sendGapMs`). */
  telegram?: Partial<Pick<TelegramLoopOptions, "watchMs" | "retryMs" | "pollTimeoutS" | "sendGapMs">>;
  /** For tests only, never set by a command: replaces the settings string of a confined run, to show that a bad one is not launched. */
  confinedSettingsText?: (built: string) => string;
}

/** What Claude Code says on standard error when its sandbox cannot start (doc 158, section 10). */
const SANDBOX_UNAVAILABLE = "sandbox required but unavailable";

/** Why a confined task failed when Claude Code's sandbox could not start (ADR 0013, m9). */
export const SANDBOX_UNAVAILABLE_REASON =
  "confinement could not start: Claude Code says its sandbox is unavailable (its message is in the task's log); on Linux, install bubblewrap and socat, or choose full permissions with sameboard config set permissions full";

export interface Daemon {
  /** The port of the agent tool endpoint on 127.0.0.1. */
  port: number;
  /** The web page's address, or undefined when it could not be served. */
  pageUrl?: string;
  /** Stop polling, kill every running agent (its task goes back to Ready unless it asked), remove daemon.json and daemon.pid. */
  stop(): Promise<void>;
}

export type StartResult = { daemon: Daemon } | { alreadyRunning: number };

const KILL_GRACE_MS = 5000;

/** How long no new comment must have appeared on a pull request before its new comments are sent to its task's agent (decision 4 of main#248's Brief; m1: a constant). */
export const REVIEW_QUIET_MS = 2 * 60_000;

// Write daemon.pid; return the pid of a live daemon instead if there is one.
function claimPidFile(path: string): number | undefined {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
      return undefined;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const pid = Number.parseInt(readFileSync(path, "utf8"), 10);
    // The file's time is when its daemon wrote it: a pid given away since is a younger process.
    if (Number.isInteger(pid) && pid > 0 && isAlive(pid) && isDaemonProcess(pid, statSync(path).mtimeMs)) return pid;
    rmSync(path, { force: true }); // stale: the process is gone, or the pid is another's now
  }
  throw new Error(`Could not take ${path}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The command line of a live process, or undefined if there is none or it cannot be seen.
function commandLine(pid: number): string | undefined {
  try {
    return processInfo(pid)?.command;
  } catch {
    return undefined;
  }
}

// Wait up to `ms` for a process to be gone.
async function gone(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (isAlive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(50);
  }
  return true;
}

// Stop each agent recorded in runs/task-<id>.pid that is still running: the last
// daemon died without stopping it, and its task is about to be resumed, which must
// not put a second agent on the same session. A process is stopped only if its
// command line names the recorded session, so a reused pid is left alone.
// Returns a line for each agent stopped, or that could not be.
async function stopLeftoverAgents(runs: string): Promise<string[]> {
  const told: string[] = [];
  for (const name of readdirSync(runs)) {
    if (/^task-\d+\.home$/.test(name)) {
      rmSync(join(runs, name), { recursive: true, force: true });
      continue;
    }
    const match = /^task-(\d+)\.pid$/.exec(name);
    if (match === null) continue;
    const file = join(runs, name);
    const [pidText, session] = readFileSync(file, "utf8").split("\n");
    const pid = Number.parseInt(pidText ?? "", 10);
    if (Number.isInteger(pid) && pid > 0 && session && isAlive(pid)) {
      const command = commandLine(pid);
      if (command?.includes(session)) {
        try {
          process.kill(pid, "SIGTERM");
          if (!(await gone(pid, KILL_GRACE_MS))) {
            process.kill(pid, "SIGKILL");
            await gone(pid, KILL_GRACE_MS);
          }
        } catch {
          // Gone between the check and the signal.
        }
        told.push(
          isAlive(pid)
            ? `Task ${match[1]}: could not stop its leftover agent (pid ${pid})`
            : `Task ${match[1]}: stopped its leftover agent (pid ${pid})`,
        );
      }
    }
    rmSync(file, { force: true });
  }
  return told;
}

// The reason of a run that ended by itself, in order, with nothing asked.
const NO_ASK = "exited without asking";
/** How many times in a row a run that ends on a network error is started again (task 435), and the waits before each. */
export const TRANSIENT_RETRIES = 3;
export const TRANSIENT_WAITS_MS = [30_000, 120_000, 300_000];

/** How many times in a row such a run is resumed by the daemon itself before the task fails. */
export const NO_ASK_RETRIES = 2;

// Why a run that ended without an open question failed. With a result line the
// turn ended by itself: Claude Code's own account when the result is an error (a
// model it rejects, for one), else its exit code if that says something, and
// however the process then went (the daemon may have stopped it) does not matter.
// Without one the process died mid-turn.
function describeEnd(
  result: TurnResult | undefined,
  stopped: boolean,
  code: number | null,
  signal: NodeJS.Signals | null,
): string {
  if (result !== undefined) {
    if (result.error !== undefined) return result.error;
    // Stopped by the daemon after its turn: its exit code says only that.
    return !stopped && code !== null && code !== 0 ? `exit code ${code}` : NO_ASK;
  }
  if (code === 0) return NO_ASK;
  if (code !== null) return `exit code ${code}`;
  return `killed by ${signal}`;
}

export async function startDaemon(options: DaemonOptions = {}): Promise<StartResult> {
  const pollMs = options.pollMs ?? 2000;
  const print = options.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const say = (message: string) => print(`${new Date().toISOString()}  ${message}`);
  const pagePort = options.pagePort ?? pagePortFrom();

  // Rewrites daemon.json (set below) when what the Mac is kept awake for, or the limit, changes.
  let publish = () => {};

  const home = sameboardHome();
  mkdirSync(join(home, "logs"), { recursive: true });
  mkdirSync(join(home, "runs"), { recursive: true });
  const pidFile = join(home, "daemon.pid");
  const other = claimPidFile(pidFile);
  if (other !== undefined) return { alreadyRunning: other };

  let db: ReturnType<typeof openDatabase>;
  try {
    db = openDatabase();
  } catch (err) {
    rmSync(pidFile, { force: true });
    throw err;
  }
  // The settings' variables of this daemon: the environment's, and `--max-agents` when given.
  const variables = () => ({
    ...settingVariables(process.env),
    ...(options.maxAgents !== undefined ? { "--max-agents": String(options.maxAgents) } : {}),
  });
  // The notification's text; a failure to read the attachments must not stop the ask being recorded or its lead woken.
  const askText = (ask: { id: number; question: string }): string => {
    try {
      return askNotification(ask.question, attachmentsOfEntries(db, [ask.id]).get(ask.id));
    } catch (err) {
      say(`Notifications: could not read the attachments of an ask — ${(err as Error).message}`);
      return ask.question;
    }
  };
  // The open tabs of the page that can show notifications: in memory only, told by the page's keyed requests.
  const browserNotices = new BrowserNotices();
  // The phone's loops start further down; an ask recorded before then waits in the outbox.
  let telegram: TelegramLoop | undefined;
  const notify = createNotifier(say, () => notifySettings(db, variables()), {
    browser: browserNotices,
    phone: {
      queue: (askId) => {
        if (queueAskForPhone(db, askId, phonePairing(db)?.chatId, variables())) telegram?.kick();
      },
    },
  });
  // Both read from the store when used, so a change acts with no restart.
  const readLimit = () => settingValue(db, "agents.max", { level: "user" }, variables()).value as number;
  let maxAgents = readLimit();
  const keepAwake = createKeepAwake(
    say,
    () => publish(),
    () => {
      const s = settingValue(db, "keep-awake", { level: "user" }, variables());
      return { mode: s.value as KeepAwakeMode, offBy: s.origin.kind === "variable" ? `${s.origin.name}=off` : "keep-awake is off" };
    },
  );

  let endpoint: ToolEndpoint;
  try {
    // Said when the ask is recorded, not when the run ends: the developer may
    // answer before the agent exits, and the ask is no longer open by then.
    endpoint = await startToolEndpoint(db, {
      onAsk: (ask) => {
        const agent = agents.get(ask.taskId);
        if (agent !== undefined) agent.asked = true;
        // A lead's `waiting` ask and an ask that is with its task's lead are not for the
        // developer: nothing is notified (the second is when its lead passes it on).
        if (ask.kind === "waiting") {
          say(`Task ${ask.taskId}: waiting for its slices (ask ${askLabel(ask)})`);
          return;
        }
        const lead = waitsForLead(db, ask.taskId);
        if (lead !== undefined) {
          say(`Task ${ask.taskId}: waiting for its lead, task ${lead.id} (ask ${askLabel(ask)})`);
          return;
        }
        say(`Task ${ask.taskId}: waiting for the developer (ask ${askLabel(ask)})`);
        // The cast holds because a `waiting` ask returned above.
        notify(askNotice(getTask(db, ask.taskId), ask.kind as NotifyKind, askText(ask), false, page?.url, ask.id));
      },
      onAnswered: ({ lead, task, label }) => say(`Task ${task}: answered by its lead, task ${lead} (ask ${label})`),
      onPassed: (ask) => {
        say(`Task ${ask.taskId}: passed on to the developer by its lead (ask ${askLabel(ask)})`);
        // A lead passes on only a slice's own ask, never a `waiting` one: the cast holds.
        notify(askNotice(getTask(db, ask.taskId), ask.kind as NotifyKind, askText(ask), true, page?.url, ask.id));
      },
      onPullRequest: (pr) => {
        say(`Task ${pr.taskId}: pull request registered (${pr.url})`);
        checkNow();
      },
    });
  } catch (err) {
    db.close();
    rmSync(pidFile, { force: true });
    throw err;
  }
  // Leftover agents first: a task is made Ready only once nothing runs on its session.
  const leftovers = await stopLeftoverAgents(join(home, "runs"));
  interruptDoingTasks(db);
  // Found in Doing just now, or put back to Ready when the last daemon stopped.
  const toResume = countTasksToResume(db);
  const left = toResume > 0 ? `, ${toResume} task(s) will resume` : "";
  const version = options.version ?? "sameboard";
  const startedAt = new Date().toISOString();
  // Without the page the daemon still runs agents: it says why the page is missing.
  let page: PageListener | undefined;
  let pageError: string | undefined;
  try {
    // Loaded here, not at the top: importing @hono/node-server's serve-static makes
    // standard input non-blocking, which breaks the CLI's `--file -` in every other command.
    const { startPageListener } = await import("./page.js");
    page = await startPageListener(db, { port: pagePort, home, key: ensurePageKey(home), build: version, startedAt, maxAgents: () => maxAgents, variables, onLinked: () => checkNow(), watch: openDatabase(), awake: () => keepAwake.state(), phoneTokenKept: () => telegramTokenKept(home), browserNotices, testNotification: () => sendTest(notifySettings(db, variables()), plainNotification({ event: "test", title: "sameboard — test notification", message: "This is a test: your notifications work.", pageUrl: page?.url, screen: "/settings" }), { browser: browserNotices }) });
  } catch (err) {
    pageError = (err as Error).message;
  }
  // The phone (ADR 0017): polls Telegram while a bot's token is kept, and makes no call while none is.
  const telegramWatch = openDatabase();
  telegram = startTelegram({
    db,
    watch: telegramWatch,
    home,
    say,
    onPhoneState: (state) => notify(plainNotification({ event: "phone", ...phoneNotification(state), pageUrl: page?.url })),
    ...options.telegram,
  });
  // The running agents, by task id. `busyDir` is the directory a task without a
  // worktree works in: no other such task may run there until this one ends.
  // `tell` hands a context message to the agent over its channel; `told` holds the
  // ids of those written in this run, echoed or not, so none is written twice.
  // `cutIn` hands over several at once, in order, stopping the agent's action first.
  // `asked`: its turn is ending, so nothing more is cut short for it.
  // `pause` stops its action with nothing to carry on with, ending the run; from then
  // on nothing more is told to it.
  interface Agent {
    child: ChildProcess;
    finished: Promise<void>;
    busyDir?: string;
    told: Set<number>;
    asked: boolean;
    /** The windows its run reported rejected: until it ends, they are left to the limit's hold its end records. */
    rejected: Set<string>;
    tell(message: KeptMessage): void;
    cutIn(messages: readonly KeptMessage[]): void;
    pause(): void;
    /** Stops its action for the `stop` level of a window's thresholds: the run ends, its task back to Ready on its session, resumed after the hold (task 345). */
    stopForHold(): void;
  }
  const agents = new Map<number, Agent>();

  // Its entry in the user's list of daemons (`sameboard status --all`), rewritten when the
  // number of agents changes. Without it the daemon works all the same.
  let processStartedAt: string | undefined;
  let unlisted = false; // told once
  const announce = () => {
    try {
      processStartedAt ??= processInfo(process.pid)?.startedAt;
      if (processStartedAt === undefined) throw new Error("the table of processes does not show this process");
      writeEntry({
        pid: process.pid,
        processStartedAt,
        store: resolvePath(home),
        version,
        startedAt,
        pageUrl: page?.url,
        pageError,
        agents: agents.size,
      });
    } catch (err) {
      if (unlisted) return;
      unlisted = true;
      say(`Not listed by sameboard status --all: ${(err as Error).message}`);
    }
  };

  // Listed before the info file is written: `sameboard start` returns once that file is
  // there, and `sameboard status --all` run next must find this daemon.
  announce();

  // Written once the daemon is up, so `sameboard start` can wait for it.
  const info = (): DaemonInfo => ({
    pid: process.pid,
    version,
    startedAt,
    port: endpoint.port,
    maxAgents,
    pageUrl: page?.url,
    pageError,
    awake: keepAwake.state(),
    variables: variables(),
  });
  publish = () => {
    try {
      writeDaemonInfo(info(), home);
    } catch {
      // The next change writes it again.
    }
  };
  try {
    writeDaemonInfo(info(), home);
  } catch (err) {
    removeEntry(process.pid);
    await page?.close();
    await endpoint.close();
    db.close();
    rmSync(pidFile, { force: true });
    throw err;
  }
  say(`${version} started (tool endpoint on port ${endpoint.port}, up to ${maxAgents} agent${maxAgents === 1 ? "" : "s"}${left})`);
  say(page !== undefined ? `Page: ${page.url}` : `Page not available: ${pageError}`);
  for (const line of leftovers) say(line);

  let stopping = false;
  const interruptMs = options.interruptMs ?? 5000;
  const exitGraceMs = options.exitGraceMs ?? 10_000;
  const noAskRetries = options.noAskRetries ?? NO_ASK_RETRIES;
  // How many times in a row each task's agent was resumed for having ended its turn
  // without asking. Forgotten once a run of the task ends any other way (an ask, a
  // failure, a pause, an interruption), and with the daemon.
  const resumedWithoutAsk = new Map<number, number>();
  // The same for runs that ended on a network error, and the timer of each task waiting to be started again.
  const transientRetries = options.transientRetries ?? TRANSIENT_RETRIES;
  const transientWaits = options.transientWaitsMs ?? TRANSIENT_WAITS_MS;
  const retriedOnNetwork = new Map<number, number>();
  // A task waiting keeps its place among the agents (`agents.max`) and its directory, as its agent
  // did, so that its retry never runs one agent too many nor shares a directory.
  const waitingToRetry = new Map<number, { timer: NodeJS.Timeout; busyDir?: string }>();

  // Closed tasks whose worktree was left because it had changes, told once per run.
  const keptWorktrees = new Set<number>();

  const fail = (id: number, reason: string, options?: { forgetSession?: boolean }) => {
    if (!failTask(db, id, reason, options)) return;
    say(`Task ${id}: failed — ${reason}`);
    notify(taskNotification(getTask(db, id), { event: "failure", lead: "Failed", text: reason, pageUrl: page?.url }));
  };
  // Pause a task whose agent is gone, if the developer asked for it. Not a failure, and
  // not notified: the developer did it.
  const pause = (id: number, options?: { forgetSession?: boolean }): boolean => {
    if (!pauseTask(db, id, options)) return false;
    say(`Task ${id}: paused by the developer`);
    return true;
  };
  // Start a Doing task's run again after `ms`, unless it is no longer Doing then or the daemon stops.
  // A pause asked for meanwhile is done at the next poll (`settleWaitingRetries`). A hold that acts
  // when the wait ends holds the retry as it holds every start: the task goes back to Ready with the
  // hold's line, and resumes when the hold lifts. Task 435.
  const startAgainLater = (id: number, ms: number, busyDir: string | undefined, forgetSession: boolean, start: () => void) => {
    const timer = setTimeout(() => {
      waitingToRetry.delete(id);
      if (stopping || getTask(db, id).state !== "doing") return;
      if (pauseRequested(db, id)) {
        retriedOnNetwork.delete(id);
        pause(id);
        return;
      }
      const by = stopHold(db) ?? activeHold(db);
      if (by !== undefined) {
        retriedOnNetwork.delete(id);
        const line = by.kind === "stop" ? stoppedLine(by, holdShare(db, by)) : holdText(by, holdShare(db, by));
        if (holdTask(db, id, line, { forgetSession })) say(`Task ${id}: its retry after a network error is held, resumes after the hold`);
        announce();
        return;
      }
      try {
        start();
      } catch (err) {
        retriedOnNetwork.delete(id);
        fail(id, `could not start: ${(err as Error).message}`);
      }
    }, ms);
    waitingToRetry.set(id, { timer, ...(busyDir === undefined ? {} : { busyDir }) });
  };
  // A task waiting to be started again that is paused, or is no longer Doing, is dealt with at
  // once: its timer is cleared, and a pause asked for is done.
  const settleWaitingRetries = () => {
    for (const [id, waiting] of waitingToRetry) {
      const gone = getTask(db, id).state !== "doing";
      if (!gone && !pauseRequested(db, id)) continue;
      clearTimeout(waiting.timer);
      waitingToRetry.delete(id);
      retriedOnNetwork.delete(id);
      if (!gone) pause(id);
      announce();
    }
  };
  const interrupt = (id: number, options?: { forgetSession?: boolean }) => {
    if (pause(id, options)) return;
    if (interruptTask(db, id, options)) say(`Task ${id}: interrupted, will resume`);
  };
  // Hold every start on the limit a run of task `id` ended on (decision 5 of the Brief of
  // cost-tracking#119): one hold per limit, told once, when it begins (the event `hold`).
  const holdOnLimit = (id: number, reached: LimitReached): Hold => {
    const { hold, created } = recordHold(db, reached);
    if (created) {
      say(`Task ${id}: ended on the ${hold.name} limit; no task starts until ${hold.until}`);
      markHoldTold(db, hold.id);
      notify(plainNotification({ event: "hold", ...holdNotification(hold), pageUrl: page?.url, screen: "/status" }));
    } else {
      say(`Task ${id}: ended on the ${hold.name} limit, already held until ${hold.until}`);
    }
    return hold;
  };

  // Where the agent of a task whose directory exists runs: in the task's worktree
  // when its directory is in a git repository, created on the first run that finds
  // none recorded, else in the directory itself. Also whether it is a worktree, and the
  // worktree's branch: none for a type that works with no branch (`detached`).
  // A task whose type works on a branch fails when its directory is in no repository.
  // A new worktree whose repository has a set-up command (`worktree.setup`) is not
  // recorded yet: it comes back with `setup`, to be run (`setUp`) before it is recorded.
  // Undefined when the task failed.
  async function workingDirectory(task: ClaimedTask, dir: string): Promise<{ place: Place; setup?: Setup } | undefined> {
    const repo = await repositoryOf(dir);
    let worktree = task.worktree;
    let branch = task.branch;
    let setup: Setup | undefined;
    if (worktree === null) {
      // Built in or the developer's (ADR 0016): a custom pull request type on a branch, a doc type with none.
      const type = typeRules(db, task.type);
      if (repo === undefined) {
        if (type?.worktree !== "branch") return { place: { cwd: dir, worktree: false, branch: null } };
        fail(task.id, `a ${type.name} task needs a git repository: ${dir} is not in one`);
        return undefined;
      }
      if (!(await hasCommit(repo.root))) {
        fail(
          task.id,
          `the repository has no commit yet: make a first commit in ${repo.root} (git commit --allow-empty -m init) and retry the task`,
        );
        return undefined;
      }
      worktree = join(home, "worktrees", `task-${task.id}`);
      branch = type?.worktree === "detached" ? null : (task.branch ?? `sameboard/task-${task.id}`);
      // A reopened task's own branch, still recorded because its delete failed after the
      // close, carries its work: the worktree is added on it, and it is never deleted here.
      let kept = false;
      try {
        mkdirSync(join(home, "worktrees"), { recursive: true });
        kept = branch !== null && task.branch === branch && (await branchExists(repo.root, branch));
        // Left by a daemon that ended during its set-up: never recorded, so no agent used it.
        if (isDirectory(worktree)) await discardWorktree(repo.root, worktree, kept ? null : branch);
        if (kept) await addWorktreeOnBranch(repo.root, worktree, branch!);
        else {
          const base = await startingPoint(task, repo.root);
          if (branch === null) await addDetachedWorktree(repo.root, worktree, base);
          else await addWorktree(repo.root, worktree, branch, base);
        }
      } catch (err) {
        fail(task.id, `could not create worktree: ${(err as Error).message}`);
        return undefined;
      }
      const command = task.repository === null ? null : (settingValue(db, "worktree.setup", { task }).value as string | null);
      if (command !== null) setup = { command, root: repo.root, worktree, branch, newBranch: !kept };
      else recordWorktree(db, task.id, worktree, branch);
    } else if (!isDirectory(worktree)) {
      fail(task.id, `worktree not found: ${worktree}`);
      return undefined;
    }
    say(`Task ${task.id}: worktree ${worktree} ${branch === null ? "with no branch" : `on ${branch}`}`);
    // A task created in a subdirectory of the repository starts in the same one.
    const cwd = join(worktree, repo?.prefix ?? "");
    if (!isDirectory(cwd)) {
      if (setup !== undefined) await discardWorktree(setup.root, setup.worktree, setup.newBranch ? setup.branch : null).catch(() => undefined);
      fail(task.id, `working directory not found: ${cwd}`);
      return undefined;
    }
    return { place: { cwd, worktree: true, branch }, setup };
  }

  // A new worktree's set-up command still to run, and where.
  interface Setup {
    command: string;
    /** The checkout's top directory. */
    root: string;
    worktree: string;
    branch: string | null;
    /** Whether sameboard made the branch for this worktree; false for a reopened task's kept branch, never deleted. */
    newBranch: boolean;
  }

  // A worktree sameboard has just made and no agent has used, removed with its new branch.
  async function discardWorktree(root: string, worktree: string, branch: string | null): Promise<void> {
    try {
      await removeWorktree(worktree, { force: true });
    } catch {
      // Not a worktree git knows: only the directory is left.
      rmSync(worktree, { recursive: true, force: true });
      await pruneWorktrees(root).catch(() => undefined);
    }
    if (branch !== null) await deleteNewBranch(root, branch).catch(() => undefined);
  }

  // The set-ups running, by task id, each counted as an agent: `stop` aborts them and
  // waits for what follows each.
  const settingUp = new Map<number, { abort: AbortController; done: Promise<void> }>();

  // Run a new worktree's set-up command, then record the worktree. True when it
  // succeeded. On a failure the worktree goes with its branch and the task fails,
  // forgetting its session (no agent ran): its retry makes a new worktree and runs the
  // command again, as a first start. Stopped with the daemon, it is interrupted the same
  // way, and the next start runs it again.
  async function setUp(task: ClaimedTask, setup: Setup, signal: AbortSignal): Promise<boolean> {
    say(`Task ${task.id}: running the set-up command of ${task.repository}`);
    const result = await runSetup(setup.command, {
      cwd: setup.worktree,
      checkout: setup.root,
      logPath: join(home, "logs", `task-${task.id}.log`),
      timeLimitMs: options.setupTimeLimitMs,
      signal,
    });
    if (result.ok) {
      recordWorktree(db, task.id, setup.worktree, setup.branch);
      say(`Task ${task.id}: set-up command succeeded`);
      return true;
    }
    await discardWorktree(setup.root, setup.worktree, setup.newBranch ? setup.branch : null);
    if (result.stopped) interrupt(task.id, { forgetSession: true });
    else fail(task.id, setupFailed(setup.command, result), { forgetSession: true });
    return false;
  }

  // Where a new worktree starts: origin's branch that the task's repository names
  // (`worktree.base`), else the remote's default branch (`baseRef`). Throws, naming the
  // setting, when that branch cannot be had.
  async function startingPoint(task: ClaimedTask, root: string): Promise<string> {
    const named = settingValue(db, "worktree.base", { task }).value as string | null;
    if (named === null) return baseRef(root);
    try {
      const { ref, fetchFailed } = await branchBaseRef(root, named);
      if (fetchFailed !== undefined) say(`Task ${task.id}: fetch failed (${fetchFailed}), starting from the checkout's origin/${named}`);
      return ref;
    } catch (err) {
      throw new Error(`worktree.base of ${task.repository} is ${named}, but ${(err as Error).message}: set an existing branch, or unset it`);
    }
  }

  // A pull request seen merged for the first time, by sameboard's queue or outside it.
  function notifyMerged(pr: PullRequest): void {
    notify(taskNotification(getTask(db, pr.taskId), { event: "merged", lead: "Merged", text: pullRequestName(pr.url), pageUrl: page?.url }));
  }

  // "All quiet": no agent runs and none can start, after one has run, once each time. Judged
  // on two polls in a row, so the gap between one agent ending and the next starting is no quiet.
  let agentRan = false;
  let quietSeen = false;
  function checkQuiet(nothingToClaim: boolean): void {
    const quiet = !stopping && nothingToClaim && agents.size + settingUp.size + waitingToRetry.size === 0;
    if (!quiet) {
      quietSeen = false;
      return;
    }
    if (!agentRan) return;
    if (!quietSeen) {
      quietSeen = true;
      return;
    }
    quietSeen = false;
    agentRan = false;
    const waiting = countOpenTasks(db).find((c) => c.state === "attention")?.count ?? 0;
    notify(
      plainNotification({
        event: "quiet",
        title: "sameboard — all quiet",
        message: `${waiting} task${waiting === 1 ? "" : "s"} wait${waiting === 1 ? "s" : ""} for you`,
        pageUrl: page?.url,
        screen: "/attention",
      }),
    );
  }

  // Start the task's agent. When the task fails before an agent runs, none is added to `agents`.
  async function launch(task: ClaimedTask): Promise<void> {
    const { resume, retry, kept, side } = task;
    // Tasks created before directories were recorded run where the daemon runs.
    const dir = task.dir ?? process.cwd();
    // Paused, and told something since: its run starts with every message it does not
    // have, in one line. Written behind the prompt they would wait for an action.
    const afterPause = kept.some((m) => m.resumes);
    // What continues the task (its permissions, its first start's lines, its session kept when
    // a run never began) and what resumes its session are two things: a lead's wake that
    // starts a new session (`isFreshWake`, decided in `wakeLead`) continues the first only.
    const continues = resume !== undefined || retry === true;
    const fresh = resume !== undefined && resume.answeredBy === null && isFreshWake(resume.answer);
    const resumes = continues && !fresh;
    const how =
      fresh
        ? `new session after a cold wake-up, with the answer to ask ${resume.label}`
        : resume !== undefined
        ? `resumed with the answer to ask ${resume.label}`
        : side !== undefined
          ? `side run for its slices, session resumed, its ask ${side.label} still open`
        : retry
          ? afterPause
            ? "resumed after a pause"
            : "retry, session resumed"
          : `session ${task.sessionId}`;
    // The permission level (ADR 0013, m4, m6): the one recorded at the task's first start;
    // full for a run that continues a session started before levels were recorded; else,
    // this being its first start, the setting's, recorded now for every later run.
    // Recorded before the first wait, in the claim's tick: a task Doing with no level reads
    // as started before confinement. Recorded again below if its repository is learnt.
    const first = task.permissions === null && !continues;
    const firstLevel = () => settingValue(db, "permissions", { task }, settingVariables(process.env)).value as PermissionLevel;
    if (first) {
      task.permissions = firstLevel();
      recordPermissions(db, task.id, task.permissions);
    }
    // The task's GitHub repository, learnt from origin's address at each run's start,
    // before its settings are read, so a repository's values act from its first start.
    // Recorded when found; a directory with no GitHub remote keeps what was recorded.
    let remote: string | undefined;
    if (task.dir !== null && isDirectory(dir)) {
      const repo = await repositoryOf(dir);
      const url = repo === undefined ? undefined : await originUrl(repo.root);
      remote = url;
      const name = url === undefined ? undefined : repositoryFromRemote(url);
      if (name !== undefined && name !== task.repository) {
        recordRepository(db, task.id, name);
        task.repository = name;
        say(`Task ${task.id}: repository ${name}`);
        if (first) {
          task.permissions = firstLevel();
          recordPermissions(db, task.id, task.permissions, { firstStart: true });
        }
      }
    }
    // Worked out at each run's start from the store (settingValue's order), SAMEBOARD_MODEL
    // replacing the user's stored model: a value set since acts with no restart.
    const model = settingValue(db, "model", { task }, settingVariables(process.env)).value as string | null;
    const level: PermissionLevel = task.permissions ?? "full";
    const messages = kept.length > 0 ? `, with ${kept.length} message(s)` : "";
    say(`Task ${task.id}: doing (${how}${messages}) in ${dir}${model ? ` on model ${model}` : ""}`);
    if (!isDirectory(dir)) {
      fail(task.id, `working directory not found: ${dir}`);
      return;
    }
    const made =
      task.dir === null ? { place: { cwd: dir, worktree: false, branch: null } } : await workingDirectory(task, dir);
    if (made === undefined) return;
    const { setup } = made;
    if (setup === undefined) return start(made.place);
    // Beside the one-at-a-time starts: a slow set-up delays no other task's start.
    const abort = new AbortController();
    const done = (async () => {
      try {
        if (await setUp(task, setup, abort.signal)) await start(made.place);
      } catch (err) {
        say(`Task ${task.id}: ${(err as Error).message}`);
        fail(task.id, (err as Error).message);
      } finally {
        settingUp.delete(task.id);
      }
    })();
    settingUp.set(task.id, { abort, done });
    return;

    // The rest of the launch, in the place the agent works.
    async function start(at: Place): Promise<void> {
      let place = at;
      const worktreeRoot = () => task.worktree ?? join(home, "worktrees", `task-${task.id}`);
      // A confined run's settings, read from the machine at each launch, and gh's token.
      // A task that is confined never runs unconfined: a settings string that cannot be
      // built or checked fails it, and no agent starts (m9).
      let confinement: Confinement | undefined;
      let writable: string[] = [];
      let machineHome = homedir();
      if (level === "confined") {
        try {
          // The agents' own package cache, shared between confined tasks (decision 30).
          const agentCache = join(home, "agent-cache");
          mkdirSync(agentCache, { recursive: true, mode: 0o700 });
          // The whole store denied, the directory the agent starts in opened again (task 239).
          const machine = await readMachine({
            agentHome: agentHomeOf(task.id),
            agentCache,
            remote,
            hidden: [pageKeyPath(home), telegramTokenPath(home)],
            store: home,
            workingDirectory: place.worktree ? worktreeRoot() : place.cwd,
          });
          // What the person added to the built-in lists, read at each run (m4): a host allowed
          // while the task waited on its ask acts when it resumes.
          const added = addedPermissions(db, task);
          const entries = (list: ListEntry[]) => list.map((e) => e.entry);
          const confined = confinedSettings(machine, { hosts: entries(added.hosts), read: entries(added.read), write: entries(added.write) });
          writable = confined.sandbox.filesystem.allowWrite.map((p) => (p === "~" ? machine.home : p.startsWith("~/") ? join(machine.home, p.slice(2)) : p));
          machineHome = machine.home;
          const built = settingsText(confined);
          const settings = settingsText(options.confinedSettingsText ? options.confinedSettingsText(built) : built);
          confinement = { settings, ghToken: await ghToken(), caches: cacheVariables(agentCache) };
        } catch (err) {
          fail(task.id, `confinement: ${(err as Error).message}; the agent was not started`);
          return;
        }
        // A task created in a subdirectory of its repository starts, confined, at its
        // worktree's root: Claude Code opens a linked worktree's shared `.git` only for an
        // agent started there, so git fails anywhere below it. Its first prompt names the subdirectory.
        if (place.worktree) {
          const root = worktreeRoot();
          const below = relative(root, place.cwd);
          if (below !== "") {
            confinement.subdirectory = below.split(sep).join("/");
            place = { ...place, cwd: root };
          }
        }
        // The person's own MCP servers named for it (permissions.mcp-servers), read at each run
        // from the user scope of their Claude Code configuration (ADR 0013, decision 4). A
        // server not found, or one whose definition points where a confined agent may write,
        // fails the task: it never starts without a server it was given, nor with one the
        // agent could change (each runs outside the sandbox).
        const names = taskMcpServers(db, task).map((e) => e.entry);
        const { found, missing } = namedServers(names);
        if (missing.length > 0) {
          fail(task.id, mcpServerMissing(missing, claudeConfigPath()));
          return;
        }
        const places = [...writable, place.cwd, tmpdir(), "/tmp", "/private/tmp"];
        const pathDirs = (process.env.PATH ?? "").split(delimiter).filter((d) => d !== "");
        for (const [name, def] of Object.entries(found)) {
          const runner = packageRunner(def);
          if (runner !== undefined) {
            fail(task.id, mcpServerRunner(name, runnerRefusal(runner)));
            return;
          }
          const at = writableReference(def, places, { cwd: place.cwd, home: machineHome, path: pathDirs });
          if (at !== undefined) {
            fail(task.id, mcpServerWritable(name, at));
            return;
          }
        }
        confinement.servers = found;
      }
      // A first start's prompt: the description, then the sentence the `plan.approval` value
      // that acts asks for (decision 9 of the settings design), read here only, for a
      // routine with the plan step. A retry with --fresh is a first start again.
      const first = [firstPrompt(task)];
      if (resume === undefined && !retry && hasPlanStep(task.type)) {
        const rule = settingValue(db, "plan.approval", { task }).value as string;
        const line = planApprovalLine(rule, task);
        if (line !== undefined) first.push(line);
      }
      // A task on a branch of a repository that names its base branch is told, in its first
      // prompt, to open its pull request against it: gh targets the default branch.
      const baseBranch =
        place.branch !== null && task.repository !== null
          ? (settingValue(db, "worktree.base", { task }).value as string | null)
          : null;
      if (baseBranch !== null) first.push(baseBranchLine(baseBranch));
      // A lead woken by sameboard for its slices after the run in which it was told its
      // conversation is over its limit: this run renews it first (D1 of lead-optimization#195).
      // Never at the developer's own answer, a retry or a first start: only sameboard's wake.
      const renewal =
        !fresh && resume !== undefined && resume.answeredBy === null && isAutomaticAnswer(resume.answer)
          ? leadRenewal(db, task.id, resume.askId)
          : undefined;
      if (stopping) {
        // No agent ran: a first start begins again from the description.
        interrupt(task.id, { forgetSession: !continues });
        return;
      }
      // A side run (task 498): its prompt is the side wake's message, when it was not handed over
      // yet, given as kept messages are and stamped when taken; else its own retry prompt.
      const wakes = side !== undefined && !afterPause ? kept.filter((m) => isSideWake(m.body)) : [];
      // A run resumed with the developer's answer to a lead's own ask while the side wake's message is
      // still owed (task 500, D1): the message first, then a paragraph joining it to the answer.
      const ahead = resume !== undefined && !fresh && resume.answeredBy === null && !afterPause ? kept.filter((m) => isSideWake(m.body)) : [];
      // No prompt argument: it is the first line written on the open channel, and the
      // developer's kept messages follow as lines of their own, whichever kind of run
      // this is, unless one of them resumes a paused task (above). A resumed or retried
      // run continues the existing session: Claude Code refuses --session-id for it.
      run({
        task,
        dir,
        place,
        model,
        // A fresh wake's session is a new one at each launch: an id from a launch whose prompt
        // was never taken is one Claude Code does not know.
        sessionId: fresh ? renewSession(db, task.id) : task.sessionId!,
        continues,
        resumes,
        fresh,
        // Built once the run's home is made and the PDFs copied into it (run).
        // A run resumed after a hold on a limit says so first, whichever answer it carries.
        opening: () =>
          fresh
            ? // A new session: its wake text, and what a first prompt says of where it runs. No hold
              // paragraph: it has no previous run that was stopped.
              [freshWakePrompt(resume.answer), ...(confinement !== undefined ? [CONFINED_LINE, ...(confinement.subdirectory !== undefined ? [subdirectoryLine(confinement.subdirectory)] : [])] : [])].join("\n\n")
            : resume !== undefined
            ? joinContents([
                task.held === "limit" ? HELD_PARAGRAPH : task.held === "stop" ? STOPPED_PARAGRAPH : "",
                ...ahead.map((m) => m.body),
                ahead.length > 0 ? sideAnsweredParagraph(resume.label) : "",
                resume.answeredBy !== null
                  ? leadAnswerPrompt(resume.question, resume.answer, resume.answeredBy)
                  : withAttachments(task.id, resume.answerId, resume.answer, (answer) => resumePrompt(resume.question, answer)),
              ])
            : !retry
              ? confinement !== undefined
                ? [...first, CONFINED_LINE, ...(confinement.subdirectory !== undefined ? [subdirectoryLine(confinement.subdirectory)] : [])].join("\n\n")
                : first.join("\n\n")
              : afterPause
                ? ""
                : side !== undefined
                  ? joinContents([
                      task.held === "limit" ? HELD_PARAGRAPH : task.held === "stop" ? STOPPED_PARAGRAPH : "",
                      wakes.length > 0 ? "" : sideRetryPrompt(side.label),
                    ])
                : task.held === "limit"
                  ? HELD_RESUME_PROMPT
                  : task.held === "stop"
                    ? STOPPED_RESUME_PROMPT
                    : task.held === "no-ask"
                    ? NO_ASK_PROMPT
                    : RETRY_PROMPT,
        // Nothing is being stopped for an urgent one here, and an agent that starts over
        // knows of no pause: both are plain.
        inPrompt: afterPause ? kept.map((m) => ({ ...m, urgent: false, resumes: m.resumes && resumes })) : wakes,
        ahead,
        kept: afterPause ? [] : kept.filter((m) => !wakes.includes(m) && !ahead.includes(m)),
        confinement,
        renewal,
        side,
      });
    }
  }

  // The agent's own home, a throwaway directory (see run).
  const agentHomeOf = (id: number) => join(home, "runs", `task-${id}.home`);
  // Where the PDFs the developer attached are copied for the agent's Read tool, in its own
  // home: the one directory of it a confined run's file tools are opened on (--add-dir).
  const attachmentsHomeOf = (id: number) => join(agentHomeOf(id), "attachments");
  const pdfCopyOf = (taskId: number, attachmentId: number) => join(attachmentsHomeOf(taskId), `${attachmentId}.pdf`);

  // Copy every PDF of the developer's entries of the task's conversation not yet in the
  // agent's home there, so that a path named in any run opens in this one (an agent's own
  // PDFs are files it has). Gives the PDFs of entries already handed over that could not be
  // copied: the agent holds paths of them that no longer open, and is told so (`run`). Those
  // of an entry still to hand over are said by that entry's own line (withAttachments).
  function copyPdfs(taskId: number): Attachment[] {
    const delivered = new Map(
      listConversation(db, taskId)
        .filter((m) => m.kind === "developer")
        .map((m) => [m.id, m.deliveredAt !== null] as const),
    );
    const lost: Attachment[] = [];
    for (const [entry, attachments] of listAttachments(db, taskId)) {
      if (!delivered.has(entry)) continue;
      for (const a of attachments) {
        if (a.kind !== "application/pdf") continue;
        const copy = pdfCopyOf(taskId, a.id);
        if (existsSync(copy)) continue;
        try {
          mkdirSync(attachmentsHomeOf(taskId), { recursive: true });
          copyFileSync(attachmentPath(db, a.id), copy, fsConstants.COPYFILE_FICLONE);
        } catch (err) {
          say(`Task ${taskId}: could not copy the PDF ${JSON.stringify(a.name)} (attachment ${a.id}) for its agent: ${(err as Error).message}`);
          if (delivered.get(entry) === true) lost.push(a);
        }
      }
    }
    return lost;
  }

  // Whether the file of an attachment is absent (rather than there and unreadable).
  const absent = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

  /**
   * What an entry gives its agent (decision 2 of media-support#128 as applied): its text,
   * framed by `frame`, with a line after the body for each PDF (its copy's path, given only
   * when the copy is there) and each file that cannot be read, then its pictures, in order,
   * in the message itself. An entry without attachments gives exactly `frame(body)`. Its PDFs
   * are copied first (copyPdfs).
   */
  function withAttachments(taskId: number, entryId: number, body: string, frame: (body: string) => string): MessageContent {
    const attachments = attachmentsOfEntries(db, [entryId]).get(entryId) ?? [];
    if (attachments.length === 0) return frame(body);
    const lines: string[] = [];
    const pictures: Picture[] = [];
    for (const a of attachments) {
      if (a.kind === "application/pdf") {
        const copy = pdfCopyOf(taskId, a.id);
        lines.push(existsSync(copy) ? attachedPdfLine(a.name, copy) : unreadableAttachmentLine(a.name, !existsSync(attachmentPath(db, a.id))));
        continue;
      }
      try {
        pictures.push({ kind: a.kind, data: readFileSync(attachmentPath(db, a.id)) });
      } catch (err) {
        lines.push(unreadableAttachmentLine(a.name, absent(err)));
      }
    }
    return [frame(lines.length > 0 ? `${body}\n\n${lines.join("\n")}` : body), ...pictures];
  }

  // Message contents joined into one, as texts are joined with a blank line between them:
  // the blank line goes only between two texts, never after a picture.
  function joinContents(contents: readonly MessageContent[]): MessageContent {
    const parts: (string | Picture)[] = [];
    for (const content of contents) {
      if (content === "") continue;
      if (typeof parts.at(-1) === "string") parts.push("\n\n");
      parts.push(...(typeof content === "string" ? [content] : content));
    }
    return parts.every((p) => typeof p === "string") ? parts.join("") : parts;
  }

  /** A confined run's `--settings` string, checked, and the token gh gets in it, when gh is logged in. */
  interface Confinement {
    settings: string;
    ghToken?: string;
    /** The variables pointing each package tool sameboard knows at the agents' cache (`cacheVariables`). */
    caches: Record<string, string>;
    /** The person's own MCP servers named for it, by name, as their Claude Code configuration defines them. */
    servers?: Record<string, ServerDefinition>;
    /** The subdirectory of the worktree the task was created in, `pkg/app`, when it was not its root: the agent starts at the root. */
    subdirectory?: string;
  }

  // One agent process: where and as what it runs, and what it is given.
  interface Run {
    task: ClaimedTask;
    dir: string;
    place: Place;
    model: string | null;
    sessionId: string;
    /** It continues the task, which has run before: its session id is kept when this run never takes its prompt. */
    continues: boolean;
    /** It resumes an existing session, rather than starting one. */
    resumes: boolean;
    /** It is a lead's wake that starts a new session: its answer is delivered only once its prompt is taken. */
    fresh?: boolean;
    /** What its first line, the prompt, starts with; empty when it is only messages. Built once the run's home is made. */
    opening: () => MessageContent;
    /** The developer's messages in that same line, handed over when it is taken. */
    inPrompt: readonly KeptMessage[];
    /** Messages the opening already holds (a side wake's message ahead of an answer, task 500), handed over when the prompt is taken. */
    ahead?: readonly KeptMessage[];
    /** The developer's messages written after the prompt. */
    kept: readonly KeptMessage[];
    /** Present when the run is confined; absent, it runs with full permissions, as before confinement. */
    confinement?: Confinement;
    /** Present when the run renews a lead's conversation before its prompt: the number of its doc `Brief`, if it has one. */
    renewal?: { brief: number | null };
    /** Present when it is a side run: a lead woken for its slices, its own ask, of this label, still open. */
    side?: { label: string };
  }

  // A message as the agent gets it when its action is stopped for one that is urgent,
  // or when its run starts with it.
  // A side wake's message is sameboard's own text, given as it is, whichever run gives it.
  const cutInText = (task: number, m: KeptMessage) =>
    isSideWake(m.body) ? m.body : withAttachments(task, m.id, m.body, m.resumes ? pauseMessage : m.urgent ? urgentMessage : contextMessage);

  function run({ task, dir, place, model, sessionId, continues, resumes, fresh, opening, inPrompt, ahead = [], kept, confinement, renewal, side }: Run): void {
    const { cwd } = place;
    const { resume } = task;
    const logPath = join(home, "logs", `task-${task.id}.log`);
    const logFd = openSync(logPath, "a");
    // Where the agent's attachments are read from: inside its worktree, else its directory, never sameboard's home but its own worktree.
    const root = place.worktree ? (task.worktree ?? join(home, "worktrees", `task-${task.id}`)) : cwd;
    const token = endpoint.issueToken(task.id, { cwd, root, store: home });
    const mcpConfig = join(home, "runs", `task-${task.id}.mcp.json`);
    const url = `http://127.0.0.1:${endpoint.port}/mcp`;
    writeFileSync(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          // Confined: the named servers beside sameboard's, and nothing else (--strict-mcp-config).
          ...(confinement?.servers ?? {}),
          sameboard: { type: "http", url, headers: { Authorization: `Bearer ${token}` } },
        },
      }),
      { mode: 0o600 },
    );
    const args = ["-p", ...CHANNEL_ARGS, "--dangerously-skip-permissions"];
    // Confined (ADR 0013): the sandbox's settings, on every run, resumed ones included, and only sameboard's tools.
    // The file tools are opened on the attachments' directory of its own home alone, where the
    // PDFs the developer attached are copied (decision 2 of media-support#128 as applied).
    if (confinement !== undefined) args.push("--settings", confinement.settings, "--strict-mcp-config", "--add-dir", attachmentsHomeOf(task.id));
    if (model) args.push("--model", model);
    // Its type's routine as it is at this run: a custom type's text read from the store now, so an edit reaches the next run.
    // The developer's rules in scope, as they are at this run, after the type's instructions (D3 of rules-support#482).
    const rules = taskRules(db, task).map((r) => r.entry);
    args.push("--append-system-prompt", withRules(agentInstructions(task.type, place.branch, place.worktree, customType(db, task.type)), rules), "--mcp-config", mcpConfig);
    args.push(resumes ? "--resume" : "--session-id", sessionId);
    // A resumed agent reads its routine as it is now, not as its first run had it.
    if (resumes) args.push(...RESUME_ARGS);

    // The agent never gets the live data: its home is a directory of its own, which the
    // CLI refuses, and nothing it inherits reaches this daemon (its list of daemons, its port).
    const agentHome = agentHomeOf(task.id);
    rmSync(agentHome, { recursive: true, force: true });
    mkdirSync(join(agentHome, "daemons"), { recursive: true });
    writeFileSync(join(agentHome, AGENT_HOME_MARKER), "An agent's home: use the MCP tools, not the sameboard command.\n");
    mkdirSync(attachmentsHomeOf(task.id), { recursive: true });
    const lost = copyPdfs(task.id);
    // PDFs named in an earlier run whose copy could not be made again: the agent is told their paths no longer open.
    const prompt = joinContents([opening(), ...inPrompt.map((m) => cutInText(task.id, m)), lost.length > 0 ? lostPdfsLine(lost.map((a) => a.name)) : ""]);
    const agentEnv: Record<string, string> = {
      HOME: agentHome,
      DAEMONS_DIR: join(agentHome, "daemons"),
      PORT: "0",
      NOTIFY: "off",
      KEEP_AWAKE: "off",
    };
    const child = spawn(env("CLAUDE_BIN") || "claude", args, {
      cwd,
      env: {
        ...process.env,
        ...Object.fromEntries(Object.entries(agentEnv).map(([name, value]) => [`SAMEBOARD_${name}`, value])),
        // gh's token, its keychain being out of a confined agent's reach (decision 17).
        ...(confinement?.ghToken !== undefined ? { GH_TOKEN: confinement.ghToken } : {}),
        // Each package tool sameboard knows pointed at the agents' cache, the developer's being out of reach (decision 30).
        ...(confinement?.caches ?? {}),
        // Node's fetch told to use the sandbox's proxy, its DNS being denied.
        ...(confinement !== undefined ? NODE_PROXY_VARIABLES : {}),
      },
      // A confined run's standard error is read as well as logged, for a sandbox that cannot start.
      stdio: ["pipe", "pipe", confinement !== undefined ? "pipe" : logFd],
    });
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      try {
        writeSync(logFd, chunk);
      } catch {
        // The run is over and its log closed: a process of its own still writes.
      }
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-8192);
    });
    child.stderr?.on("error", () => undefined);
    // Claude Code refused to start without its sandbox: its line on standard error, and exit status 1,
    // or none when the daemon stopped it first, on its result line with the prompt not taken.
    const sandboxFailure = (code: number | null): string | undefined =>
      confinement !== undefined && (code === 1 || stopped) && stderrTail.toLowerCase().includes(SANDBOX_UNAVAILABLE) ? SANDBOX_UNAVAILABLE_REASON : undefined;
    // Recorded so the next daemon can stop this agent if this one dies without doing so.
    const runPidFile = join(home, "runs", `task-${task.id}.pid`);
    if (child.pid !== undefined) writeFileSync(runPidFile, `${child.pid}\n${sessionId}\n`);

    // The run is over when its result line arrives, not when the process exits: the
    // channel has closed the input by then, and the process is given `exitGraceMs`
    // to go. With a line written and not echoed it is stopped at once instead:
    // Claude Code would start a new turn with that line, on a run that is over.
    // Such a message stays not handed over and goes first in the next run.
    let result: TurnResult | undefined;
    const timers: NodeJS.Timeout[] = [];
    let stopped = false;
    const stopChild = (afterMs: number) => {
      timers.push(
        setTimeout(() => {
          stopped = true;
          child.kill("SIGTERM");
          timers.push(setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS));
        }, afterMs),
      );
    };
    // Set when an interrupt did not end the turn in time: the process is stopped, what
    // it still says no longer counts, and `end` starts another on the same session.
    let abandoned = false;
    // The developer is pausing the task: the interrupt ends the run.
    let pausing = false;
    // The `stop` level of a window's thresholds is stopping it: the interrupt ends the run, and its
    // end puts the task back to Ready on its session, resumed after the hold (task 345).
    let holdStopping = false;
    let interruptTimer: NodeJS.Timeout | undefined;
    const channel: Channel = openChannel(
      { input: child.stdin, output: child.stdout },
      logFd,
      (r) => {
        clearTimeout(interruptTimer);
        if (abandoned) return;
        result = r;
        stopChild(r.pending > 0 ? 0 : exitGraceMs);
      },
      () => {
        clearTimeout(interruptTimer);
        interruptTimer = undefined;
        // An agent that asked just before the interrupt landed must not go on working:
        // its run ends here, and the message goes first in the next one.
        // So does the run of a task being paused.
        return !abandoned && !agent.asked && !pausing && !holdStopping;
      },
      // The subscription's limits, kept as they come: what `sameboard usage` and the Status screen show.
      (limits) => {
        try {
          recordClaudeUsage(db, limits);
          for (const l of limits) if (l.status === "rejected") agent.rejected.add(l.key);
        } catch (err) {
          say(`Task ${task.id}: could not record the Claude usage: ${(err as Error).message}`);
        }
      },
      // What each turn consumed, the session's growth since its last result line: `task show`'s Usage.
      (usage) => {
        try {
          recordTurnUsage(db, task.id, sessionId, usage);
        } catch (err) {
          say(`Task ${task.id}: could not record what the turn consumed: ${(err as Error).message}`);
        }
      },
    );
    // Stamped handed over when Claude Code echoes it, which is when the agent gets it.
    const handedOver = (messages: readonly KeptMessage[]) => {
      if (abandoned) return; // given again by the next process
      markHandedOver(db, messages.map((m) => m.id));
      for (const _ of messages) say(`Task ${task.id}: message handed to its agent`);
    };
    // Set when the run has ended: nothing more is copied into its home, which is removed.
    let runOver = false;
    let promptTaken = false;
    const sendPrompt = (text: MessageContent) =>
      channel.send(text, () => {
        if (!abandoned) promptTaken = true;
        handedOver([...ahead, ...inPrompt]);
      });
    // A renewal: `/compact` first, and the prompt written once its result is read, saying
    // it was renewed only when it was. Lines given meanwhile are held behind it by the channel.
    // Still true at the run's end: the prompt was never written.
    let compacting = false;
    if (renewal !== undefined) {
      compacting = channel.compact(RENEWAL_INSTRUCTIONS, (outcome) => {
        compacting = false;
        if ("error" in outcome) {
          recordRenewalFailure(db, task.id, renewalFailedLine(outcome.error));
          say(`Task ${task.id}: its conversation could not be renewed (${outcome.error})`);
          sendPrompt(prompt);
        } else {
          recordRenewal(db, task.id, outcome.post, renewedLine(outcome));
          say(`Task ${task.id}: its conversation was renewed, from ${outcome.pre} tokens to ${outcome.post}`);
          sendPrompt(joinContents([renewedParagraph(renewal.brief), prompt]));
        }
        announce();
      });
    }
    if (!compacting) sendPrompt(prompt);
    const told = new Set<number>([...ahead, ...inPrompt].map((m) => m.id));
    const tell = (message: KeptMessage) => {
      if (abandoned) return;
      if (runOver) return;
      copyPdfs(task.id);
      if (channel.send(isSideWake(message.body) ? message.body : withAttachments(task.id, message.id, message.body, contextMessage), () => handedOver([message]))) told.add(message.id);
    };
    const cutIn = (messages: readonly KeptMessage[]) => {
      if (abandoned) return;
      if (runOver) return;
      copyPdfs(task.id);
      if (!channel.cutIn(messages.map((m) => ({ text: cutInText(task.id, m), taken: () => handedOver([m]) })))) return;
      for (const m of messages) told.add(m.id);
      say(`Task ${task.id}: its action is being stopped for an urgent message`);
      awaitInterrupt();
    };
    const pauseAgent = () => {
      if (pausing) return;
      pausing = true;
      // Already being stopped, or its turn is over: the end of the run pauses the task.
      if (abandoned || !channel.cutIn([])) return;
      say(`Task ${task.id}: its action is being stopped to pause it`);
      awaitInterrupt();
    };
    const stopForHold = () => {
      if (holdStopping || pausing) return;
      holdStopping = true;
      // Already being stopped, or its turn is over: the end of the run holds the task.
      if (abandoned || !channel.cutIn([])) return;
      say(`Task ${task.id}: its action is being stopped by the hold`);
      awaitInterrupt();
    };
    const awaitInterrupt = () => {
      interruptTimer ??= setTimeout(() => {
        abandoned = true;
        say(`Task ${task.id}: its action could not be stopped, so its agent is stopped${pausing || holdStopping ? "" : " and resumed"}`);
        stopChild(0);
      }, interruptMs);
    };
    const agent: Agent = {
      child,
      finished: Promise.resolve(),
      busyDir: place.worktree ? undefined : dir,
      told,
      asked: false,
      rejected: new Set(),
      tell,
      cutIn,
      pause: pauseAgent,
      stopForHold,
    };
    for (const message of kept) tell(message);

    agent.finished = new Promise<void>((resolve) => {
      let settled = false;
      const end = (reason: () => string) => {
        if (settled) return;
        settled = true;
        runOver = true;
        for (const timer of timers) clearTimeout(timer);
        clearTimeout(interruptTimer);
        channel.release();
        endpoint.revokeToken(token);
        rmSync(mcpConfig, { force: true });
        rmSync(runPidFile, { force: true });
        rmSync(agentHome, { recursive: true, force: true });
        closeSync(logFd);
        // A lead's size, as its last reply read it; a run that gave none keeps the last one known.
        const size = channel.size();
        if (size !== undefined) recordConversationSize(db, task.id, size);
        // A run that ended on a limit holds every start, whatever becomes of its own task: a
        // pause asked for or an ask recorded still decides that task's state.
        const reached = result?.limit;
        let hold: Hold | undefined;
        if (reached !== undefined) {
          try {
            hold = holdOnLimit(task.id, reached);
          } catch (err) {
            say(`Task ${task.id}: could not record the hold on the limit: ${(err as Error).message}`);
          }
        }
        if (pause(task.id, { forgetSession: !promptTaken && !continues })) {
          // An answer it never took is handed over again.
          if (resume !== undefined && promptTaken) markDelivered(db, resume.askId);
        } else if (holdStopping && !agent.asked && hold === undefined) {
          // Stopped by the `stop` level: back to Ready on its session, resumed after the hold with
          // STOPPED_RESUME_PROMPT. An answer it took is in the session; one it never took is carried
          // by the next run. A first start whose prompt was never taken starts again from its description.
          if (resume !== undefined && promptTaken) markDelivered(db, resume.askId);
          const by = stopHold(db) ?? activeHold(db);
          const line = by === undefined ? stoppedLine({ name: "usage", until: new Date().toISOString() }, undefined) : stoppedLine(by, holdShare(db, by));
          if (holdTask(db, task.id, line, { forgetSession: !promptTaken && !continues })) say(`Task ${task.id}: stopped by the hold, resumes after it`);
        } else if (stopping && result === undefined) {
          // Interrupted: the answer this run carried, if any, is handed over again.
          interrupt(task.id);
        } else if (abandoned && !agent.asked) {
          // The task stays Doing, in its place and directory: another process takes over at once.
          if (resume !== undefined && promptTaken) markDelivered(db, resume.askId);
          try {
            again();
            resolve();
            return;
          } catch (err) {
            fail(task.id, `could not start: ${(err as Error).message}`);
          }
        } else {
          // The run ended by itself, so the agent had the answer; unless it ended during
          // its renewal, before its prompt was written (`compacting`): then the answer is
          // carried by the next run, which does not renew (`again`) or tries again (a retry).
          const why = reason();
          const retry = (resumedWithoutAsk.get(task.id) ?? 0) + 1;
          const networkRetry = (retriedOnNetwork.get(task.id) ?? 0) + 1;
          const networkWait = transientWaits[Math.min(networkRetry, transientWaits.length) - 1] ?? 0;
          // Ended on the limit: back to Ready on its session, resumed after the hold with a
          // prompt saying so. The answer it carried is delivered once the agent took it, being
          // in the session; one it never took is carried by the next run, with that prompt.
          // A first start whose prompt was never taken starts again from its description.
          const held = hold ?? (why === NO_ASK && !agent.asked && !stopping ? activeHold(db) : undefined);
          // A fresh wake that never took its prompt keeps its answer, which is what starts it fresh again.
          if (resume !== undefined && !compacting && (hold === undefined || promptTaken) && (!fresh || promptTaken)) markDelivered(db, resume.askId);
          if (hold === undefined && why === NO_ASK && !agent.asked && endSideRun(db, task.id)) {
            // A side run that ended its turn (task 498): back to Attention on its own ask, still open.
            // No resume for having stopped without asking, and nobody is told: the ask is the one they have.
            say(`Task ${task.id}: its side run ended, back in attention on its own ask`);
          } else if (hold === undefined && why === NO_ASK && !agent.asked && resume === undefined && endAnsweredSideRun(db, task.id)) {
            // A side run whose own ask the developer answered during it (task 500): back to Ready,
            // where the claim resumes it with the answer. Not a run that stopped without asking.
            say(`Task ${task.id}: its side run ended, its own ask answered meanwhile: resumed with the answer next`);
          } else if (hold !== undefined) {
            if (!agent.asked && holdTask(db, task.id, heldLine(hold), { forgetSession: !promptTaken && !continues })) {
              say(`Task ${task.id}: held on the ${hold.name} limit, resumes after ${holdTime(hold.until)}`);
            }
          } else if (held !== undefined) {
            // Stopped without asking while every start is held: resumed after the hold with
            // NO_ASK_PROMPT, its count of automatic retries starting again.
            if (holdTask(db, task.id, noAskHeldLine(held))) {
              say(`Task ${task.id}: ${NO_ASK}, resumes after the hold on the ${held.name} ${held.kind === "limit" ? "limit" : "window"}`);
            }
          } else if (
            why === NO_ASK &&
            !agent.asked &&
            !stopping &&
            retry <= noAskRetries &&
            agents.get(task.id) === agent &&
            recordAutomaticRetry(db, task.id, retry, noAskRetries)
          ) {
            resumedWithoutAsk.set(task.id, retry);
            say(`Task ${task.id}: ${NO_ASK}, retried automatically (${retry} of ${noAskRetries})`);
            try {
              again(compacting ? undefined : NO_ASK_PROMPT);
              resolve();
              return;
            } catch (err) {
              fail(task.id, `could not start: ${(err as Error).message}`);
            }
          } else if (
            result?.transient === true &&
            !agent.asked &&
            !stopping &&
            networkRetry <= transientRetries &&
            agents.get(task.id) === agent &&
            recordNetworkRetry(db, task.id, networkRetry, transientRetries, networkWait)
          ) {
            // Started again after a wait, the task staying Doing and holding the slices' asks of a lead.
            // A run that never took its prompt (a fresh wake's included) gets it again, on a new session
            // if it was starting one (`again`).
            say(`Task ${task.id}: network error, retried automatically (${networkRetry} of ${transientRetries})`);
            retriedOnNetwork.set(task.id, networkRetry);
            startAgainLater(task.id, networkWait, agent.busyDir, !promptTaken && !continues, () => again(compacting ? undefined : side !== undefined ? sideRetryPrompt(side.label) : NETWORK_RETRY_PROMPT));
            agents.delete(task.id);
            keepAwake.update(agents.size);
            announce();
            resolve();
            return;
          } else {
            fail(task.id, why);
          }
        }
        retriedOnNetwork.delete(task.id);
        resumedWithoutAsk.delete(task.id);
        agents.delete(task.id);
        keepAwake.update(agents.size);
        announce();
        resolve();
      };
      child.on("error", (err) => end(() => `could not start: ${err.message}`));
      // `close`, not `exit`: the output is read to its end first, so the result line
      // of a process that exits right after writing it is not missed. A process of
      // the agent's own that kept the output open must not hold the run, though.
      child.on("close", (code, signal) => end(() => sandboxFailure(code) ?? describeEnd(result, stopped, code, signal)));
      child.on("exit", (code, signal) => {
        timers.push(setTimeout(() => end(() => sandboxFailure(code) ?? describeEnd(result, stopped, code, signal)), 1000));
      });
    });
    // The run that takes over from an agent whose action could not be stopped. Its
    // first line is every message not handed over yet, in one: a second line would
    // wait for its first action to end. An agent that never took its prompt gets that
    // again, and a session of its own if it was starting one.
    // It also takes over from an agent that ended its turn without asking, with a
    // prompt (`unasked`) saying so.
    const again = (unasked?: string) => {
      const knows = promptTaken || resumes;
      // The opening given again holds the messages it held (`ahead`): they are not given twice.
      const held = promptTaken ? [] : ahead;
      const messages = undeliveredContext(db, task.id)
        .filter((m) => !held.some((h) => h.id === m.id))
        .map((m) => ({ ...m, resumes: m.resumes && knows }));
      run({
        // Its answer, if it carried one, is dealt with: the next run has none.
        // A fresh wake's answer that was never taken stays the run's: it is delivered once taken.
        task: unasked === undefined || (fresh && !promptTaken) ? task : { ...task, resume: undefined },
        dir,
        place,
        model,
        sessionId: knows ? sessionId : renewSession(db, task.id),
        continues: continues || promptTaken,
        resumes: knows,
        fresh: fresh && !promptTaken,
        opening: !promptTaken ? opening : () => unasked ?? (messages.length > 0 ? "" : side !== undefined ? sideRetryPrompt(side.label) : RETRY_PROMPT),
        inPrompt: messages,
        ahead: held,
        kept: [],
        confinement,
        side,
      });
    };
    agents.set(task.id, agent);
    agentRan = true;
    keepAwake.update(agents.size);
    announce();
  }

  // Stop each running agent the developer asked to pause since the last poll, and hand
  // the others the context messages sent to their task: `task pause` and `task tell`
  // only record, and this is where it is noticed.
  function tellRunningAgents(): void {
    for (const [id, agent] of agents) {
      // Sent together with an urgent message, the pause wins: the message waits.
      if (!agent.asked && pauseRequested(db, id)) {
        agent.pause();
        continue;
      }
      const unsent = undeliveredContext(db, id).filter((m) => !agent.told.has(m.id));
      // An urgent one takes the plain ones beside it along, so they arrive in the order sent.
      if (!agent.asked && unsent.some((m) => m.urgent)) agent.cutIn(unsent);
      else for (const message of unsent) agent.tell(message);
    }
  }

  // Delete a closed task's branch once its worktree is gone, unless git says that
  // would lose commits (not pushed, not merged). Tried once; a kept branch stays recorded.
  async function deleteTaskBranch(task: Task): Promise<string> {
    const branch = task.branch;
    if (branch === null) return "";
    try {
      const repo = task.dir === null ? undefined : await repositoryOf(task.dir);
      if (repo === undefined) throw new Error(`repository not found: ${task.dir}`);
      await deleteBranch(repo.root, branch);
      clearBranch(db, task.id);
      return `, branch ${branch} deleted`;
    } catch (err) {
      return `, branch ${branch} kept: ${(err as Error).message}`;
    }
  }

  // Remove the worktree of each closed task, unless it has changes, then its branch.
  // A worktree with no branch (a type that hands back a doc) holds nothing to keep: it
  // goes with whatever is in it.
  async function cleanUpWorktrees(): Promise<void> {
    for (const task of closedTasksWithWorktree(db)) {
      const worktree = task.worktree!;
      if (!isDirectory(worktree)) {
        clearWorktree(db, task.id);
        continue;
      }
      let kept: string | undefined;
      try {
        if (task.branch === null) {
          await removeWorktree(worktree, { force: true });
          clearWorktree(db, task.id);
          say(`Task ${task.id}: worktree ${worktree} removed`);
          continue;
        }
        if (await isClean(worktree)) {
          await removeWorktree(worktree);
          clearWorktree(db, task.id);
          say(`Task ${task.id}: worktree ${worktree} removed${await deleteTaskBranch(task)}`);
          continue;
        }
        kept = "it has uncommitted changes";
      } catch (err) {
        kept = (err as Error).message;
      }
      if (!keptWorktrees.has(task.id)) {
        keptWorktrees.add(task.id);
        say(`Task ${task.id}: worktree ${worktree} kept: ${kept}`);
      }
    }
  }

  // Close as Done each task a merge can close: decided from the database alone,
  // on every poll, so a task whose pull request was merged while its agent ran
  // closes as soon as the agent stops. Its worktree goes with the usual cleanup.
  function closeMergedTasks(): void {
    for (const { taskId, url } of tasksClosableByMerge(db)) {
      try {
        closeTask(db, taskId, "done", { merged: true });
      } catch (err) {
        // Claimed or closed by someone else since the list was read.
        if (err instanceof TaskDoingError || err instanceof TaskAlreadyClosedError) continue;
        throw err;
      }
      say(`Task ${taskId}: done — pull request merged (${url})`);
    }
  }

  // Pull requests whose checks still fail after their last nudge, told once per run.
  const leftFailing = new Set<number>();

  // Dismiss the approval of a pull request (ADR 0009, decision 2): the approval goes,
  // Sameboard says why in the task's conversation, and the developer is notified. The one
  // way an approval is dismissed, whatever the reason. `approvedHead` is the approved
  // commit as the round read it, so that an approval given again meanwhile is left
  // alone; null dismisses whatever approval the row has now. No agent runs for it.
  function dismiss(pr: PullRequest, approvedHead: string | null, reason: string): void {
    if (dismissApproval(db, pr.id, approvedHead, reason) === undefined) return;
    say(`Task ${pr.taskId}: approval dismissed: ${reason}`);
    notify(taskNotification(getTask(db, pr.taskId), { event: "dismissal", lead: "Approval dismissed", text: reason, pageUrl: page?.url }));
  }

  // Ask GitHub about every pull request still to watch and record what changed: its
  // state, its head commit and its base branch, on every round.
  // An approved pull request whose head is no longer the approved commit, or that was
  // closed without merging, has its approval dismissed.
  // A gh that is missing or fails never fails a task: it is said once, the round
  // goes on with the other pull requests, and the next round tries again.
  // An open pull request with a failed check nudges its task's agent: sameboard answers
  // the task's open ask itself, once per head commit and `ci.nudges` times at most.
  // A task whose agent is at work, or still running after asking, is passed over and
  // seen again on a later round.
  // An approved pull request at the head of its queue (ADR 0009: one queue per
  // repository and base branch, oldest approval first, read from the database on every
  // round) is merged at the approved commit once GitHub says it can be and every check
  // has finished with none failed, and never on the round its head is first seen: an
  // empty list of checks seconds after a push is not green. One merge per queue per
  // round at most. A check that failed on the approved commit dismisses the approval,
  // at any place in the queue; so does a merge GitHub refuses twice in a row.
  // It is merged by its repository's `merge.method`; in a `rebase` one a conflicting
  // head of queue is dismissed with no agent sent.
  // A conflicting head of queue is resolved (task 103), and its queue waits for it: its
  // agent is sent once per approval, by an automatic answer to its open ask, to merge
  // the base in as one merge commit and hand back; the approval is then carried to that
  // commit if it is one merge commit of the base on the approved commit, and dismissed
  // if not. A pull request further back is left alone, whatever its conflicts, and one
  // that is not approved is never sent back for conflicts.
  // The guardrails of a resolution (task 104): one that differs from git's automatic
  // merge outside the conflicted files, or an agent that does not hand one back, dismisses
  // the approval; so do checks still running `merge.checks-time-limit` minutes after the head of a
  // queue first waited for them alone. The next of the queue is then its head.
  let ghFailing = false;
  // What each head of queue was last said to wait for: said when it changes, not every round.
  const waitingFor = new Map<number, string>();

  // Merge `pr`, the head of its queue, whose head on GitHub is `head`, the approved
  // commit, mergeable and green. Returns gh's failure when gh itself failed.
  async function merge(pr: PullRequest, head: string): Promise<string | undefined> {
    const name = pullRequestName(pr.url);
    // Read again: an approval withdrawn, or an agent started, while GitHub was being asked.
    const now = listPullRequests(db, pr.taskId).find((p) => p.id === pr.id);
    if (now === undefined || now.state !== "open" || now.approvedHead !== head) return undefined;
    // A human task in Doing is the developer at work: no agent to push meanwhile (ADR 0018).
    const task = getTask(db, pr.taskId);
    if (agents.has(pr.taskId) || (task.state === "doing" && !isHuman(task.type))) return undefined;
    recordMergeWait(db, pr.id, head, "merging");
    const method = mergeMethod(db, pr.url);
    try {
      await mergePullRequest(pr.url, head, method, ghCalls.signal);
    } catch (err) {
      if (stopping) return undefined;
      if (err instanceof MergeRefusedError) {
        const refusal = recordMergeRefusal(db, pr.id, head);
        if (refusal === "first") {
          say(`Task ${pr.taskId}: GitHub refused to merge ${name} at ${shortHash(head)} (${err.message}); tried again on the next round`);
        } else if (refusal === "second") {
          dismiss(pr, head, `GitHub refused twice to merge ${name} at ${shortHash(head)}: ${err.message}`);
        }
        return undefined;
      }
      if (err instanceof GhError) return err.message;
      throw err;
    }
    if (recordMerged(db, pr.id, head, method)) notifyMerged(pr);
    say(`Task ${pr.taskId}: merged ${name} ${method === "merge" ? "" : `by ${method} `}at ${shortHash(head)}, the commit approved`);
    return undefined;
  }

  // Say once per change what the head of a queue waits for.
  function waitAtHead(pr: PullRequest, kind: MergeWait, wait: string): void {
    // Recorded for the page, the card and `task show`: what the head of its queue waits for.
    if (pr.approvedHead !== null) recordMergeWait(db, pr.id, pr.approvedHead, kind);
    if (waitingFor.get(pr.id) !== wait) say(`Task ${pr.taskId}: ${pullRequestName(pr.url)} waits to merge: ${wait}`);
    waitingFor.set(pr.id, wait);
  }

  const RESOLVING = "its agent is resolving the conflict";

  // The head of its queue conflicts with its base at the approved commit `head`: send
  // its agent to resolve it, once per approval, or dismiss the approval when it cannot
  // be sent; a resolution already accepted at this approval that conflicts again dismisses it.
  function resolveAtHead(pr: PullRequest, head: string, base: string | undefined): void {
    const name = pullRequestName(pr.url);
    if (pr.resolutionFrom === head) return waitAtHead(pr, "resolving", RESOLVING);
    if (pr.resolutionFrom !== null) {
      dismiss(pr, head, `${name} conflicts with its base again at ${shortHash(head)}, after its resolution: one resolution per approval`);
      return;
    }
    // A rebase merge drops the resolution's merge commit and replays the rest, which
    // conflicts again: no agent is sent.
    if (mergeMethod(db, pr.url) === "rebase") {
      dismiss(
        pr,
        head,
        `${name} conflicts with its base at ${shortHash(head)}, and its repository merges by rebase, which sameboard cannot resolve: have the branch rebased, then approve again`,
      );
      return;
    }
    // A human task has no agent to send: the developer resolves it (slice F of human-tasks#362).
    if (isHuman(getTask(db, pr.taskId).type)) {
      dismiss(pr, head, humanConflictReason(name, head));
      return;
    }
    if (base === undefined) return waitAtHead(pr, "conflict", "it conflicts with its base, which GitHub has not named");
    if (agents.has(pr.taskId)) return waitAtHead(pr, "conflict", "it conflicts with its base, and its task's agent is running");
    const result = askResolution(db, pr.id, head, resolutionAnswer(pr.url, head, base));
    if (result.asked) {
      if (pr.approvedHead !== null) recordMergeWait(db, pr.id, pr.approvedHead, "resolving");
      waitingFor.set(pr.id, RESOLVING);
      say(`Task ${pr.taskId}: ${name} conflicts with its base at ${shortHash(head)}: agent sent to resolve it (ask ${result.label})`);
    } else if (result.reason === "working") {
      waitAtHead(pr, "conflict", "it conflicts with its base, and its task's agent is working");
    } else if (result.reason !== "gone") {
      const why = result.reason === "failed" ? "the task failed" : "the task has no open question to answer";
      dismiss(pr, head, `${name} conflicts with its base at ${shortHash(head)}, and its agent cannot be sent to resolve it: ${why}`);
    }
  }

  // Pull requests whose conflict was said not to be sent back, so that it is said once.
  const conflictNotSent = new Set<number>();

  // `pr`, not approved, conflicts with its base at `head`: send its agent back to merge the
  // base in when `review.conflicts` is on for its repository, once per head (task 412).
  function sendBackConflict(pr: PullRequest, head: string, base: string | undefined): void {
    if (base === undefined || !conflictsSentBack(db, pr.url)) return;
    const name = pullRequestName(pr.url);
    // A rebase merge replays the branch without its merge commit, which would conflict again.
    if (mergeMethod(db, pr.url) === "rebase") {
      if (!conflictNotSent.has(pr.id)) say(`Task ${pr.taskId}: ${name} conflicts with its base, and its repository merges by rebase: its agent is not sent back`);
      conflictNotSent.add(pr.id);
      return;
    }
    const result = sendBackForConflict(db, pr.id, head, conflictAnswer(pr.url, head, base));
    if (result.sent) say(`Task ${pr.taskId}: ${name} conflicts with its base at ${shortHash(head)}: agent sent back to merge it in (ask ${result.label})`);
  }

  // What became of the resolution asked of a task's agent at this approval (ADR 0009,
  // task 104): "waiting" while its agent has not finished (running, Doing or Ready),
  // "handed back" once its task is in Attention on a hand-back (any open ask is newer
  // than the answer that sent it, since that answer closed the one before), else why
  // the agent did not hand back a resolution: it asked something else (left open), the
  // task failed, or it was paused.
  function resolutionOutcome(pr: PullRequest): "waiting" | "handed back" | { notHandedBack: string } {
    if (agents.has(pr.taskId)) return "waiting";
    const task = getTask(db, pr.taskId);
    if (task.state === "failed") return { notHandedBack: `the task failed${task.failureReason ? ` (${task.failureReason})` : ""}` };
    if (task.state !== "attention") return "waiting";
    const ask = openAskFor(db, pr.taskId);
    if (ask === undefined) return { notHandedBack: "the task was paused" };
    if (ask.kind !== "handback") return { notHandedBack: `it asked a question instead, left open for you (ask ${pr.taskId}-${ask.seq})` };
    return "handed back";
  }

  // The agent sent to resolve the conflicts of the head of its queue has pushed nothing:
  // its head is still `head`, the approved commit. Returns true when that is settled
  // here: waiting while its agent has not finished, or the approval dismissed because it
  // did not hand back, or handed back with the conflict still there. False once it has
  // handed back and GitHub no longer says it conflicts (the base moved): the approved
  // commit then merges as any other.
  function unresolved(pr: PullRequest, head: string, conflicting: boolean): boolean {
    const name = pullRequestName(pr.url);
    const outcome = resolutionOutcome(pr);
    if (typeof outcome === "object") {
      dismiss(pr, head, `its agent did not hand back a resolution of ${name}: ${outcome.notHandedBack}`);
    } else if (outcome === "waiting") {
      waitAtHead(pr, "resolving", RESOLVING);
    } else if (conflicting) {
      dismiss(pr, head, `its agent handed back, but ${name} still conflicts with its base at ${shortHash(head)}, the commit approved: no resolution was pushed`);
    } else {
      return false;
    }
    return true;
  }

  // The head of a pull request whose agent was sent to resolve its conflicts moved to
  // `head`, a commit the agent pushed on `approved`: once the agent has
  // finished, the resolution is checked and the approval carried to it, or dismissed
  // with the reason (ADR 0009, decision 5, task 104): the agent did not hand back, the
  // new head is not one merge commit of the base on the approved commit, or it differs from git's automatic merge of its parents outside the files
  // git reports as conflicted. Until the agent has finished, it waits. Returns git's
  // failure, said like gh's and tried again on the next round.
  async function checkResolution(pr: PullRequest, approved: string, head: string, base: string | undefined): Promise<string | undefined> {
    const name = pullRequestName(pr.url);
    const outcome = resolutionOutcome(pr);
    if (typeof outcome === "object") {
      dismiss(pr, approved, `its agent did not hand back a resolution of ${name}: ${outcome.notHandedBack}`);
      return undefined;
    }
    if (outcome === "waiting" || base === undefined) {
      waitAtHead(pr, "resolving", RESOLVING);
      return undefined;
    }
    const task = getTask(db, pr.taskId);
    const dir = task.dir ?? process.cwd();
    const repo = await repositoryOf(dir);
    if (repo === undefined) {
      dismiss(pr, approved, `the resolution of ${name} cannot be checked: ${dir} is not in a git repository`);
      return undefined;
    }
    let wrong: string | undefined;
    let difference: ResolutionDifference | undefined;
    try {
      wrong = await resolutionShape(repo.root, head, approved, base);
      if (wrong === undefined && !stopping) difference = await resolutionDifference(repo.root, head);
    } catch (err) {
      return `git in ${repo.root}: ${(err as Error).message}`;
    }
    if (stopping) return undefined;
    if (wrong !== undefined) {
      dismiss(pr, approved, `the resolution of ${name} is not one merge commit of ${base} on ${shortHash(approved)}, the commit approved: ${wrong}`);
    } else if (difference!.outside.length > 0) {
      dismiss(pr, approved, outsideConflictReason(pr.url, head, difference!));
    } else if (carryApproval(db, pr.id, approved, head, base, difference!.conflicted)) {
      waitingFor.delete(pr.id);
      say(`Task ${pr.taskId}: resolution of ${name} accepted, merge commit ${shortHash(head)} of ${base} on ${shortHash(approved)}: the approval is carried to it`);
    }
    return undefined;
  }

  // Dismiss the approval of a pull request at the head of its queue whose checks are still
  // running `merge.checks-time-limit` minutes after it first waited for them alone (ADR 0009, task
  // 104), the time recorded on its row so a restart keeps it. Returns true when dismissed.
  function checksTimedOut(pr: PullRequest, head: string, pending: string[]): boolean {
    const since = startChecksWait(db, pr.id, head);
    const minutes = checksTimeLimitMinutes(db, pr.url);
    if (since === undefined || Date.now() - Date.parse(since) < minutes * 60_000) return false;
    dismiss(
      pr,
      head,
      `checks on ${pullRequestName(pr.url)} have not finished ${minutes} minutes after it reached the head of its queue, at ${shortHash(head)} (${pending.join(", ")})`,
    );
    return true;
  }

  // Read the comments on the lines and files of an open pull request when `review.comments`
  // is on for its repository, record them, and send the new ones to its task's agent once none
  // has appeared for `REVIEW_QUIET_MS`, as the CI nudge answers its open ask (a running agent
  // or a task with no open ask is passed over; they wait for a later round). With the setting
  // off, nothing is read, and the next read is a first one. A gh failure is said like the
  // pull request check's. Returns true when the comments were sent.
  // The pull requests whose last read of the comments failed, each said once when it fails
  // and once when it is read again.
  const commentsFailing = new Set<number>();
  async function reviewComments(pr: PullRequest): Promise<boolean> {
    if (!reviewCommentsOn(db, pr.url)) {
      commentsFailing.delete(pr.id);
      stopReadingReviewComments(db, pr.id);
      return false;
    }
    let threads;
    try {
      threads = await reviewThreads(pr.url, ghCalls.signal);
    } catch (err) {
      if (stopping) return false;
      if (!commentsFailing.has(pr.id)) {
        commentsFailing.add(pr.id);
        say(`Comments on ${pullRequestName(pr.url)} are not being read: ${(err as Error).message}`);
      }
      return false;
    }
    if (stopping) return false;
    if (commentsFailing.delete(pr.id)) say(`Comments on ${pullRequestName(pr.url)} are being read again`);
    const { first } = recordReviewComments(db, pr.id, threads);
    if (first) return false;
    if (agents.has(pr.taskId)) return false;
    const result = sendReviewComments(db, pr.id, options.reviewQuietMs ?? REVIEW_QUIET_MS, (told) => reviewCommentsAnswer(pr.url, told));
    if (!result.sent) return false;
    say(`Task ${pr.taskId}: ${result.comments} comment${result.comments === 1 ? "" : "s"} on ${pr.url} sent to its agent (ask ${result.label})`);
    for (const name of result.withdrawn) say(`Task ${pr.taskId}: approval of ${name} withdrawn: comments were sent to its agent`);
    return true;
  }

  const ghCalls = new AbortController();
  async function checkPullRequests(): Promise<void> {
    let failure: string | undefined;
    let answered = false;
    const heads = new Set(mergeQueues(db).map((queue) => queue[0]!.id));
    for (const id of waitingFor.keys()) if (!heads.has(id)) waitingFor.delete(id);
    for (const pr of openPullRequestsOfOpenTasks(db)) {
      let status;
      try {
        status = await pullRequestStatus(pr.url, ghCalls.signal);
      } catch (err) {
        if (stopping) return;
        failure ??= (err as Error).message;
        continue;
      }
      if (stopping) return;
      answered = true;
      const { state, head, base, failedChecks, pendingChecks, mergeable, conflicting } = status;
      if (recordPullRequestStatus(db, pr.id, { state, head, base })) notifyMerged(pr);
      if (state !== "open") {
        say(
          `Task ${pr.taskId}: pull request ${state === "merged" ? "merged" : "closed without merging"} (${pr.url})`,
        );
        // Whatever approval it has now: one given while GitHub was being asked is of a closed pull request too.
        if (state === "closed") dismiss(pr, null, `${pullRequestName(pr.url)} was closed without merging`);
        continue;
      }
      // Comments on its lines and files (slice 2 of main#248), before anything else: when they
      // are sent, the approval is withdrawn (no merge this round), and a CI nudge due too goes
      // out at the agent's next ask.
      if (await reviewComments(pr)) continue;
      if (stopping) return;
      if (pr.approvedHead !== null && head !== undefined && head !== pr.approvedHead) {
        if (pr.resolutionFrom === pr.approvedHead) {
          // Pushed by the agent sent to resolve its conflicts: checked, not a move.
          const gitFailure = await checkResolution(pr, pr.approvedHead, head, base ?? pr.base ?? undefined);
          if (stopping) return;
          failure ??= gitFailure;
          continue;
        }
        dismiss(
          pr,
          pr.approvedHead,
          `the head of ${pullRequestName(pr.url)} moved from ${shortHash(pr.approvedHead)}, the commit approved, to ${shortHash(head)}`,
        );
      }
      if (pr.approvedHead !== null && head === pr.approvedHead) {
        const name = pullRequestName(pr.url);
        if (failedChecks.length > 0) {
          // A conflict in the same round included: the failed check dismisses (ADR 0009).
          dismiss(
            pr,
            pr.approvedHead,
            `CI failed on ${name} at ${shortHash(head)}, the commit approved (${failedChecks.map((c) => c.name).join(", ")})`,
          );
        } else if (heads.has(pr.id) && pr.resolutionFrom === head && unresolved(pr, head, conflicting)) {
          continue;
        } else if (heads.has(pr.id) && conflicting) {
          resolveAtHead(pr, head, base ?? pr.base ?? undefined);
          continue;
        } else if (heads.has(pr.id)) {
          // `pr` was read before this round recorded the head: the same head means an earlier round saw it.
          const [kind, wait]: [MergeWait, string] | [undefined, undefined] =
            mergeable !== "mergeable"
              ? ["github", "GitHub has not said yet whether it can be merged"]
              : pendingChecks.length > 0
                ? ["checks", `checks are running (${pendingChecks.join(", ")})`]
                : pr.head !== head
                  ? [undefined, undefined] // First seen: merged on the next round at the earliest, and not worth a line.
                  : agents.has(pr.taskId)
                    ? ["agent", "its task's agent is running"]
                    : [undefined, undefined];
          if (kind === "checks" && !agents.has(pr.taskId)) {
            // Waiting for its checks alone: for `merge.checks-time-limit` minutes at most.
            if (!checksTimedOut(pr, head, pendingChecks)) waitAtHead(pr, kind, wait);
          } else if (kind !== undefined) {
            waitAtHead(pr, kind, wait);
          } else if (pr.head === head) {
            waitingFor.delete(pr.id);
            const ghFailure = await merge(pr, head);
            if (stopping) return;
            failure ??= ghFailure;
            continue;
          }
        }
      }
      // A conflict alone sends nobody back (ADR 0009, decision 6) unless `review.conflicts` is
      // on (task 412), and then only a pull request not approved: an approved one is resolved
      // at the head of its queue. Failed checks nudge first: the conflict is sent when no nudge is.
      if (head === undefined) continue;
      // An agent that has just asked may still be running: answering now would start
      // a second run on its session before the first is gone. The next round nudges.
      if (agents.has(pr.taskId)) continue;
      const conflict = conflicting && pr.approvedHead === null;
      if (failedChecks.length === 0) {
        if (conflict) sendBackConflict(pr, head, base ?? pr.base ?? undefined);
        continue;
      }
      const limit = ciNudgeLimit(db, pr.url);
      const result = nudgeForFailedChecks(db, pr.id, head, (n) => ciFailureAnswer(pr.url, head, failedChecks, n, limit));
      const names = failedChecks.map((c) => c.name).join(", ");
      if (result.nudged) {
        say(`Task ${pr.taskId}: CI failed on ${pr.url} (${names}), agent nudged (${result.nudge} of ${limit}, ask ${result.label})`);
      } else if (result.reason === "limit-reached" && !leftFailing.has(pr.id)) {
        leftFailing.add(pr.id);
        say(`Task ${pr.taskId}: CI still failing on ${pr.url} (${names}), not nudged again (${limit === 0 ? "ci.nudges is 0" : `${limit} of ${limit}`})`);
      }
      if (!result.nudged && conflict) sendBackConflict(pr, head, base ?? pr.base ?? undefined);
    }
    if (failure !== undefined && !ghFailing) {
      ghFailing = true;
      say(`Pull requests are not being checked: ${failure}`);
    } else if (failure === undefined && answered && ghFailing) {
      ghFailing = false;
      say("Pull requests are being checked again");
    }
  }

  // Its own timer, apart from the poll, so a slow gh never delays starting an
  // agent; one round at a time. The first round runs at start: merges made while
  // the daemon was stopped are seen at once.
  // A round asked for while one runs (`checkNow`) runs right after it: the running
  // one may have read the pull requests before the new one was registered.
  let checking: Promise<void> | undefined;
  let checkAgain = false;
  function checkTick(): void {
    if (checking !== undefined || stopping) return;
    checking = checkPullRequests()
      .catch((err) => say(`Pull request check failed: ${(err as Error).message}`))
      .finally(() => {
        checking = undefined;
        if (checkAgain) {
          checkAgain = false;
          checkTick();
        }
      });
  }
  // A pull request just registered is checked at once (task 396): its head, which the
  // Approve button needs, is known in seconds rather than at the next timed round.
  function checkNow(): void {
    if (checking !== undefined) checkAgain = true;
    else checkTick();
  }

  // Wake each lead that waits for its slices and has one that asked (ADR 0010, decision
  // 10): its `waiting` ask is answered with the events, and the claim below resumes it.
  // Not while its agent has not exited: its size is kept at its run's end, and the wake
  // compares it with its limit (task 238); the claim would wait for that exit anyway.
  function wakeLeads(): void {
    for (const id of leadsToWake(db)) {
      if (agents.has(id)) continue;
      const woken = wakeLead(db, id, leadWakeAnswer, conversationLimitLine, freshSessionLine);
      if (woken !== undefined) say(`Task ${id}: woken with ${woken.events.length} event(s) of its slices (ask ${woken.label})`);
      if (woken?.fresh !== undefined) say(`Task ${id}: its wake-up is cold, so it starts a new session`);
      if (woken?.limit !== undefined) say(`Task ${id}: its conversation, ${woken.limit.tokens} tokens, is over its limit of ${woken.limit.limit}: told so`);
    }
    // A lead that waits for the developer on a question or a plan of its own, with `lead.side-wake`
    // on: woken beside that ask, which stays open (task 498); the claim below takes it as a side run.
    for (const id of leadsToSideWake(db)) {
      if (agents.has(id)) continue;
      const woken = sideWakeLead(db, id, sideWakeMessage, sideWakeLine);
      if (woken !== undefined) say(`Task ${id}: woken with ${woken.events.length} event(s) of its slices beside its own ask ${woken.label}, which stays open`);
    }
  }

  // The hold the last poll saw, to say once when it begins and ends in the daemon's log.
  let heldOn: number | undefined;
  let thresholdOn: number | undefined;
  async function poll(): Promise<void> {
    // The limit and keep-awake are read each time: lowering the limit stops no running agent,
    // fewer are started until the count is under it.
    const limit = readLimit();
    if (limit !== maxAgents) {
      maxAgents = limit;
      say(`Up to ${limit} agent${limit === 1 ? "" : "s"} at the same time now`);
      publish();
    }
    keepAwake.update(agents.size);
    if (!stopping) closeMergedTasks();
    if (!stopping) wakeLeads();
    if (!stopping) settleWaitingRetries();
    if (!stopping) tellRunningAgents();
    // Fill the free places. One launch at a time, so two worktrees are never
    // being added to the same repository at once.
    // While a window's share is at or over the level 2 or 3 of its thresholds (the second and third
    // numbers of `usage.hold-at`, `usage.hold-at-weekly`, read live, default 100: never), every start is held as on a
    // limit, answers and retries included, until the window resets; at level 2 agents at work
    // finish their turn, at level 3 each is stopped at once (task 345). Told once, when it begins.
    for (const { hold: h, created } of recordLevelHolds(db)) {
      if (!created || h.kind === "limit" || h.kind === "threshold") continue;
      const share = holdShare(db, h);
      const what = h.kind === "stop" ? "every agent at work is stopped and no task starts or resumes" : "no task starts or resumes";
      say(`The ${h.name} window is at ${share ?? "?"}%: ${what} until ${h.until}`);
      markHoldTold(db, h.id);
      notify(plainNotification({ event: "hold", ...levelNotification({ ...h, kind: h.kind }, share), pageUrl: page?.url, screen: "/status" }));
    }
    if (!stopping && stopHold(db) !== undefined) for (const a of agents.values()) a.stopForHold();
    // While a limit of the subscription is held, or a level 2 or 3 of a window's thresholds, nothing starts or
    // resumes, whatever the limit of agents: those at work go on. Not "nothing to claim": held
    // tasks are no quiet.
    const hold = activeHold(db);
    if (hold?.id !== heldOn) {
      if (hold !== undefined) say(`Holding every start on the ${hold.name} ${hold.kind === "limit" ? "limit" : "window"} until ${hold.until}`);
      else say("The hold has ended: tasks start again");
      heldOn = hold?.id;
    }
    // While a window's share is at or over its threshold (`usage.hold-at`, `usage.hold-at-weekly`,
    // read live), no task never started starts until the window resets; answers, retries and
    // interrupted tasks go on (decision 6 of the Brief of cost-tracking#119). Each told once.
    // A window an agent at work reported rejected waits for that run's end: ending on the limit,
    // it records the limit's hold, told once; else the next poll holds it on its threshold.
    const waiting = new Set([...agents.values()].flatMap((a) => [...a.rejected]));
    const thresholds = recordThresholdHolds(db, new Date(), waiting);
    for (const { hold: h, created } of thresholds) {
      if (!created) continue;
      const share = holdShare(db, h);
      say(`The ${h.name} window is at ${share ?? "?"}%: no new task starts until ${h.until}`);
      markHoldTold(db, h.id);
      notify(plainNotification({ event: "hold", ...thresholdNotification(h, share), pageUrl: page?.url, screen: "/status" }));
    }
    const threshold = thresholds[0]?.hold;
    if (threshold?.id !== thresholdOn) {
      if (threshold === undefined) say("The threshold hold has ended: new tasks start again");
      thresholdOn = threshold?.id;
    }
    let nothingToClaim = false;
    while (!stopping && hold === undefined && agents.size + settingUp.size + waitingToRetry.size < maxAgents) {
      const dirs = [...agents.values(), ...waitingToRetry.values()].flatMap((a) => (a.busyDir === undefined ? [] : [a.busyDir]));
      // A task whose agent has not exited yet, answered meanwhile, waits for it.
      const task = claimNextReadyTask(
        db,
        { dirs, defaultDir: process.cwd(), running: [...agents.keys(), ...settingUp.keys()] },
        // Nor while a window waiting for its run's end is over its threshold: no row, nothing told yet.
        { neverStarted: threshold === undefined && !waitingOverThreshold(db, waiting) },
      );
      if (task === undefined) {
        nothingToClaim = true;
        break;
      }
      await launch(task);
    }
    // Tasks held by a threshold are no quiet either.
    checkQuiet(nothingToClaim && threshold === undefined);
    if (!stopping) await cleanUpWorktrees();
  }

  // One poll at a time: a poll that waits on git must not overlap the next.
  let polling: Promise<void> | undefined;
  function tick(): void {
    if (polling !== undefined) return;
    polling = poll().finally(() => {
      polling = undefined;
    });
  }

  tick();
  const timer = setInterval(tick, pollMs);
  checkTick();
  const checkTimer = setInterval(checkTick, options.pullRequestCheckMs ?? 60_000);

  let stopped: Promise<void> | undefined;
  const daemon: Daemon = {
    port: endpoint.port,
    pageUrl: page?.url,
    stop() {
      stopped ??= (async () => {
        stopping = true;
        clearInterval(timer);
        clearInterval(checkTimer);
        for (const { timer } of waitingToRetry.values()) clearTimeout(timer);
        waitingToRetry.clear();
        ghCalls.abort();
        await checking;
        await polling?.catch(() => undefined);
        // A set-up still running is killed; its task is interrupted, to run it again.
        for (const s of settingUp.values()) s.abort.abort();
        await Promise.all([...settingUp.values()].map((s) => s.done));
        await Promise.all(
          [...agents.values()].map(async ({ child, finished }) => {
            child.kill("SIGTERM");
            const force = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
            await finished;
            clearTimeout(force);
          }),
        );
        await telegram?.close();
        telegramWatch.close();
        keepAwake.close();
        browserNotices.close();
        await page?.close();
        await endpoint.close();
        removeDaemonInfo(home);
        rmSync(pidFile, { force: true });
        try {
          removeEntry(process.pid);
        } catch {
          // Left behind, it is known for dead once this process is gone.
        }
        db.close();
        say("Stopped");
      })();
      return stopped;
    },
  };
  return { daemon };
}
