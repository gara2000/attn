#!/usr/bin/env node
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PHONE_USAGE, phoneCommand } from "./phone-command.js";
import {
  isAgentHome,
  addDoc,
  addProject,
  archiveProject,
  DocBodyError,
  DocFolderError,
  docName,
  DocTitleError,
  DocTitleTakenError,
  type Doc,
  editDoc,
  getDoc,
  listDocs,
  ProjectHasDocsError,
  removeDoc,
  UnknownDocError,
  TaskDocFolderError,
  DocOtherProjectError,
  HandBackDocMoveError,
  BackupFailedError,
  NewerStoreError,
  SchemaStepRefusedError,
  tellTask,
  noteTask,
  HumanTaskTellError,
  NotHumanNoteError,
  type Decision,
  type Picks,
  PicksError,
  askLabel,
  findAskId,
  parseAskLabel,
  closeTask,
  countOpenTasks,
  approvePullRequest,
  linkPullRequest,
  PullRequestUrlError,
  TaskClosedError,
  withdrawApproval,
  ApprovalRefusedError,
  pullRequestName,
  shortHash,
  waitsToMerge,
  waitsForLead,
  tasksWithLead,
  leadWaits,
  leadsWaiting,
  mergeQueuePlaces,
  queuePlaceWords,
  type QueuePlace,
  createTask,
  DefaultProjectError,
  EmptyMessageError,
  editTask,
  heldBy,
  listDependencies,
  listDependents,
  listHeld,
  SelfDependencyError,
  DependencyCircleError,
  TaskTypeFixedError,
  TaskDirFixedError,
  TaskTypeRequiredError,
  TypeNeedsRepositoryError,
  UnknownTaskTypeError,
  TASK_TYPES,
  type TaskRef,
  flowStats,
  claudeUsage,
  activeHold,
  holdShare,
  liftHold,
  shownHold,
  thresholdHold,
  type Hold,
  taskUsage,
  usageText,
  usageSummary,
  leadStats,
  NotALeadError,
  type LeadStats,
  type WaitFigures,
  type PhaseRounds,
  USAGE_DAYS,
  costText,
  tokensText,
  type UsageSummary,
  type UsageTotals,
  type ClaudeLimit,
  type AskKind,
  type FlowStats,
  EmptyDescriptionError,
  EmptyModelError,
  getTask,
  listAsksForTask,
  listConversation,
  listAttachments,
  triageSeenCounts,
  listPullRequests,
  compareWaiting,
  listOpenAsks,
  listPaused,
  NoAgentWorkingError,
  type PausedTask,
  requestPause,
  listProjects,
  MAX_TASK_TITLE,
  taskName,
  type Task,
  TaskTitleError,
  UnknownAskKindError,
  listTasks,
  moveTask,
  openDatabase,
  ProjectAlreadyArchivedError,
  ProjectArchivedError,
  ProjectExistsError,
  ProjectHasOpenTasksError,
  ProjectHasTasksError,
  ProjectNameError,
  ProjectNotArchivedError,
  readyTask,
  backlogTask,
  TaskNotBackloggableError,
  removeProject,
  renameProject,
  restoreProject,
  retryTask,
  reopenTask,
  openAskFor,
  sideRunAsk,
  LeadAnsweringSlicesError,
  sameboardHome,
  databasePath,
  TaskAlreadyClosedError,
  DEFAULT_PRIORITY,
  UnknownPriorityError,
  checkPriority,
  priorityLabel,
  priorityRank,
  type Priority,
  TaskAlreadyInProjectError,
  TaskDoingError,
  TaskNotFailedError,
  TaskNotClosedError,
  TypeGoneError,
  TaskNotInBacklogError,
  TaskIsClosedError,
  UnknownAskError,
  UnknownProjectError,
  UnknownTaskError,
  WorkingDirectoryError,
  article,
  listSettings,
  newTaskState,
  originText,
  RepositoryNameError,
  repositoryName,
  SETTING_OPTIONS,
  SettingLevelError,
  settingOption,
  type SettingPlace,
  settingValue,
  SettingValueError,
  setSetting,
  confirmationFor,
  ConfirmationNeededError,
  taskPermissions,
  permissionsText,
  UnknownSettingError,
  unsetSetting,
  valueText,
  listEntries as listSettingEntries,
  addedPermissions,
  taskMcpServers,
  taskRules,
  type ListEntry,
  entriesText,
  EntryPresentError,
  EntryAbsentError,
  HumanTaskModelError,
  HumanTaskHasModelError,
  HumanTaskNoAgentError,
  NotHumanTaskError,
  startTask,
  TaskHeldError,
  TaskNotReadyError,
} from "./core/index.js";
import {
  daemonLogPath,
  daemonVariables,
  type DaemonInfo,
  isAlive,
  maxAgentsFrom,
  MaxAgentsError,
  pagePortFrom,
  PagePortError,
  readDaemonInfo,
  readPageKey,
  keyedAddress,
} from "./daemon/control.js";
import type { AwakeState } from "./daemon/awake.js";
import { type DaemonEntry, listEntries, readEntry, sameStore } from "./daemon/registry.js";
import { startDaemon } from "./daemon/index.js";
import { previewInstructions } from "./daemon/instructions.js";
import { holdText, holdTime, thresholdLine } from "./daemon/messages.js";
import { fillUsageFromLogs, type LogFill } from "./daemon/usage-logs.js";
import { attachedLine, confinementLines, isAutomaticAnswer, isSideWake, TRY_TASK_DESCRIPTION, TRY_TASK_TITLE } from "./daemon/messages.js";
import { hasCommit, repositoryOf } from "./daemon/git.js";
import { createRenderer, formatBlock, isRunStart } from "./core/watch.js";
import { versionString } from "./version.js";
import { checkPrerequisites, line as checkLine, type Check } from "./daemon/prerequisites.js";
import { env, ignoredOldVariables } from "./core/env.js";
import { APPROVED } from "./core/approval.js";
import { confirmByTyping } from "./confirm.js";
import {
  addCustomType,
  customHandsBackText,
  customType,
  CustomTypeError,
  editCustomType,
  listTypes,
  typeLabelFor,
  typeNames,
  removeCustomType,
  type CustomType,
  type CustomTypeChange,
  type Phase,
} from "./core/custom-types.js";
import { deliverableName, HUMAN_HANDS_BACK, isHuman, taskType } from "./core/task-types.js";

const WELCOME = `A local task workspace for you and your Claude Code agents: your tasks and theirs on one board.
  sameboard try  in a git repository: a first task, and the page it runs on
  sameboard doctor
                                  what sameboard needs on this machine, and what is missing
  sameboard --help
                                  every command
${confinementLines("")}`;
const TRY_USAGE = "Usage: sameboard try [--no-open] [--model <name>] [--skip-checks]\n";

const helpText = (types: string): string => `Usage:
  sameboard try [--no-open] [--model <name>] [--skip-checks]
                                  In a git repository: check what sameboard needs,
                                  start the daemon if none runs, and create one
                                  task asking an agent what the repository is, how
                                  to build and test it, and what to do next; open
                                  the page on it (--no-open: do not)
  sameboard task create [--backlog | --ready] [--project <name>] [--dir <path>] [--model <name>] [--depends-on <id>,<id>] --type <name> [--title "<title>"] [--priority <level>] "<description>"
  sameboard task create [--backlog | --ready] [--project <name>] [--dir <path>] [--model <name>] [--depends-on <id>,<id>] --type <name> [--title "<title>"] [--priority <level>] --file <path>
                                  Create a task in the project <name> (default:
                                  the default project); its agent works in <path>
                                  (default: the current directory) on the model
                                  <name>, as Claude Code understands it (default:
                                  from sameboard config, else Claude Code's own). --file
                                  reads the description from a file (--file -:
                                  from standard input) instead of the command line.
                                  --backlog creates it waiting, --ready Ready;
                                  default: sameboard config's task.start, else Ready.
                                  --priority gives it its priority: highest,
                                  high, medium, low or lowest (default: medium).
                                  --depends-on names the tasks it depends on:
                                  Ready, it is held (not started) until each of
                                  them is Done, then starts by itself.
                                  --type gives it its type, required, which
                                  chooses its agent's routine and what it hands
                                  back (${types}; builder: a pull request,
                                  in a git repository; human: a task you work
                                  yourself, which no agent starts and which
                                  takes no --model).
                                  --title names it on the board and in lists
                                  (one line, at most ${MAX_TASK_TITLE} characters); default:
                                  the first line of its description, cut
  sameboard task list [--all] [--project <name>] [--min-priority <level>] [--sort priority] [--mine | --agents]
                                  List open tasks of every active project, shown
                                  as <project>#<number> (--all: closed tasks and
                                  archived projects too; --project: that
                                  project's only; --min-priority: that
                                  priority and above only; --sort priority:
                                  highest first, then oldest; --mine: only the
                                  tasks you work yourself, of type human;
                                  --agents: only the agents' tasks)
  sameboard task show <task-id>
                                  Show a task: its details, full description, and
                                  its conversation: every ask with its answer,
                                  your messages, and the agent's notes
  sameboard task tell <task-id> "<text>"
  sameboard task tell <task-id> --file <path>
  sameboard task tell <task-id> --now "<text>" | --file <path>
  sameboard task tell <task-id> --pick <n>,<n>,… | --recommended ["<comment>" | --file <path>]
                                  Tell a task something (--file -: from standard
                                  input). Waiting on a question, it is the answer
                                  and the agent resumes; paused, it resumes the
                                  agent; with its agent at work,
                                  the agent gets it when its current action ends;
                                  otherwise it is kept and given to the agent at
                                  its next run, starting nothing by itself. A
                                  closed task refuses it. --now stops what a
                                  working agent is doing and hands it the message
                                  at once; with no agent working it changes nothing.
                                  When the question has decisions (see ask show),
                                  --pick answers with one option number per
                                  decision, in order, and --recommended with
                                  every recommended option
  sameboard task note <task-id> "<text>"
                                  Write a note on a task you work yourself (type
                                  human), kept in its conversation; it changes
                                  nothing else. A closed task refuses it, and an
                                  agent's task too: tell its agent with task tell
  sameboard task pause <task-id>
                                  Stop a working agent; its task waits in Attention
                                  until you tell it something, which resumes it
  sameboard task approve <task-id> [--pr <number>]
                                  Approve the task's open pull request at the head
                                  commit sameboard last saw, whose short hash is
                                  printed (--pr: which one, when it has several).
                                  Its task then no longer waits for you. Refused
                                  while its agent works (a human task's is
                                  approved in Doing too), and until a head is known.
                                  A message to the task withdraws it; a new commit
                                  or a close without merging dismisses it
  sameboard task unapprove <task-id> [--pr <number>]
                                  Withdraw that approval
  sameboard task ready <task-id>
                                  Release a backlog task: set it Ready. A human
                                  task you started goes back from Doing to Ready
  sameboard task start <task-id>
                                  Start a Ready human task, one you work
                                  yourself: set it Doing (the daemon starts
                                  every other type). One in the Backlog is made
                                  Ready and started in one move. Refused while
                                  it is held
  sameboard task backlog <task-id>
                                  Put a task back to the Backlog: a Ready task
                                  never started, or a human task in Doing
  sameboard task link <task-id> <pull request's address>
                                  Link a pull request of yours to an open human
                                  task: sameboard follows it as an agent's, you approve
                                  it, the daemon merges it and its merge closes the
                                  task. There is no unlink: close a wrong one on GitHub
  sameboard task move <task-id> <project>
                                  Move a task, in any state, to another project
  sameboard task edit <task-id> [--model <name> | --default-model] [--description "<text>" | --description-file <path>]
                       [--depends-on <id>,<id> | --no-depends-on] [--type <name>]
                       [--title "<title>" | --no-title] [--dir <path>] [--priority <level>]
                                  Change the model of an open task (--default-model:
                                  back to sameboard config's, else Claude Code's own);
                                  it is used from the task's next run, a running
                                  agent keeps the one it started on. Change its
                                  description (--description-file -: from
                                  standard input); an agent reads it when the
                                  task first starts, a started one keeps its own.
                                  --depends-on replaces the tasks it depends on,
                                  --no-depends-on clears them; a task that has
                                  already started is never held. --type changes
                                  its type, only until the task first starts. --title changes its title,
                                  --no-title removes it, at any time. --dir changes
                                  the directory its agent works in, only while it
                                  is in the Backlog, or Ready and never started
  sameboard task close <task-id> [--drop]
                                  Close a task as done (--drop: as dropped); a
                                  human task closes from Doing too
  sameboard task retry <task-id> [--fresh]
                                  Put a failed task back to work, resuming its
                                  session (--fresh: start over in a new one)
  sameboard task reopen <task-id>
                                  Bring a done or dropped task back: in
                                  attention on the ask it was closed on, else
                                  paused, to resume its session; in the Backlog
                                  if its agent never ran. Names the tasks that
                                  depend on it and are held again
  sameboard task watch <task-id> [--all] [--follow]
                                  Follow what a task's agent does, as it
                                  happens: its text, its actions, how each run
                                  ends. Starts at the task's last run (--all:
                                  the first), exits when the task is not
                                  working (--follow: stay open and wait for the
                                  next run). Ctrl-C leaves it; it only reads
  sameboard ask list [--kind <kind>] List the questions agents are waiting on, and
                                  the tasks you paused (--kind: only question,
                                  plan or handback)
  sameboard ask show <ask>      Show one ask (e.g. 3-1): its task, the question,
                                  and your answer
  sameboard project add <name>  Create a project (lowercase letters, digits and
                                  hyphens, up to 32)
  sameboard project list [--all]
                                  List projects and their open tasks (--all:
                                  archived ones too)
  sameboard project rename <name> <new-name>
                                  Rename a project
  sameboard project archive <name>
                                  Hide a project with no open task, keeping it
  sameboard project restore <name>
                                  Make an archived project active again
  sameboard project remove <name>
                                  Delete a project that has no task and no doc
  sameboard doc add --title "<title>" [--project <name> [--folder <name>] | --task <task-id>] --file <path>
                                  Add a doc from a file (--file -: from standard
                                  input) to a project's own docs (default: the
                                  default project), in a folder if given, or
                                  to a task
  sameboard doc list [--project <name> | --task <task-id>] [--folder <name>]
                                  List docs of every active project (--project:
                                  that project's, its tasks' included; --task:
                                  that task's), a project's own grouped by
                                  folder (--folder: that folder's only)
  sameboard doc show <doc-id>   Show a doc: its title, where it belongs, who
                                  last wrote it, and its text
  sameboard doc edit <doc-id> [--title "<title>"] [--file <path>] [--folder <name> | --no-folder] [--task <task-id> | --no-task]
                                  Change a doc's title, its text, its folder
                                  (--no-folder: out of its folder), or several;
                                  --task moves it onto a task of its project,
                                  --no-task back among the project's own docs
  sameboard doc remove <doc-id>
                                  Delete a doc
  sameboard type add <name> [--instructions <file>] --phase "<title>" <file> [--phase "<title>" <file> …] --hands-back pull-request|doc [--doc-title "<title>"] --summary "<line>" [--icon <emoji>]
                                  Define a type of task of your own: its opening
                                  text and its phases, in the order given, each
                                  read once from its file; it hands back a pull
                                  request or a doc titled --doc-title
  sameboard type list           List the types: the built-in ones, then yours
  sameboard type show <name>    Show a type: its icon, summary, hand-back, and
                                  its opening text and phases in full
  sameboard type show <name> --instructions
                                  The instructions its agent gets, exactly, as
                                  in a worktree (a branch written sameboard/task-<id>)
  sameboard type edit <name> [--instructions <file>] [--phase "<title>" <file> …] [--hands-back pull-request|doc] [--doc-title "<title>"] [--summary "<line>"] [--icon <emoji>]
                                  Change what is given of a type of yours; the
                                  phases given replace them all
  sameboard type remove <name>  Delete a type of yours
  sameboard config list [--project <name>]
                                  Every option you can set for yourself (--project:
                                  for that project), with the value that acts
                                  and where it comes from
  sameboard config get <key> [--project <name>]
                                  One option's value and where it comes from
  sameboard config set <key> <value> [--project <name>]
                                  Set an option for yourself (--project: for that
                                  project); it acts from its next use, with no
                                  restart. Options: ${SETTING_OPTIONS.map((o) => o.key).join(", ")}
                                  (permissions full asks you to type yes after
                                  its warning; --yes confirms for a script).
                                  For a list (permissions.hosts, permissions.read,
                                  permissions.write), set ADDS one entry to the
                                  level's list, keeping the others
  sameboard config unset <key> [<entry>] [--project <name>]
                                  Remove a value you set: the next level's acts.
                                  For a list, <entry> removes that one entry;
                                  without it, the level's whole list goes
  sameboard doctor              Check what sameboard needs (Node 24, git, claude and
                                  its login, gh and its login, whether agents can
                                  run confined): one line each,
                                  exit 1 when a blocking one fails
  sameboard start [--max-agents <n>] [--skip-checks]
                                Start the daemon in the background; it runs
                                  agents on Ready tasks, up to <n> at the same
                                  time (default: SAMEBOARD_MAX_AGENTS, else 10;
                                  output: daemon.log in the data directory;
                                  web page on port SAMEBOARD_PORT, else 4747).
                                  It first runs the checks of sameboard doctor and
                                  refuses when a blocking one fails, unless
                                  --skip-checks
  sameboard stop                Stop the background daemon
  sameboard restart [--max-agents <n>] [--skip-checks]
                                  Stop the daemon, then start it again (or just
                                  start it when none runs): after an upgrade,
                                  to run the installed build; working tasks
                                  resume. It first runs the checks of sameboard
                                  doctor and, when a blocking one fails, stops
                                  nothing, unless --skip-checks
  sameboard stop --others       Stop every other sameboard daemon of yours on this
                                  machine, never the one of the store this shell
                                  uses; one with agents working is left running
  sameboard status              The data directory this shell uses (where
                                  task create puts a task), whether its daemon
                                  runs, its version, the web page's address,
                                  and how many open tasks are in each state
  sameboard status --all        Every sameboard daemon of yours running on this
                                  machine, one line each: its pid, when it
                                  started, its version, its store, its page and
                                  how many agents it is running. It only reads
  sameboard stats [--days <n>] [--project <name>]
                                  Where the time of tasks closed as done in the
                                  last <n> days (default 7) went: not started,
                                  the agent, waiting on you (by kind of ask),
                                  for every project or one. It only reads
  sameboard stats --lead <task-id>
                                  For a lead and its slices: how long their asks
                                  waited with the lead (time under a usage hold
                                  told apart) and with you, each slice's plan
                                  and hand-back rounds (sent back by the lead,
                                  corrected by you), and the lead's cost beside
                                  its slices'. It only reads
  sameboard usage               How much of your Claude subscription's limits is
                                  used (5-hour, weekly, Fable weekly) and when
                                  each resets, as your agents last reported it,
                                  and the hold on a limit reached, if any.
                                  It only reads
  sameboard usage --lift        Lift the hold on a limit reached: tasks start
                                  again at the daemon's next poll
  sameboard usage --from-logs   Give past tasks their usage from the logs the
                                  store keeps: the sessions with none recorded
                                  yet. Run by hand; run again, it adds nothing
  sameboard phone pair          Pair your phone with a Telegram bot of your own:
                                  asks for the bot's token (from @BotFather) when
                                  none is kept, then prints a one-time code to
                                  send to the bot; needs the daemon
  sameboard phone status        Whether a bot is set up and a phone paired, and
                                  the last code's state; never the token
  sameboard phone test          Send a test message to the paired phone
  sameboard phone remove        Forget the bot's token and the pairing, telling
                                  the paired chat
  sameboard daemon [--max-agents <n>] [--skip-checks]
                                  Run the daemon in the foreground (until Ctrl-C)
  sameboard --version           Print the version and the commit it was built from
`;

const TELL_USAGE = `Usage: sameboard task tell <task-id> "<text>"\n       sameboard task tell <task-id> --file <path>\n       sameboard task tell <task-id> --now "<text>" | --file <path>\n       sameboard task tell <task-id> --pick <n>,<n>,… | --recommended ["<comment>" | --file <path>]\n`;
const NOTE_USAGE = `Usage: sameboard task note <task-id> "<text>"\n`;
const SHOW_USAGE = `Usage: sameboard task show <task-id>\n`;
const ASK_SHOW_USAGE = `Usage: sameboard ask show <ask>\n`;
const CLOSE_USAGE = `Usage: sameboard task close <task-id> [--drop]\n`;
const PAUSE_USAGE = `Usage: sameboard task pause <task-id>\n`;
const APPROVE_USAGE = `Usage: sameboard task approve <task-id> [--pr <number>]\n`;
const UNAPPROVE_USAGE = `Usage: sameboard task unapprove <task-id> [--pr <number>]\n`;
const READY_USAGE = `Usage: sameboard task ready <task-id>\n`;
const START_USAGE = `Usage: sameboard task start <task-id>\n`;
const BACKLOG_USAGE = `Usage: sameboard task backlog <task-id>\n`;
const LINK_USAGE = `Usage: sameboard task link <task-id> <pull request's address>\n`;
const LIST_USAGE = "Usage: sameboard task list [--all] [--project <name>] [--min-priority <level>] [--sort priority] [--mine | --agents]\n";
const WATCH_USAGE = `Usage: sameboard task watch <task-id> [--all] [--follow]\n`;
const RETRY_USAGE = `Usage: sameboard task retry <task-id> [--fresh]\n`;
const REOPEN_USAGE = `Usage: sameboard task reopen <task-id>\n`;
const MOVE_USAGE = `Usage: sameboard task move <task-id> <project>\n`;
const EDIT_USAGE = `Usage: sameboard task edit <task-id> [--model <name> | --default-model] [--description "<text>" | --description-file <path>] [--depends-on <id>,<id> | --no-depends-on] [--type <name>] [--title "<title>" | --no-title] [--dir <path>] [--priority <level>]\n`;
const DOC_USAGE = `Usage:
  sameboard doc add --title "<title>" [--project <name> [--folder <name>] | --task <task-id>] --file <path>
  sameboard doc list [--project <name> | --task <task-id>] [--folder <name>]
  sameboard doc show <doc-id>
  sameboard doc edit <doc-id> [--title "<title>"] [--file <path>] [--folder <name> | --no-folder] [--task <task-id> | --no-task]
  sameboard doc remove <doc-id>
`;
const TASK_USAGE = `Usage:
  sameboard task create [--backlog | --ready] [--project <name>] [--dir <path>] [--model <name>] [--depends-on <id>,<id>] --type <name> [--title "<title>"] [--priority <level>] "<description>" | --file <path>
  sameboard task list [--all] [--project <name>] [--min-priority <level>] [--sort priority] [--mine | --agents]
  sameboard task show <task-id>
  sameboard task tell <task-id> [--now] "<text>" | --file <path>
  sameboard task tell <task-id> --pick <n>,<n>,… | --recommended ["<comment>" | --file <path>]
  sameboard task note <task-id> "<text>"
  sameboard task pause <task-id>
  sameboard task approve <task-id> [--pr <number>]
  sameboard task unapprove <task-id> [--pr <number>]
  sameboard task ready <task-id>
  sameboard task start <task-id>
  sameboard task backlog <task-id>
  sameboard task link <task-id> <pull request's address>
  sameboard task move <task-id> <project>
  sameboard task edit <task-id> [--model <name> | --default-model] [--description "<text>" | --description-file <path>] [--depends-on <id>,<id> | --no-depends-on] [--type <name>] [--title "<title>" | --no-title] [--dir <path>] [--priority <level>]
  sameboard task close <task-id> [--drop]
  sameboard task retry <task-id> [--fresh]
  sameboard task reopen <task-id>
  sameboard task watch <task-id> [--all] [--follow]
`;
const ASK_USAGE = `Usage:
  sameboard ask list [--kind <kind>]
  sameboard ask show <ask>
`;

// The subcommands of `sameboard task`, `sameboard ask` and `sameboard phone`, with the usage printed for a missing or unknown one.
const GROUPS: Record<string, { subcommands: string[]; usage: string }> = {
  task: { subcommands: ["create", "list", "show", "tell", "note", "pause", "approve", "unapprove", "ready", "start", "backlog", "link", "move", "edit", "close", "retry", "reopen", "watch"], usage: TASK_USAGE },
  ask: { subcommands: ["list", "show"], usage: ASK_USAGE },
  phone: { subcommands: ["pair", "status", "test", "remove"], usage: PHONE_USAGE },
};

// The commands that moved under `task` and `ask`, with the form that replaces each.
const MOVED: Record<string, string> = {
  create: "task create",
  tasks: "task list",
  show: "task show",
  ready: "task ready",
  move: "task move",
  close: "task close",
  retry: "task retry",
  asks: "ask list",
  answer: "task tell",
};
const TYPE_USAGE = `Usage:
  sameboard type add <name> [--instructions <file>] --phase "<title>" <file> [--phase "<title>" <file> …] --hands-back pull-request|doc [--doc-title "<title>"] --summary "<line>" [--icon <emoji>]
  sameboard type list
  sameboard type show <name> [--instructions]
  sameboard type edit <name> [--instructions <file>] [--phase "<title>" <file> …] [--hands-back pull-request|doc] [--doc-title "<title>"] [--summary "<line>"] [--icon <emoji>]
  sameboard type remove <name>
`;
const PROJECT_USAGE = `Usage:
  sameboard project add <name>
  sameboard project list [--all]
  sameboard project rename <name> <new-name>
  sameboard project archive <name>
  sameboard project restore <name>
  sameboard project remove <name>
`;

const CONFIG_USAGE = `Usage:
  sameboard config list [--repo <owner/repo> | --project <name>]
  sameboard config get <key> [--repo <owner/repo> | --project <name>]
  sameboard config set <key> <value> [--repo <owner/repo> | --project <name>] [--yes] [--level <n>]
  sameboard config unset <key> [<entry>] [--repo <owner/repo> | --project <name>]
For a list (permissions.hosts, permissions.read, permissions.write), set adds one
entry to the level's list and unset <key> <entry> removes one.
For levels (usage.hold-at, usage.hold-at-weekly), set takes the numbers separated by
commas, or one number with --level <n> to change that level alone.
`;
const STATS_USAGE = `Usage: sameboard stats [--days <n>] [--project <name>]\n       sameboard stats --lead <task-id>\n`;

/** The refusal of a command that opens the store when ATTN_HOME is set without SAMEBOARD_HOME. */
function oldHomeRefusal(): string {
  return `ATTN_HOME is no longer read: this command would use ${sameboardHome()} instead of ${process.env.ATTN_HOME}; set SAMEBOARD_HOME to the same value (export SAMEBOARD_HOME=${shellWord(process.env.ATTN_HOME!)}).\n`;
}

/** A length of time in its two largest units, down to seconds: `3 h 12 min`, `4 min`, `42 s`. */
function duration(ms: number): string {
  let left = Math.round(ms / 1000);
  const parts: string[] = [];
  for (const [unit, size] of [["d", 86400], ["h", 3600], ["min", 60], ["s", 1]] as const) {
    const n = Math.floor(left / size);
    left -= n * size;
    if (parts.length === 1 || n > 0) parts.push(n > 0 ? `${n} ${unit}` : "");
    if (parts.length === 2) break;
  }
  return parts.filter((p) => p !== "").join(" ") || "0 s";
}

/** Rows as a table: columns padded to their widest cell, two spaces apart, no trailing spaces. */
function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd() + "\n").join("");
}

const KIND_NAMES = { plan: "plan approval", handback: "hand-back", question: "question", waiting: "waiting" } as const;

const USAGE_USAGE = `Usage: sameboard usage [--lift | --from-logs]\n`;

/**
 * The line that says a hold acts, for `sameboard status` and `sameboard usage`: the limit's, else a
 * threshold's (`shownHold`), with its share now (`share`); empty with none.
 */
function holdLines(hold: Hold | undefined, share: number | undefined, now: Date = new Date()): string {
  if (hold === undefined) return "";
  const what =
    hold.kind === "threshold"
      ? "no new task starts until then; answers and retries go on"
      : hold.kind === "turns"
        ? "no task starts or resumes until then; agents at work finish their turn"
        : hold.kind === "stop"
          ? "agents at work are stopped and no task starts or resumes until then"
          : "no task starts until then";
  return `${holdText(hold, share, now)} (since ${holdTime(hold.since, now)}): ${what}. To lift it: sameboard usage --lift\n`;
}

/** The hold `sameboard status` and `sameboard usage` say, as `holdLines` takes it. */
function holdOf(db: ReturnType<typeof openDatabase>): [Hold | undefined, number | undefined] {
  const hold = shownHold(db);
  return [hold, hold === undefined ? undefined : holdShare(db, hold)];
}

/** What `sameboard usage --from-logs` prints. */
function logFillText(f: LogFill): string {
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const skipped = `Passed over: ${n(f.skipped, "log")} (of a task not in the store, or with no result line), ${n(f.unreadable, "unreadable line")}.\n`;
  if (f.rows === 0) {
    return `Nothing to add: ${n(f.alreadyDone, "session")} already had usage recorded.\n${skipped}`;
  }
  return `Filled ${n(f.tasks, "task")}: ${n(f.sessions, "session")}, ${n(f.rows, "row")} recorded.\n${n(f.alreadyDone, "session")} already had usage, left as it was.\n${skipped}`;
}

/** What `sameboard usage` prints. */
function limitsText(limits: readonly ClaudeLimit[], now: Date = new Date()): string {
  if (limits.every((l) => l.seenAt === null)) {
    return "No agent has reported your Claude usage yet.\nsameboard reads it from its agents' output: it shows once one has run.\n";
  }
  const until = (iso: string) => duration(Math.max(0, new Date(iso).getTime() - now.getTime()));
  const rows = limits.map((l) =>
    l.used === null || l.resetsAt === null || l.seenAt === null
      ? [l.name, "not seen yet", "", ""]
      : [l.name, `${Math.round(l.used * 100)}%`, l.reset ? "reset since last seen" : `in ${until(l.resetsAt)}`, `${duration(Math.max(0, now.getTime() - new Date(l.seenAt).getTime()))} ago`],
  );
  return (
    "Your Claude usage, as your agents last reported it:\n\n" +
    table([["Limit", "Used", "Resets", "Last seen"], ...rows]) +
    "\nsameboard reads these from its agents' output: they move only while an agent works.\n"
  );
}

/** What `sameboard stats` prints. */
function statsText(stats: FlowStats): string {
  const { total } = stats;
  const where = stats.project === null ? "all projects" : `project ${stats.project}`;
  const period = `the last ${stats.days === 1 ? "day" : `${stats.days} days`}`;
  const left =
    stats.dropped === 0 ? "" : ` (${stats.dropped} dropped task${stats.dropped === 1 ? "" : "s"} not counted)`;
  if (stats.tasks.length === 0) return `No task closed as done in ${period}, ${where}${left}.\n`;
  const share = (ms: number): string => (total.leadMs === 0 ? "0%" : `${Math.round((100 * ms) / total.leadMs)}%`);
  let text = `Done in ${period}, ${where}: ${stats.tasks.length} task${stats.tasks.length === 1 ? "" : "s"}${left}\n\n`;
  text += table([
    ["Task", "Lead", "Not started", "Agent", "Waiting on you", "Asks", ""],
    ...stats.tasks.map((t) => [
      label(t),
      duration(t.leadMs),
      duration(t.notStartedMs),
      duration(t.agentMs),
      duration(t.waitingMs),
      String(t.asks),
      oneLine(t.title),
    ]),
    ["Total", duration(total.leadMs), duration(total.notStartedMs), duration(total.agentMs), duration(total.waitingMs), String(total.asks), ""],
    ["Share", "", share(total.notStartedMs), share(total.agentMs), share(total.waitingMs), "", ""],
  ]);
  if (stats.byKind.length > 0) {
    text += "\n";
    text += table([
      ["Waiting on you, by ask", "Asks", "Total", "Share", "Median"],
      ...stats.byKind.map((k) => [
        k.kind === null ? "before kinds" : KIND_NAMES[k.kind],
        String(k.asks),
        duration(k.waitMs),
        share(k.waitMs),
        duration(k.medianMs),
      ]),
    ]);
  }
  const perTask = (total.asks / stats.tasks.length).toFixed(1);
  const medianWait = stats.medianWaitMs === null ? "" : `Median wait per ask: ${duration(stats.medianWaitMs)}. `;
  text += `\n${medianWait}Asks per task: ${perTask}. Answered by sameboard, not counted: ${stats.automatic}.${stats.byLead > 0 ? ` Answered by a lead, not counted: ${stats.byLead}.` : ""}\n`;
  text += "Agent time includes queueing between runs and waiting for CI.\n";
  text += "Waiting on you includes time paused and time Failed before a retry.\n";
  return text;
}

/** The section "Your tasks" of `sameboard stats`: the human tasks closed as Done in the period, from `flowStats`. */
function yourTasksText(stats: FlowStats): string {
  const head = "Your tasks (tasks of the type human, done in the same period)\n\n";
  const { tasks, total } = stats.yours;
  if (tasks.length === 0) return `${head}No task of yours closed as done in the last ${stats.days === 1 ? "day" : `${stats.days} days`}.\n`;
  return (
    head +
    table([
      ["Task", "Total", "Not started", "In Doing", ""],
      ...tasks.map((t) => [label(t), duration(t.totalMs), duration(t.notStartedMs), duration(t.doingMs), oneLine(t.title)]),
      ["Total", duration(total.totalMs), duration(total.notStartedMs), duration(total.doingMs), ""],
    ])
  );
}

/** The figures of some waits as the cells of a row: asks, median, 90th percentile, longest, total. */
function waitCells(w: WaitFigures): string[] {
  return [String(w.asks), duration(w.medianMs), duration(w.p90Ms), duration(w.longestMs), duration(w.totalMs)];
}

/** A slice's rounds in one phase: `3 (2/1)`, sent back by the lead / corrected by you; `-` with none. */
function roundsCell(r: PhaseRounds): string {
  return r.rounds === 0 ? "-" : `${r.rounds} (${r.sentBack}/${r.corrected})`;
}

/** What `sameboard stats --lead <task-id>` prints: the sums of `leadStats`, nothing worked out here. */
function leadStatsText(s: LeadStats): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  let text = `Lead ${label(s.lead)}: ${oneLine(s.lead.title)}\n`;
  const sc = s.scoping;
  text += s.slices === 0 ? "\nScoping (its own asks so far, no slice yet)\n\n" : "\nScoping (its own asks before its first slice)\n\n";
  const asked = sc.asks === 0 ? "It made no ask of its own." : `Asks: ${sc.asks}${sc.open > 0 ? ` (${sc.open} still open)` : ""}.`;
  if (sc.toFirstSliceMs !== null) {
    text += `${asked} Start to first slice: ${duration(sc.toFirstSliceMs)}${sc.asks === 0 ? "" : `, of which waiting for your answers: ${duration(sc.waitingMs)}`}.\n`;
  } else text += sc.asks === 0 ? `${asked}\n` : `${asked} Waiting for your answers so far: ${duration(sc.waitingMs)}.\n`;
  text += "\nRecommendations (the decisions of its own asks you answered)\n\n";
  const r = s.recommendations;
  text += r === null ? "You have answered no decision of its asks yet.\n" : `Decisions: ${r.decisions}. The recommended option: ${r.recommended}. Another option: ${r.another}. Your own words: ${r.ownWords}.\n`;
  if (s.slices === 0) return `${text}\nIt has created no slice yet: nothing else to measure.\n`;
  text += `\n${plural(s.slices, "slice")}, ${plural(s.asks, "ask")}.\n\n`;
  const head = ["Asks", "Median", "90th percentile", "Longest", "Total"];
  text += "With the lead (from a slice's ask to the lead's answer or its passing on)\n\n";
  const w = s.withLead;
  if (w === null) text += "No slice has asked yet.\n";
  else {
    if (w.all === null) text += "The lead has dealt with no ask yet.\n";
    else {
      text += table([
        ["", ...head, "Under a hold"],
        ...w.byDay.map((d) => [d.day, ...waitCells(d), duration(d.heldMs)]),
        ["All", ...waitCells(w.all), duration(w.heldMs)],
        ["All, holds left out", ...waitCells(w.withoutHolds!), ""],
      ]);
    }
    const lines = [
      w.open > 0 ? `Still with the lead: ${w.open}.` : "",
      w.closed > 0 ? `Left without an answer, the slice closed: ${w.closed}.` : "",
      w.answeredElsewhere > 0 ? `Answered by you or sameboard before the lead acted, not counted: ${w.answeredElsewhere}.` : "",
    ].filter((l) => l !== "");
    if (lines.length > 0) text += `${lines.join(" ")}\n`;
  }
  text += "\nWith you (from the lead's passing an ask on to your answer)\n\n";
  const d = s.withDeveloper;
  if (d === null || d.passed === 0) text += "The lead has passed no ask on to you.\n";
  else {
    text += d.answered === null ? "You have answered none of them yet.\n" : table([head, waitCells(d.answered)]);
    const lines = [
      `Passed on: ${d.passed}.`,
      d.open > 0 ? `Still open: ${d.open}.` : "",
      d.closed > 0 ? `Left without an answer, the slice closed: ${d.closed}.` : "",
      d.automatic > 0 ? `Answered by sameboard, not counted: ${d.automatic}.` : "",
    ].filter((l) => l !== "");
    text += `${lines.join(" ")}\n`;
    if (d.byKind.length > 0) {
      text += `Answered "${APPROVED}" alone: ${d.byKind.map((k) => `${k.approved} of ${k.answered} ${k.kind === "handback" ? "hand-back" : k.kind}${k.answered === 1 ? "" : "s"}`).join(", ")}.\n`;
    }
  }
  if (d !== null && d.bySameboard > 0) {
    text += `Passed on by sameboard, its lead having left them after two send-backs (not counted above): ${d.bySameboard}.\n`;
  }
  text += "\nRounds per slice (asks, in brackets: sent back by the lead / corrected by you)\n\n";
  text += table([
    ["Slice", "State", "Plan", "Hand-back", "Questions", "Cost", ""],
    ...s.bySlice.map((b) => [
      label(b),
      b.state,
      roundsCell(b.plan),
      roundsCell(b.handback),
      String(b.questions),
      b.costUsd === null ? "-" : costText(b.costUsd),
      oneLine(b.title),
    ]),
  ]);
  text += "\nCost (estimated, at API prices)\n\n";
  const c = s.cost;
  if (c === null) text += "No usage recorded yet for the lead or its slices.\n";
  else {
    const row = (who: string, u: UsageTotals | null) => [who, u === null ? "-" : costText(u.costUsd), u === null ? "none recorded" : tokensText(u)];
    text += table([["Who", "Cost", "Tokens"], row("The lead", c.lead), row(plural(s.slices, "slice"), c.slices)]);
    text += `The lead's share: ${Math.round(c.leadShare * 100)}%.\n`;
    text += c.perAskUsd === null ? "The lead's cost per slice ask: -.\n" : `The lead's cost per slice ask: ${costText(c.perAskUsd)}.\n`;
  }
  return text;
}

/** The section "Usage" of `sameboard stats`: the recorded usage in sums, every figure an estimate. */
function usageSection(u: UsageSummary): string {
  const head = "Usage (estimated cost, at API prices)\n\n";
  if (u.empty) return `${head}No usage recorded yet.\n`;
  const withTokens = (t: UsageTotals): string[] => [costText(t.costUsd), tokensText(t)];
  let text = `${head}Total: ${costText(u.total.costUsd)} · ${tokensText(u.total)}\n`;
  text += `\n${table([["Project", "Cost", "Tokens"], ...u.byProject.map((p) => [p.project, ...withTokens(p)])])}`;
  text += `\n${table([[`Day (last ${USAGE_DAYS})`, "Cost", "Tokens"], ...u.byDay.map((d) => [d.day, ...withTokens(d)])])}`;
  text += `\n${table([["Model", "Cost"], ...u.byModel.map((m) => [m.model, costText(m.costUsd)])])}`;
  text += `\n${table([["Type", "Tasks", "Median", "Total"], ...u.byType.map((t) => [t.type, String(t.tasks), costText(t.medianUsd), costText(t.totalUsd)])])}`;
  return text;
}

/** How a task is shown: its project and its global number, `sameboard#4`. */
function label(task: { id: number; project: string }): string {
  return `${task.project}#${task.id}`;
}

/** A task in a dependency list: `default#3 (doing)`. */
function refWithState(ref: TaskRef): string {
  return `${label(ref)} (${ref.state})`;
}

const DEPENDS_ON_FORM = "--depends-on takes task numbers separated by commas, as in 25,30.\n";

/** The task numbers of `--depends-on 25,30`; undefined when the text is not such a list. */
function parseDependsOn(text: string): number[] | undefined {
  const parts = text.split(",").map((p) => p.trim());
  return parts.every((p) => /^[1-9]\d*$/.test(p)) ? parts.map(Number) : undefined;
}

const MAX_DESCRIPTION = 60;

// The line of `ask list` saying why a task's approval was dismissed: the reason's first
// line, and where the rest is when it has more (the diff of a resolution, task 104).
function dismissalLine(reason: string | null, task: string): string {
  if (reason === null) return "";
  const [first, ...rest] = reason.split("\n");
  return `    Approval dismissed: ${first}${rest.length > 0 ? ` (the rest: sameboard task show ${task})` : ""}\n`;
}

/** A task's name (`taskName`) cut to fit a line of a list. */
function oneLine(flat: string): string {
  return flat.length > MAX_DESCRIPTION ? flat.slice(0, MAX_DESCRIPTION - 1) + "…" : flat;
}

/**
 * Reads text from a file, or from standard input for "-"; on failure, the reason to print.
 * Standard input is read as a stream: a synchronous read of fd 0 fails with EAGAIN when it is
 * non-blocking and the writer has not caught up.
 */
async function readSource(file: string): Promise<{ text: string } | { error: string }> {
  const what = file === "-" ? "standard input" : file;
  try {
    if (file !== "-") return { text: readFileSync(file, "utf8") };
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return { text: Buffer.concat(chunks).toString("utf8") };
  } catch (err) {
    return { error: `Cannot read ${what}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}` };
  }
}

const RULE_WIDTH = 40;

/** A separator line: `── <label> ──…` padded to a fixed width. */
function rule(label: string): string {
  const head = `── ${label} `;
  return head + "─".repeat(Math.max(2, RULE_WIDTH - head.length));
}

/** A stored UTC timestamp as local time, to the minute: 2026-11-25 14:02. */
function localMinute(stamp: string): string {
  const d = new Date(stamp);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const START_WAIT_MS = 5000;
const STOP_WAIT_MS = 20_000;
const LOG_TAIL_LINES = 10;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The last lines of the log written since byte `from`. */
function logTail(path: string, from: number): string {
  let text: string;
  try {
    text = readFileSync(path).subarray(from).toString("utf8");
  } catch {
    return "";
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-LOG_TAIL_LINES).map((l) => l + "\n").join("");
}

/** "Page: <url>" with the page's key, which gives it to the browser that opens it (once per browser), or why the running daemon does not serve the page; empty for an older build's daemon.json. */
function pageLine(info: DaemonInfo): string {
  if (info.pageUrl !== undefined) return `Page: ${keyedAddress(info.pageUrl, readPageKey())}\n`;
  if (info.pageError !== undefined) return `Page not available: ${info.pageError}\n`;
  return "";
}

/** Runs the checks of `sameboard doctor`, says only what fails or warns, and tells whether a blocking one failed. */
async function refusedByChecks(): Promise<boolean> {
  const failed = (await checkPrerequisites()).filter((c: Check) => c.level !== "ok");
  for (const c of failed) process.stderr.write(`${checkLine(c)}\n`);
  return failed.some((c) => c.level === "block");
}

async function startInBackground(maxAgents: number | undefined, skipChecks: boolean, quiet = false): Promise<number> {
  const running = readDaemonInfo();
  if (running !== undefined) {
    if (!quiet) process.stdout.write(`Already running (pid ${running.pid}).\n`);
    return 0;
  }
  if (!skipChecks && (await refusedByChecks())) {
    process.stderr.write("sameboard did not start. To start anyway: sameboard start --skip-checks\n");
    return 1;
  }
  mkdirSync(sameboardHome(), { recursive: true });
  const log = daemonLogPath();
  const fd = openSync(log, "a");
  const from = statSync(log).size;
  // The same program, with the caller's environment (SAMEBOARD_HOME, SAMEBOARD_MODEL, ...).
  // The option is passed as checked here; the variable and the stored limit are the daemon's to read.
  const args = [
    fileURLToPath(import.meta.url),
    "daemon",
    ...(maxAgents === undefined ? [] : ["--max-agents", String(maxAgents)]),
    "--skip-checks",
  ];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  closeSync(fd);
  let exited = false;
  child.on("exit", () => (exited = true));
  child.on("error", () => (exited = true));
  child.unref();
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline && !exited) {
    const info = readDaemonInfo();
    if (info !== undefined && info.pid === child.pid) {
      if (!quiet) process.stdout.write(`Started (pid ${child.pid}). Log: ${log}\n${pageLine(info)}`);
      return 0;
    }
    await sleep(50);
  }
  process.stderr.write(
    exited
      ? `The daemon exited while starting. The end of ${log}:\n`
      : `The daemon (pid ${child.pid}) was not up after ${START_WAIT_MS / 1000} seconds. The end of ${log}:\n`,
  );
  process.stderr.write(logTail(log, from));
  return 1;
}

/** Opens a page in the browser: `open` on macOS, `xdg-open` on Linux; says nothing when it cannot. */
function openInBrowser(url: string): void {
  const program = process.platform === "darwin" ? "open" : process.platform === "linux" ? "xdg-open" : undefined;
  if (program === undefined) return;
  const child = spawn(program, [url], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

/** The last line of `sameboard try`: what happens to the task, by its state (a first task, or one already there). */
function tryLastLine(task: Task): string {
  if (task.state === "attention") return `It waits for you: read what the agent handed back, and answer, on the page.`;
  if (task.state === "failed") {
    return `It failed: ${task.failureReason ?? "no reason was recorded"}. To run it again: sameboard task retry ${task.id}`;
  }
  return "An agent is reading the repository; it will hand back a doc `Findings` and ask you to check it.";
}

/** `sameboard try`: a first task in the repository this shell is in, and the page on it. */
async function trySameboard(options: { skipChecks: boolean; open: boolean; model: string | undefined }): Promise<number> {
  const repository = await repositoryOf(process.cwd());
  if (repository === undefined) {
    process.stderr.write("sameboard try works in a git repository: cd into one and run it again.\n");
    return 1;
  }
  if (!(await hasCommit(repository.root))) {
    process.stderr.write("This repository has no commit yet: make a first commit and run sameboard try again.\n");
    return 1;
  }
  if (!options.skipChecks && (await refusedByChecks())) {
    process.stderr.write("sameboard did not try, and created nothing. To go ahead anyway: sameboard try --skip-checks\n");
    return 1;
  }
  // Opening the store is where a newer build's store, or one with steps to apply
  // under a daemon of another build, is refused: nothing is started or created then.
  const find = (): Task | undefined => {
    const db = openDatabase();
    try {
      return listTasks(db).find((t) => t.dir === repository.root && t.title === TRY_TASK_TITLE && t.type === "investigator");
    } finally {
      db.close();
    }
  };
  let task = find();
  const started = await startInBackground(undefined, true, true);
  if (started !== 0) return started;
  // Before the first agent runs: how agents are confined (ADR 0013).
  if (task === undefined) process.stdout.write(confinementLines());
  if (task === undefined) {
    const db = openDatabase();
    try {
      task = createTask(db, TRY_TASK_DESCRIPTION, repository.root, "investigator", options.model, "ready", undefined, [], TRY_TASK_TITLE);
    } catch (err) {
      if (!(err instanceof EmptyModelError)) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
    process.stdout.write(`Created task ${label(task)}: ${taskName(task)}\n`);
  } else {
    process.stdout.write(`This repository already has its first task open: ${label(task)}, ${taskName(task)}\n`);
  }
  const running = readDaemonInfo();
  if (running === undefined) return 0;
  const page = running.pageUrl === undefined ? undefined : keyedAddress(`${running.pageUrl}/tasks/${task.id}`, readPageKey());
  process.stdout.write(
    (page === undefined ? pageLine(running) : `Page: ${page}\n`) +
      installedLine(running.version, versionString()) +
      tryLastLine(task) + "\n",
  );
  if (page !== undefined && options.open) openInBrowser(page);
  return 0;
}

async function stopDaemon(): Promise<number> {
  const running = readDaemonInfo();
  if (running === undefined) {
    process.stdout.write("Not running.\n");
    return 0;
  }
  const { pid } = running;
  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
  const deadline = Date.now() + STOP_WAIT_MS;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      process.stderr.write(`Still stopping (pid ${pid}) after ${STOP_WAIT_MS / 1000} seconds.\n`);
      return 1;
    }
    await sleep(100);
  }
  process.stdout.write("Stopped.\n");
  return 0;
}

/** The `sameboard status` line on keeping the Mac awake; nothing for a daemon that does not say. */
export function awakeLine(awake: AwakeState | undefined, platform: string = process.platform): string {
  if (awake === undefined) return "";
  // A daemon of an older build says no mode: it held only for agents.
  // adapter on battery holds as agents does (task 450).
  const battery = awake.onBattery ? " (on battery, adapter falls back to agents)" : "";
  if (awake.holding && awake.onBattery) return `Keeping the Mac awake, for ${awake.agents} agent${awake.agents === 1 ? "" : "s"}${battery}.\n`;
  if (awake.onBattery && awake.unavailable === undefined) return "Not keeping the Mac awake (on battery, adapter falls back to agents; no agent is working).\n";
  if (awake.holding && awake.mode === "adapter") return "Keeping the Mac awake, always on the power adapter.\n";
  if (awake.holding && awake.mode === "always") return "Keeping the Mac awake, always.\n";
  if (awake.holding) return `Keeping the Mac awake, for ${awake.agents} agent${awake.agents === 1 ? "" : "s"}.\n`;
  if (awake.unavailable === "off") return `Not keeping the Mac awake (${awake.offBy ?? "SAMEBOARD_KEEP_AWAKE=off"}).\n`;
  if (awake.unavailable === "unavailable") {
    return platform === "darwin"
      ? "Not keeping the Mac awake (not available here).\n"
      : "Not keeping this machine awake (caffeinate is macOS only).\n";
  }
  return "Not keeping the Mac awake (no agent is working).\n";
}

/**
 * The lines over a question its task's lead passed on: who passed it, and the lead's recommendation. None when it was not passed on.
 * One sameboard passed on (`bySameboard`, its lead having left it after two send-backs) shows sameboard's reason alone, which begins by saying so.
 */
function recommendationLines(recommendation: string | null, lead: { id: number; project: string } | undefined, bySameboard = false): string[] {
  if (recommendation === null) return [];
  if (bySameboard) return [recommendation, ""];
  return [`Passed on by ${lead === undefined ? "its lead" : `lead ${label(lead)}`}, who recommends:`, recommendation, ""];
}

/** The `sameboard status` line when the running daemon is not the installed build; nothing when it is. */
export function installedLine(running: string, installed: string): string {
  return running === installed ? "" : `Installed: ${installed}. Run: sameboard restart\n`;
}

function showStatus(): number {
  // Opened first: a newer build's store is refused before anything is said. One
  // with schema steps to apply under the running daemon is not read, and the
  // Installed line says to restart.
  let db: ReturnType<typeof openDatabase> | undefined;
  try {
    db = openDatabase();
  } catch (err) {
    if (!(err instanceof SchemaStepRefusedError)) throw err;
  }
  const running = readDaemonInfo();
  // Unknown when no daemon runs, or when the running one is an older build.
  const limit = running?.maxAgents;
  process.stdout.write(
    `Home: ${sameboardHome()}\n` +
    (running === undefined
      ? "Not running.\n"
      : `Running (pid ${running.pid}) since ${localMinute(running.startedAt)}, ${running.version}${
          limit === undefined ? "" : `, up to ${limit} agent${limit === 1 ? "" : "s"}`
        }\n${installedLine(running.version, versionString())}${pageLine(running)}${awakeLine(running.awake)}`),
  );
  if (db === undefined) return 0;
  const counts = countOpenTasks(db);
  const hold = holdOf(db);
  db.close();
  process.stdout.write(
    (counts.length === 0 ? "No open tasks.\n" : counts
          .map((c) => `${c.state} ${c.count}${c.state === "doing" && limit !== undefined ? ` of ${limit}` : ""}`)
          .join(", ") + "\n") + holdLines(...hold),
  );
  return 0;
}

/** Whether a daemon is the one of the store this shell uses; either sign is enough, so that one is never taken for another's. */
function isCurrent(entry: DaemonEntry, current: DaemonInfo | undefined): boolean {
  return sameStore(entry.store, sameboardHome()) || entry.pid === current?.pid;
}

const agentCount = (n: number): string => `${n} agent${n === 1 ? "" : "s"}`;

/** `sameboard status --all`: the running daemons, whatever their store. Opens no database. */
function showAllDaemons(): number {
  const entries = listEntries();
  const current = readDaemonInfo();
  if (entries.length > 0) {
    process.stdout.write(
      table(
        entries.map((e) => [
          `pid ${e.pid}`,
          `since ${localMinute(e.startedAt)}`,
          e.version,
          e.store,
          e.pageUrl ?? `no page (${e.pageError ?? "not served"})`,
          agentCount(e.agents),
          isCurrent(e, current) ? "(current)" : "",
        ]),
      ),
    );
  }
  const unlisted = current !== undefined && !entries.some((e) => e.pid === current.pid);
  if (unlisted) {
    process.stdout.write(
      `The daemon of this store (pid ${current.pid}) runs but is not in the list: an older version does not write itself there. Once restarted on this version, it is.\n`,
    );
  } else if (entries.length === 0) {
    process.stdout.write("No sameboard daemon is running.\n");
  }
  return 0;
}

/** A word as a POSIX shell reads it back. */
function shellWord(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/** `sameboard stop --others`: 1 when a daemon of another store is still running at the end. */
async function stopOtherDaemons(): Promise<number> {
  const entries = listEntries();
  const current = readDaemonInfo();
  const name = (e: DaemonEntry) => `pid ${e.pid} (${e.store})`;
  let code = 0;
  const signalled: DaemonEntry[] = [];
  const others = entries.filter((e) => !isCurrent(e, current));
  for (const { pid } of others) {
    // Read again: what was true when the list was made may not be any more.
    const entry = readEntry(pid);
    if (entry === undefined) continue;
    if (entry.agents > 0) {
      code = 1;
      // The store may be gone, and `sameboard stop` could not find the daemon through it.
      const command = readDaemonInfo(entry.store)?.pid === pid ? `SAMEBOARD_HOME=${shellWord(entry.store)} sameboard stop` : `kill ${pid}`;
      process.stdout.write(`Left ${name(entry)}: ${agentCount(entry.agents)} working. To stop it: ${command}\n`);
      continue;
    }
    try {
      process.kill(pid, "SIGTERM");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
    signalled.push(entry);
  }
  const deadline = Date.now() + STOP_WAIT_MS;
  for (const entry of signalled) {
    while (isAlive(entry.pid) && Date.now() <= deadline) await sleep(100);
    if (isAlive(entry.pid)) {
      code = 1;
      process.stderr.write(`Still stopping ${name(entry)} after ${STOP_WAIT_MS / 1000} seconds.\n`);
    } else {
      process.stdout.write(`Stopped ${name(entry)}.\n`);
    }
  }
  if (others.length === 0) process.stdout.write("No other sameboard daemon is running.\n");
  const own = entries.find((e) => isCurrent(e, current))?.pid ?? current?.pid;
  if (own !== undefined) process.stdout.write(`Left pid ${own} (${sameboardHome()}): the daemon of this store.\n`);
  return code;
}

function taskState(id: number): string | undefined {
  const db = openDatabase();
  try {
    return getTask(db, id).state;
  } catch (err) {
    if (err instanceof UnknownTaskError) return undefined;
    throw err;
  } finally {
    db.close();
  }
}

/** Print a task's log as readable blocks, then follow the file while the task is doing (or with --follow). Only reads. */
async function watchTask(id: number, opts: { all: boolean; follow: boolean }): Promise<number> {
  if (taskState(id) === undefined) {
    process.stderr.write(`${new UnknownTaskError(id).message}\n`);
    return 1;
  }
  const logPath = join(sameboardHome(), "logs", `task-${id}.log`);
  const colour = process.stdout.isTTY === true && !process.env.NO_COLOR;
  const renderer = createRenderer();
  let offset = 0;
  let pending = Buffer.alloc(0);
  let first = true; // the first chunk decides where to start
  let announced = false;

  const emit = (lines: string[]) => {
    for (const line of lines) {
      for (const block of renderer.render(line)) process.stdout.write(formatBlock(block, colour) + "\n");
    }
  };
  const drain = () => {
    if (!existsSync(logPath)) return;
    const size = statSync(logPath).size;
    if (size < offset) {
      offset = 0;
      pending = Buffer.alloc(0);
    }
    if (size > offset) {
      const chunk = Buffer.alloc(size - offset);
      const fd = openSync(logPath, "r");
      try {
        readSync(fd, chunk, 0, chunk.length, offset);
      } finally {
        closeSync(fd);
      }
      offset = size;
      pending = Buffer.concat([pending, chunk]);
    }
    const end = pending.lastIndexOf(10);
    if (end < 0) return;
    let lines = pending.subarray(0, end).toString("utf8").split("\n");
    pending = pending.subarray(end + 1);
    if (first) {
      first = false;
      if (!opts.all) {
        const start = lines.findLastIndex(isRunStart);
        if (start > 0) lines = lines.slice(start);
      }
    }
    emit(lines);
  };

  for (;;) {
    const state = taskState(id);
    if (state === undefined) return 0; // removed while watching
    drain();
    if (state !== "doing" && !opts.follow) {
      if (!existsSync(logPath) && !announced) {
        process.stdout.write(`Task ${id} has no log yet (it is ${state}).\n`);
      } else {
        process.stdout.write(`Task ${id} is ${state}.\n`);
      }
      return 0;
    }
    if (!existsSync(logPath) && !announced) {
      announced = true;
      process.stdout.write(`Task ${id} has no log yet (it is ${state}); waiting for it.\n`);
    }
    await sleep(300);
  }
}

// An ask's decisions as `ask show` and `task show` print them: numbered, with their
// options numbered as `task tell --pick` takes them. Nothing when there are none.
function decisionLines(decisions: readonly Decision[]): string[] {
  return decisions.flatMap((d, i) => [
    "",
    `${i + 1}. ${d.title}`,
    ...d.options.flatMap((o, j) => [
      `   ${j + 1}) ${o.label}${d.recommended === j + 1 ? " (recommended)" : ""}`,
      ...(o.detail === undefined ? [] : [o.detail.replace(/^(?=.)/gm, "      ")]),
    ]),
  ]);
}

/** The names of the types for the help: the store's (the developer's own too) when there is one to read, else the built-in ones. */
function typeNamesForHelp(): string {
  const builtIn = TASK_TYPES.map((t) => t.name);
  if (!existsSync(databasePath(sameboardHome()))) return builtIn.join(", ");
  try {
    const db = openDatabase();
    try {
      return typeNames(db).join(", ");
    } finally {
      db.close();
    }
  } catch {
    return builtIn.join(", ");
  }
}

async function main(argv: string[]): Promise<number> {
  // ATTN_HOME alone is not merely ignored: the command would work on another store,
  // so a command that opens one refuses (below), and the others name it with the rest.
  const oldHomeOnly = process.env.ATTN_HOME !== undefined && process.env.SAMEBOARD_HOME === undefined;
  for (const line of ignoredOldVariables()) if (!(oldHomeOnly && line.startsWith("ATTN_HOME "))) process.stderr.write(`${line}\n`);
  // `doctor` opens no store and reads nothing of the home, so it works in an agent's home too.
  if (argv[0] !== "doctor" && isAgentHome(sameboardHome())) {
    process.stderr.write(
      "This is an agent's home: agents change sameboard only through the MCP tools (mcp__sameboard__*), never the sameboard command.\n" +
        "To try the command in a test, set SAMEBOARD_HOME to a directory of your own.\n",
    );
    return 1;
  }
  // `type` parses its own options: `--phase` takes two values, which parseArgs cannot.
  if (argv[0] === "type") {
    if (oldHomeOnly) {
      process.stderr.write(oldHomeRefusal());
      return 1;
    }
    return typeCommand(argv.slice(1));
  }
  let positionals: string[];
  let help: boolean;
  let all: boolean;
  let others: boolean;
  let drop: boolean;
  let fresh: boolean;
  let follow: boolean;
  let backlog: boolean;
  let ready: boolean;
  let defaultModel: boolean;
  let version: boolean;
  let dir: string | undefined;
  let file: string | undefined;
  let pick: string | undefined;
  let recommended: boolean;
  let model: string | undefined;
  let descriptionOption: string | undefined;
  let descriptionFile: string | undefined;
  let project: string | undefined;
  let title: string | undefined;
  let folder: string | undefined;
  let noFolder: true | undefined;
  let noTask: true | undefined;
  let taskOption: string | undefined;
  let maxAgentsOption: string | undefined;
  let daysOption: string | undefined;
  let leadOption: string | undefined;
  let kindOption: string | undefined;
  let dependsOnOption: string | undefined;
  let noDependsOn: boolean;
  let typeOption: string | undefined;
  let priorityOption: string | undefined;
  let minPriorityOption: string | undefined;
  let sortOption: string | undefined;
  let noTitle: boolean;
  let mine: boolean;
  let agentsOnly: boolean;
  let now: boolean;
  let skipChecks: boolean;
  let noOpen: boolean;
  let fromLogs: boolean;
  let prOption: string | undefined;
  let repoOption: string | undefined;
  let levelOption: string | undefined;
  let yes: boolean;
  let lift: boolean;
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        all: { type: "boolean" },
        others: { type: "boolean" },
        drop: { type: "boolean" },
        fresh: { type: "boolean" },
        follow: { type: "boolean" },
        backlog: { type: "boolean" },
        ready: { type: "boolean" },
        "default-model": { type: "boolean" },
        version: { type: "boolean", short: "v" },
        dir: { type: "string" },
        file: { type: "string" },
        pick: { type: "string" },
        recommended: { type: "boolean" },
        now: { type: "boolean" },
        model: { type: "string" },
        description: { type: "string" },
        "description-file": { type: "string" },
        project: { type: "string" },
        title: { type: "string" },
        folder: { type: "string" },
        "no-folder": { type: "boolean" },
        "no-task": { type: "boolean" },
        task: { type: "string" },
        "max-agents": { type: "string" },
        days: { type: "string" },
        lead: { type: "string" },
        kind: { type: "string" },
        "depends-on": { type: "string" },
        "no-depends-on": { type: "boolean" },
        type: { type: "string" },
        priority: { type: "string" },
        "min-priority": { type: "string" },
        sort: { type: "string" },
        "no-title": { type: "boolean" },
        mine: { type: "boolean" },
        agents: { type: "boolean" },
        pr: { type: "string" },
        "skip-checks": { type: "boolean" },
        "no-open": { type: "boolean" },
        "from-logs": { type: "boolean" },
        repo: { type: "string" },
        level: { type: "string" },
        yes: { type: "boolean" },
        lift: { type: "boolean" },
      },
    });
    positionals = parsed.positionals;
    help = parsed.values.help === true;
    all = parsed.values.all === true;
    others = parsed.values.others === true;
    drop = parsed.values.drop === true;
    fresh = parsed.values.fresh === true;
    follow = parsed.values.follow === true;
    backlog = parsed.values.backlog === true;
    ready = parsed.values.ready === true;
    defaultModel = parsed.values["default-model"] === true;
    version = parsed.values.version === true;
    dir = parsed.values.dir;
    file = parsed.values.file;
    pick = parsed.values.pick;
    recommended = parsed.values.recommended === true;
    model = parsed.values.model;
    descriptionOption = parsed.values.description;
    descriptionFile = parsed.values["description-file"];
    project = parsed.values.project;
    title = parsed.values.title;
    folder = parsed.values.folder;
    noFolder = parsed.values["no-folder"] === true ? true : undefined;
    noTask = parsed.values["no-task"] === true ? true : undefined;
    taskOption = parsed.values.task;
    maxAgentsOption = parsed.values["max-agents"];
    skipChecks = parsed.values["skip-checks"] === true;
    noOpen = parsed.values["no-open"] === true;
    fromLogs = parsed.values["from-logs"] === true;
    daysOption = parsed.values.days;
    leadOption = parsed.values.lead;
    kindOption = parsed.values.kind;
    dependsOnOption = parsed.values["depends-on"];
    noDependsOn = parsed.values["no-depends-on"] === true;
    typeOption = parsed.values.type;
    priorityOption = parsed.values.priority;
    minPriorityOption = parsed.values["min-priority"];
    sortOption = parsed.values.sort;
    noTitle = parsed.values["no-title"] === true;
    mine = parsed.values.mine === true;
    agentsOnly = parsed.values.agents === true;
    now = parsed.values.now === true;
    prOption = parsed.values.pr;
    repoOption = parsed.values.repo;
    levelOption = parsed.values.level;
    yes = parsed.values.yes === true;
    lift = parsed.values.lift === true;
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n${helpText(typeNamesForHelp())}`);
    return 1;
  }

  if (version) {
    if (oldHomeOnly) process.stderr.write("ATTN_HOME is ignored; use SAMEBOARD_HOME.\n");
    process.stdout.write(`${versionString()}\n`);
    return 0;
  }

  let [command, ...rest] = positionals;
  if (command === undefined || help) {
    if (oldHomeOnly) process.stderr.write("ATTN_HOME is ignored; use SAMEBOARD_HOME.\n");
    // A fresh store (no database yet): a welcome, which opens nothing and creates nothing.
    process.stdout.write(command === undefined && !help && !existsSync(databasePath(sameboardHome())) ? WELCOME : helpText(typeNamesForHelp()));
    return 0;
  }

  if (oldHomeOnly) {
    if (command === "doctor" || (command === "status" && all)) {
      process.stderr.write("ATTN_HOME is ignored; use SAMEBOARD_HOME.\n");
    } else {
      process.stderr.write(oldHomeRefusal());
      return 1;
    }
  }

  if (Object.hasOwn(MOVED, command)) {
    process.stderr.write(`Unknown command: ${command}. Use "sameboard ${MOVED[command]}".\n`);
    return 1;
  }

  // One path to talk to a task (ADR 0006): answering an ask became telling its task.
  if (command === "ask" && rest[0] === "answer") {
    process.stderr.write(`sameboard ask answer was removed: use sameboard task tell <task-id> "<text>". A message to a task waiting on a question is its answer.\n`);
    return 1;
  }

  // `task <sub>` and `ask <sub>` become the command "task <sub>" / "ask <sub>".
  if (Object.hasOwn(GROUPS, command)) {
    const group = GROUPS[command]!;
    const [sub, ...args] = rest;
    if (sub === undefined || !group.subcommands.includes(sub)) {
      process.stderr.write(group.usage);
      return 1;
    }
    command = `${command} ${sub}`;
    rest = args;
  }

  if (command.startsWith("phone ")) return phoneCommand(command.slice("phone ".length), rest);

  if (command === "task create") {
    if (backlog && ready) {
      process.stderr.write("Give --backlog or --ready, not both.\n");
      return 1;
    }
    let description = rest.join(" ");
    if (file !== undefined) {
      if (rest.length > 0) {
        process.stderr.write("Give the description either as text or with --file, not both.\n");
        return 1;
      }
      const read = await readSource(file);
      if ("error" in read) {
        process.stderr.write(`${read.error}\n`);
        return 1;
      }
      description = read.text;
      if (description.trim() === "") {
        process.stderr.write(`The description is empty: ${file === "-" ? "standard input" : file} has no text.\n`);
        return 1;
      }
    }
    if (description.trim() === "") {
      process.stderr.write("A task description is required: sameboard task create \"<description>\" or --file <path>\n");
      return 1;
    }
    const dependsOn = dependsOnOption === undefined ? [] : parseDependsOn(dependsOnOption);
    if (dependsOn === undefined) {
      process.stderr.write(DEPENDS_ON_FORM);
      return 1;
    }
    let priority: Priority | undefined;
    if (priorityOption !== undefined) {
      try {
        priority = checkPriority(priorityOption);
      } catch (err) {
        if (!(err instanceof UnknownPriorityError)) throw err;
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
    }
    const db = openDatabase();
    try {
      const task = createTask(db, description, dir ?? process.cwd(), typeOption, model, backlog ? "backlog" : ready ? "ready" : newTaskState(db), project, dependsOn, title, priority);
      process.stdout.write(`Created task ${label(task)} (${task.state}, ${task.type}) in ${task.dir}\n`);
      if (dependsOn.length > 0) {
        process.stdout.write(`Depends on: ${listDependencies(db, task.id).map(refWithState).join(", ")}\n`);
      }
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError ||
        err instanceof WorkingDirectoryError ||
        err instanceof EmptyModelError ||
        err instanceof UnknownProjectError ||
        err instanceof ProjectArchivedError ||
        err instanceof UnknownTaskTypeError ||
        err instanceof TaskTypeRequiredError ||
        err instanceof TypeNeedsRepositoryError ||
        err instanceof TaskTitleError ||
        err instanceof HumanTaskModelError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task list") {
    if (rest.length > 0) {
      process.stderr.write(LIST_USAGE);
      return 1;
    }
    if (mine && agentsOnly) {
      process.stderr.write("Give --mine or --agents, not both: without either, every task is listed.\n");
      return 1;
    }
    let minPriority: Priority | undefined;
    if (minPriorityOption !== undefined) {
      try {
        minPriority = checkPriority(minPriorityOption);
      } catch (err) {
        if (!(err instanceof UnknownPriorityError)) throw err;
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
    }
    if (sortOption !== undefined && sortOption !== "priority") {
      process.stderr.write(`"${sortOption}" is not a way to sort tasks: it is priority.\n`);
      return 1;
    }
    const db = openDatabase();
    let tasks;
    let anyClosed;
    // Each creator's label; a creator may be outside the list (another project, closed).
    const creators = new Map<number, string>();
    const typeTexts = new Map<string, string>();
    let held;
    let seen = new Map<number, number>();
    let withLead = new Map<number, { id: number; project: string }>();
    let leading = new Set<number>();
    // The tasks at full permissions, started or to start so (decision 15): they carry the mark.
    const full = new Set<number>();
    try {
      withLead = tasksWithLead(db);
      leading = leadsWaiting(db);
      tasks = listTasks(db, { all, project });
      const floor = minPriority === undefined ? 0 : priorityRank(minPriority);
      tasks = tasks.filter((t) => priorityRank(t.priority) >= floor);
      // --mine: the tasks the developer works (a human type, ADR 0018); --agents: the others.
      const whose = (t: { type: string }): boolean => (mine ? isHuman(t.type) : agentsOnly ? !isHuman(t.type) : true);
      tasks = tasks.filter(whose);
      // Highest first; the sort is stable and the list comes in id order, so ties keep the lowest id first.
      if (sortOption === "priority") tasks = [...tasks].sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority) || a.id - b.id);
      seen = triageSeenCounts(db);
      held = listHeld(db);
      const variables = daemonVariables();
      for (const t of tasks) if (!isHuman(t.type) && taskPermissions(db, t, variables).level === "full") full.add(t.id);
      anyClosed = !all && tasks.length === 0 && listTasks(db, { all: true, project }).some((t) => priorityRank(t.priority) >= floor && whose(t));
      for (const t of tasks) typeTexts.set(t.type, typeLabelFor(db, t.type));
      for (const t of tasks) {
        if (t.createdBy !== null && !creators.has(t.createdBy)) creators.set(t.createdBy, label(getTask(db, t.createdBy)));
      }
    } catch (err) {
      if (!(err instanceof UnknownProjectError)) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
    if (tasks.length === 0) {
      process.stdout.write(minPriority !== undefined || mine || agentsOnly ? "No task matches.\n" : all ? "No tasks.\n" : "No open tasks.\n");
      if (anyClosed) process.stdout.write('Use "sameboard task list --all" to see closed tasks.\n');
      return 0;
    }
    const labelWidth = Math.max(...tasks.map((t) => label(t).length));
    const stateWidth = Math.max(...tasks.map((t) => t.state.length));
    for (const t of tasks) {
      const reason = t.state === "failed" && t.failureReason ? `  (${t.failureReason})` : "";
      // A triage task seen again by other agents says how often.
      const times = seen.get(t.id) ?? 1;
      const seenAgain = t.triage && times > 1 ? `, seen ${times} times` : "";
      const from = t.createdBy !== null ? `  (${t.triage ? "triage from" : "from"} ${creators.get(t.createdBy)}${seenAgain})` : "";
      // A held task: Ready, not started until the tasks named here are Done.
      const holders = held.get(t.id);
      const depends = holders ? `  (depends on ${holders.map(label).join(", ")})` : "";
      const type = `[${typeTexts.get(t.type)}] `;
      // In Attention, but not waiting for the developer: its ask is with its lead, or it is a lead waiting for its slices.
      const its = withLead.get(t.id);
      const lead = its !== undefined ? `  (with its lead ${label(its)})` : leading.has(t.id) ? "  (waiting for its slices)" : "";
      const mark = full.has(t.id) ? "  full permissions" : "";
      const level = t.priority === DEFAULT_PRIORITY ? "" : `${priorityLabel(t.priority)}  `;
      process.stdout.write(
        `${label(t).padEnd(labelWidth)}  ${t.state.padEnd(stateWidth)}  ${level}${type}${oneLine(taskName(t))}${from}${depends}${reason}${lead}${mark}\n`,
      );
    }
    return 0;
  }

  if (command === "ask list") {
    const db = openDatabase();
    let asks;
    // A paused task has no ask, so no kind: narrowed to one, the list leaves it out.
    let paused: PausedTask[] = [];
    try {
      asks = listOpenAsks(db, kindOption as AskKind | undefined);
      if (kindOption === undefined) paused = listPaused(db);
    } catch (err) {
      if (!(err instanceof UnknownAskKindError)) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
    if (asks.length === 0 && paused.length === 0) {
      process.stdout.write(kindOption === undefined ? "No open asks.\n" : `No open ${kindOption} asks.\n`);
      return 0;
    }
    const entries = asks.map((a) => {
      const question = a.question.replace(/^(?=.)/gm, "    ");
      const n = a.decisions.length;
      const more = n === 0 ? "" : `    (${n} decision${n === 1 ? "" : "s"}: sameboard ask show ${askLabel(a)})\n`;
      const dismissed = dismissalLine(a.dismissal, label({ id: a.taskId, project: a.taskProject }));
      const passed = recommendationLines(a.recommendation, a.passedBy ?? undefined, a.passedBySameboard).map((l) => l.replace(/^(?=.)/gm, "    ") + "\n").join("");
      const text = `Ask ${askLabel(a)} · ${a.kind} · task ${label({ id: a.taskId, project: a.taskProject })} · ${oneLine(a.taskName)}\n${dismissed}${passed}${question}\n${more}`;
      return { createdAt: a.createdAt, priority: a.priority, text };
    });
    for (const p of paused) {
      const dismissed = dismissalLine(p.dismissal, label({ id: p.taskId, project: p.taskProject }));
      const text = `${label({ id: p.taskId, project: p.taskProject })}: ${p.line} · ${oneLine(p.taskName)}\n${dismissed}`;
      entries.push({ createdAt: p.createdAt, priority: p.priority, text });
    }
    entries.sort(compareWaiting);
    process.stdout.write(entries.map((e) => e.text).join("\n"));
    return 0;
  }

  if (command === "ask show") {
    const [id, ...extra] = rest;
    const wanted = id === undefined ? undefined : parseAskLabel(id);
    if (id === undefined || wanted === undefined || extra.length > 0) {
      process.stderr.write(ASK_SHOW_USAGE);
      return 1;
    }
    const db = openDatabase();
    let task;
    let ask;
    let creator;
    let itsLead;
    let waits = false;
    try {
      task = getTask(db, wanted.taskId);
      ask = listAsksForTask(db, task.id)[wanted.seq - 1];
      creator = task.createdBy === null ? undefined : getTask(db, task.createdBy);
      itsLead = waitsForLead(db, task.id);
      // The ask of a lead in a side run waits for you too, its task Ready or Doing (task 498).
      waits = task.state === "attention" || (ask !== undefined && sideRunAsk(db, task.id)?.id === ask.id);
    } catch (err) {
      if (!(err instanceof UnknownTaskError)) throw err;
    } finally {
      db.close();
    }
    if (task === undefined || ask === undefined) {
      process.stderr.write(`${new UnknownAskError(id).message}\n`);
      return 1;
    }
    const lines = [
      `Ask ${askLabel(ask)} · ${ask.kind} · task ${label(task)} · ${task.state} · asked ${localMinute(ask.createdAt)}`,
      oneLine(taskName(task)),
      "",
      ...recommendationLines(ask.recommendation, creator, ask.passedBySameboard),
      ask.question,
      ...decisionLines(ask.decisions),
      "",
    ];
    if (ask.answer !== null) lines.push(ask.answeredBy !== null ? `Answered by lead ${label(ask.answeredBy)}:` : isAutomaticAnswer(ask.answer) ? "Sameboard's automatic answer:" : "Your answer:", ask.answer);
    else if (task.state === "attention" && ask.kind === "waiting") lines.push("Waiting for its slices, not for you.");
    else if (itsLead !== undefined) lines.push(`With its lead ${label(itsLead)}, not in your queue; you can still answer it: sameboard task tell ${task.id} <answer>.`);
    else if (waits && ask.decisions.length > 0) {
      const all = ask.decisions.every((d) => d.recommended !== undefined) ? ", --recommended" : "";
      lines.push(`Waiting for your answer: sameboard task tell ${task.id} --pick <n> (one number per decision, as in 1,2)${all}, or your own words.`);
    } else lines.push(waits ? "Waiting for your answer." : "Never answered.");
    process.stdout.write(lines.join("\n") + "\n");
    return 0;
  }

  if (command === "task show") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(SHOW_USAGE);
      return 1;
    }
    const db = openDatabase();
    let task;
    let conversation;
    let attachments: ReturnType<typeof listAttachments> = new Map();
    let pullRequests;
    let approved;
    let itsLead;
    let leads = false;
    let places: Map<number, QueuePlace> = new Map();
    let docs;
    let creator;
    let dependsOn;
    let neededBy;
    let holders;
    let model;
    let permissions;
    let added;
    let servers: ListEntry[] = [];
    let rules: ListEntry[] = [];
    let usage;
    let hold: Hold | undefined;
    let heldShare: number | undefined;
    let threshold: Hold | undefined;
    let thresholdShare: number | undefined;
    let sideAsk: number | undefined;
    let typeText = "";
    try {
      task = getTask(db, Number(id));
      usage = taskUsage(db, task.id);
      hold = activeHold(db);
      heldShare = hold === undefined ? undefined : holdShare(db, hold);
      threshold = thresholdHold(db);
      thresholdShare = threshold === undefined ? undefined : holdShare(db, threshold);
      permissions = taskPermissions(db, task, daemonVariables());
      added = addedPermissions(db, task);
      servers = taskMcpServers(db, task);
      rules = taskRules(db, task);
      // As the daemon works it out at the run's start, with the running daemon's variables.
      model = settingValue(db, "model", { task }, daemonVariables());
      dependsOn = listDependencies(db, task.id);
      neededBy = listDependents(db, task.id);
      holders = heldBy(db, task.id);
      creator = task.createdBy === null ? undefined : getTask(db, task.createdBy);
      conversation = listConversation(db, task.id);
      attachments = listAttachments(db, task.id);
      pullRequests = listPullRequests(db, task.id);
      approved = waitsToMerge(db, task.id);
      itsLead = waitsForLead(db, task.id);
      sideAsk = sideRunAsk(db, task.id)?.id;
      leads = leadWaits(db, task.id);
      places = mergeQueuePlaces(db);
      docs = listDocs(db, { task: task.id });
      typeText = typeLabelFor(db, task.type);
    } catch (err) {
      if (!(err instanceof UnknownTaskError)) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
    const lines = [`Task ${label(task)} · ${task.state} · created ${localMinute(task.createdAt)}`];
    lines.push(`Project: ${task.project}`);
    if (task.title !== null) lines.push(`Title: ${task.title}`);
    lines.push(`Type: ${typeText}`);
    lines.push(`Priority: ${priorityLabel(task.priority)}`);
    const sightings = conversation.filter((m) => m.seenBy !== null).length;
    const seenTimes = sightings > 0 ? `, seen ${sightings + 1} times` : "";
    if (creator) lines.push(task.triage ? `Triage: filed by ${label(creator)}${seenTimes}` : `Created by: ${label(creator)}`);
    if (task.failureReason) lines.push(`Failed: ${task.failureReason}`);
    if (itsLead !== undefined) lines.push(`With its lead: ${label(itsLead)} (its ask is not in your queue until the lead passes it on; you can still answer it)`);
    if (leads) lines.push("Waiting for its slices");
    if (dependsOn.length > 0) lines.push(`Depends on: ${dependsOn.map(refWithState).join(", ")}`);
    const waiting = holders.filter((h) => h.state !== "dropped");
    if (waiting.length > 0) {
      lines.push(`Held: waiting for ${waiting.map(label).join(", ")} to be Done.`);
    }
    // A human task has no agent (ADR 0018): no hold, model, usage or permissions apply to it.
    const human = isHuman(task.type);
    // Every other Ready task waits for the hold of every start (a limit's, or a level 2 or 3 of a window's thresholds), if one acts.
    if (human) {
      // Nothing: the holds are about agents.
    } else if (task.state === "ready" && holders.length === 0 && hold !== undefined) lines.push(`${holdText(hold, heldShare)}.`);
    // Else a task never started waits for a threshold hold, if one acts.
    else if (task.state === "ready" && holders.length === 0 && task.sessionId === null && threshold !== undefined) {
      lines.push(`${thresholdLine(threshold, thresholdShare)}.`);
    }
    // A dropped task never becomes Done: said in words, with the two ways out, while it can still hold this task.
    const dropped = dependsOn.filter((d) => d.state === "dropped");
    if (dropped.length > 0 && (holders.length > 0 || task.state === "backlog")) {
      const names = `${dropped.map(label).join(", ")} ${dropped.length === 1 ? "was" : "were"} dropped`;
      const ways = `Remove the dependency (sameboard task edit ${task.id} --no-depends-on) or drop this task (sameboard task close ${task.id} --drop).`;
      lines.push(
        holders.length > 0
          ? `Held by a dropped task: ${names}, so this task will not start. ${ways}`
          : `Depends on a dropped task: ${names}, so this task will not start when made Ready. ${ways}`,
      );
    }
    if (neededBy.length > 0) lines.push(`Needed by: ${neededBy.map(refWithState).join(", ")}`);
    if (task.dir) lines.push(`Directory: ${task.dir}`);
    if (task.repository !== null) lines.push(`Repository: ${task.repository}`);
    const from = model.origin.kind === "task" || model.origin.kind === "default" ? "" : ` (${originText(model.origin, "model")})`;
    if (human) lines.push("Worked by: you (no agent starts it)");
    if (!human) lines.push(`Model: ${model.value ?? "default"}${from}`);
    if (usage !== undefined) lines.push(`Usage: ${usageText(usage)}`);
    if (!human) lines.push(`Permissions: ${permissionsText(permissions)}`);
    // What a confined run adds to the built-in lists, as its next run reads them.
    if (!human && permissions.level === "confined") {
      if (added.hosts.length > 0) lines.push(`  Hosts added: ${entriesText(added.hosts)}`);
      if (added.read.length > 0) lines.push(`  Readable added: ${entriesText(added.read)}`);
      if (added.write.length > 0) lines.push(`  Writable added: ${entriesText(added.write)}`);
      // sameboard's own server always; the person's own ones named for it, when any.
      if (servers.length > 0) lines.push(`  MCP servers: sameboard, ${entriesText(servers)}`);
    }
    // The developer's rules its agent is told, in that order, one per line: a rule can be 500 characters.
    if (!human && rules.length > 0) lines.push("Rules:", ...rules.map((r) => `  ${r.entry} (${originText(r.origin)})`));
    if (task.worktree) lines.push(`Worktree: ${task.worktree}`);
    if (task.branch) lines.push(`Branch: ${task.branch}`);
    if (pullRequests.length > 0) {
      lines.push(
        "Pull requests:",
        ...pullRequests.map(
          (p) => {
            const place = places.get(p.id);
            const approval = p.approvedHead === null ? "" : `  approved at ${shortHash(p.approvedHead)}`;
            return `  ${p.url}  ${p.state}${approval}${place === undefined ? "" : `, ${queuePlaceWords(place)}`}`;
          },
        ),
      );
      if (approved) lines.push("Approved: waits to merge, not for you.");
    }
    if (docs.length > 0) {
      const width = Math.max(...docs.map((d) => String(d.id).length));
      lines.push("Docs:", ...docs.map((d) => `  ${String(d.id).padStart(width)}  ${d.title}`));
    }
    lines.push("", task.description);
    const answered = new Set(conversation.map((m) => m.answers).filter((id) => id !== null));
    const attached = (m: { id: number }): string[] => {
      const list = attachments.get(m.id);
      return list === undefined ? [] : [attachedLine(list)];
    };
    for (const m of conversation) {
      if (m.kind === "question") {
        // The ask of a lead in a side run waits for you too, its task Ready or Doing (task 498).
        const open = !answered.has(m.id) && (task.state === "attention" || sideAsk === m.id);
        const status = answered.has(m.id)
          ? ""
          : !open
            ? " (never answered)"
            : m.askKind === "waiting"
              ? " (waiting for its slices)"
              : itsLead !== undefined
                ? ` (with its lead ${label(itsLead)})`
                : " (waiting for your answer)";
        lines.push("", rule(`Ask ${m.label} · ${m.askKind}${status}`), ...recommendationLines(m.recommendation, creator, m.passedBySameboard), m.body, ...attached(m), ...decisionLines(m.decisions));
      } else if (m.answeredBy !== null) {
        // An answer a lead's agent wrote in your place (answer_task).
        const waiting = m.deliveredAt === null && task.state !== "doing" ? " (not handed over yet)" : "";
        lines.push("", `Answered by lead ${label(m.answeredBy)}${waiting}:`, m.body, ...attached(m));
      } else if (m.kind === "developer" && m.answers !== null) {
        // An answer is stamped when the run carrying it asks again or ends: during that run it is with the agent.
        const waiting = m.deliveredAt === null && task.state !== "doing" ? " (not handed over yet)" : "";
        lines.push("", `${isAutomaticAnswer(m.body) ? "Sameboard's automatic answer" : "Your answer"}${waiting}:`, m.body, ...attached(m));
      } else if (m.kind === "developer" && isSideWake(m.body)) {
        // What sameboard told a lead it woke for its slices beside its own open ask (task 498): not yours.
        const waiting = m.deliveredAt === null ? " (not handed over yet)" : "";
        lines.push("", `Sameboard's automatic message${waiting}:`, m.body, ...attached(m));
      } else if (m.kind === "developer" && human) {
        // On a task you work yourself, what you wrote is a note (ADR 0018, decision 10).
        lines.push("", rule(`Your note (${localMinute(m.createdAt)})`), m.body, ...attached(m));
      } else if (m.kind === "developer") {
        // Context you sent, stamped when Claude Code gave it to the agent: when its current
        // action ended if it was at work, else at the start of its next run.
        const handed = m.deliveredAt === null ? "not handed over yet" : `handed over at ${localMinute(m.deliveredAt)}`;
        lines.push("", rule(`Your ${m.urgent ? "urgent " : ""}message (${handed})`), m.body, ...attached(m));
      } else if (m.seenBy !== null) {
        // A sighting: the agent of another task saw this triage task's problem again.
        lines.push("", rule(`Seen again by ${m.seenBy.project}#${m.seenBy.id} (${localMinute(m.createdAt)})`), m.body, ...attached(m));
      } else {
        // The agent's notes, and sameboard's lines (a pause).
        lines.push("", rule(m.kind === "note" ? "Note from the agent" : "Sameboard"), m.body, ...attached(m));
      }
    }
    process.stdout.write(lines.join("\n") + "\n");
    return 0;
  }

  if (command === "task tell") {
    const [id, ...words] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || (words.length === 0 && file === undefined && pick === undefined && !recommended)) {
      process.stderr.write(TELL_USAGE);
      return 1;
    }
    let picks: Picks | undefined;
    if (pick !== undefined && recommended) {
      process.stderr.write("Give either --pick or --recommended, not both.\n");
      return 1;
    }
    if (now && (pick !== undefined || recommended)) {
      process.stderr.write("--now goes with a message, not with --pick or --recommended: those answer a question, and no agent is working then.\n");
      return 1;
    }
    if (recommended) picks = "recommended";
    if (pick !== undefined) {
      if (!/^\s*[1-9]\d*(\s*,\s*[1-9]\d*)*\s*$/.test(pick)) {
        process.stderr.write(`--pick takes one option number per decision, separated by commas, as in --pick 1,2. Got "${pick}".\n`);
        return 1;
      }
      picks = pick.split(",").map(Number);
    }
    let text = words.join(" ");
    if (file !== undefined) {
      if (words.length > 0) {
        process.stderr.write("Give the message either as text or with --file, not both.\n");
        return 1;
      }
      const read = await readSource(file);
      if ("error" in read) {
        process.stderr.write(`${read.error}\n`);
        return 1;
      }
      if (read.text.trim() === "") {
        process.stderr.write(`The message is empty: ${file === "-" ? "standard input" : file} has no text.\n`);
        return 1;
      }
      text = read.text;
    }
    const db = openDatabase();
    try {
      const told = tellTask(db, Number(id), picks === undefined ? text : { picks, comment: text }, { now });
      const name = label(told.task);
      process.stdout.write(
        told.outcome === "answered"
          ? `Answered ${name} (question ${told.label}). Its agent resumes.\n`
          : told.outcome === "resumed"
            ? `Sent to ${name}. Its agent resumes.\n`
            : told.urgent
            ? `Sent now to ${name}. Its current action is being stopped.\n`
            : told.running
            ? `Sent to ${name}. Its agent gets it when its current action ends.\n`
            : `Kept for ${name}. Its agent gets it when it next runs.\n`,
      );
      for (const name of told.withdrawn) process.stdout.write(`Approval of ${name} withdrawn.\n`);
      if (now && !(told.outcome === "kept" && told.urgent)) {
        process.stdout.write(`No agent is working on ${name}, so --now changed nothing.\n`);
      }
      // What the numbers turned out to mean, so that a wrong one is seen at once.
      if (picks !== undefined && told.outcome === "answered") process.stdout.write(`\n${told.answer}\n`);
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError ||
        err instanceof TaskIsClosedError ||
        err instanceof HumanTaskTellError ||
        err instanceof LeadAnsweringSlicesError ||
        err instanceof EmptyMessageError ||
        err instanceof PicksError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }


  if (command === "task note") {
    const [id, ...words] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || words.length === 0) {
      process.stderr.write(NOTE_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const { task } = noteTask(db, Number(id), words.join(" "));
      process.stdout.write(`Noted on ${label(task)}.\n`);
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError || err instanceof NotHumanNoteError || err instanceof TaskIsClosedError || err instanceof EmptyMessageError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task pause") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(PAUSE_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      process.stdout.write(`Pausing ${label(requestPause(db, Number(id)))}.\n`);
      return 0;
    } catch (err) {
      const refused = err instanceof UnknownTaskError || err instanceof NoAgentWorkingError || err instanceof HumanTaskNoAgentError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task approve" || command === "task unapprove") {
    const approving = command === "task approve";
    const [id, ...extra] = rest;
    const numbered = (text: string | undefined) => text !== undefined && /^[1-9]\d*$/.test(text);
    if (!numbered(id) || extra.length > 0 || (prOption !== undefined && !numbered(prOption))) {
      process.stderr.write(approving ? APPROVE_USAGE : UNAPPROVE_USAGE);
      return 1;
    }
    const pr = prOption === undefined ? undefined : Number(prOption);
    const db = openDatabase();
    try {
      if (approving) {
        const { pullRequest, added } = approvePullRequest(db, Number(id), pr);
        const at = `${pullRequestName(pullRequest.url)} at ${shortHash(pullRequest.approvedHead!)}`;
        process.stdout.write(added ? `Approved ${at}.\n` : `Already approved: ${at}.\n`);
      } else {
        const { pullRequest } = withdrawApproval(db, Number(id), pr);
        process.stdout.write(`Approval of ${pullRequestName(pullRequest.url)} withdrawn.\n`);
      }
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError || err instanceof ApprovalRefusedError || err instanceof TaskIsClosedError || err instanceof HumanTaskNoAgentError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task close") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(CLOSE_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const task = closeTask(db, Number(id), drop ? "dropped" : "done");
      process.stdout.write(`Closed task ${task.id} (${task.state}).\n`);
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError ||
        err instanceof TaskDoingError ||
        err instanceof TaskAlreadyClosedError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task ready") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(READY_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const task = readyTask(db, Number(id));
      process.stdout.write(`Task ${task.id} is ready.\n`);
      return 0;
    } catch (err) {
      const refused = err instanceof UnknownTaskError || err instanceof TaskNotInBacklogError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task backlog") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(BACKLOG_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const task = backlogTask(db, Number(id));
      process.stdout.write(`Task ${task.id} is back in the Backlog.\n`);
      return 0;
    } catch (err) {
      const refused = err instanceof UnknownTaskError || err instanceof TaskNotBackloggableError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task start") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(START_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const task = startTask(db, Number(id));
      process.stdout.write(`Started ${label(task)}: it is Doing. Close it with sameboard task close ${task.id}, or put it back with sameboard task ready ${task.id}.\n`);
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError || err instanceof NotHumanTaskError || err instanceof TaskNotReadyError || err instanceof TaskHeldError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task link") {
    const [id, address, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || address === undefined || extra.length > 0) {
      process.stderr.write(LINK_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const { task, pullRequest, added } = linkPullRequest(db, Number(id), address);
      process.stdout.write(
        added
          ? `Linked ${pullRequest.url} to ${label(task)}: sameboard follows it from the daemon's next check.\n`
          : `${pullRequest.url} was already linked to ${label(task)}.\n`,
      );
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError || err instanceof NotHumanTaskError || err instanceof PullRequestUrlError || err instanceof TaskClosedError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task watch") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(WATCH_USAGE);
      return 1;
    }
    // A human task has no agent, so nothing to watch (ADR 0018).
    {
      const db = openDatabase();
      try {
        const task = getTask(db, Number(id));
        if (isHuman(task.type)) {
          process.stderr.write(`${new HumanTaskNoAgentError(task, "watch").message}\n`);
          return 1;
        }
      } catch (err) {
        if (!(err instanceof UnknownTaskError)) throw err;
      } finally {
        db.close();
      }
    }
    return watchTask(Number(id), { all, follow });
  }

  if (command === "task retry") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(RETRY_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const task = retryTask(db, Number(id), { fresh });
      process.stdout.write(
        fresh
          ? `Task ${task.id} is ready again; it will start over in a new session. The agent will not remember earlier asks and answers.\n`
          : task.sessionId === null
            ? `Task ${task.id} is ready again; its agent never ran, so it starts from its description.\n`
            : `Task ${task.id} is ready again; its session will be resumed.\n`,
      );
      return 0;
    } catch (err) {
      const refused = err instanceof UnknownTaskError || err instanceof TaskNotFailedError || err instanceof HumanTaskNoAgentError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task reopen") {
    const [id, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || extra.length > 0) {
      process.stderr.write(REOPEN_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const { task, heldAgain } = reopenTask(db, Number(id));
      const ask = task.state === "attention" ? openAskFor(db, task.id) : undefined;
      process.stdout.write(
        task.state === "backlog"
          ? `Task ${task.id} is reopened, in the Backlog${isHuman(task.type) ? "" : ": its agent never ran"}. Release it with sameboard task ready ${task.id}.\n`
          : ask === undefined
            ? `Task ${task.id} is reopened, paused: write to it with sameboard task tell ${task.id} to resume its session.\n`
            : `Task ${task.id} is reopened, in attention on ask ${task.id}-${ask.seq}: answer it with sameboard task tell ${task.id} to resume its session.\n`,
      );
      if (heldAgain.length > 0) {
        process.stdout.write(`Held again until it is Done:\n${heldAgain.map((t) => `  ${t.project}#${t.id} ${t.title}\n`).join("")}`);
      }
      return 0;
    } catch (err) {
      const refused = err instanceof UnknownTaskError || err instanceof TaskNotClosedError || err instanceof TypeGoneError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task move") {
    const [id, name, ...extra] = rest;
    if (id === undefined || !/^[1-9]\d*$/.test(id) || name === undefined || extra.length > 0) {
      process.stderr.write(MOVE_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      const { task, from } = moveTask(db, Number(id), name);
      process.stdout.write(`Moved task ${task.id} to ${task.project} (was ${from}).\n`);
      return 0;
    } catch (err) {
      const refused =
        err instanceof UnknownTaskError ||
        err instanceof UnknownProjectError ||
        err instanceof ProjectArchivedError ||
        err instanceof TaskAlreadyInProjectError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "task edit") {
    const [id, ...extra] = rest;
    const changesModel = model !== undefined || defaultModel;
    const changesDescription = descriptionOption !== undefined || descriptionFile !== undefined;
    const changesDependencies = dependsOnOption !== undefined || noDependsOn;
    const changesType = typeOption !== undefined;
    const changesTitle = title !== undefined || noTitle;
    const changesDir = dir !== undefined;
    const changesPriority = priorityOption !== undefined;
    // At most one of --model and --default-model, at most one of --description and
    // --description-file, at most one of --depends-on and --no-depends-on, and at
    // least one change.
    if (
      id === undefined ||
      !/^[1-9]\d*$/.test(id) ||
      extra.length > 0 ||
      (model !== undefined && defaultModel) ||
      (descriptionOption !== undefined && descriptionFile !== undefined) ||
      (dependsOnOption !== undefined && noDependsOn) ||
      (title !== undefined && noTitle) ||
      (!changesModel && !changesDescription && !changesDependencies && !changesType && !changesTitle && !changesDir && !changesPriority)
    ) {
      process.stderr.write(EDIT_USAGE);
      return 1;
    }
    const dependsOn = dependsOnOption === undefined ? [] : parseDependsOn(dependsOnOption);
    if (dependsOn === undefined) {
      process.stderr.write(DEPENDS_ON_FORM);
      return 1;
    }
    let priority: Priority | undefined;
    if (priorityOption !== undefined) {
      try {
        priority = checkPriority(priorityOption);
      } catch (err) {
        if (!(err instanceof UnknownPriorityError)) throw err;
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
    }
    let description = descriptionOption;
    if (descriptionFile !== undefined) {
      const read = await readSource(descriptionFile);
      if ("error" in read) {
        process.stderr.write(`${read.error}\n`);
        return 1;
      }
      if (read.text.trim() === "") {
        process.stderr.write(
          `The description is empty: ${descriptionFile === "-" ? "standard input" : descriptionFile} has no text.\n`,
        );
        return 1;
      }
      description = read.text;
    }
    const db = openDatabase();
    try {
      const before = changesType ? getTask(db, Number(id)) : undefined;
      const { task, previousModel } = editTask(db, Number(id), {
        ...(changesModel ? { model: defaultModel ? null : model } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(changesDependencies ? { dependsOn } : {}),
        ...(changesType ? { type: typeOption } : {}),
        ...(changesTitle ? { title: noTitle ? null : title } : {}),
        ...(dir !== undefined ? { dir } : {}),
        ...(priority !== undefined ? { priority } : {}),
      });
      const shown = (m: string | null) => m ?? "the default";
      if (changesModel) {
        process.stdout.write(
          `Task ${task.id} runs on ${task.model === null ? "the default model" : `model ${task.model}`} (was ${shown(previousModel)}).` +
            (task.state === "doing" ? " The agent at work keeps its model; the new one applies from the next run." : "") +
            "\n",
        );
      }
      if (changesDescription) {
        const started = task.state !== "backlog" && task.state !== "ready";
        process.stdout.write(
          `Task ${task.id}'s description changed.` +
            (started ? " Its agent has started and keeps the description it started with." : "") +
            "\n",
        );
      }
      if (changesTitle) {
        process.stdout.write(
          task.title === null
            ? `Task ${task.id} has no title now: it is named by the first line of its description.\n`
            : `Task ${task.id} is titled "${task.title}" now.\n`,
        );
      }
      if (changesDir) {
        process.stdout.write(`Task ${task.id} works in ${task.dir} now.\n`);
      }
      if (changesPriority) {
        process.stdout.write(`Task ${task.id} has priority ${priorityLabel(task.priority)} now.\n`);
      }
      if (changesType) {
        // A hand-over (ADR 0018): the type was the developer's own and is an agent's now.
        const handedOver = before !== undefined && isHuman(before.type) && !isHuman(task.type);
        process.stdout.write(
          `Task ${task.id} is ${article(task.type)} ${task.type} task now.` +
            (!handedOver
              ? ""
              : task.state === "backlog"
                ? " It stays in the Backlog until you make it Ready."
                : " Its agent starts afresh from its description and your notes once it is claimed (Ready).") +
            "\n",
        );
      }
      if (changesDependencies) {
        const now = listDependencies(db, task.id);
        const holders = heldBy(db, task.id);
        // Only a Ready task never started is held; say so when a list was set on one that will not be.
        const free = now.length > 0 && holders.length === 0 && task.state !== "backlog" && now.some((d) => d.state !== "done");
        process.stdout.write(
          (now.length === 0
            ? `Task ${task.id} depends on nothing now.`
            : `Task ${task.id} depends on ${now.map(refWithState).join(", ")}.`) +
            (holders.length > 0 ? ` It is held until ${holders.map(label).join(", ")} ${holders.length === 1 ? "is" : "are"} Done.` : "") +
            (free ? " It has already started, so it is not held." : "") +
            "\n",
        );
      }
      return 0;
    } catch (err) {
      if (err instanceof EmptyModelError) {
        process.stderr.write("A model name is required: pass --model <name>, or --default-model.\n");
        return 1;
      }
      if (err instanceof EmptyDescriptionError) {
        process.stderr.write("A task description is required: pass --description \"<text>\" or --description-file <path>.\n");
        return 1;
      }
      const refused =
        err instanceof UnknownTaskError ||
        err instanceof TaskAlreadyClosedError ||
        err instanceof SelfDependencyError ||
        err instanceof DependencyCircleError ||
        err instanceof UnknownTaskTypeError ||
        err instanceof TaskTypeRequiredError ||
        err instanceof TypeNeedsRepositoryError ||
        err instanceof TaskTypeFixedError ||
        err instanceof TaskDirFixedError ||
        err instanceof WorkingDirectoryError ||
        err instanceof TaskTitleError ||
        err instanceof HumanTaskModelError ||
        err instanceof HumanTaskHasModelError;
      if (!refused) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "project") {
    return projectCommand(rest, all);
  }

  if (command === "config") {
    return configCommand(rest, project, repoOption, yes, levelOption);
  }

  if (command === "doc") {
    return docCommand(rest, { title, file, project, task: taskOption, folder, noFolder, noTask });
  }

  if (command === "usage") {
    if (rest.length > 0 || (lift && fromLogs)) {
      process.stderr.write(USAGE_USAGE);
      return 1;
    }
    const db = openDatabase();
    try {
      if (lift) {
        const lifted = liftHold(db);
        process.stdout.write(
          lifted.length === 0
            ? "No hold to lift.\n"
            : `Lifted the hold on the ${lifted.map((h) => `${h.name} ${h.kind === "limit" ? "limit" : "window"}`).join(" and the ")}: tasks start again at the daemon's next poll.\n`,
        );
        return 0;
      }
      if (fromLogs) {
        process.stdout.write(logFillText(fillUsageFromLogs(db, join(sameboardHome(), "logs"))));
        return 0;
      }
      const hold = holdLines(...holdOf(db));
      process.stdout.write((hold === "" ? "" : `${hold}\n`) + limitsText(claudeUsage(db)));
      return 0;
    } finally {
      db.close();
    }
  }

  if (command === "stats") {
    if (rest.length > 0) {
      process.stderr.write(STATS_USAGE);
      return 1;
    }
    if (leadOption !== undefined) {
      if (daysOption !== undefined || project !== undefined) {
        process.stderr.write("--lead shows a lead's whole life, of its own project: it takes no --days or --project.\n");
        return 1;
      }
      if (!/^[1-9]\d*$/.test(leadOption)) {
        process.stderr.write(`--lead takes a task number, not "${leadOption}".\n`);
        return 1;
      }
      const db = openDatabase();
      try {
        process.stdout.write(leadStatsText(leadStats(db, Number(leadOption), { isAutomatic: isAutomaticAnswer })));
        return 0;
      } catch (err) {
        if (err instanceof NotALeadError || err instanceof UnknownTaskError) {
          process.stderr.write(`${err.message}\n`);
          return 1;
        }
        throw err;
      } finally {
        db.close();
      }
    }
    if (daysOption !== undefined && !/^[1-9]\d{0,4}$/.test(daysOption)) {
      process.stderr.write(`--days must be a whole number of 1 or more, not "${daysOption}".\n`);
      return 1;
    }
    const db = openDatabase();
    try {
      const days = daysOption === undefined ? undefined : Number(daysOption);
      const flows = flowStats(db, { days, project, isAutomatic: isAutomaticAnswer });
      process.stdout.write(
        `${statsText(flows)}\n${yourTasksText(flows)}\n${usageSection(usageSummary(db, { project }))}`,
      );
      return 0;
    } catch (err) {
      if (err instanceof UnknownProjectError) {
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
      throw err;
    } finally {
      db.close();
    }
  }

  if (command === "try") {
    if (rest.length > 0) {
      process.stderr.write(TRY_USAGE);
      return 1;
    }
    return trySameboard({ skipChecks, open: !noOpen, model });
  }

  if (command === "doctor") {
    if (rest.length > 0) {
      process.stderr.write("Usage: sameboard doctor\n");
      return 1;
    }
    const checks = await checkPrerequisites();
    for (const c of checks) process.stdout.write(`${checkLine(c)}\n`);
    return checks.some((c) => c.level === "block") ? 1 : 0;
  }

  if (command === "start" || command === "restart" || command === "stop" || command === "status") {
    if (rest.length > 0 || (all && command !== "status") || (others && command !== "stop")) {
      const options = { start: " [--max-agents <n>] [--skip-checks]", restart: " [--max-agents <n>] [--skip-checks]", stop: " [--others]", status: " [--all]" }[command];
      process.stderr.write(`Usage: sameboard ${command}${options}\n`);
      return 1;
    }
    if (command === "start" || command === "restart") {
      // Refused here, before anything is launched (or stopped).
      let maxAgents: number | undefined;
      try {
        maxAgents = maxAgentsFrom(maxAgentsOption);
        pagePortFrom();
      } catch (err) {
        if (!(err instanceof MaxAgentsError) && !(err instanceof PagePortError)) throw err;
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
      if (command === "restart") {
        // Checked before anything is stopped: a refusal leaves the running daemon as it is.
        if (!skipChecks && (await refusedByChecks())) {
          process.stderr.write("sameboard did not restart, and nothing was stopped. To restart anyway: sameboard restart --skip-checks\n");
          return 1;
        }
        const stopped = await stopDaemon();
        if (stopped !== 0) return stopped;
        return startInBackground(maxAgents, true);
      }
      return startInBackground(maxAgents, skipChecks);
    }
    if (command === "stop") return others ? stopOtherDaemons() : stopDaemon();
    return all ? showAllDaemons() : showStatus();
  }

  if (command === "daemon") {
    let maxAgents: number | undefined;
    let pagePort: number;
    try {
      maxAgents = maxAgentsFrom(maxAgentsOption);
      pagePort = pagePortFrom();
    } catch (err) {
      if (!(err instanceof MaxAgentsError) && !(err instanceof PagePortError)) throw err;
      process.stderr.write(`${err.message}\n`);
      return 1;
    }
    if (!skipChecks && (await refusedByChecks())) {
      process.stderr.write("sameboard did not start. To start anyway: sameboard daemon --skip-checks\n");
      return 1;
    }
    // Listen before starting: the pid file is written early in startup, and a
    // signal that lands then must stop the daemon, not kill the process.
    let onSignal!: () => void;
    const signalled = new Promise<void>((resolve) => (onSignal = resolve));
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    const unlisten = () => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    };
    let started: Awaited<ReturnType<typeof startDaemon>>;
    try {
      started = await startDaemon({ version: versionString(), maxAgents, pagePort });
    } catch (err) {
      unlisten();
      throw err;
    }
    if ("alreadyRunning" in started) {
      unlisten();
      process.stderr.write(`A daemon is already running (pid ${started.alreadyRunning}).\n`);
      return 1;
    }
    await signalled;
    unlisten();
    await started.daemon.stop();
    return 0;
  }

  process.stderr.write(`Unknown command: ${command}\n${helpText(typeNamesForHelp())}`);
  return 1;
}

// `sameboard project <subcommand> ...`.
function projectCommand(args: string[], all: boolean): number {
  const [sub, ...names] = args;
  const arity: Record<string, number> = { add: 1, list: 0, rename: 2, archive: 1, restore: 1, remove: 1 };
  if (sub === undefined || !(sub in arity) || names.length !== arity[sub]) {
    process.stderr.write(PROJECT_USAGE);
    return 1;
  }
  const [name, newName] = names as [string, string];
  const db = openDatabase();
  try {
    if (sub === "list") {
      const projects = listProjects(db, { all });
      const width = Math.max(...projects.map((p) => p.name.length));
      for (const p of projects) {
        const archived = p.archivedAt !== null ? "  archived" : "";
        process.stdout.write(`${p.name.padEnd(width)}  ${p.openTasks} open${archived}\n`);
      }
    } else if (sub === "add") {
      addProject(db, name);
      process.stdout.write(`Added project ${name}.\n`);
    } else if (sub === "rename") {
      renameProject(db, name, newName);
      process.stdout.write(`Renamed project ${name} to ${newName}.\n`);
    } else if (sub === "archive") {
      archiveProject(db, name);
      process.stdout.write(`Archived project ${name}.\n`);
    } else if (sub === "restore") {
      restoreProject(db, name);
      process.stdout.write(`Restored project ${name}.\n`);
    } else {
      removeProject(db, name);
      process.stdout.write(`Removed project ${name}.\n`);
    }
    return 0;
  } catch (err) {
    const refused =
      err instanceof ProjectNameError ||
      err instanceof ProjectExistsError ||
      err instanceof UnknownProjectError ||
      err instanceof ProjectAlreadyArchivedError ||
      err instanceof ProjectNotArchivedError ||
      err instanceof DefaultProjectError ||
      err instanceof ProjectHasOpenTasksError ||
      err instanceof ProjectHasTasksError ||
      err instanceof ProjectHasDocsError;
    if (!refused) throw err;
    process.stderr.write(`${err.message}\n`);
    return 1;
  } finally {
    db.close();
  }
}

// `sameboard config <subcommand> ...`: the values read with the variables of the daemon
// running on this store, which act there, and none when no daemon runs.
async function configCommand(
  args: string[],
  project: string | undefined,
  repo: string | undefined,
  yes: boolean,
  level: string | undefined,
): Promise<number> {
  const [sub, ...words] = args;
  const arity: Record<string, number[]> = { list: [0], get: [1], set: [2], unset: [1, 2] };
  if (sub === undefined || !(sub in arity) || !arity[sub]!.includes(words.length) || (level !== undefined && sub !== "set")) {
    process.stderr.write(CONFIG_USAGE);
    return 1;
  }
  // `--level <n>`: one number of a setting of levels (usage.hold-at), the others kept.
  const part = level === undefined ? undefined : /^\d+$/.test(level) ? Number(level) : NaN;
  if (part !== undefined && Number.isNaN(part)) {
    process.stderr.write(`--level takes the number of a level, not "${level}".\n`);
    return 1;
  }
  if (project !== undefined && repo !== undefined) {
    process.stderr.write("Give --repo or --project, not both: a value is set at one level.\n");
    return 1;
  }
  const [key, value] = words as [string, string];
  const entry = words[1];
  let place: SettingPlace;
  let where: string;
  try {
    if (repo !== undefined) {
      const repository = repositoryName(repo);
      place = { level: "repository", repository };
      where = `for repository ${repository}`;
    } else if (project !== undefined) {
      place = { level: "project", project };
      where = `for project ${project}`;
    } else {
      place = { level: "user" };
      where = "for you";
    }
  } catch (err) {
    if (!(err instanceof RepositoryNameError)) throw err;
    process.stderr.write(`${err.message}\n`);
    return 1;
  }
  const db = openDatabase();
  try {
    const variables = daemonVariables();
    if (sub === "list") {
      // A list: one row per entry, with the level it comes from (lists add up across levels).
      const rows = listSettings(db, place, variables).flatMap(({ option, setting }) => {
        const entries = option.kind === "list" ? listSettingEntries(db, option.key, place) : [];
        if (entries.length > 0) return entries.map((e) => [option.key, e.entry, originText(e.origin, option.key)]);
        return [[option.key, valueText(option, setting.value), originText(setting.origin, option.key)]];
      });
      process.stdout.write(table(rows));
    } else if (sub === "get") {
      const option = settingOption(key);
      const setting = settingValue(db, key, place, variables);
      const entries = option.kind === "list" ? listSettingEntries(db, key, place) : [];
      if (entries.length > 0) {
        process.stdout.write(entries.map((e) => `${e.entry} (${originText(e.origin, key)})\n`).join(""));
      } else {
        process.stdout.write(`${valueText(option, setting.value)} (${originText(setting.origin, key)})\n`);
      }
    } else if (sub === "set") {
      const option = settingOption(key);
      // A value with a warning (full permissions) is set only once it is confirmed:
      // typed `yes` at a terminal, or --yes for a script.
      const warning = confirmationFor(key, value);
      let confirmed = yes;
      if (warning !== undefined && !yes) {
        process.stdout.write(`${warning}\n`);
        if (!process.stdin.isTTY) {
          process.stderr.write(`Setting ${key} to ${value.trim()} needs a confirmation: run it in a terminal, or add --yes.\n`);
          return 1;
        }
        confirmed = await confirmByTyping(process.stdin, process.stdout);
        if (!confirmed) {
          const acting = settingValue(db, key, place, variables);
          process.stdout.write(`Nothing changed: ${key} stays ${valueText(option, acting.value)} ${where}.\n`);
          return 1;
        }
      }
      const stored = setSetting(db, key, value, place, { confirmed, part });
      if (option.kind === "list") {
        // set adds to a list: said in so many words, with what the level's list now holds.
        const added = (stored as string[]).at(-1)!;
        process.stdout.write(`Added ${added} to ${key} ${where}; it now holds: ${(stored as string[]).join(", ")}.\n`);
        process.stdout.write(
          option.entries?.kind === "rule"
            ? "Every agent in scope is told it from its next run.\n"
            : `A confined task reads it at its next run, a task waiting on an ask once answered.\n`,
        );
        if (option.notice !== undefined) process.stdout.write(`${option.notice}\n`);
        return 0;
      }
      process.stdout.write(`Set ${key} to ${valueText(option, stored)} ${where}.\n`);
      if (option.notice !== undefined) process.stdout.write(`${option.notice}\n`);
      const acting = settingValue(db, key, place, variables);
      if (acting.origin.kind === "variable") {
        process.stdout.write(`The running daemon uses ${valueText(option, acting.value)} (${originText(acting.origin)}) until it is restarted without it.\n`);
      }
    } else {
      const removed = unsetSetting(db, key, place, entry);
      if (entry !== undefined) process.stdout.write(`Removed ${entry.trim()} from ${key} ${where}.\n`);
      else process.stdout.write(removed ? `Unset ${key} ${where}.\n` : `${key} was not set ${where}.\n`);
    }
    return 0;
  } catch (err) {
    const refused =
      err instanceof UnknownSettingError ||
      err instanceof SettingLevelError ||
      err instanceof SettingValueError ||
      err instanceof ConfirmationNeededError ||
      err instanceof EntryPresentError ||
      err instanceof EntryAbsentError ||
      err instanceof UnknownProjectError;
    if (!refused) throw err;
    process.stderr.write(`${err.message}\n`);
    return 1;
  } finally {
    db.close();
  }
}

/** Where a doc belongs, as lists show it: its project, or its task `demo#4`. */
function docPlace(doc: Doc): string {
  return doc.taskId === null ? doc.project : label({ id: doc.taskId, project: doc.project });
}

const ID = /^[1-9]\d*$/;

// `sameboard doc <subcommand> ...`.
async function docCommand(
  args: string[],
  options: { title?: string; file?: string; project?: string; task?: string; folder?: string; noFolder?: true; noTask?: true },
): Promise<number> {
  const [sub, ...ids] = args;
  const fail = (message: string) => {
    process.stderr.write(message);
    return 1;
  };
  const { title, file, project, task, folder, noFolder, noTask } = options;
  const arity: Record<string, number> = { add: 0, list: 0, show: 1, edit: 1, remove: 1 };
  if (sub === undefined || !(sub in arity) || ids.length !== arity[sub]) return fail(DOC_USAGE);
  const [id] = ids;
  if (id !== undefined && !ID.test(id)) return fail(DOC_USAGE);
  // Which options each subcommand takes; any other is refused rather than ignored.
  const takes: Record<string, string[]> = {
    add: ["title", "file", "project", "task", "folder"],
    list: ["project", "task", "folder"],
    show: [],
    edit: ["title", "file", "folder", "noFolder", "task", "noTask"],
    remove: [],
  };
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && !takes[sub]!.includes(name)) return fail(DOC_USAGE);
  }
  if (project !== undefined && task !== undefined) return fail("Give either --project or --task, not both.\n");
  if (task !== undefined && !ID.test(task)) return fail(`"${task}" is not a task number.\n`);
  if (folder !== undefined && task !== undefined) {
    return fail("A task doc has no folder; folders are for a project's own docs. Give --folder with --project, or no --task.\n");
  }
  if (folder !== undefined && noFolder !== undefined) return fail("Give either --folder or --no-folder, not both.\n");
  if (task !== undefined && noTask !== undefined) return fail("Give either --task or --no-task, not both.\n");
  let body: string | undefined;
  if (file !== undefined) {
    const read = await readSource(file);
    if ("error" in read) return fail(`${read.error}\n`);
    if (read.text.trim() === "") return fail(`The doc is empty: ${file === "-" ? "standard input" : file} has no text.\n`);
    body = read.text;
  }
  if (sub === "add" && (title === undefined || body === undefined)) {
    return fail(`A doc needs a title and a text: sameboard doc add --title "<title>" --file <path>\n`);
  }
  if (
    sub === "edit" &&
    title === undefined &&
    body === undefined &&
    folder === undefined &&
    noFolder === undefined &&
    task === undefined &&
    noTask === undefined
  ) {
    return fail(`Nothing to change: give --title, --file, --folder, --no-folder, --task or --no-task.\n`);
  }
  const taskId = task === undefined ? undefined : Number(task);
  const db = openDatabase();
  try {
    if (sub === "add") {
      const doc = addDoc(db, { project, task: taskId }, title!, body!, folder);
      process.stdout.write(`Added doc ${doc.id} to ${docPlace(doc)}.\n`);
    } else if (sub === "list") {
      const docs = listDocs(db, { project, task: taskId, folder });
      if (docs.length === 0) {
        process.stdout.write("No docs.\n");
        return 0;
      }
      const rows = docs.map((d) => [String(d.id), docName(d), docPlace(d), localMinute(d.updatedAt)]);
      const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i]!.length)));
      for (const r of rows) {
        process.stdout.write(`${r[0]!.padStart(widths[0]!)}  ${r[1]!.padEnd(widths[1]!)}  ${r[2]!.padEnd(widths[2]!)}  ${r[3]}\n`);
      }
    } else if (sub === "show") {
      const doc = getDoc(db, Number(id));
      const where =
        doc.taskId !== null
          ? `task doc of ${docPlace(doc)}`
          : `project doc of ${doc.project}${doc.folder === null ? "" : `, folder ${doc.folder}`}`;
      process.stdout.write(
        `${docName(doc)}\nDoc ${doc.id} · ${where} · last written by ${doc.writtenBy}, ${localMinute(doc.updatedAt)}\n\n${doc.body}\n`,
      );
    } else if (sub === "edit") {
      const before = getDoc(db, Number(id));
      const doc = editDoc(db, Number(id), {
        title,
        body,
        folder: noFolder ? null : folder,
        task: noTask ? null : taskId,
      });
      process.stdout.write(
        doc.taskId === before.taskId
          ? `Edited doc ${doc.id}.\n`
          : `Moved doc ${doc.id} to ${doc.taskId === null ? `project ${doc.project}` : `task ${docPlace(doc)}`}.\n`,
      );
    } else {
      const doc = removeDoc(db, Number(id));
      process.stdout.write(`Removed doc ${doc.id} (${doc.title}).\n`);
    }
    return 0;
  } catch (err) {
    const refused =
      err instanceof DocTitleError ||
      err instanceof DocBodyError ||
      err instanceof DocTitleTakenError ||
      err instanceof DocFolderError ||
      err instanceof TaskDocFolderError ||
      err instanceof DocOtherProjectError ||
      err instanceof HandBackDocMoveError ||
      err instanceof UnknownDocError ||
      err instanceof UnknownTaskError ||
      err instanceof UnknownProjectError ||
      err instanceof ProjectArchivedError;
    if (!refused) throw err;
    process.stderr.write(`${err.message}\n`);
    return 1;
  } finally {
    db.close();
  }
}

// The reader of a pipe went away (`sameboard status | head -1`): whatever was
// written is all it wanted, so stop quietly rather than print a stack trace.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") process.exit(0);
  process.stderr.write(`sameboard: ${err.message}\n`);
  process.exit(1);
});

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  // Anything that escapes a command is reported in one line, never as a stack
  // trace. A refused upgrade already says what happened; anything else (a
  // corrupt or locked database, an unusable data directory) is a raw message
  // from SQLite or the file system, so it is marked as coming from sameboard.
  const message = err instanceof Error ? err.message : String(err);
  const said = err instanceof BackupFailedError || err instanceof SchemaStepRefusedError || err instanceof NewerStoreError;
  process.stderr.write(said ? `${message}\n` : `sameboard: ${message}\n`);
  process.exitCode = 1;
}

/** A text printed as it was given: a line break added only when it ends without one. */
function verbatim(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/** What `type show` prints of a custom type: its heading, then its texts in full, each under a rule. */
function customTypeText(type: CustomType): string {
  const lines = [
    `${type.icon} ${type.name}`,
    `Summary: ${type.summary}`,
    `Hands back: ${customHandsBackText(type)}`,
    `Phases: ${type.phases.length}`,
    ...(type.opening === "" ? ["Opening text: none"] : []),
    `Added: ${localMinute(type.createdAt)}${type.updatedAt === type.createdAt ? "" : `, changed: ${localMinute(type.updatedAt)}`}`,
  ];
  let out = lines.map((l) => `${l}\n`).join("");
  if (type.opening !== "") out += `\n${rule("Opening text")}\n${verbatim(type.opening)}`;
  type.phases.forEach((phase, i) => {
    out += `\n${rule(`Phase ${i + 1}: ${phase.title}`)}\n${verbatim(phase.text)}`;
  });
  return out;
}

/**
 * `sameboard type add|list|show|edit|remove`: the developer's own types of task (ADR 0016).
 * Its files are read once, here, and their text stored; the rules are the core's
 * (src/core/custom-types.ts), which refuses with the reason and stores nothing.
 */
async function typeCommand(argv: string[]): Promise<number> {
  const fail = (message: string) => {
    process.stderr.write(message);
    return 1;
  };
  // `--phase "<title>" <file>`, in the order given, taken out before the rest is parsed.
  const phaseFiles: { title: string; file: string }[] = [];
  const rest: string[] = [];
  // On `type show`, `--instructions` is a flag with no value: the assembled instructions.
  let showInstructions = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[0] === "show" && argv[i] === "--instructions") {
      showInstructions = true;
    } else if (argv[i] === "--phase") {
      const title = argv[i + 1];
      const file = argv[i + 2];
      if (title === undefined || file === undefined) return fail(`--phase takes a title and a file: --phase "<title>" <file>\n${TYPE_USAGE}`);
      phaseFiles.push({ title, file });
      i += 2;
    } else {
      rest.push(argv[i]!);
    }
  }
  let values: { instructions?: string; "hands-back"?: string; "doc-title"?: string; summary?: string; icon?: string; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        instructions: { type: "string" },
        "hands-back": { type: "string" },
        "doc-title": { type: "string" },
        summary: { type: "string" },
        icon: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (err) {
    return fail(`${(err as Error).message}\n${TYPE_USAGE}`);
  }
  if (values.help === true) {
    process.stdout.write(TYPE_USAGE);
    return 0;
  }
  const [sub, ...names] = positionals;
  const arity: Record<string, number> = { add: 1, list: 0, show: 1, edit: 1, remove: 1 };
  if (sub === undefined || !Object.hasOwn(arity, sub) || names.length !== arity[sub]) return fail(TYPE_USAGE);
  const defines = sub === "add" || sub === "edit";
  const { help: _help, ...given } = values;
  if (!defines && (phaseFiles.length > 0 || Object.values(given).some((v) => v !== undefined))) return fail(TYPE_USAGE);
  const name = names[0]!;

  // Every file is read before anything is stored: one that cannot be read refuses the whole command.
  let opening: string | undefined;
  if (values.instructions !== undefined) {
    const read = await readSource(values.instructions);
    if ("error" in read) return fail(`${read.error}\n`);
    opening = read.text;
  }
  const phases: Phase[] = [];
  for (const { title, file } of phaseFiles) {
    const read = await readSource(file);
    if ("error" in read) return fail(`${read.error}\n`);
    phases.push({ title, text: read.text });
  }
  const definition: CustomTypeChange = {
    icon: values.icon,
    summary: values.summary,
    handsBack: values["hands-back"],
    docTitle: values["doc-title"],
    opening,
    phases: phaseFiles.length === 0 ? undefined : phases,
  };

  const db = openDatabase();
  try {
    if (sub === "add") {
      if (definition.summary === undefined) return fail(`A type needs a summary: --summary "<line>".\n`);
      if (definition.handsBack === undefined) return fail("A type needs what it hands back: --hands-back pull-request|doc.\n");
      const type = addCustomType(db, name, { ...definition, summary: definition.summary, handsBack: definition.handsBack, phases });
      process.stdout.write(`Added the type ${type.icon} ${type.name}.\n`);
    } else if (sub === "edit") {
      if (Object.values(definition).every((v) => v === undefined)) {
        return fail("Nothing to change: give --icon, --summary, --hands-back, --doc-title, --instructions or --phase.\n");
      }
      const type = editCustomType(db, name, definition);
      process.stdout.write(`Changed the type ${type.icon} ${type.name}.\n`);
    } else if (sub === "remove") {
      removeCustomType(db, name);
      process.stdout.write(`Removed the type ${name}.\n`);
    } else if (sub === "show" && showInstructions) {
      if (isHuman(name)) {
        process.stdout.write(`The type ${name} has no instructions: no agent works its tasks, you do.\n`);
        return 0;
      }
      const text = previewInstructions(name, customType(db, name));
      if (text === undefined) return fail(`There is no type named "${name}".\n`);
      process.stdout.write(`${text}\n`);
    } else if (sub === "show") {
      const builtIn = taskType(name);
      if (builtIn?.developer === true) {
        process.stdout.write(`${builtIn.icon} ${builtIn.name}\nHands back: ${HUMAN_HANDS_BACK}\nBuilt into sameboard: no agent works its tasks, you do; the daemon never starts them.\n`);
        return 0;
      }
      if (builtIn !== undefined) {
        process.stdout.write(`${builtIn.icon} ${builtIn.name}\nHands back: ${deliverableName(builtIn.handsBack)}\nBuilt into sameboard: its instructions are sameboard's own.\n`);
        return 0;
      }
      const type = customType(db, name);
      if (type === undefined) return fail(`There is no type named "${name}".\n`);
      process.stdout.write(customTypeText(type));
    } else {
      const all = listTypes(db).map((t) => ({ icon: t.icon, row: [t.name, t.handsBack, t.summary ?? "built in"] }));
      // The icon is put before the table: its length in code units is not its width.
      const lines = table(all.map((t) => t.row)).split("\n");
      process.stdout.write(all.map((t, i) => `${t.icon} ${lines[i]}\n`).join(""));
    }
    return 0;
  } catch (err) {
    if (err instanceof CustomTypeError) return fail(`${err.message}\n`);
    throw err;
  } finally {
    db.close();
  }
}
