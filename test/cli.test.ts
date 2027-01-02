import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { confirmByTyping } from "../src/confirm.js";
import {
  addProject,
  askDeveloper,
  type AskKind,
  type Decision,
  claimNextReadyTask as coreClaim,
  recordPermissions,
  FULL_PERMISSIONS_WARNING,
  createTask,
  createTaskForAgent,
  fileTriageTask,
  addSighting,
  failTask,
  listTasks,
  listConversation,
  pauseTask,
  markHandedOver,
  openDatabase,
  writeAgentDoc,
} from "../src/core/index.js";
import { RUN_HOME } from "./run-home.js";
import * as core from "../src/core/index.js";

// A first start as the daemon makes it, recording the permission level it starts at:
// confined, the default (a task started with no level recorded started before confinement).
function claimNextReadyTask(db: Parameters<typeof coreClaim>[0]): ReturnType<typeof coreClaim> {
  const task = coreClaim(db);
  if (task !== undefined) recordPermissions(db, task.id, "confined");
  return task;
}
const lead = { ...core, claimNextReadyTask };
import { askRows, TWO_DECISIONS } from "./asks.js";
import { jsonLines } from "./json-lines.js";
import { AUTOMATIC_ANSWER_START, CONFINEMENT_LINES, FRESH_SESSION_START, freshSessionLine, leadWakeAnswer, OLD_AUTOMATIC_ANSWER_START, confinementLines } from "../src/daemon/messages.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-cli-"))); // macOS: tmpdir is behind a symlink
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(...args: string[]) {
  return runIn(process.cwd(), ...args);
}

function runIn(cwd: string, ...args: string[]) {
  return runWithInput(cwd, undefined, ...args);
}

function runWithInput(cwd: string, input: string | undefined, ...args: string[]) {
  return runWithEnv(cwd, input, {}, ...args);
}

function runWithEnv(cwd: string, input: string | undefined, env: Record<string, string>, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    input,
    env: { ...process.env, SAMEBOARD_HOME: home, ...env },
    encoding: "utf8",
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

describe("an agent's home", () => {
  it("refuses every command, saying to use the MCP tools, and opens no store", () => {
    writeFileSync(join(home, ".sameboard-agent-home"), "");
    const r = run("task", "list");
    expect(r.code).toBe(1);
    expect(r.err).toContain("MCP tools");
    expect(existsSync(join(home, "sameboard.db"))).toBe(false);
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function storedDirs(): (string | null)[] {
  process.env.SAMEBOARD_HOME = home;
  const db = openDatabase();
  const dirs = listTasks(db, { all: true }).map((t) => t.dir);
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  return dirs;
}

// Run SQL against the test database, e.g. to pin a timestamp or a state.
function sql(statement: string): void {
  process.env.SAMEBOARD_HOME = home;
  const db = openDatabase();
  db.exec(statement);
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
}

function ask(question: string, kind?: AskKind, decisions?: Decision[]): void {
  process.env.SAMEBOARD_HOME = home;
  const db = openDatabase();
  const task = claimNextReadyTask(db)!;
  // The tasks here are investigations: a hand-back needs their findings.
  if (kind === "handback") writeAgentDoc(db, task.id, "task", "Findings", "What was found.");
  askDeveloper(db, task.id, question, kind, decisions);
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
}

describe("cli", () => {
  it("reports an upgrade and its backup once, on stderr", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL CHECK (length(trim(description)) > 0),
      state TEXT NOT NULL DEFAULT 'ready'
        CHECK (state IN ('ready','doing','attention','done','failed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    old.exec("INSERT INTO tasks (description) VALUES ('an old task'); PRAGMA user_version = 1");
    old.close();
    const first = run("task", "list");
    expect(first.code).toBe(0);
    expect(first.err).toMatch(
      new RegExp(`^Database upgraded from version 1 to 56; backup: ${join(home, "backups")}/sameboard-v1-\\d{8}T\\d{9}Z\\.db\n$`),
    );
    expect(first.out).toMatch(/1\s+ready\s+\[🕵️ investigator\] an old task/);
    expect(run("task", "list").err).toBe("");
  });

  it("refuses to upgrade when the backup cannot be written", () => {
    const old = new DatabaseSync(join(home, "sameboard.db"));
    old.exec("CREATE TABLE tasks (id INTEGER PRIMARY KEY); PRAGMA user_version = 1");
    old.close();
    mkdirSync(join(home, "backups"));
    chmodSync(join(home, "backups"), 0o500);
    try {
      const r = run("task", "list");
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/^Could not back up the database to .*; nothing was changed\.\n$/);
    } finally {
      chmodSync(join(home, "backups"), 0o700);
    }
  });

  it("reports a corrupt database in one line, without a stack trace", () => {
    writeFileSync(join(home, "sameboard.db"), "this is not a database, just text padding it out\n".repeat(20));
    const r = run("task", "list");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^sameboard: .+\n$/);
  });

  it("reports an unusable data directory in one line, without a stack trace", () => {
    const file = join(home, "not-a-dir");
    writeFileSync(file, "");
    const r = spawnSync(process.execPath, [CLI, "task", "list"], {
      env: { ...process.env, SAMEBOARD_HOME: file },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^sameboard: .+\n$/);
  });

  it("creates a task in the directory it is run from", () => {
    const here = join(home, "here");
    mkdirSync(here);
    expect(runIn(here, "task", "create", "--type", "investigator", "fix the login bug")).toMatchObject({
      out: `Created task default#1 (ready, investigator) in ${here}\n`,
      code: 0,
    });
    expect(storedDirs()).toEqual([here]);
  });

  describe("create --file", () => {
    const page = "\n# Fix the login bug\n\nSteps:\n1. open the page\n2. click login\n\nExpected: it works.\n";
    const stored = () => {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      const all = listTasks(db, { all: true }).map((t) => t.description);
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      return all;
    };

    it("reads the description from a file, keeping line breaks, trimmed at both ends", () => {
      const f = join(home, "task.md");
      writeFileSync(f, page);
      expect(run("task", "create", "--type", "investigator", "--file", f)).toMatchObject({ code: 0 });
      expect(stored()).toEqual([page.trim()]);
    });

    it("reads the description from standard input with --file -", () => {
      expect(runWithInput(process.cwd(), page, "task", "create", "--type", "investigator", "--file", "-")).toMatchObject({ code: 0 });
      expect(stored()).toEqual([page.trim()]);
    });

    it("lists the first non-empty line, without its leading #", () => {
      writeFileSync(join(home, "task.md"), page);
      run("task", "create", "--type", "investigator", "--file", join(home, "task.md"));
      expect(run("task", "list").out).toBe("default#1  ready  [🕵️ investigator] Fix the login bug\n");
    });

    it.each([
      ["both a description and --file", ["--file", "x.md", "also this"], /either as text or with --file/],
      ["a missing file", ["--file", "nope.md"], /Cannot read .*nope\.md: ENOENT/],
      ["a directory", ["--file", "."], /Cannot read/],
      ["an empty file", ["--file", "empty.md"], /empty/],
    ])("refuses %s and stores nothing", (_, args, message) => {
      writeFileSync(join(home, "x.md"), "text");
      writeFileSync(join(home, "empty.md"), "  \n");
      const r = runIn(home, "task", "create", "--type", "investigator", ...args);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(message);
      expect(stored()).toEqual([]);
    });

    it("refuses empty standard input", () => {
      const r = runWithInput(process.cwd(), "\n", "task", "create", "--type", "investigator", "--file", "-");
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/empty/);
    });
  });

  it("records the model given with --model, as written", () => {
    expect(runIn(home, "task", "create", "--type", "investigator", "--model", "sonnet", "x")).toMatchObject({ code: 0 });
    expect(runIn(home, "task", "create", "--type", "investigator", "y")).toMatchObject({ code: 0 });
    process.env.SAMEBOARD_HOME = home;
    const db = openDatabase();
    const models = listTasks(db, { all: true }).map((t) => t.model);
    db.close();
    process.env.SAMEBOARD_HOME = RUN_HOME;
    expect(models).toEqual(["sonnet", null]);
  });

  it.each(["", "  "])("refuses a blank --model %j and stores nothing", (m) => {
    const r = runIn(home, "task", "create", "--type", "investigator", "--model", m, "x");
    expect(r).toMatchObject({ out: "", code: 1 });
    expect(r.err).toMatch(/model name is required/);
    expect(runIn(home, "task", "list").out).toBe("No open tasks.\n");
  });

  it("creates a task in the directory given with --dir, absolute or relative", () => {
    const a = join(home, "a");
    mkdirSync(join(a, "b"), { recursive: true });
    expect(run("task", "create", "--type", "investigator", "--dir", a, "one")).toMatchObject({
      out: `Created task default#1 (ready, investigator) in ${a}\n`,
      code: 0,
    });
    expect(runIn(a, "task", "create", "--type", "investigator", "--dir", "b", "two")).toMatchObject({
      out: `Created task default#2 (ready, investigator) in ${join(a, "b")}\n`,
      code: 0,
    });
    expect(storedDirs()).toEqual([a, join(a, "b")]);
  });

  it.each([
    ["a missing path", "nowhere", /nowhere does not exist/],
    ["a file", "file.txt", /file\.txt is not a directory/],
  ])("refuses %s as --dir and stores nothing", (_, name, message) => {
    writeFileSync(join(home, "file.txt"), "");
    const r = run("task", "create", "--type", "investigator", "--dir", join(home, name), "x");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toMatch(message);
    expect(storedDirs()).toEqual([]);
  });

  it.each([[[]], [["   "]]])("refuses a missing or blank description %j", (args) => {
    const r = run("task", "create", "--type", "investigator", ...args);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/description is required/);
    expect(run("task", "list").out).toBe("No open tasks.\n");
  });

  it("says so when there are no tasks", () => {
    expect(run("task", "list")).toMatchObject({ out: "No open tasks.\n", code: 0 });
    expect(run("task", "list", "--all")).toMatchObject({ out: "No tasks.\n", code: 0 });
  });

  it("lists tasks with aligned columns", () => {
    run("task", "create", "--type", "investigator", "fix the login bug");
    run("task", "create", "--type", "investigator", "add dark mode");
    expect(run("task", "list")).toMatchObject({
      out: "default#1  ready  [🕵️ investigator] fix the login bug\ndefault#2  ready  [🕵️ investigator] add dark mode\n",
      code: 0,
    });
  });

  it("cuts long descriptions to one line of about 60 characters", () => {
    run("task", "create", "--type", "investigator", "x".repeat(200));
    const line = run("task", "list").out.trimEnd();
    expect(line.split("\n")).toHaveLength(1);
    expect(line.length).toBeLessThanOrEqual(83 + "[🕵️ investigator] ".length);
    expect(line.endsWith("…")).toBe(true);
  });

  it("shows the reason after the description of a failed task", () => {
    run("task", "create", "--type", "investigator", "fix the login bug");
    process.env.SAMEBOARD_HOME = home;
    const db = openDatabase();
    db.exec("UPDATE tasks SET state = 'failed', failure_reason = 'exit code 1'");
    db.close();
    process.env.SAMEBOARD_HOME = RUN_HOME;
    expect(run("task", "list").out).toBe("default#1  failed  [🕵️ investigator] fix the login bug  (exit code 1)\n");
  });

  it("refuses to start a daemon when one is already running", () => {
    writeFileSync(join(home, "daemon.pid"), `${process.pid}\n`);
    const r = run("daemon");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already running/);
  });

  it("stops the daemon on SIGINT: exit 0, pid file removed", async () => {
    const child = spawn(process.execPath, [CLI, "daemon"], {
      env: { ...process.env, SAMEBOARD_HOME: home },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    const pidFile = join(home, "daemon.pid");
    // Start-up (prerequisite checks, store open) can be slow under the load of the full suite.
    for (let i = 0; i < 1500 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(pidFile)).toBe(true);
    child.kill("SIGINT");
    expect(await exited).toBe(0);
    expect(existsSync(pidFile)).toBe(false);
    expect(out).toMatch(/sameboard \d+\.\d+\.\d+ \(\S+\) started/);
    expect(out).toMatch(/Stopped/);
  });

  it.each([["--version"], ["-v"]])("prints the version and build commit for %s", (flag) => {
    const r = run(flag);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^sameboard \d+\.\d+\.\d+ \(([0-9a-f]{7,}(\+dirty)?|unknown)\)\n$/);
  });

  it.each([[["--help"]]])("prints usage for %j", (args) => {
    const r = run(...args);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/sameboard task create/);
    expect(r.out).toMatch(/sameboard task list/);
    expect(r.out).toMatch(/sameboard daemon/);
    expect(r.out).toMatch(/sameboard ask list/);
    expect(r.out).toMatch(/sameboard ask show <ask>/);
    expect(r.out).not.toMatch(/ask answer/);
    expect(r.out).toMatch(/sameboard task tell <task-id> "<text>"/);
    expect(r.out).toMatch(/sameboard task tell <task-id> --file <path>/);
    expect(r.out).toMatch(/sameboard task show <task-id>/);
    expect(r.out).toMatch(/sameboard task close <task-id> \[--drop\]/);
    expect(r.out).toMatch(/sameboard task retry <task-id> \[--fresh\]/);
    expect(r.out).toMatch(/sameboard task reopen <task-id>/);
    expect(r.out).toMatch(/sameboard task ready <task-id>/);
    expect(r.out).toMatch(/sameboard task create \[--backlog \| --ready\]/);
    expect(r.out).toMatch(/sameboard task list \[--all\]/);
    expect(r.out).toMatch(/sameboard --version/);
  });

  it("rejects unknown commands", () => {
    const r = run("nonsense");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^Unknown command: nonsense\n/);
    expect(r.err).toMatch(/Usage:/);
  });

  it.each([
    ["create", "task create"],
    ["tasks", "task list"],
    ["show", "task show"],
    ["ready", "task ready"],
    ["move", "task move"],
    ["close", "task close"],
    ["retry", "task retry"],
    ["asks", "ask list"],
    ["answer", "task tell"],
  ])("refuses the old command %s and names %s", (old, replacement) => {
    expect(run(old, "1")).toMatchObject({
      out: "",
      err: `Unknown command: ${old}. Use "sameboard ${replacement}".\n`,
      code: 1,
    });
  });

  it("refuses the removed ask answer, pointing to task tell, and changes nothing", () => {
    run("task", "create", "--type", "investigator", "x");
    ask("q");
    expect(run("ask", "answer", "1-1", "x")).toMatchObject({
      out: "",
      err: 'sameboard ask answer was removed: use sameboard task tell <task-id> "<text>". A message to a task waiting on a question is its answer.\n',
      code: 1,
    });
    expect(run("ask", "list").out).toMatch(/^Ask 1-1/);
  });

  it.each([
    [["task"], /^Usage:\n  sameboard task create/],
    [["task", "nonsense"], /^Usage:\n  sameboard task create/],
    [["ask"], /^Usage:\n  sameboard ask list/],
    [["ask", "nonsense"], /^Usage:\n  sameboard ask list/],
  ])("prints the group's usage for %j", (args, usage) => {
    const r = run(...args);
    expect(r).toMatchObject({ out: "", code: 1 });
    expect(r.err).toMatch(usage);
  });

  describe("ask show", () => {
    it("shows an open ask, then its answer", () => {
      run("task", "create", "--type", "investigator", "# Pick a fruit\n\nThen write it down.");
      ask("Apples or pears?");
      sql("UPDATE messages SET created_at = '2026-11-25T14:02:00.000Z' WHERE kind = 'question'");
      const utc = () => runWithEnv(home, undefined, { TZ: "UTC" }, "ask", "show", "1-1");
      expect(utc()).toMatchObject({
        out:
          "Ask 1-1 · question · task default#1 · attention · asked 2026-11-25 14:02\nPick a fruit\n\nApples or pears?\n\nWaiting for your answer.\n",
        code: 0,
      });
      run("task", "tell", "1", "pears");
      expect(utc()).toMatchObject({
        out: "Ask 1-1 · question · task default#1 · ready · asked 2026-11-25 14:02\nPick a fruit\n\nApples or pears?\n\nYour answer:\npears\n",
        code: 0,
      });
    });

    it("says an ask of a closed task was never answered", () => {
      run("task", "create", "--type", "investigator", "x");
      ask("Go on?");
      run("task", "close", "1", "--drop");
      expect(run("ask", "show", "1-1").out).toMatch(/\nGo on\?\n\nNever answered\.\n$/);
    });

    it.each([["1-1"], ["1-2"], ["2-1"]])("refuses an ask that does not exist: %s", (id) => {
      run("task", "create", "--type", "investigator", "x");
      if (id === "1-2") ask("Only one");
      expect(run("ask", "show", id)).toMatchObject({ out: "", err: `Ask ${id} does not exist.\n`, code: 1 });
    });

    it.each([[[]], [["1"]], [["abc"]], [["1-1", "2-1"]]])("prints the command's usage for %j", (args) => {
      expect(run("ask", "show", ...args)).toMatchObject({ out: "", err: "Usage: sameboard ask show <ask>\n", code: 1 });
    });
  });

  it("says so when there are no open asks", () => {
    expect(run("ask", "list")).toMatchObject({ out: "No open asks.\n", code: 0 });
  });

  it("shows an ask's header and its full question indented, line breaks kept", () => {
    run("task", "create", "--type", "investigator", "pick a fruit");
    ask("Apples or pears?\n\nI need one before I go on.");
    expect(run("ask", "list")).toMatchObject({
      out:
        "Ask 1-1 · question · task default#1 · pick a fruit\n" +
        "    Apples or pears?\n" +
        "\n" +
        "    I need one before I go on.\n",
      code: 0,
    });
  });

  it("lists two asks oldest first", () => {
    run("task", "create", "--type", "investigator", "first task");
    run("task", "create", "--type", "investigator", "x".repeat(100));
    ask("one?");
    ask("two?");
    const out = run("ask", "list").out;
    expect(out).toBe(
      "Ask 1-1 · question · task default#1 · first task\n    one?\n\n" +
        `Ask 2-1 · question · task default#2 · ${"x".repeat(59)}…\n    two?\n`,
    );
  });

  it("lists the asks by their task's priority, highest first, then oldest first, a kind keeping that order", () => {
    run("task", "create", "--type", "investigator", "--priority", "low", "low one");
    run("task", "create", "--type", "investigator", "medium one");
    run("task", "create", "--type", "investigator", "--priority", "highest", "highest one");
    run("task", "create", "--type", "investigator", "--priority", "highest", "highest two");
    ask("a?");
    ask("b?");
    ask("c?");
    ask("d?");
    const heads = (args: string[]) => run("ask", "list", ...args).out.split("\n").filter((l) => l.startsWith("Ask")).map((l) => l.split(" · ")[2]);
    expect(heads([])).toEqual(["task default#3", "task default#4", "task default#2", "task default#1"]);
    expect(heads(["--kind", "question"])).toEqual(["task default#3", "task default#4", "task default#2", "task default#1"]);
  });

  it("shows each ask's kind in ask list, ask show and task show", () => {
    run("task", "create", "--type", "investigator", "one");
    run("task", "create", "--type", "investigator", "two");
    run("task", "create", "--type", "investigator", "three");
    ask("which?");
    ask("see the Plan", "plan");
    ask("done, see the PR", "handback");
    expect(run("ask", "list").out.split("\n").filter((l) => l.startsWith("Ask"))).toEqual([
      "Ask 1-1 · question · task default#1 · one",
      "Ask 2-1 · plan · task default#2 · two",
      "Ask 3-1 · handback · task default#3 · three",
    ]);
    expect(run("ask", "show", "2-1").out).toMatch(/^Ask 2-1 · plan · task default#2 · attention · asked /);
    expect(run("task", "show", "3").out).toMatch(/── Ask 3-1 · handback \(waiting for your answer\) ─/);
  });

  it("lists only the asks of one kind with ask list --kind", () => {
    for (const d of ["one", "two", "three", "four"]) run("task", "create", "--type", "investigator", d);
    ask("which?");
    ask("see the Plan", "plan");
    ask("done, see the PR", "handback");
    ask("another Plan", "plan");
    expect(run("ask", "list", "--kind", "plan")).toMatchObject({
      out: "Ask 2-1 · plan · task default#2 · two\n    see the Plan\n\nAsk 4-1 · plan · task default#4 · four\n    another Plan\n",
      err: "",
      code: 0,
    });
    expect(run("ask", "list", "--kind", "question").out).toBe("Ask 1-1 · question · task default#1 · one\n    which?\n");
    expect(run("ask", "list", "--kind=handback").out).toBe("Ask 3-1 · handback · task default#3 · three\n    done, see the PR\n");
    expect(run("task", "tell", "3", "ok").code).toBe(0);
    expect(run("ask", "list", "--kind", "handback")).toMatchObject({ out: "No open handback asks.\n", err: "", code: 0 });
    expect(run("ask", "list", "--kind", "review")).toMatchObject({
      out: "",
      err: '"review" is not a kind of ask. Use one of: question, plan, handback.\n',
      code: 1,
    });
    expect(run("ask", "list").out.split("\n").filter((l) => l.startsWith("Ask"))).toHaveLength(3);
    expect(run("--help").out).toMatch(/sameboard ask list \[--kind <kind>\]/);
    expect(run("ask").err).toMatch(/sameboard ask list \[--kind <kind>\]/);
  });

  it("counts an ask recorded before kinds existed as a question in ask list --kind", () => {
    run("task", "create", "--type", "investigator", "old");
    process.env.SAMEBOARD_HOME = home;
    const db = openDatabase();
    const task = claimNextReadyTask(db)!;
    db.exec(`INSERT INTO messages (task_id, kind, body) VALUES (${task.id}, 'question', 'old one')`);
    db.exec(`UPDATE tasks SET state = 'attention' WHERE id = ${task.id}`);
    db.close();
    process.env.SAMEBOARD_HOME = RUN_HOME;
    expect(run("ask", "list", "--kind", "question").out).toBe("Ask 1-1 · question · task default#1 · old\n    old one\n");
    expect(run("ask", "list", "--kind", "plan").out).toBe("No open plan asks.\n");
  });

  describe("task tell", () => {
    const conversation = () => {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      const rows = listConversation(db, 1).map((m) => ({ kind: m.kind, body: m.body, answers: m.answers }));
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      return rows;
    };

    it("answers a task waiting on a question: the task is ready and leaves the asks", () => {
      run("task", "create", "--type", "investigator", "pick a fruit");
      ask("apples or pears?");
      expect(run("task", "tell", "1", "pears")).toMatchObject({
        out: "Answered default#1 (question 1-1). Its agent resumes.\n",
        err: "",
        code: 0,
      });
      expect(run("task", "list").out).toBe("default#1  ready  [🕵️ investigator] pick a fruit\n");
      expect(run("ask", "list").out).toBe("No open asks.\n");
    });

    it("answers a task's second question by its label 1-2, and keeps the message after an answer", () => {
      run("task", "create", "--type", "investigator", "pick a fruit");
      ask("first?");
      run("task", "tell", "1", "pears");
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      claimNextReadyTask(db);
      askDeveloper(db, 1, "second?");
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      expect(run("ask", "list").out).toMatch(/^Ask 1-2 · question · task default#1/);
      expect(run("task", "tell", "1", "apples")).toMatchObject({
        out: "Answered default#1 (question 1-2). Its agent resumes.\n",
        code: 0,
      });
      expect(run("task", "tell", "1", "red", "ones")).toMatchObject({
        out: "Kept for default#1. Its agent gets it when it next runs.\n",
        code: 0,
      });
      expect(conversation().slice(2)).toEqual([
        { kind: "question", body: "second?", answers: null },
        { kind: "developer", body: "apples", answers: 3 },
        { kind: "developer", body: "red ones", answers: null },
      ]);
    });

    it("records a message for a working task, which its agent gets when its current action ends", () => {
      run("task", "create", "--type", "investigator", "x");
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      claimNextReadyTask(db);
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      expect(run("task", "tell", "1", "also this")).toMatchObject({
        out: "Sent to default#1. Its agent gets it when its current action ends.\n",
        code: 0,
      });
      expect(run("task", "list").out).toMatch(/^default#1  doing/);
    });

    describe("task pause", () => {
      const inDb = (use: (db: ReturnType<typeof openDatabase>) => void) => {
        process.env.SAMEBOARD_HOME = home;
        const db = openDatabase();
        use(db);
        db.close();
        process.env.SAMEBOARD_HOME = RUN_HOME;
      };
      const paused = () => {
        run("task", "create", "--type", "investigator", "x");
        inDb((db) => claimNextReadyTask(db));
        expect(run("task", "pause", "1")).toEqual({ out: "Pausing default#1.\n", err: "", code: 0 });
        inDb((db) => pauseTask(db, 1));
      };

      it("pauses a working task; it waits in ask list, without a label, and the next message resumes it", () => {
        paused();
        expect(run("task", "list").out).toMatch(/^default#1  attention/);
        expect(run("ask", "list").out).toBe("default#1: Paused by you · x\n");
        expect(run("ask", "list", "--kind", "question").out).toBe("No open question asks.\n");
        expect(run("task", "show", "1").out).toMatch(/── Sameboard ─+\nPaused by you\n$/);
        expect(run("task", "tell", "1", "--pick", "1")).toMatchObject({ err: "default#1 is not waiting on a question, so there is nothing to pick.\n", code: 1 });
        expect(run("task", "tell", "1", "go on")).toEqual({ out: "Sent to default#1. Its agent resumes.\n", err: "", code: 0 });
        expect(run("task", "list").out).toMatch(/^default#1  ready/);
        expect(run("ask", "list").out).toBe("No open asks.\n");
      });

      it("says --now changed nothing for a paused task, and lets one be closed", () => {
        paused();
        expect(run("task", "pause", "1")).toEqual({ out: "", err: "default#1 is in attention, no agent is working.\n", code: 1 });
        expect(run("task", "tell", "1", "--now", "go").out).toBe(
          "Sent to default#1. Its agent resumes.\nNo agent is working on default#1, so --now changed nothing.\n",
        );
        expect(run("task", "close", "1", "--drop")).toMatchObject({ code: 0 });
        expect(run("task", "pause", "1").err).toBe("default#1 is dropped, no agent is working.\n");
      });

      it("lists a paused task among the asks, in the order they began to wait", () => {
        paused();
        run("task", "create", "--type", "investigator", "y");
        ask("q?");
        const out = run("ask", "list").out;
        expect(out).toMatch(/^default#1: Paused by you · x\n\nAsk 2-1 /);
      });

      it.each([[[]], [["x"]], [["1", "2"]]])("needs one task number: %j", (args) => {
        expect(run("task", "pause", ...args)).toEqual({ out: "", err: "Usage: sameboard task pause <task-id>\n", code: 1 });
      });

      it("refuses a task that does not exist", () => {
        expect(run("task", "pause", "9")).toMatchObject({ err: "Task 9 does not exist.\n", code: 1 });
      });
    });

    describe("--now", () => {
      const doing = () => {
        run("task", "create", "--type", "investigator", "x");
        process.env.SAMEBOARD_HOME = home;
        const db = openDatabase();
        claimNextReadyTask(db);
        db.close();
        process.env.SAMEBOARD_HOME = RUN_HOME;
      };
      const SENT = "Sent now to default#1. Its current action is being stopped.\n";
      const NOTHING = "No agent is working on default#1, so --now changed nothing.\n";

      it("sends an urgent message to a working task, from text or a file, and task show marks it", () => {
        doing();
        expect(run("task", "tell", "1", "--now", "stop it")).toMatchObject({ out: SENT, err: "", code: 0 });
        const path = join(home, "message.txt");
        writeFileSync(path, "from a file\n");
        expect(run("task", "tell", "1", "--now", "--file", path)).toMatchObject({ out: SENT, code: 0 });
        expect(run("task", "list").out).toMatch(/^default#1  doing/);
        const shown = run("task", "show", "1").out;
        expect(shown.match(/Your urgent message \(not handed over yet\)/g)).toHaveLength(2);
        expect(shown).toContain("stop it");
        expect(shown).toContain("from a file");
      });

      it("is the plain answer of a task waiting on a question, and says so", () => {
        run("task", "create", "--type", "investigator", "x");
        ask("q?");
        expect(run("task", "tell", "1", "--now", "thanks")).toMatchObject({
          out: `Answered default#1 (question 1-1). Its agent resumes.\n${NOTHING}`,
          code: 0,
        });
      });

      it.each([["backlog"], ["ready"], ["failed"]])("is a plain message to a %s task, and says so", (state) => {
        run("task", "create", "--type", "investigator", "--backlog", "x");
        if (state !== "backlog") sql(`UPDATE tasks SET state = '${state}'`);
        expect(run("task", "tell", "1", "--now", "later")).toMatchObject({
          out: `Kept for default#1. Its agent gets it when it next runs.\n${NOTHING}`,
          code: 0,
        });
        expect(run("task", "show", "1").out).toContain("Your message (not handed over yet)");
      });

      it.each([[["--pick", "1"]], [["--recommended"]]])("is refused with %j", (picks) => {
        run("task", "create", "--type", "investigator", "x");
        ask("two choices", "question", TWO_DECISIONS);
        expect(run("task", "tell", "1", "--now", ...picks)).toMatchObject({
          out: "",
          err: "--now goes with a message, not with --pick or --recommended: those answer a question, and no agent is working then.\n",
          code: 1,
        });
        expect(run("ask", "list").out).toMatch(/^Ask 1-1/);
      });

      it("refuses a closed task", () => {
        run("task", "create", "--type", "investigator", "x");
        run("task", "close", "1");
        expect(run("task", "tell", "1", "--now", "late")).toMatchObject({ out: "", err: "default#1 is closed.\n", code: 1 });
      });
    });

    it.each([["backlog"], ["ready"], ["failed"]])("keeps a message for a %s task, changing nothing else", (state) => {
      run("task", "create", "--type", "investigator", "--backlog", "x");
      if (state !== "backlog") sql(`UPDATE tasks SET state = '${state}'`);
      expect(run("task", "tell", "1", "later")).toMatchObject({
        out: "Kept for default#1. Its agent gets it when it next runs.\n",
        code: 0,
      });
      expect(run("task", "list").out).toMatch(new RegExp(`^default#1  ${state}`));
      expect(conversation()).toEqual([{ kind: "developer", body: "later", answers: null }]);
    });

    it.each([[[]], [["--drop"]]])("refuses a closed task (close %j)", (flag) => {
      run("task", "create", "--type", "investigator", "x");
      run("task", "close", "1", ...flag);
      expect(run("task", "tell", "1", "too late")).toMatchObject({ out: "", err: "default#1 is closed.\n", code: 1 });
      expect(conversation().map((m) => m.kind)).toEqual(["system"]);
    });

    it("refuses an unknown task", () => {
      expect(run("task", "tell", "7", "pears")).toMatchObject({ out: "", err: "Task 7 does not exist.\n", code: 1 });
    });

    it("refuses an empty message", () => {
      run("task", "create", "--type", "investigator", "x");
      ask("q");
      expect(run("task", "tell", "1", "   ")).toMatchObject({
        err: "The message is empty. Write what the agent should know.\n",
        code: 1,
      });
      expect(run("ask", "list").out).toMatch(/^Ask 1-1/);
    });

    it.each([[[]], [["1"]], [["abc", "pears"]], [["0", "pears"]], [["1-1", "pears"]], [["1.5", "pears"]]])(
      "prints the command's usage for %j",
      (args) => {
        expect(run("task", "tell", ...args)).toMatchObject({
          out: "",
          err: 'Usage: sameboard task tell <task-id> "<text>"\n       sameboard task tell <task-id> --file <path>\n       sameboard task tell <task-id> --now "<text>" | --file <path>\n       sameboard task tell <task-id> --pick <n>,<n>,… | --recommended ["<comment>" | --file <path>]\n',
          code: 1,
        });
      },
    );
  });

  describe("decisions", () => {
    const PRINTED = `
1. How the agent is nudged
   1) Switch answers the open ask itself (recommended)
      No schema change.
      Reuses the answer path.
   2) A new nudge concept

2. When CI counts as failed
   1) As soon as any one check fails
   2) When all are done (recommended)
   3) Never
`;
    const waiting = (decisions: Decision[] = TWO_DECISIONS) => {
      run("task", "create", "--type", "investigator", "x");
      ask("two choices", "question", decisions);
    };
    const NOT_RECOMMENDED: Decision[] = [{ title: "Fruit", options: [{ label: "Apples" }, { label: "Pears" }] }];

    it("prints them numbered in ask show and task show, and counts them in ask list", () => {
      waiting();
      const shown = run("ask", "show", "1-1").out;
      expect(shown).toContain(`two choices\n${PRINTED}\nWaiting for your answer: sameboard task tell 1 --pick <n> (one number per decision, as in 1,2), --recommended, or your own words.\n`);
      expect(run("task", "show", "1").out).toContain(`two choices\n${PRINTED}`);
      expect(run("ask", "list").out).toMatch(/\n    two choices\n    \(2 decisions: sameboard ask show 1-1\)\n$/);
    });

    it("does not offer --recommended when a decision has none", () => {
      waiting(NOT_RECOMMENDED);
      expect(run("ask", "show", "1-1").out).toContain("as in 1,2), or your own words.");
      expect(run("ask", "list").out).toContain("(1 decision: sameboard ask show 1-1)");
    });

    it.each([
      [["--pick", "2,1"], "1. How the agent is nudged: A new nudge concept\n2. When CI counts as failed: As soon as any one check fails\n"],
      [["--pick", "1, 3", "and", "also"], "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: Never\n\nComment: and also\n"],
      [["--recommended"], "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: When all are done\n"],
      [["--recommended", "--file", "c.txt"], "1. How the agent is nudged: Switch answers the open ask itself\n2. When CI counts as failed: When all are done\n\nComment: from\na file\n"],
    ])("answers with %j, and prints what was sent", (args, sent) => {
      waiting();
      writeFileSync(join(home, "c.txt"), "from\na file\n");
      expect(runIn(home, "task", "tell", "1", ...args)).toMatchObject({
        out: `Answered default#1 (question 1-1). Its agent resumes.\n\n${sent}`,
        err: "",
        code: 0,
      });
      expect(run("ask", "show", "1-1").out).toContain(`${PRINTED}\nYour answer:\n${sent}`);
      expect(run("ask", "list").out).toBe("No open asks.\n");
    });

    it("takes free text as ever", () => {
      waiting();
      expect(run("task", "tell", "1", "neither").out).toBe("Answered default#1 (question 1-1). Its agent resumes.\n");
    });

    it.each([
      ["both options", ["--pick", "1,1", "--recommended"], /^Give either --pick or --recommended, not both/],
      ["a letter", ["--pick", "1A"], /^--pick takes one option number per decision.*Got "1A"/],
      ["a zero", ["--pick", "0,1"], /^--pick takes/],
      ["an empty list", ["--pick", ""], /^--pick takes/],
      ["too few", ["--pick", "1"], /2 decisions, but 1 was picked/],
      ["an unknown option", ["--pick", "3,1"], /has no option 3: its options are 1 to 2/],
      ["text and --file", ["--pick", "1,1", "text", "--file", "c.txt"], /not both/],
    ])("refuses %s and leaves the question open", (_, args, message) => {
      waiting();
      const r = run("task", "tell", "1", ...args);
      expect(r).toMatchObject({ out: "", code: 1 });
      expect(r.err).toMatch(message);
      expect(run("ask", "list").out).toMatch(/^Ask 1-1/);
    });

    it("refuses --recommended when a decision has none, and picks when nothing waits", () => {
      waiting(NOT_RECOMMENDED);
      expect(run("task", "tell", "1", "--recommended").err).toMatch(/^Decision 1 \(Fruit\) has no recommended option/);
      run("task", "tell", "1", "--pick", "2");
      expect(run("task", "tell", "1", "--pick", "2")).toMatchObject({
        out: "",
        err: "default#1 is not waiting on a question, so there is nothing to pick.\n",
        code: 1,
      });
    });

    it("refuses picks on an ask without decisions", () => {
      run("task", "create", "--type", "investigator", "x");
      ask("q");
      expect(run("task", "tell", "1", "--pick", "1").err).toBe("The question has no options to pick from. Answer it in words.\n");
    });
  });

  describe("task tell --file", () => {
    const answer = "milk\neggs\n\nbread\n";
    const storedAnswer = () => {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      const row = askRows(db, "q.id = 1")[0]!;
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      return row.answer;
    };

    it("reads the message from a file, keeping line breaks, trimmed at both ends", () => {
      run("task", "create", "--type", "investigator", "shopping");
      ask("what should I buy?");
      writeFileSync(join(home, "answer.txt"), answer);
      expect(run("task", "tell", "1", "--file", join(home, "answer.txt"))).toMatchObject({
        out: "Answered default#1 (question 1-1). Its agent resumes.\n",
        err: "",
        code: 0,
      });
      expect(storedAnswer()).toBe(answer.trim());
    });

    it("reads the message from standard input with --file -", () => {
      run("task", "create", "--type", "investigator", "shopping");
      ask("what should I buy?");
      expect(runWithInput(process.cwd(), answer, "task", "tell", "1", "--file", "-")).toMatchObject({ code: 0 });
      expect(storedAnswer()).toBe(answer.trim());
    });

    it.each([
      ["both text and --file", ["1", "--file", "x.txt", "and this"], /^Give the message either as text or with --file, not both\.\n$/],
      ["a missing file", ["1", "--file", "nope.txt"], /^Cannot read nope\.txt: ENOENT\n$/],
      ["a directory", ["1", "--file", "."], /^Cannot read \.: /],
      ["an empty file", ["1", "--file", "empty.txt"], /^The message is empty: empty\.txt has no text\.\n$/],
      ["an unknown task", ["7", "--file", "x.txt"], /^Task 7 does not exist\.\n$/],
      ["a bad task id", ["abc", "--file", "x.txt"], /^Usage: sameboard task tell/],
    ])("refuses %s, exit 1, and leaves the question open", (_, args, message) => {
      run("task", "create", "--type", "investigator", "shopping");
      ask("what should I buy?");
      writeFileSync(join(home, "x.txt"), "text");
      writeFileSync(join(home, "empty.txt"), "  \n");
      const r = runIn(home, "task", "tell", ...args);
      expect(r).toMatchObject({ out: "", code: 1 });
      expect(r.err).toMatch(message);
      expect(storedAnswer()).toBeNull();
    });

    it("refuses empty standard input", () => {
      run("task", "create", "--type", "investigator", "shopping");
      ask("what should I buy?");
      expect(runWithInput(process.cwd(), "\n", "task", "tell", "1", "--file", "-")).toMatchObject({
        err: "The message is empty: standard input has no text.\n",
        code: 1,
      });
      expect(storedAnswer()).toBeNull();
    });
  });

  describe("show", () => {
    const utc = (...args: string[]) => runWithEnv(home, undefined, { TZ: "UTC", SAMEBOARD_MODEL: "" }, ...args);
    const created = "UPDATE tasks SET created_at = '2026-11-25T14:02:31.123Z'";

    it("shows the model the next run would take, and where it comes from; the shell's SAMEBOARD_MODEL is not the daemon's", () => {
      runWithInput(home, "x", "task", "create", "--type", "investigator", "--model", "sonnet", "--file", "-");
      runWithInput(home, "y", "task", "create", "--type", "investigator", "--file", "-");
      const withEnv = (model: string, id: string) =>
        runWithEnv(home, undefined, { SAMEBOARD_MODEL: model }, "task", "show", id).out;
      expect(withEnv("haiku", "1")).toContain(`Directory: ${home}\nModel: sonnet\n`);
      // No daemon runs: no variable acts.
      expect(withEnv("haiku", "2")).toContain(`Directory: ${home}\nModel: default\n`);
      run("config", "set", "model", "opus");
      expect(withEnv("", "2")).toContain(`Directory: ${home}\nModel: opus (user)\n`);
      run("config", "set", "model.investigator", "haiku");
      expect(withEnv("", "2")).toContain(`Directory: ${home}\nModel: haiku (user's model.investigator)\n`);
      run("config", "set", "model", "sonnet", "--project", "default");
      expect(withEnv("", "2")).toContain(`Directory: ${home}\nModel: sonnet (project default)\n`);
      // Its repository is unknown until the daemon starts it: the repository's value waits.
      run("config", "set", "model", "opus", "--repo", "acme/demo");
      expect(withEnv("", "2")).toContain(`Directory: ${home}\nModel: sonnet (project default)\n`);
      sql("UPDATE tasks SET repository = 'acme/demo' WHERE id = 2");
      expect(withEnv("", "2")).toContain(`Directory: ${home}\nRepository: acme/demo\nModel: opus (repository acme/demo)\n`);
    });

    it("lists under Rules: the rules its agent is told, one per line, the user's, the project's then the repository's, each with its level", () => {
      runWithInput(home, "x", "task", "create", "--type", "investigator", "--file", "-");
      run("config", "set", "rules", "Never mention sameboard outside it");
      run("config", "set", "rules", "Keep commits small");
      run("config", "set", "rules", "Write pull requests in English", "--project", "default");
      run("config", "set", "rules", "Use conventional commits", "--repo", "acme/demo");
      sql("UPDATE tasks SET repository = 'acme/demo' WHERE id = 1");
      expect(run("task", "show", "1").out).toContain(
        "\nPermissions: confined\nRules:\n" +
          "  Never mention sameboard outside it (user)\n" +
          "  Keep commits small (user)\n" +
          "  Write pull requests in English (project default)\n" +
          "  Use conventional commits (repository acme/demo)\n",
      );
    });

    it("says nothing of rules with none in scope, and shows none for a human task", () => {
      runWithInput(home, "x", "task", "create", "--type", "investigator", "--file", "-");
      expect(run("task", "show", "1").out).not.toContain("Rules:");
      run("config", "set", "rules", "Never mention sameboard outside it");
      runWithInput(home, "y", "task", "create", "--type", "human", "--file", "-");
      expect(run("task", "show", "2").out).not.toMatch(/Rules:|Never mention/);
      expect(run("task", "show", "1").out).toContain("Rules:\n  Never mention sameboard outside it (user)\n");
    });

    it("shows a task with no asks: header, the lines that apply, the description as written", () => {
      runWithInput(home, "# Fix it\n\nStep one.\nStep two.\n", "task", "create", "--type", "investigator", "--file", "-");
      sql(created);
      expect(utc("task", "show", "1")).toMatchObject({
        out:
          "Task default#1 · ready · created 2026-11-25 14:02\n" +
          "Project: default\n" +
          "Type: 🕵️ investigator\n" +
          "Priority: Medium\n" +
          `Directory: ${home}\n` +
          "Model: default\n" +
          "Permissions: confined\n" +
          "\n" +
          "# Fix it\n\nStep one.\nStep two.\n",
        err: "",
        code: 0,
      });
    });

    it("shows what the task consumed, summed over all its sessions, below its model; a task with no row shows none", () => {
      run("task", "create", "--type", "investigator", "x");
      run("task", "create", "--type", "investigator", "y");
      sql(
        `INSERT INTO runs (task_id, session_id, ended_at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, num_turns, duration_ms) VALUES
           (1, 's-1', '2026-12-16T10:00:00Z', 'claude-fable-5-2', 1000, 30000, 9000000, 1000000, 3.5, 4, 60000),
           (1, 's-1', '2026-12-16T10:00:00Z', 'claude-haiku-4-5', 500, 2000, 1000000, 99000, 0.19, NULL, NULL),
           (1, 's-2', '2026-12-16T11:00:00Z', 'claude-fable-5-2', 500, 6000, 1000000, 99500, 1.0, 1, 5000)`,
      );
      expect(run("task", "show", "1").out).toContain("Model: default\nUsage: ≈ $4.69 at API prices · 38k out · 1.2M in · 11M cached\nPermissions:");
      expect(run("task", "show", "2").out).not.toContain("Usage:");
    });

    it("shows the creation time in local time", () => {
      run("task", "create", "--type", "investigator", "x");
      sql(created);
      expect(runWithEnv(home, undefined, { TZ: "Asia/Tokyo" }, "task", "show", "1").out).toMatch(
        /^Task default#1 · ready · created 2026-11-25 23:02\n/,
      );
    });

    it("shows every ask in order, answered ones with their answer, line breaks kept", () => {
      runIn(home, "task", "create", "--type", "investigator", "shopping");
      sql(created);
      ask("What should I buy?\n\nOne item per line.");
      writeFileSync(join(home, "answer.txt"), "milk\neggs\nbread\n");
      run("task", "tell", "1", "--file", join(home, "answer.txt"));
      ask("Done. Anything else?");
      expect(utc("task", "show", "1")).toMatchObject({
        out:
          "Task default#1 · attention · created 2026-11-25 14:02\n" +
          "Project: default\n" +
          "Type: 🕵️ investigator\n" +
          "Priority: Medium\n" +
          `Directory: ${home}\n` +
          "Model: default\n" +
          "Permissions: confined\n" +
          "\n" +
          "shopping\n" +
          "\n" +
          "── Ask 1-1 · question ──────────────────\n" +
          "What should I buy?\n\nOne item per line.\n" +
          "\n" +
          "Your answer:\n" +
          "milk\neggs\nbread\n" +
          "\n" +
          "── Ask 1-2 · question (waiting for your answer) ──\n" +
          "Done. Anything else?\n",
        code: 0,
      });
    });

    it("shows the whole conversation in order, notes and Switch's lines under a rule of their own", () => {
      runIn(home, "task", "create", "--type", "investigator", "x");
      sql(created);
      sql(`INSERT INTO messages (task_id, kind, body) VALUES
        (1, 'note', 'Started on it.'), (1, 'developer', 'Use the blue one.'), (1, 'system', 'Paused by you')`);
      ask("Which size?");
      expect(utc("task", "show", "1").out).toBe(
        "Task default#1 · attention · created 2026-11-25 14:02\n" +
          "Project: default\n" +
          "Type: 🕵️ investigator\n" +
          "Priority: Medium\n" +
          `Directory: ${home}\n` +
          "Model: default\n" +
          "Permissions: confined\n" +
          "\n" +
          "x\n" +
          "\n" +
          "── Note from the agent ─────────────────\n" +
          "Started on it.\n" +
          "\n" +
          "── Your message (not handed over yet) ──\n" +
          "Use the blue one.\n" +
          "\n" +
          "── Sameboard ───────────────────────────\n" +
          "Paused by you\n" +
          "\n" +
          "── Ask 1-1 · question (waiting for your answer) ──\n" +
          "Which size?\n",
      );
    });

    it("marks your answers and messages not handed over yet until the agent has them", () => {
      runIn(home, "task", "create", "--type", "investigator", "x");
      sql(created);
      ask("Which size?");
      run("task", "tell", "1", "Large.");
      run("task", "tell", "1", "In blue.");
      const body = () => utc("task", "show", "1").out.split("\nx\n")[1];
      expect(body()).toBe(
        "\n" +
          "── Ask 1-1 · question ──────────────────\n" +
          "Which size?\n" +
          "\n" +
          "Your answer (not handed over yet):\n" +
          "Large.\n" +
          "\n" +
          "── Your message (not handed over yet) ──\n" +
          "In blue.\n",
      );
      // The daemon claims the task and launches the run: the answer is with the agent while it runs,
      // the message is stamped when Claude Code echoes it.
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      markHandedOver(db, claimNextReadyTask(db)!.kept.map((m) => m.id));
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      expect(body()).toMatch(
        new RegExp(
          "^\n" +
            "── Ask 1-1 · question ──────────────────\n" +
            "Which size\\?\n" +
            "\n" +
            "Your answer:\n" +
            "Large\\.\n" +
            "\n" +
            "── Your message \\(handed over at \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d\\) ─*\n" +
            "In blue\\.\n$",
        ),
      );
    });

    it("shows a failed task's reason, and its worktree and branch when recorded", () => {
      runIn(home, "task", "create", "--type", "investigator", "x");
      sql(`${created}; UPDATE tasks SET state = 'failed', failure_reason = 'daemon stopped',
           worktree = '/w/task-1', branch = 'switch/task-1'`);
      expect(utc("task", "show", "1").out).toBe(
        "Task default#1 · failed · created 2026-11-25 14:02\n" +
          "Project: default\n" +
          "Type: 🕵️ investigator\n" +
          "Priority: Medium\n" +
          "Failed: daemon stopped\n" +
          `Directory: ${home}\n` +
          "Model: default\n" +
          "Permissions: confined\n" +
          "Worktree: /w/task-1\n" +
          "Branch: switch/task-1\n" +
          "\n" +
          "x\n",
      );
    });

    it("lists the task's pull requests with their state, and no section without any", () => {
      runIn(home, "task", "create", "--type", "investigator", "x");
      runIn(home, "task", "create", "--type", "investigator", "y");
      sql(`${created}; INSERT INTO pull_requests (task_id, url, state) VALUES
           (1, 'https://github.com/acme/widgets/pull/1', 'merged'),
           (1, 'https://github.com/acme/widgets/pull/2', 'open'),
           (2, 'https://github.com/acme/widgets/pull/3', 'closed')`);
      expect(utc("task", "show", "1").out).toBe(
        "Task default#1 · ready · created 2026-11-25 14:02\n" +
          "Project: default\n" +
          "Type: 🕵️ investigator\n" +
          "Priority: Medium\n" +
          `Directory: ${home}\n` +
          "Model: default\n" +
          "Permissions: confined\n" +
          "Pull requests:\n" +
          "  https://github.com/acme/widgets/pull/1  merged\n" +
          "  https://github.com/acme/widgets/pull/2  open\n" +
          "\n" +
          "x\n",
      );
      sql("DELETE FROM pull_requests");
      expect(utc("task", "show", "1").out).not.toMatch(/Pull requests/);
    });

    it("shows a closed task, its unanswered ask marked as never answered", () => {
      runIn(home, "task", "create", "--type", "investigator", "x");
      sql(created);
      ask("q?");
      run("task", "close", "1", "--drop");
      expect(utc("task", "show", "1").out).toBe(
        "Task default#1 · dropped · created 2026-11-25 14:02\n" +
          "Project: default\n" +
          "Type: 🕵️ investigator\n" +
          "Priority: Medium\n" +
          `Directory: ${home}\n` +
          "Model: default\n" +
          "Permissions: confined\n" +
          "\n" +
          "x\n" +
          "\n" +
          "── Ask 1-1 · question (never answered) ──\n" +
          "q?\n" +
          "\n" +
          "── Sameboard ───────────────────────────\n" +
          "Closed as Dropped by you\n",
      );
    });

    it("shows only the task's own asks", () => {
      run("task", "create", "--type", "investigator", "one");
      run("task", "create", "--type", "investigator", "two");
      ask("for one?");
      ask("for two?");
      const out = utc("task", "show", "2").out;
      expect(out).toMatch(/── Ask 2-1 · question \(waiting for your answer\)/);
      expect(out).not.toMatch(/Ask 1-1|for one/);
    });

    it("refuses an unknown task, exit 1", () => {
      expect(run("task", "show", "99")).toMatchObject({ out: "", err: "Task 99 does not exist.\n", code: 1 });
    });

    it.each([[[]], [["abc"]], [["0"]], [["1.5"]], [["1", "2"]]])("prints the command's usage for %j", (args) => {
      expect(run("task", "show", ...args)).toMatchObject({ out: "", err: "Usage: sameboard task show <task-id>\n", code: 1 });
    });
  });

  describe("close", () => {
    const setState = (sql: string) => {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      db.exec(sql);
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
    };

    it("closes a task as done and drops its ask from asks", () => {
      run("task", "create", "--type", "investigator", "pick a fruit");
      ask("apples or pears?");
      expect(run("task", "close", "1")).toMatchObject({ out: "Closed task 1 (done).\n", err: "", code: 0 });
      expect(run("ask", "list").out).toBe("No open asks.\n");
      expect(run("task", "show", "1").out).toContain("Closed as Done by you");
      expect(run("task", "list", "--all").out).toBe("default#1  done  [🕵️ investigator] pick a fruit\n");
    });

    it("closes a task as dropped with --drop", () => {
      run("task", "create", "--type", "investigator", "pick a colour");
      ask("which colour?");
      expect(run("task", "close", "1", "--drop")).toMatchObject({
        out: "Closed task 1 (dropped).\n",
        err: "",
        code: 0,
      });
      expect(run("task", "show", "1").out).toContain("Closed as Dropped by you");
      expect(run("task", "list", "--all").out).toBe("default#1  dropped  [🕵️ investigator] pick a colour\n");
    });

    it("closes a ready task and a failed task", () => {
      run("task", "create", "--type", "investigator", "ready one");
      run("task", "create", "--type", "investigator", "failed one");
      setState("UPDATE tasks SET state = 'failed', failure_reason = 'boom' WHERE id = 2");
      expect(run("task", "close", "1").out).toBe("Closed task 1 (done).\n");
      expect(run("task", "close", "2", "--drop").out).toBe("Closed task 2 (dropped).\n");
    });

    it("refuses a task an agent is working on", () => {
      run("task", "create", "--type", "investigator", "x");
      setState("UPDATE tasks SET state = 'doing'");
      expect(run("task", "close", "1")).toMatchObject({
        out: "",
        err: "An agent is working on task 1; it can be closed once the agent hands it back.\n",
        code: 1,
      });
      expect(run("task", "list").out).toBe("default#1  doing  [🕵️ investigator] x\n");
    });

    it("refuses a task already closed", () => {
      run("task", "create", "--type", "investigator", "x");
      run("task", "close", "1", "--drop");
      expect(run("task", "close", "1")).toMatchObject({
        out: "",
        err: "Task 1 is already closed (dropped).\n",
        code: 1,
      });
      expect(run("task", "close", "1", "--drop").code).toBe(1);
      expect(run("task", "list", "--all").out).toBe("default#1  dropped  [🕵️ investigator] x\n");
    });

    it("refuses an unknown task", () => {
      expect(run("task", "close", "99")).toMatchObject({ out: "", err: "Task 99 does not exist.\n", code: 1 });
    });

    it.each([[[]], [["abc"]], [["0"]], [["1.5"]], [["--drop"]], [["1", "2"]]])(
      "prints the command's usage for %j",
      (args) => {
        expect(run("task", "close", ...args)).toMatchObject({
          out: "",
          err: "Usage: sameboard task close <task-id> [--drop]\n",
          code: 1,
        });
      },
    );
  });

  describe("tasks after closing", () => {
    it("lists only open tasks, and every task with --all", () => {
      run("task", "create", "--type", "investigator", "one");
      run("task", "create", "--type", "investigator", "two");
      run("task", "create", "--type", "investigator", "three");
      run("task", "close", "1");
      run("task", "close", "3", "--drop");
      expect(run("task", "list")).toMatchObject({ out: "default#2  ready  [🕵️ investigator] two\n", code: 0 });
      expect(run("task", "list", "--all")).toMatchObject({
        out: "default#1  done     [🕵️ investigator] one\ndefault#2  ready    [🕵️ investigator] two\ndefault#3  dropped  [🕵️ investigator] three\n",
        code: 0,
      });
    });

    it("points to --all when every task is closed", () => {
      run("task", "create", "--type", "investigator", "one");
      run("task", "close", "1");
      expect(run("task", "list")).toMatchObject({
        out: 'No open tasks.\nUse "sameboard task list --all" to see closed tasks.\n',
        code: 0,
      });
    });
  });

  describe("retry", () => {
    const sql = (statement: string) => {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      const rows = db.prepare(statement).all();
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      return rows;
    };
    // Task 1, started and failed by a stopped daemon.
    const failed = () => {
      run("task", "create", "--type", "investigator", "x");
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      claimNextReadyTask(db);
      failTask(db, 1, "daemon stopped");
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
    };

    it("says a task whose agent never ran (a failed worktree set-up) starts from its description", () => {
      run("task", "create", "--type", "investigator", "x");
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      claimNextReadyTask(db);
      failTask(db, 1, "set-up command failed (exit 3) (false)", { forgetSession: true });
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      expect(run("task", "retry", "1")).toMatchObject({
        out: "Task 1 is ready again; its agent never ran, so it starts from its description.\n",
        code: 0,
      });
      expect(sql("SELECT session_id FROM tasks")).toEqual([{ session_id: null }]);
    });

    it("puts a failed task back to ready, keeping its session", () => {
      failed();
      const [before] = sql("SELECT session_id FROM tasks");
      expect(run("task", "list").out).toBe("default#1  failed  [🕵️ investigator] x  (daemon stopped)\n");
      expect(run("task", "retry", "1")).toMatchObject({
        out: "Task 1 is ready again; its session will be resumed.\n",
        err: "",
        code: 0,
      });
      expect(run("task", "list").out).toBe("default#1  ready  [🕵️ investigator] x\n");
      expect(sql("SELECT session_id FROM tasks")).toEqual([before]);
    });

    it("starts over in a new session with --fresh, and says so", () => {
      failed();
      expect(run("task", "retry", "1", "--fresh")).toMatchObject({
        out: "Task 1 is ready again; it will start over in a new session. The agent will not remember earlier asks and answers.\n",
        err: "",
        code: 0,
      });
      expect(sql("SELECT state, session_id FROM tasks")).toEqual([{ state: "ready", session_id: null }]);
    });

    it("refuses a task that is not failed", () => {
      run("task", "create", "--type", "investigator", "x");
      expect(run("task", "retry", "1")).toMatchObject({
        out: "",
        err: "Task 1 is ready, not failed; only a failed task can be retried.\n",
        code: 1,
      });
    });

    it("refuses an unknown task", () => {
      expect(run("task", "retry", "99")).toMatchObject({ out: "", err: "Task 99 does not exist.\n", code: 1 });
    });

    it.each([[[]], [["abc"]], [["0"]], [["--fresh"]], [["1", "2"]]])(
      "prints the command's usage for %j",
      (args) => {
        expect(run("task", "retry", ...args)).toMatchObject({
          out: "",
          err: "Usage: sameboard task retry <task-id> [--fresh]\n",
          code: 1,
        });
      },
    );
  });

  describe("reopen", () => {
    const rows = (statement: string) => {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      const found = db.prepare(statement).all();
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      return found;
    };

    it("brings a never-started task back to the Backlog, with its line, and names the tasks held again", () => {
      run("task", "create", "--type", "builder", "--title", "a", "--backlog", "x");
      run("task", "create", "--type", "builder", "--title", "b", "--depends-on", "1", "y");
      expect(run("task", "close", "1").code).toBe(0);
      expect(run("task", "reopen", "1")).toMatchObject({
        out: "Task 1 is reopened, in the Backlog: its agent never ran. Release it with sameboard task ready 1.\nHeld again until it is Done:\n  default#2 b\n",
        err: "",
        code: 0,
      });
      const show = run("task", "show", "1").out;
      expect(show).toMatch(/^Task default#1 · backlog · /);
      expect(show).toMatch(/Closed as Done by you\n[\s\S]*Reopened by you\n/);
      expect(rows("SELECT reopened_at IS NOT NULL AS set_ FROM tasks WHERE id = 1")).toEqual([{ set_: 1 }]);
    });

    it("brings a task closed on its ask back in attention on it, in ask list", () => {
      run("task", "create", "--type", "investigator", "x");
      ask("Tabs or spaces?");
      expect(run("task", "close", "1", "--drop").code).toBe(0);
      expect(run("ask", "list").out).not.toContain("Tabs or spaces?");
      expect(run("task", "reopen", "1")).toMatchObject({
        out: "Task 1 is reopened, in attention on ask 1-1: answer it with sameboard task tell 1 to resume its session.\n",
        code: 0,
      });
      expect(run("ask", "list").out).toContain("Tabs or spaces?");
    });

    it("brings a task with a session and no open ask back paused", () => {
      run("task", "create", "--type", "investigator", "x");
      ask("Tabs or spaces?");
      expect(run("task", "tell", "1", "spaces").code).toBe(0);
      rows("UPDATE tasks SET state = 'attention' WHERE id = 1 RETURNING id");
      expect(run("task", "close", "1").code).toBe(0);
      expect(run("task", "reopen", "1")).toMatchObject({
        out: "Task 1 is reopened, paused: write to it with sameboard task tell 1 to resume its session.\n",
        code: 0,
      });
      expect(run("ask", "list").out).toContain("Paused by you");
    });

    it("refuses a task that is not closed, and an unknown one, changing nothing", () => {
      run("task", "create", "--type", "builder", "--backlog", "x");
      expect(run("task", "reopen", "1")).toMatchObject({
        out: "",
        err: "Task 1 is in backlog, not closed; only a Done or Dropped task can be reopened.\n",
        code: 1,
      });
      expect(rows("SELECT count(*) AS n FROM messages")).toEqual([{ n: 0 }]);
      expect(run("task", "reopen", "99")).toMatchObject({ out: "", err: "Task 99 does not exist.\n", code: 1 });
    });

    it.each([[[]], [["abc"]], [["0"]], [["1", "2"]]])("prints the command's usage for %j", (args) => {
      expect(run("task", "reopen", ...args)).toMatchObject({ out: "", err: "Usage: sameboard task reopen <task-id>\n", code: 1 });
    });
  });

  describe("backlog and ready", () => {
    it("creates a backlog task only with --backlog", () => {
      const dir = join(home, "w");
      mkdirSync(dir);
      expect(runIn(dir, "task", "create", "--type", "investigator", "--backlog", "First idea")).toMatchObject({
        out: `Created task default#1 (backlog, investigator) in ${dir}\n`,
        code: 0,
      });
      expect(runIn(dir, "task", "create", "--type", "investigator", "Starts now")).toMatchObject({
        out: `Created task default#2 (ready, investigator) in ${dir}\n`,
        code: 0,
      });
      const tasks = run("task", "list").out.split("\n");
      expect(tasks[0]).toMatch(/^default#1  backlog  \[🕵️ investigator\] First idea$/);
      expect(tasks[1]).toMatch(/^default#2  ready    \[🕵️ investigator\] Starts now$/);
    });

    it("gives a task a priority, Medium unless given, and changes it while the task is open", () => {
      const dir = join(home, "p");
      mkdirSync(dir);
      const make = (...args: string[]) => runIn(dir, "task", "create", "--backlog", "--type", "investigator", ...args);
      expect(make("--priority", "highest", "--title", "Urgent", "x").code).toBe(0);
      expect(make("--title", "Plain", "y").code).toBe(0);
      const list = run("task", "list").out.trimEnd().split("\n");
      expect(list[0]).toMatch(/^default#1  backlog  Highest  \[🕵️ investigator\] Urgent$/);
      expect(list[1]).toMatch(/^default#2  backlog  \[🕵️ investigator\] Plain$/);
      expect(run("task", "show", "1").out).toContain("\nPriority: Highest\n");
      expect(run("task", "show", "2").out).toContain("\nPriority: Medium\n");
      expect(run("task", "edit", "2", "--priority", "low")).toMatchObject({ out: "Task 2 has priority Low now.\n", code: 0 });
      expect(run("task", "list").out).toContain("backlog  Low  [🕵️ investigator] Plain");
      expect(run("task", "edit", "2", "--priority", "medium").code).toBe(0);
      expect(run("task", "list").out).not.toContain("Medium");
      const five = "is not a priority: it is one of highest, high, medium, low, lowest.\n";
      expect(make("--priority", "urgent", "z")).toMatchObject({ out: "", err: `"urgent" ${five}`, code: 1 });
      expect(run("task", "edit", "2", "--priority", "High")).toMatchObject({ err: `"High" ${five}`, code: 1 });
      expect(run("task", "close", "2", "--drop").code).toBe(0);
      expect(run("task", "edit", "2", "--priority", "high")).toMatchObject({ err: "Task 2 is already closed (dropped).\n", code: 1 });
    });

    it("narrows task list to a priority and above, and sorts it highest first", () => {
      const dir = join(home, "pl");
      mkdirSync(dir);
      const make = (...args: string[]) => runIn(dir, "task", "create", "--backlog", "--type", "investigator", ...args);
      for (const [level, title] of [["low", "Low"], ["medium", "Medium"], ["highest", "Highest"], ["high", "High"], ["high", "High2"]]) {
        expect(make("--priority", level!, "--title", title!, "x").code).toBe(0);
      }
      const titles = (...args: string[]) => run("task", "list", ...args).out.trimEnd().split("\n").map((l) => l.replace(/^.*\] /, ""));
      expect(titles()).toEqual(["Low", "Medium", "Highest", "High", "High2"]);
      expect(titles("--sort", "priority")).toEqual(["Highest", "High", "High2", "Medium", "Low"]);
      expect(titles("--min-priority", "high")).toEqual(["Highest", "High", "High2"]);
      expect(titles("--min-priority", "medium", "--sort", "priority")).toEqual(["Highest", "High", "High2", "Medium"]);
      expect(titles("--min-priority", "lowest", "--all", "--project", "default")).toEqual(["Low", "Medium", "Highest", "High", "High2"]);
      const five = "is not a priority: it is one of highest, high, medium, low, lowest.\n";
      expect(run("task", "list", "--min-priority", "urgent")).toMatchObject({ out: "", err: `"urgent" ${five}`, code: 1 });
      expect(run("task", "list", "--sort", "created")).toMatchObject({ out: "", err: '"created" is not a way to sort tasks: it is priority.\n', code: 1 });
      expect(run("task", "close", "3", "--drop").code).toBe(0);
      expect(run("task", "close", "4", "--drop").code).toBe(0);
      expect(run("task", "close", "5", "--drop").code).toBe(0);
      // No open task is High or above, but closed ones are: the message and the hint to use --all.
      expect(run("task", "list", "--min-priority", "high")).toMatchObject({ out: 'No task matches.\nUse "sameboard task list --all" to see closed tasks.\n', code: 0 });
      expect(titles("--min-priority", "high", "--all")).toEqual(["Highest", "High", "High2"]);
      // --sort alone leaves no task out: the plain messages stay.
      expect(run("task", "list", "--sort", "priority").out.trim().split("\n")).toEqual(expect.arrayContaining([expect.stringContaining("Medium")]));
      expect(run("task", "close", "1", "--drop").code).toBe(0);
      expect(run("task", "close", "2", "--drop").code).toBe(0);
      expect(run("task", "list", "--sort", "priority")).toMatchObject({ out: 'No open tasks.\nUse "sameboard task list --all" to see closed tasks.\n', code: 0 });
      expect(run("task", "list", "--min-priority", "lowest")).toMatchObject({ out: 'No task matches.\nUse "sameboard task list --all" to see closed tasks.\n', code: 0 });
    });

    it("combines task list --min-priority and --sort with --project and --all", () => {
      const dir = join(home, "pp");
      mkdirSync(dir);
      expect(run("project", "add", "other").code).toBe(0);
      const make = (project: string, level: string, title: string) =>
        runIn(dir, "task", "create", "--backlog", "--type", "investigator", "--project", project, "--priority", level, "--title", title, "x");
      for (const [project, level, title] of [["default", "low", "dLow"], ["other", "high", "oHigh"], ["default", "highest", "dHighest"], ["other", "low", "oLow"], ["default", "high", "dHigh"], ["other", "highest", "oHighest"]]) {
        expect(make(project!, level!, title!).code).toBe(0);
      }
      const titles = (...args: string[]) => run("task", "list", ...args).out.trimEnd().split("\n").map((l) => l.replace(/^.*\] /, ""));
      expect(titles("--project", "other", "--min-priority", "high")).toEqual(["oHigh", "oHighest"]);
      expect(titles("--project", "other", "--sort", "priority")).toEqual(["oHighest", "oHigh", "oLow"]);
      expect(titles("--project", "default", "--min-priority", "high", "--sort", "priority")).toEqual(["dHighest", "dHigh"]);
      expect(run("task", "close", "3", "--drop").code).toBe(0);
      expect(titles("--project", "default", "--all", "--min-priority", "high", "--sort", "priority")).toEqual(["dHighest", "dHigh"]);
      expect(titles("--project", "default", "--min-priority", "high", "--sort", "priority")).toEqual(["dHigh"]);
      expect(titles("--all", "--sort", "priority")).toEqual(["dHighest", "oHighest", "oHigh", "dHigh", "dLow", "oLow"]);
    });

    it("sets agents.tasks-per-task for the user and a project, and refuses a value out of its range", () => {
      expect(run("config", "set", "agents.tasks-per-task", "0")).toMatchObject({ code: 1 });
      expect(run("config", "set", "agents.tasks-per-task", "0").err).toMatch("must be a whole number from 1 to 1000");
      expect(run("config", "set", "agents.tasks-per-task", "1001", "--project", "default").code).toBe(1);
      expect(run("config", "set", "agents.tasks-per-task", "40").code).toBe(0);
      expect(run("config", "set", "agents.tasks-per-task", "30", "--project", "default").code).toBe(0);
      expect(run("config", "get", "agents.tasks-per-task").out).toMatch("40");
      expect(run("config", "get", "agents.tasks-per-task", "--project", "default").out).toMatch("30");
    });

    it("starts a task where task.start says, unless --backlog or --ready says otherwise, and refuses both", () => {
      const dir = join(home, "w");
      mkdirSync(dir);
      expect(run("config", "set", "task.start", "later")).toMatchObject({ err: "task.start takes one of: ready, backlog.\n", code: 1 });
      expect(run("config", "set", "task.start", "backlog").code).toBe(0);
      expect(runIn(dir, "task", "create", "--type", "investigator", "--title", "t", "t")).toMatchObject({
        out: `Created task default#1 (backlog, investigator) in ${dir}\n`,
        code: 0,
      });
      expect(runIn(dir, "task", "create", "--type", "investigator", "--title", "u", "--ready", "u")).toMatchObject({
        out: `Created task default#2 (ready, investigator) in ${dir}\n`,
        code: 0,
      });
      expect(runIn(dir, "task", "create", "--type", "investigator", "--backlog", "--ready", "v")).toMatchObject({
        out: "",
        err: "Give --backlog or --ready, not both.\n",
        code: 1,
      });
      expect(run("config", "set", "task.start", "ready").code).toBe(0);
      expect(runIn(dir, "task", "create", "--type", "investigator", "w").out).toBe(`Created task default#3 (ready, investigator) in ${dir}\n`);
    });

    it("keeps creating a task in the directory it is run in, whatever the project's project.dir", () => {
      const dir = join(home, "w");
      const other = join(home, "other");
      mkdirSync(dir);
      mkdirSync(other);
      run("project", "add", "demo");
      expect(run("config", "set", "project.dir", other, "--project", "demo").code).toBe(0);
      expect(run("config", "set", "project.dir", join(home, "nope"), "--project", "demo")).toMatchObject({
        err: `project.dir must be an existing directory, not "${join(home, "nope")}".\n`,
        code: 1,
      });
      expect(run("config", "get", "project.dir", "--project", "demo").out).toContain(other);
      expect(runIn(dir, "task", "create", "--type", "investigator", "--project", "demo", "x").out).toBe(`Created task demo#1 (ready, investigator) in ${dir}\n`);
    });

    it("readies a backlog task, and refuses a task that is not in the backlog", () => {
      run("task", "create", "--type", "investigator", "--backlog", "a");
      run("task", "create", "--type", "investigator", "b");
      expect(run("task", "ready", "2")).toMatchObject({
        out: "",
        err: "Task 2 is ready, not in the backlog; only a backlog task can be made ready.\n",
        code: 1,
      });
      expect(run("task", "ready", "1")).toMatchObject({ out: "Task 1 is ready.\n", err: "", code: 0 });
      expect(run("task", "list").out).toMatch(/1  ready  \[🕵️ investigator\] a\ndefault#2  ready  \[🕵️ investigator\] b\n/);
      expect(run("task", "ready", "1").code).toBe(1);
    });

    it("refuses an unknown id and a bad argument", () => {
      expect(run("task", "ready", "99")).toMatchObject({ out: "", err: "Task 99 does not exist.\n", code: 1 });
      for (const args of [[], ["abc"], ["0"], ["1", "2"]]) {
        expect(run("task", "ready", ...args)).toMatchObject({
          out: "",
          err: "Usage: sameboard task ready <task-id>\n",
          code: 1,
        });
      }
    });

    it("closes a backlog task, done or dropped", () => {
      run("task", "create", "--type", "investigator", "--backlog", "x");
      run("task", "create", "--type", "investigator", "--backlog", "y");
      expect(run("task", "close", "1")).toMatchObject({ out: "Closed task 1 (done).\n", code: 0 });
      expect(run("task", "close", "2", "--drop")).toMatchObject({ out: "Closed task 2 (dropped).\n", code: 0 });
      expect(run("task", "list").out).toBe("No open tasks.\nUse \"sameboard task list --all\" to see closed tasks.\n");
    });
  });

  describe("start, stop, status", () => {
    const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
    let record: string;
    let scratch: string;
    beforeEach(() => {
      record = join(home, "agent-record.jsonl");
      scratch = join(home, "scratch");
      mkdirSync(scratch);
    });
    const sw = (env: Record<string, string>, ...args: string[]) =>
      runWithEnv(scratch, undefined, { SAMEBOARD_CLAUDE_BIN: FAKE_AGENT, FAKE_AGENT_RECORD: record, ...env }, ...args);

    async function until(check: () => boolean, what: string): Promise<void> {
      const deadline = Date.now() + 10_000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    it("shows the data directory of the shell it runs in, not the daemon's", async () => {
      expect(sw({}, "start").code).toBe(0);
      expect(sw({}, "status").out).toMatch(new RegExp(`^Home: ${escapeRegExp(home)}\nRunning `));
      // Another SAMEBOARD_HOME: that is where `task create` would go, and no daemon serves it.
      const other = join(home, "other-home");
      expect(sw({ SAMEBOARD_HOME: other }, "status").out).toBe(`Home: ${other}\nNot running.\nNo open tasks.\n`);
      expect(sw({}, "stop").code).toBe(0);
    });

    it("usage --from-logs works beside a running daemon", async () => {
      expect(sw({}, "start").code).toBe(0);
      expect(sw({}, "task", "create", "--type", "investigator", "--backlog", "past").code).toBe(0);
      mkdirSync(join(home, "logs"), { recursive: true });
      const log = join(home, "logs", "task-1.log");
      writeFileSync(log, JSON.stringify({ type: "result", subtype: "success", session_id: "s", num_turns: 1, modelUsage: { m: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, costUSD: 0.5 } } }) + "\n");
      const before = readFileSync(log, "utf8");
      expect(sw({}, "usage", "--from-logs").out).toContain("Filled 1 task: 1 session, 1 row recorded.");
      expect(sw({}, "task", "show", "1").out).toContain("Usage: ≈ $0.50");
      expect(sw({}, "usage", "--from-logs").out).toContain("Nothing to add");
      expect(readFileSync(log, "utf8")).toBe(before);
      expect(sw({}, "stop").code).toBe(0);
    });

    it("starts in the background, reports its status, and stops", async () => {
      expect(sw({}, "status")).toEqual({ out: `Home: ${home}\nNot running.\nNo open tasks.\n`, err: "", code: 0 });

      const started = sw({ FAKE_AGENT_ASK: "Which colour?" }, "start");
      expect(started.code).toBe(0);
      // The address carries the page's key, which gives it to the browser that opens it (task 215).
      const m = /^Started \(pid (\d+)\)\. Log: (.+)\nPage: (http:\/\/127\.0\.0\.1:\d+)#key=([A-Za-z0-9_-]{43})\n$/.exec(started.out);
      expect(m).not.toBeNull();
      const pid = Number(m![1]);
      expect(m![2]).toBe(join(home, "daemon.log"));
      const pageUrl = m![3]!;
      const key = m![4]!;
      expect(readFileSync(join(home, "page.key"), "utf8")).toBe(`${key}\n`);
      expect(readFileSync(join(home, "daemon.json"), "utf8")).not.toContain(key);
      expect(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"))).toMatchObject({ pid, pageUrl });

      const status = sw({}, "status");
      expect(status.code).toBe(0);
      expect(status.out).toMatch(
        new RegExp(`^Home: ${escapeRegExp(home)}\nRunning \\(pid ${pid}\\) since \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d, sameboard \\d+\\.\\d+\\.\\d+ \\(\\S+\\), up to 10 agents\nPage: ${pageUrl}#key=${key}\nNot keeping the Mac awake \\(SAMEBOARD_KEEP_AWAKE=off\\)\.\nNo open tasks\.\n$`),
      );

      // The daemon outlives the command that started it and runs a task.
      sw({}, "task", "create", "--type", "investigator", "pick a colour");
      await until(() => sw({}, "status").out.endsWith("attention 1\n"), "task 1 to ask");
      expect(readFileSync(join(home, "daemon.log"), "utf8")).toMatch(/Task 1: waiting for the developer/);

      expect(sw({}, "stop")).toEqual({ out: "Stopped.\n", err: "", code: 0 });
      expect(existsSync(join(home, "daemon.json"))).toBe(false);
      expect(existsSync(join(home, "daemon.pid"))).toBe(false);
      expect(sw({}, "status").out).toBe(`Home: ${home}\nNot running.\nattention 1\n`);
      expect(readFileSync(join(home, "daemon.log"), "utf8")).toMatch(/Stopped\n$/);
    });

    it("says it is already running when started twice", () => {
      const first = sw({}, "start");
      const pid = /pid (\d+)/.exec(first.out)![1];
      expect(sw({}, "start")).toEqual({ out: `Already running (pid ${pid}).\n`, err: "", code: 0 });
      expect(sw({}, "stop").out).toBe("Stopped.\n");
    });

    it("says not running when stopped with no daemon", () => {
      expect(sw({}, "stop")).toEqual({ out: "Not running.\n", err: "", code: 0 });
    });

    it("treats a daemon.json whose process is gone as not running", () => {
      writeFileSync(
        join(home, "daemon.json"),
        JSON.stringify({ pid: 2147483646, version: "sameboard 0.0.0 (x)", startedAt: new Date().toISOString(), port: 1 }),
      );
      expect(sw({}, "status").out).toBe(`Home: ${home}\nNot running.\nNo open tasks.\n`);
      expect(sw({}, "stop").out).toBe("Not running.\n");
    });

    it("counts open tasks by state, leaving out closed ones", () => {
      for (const d of ["a", "b", "c", "d"]) sw({}, "task", "create", "--type", "investigator", d);
      sql("UPDATE tasks SET state = 'doing' WHERE id = 1; UPDATE tasks SET state = 'failed' WHERE id = 2;");
      sql("UPDATE tasks SET state = 'done' WHERE id = 3;");
      expect(sw({}, "status").out).toBe(`Home: ${home}\nNot running.\nready 1, doing 1, failed 1\n`);
    });

    it("counts Backlog tasks first", () => {
      sw({}, "task", "create", "--type", "investigator", "--backlog", "later");
      sw({}, "task", "create", "--type", "investigator", "now");
      expect(sw({}, "status").out).toBe(`Home: ${home}\nNot running.\nbacklog 1, ready 1\n`);
    });

    it("starts without the page when its port is taken, and says why in start and status", async () => {
      const taken = createServer();
      await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
      const port = String((taken.address() as AddressInfo).port);
      try {
        const started = sw({ SAMEBOARD_PORT: port }, "start");
        expect(started.code).toBe(0);
        expect(started.out).toMatch(new RegExp(`\nPage not available: port ${port} is in use\n$`));
        expect(sw({}, "status").out).toMatch(new RegExp(`\nPage not available: port ${port} is in use\nNot keeping the Mac awake \\(SAMEBOARD_KEEP_AWAKE=off\\)\.\nNo open tasks\.\n$`));
        expect(readFileSync(join(home, "daemon.log"), "utf8")).toMatch(`Page not available: port ${port} is in use`);
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      } finally {
        await new Promise((resolve) => taken.close(resolve));
      }
    });

    it("refuses a SAMEBOARD_PORT that is not a port number, starting nothing", () => {
      for (const bad of ["-1", "65536", "abc"]) {
        for (const command of ["start", "daemon"]) {
          expect(sw({ SAMEBOARD_PORT: bad }, command)).toEqual({
            out: "",
            err: `SAMEBOARD_PORT must be a port number from 0 to 65535 (0: any free port), not "${bad}".\n`,
            code: 1,
          });
        }
      }
      expect(existsSync(join(home, "daemon.pid"))).toBe(false);
    });

    it("reports the end of the log when the daemon fails to start", () => {
      writeFileSync(join(home, "sameboard.db"), "not a database");
      const r = sw({}, "start");
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toBe(
        `The daemon exited while starting. The end of ${join(home, "daemon.log")}:\nsameboard: file is not a database\n`,
      );
      expect(existsSync(join(home, "daemon.json"))).toBe(false);
    });

    it("refuses a limit that is not a whole number of 1 or more, starting nothing", () => {
      for (const bad of ["0", "-1", "2.5", "abc", ""]) {
        for (const command of ["start", "daemon"]) {
          expect(sw({ SAMEBOARD_MAX_AGENTS: bad }, command)).toEqual({
            out: "",
            err: `SAMEBOARD_MAX_AGENTS must be a whole number of 1 or more, not "${bad}".\n`,
            code: 1,
          });
          expect(sw({}, command, `--max-agents=${bad}`)).toEqual({
            out: "",
            err: `--max-agents must be a whole number of 1 or more, not "${bad}".\n`,
            code: 1,
          });
        }
      }
      expect(existsSync(join(home, "daemon.pid"))).toBe(false);
      expect(existsSync(join(home, "daemon.log"))).toBe(false);
    });

    it("takes the limit from SAMEBOARD_MAX_AGENTS, and from --max-agents before it", async () => {
      expect(sw({ SAMEBOARD_MAX_AGENTS: "4" }, "start").code).toBe(0);
      expect(sw({}, "status").out).toMatch(/, up to 4 agents\nPage: \S+\nNot keeping the Mac awake \(SAMEBOARD_KEEP_AWAKE=off\)\.\nNo open tasks\.\n$/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");

      expect(sw({ SAMEBOARD_MAX_AGENTS: "4", FAKE_AGENT_SLEEP_MS: "30000" }, "start", "--max-agents", "2").code).toBe(0);
      expect(readFileSync(join(home, "daemon.log"), "utf8")).toMatch(/up to 2 agents\)\n.*Page: \S+\n$/);
      // Three tasks in directories of their own: two run, one waits for a place.
      for (const name of ["a", "b", "c"]) {
        mkdirSync(join(home, name));
        sw({}, "task", "create", "--type", "investigator", "--dir", join(home, name), name);
      }
      await until(() => sw({}, "status").out.endsWith("ready 1, doing 2 of 2\n"), "two agents to run");
      expect(sw({}, "status").out).toMatch(/, up to 2 agents\nPage: \S+\nNot keeping the Mac awake \(SAMEBOARD_KEEP_AWAKE=off\)\.\nready 1, doing 2 of 2\n$/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");
      // No daemon, no limit to show; the interrupted tasks are Ready again.
      expect(sw({}, "status").out).toBe(`Home: ${home}\nNot running.\nready 3\n`);
    });

    it("says the chosen keep-awake in status: always on the power adapter, always (task 389)", async () => {
      const fake = join(import.meta.dirname, "fixtures", "fake-keep-awake.mjs");
      expect(sw({ SAMEBOARD_KEEP_AWAKE: "adapter", SAMEBOARD_KEEP_AWAKE_CMD: fake }, "start").code).toBe(0);
      await until(() => sw({}, "status").out.includes("Keeping the Mac awake"), "the daemon to hold");
      expect(sw({}, "status").out).toMatch(/\nKeeping the Mac awake, always on the power adapter\.\nNo open tasks\.\n$/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");
      expect(sw({ SAMEBOARD_KEEP_AWAKE: "always", SAMEBOARD_KEEP_AWAKE_CMD: fake }, "start").code).toBe(0);
      await until(() => sw({}, "status").out.includes("Keeping the Mac awake"), "the daemon to hold");
      expect(sw({}, "status").out).toMatch(/\nKeeping the Mac awake, always\.\nNo open tasks\.\n$/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");
    });

    it("says in config list which agents.max and keep-awake act: the option, the variable, or the store", () => {
      sw({}, "config", "set", "agents.max", "6");
      expect(sw({}, "config", "get", "agents.max").out).toBe("6 (user)\n");
      expect(sw({ SAMEBOARD_MAX_AGENTS: "4" }, "start", "--max-agents", "2").code).toBe(0);
      const list = sw({ SAMEBOARD_MAX_AGENTS: "" }, "config", "list").out;
      expect(list).toMatch(/\nagents\.max +2 +set by --max-agents for this daemon\n/);
      expect(list).toMatch(/\nkeep-awake +off +set by SAMEBOARD_KEEP_AWAKE for this daemon\n/);
      expect(sw({}, "config", "set", "agents.max", "3").out).toBe(
        "Set agents.max to 3 for you.\nThe running daemon uses 2 (set by --max-agents for this daemon) until it is restarted without it.\n",
      );
      expect(sw({}, "stop").out).toBe("Stopped.\n");
      expect(sw({ SAMEBOARD_MAX_AGENTS: "4" }, "start").code).toBe(0);
      expect(sw({}, "status").out).toMatch(/, up to 4 agents\n/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");
      expect(sw({}, "start").code).toBe(0);
      expect(sw({}, "status").out).toMatch(/, up to 3 agents\n/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");
    });

    it("says `up to 1 agent` for a limit of 1, and shows no limit for a daemon.json without one", () => {
      expect(sw({}, "start", "--max-agents", "1").code).toBe(0);
      expect(sw({}, "status").out).toMatch(/, up to 1 agent\nPage: \S+\nNot keeping the Mac awake \(SAMEBOARD_KEEP_AWAKE=off\)\.\nNo open tasks\.\n$/);
      // As an older build's daemon wrote it.
      const file = join(home, "daemon.json");
      const { maxAgents: _, ...old } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify(old));
      expect(sw({}, "status").out).toMatch(/sameboard \d+\.\d+\.\d+ \(\S+\)\nPage: \S+\nNot keeping[^\n]*\nNo open tasks\.\n$/);
      expect(sw({}, "stop").out).toBe("Stopped.\n");
    });

    describe("sameboard try, and the welcome of a fresh store", () => {
      let repo: string;
      beforeEach(() => {
        repo = join(home, "repo");
        mkdirSync(repo);
        spawnSync("git", ["init", "-q"], { cwd: repo });
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
      });
      const tryIn = (cwd: string, env: Record<string, string>, ...args: string[]) =>
        runWithEnv(cwd, undefined, { SAMEBOARD_CLAUDE_BIN: FAKE_AGENT, FAKE_AGENT_RECORD: record, ...env }, "try", ...args);
      const tasks = () => sw({}, "task", "list").out;

      it("prints a short welcome on a fresh store, creating nothing, and the usage once there is a store", () => {
        const welcome = sw({}).out;
        expect(welcome).toMatch(/^A local task workspace for you and your Claude Code agents: your tasks and theirs on one board\.\n {2}sameboard try /);
        expect(welcome).toContain("sameboard doctor");
        expect(welcome).toContain("sameboard --help");
        expect(welcome).toContain(confinementLines());
        expect(welcome).not.toContain("sameboard task create");
        expect(existsSync(join(home, "sameboard.db"))).toBe(false);
        expect(sw({}, "--help").out).toMatch(/^Usage:\n/);
        sw({}, "task", "list"); // makes the store
        expect(sw({}).out).toMatch(/^Usage:\n/);
      });

      it("creates one ready investigator task, starts the daemon, says where the page is and what happens", async () => {
        const r = tryIn(repo, { FAKE_AGENT_ASK: "Findings are ready" }, "--no-open");
        expect(r.err).toBe("");
        expect(r.code).toBe(0);
        const page = /^Page: (http:\/\/127\.0\.0\.1:\d+)\/tasks\/1#key=[A-Za-z0-9_-]{43}$/m.exec(r.out);
        expect(page).not.toBeNull();
        expect(r.out).toContain(`${confinementLines()}Created task default#1: First look at this repository\n`);
        expect(r.out).toContain("An agent is reading the repository; it will hand back a doc `Findings` and ask you to check it.\n");
        expect(r.out.startsWith(confinementLines())).toBe(true); // before the task is created
        expect(r.out.trim().split("\n").length).toBe(3 + CONFINEMENT_LINES.length);
        expect(tasks()).toMatch(/^default#1 .*investigator.* First look at this repository$/m);
        const shown = sw({}, "task", "show", "1").out;
        expect(shown).toContain(realpathSync(repo));
        expect(shown).toContain("how to build it and how to test it");
        await until(() => /attention 1/.test(sw({}, "status").out), "the first task to hand back");
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("a second try, while the first task is open, creates nothing and names it", () => {
        expect(tryIn(repo, { FAKE_AGENT_SLEEP_MS: "30000" }, "--no-open").code).toBe(0);
        const again = tryIn(repo, {}, "--no-open");
        expect(again.code).toBe(0);
        expect(again.out).toMatch(/^This repository already has its first task open: default#1, First look at this repository\nPage: \S+\/tasks\/1#key=\S+\n/);
        expect(tasks().trim().split("\n").length).toBe(1);
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("a second try says what the open task is doing: waiting for you, or failed with its reason", async () => {
        expect(tryIn(repo, { FAKE_AGENT_ASK: "Findings are ready" }, "--no-open").code).toBe(0);
        await until(() => /attention 1/.test(sw({}, "status").out), "the first task to hand back");
        const waiting = tryIn(repo, { FAKE_AGENT_ASK: "Findings are ready" }, "--no-open");
        expect(waiting.code).toBe(0);
        expect(waiting.out).toMatch(/\nIt waits for you: read what the agent handed back, and answer, on the page\.\n$/);
        expect(waiting.out).not.toContain("An agent is reading");
        expect(sw({}, "stop").out).toBe("Stopped.\n");
        const db = new DatabaseSync(join(home, "sameboard.db"));
        db.exec("UPDATE tasks SET state = 'failed', failure_reason = 'could not create worktree: boom' WHERE id = 1");
        db.close();
        const failed = tryIn(repo, {}, "--no-open");
        expect(failed.code).toBe(0);
        expect(failed.out).toMatch(/\nIt failed: could not create worktree: boom\. To run it again: sameboard task retry 1\n$/);
        expect(failed.out).not.toContain("An agent is reading");
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("refuses a repository with no commit, creating and starting nothing", () => {
        const bare = join(home, "bare");
        mkdirSync(bare);
        spawnSync("git", ["init", "-q"], { cwd: bare });
        expect(tryIn(bare, {}, "--no-open")).toEqual({
          out: "",
          err: "This repository has no commit yet: make a first commit and run sameboard try again.\n",
          code: 1,
        });
        expect(existsSync(join(home, "sameboard.db"))).toBe(false);
        expect(existsSync(join(home, "daemon.json"))).toBe(false);
      });

      it("opens the page on the task, unless told not to", async () => {
        const bin = join(home, "bin");
        mkdirSync(bin);
        const opened = join(home, "opened");
        for (const program of ["open", "xdg-open"]) {
          writeFileSync(join(bin, program), `#!/bin/sh\necho "$@" >> ${opened}\n`);
          chmodSync(join(bin, program), 0o755);
        }
        const env = { PATH: `${bin}:${process.env.PATH}` };
        expect(tryIn(repo, env, "--no-open").code).toBe(0);
        await new Promise((r) => setTimeout(r, 300));
        expect(existsSync(opened)).toBe(false);
        expect(tryIn(repo, env).code).toBe(0);
        await until(() => existsSync(opened), "the browser to be asked");
        expect(readFileSync(opened, "utf8")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/tasks\/1#key=[A-Za-z0-9_-]{43}\n$/);
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("refuses outside a git repository, with one line, creating and starting nothing", () => {
        const outside = join(home, "outside");
        mkdirSync(outside);
        const r = tryIn(outside, {});
        expect(r).toEqual({ out: "", err: "sameboard try works in a git repository: cd into one and run it again.\n", code: 1 });
        expect(existsSync(join(home, "sameboard.db"))).toBe(false);
        expect(existsSync(join(home, "daemon.json"))).toBe(false);
      });

      it("refuses on a blocking check, creating and starting nothing, unless --skip-checks", () => {
        const r = tryIn(repo, { SAMEBOARD_CLAUDE_BIN: "/nonexistent/claude" }, "--no-open");
        expect(r.code).toBe(1);
        expect(r.err).toMatch(/sameboard did not try, and created nothing\. To go ahead anyway: sameboard try --skip-checks\n$/);
        expect(existsSync(join(home, "sameboard.db"))).toBe(false);
        expect(existsSync(join(home, "daemon.json"))).toBe(false);
        const skipped = tryIn(repo, { SAMEBOARD_CLAUDE_BIN: "/nonexistent/claude" }, "--no-open", "--skip-checks");
        expect(skipped.code).toBe(0);
        expect(tasks()).toMatch(/First look at this repository/);
        sw({}, "stop");
      });

      it("lets a newer store's refusal through unchanged, creating and starting nothing", () => {
        expect(run("task", "list").code).toBe(0);
        const db = new DatabaseSync(join(home, "sameboard.db"));
        db.exec("PRAGMA user_version = 999");
        db.close();
        const status = sw({}, "status");
        const r = tryIn(repo, {}, "--no-open");
        expect(r).toEqual({ out: "", err: status.err, code: 1 });
        expect(r.err).toMatch(/^This store was written by a newer sameboard/);
        expect(existsSync(join(home, "daemon.json"))).toBe(false);
      });

      it("uses a running daemon of another build, and says so", () => {
        expect(sw({}, "start").code).toBe(0);
        const file = join(home, "daemon.json");
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: "sameboard 0.0.1 (old0000)" }));
        const r = tryIn(repo, { FAKE_AGENT_SLEEP_MS: "30000" }, "--no-open");
        expect(r.code).toBe(0);
        expect(r.out).toContain(`Installed: ${run("--version").out.trim()}. Run: sameboard restart\n`);
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("refuses an argument", () => {
        expect(tryIn(repo, {}, "now")).toEqual({ out: "", err: "Usage: sameboard try [--no-open] [--model <name>] [--skip-checks]\n", code: 1 });
      });
    });

    describe("upgrade: guards and restart", () => {
      const installed = () => run("--version").out.trim();
      /** The store's schema version, read without the CLI's guards. */
      const userVersion = () => {
        const db = new DatabaseSync(join(home, "sameboard.db"));
        try {
          return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
        } finally {
          db.close();
        }
      };
      /**
       * A process standing for an older build's daemon: a sleep whose parent has exited, so that once
       * stopped it is gone (a child of this process would stay a zombie while the CLI runs).
       */
      const olderDaemon = () => {
        const pid = Number(spawnSync("sh", ["-c", "sleep 60 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).stdout.trim());
        return {
          pid,
          kill: () => {
            try {
              process.kill(pid);
            } catch {
              // already stopped
            }
          },
        };
      };
      /**
       * A store at an old schema (version 1), as the upgrade tests build one: behind this build
       * whatever its last step is.
       */
      const oldStore = () => {
        const db = new DatabaseSync(join(home, "sameboard.db"));
        db.exec(`CREATE TABLE tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          description TEXT NOT NULL CHECK (length(trim(description)) > 0),
          state TEXT NOT NULL DEFAULT 'ready'
            CHECK (state IN ('ready','doing','attention','done','failed')),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        )`);
        db.exec("INSERT INTO tasks (description) VALUES ('an old task'); PRAGMA user_version = 1");
        db.close();
      };
      const raw = (statement: string) => {
        const db = new DatabaseSync(join(home, "sameboard.db"));
        db.exec(statement);
        db.close();
      };

      it("applies no schema step under a running daemon, says to restart, and restart applies them", async () => {
        oldStore();
        // A daemon of an older build, as its daemon.json says; a process of its own, so that it can be stopped.
        const old = olderDaemon();
        try {
          writeFileSync(
            join(home, "daemon.json"),
            JSON.stringify({ pid: old.pid, version: "sameboard 0.0.1 (old0000)", startedAt: new Date().toISOString(), port: 1 }),
          );
          const refused = sw({}, "task", "list");
          expect(refused).toEqual({
            out: "",
            err: `The running daemon (pid ${old.pid}) is sameboard 0.0.1 (old0000); ${installed()} is installed and must upgrade the store first. Run: sameboard restart\n`,
            code: 1,
          });
          expect(userVersion()).toBe(1);
          expect(existsSync(join(home, "backups"))).toBe(false);

          // status still works: the daemon, and what to do; no counts, which would need the new schema.
          const status = sw({}, "status");
          expect(status.code).toBe(0);
          expect(status.err).toBe("");
          expect(status.out).toMatch(
            new RegExp(`^Home: ${escapeRegExp(home)}\nRunning \\(pid ${old.pid}\\) since [^\n]*, sameboard 0\\.0\\.1 \\(old0000\\)\nInstalled: ${escapeRegExp(installed())}\\. Run: sameboard restart\n$`),
          );
          expect(userVersion()).toBe(1);

          // restart stops it and starts the installed build, which applies the step after its backup.
          const restarted = sw({}, "restart");
          expect(restarted.err).toBe("");
          expect(restarted.code).toBe(0);
          expect(restarted.out).toMatch(/^Stopped\.\nStarted \(pid \d+\)\. Log: /);
          expect(Number(/Started \(pid (\d+)\)/.exec(restarted.out)![1])).not.toBe(old.pid);
          const current = userVersion();
          expect(current).toBeGreaterThan(1);
          expect(readFileSync(join(home, "daemon.log"), "utf8")).toMatch(
            new RegExp(`Database upgraded from version 1 to ${current}; backup: .*sameboard-v1-`),
          );
          expect(sw({}, "task", "list").out).toMatch(/an old task/);
          expect(sw({}, "status").out).not.toMatch(/Installed:/);
          expect(sw({}, "stop").out).toBe("Stopped.\n");
        } finally {
          old.kill();
        }
      });

      it("stops a daemon that runs on a store behind this build's schema", () => {
        oldStore();
        const old = olderDaemon();
        try {
          writeFileSync(
            join(home, "daemon.json"),
            JSON.stringify({ pid: old.pid, version: "sameboard 0.0.1 (old0000)", startedAt: new Date().toISOString(), port: 1 }),
          );
          expect(sw({}, "stop")).toEqual({ out: "Stopped.\n", err: "", code: 0 });
          expect(userVersion()).toBe(1);
        } finally {
          old.kill();
        }
      });

      it("refuses a store written by a newer build, reading and writing nothing", () => {
        expect(run("task", "list").code).toBe(0);
        const known = userVersion();
        raw("PRAGMA user_version = 999");
        const message = `This store was written by a newer sameboard (schema 999; this build knows ${known}). Upgrade: npm i -g sameboard@latest\n`;
        expect(sw({}, "status")).toEqual({ out: "", err: message, code: 1 });
        expect(sw({}, "task", "list")).toEqual({ out: "", err: message, code: 1 });
        expect(userVersion()).toBe(999);
        expect(existsSync(join(home, "backups"))).toBe(false);
        // The daemon refuses it too.
        const started = sw({}, "start");
        expect(started.code).toBe(1);
        expect(started.err).toContain(message.trim());
        expect(userVersion()).toBe(999);
      });

      it("says in status when the running daemon is not the installed build", () => {
        expect(sw({}, "start").code).toBe(0);
        expect(sw({}, "status").out).not.toMatch(/Installed:/);
        const file = join(home, "daemon.json");
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: "sameboard 0.0.1 (old0000)" }));
        expect(sw({}, "status").out).toMatch(
          new RegExp(`, sameboard 0\\.0\\.1 \\(old0000\\), up to 10 agents\nInstalled: ${escapeRegExp(installed())}\\. Run: sameboard restart\nPage: `),
        );
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("restart with no daemon starts one; with one, starts a new one and the interrupted task resumes", async () => {
        const env = { FAKE_AGENT_SLEEP_MS: "30000" };
        const first = sw(env, "restart");
        expect(first.out).toMatch(/^Not running\.\nStarted \(pid (\d+)\)\. Log: /);
        const pid = Number(/Started \(pid (\d+)\)/.exec(first.out)![1]);
        sw({}, "task", "create", "--type", "investigator", "take your time");
        await until(() => sw({}, "status").out.endsWith("doing 1 of 10\n"), "task 1 to start");

        const second = sw(env, "restart", "--max-agents", "2");
        expect(second.code).toBe(0);
        const again = Number(/^Stopped\.\nStarted \(pid (\d+)\)/.exec(second.out)![1]);
        expect(again).not.toBe(pid);
        expect(sw({}, "status").out).toMatch(new RegExp(`^Home: [^\n]*\nRunning \\(pid ${again}\\) [^\n]*, up to 2 agents\n`));
        const starts = () =>
          jsonLines<{ event: string; args: string[] }>(record).filter((l) => l.event === "start");
        await until(() => starts().length === 2, "task 1 to resume");
        const log = readFileSync(join(home, "daemon.log"), "utf8");
        expect(log).toMatch(/Task 1: interrupted, will resume/);
        expect(log).toMatch(/1 task\(s\) will resume\)/);
        const [launched, resumed] = starts();
        const session = launched!.args[launched!.args.indexOf("--session-id") + 1];
        expect(resumed!.args).toContain("--resume");
        expect(resumed!.args[resumed!.args.indexOf("--resume") + 1]).toBe(session);
        expect(sw({}, "stop").out).toBe("Stopped.\n");
      });

      it("refuses an argument", () => {
        expect(sw({}, "restart", "now")).toEqual({ out: "", err: "Usage: sameboard restart [--max-agents <n>] [--skip-checks]\n", code: 1 });
      });
    });

    describe("every daemon: status --all, stop --others", () => {
      const VERSION = "sameboard \\d+\\.\\d+\\.\\d+ \\(\\S+\\)";
      const line = (pid: number, store: string, agents: string, current: boolean) =>
        new RegExp(
          `^pid ${pid} +since \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  ${VERSION}  ${escapeRegExp(store)} +http://127\\.0\\.0\\.1:\\d+ +${agents}${current ? " +\\(current\\)" : ""}$`,
        );
      let other: string;
      let list: string;
      beforeEach(() => {
        other = join(home, "other home"); // the space: in what is printed to stop it
        list = join(home, "daemons");
      });
      /** Runs a command on a store, the list being this test's own. */
      const on = (store: string, env: Record<string, string>, ...args: string[]) =>
        sw({ SAMEBOARD_DAEMONS_DIR: list, SAMEBOARD_HOME: store, ...env }, ...args);
      const startOn = (store: string, env: Record<string, string> = {}): number => {
        const r = on(store, env, "start");
        expect(r, r.err).toMatchObject({ code: 0 });
        return Number(/pid (\d+)/.exec(r.out)![1]);
      };
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const linesOf = (text: string) => text.split("\n").slice(0, -1);

      it("says so when there is none, and makes no store", () => {
        expect(on(other, {}, "status", "--all")).toEqual({ out: "No sameboard daemon is running.\n", err: "", code: 0 });
        expect(on(other, {}, "stop", "--others")).toEqual({ out: "No other sameboard daemon is running.\n", err: "", code: 0 });
        expect(existsSync(other)).toBe(false);
      });

      it("lists them all, marks the current one, stops the others only", () => {
        const a = startOn(home);
        expect(linesOf(on(home, {}, "status", "--all").out)).toEqual([expect.stringMatching(line(a, home, "0 agents", true))]);
        const b = startOn(other);
        expect(linesOf(on(home, {}, "status", "--all").out)).toEqual([
          expect.stringMatching(line(a, home, "0 agents", true)),
          expect.stringMatching(line(b, other, "0 agents", false)),
        ]);
        expect(linesOf(on(other, {}, "status", "--all").out)[1]).toMatch(line(b, other, "0 agents", true));

        expect(on(home, {}, "stop", "--others")).toEqual({
          out: `Stopped pid ${b} (${other}).\nLeft pid ${a} (${home}): the daemon of this store.\n`,
          err: "",
          code: 0,
        });
        expect([alive(a), alive(b)]).toEqual([true, false]);
        expect(linesOf(on(home, {}, "status", "--all").out)).toHaveLength(1);
        expect(on(home, {}, "stop", "--others").out).toBe(
          `No other sameboard daemon is running.\nLeft pid ${a} (${home}): the daemon of this store.\n`,
        );
      });

      it("never lists a daemon that died, and removes its file", () => {
        const a = startOn(home);
        process.kill(a, "SIGKILL");
        while (alive(a));
        expect(existsSync(join(list, `${a}.json`))).toBe(true);
        expect(on(other, {}, "status", "--all").out).toBe("No sameboard daemon is running.\n");
        expect(existsSync(join(list, `${a}.json`))).toBe(false);
      });

      it("knows the current store through a symbolic link", () => {
        const a = startOn(home);
        const link = join(home, "link");
        symlinkSync(home, link);
        expect(linesOf(on(link, {}, "status", "--all").out)[0]).toMatch(/\(current\)$/);
        expect(on(link, {}, "stop", "--others").code).toBe(0);
        expect(alive(a)).toBe(true);
      });

      it("finds and stops a daemon whose store is gone", () => {
        mkdirSync(other);
        const b = startOn(other);
        rmSync(other, { recursive: true });
        expect(linesOf(on(home, {}, "status", "--all").out)).toEqual([expect.stringMatching(line(b, other, "0 agents", false))]);
        expect(on(home, {}, "stop", "--others")).toMatchObject({ out: `Stopped pid ${b} (${other}).\n`, code: 0 });
      });

      it("leaves one with agents working, and says how to stop it", async () => {
        const b = startOn(other, { FAKE_AGENT_SLEEP_MS: "30000" });
        on(other, {}, "task", "create", "--type", "investigator", "long");
        await until(() => / 1 agent$/m.test(on(home, {}, "status", "--all").out), "the agent to show");
        expect(on(home, {}, "stop", "--others")).toEqual({
          out: `Left pid ${b} (${other}): 1 agent working. To stop it: SAMEBOARD_HOME='${other}' sameboard stop\n`,
          err: "",
          code: 1,
        });
        expect(alive(b)).toBe(true);
        // With its store's description gone, `sameboard stop` would not find it.
        const info = join(other, "daemon.json");
        const text = readFileSync(info, "utf8");
        rmSync(info);
        expect(on(home, {}, "stop", "--others").out).toMatch(new RegExp(`To stop it: kill ${b}\n$`));
        writeFileSync(info, text);
        expect(on(other, {}, "stop").out).toBe("Stopped.\n");
      });

      it("neither lists nor stops an older version's daemon, which has no file, and says so of the current store's", () => {
        const a = startOn(home);
        rmSync(join(list, `${a}.json`)); // as an older version, which writes none
        expect(on(other, {}, "status", "--all").out).toBe("No sameboard daemon is running.\n");
        expect(on(other, {}, "stop", "--others").out).toBe("No other sameboard daemon is running.\n");
        expect(on(home, {}, "status", "--all").out).toMatch(new RegExp(`^The daemon of this store \\(pid ${a}\\) runs but is not in the list`));
        expect(on(home, {}, "stop", "--others").out).toMatch(`Left pid ${a} (${home}): the daemon of this store.`);
        expect(alive(a)).toBe(true);
      });

      it.each([
        [["stop", "--all"], "stop [--others]"],
        [["stop", "--others", "x"], "stop [--others]"],
        [["status", "--others"], "status [--all]"],
        [["start", "--others"], "start [--max-agents <n>] [--skip-checks]"],
      ])("refuses %j", (args, usage) => {
        expect(on(home, {}, ...args)).toEqual({ out: "", err: `Usage: sameboard ${usage}\n`, code: 1 });
      });
    });

    it("passes the SAMEBOARD_MODEL given to start on to the agent", async () => {
      expect(sw({ SAMEBOARD_MODEL: "haiku" }, "start").code).toBe(0);
      sw({}, "task", "create", "--type", "investigator", "x");
      await until(() => existsSync(record) && readFileSync(record, "utf8").includes('"end"'), "the agent to run");
      const args = (JSON.parse(readFileSync(record, "utf8").split("\n")[0]) as { args: string[] }).args;
      expect(args[args.indexOf("--model") + 1]).toBe("haiku");
      // It replaces the stored user model in that daemon, which the CLI says, whatever its own shell has.
      sw({}, "config", "set", "model", "opus");
      expect(sw({ SAMEBOARD_MODEL: "" }, "config", "get", "model").out).toBe("haiku (set by SAMEBOARD_MODEL for this daemon)\n");
      expect(sw({ SAMEBOARD_MODEL: "" }, "config", "list").out).toMatch(/^model +haiku +set by SAMEBOARD_MODEL for this daemon\n/);
      expect(sw({ SAMEBOARD_MODEL: "" }, "task", "show", "1").out).toContain("Model: haiku (set by SAMEBOARD_MODEL for this daemon)\n");
      expect(sw({}, "stop").out).toBe("Stopped.\n");
      expect(sw({ SAMEBOARD_MODEL: "haiku" }, "config", "get", "model").out).toBe("opus (user)\n");
    });

    it("runs a task on a model set since the daemon started, with no restart", async () => {
      expect(sw({ SAMEBOARD_MODEL: "" }, "start").code).toBe(0);
      sw({}, "project", "add", "demo");
      sw({}, "config", "set", "model", "sonnet");
      sw({}, "config", "set", "model", "opus", "--project", "demo");
      sw({}, "task", "create", "--type", "investigator", "--project", "demo", "x");
      await until(() => existsSync(record) && readFileSync(record, "utf8").includes('"end"'), "the agent to run");
      const args = (JSON.parse(readFileSync(record, "utf8").split("\n")[0]) as { args: string[] }).args;
      expect(args[args.indexOf("--model") + 1]).toBe("opus");
      expect(sw({}, "stop").out).toBe("Stopped.\n");
      expect(readFileSync(join(home, "daemon.log"), "utf8")).toContain(" on model opus\n");
    });
  });

  describe("tasks created by agents", () => {
    // demo#1 by the developer; its agent creates demo#2 and default#3; default#4 by the developer.
    function setUp(): void {
      process.env.SAMEBOARD_HOME = home;
      const db = openDatabase();
      addProject(db, "demo");
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      runIn(home, "task", "create", "--type", "investigator", "--project", "demo", "the caller");
      process.env.SAMEBOARD_HOME = home;
      const db2 = openDatabase();
      claimNextReadyTask(db2);
      createTaskForAgent(db2, 1, { type: "investigator", description: "write a.txt" });
      createTaskForAgent(db2, 1, { type: "investigator", description: "write b.txt", project: "default" });
      db2.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      runIn(home, "task", "create", "--type", "investigator", "--backlog", "mine");
    }

    it("marks them in sameboard tasks with their creator", () => {
      setUp();
      expect(run("task", "list")).toMatchObject({
        out:
          "demo#1     doing    [🕵️ investigator] the caller\n" +
          "demo#2     backlog  [🕵️ investigator] write a.txt  (from demo#1)\n" +
          "default#3  backlog  [🕵️ investigator] write b.txt  (from demo#1)\n" +
          "default#4  backlog  [🕵️ investigator] mine\n",
        code: 0,
      });
      expect(run("task", "list", "--project", "default").out).toBe(
        "default#3  backlog  [🕵️ investigator] write b.txt  (from demo#1)\ndefault#4  backlog  [🕵️ investigator] mine\n",
      );
    });

    it("says who created one in switch show, and nothing for the developer's", () => {
      setUp();
      expect(run("task", "show", "2").out).toMatch(
        new RegExp(`^Task demo#2 · backlog · created .*\nProject: demo\nType: 🕵️ investigator\nPriority: Medium\nCreated by: demo#1\nDirectory: ${home}\n`),
      );
      expect(run("task", "show", "1").out).not.toContain("Created by:");
    });

    it("marks a triage task as such in sameboard tasks and switch show", () => {
      setUp();
      process.env.SAMEBOARD_HOME = home;
      const db2 = openDatabase();
      fileTriageTask(db2, 1, "README has a typo", "investigator");
      db2.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      expect(run("task", "list", "--project", "demo").out).toBe(
        "demo#1  doing    [🕵️ investigator] the caller\n" +
          "demo#2  backlog  [🕵️ investigator] write a.txt  (from demo#1)\n" +
          "demo#5  backlog  [🕵️ investigator] README has a typo  (triage from demo#1)\n",
      );
      const shown = run("task", "show", "5").out;
      expect(shown).toMatch(/^Task demo#5 · backlog · created .*\nProject: demo\nType: 🕵️ investigator\nPriority: Medium\nTriage: filed by demo#1\n/);
      expect(shown).not.toContain("Created by:");
      expect(run("task", "show", "2").out).not.toContain("Triage:");
    });

    it("says how often a triage task was seen, and shows each sighting in its conversation", () => {
      setUp();
      process.env.SAMEBOARD_HOME = home;
      const db2 = openDatabase();
      fileTriageTask(db2, 1, "README has a typo", "investigator");
      addSighting(db2, 2, 5, "Seen in README.md line 3 on commit abc123.");
      db2.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
      expect(run("task", "list", "--project", "demo").out).toContain(
        "demo#5  backlog  [🕵️ investigator] README has a typo  (triage from demo#1, seen 2 times)\n",
      );
      const shown = run("task", "show", "5").out;
      expect(shown).toMatch(/\nTriage: filed by demo#1, seen 2 times\n/);
      expect(shown).toMatch(/\n\n─* ?Seen again by demo#2 \(\d{4}-\d\d-\d\d \d\d:\d\d\).*\nSeen in README\.md line 3 on commit abc123\.\n$/);
    });
  });

  describe("projects", () => {
    const ok = (out: string) => ({ out, err: "", code: 0 });
    const refused = (err: string) => ({ out: "", err, code: 1 });

    it("runs the reviewer's walk-through: create, list, move, archive, restore, rename, remove", () => {
      const dir = join(home, "w");
      mkdirSync(dir);
      const sw = (...args: string[]) => runIn(dir, ...args);
      expect(sw("project", "list")).toMatchObject(ok("default  0 open\n"));
      expect(sw("task", "create", "--type", "investigator", "--backlog", "No project given")).toMatchObject(
        ok(`Created task default#1 (backlog, investigator) in ${dir}\n`),
      );
      expect(sw("project", "add", "switch")).toMatchObject(ok("Added project switch.\n"));
      expect(sw("task", "create", "--type", "investigator", "--backlog", "--project", "switch", "In switch")).toMatchObject(
        ok(`Created task switch#2 (backlog, investigator) in ${dir}\n`),
      );
      expect(sw("task", "create", "--type", "investigator", "--project", "nope", "x")).toMatchObject(refused("There is no project named nope.\n"));
      expect(sw("task", "list")).toMatchObject(
        ok("default#1  backlog  [🕵️ investigator] No project given\nswitch#2   backlog  [🕵️ investigator] In switch\n"),
      );
      expect(sw("task", "list", "--project", "switch")).toMatchObject(ok("switch#2  backlog  [🕵️ investigator] In switch\n"));
      expect(sw("task", "move", "1", "switch")).toMatchObject(ok("Moved task 1 to switch (was default).\n"));
      expect(sw("task", "show", "1").out).toMatch(/^Task switch#1 · backlog · created .*\nProject: switch\n/);
      expect(sw("project", "archive", "switch")).toMatchObject(
        refused("Project switch has 2 open tasks; close them or move them to another project first.\n"),
      );
      expect(sw("project", "remove", "default")).toMatchObject(
        refused("default is the default project; it cannot be removed.\n"),
      );
      expect(sw("task", "close", "1", "--drop").code).toBe(0);
      expect(sw("task", "close", "2", "--drop").code).toBe(0);
      expect(sw("project", "remove", "switch")).toMatchObject(
        refused("Project switch has tasks, so it cannot be removed; archive it instead.\n"),
      );
      expect(sw("project", "archive", "switch")).toMatchObject(ok("Archived project switch.\n"));
      expect(sw("project", "list")).toMatchObject(ok("default  0 open\n"));
      expect(sw("project", "list", "--all")).toMatchObject(ok("default  0 open\nswitch   0 open  archived\n"));
      expect(sw("task", "create", "--type", "investigator", "--project", "switch", "x")).toMatchObject(
        refused("Project switch is archived; restore it first (sameboard project restore switch).\n"),
      );
      expect(sw("project", "restore", "switch")).toMatchObject(ok("Restored project switch.\n"));
      expect(sw("project", "rename", "default", "inbox")).toMatchObject(
        ok("Renamed project default to inbox.\n"),
      );
      expect(sw("task", "create", "--type", "investigator", "--backlog", "After the rename")).toMatchObject(
        ok(`Created task inbox#3 (backlog, investigator) in ${dir}\n`),
      );
      expect(sw("project", "add", "scratch").code).toBe(0);
      expect(sw("project", "remove", "scratch")).toMatchObject(ok("Removed project scratch.\n"));
      expect(sw("project", "list", "--all")).toMatchObject(ok("inbox   1 open\nswitch  0 open\n"));
    });

    it("refuses bad names, duplicates, unknown projects, and archiving the default", () => {
      expect(run("project", "add", "Bad")).toMatchObject(
        refused('"Bad" is not a valid project name: use 1 to 32 lowercase letters, digits and hyphens.\n'),
      );
      expect(run("project", "add", "default")).toMatchObject(refused("A project named default already exists.\n"));
      expect(run("project", "rename", "nope", "x")).toMatchObject(refused("There is no project named nope.\n"));
      expect(run("project", "archive", "default")).toMatchObject(
        refused("default is the default project; it cannot be archived.\n"),
      );
      expect(run("project", "restore", "default")).toMatchObject(refused("Project default is not archived.\n"));
      expect(run("task", "list", "--project", "nope")).toMatchObject(refused("There is no project named nope.\n"));
    });

    it("refuses moving into an archived project, an unknown task, or the task's own project", () => {
      run("task", "create", "--type", "investigator", "a");
      run("project", "add", "old");
      run("project", "archive", "old");
      expect(run("task", "move", "1", "old")).toMatchObject(
        refused("Project old is archived; restore it first (sameboard project restore old).\n"),
      );
      expect(run("task", "move", "99", "default")).toMatchObject(refused("Task 99 does not exist.\n"));
      expect(run("task", "move", "1", "default")).toMatchObject(refused("Task 1 is already in default.\n"));
      expect(run("task", "move", "1", "nope")).toMatchObject(refused("There is no project named nope.\n"));
    });

    it("moves a task while an agent works on it", () => {
      run("task", "create", "--type", "investigator", "a");
      run("project", "add", "switch");
      sql("UPDATE tasks SET state = 'doing', session_id = 's-1', permissions = 'confined'");
      expect(run("task", "move", "1", "switch")).toMatchObject(ok("Moved task 1 to switch (was default).\n"));
      expect(run("task", "list")).toMatchObject(ok("switch#1  doing  [🕵️ investigator] a\n"));
    });

    it("changes an open task's model, and clears it with --default-model", () => {
      run("task", "create", "--type", "investigator", "--backlog", "--model", "sonnet", "a");
      expect(run("task", "edit", "1", "--model", "opus")).toMatchObject(ok("Task 1 runs on model opus (was sonnet).\n"));
      expect(run("task", "show", "1").out).toContain("Model: opus\n");
      expect(run("task", "edit", "1", "--default-model")).toMatchObject(ok("Task 1 runs on the default model (was opus).\n"));
      expect(run("task", "show", "1").out).toContain("Model: default\n");
      expect(run("task", "edit", "1", "--model", "haiku")).toMatchObject(ok("Task 1 runs on model haiku (was the default).\n"));
    });

    it("changes the model of a task an agent works on, for its next run", () => {
      run("task", "create", "--type", "investigator", "a");
      sql("UPDATE tasks SET state = 'doing', session_id = 's-1', permissions = 'confined'");
      expect(run("task", "edit", "1", "--model", "opus")).toMatchObject(
        ok("Task 1 runs on model opus (was the default). The agent at work keeps its model; the new one applies from the next run.\n"),
      );
      expect(run("task", "list")).toMatchObject(ok("default#1  doing  [🕵️ investigator] a\n"));
    });

    it("refuses to edit a closed or unknown task, a blank model, and a malformed edit command", () => {
      run("task", "create", "--type", "investigator", "a");
      expect(run("task", "edit", "1", "--model", " ")).toMatchObject(
        refused("A model name is required: pass --model <name>, or --default-model.\n"),
      );
      expect(run("task", "edit", "99", "--model", "opus")).toMatchObject(refused("Task 99 does not exist.\n"));
      for (const args of [["1"], ["--model", "opus"], ["x", "--model", "opus"], ["1", "2", "--model", "opus"], ["1", "--model", "opus", "--default-model"]]) {
        expect(run("task", "edit", ...args), args.join(" ")).toMatchObject(
          refused('Usage: sameboard task edit <task-id> [--model <name> | --default-model] [--description "<text>" | --description-file <path>] [--depends-on <id>,<id> | --no-depends-on] [--type <name>] [--title "<title>" | --no-title] [--dir <path>] [--priority <level>]\n'),
        );
      }
      run("task", "close", "1");
      expect(run("task", "edit", "1", "--model", "opus")).toMatchObject(refused("Task 1 is already closed (done).\n"));
    });

    it("changes an open task's description, from the command line or a file, with its model or alone", () => {
      run("task", "create", "--type", "investigator", "--backlog", "old text");
      expect(run("task", "edit", "1", "--description", "  # New\n\nBetter. ")).toMatchObject(ok("Task 1's description changed.\n"));
      expect(run("task", "show", "1").out).toContain("# New\n\nBetter.");
      expect(run("task", "list")).toMatchObject(ok("default#1  backlog  [🕵️ investigator] New\n"));
      const path = join(home, "description.md");
      writeFileSync(path, "From a file\n");
      expect(run("task", "edit", "1", "--description-file", path, "--model", "opus")).toMatchObject(
        ok("Task 1 runs on model opus (was the default).\nTask 1's description changed.\n"),
      );
      expect(run("task", "show", "1").out).toContain("From a file");
      sql("UPDATE tasks SET state = 'doing', session_id = 's-1', permissions = 'confined'");
      expect(run("task", "edit", "1", "--description", "Later")).toMatchObject(
        ok("Task 1's description changed. Its agent has started and keeps the description it started with.\n"),
      );
    });

    it("refuses a blank description, an empty or missing file, and both description options", () => {
      run("task", "create", "--type", "investigator", "a");
      expect(run("task", "edit", "1", "--description", " ")).toMatchObject(
        refused('A task description is required: pass --description "<text>" or --description-file <path>.\n'),
      );
      const empty = join(home, "empty.md");
      writeFileSync(empty, " \n");
      expect(run("task", "edit", "1", "--description-file", empty)).toMatchObject(refused(`The description is empty: ${empty} has no text.\n`));
      expect(run("task", "edit", "1", "--description-file", join(home, "nope.md"))).toMatchObject(
        refused(`Cannot read ${join(home, "nope.md")}: ENOENT\n`),
      );
      expect(run("task", "edit", "1", "--description", "x", "--description-file", empty)).toMatchObject(
        refused('Usage: sameboard task edit <task-id> [--model <name> | --default-model] [--description "<text>" | --description-file <path>] [--depends-on <id>,<id> | --no-depends-on] [--type <name>] [--title "<title>" | --no-title] [--dir <path>] [--priority <level>]\n'),
      );
      expect(run("task", "show", "1").out).toContain("a");
      run("task", "close", "1");
      expect(run("task", "edit", "1", "--description", "b")).toMatchObject(refused("Task 1 is already closed (done).\n"));
    });

    it("prints usage for a malformed project or move command", () => {
      for (const args of [["project"], ["project", "nope"], ["project", "add"], ["project", "rename", "a"], ["project", "list", "x"]]) {
        expect(run(...args)).toMatchObject({ out: "", err: expect.stringMatching(/^Usage:\n  sameboard project add <name>\n/), code: 1 });
      }
      for (const args of [["task", "move"], ["task", "move", "1"], ["task", "move", "x", "default"], ["task", "move", "1", "a", "b"]]) {
        expect(run(...args)).toMatchObject(refused("Usage: sameboard task move <task-id> <project>\n"));
      }
    });
  });

  describe("docs", () => {
    const ok = (out: string) => ({ out, err: "", code: 0 });
    const refused = (err: string) => ({ out: "", err, code: 1 });
    const pinTimes = () => sql("UPDATE docs SET created_at = '2026-11-25T14:02:00.000Z', updated_at = '2026-11-25T14:02:00.000Z'");
    const minute = new Date("2026-11-25T14:02:00.000Z");
    const p = (n: number) => String(n).padStart(2, "0");
    const local = `${minute.getFullYear()}-${p(minute.getMonth() + 1)}-${p(minute.getDate())} ${p(minute.getHours())}:${p(minute.getMinutes())}`;

    it("adds, lists, shows, edits and removes docs; show lists a task's docs", () => {
      const dir = join(home, "w");
      mkdirSync(dir);
      const sw = (...args: string[]) => runIn(dir, ...args);
      const swIn = (input: string, ...args: string[]) => runWithInput(dir, input, ...args);
      sw("project", "add", "demo");
      expect(swIn("# Goal\n\nEnd with END.\n", "doc", "add", "--project", "demo", "--title", "House rules", "--file", "-")).toMatchObject(
        ok("Added doc 1 to demo.\n"),
      );
      sw("task", "create", "--type", "investigator", "--backlog", "--project", "demo", "Colours");
      writeFileSync(join(dir, "plan.md"), "Step one.\n");
      expect(sw("doc", "add", "--task", "1", "--title", "Plan", "--file", "plan.md")).toMatchObject(ok("Added doc 2 to demo#1.\n"));
      expect(swIn("i", "doc", "add", "--title", "Inbox", "--file", "-")).toMatchObject(ok("Added doc 3 to default.\n"));
      pinTimes();
      expect(sw("doc", "list", "--project", "demo")).toMatchObject(
        ok(`1  House rules  demo    ${local}\n2  Plan         demo#1  ${local}\n`),
      );
      expect(sw("doc", "list", "--task", "1")).toMatchObject(ok(`2  Plan  demo#1  ${local}\n`));
      expect(sw("doc", "list").out.split("\n")).toHaveLength(4);
      expect(sw("doc", "show", "1")).toMatchObject(
        ok(`House rules\nDoc 1 · project doc of demo · last written by developer, ${local}\n\n# Goal\n\nEnd with END.\n`),
      );
      expect(sw("doc", "show", "2").out).toMatch(/^Plan\nDoc 2 · task doc of demo#1 · /);
      expect(sw("task", "show", "1").out).toContain("Docs:\n  2  Plan\n");
      expect(sw("doc", "edit", "2", "--title", "Plan v2")).toMatchObject(ok("Edited doc 2.\n"));
      expect(swIn("Step two.", "doc", "edit", "2", "--file", "-")).toMatchObject(ok("Edited doc 2.\n"));
      expect(sw("doc", "show", "2").out).toMatch(/^Plan v2\n[^\n]*\n\nStep two\.\n$/);
      expect(sw("doc", "remove", "3")).toMatchObject(ok("Removed doc 3 (Inbox).\n"));
      expect(sw("doc", "show", "3")).toMatchObject(refused("Doc 3 does not exist.\n"));
      expect(sw("task", "show", "1").out).toContain("Docs:\n  2  Plan v2\n");
    });

    it("puts project docs in folders, lists them grouped, moves a doc and takes it out", () => {
      const dir = join(home, "w");
      mkdirSync(dir);
      const sw = (...args: string[]) => runIn(dir, ...args);
      writeFileSync(join(dir, "t.md"), "# Test\n");
      sw("project", "add", "demo");
      expect(sw("doc", "add", "--project", "demo", "--folder", "adr", "--title", "0001 Stack", "--file", "t.md")).toMatchObject(
        ok("Added doc 1 to demo.\n"),
      );
      sw("doc", "add", "--project", "demo", "--folder", "roadmap", "--title", "Stages", "--file", "t.md");
      sw("doc", "add", "--project", "demo", "--title", "No folder", "--file", "t.md");
      pinTimes();
      expect(sw("doc", "list", "--project", "demo")).toMatchObject(
        ok(`3  No folder       demo  ${local}\n1  adr/0001 Stack  demo  ${local}\n2  roadmap/Stages  demo  ${local}\n`),
      );
      expect(sw("doc", "list", "--project", "demo", "--folder", "adr")).toMatchObject(ok(`1  adr/0001 Stack  demo  ${local}\n`));
      expect(sw("doc", "list", "--folder", "none")).toMatchObject(ok("No docs.\n"));
      expect(sw("doc", "show", "1").out).toMatch(/^adr\/0001 Stack\nDoc 1 · project doc of demo, folder adr · /);
      expect(sw("doc", "edit", "2", "--folder", "adr")).toMatchObject(ok("Edited doc 2.\n"));
      expect(sw("doc", "list", "--folder", "adr").out).toContain("adr/Stages");
      expect(sw("doc", "edit", "2", "--no-folder")).toMatchObject(ok("Edited doc 2.\n"));
      expect(sw("doc", "show", "2").out).toMatch(/^Stages\nDoc 2 · project doc of demo · /);
    });

    it("refuses a folder on a task doc, a bad folder name, and --folder with --no-folder", () => {
      const dir = join(home, "w");
      mkdirSync(dir);
      const sw = (...args: string[]) => runIn(dir, ...args);
      writeFileSync(join(dir, "t.md"), "x\n");
      sw("task", "create", "--type", "investigator", "--backlog", "Colours");
      const taskDoc = "A task doc has no folder; folders are for a project's own docs. Give --folder with --project, or no --task.\n";
      expect(sw("doc", "add", "--task", "1", "--folder", "adr", "--title", "P", "--file", "t.md")).toMatchObject(refused(taskDoc));
      expect(sw("doc", "list", "--task", "1", "--folder", "adr")).toMatchObject(refused(taskDoc));
      expect(sw("doc", "add", "--folder", "ADR", "--title", "P", "--file", "t.md")).toMatchObject(
        refused(`"ADR" is not a folder name: use 1 to 32 lower case letters, digits and dashes.\n`),
      );
      sw("doc", "add", "--task", "1", "--title", "Plan", "--file", "t.md");
      expect(sw("doc", "edit", "1", "--folder", "adr")).toMatchObject(
        refused("A task doc has no folder; folders are for a project's own docs.\n"),
      );
      expect(sw("doc", "edit", "1", "--folder", "adr", "--no-folder")).toMatchObject(refused("Give either --folder or --no-folder, not both.\n"));
      expect(sw("doc", "show", "1", "--folder", "adr").code).toBe(1);
      expect(sw("doc", "add", "--no-folder", "--title", "P", "--file", "t.md").code).toBe(1);
    });

    it("reads --file - to the end when standard input is non-blocking and the writer is slow", async () => {
      // Touching process.stdin on a pipe sets fd 0 non-blocking, as importing the
      // static-file server does; a synchronous read then fails with EAGAIN.
      const child = spawn(
        process.execPath,
        ["--import", "data:text/javascript,process.stdin", CLI, "doc", "add", "--title", "Big", "--file", "-"],
        { env: { ...process.env, SAMEBOARD_HOME: home } },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
      const half = "x".repeat(90_000) + "\n";
      child.stdin.write(half);
      await new Promise((resolve) => setTimeout(resolve, 300));
      child.stdin.end(half);
      expect({ code: await exited, out, err }).toEqual({ code: 0, out: "Added doc 1 to default.\n", err: "" });
      expect(run("doc", "show", "1").out).toContain(half + half);
    });

    it("leaves Docs out of show for a task with none, and says so when there are no docs", () => {
      run("task", "create", "--type", "investigator", "a");
      expect(run("task", "show", "1").out).not.toContain("Docs:");
      expect(run("doc", "list")).toMatchObject(ok("No docs.\n"));
    });

    it("refuses a taken title, bad input, unknown places, and an archived project", () => {
      const add = (input: string, ...args: string[]) => runWithInput(process.cwd(), input, "doc", "add", ...args, "--file", "-");
      run("task", "create", "--type", "investigator", "a");
      add("x", "--title", "Plan", "--task", "1");
      expect(add("y", "--title", "Plan", "--task", "1")).toMatchObject(refused('Task 1 already has a doc titled "Plan" (doc 1).\n'));
      expect(add("y", "--title", " ")).toMatchObject(refused("A doc title is required.\n"));
      expect(add("y", "--title", "a\nb")).toMatchObject(refused("A doc title is one line; it cannot contain a line break.\n"));
      expect(add("  \n", "--title", "T")).toMatchObject(refused("The doc is empty: standard input has no text.\n"));
      expect(add("x".repeat(200_001), "--title", "T").err).toBe(
        "The doc is 200001 characters long; a doc is at most 200000 characters. Shorten it or split it into several docs.\n",
      );
      expect(add("y", "--title", "T", "--task", "9")).toMatchObject(refused("Task 9 does not exist.\n"));
      expect(add("y", "--title", "T", "--task", "x")).toMatchObject(refused('"x" is not a task number.\n'));
      expect(add("y", "--title", "T", "--project", "nope")).toMatchObject(refused("There is no project named nope.\n"));
      expect(add("y", "--title", "T", "--project", "default", "--task", "1")).toMatchObject(
        refused("Give either --project or --task, not both.\n"),
      );
      run("project", "add", "old");
      run("project", "archive", "old");
      expect(add("y", "--title", "T", "--project", "old")).toMatchObject(
        refused("Project old is archived; restore it first (sameboard project restore old).\n"),
      );
      expect(run("doc", "add", "--file", "/nope/x", "--title", "T")).toMatchObject(refused("Cannot read /nope/x: ENOENT\n"));
      expect(run("doc", "add", "--title", "T")).toMatchObject(
        refused('A doc needs a title and a text: sameboard doc add --title "<title>" --file <path>\n'),
      );
      expect(run("doc", "edit", "1")).toMatchObject(refused("Nothing to change: give --title, --file, --folder, --no-folder, --task or --no-task.\n"));
      expect(run("doc", "edit", "9", "--title", "X")).toMatchObject(refused("Doc 9 does not exist.\n"));
      expect(run("doc", "remove", "9")).toMatchObject(refused("Doc 9 does not exist.\n"));
      expect(run("doc", "list", "--task", "9")).toMatchObject(refused("Task 9 does not exist.\n"));
    });

    it("prints usage for a malformed doc command", () => {
      for (const args of [["doc"], ["doc", "nope"], ["doc", "show"], ["doc", "show", "x"], ["doc", "remove", "1", "2"], ["doc", "list", "1"], ["doc", "show", "1", "--title", "x"], ["doc", "remove", "1", "--project", "p"]]) {
        expect(run(...args)).toMatchObject({ out: "", err: expect.stringMatching(/^Usage:\n  sameboard doc add /), code: 1 });
      }
    });

    it("moves a doc onto a task with doc edit --task and back with --no-task; refuses another project's task (task 374)", () => {
      const swIn = (input: string, ...args: string[]) => runWithInput(process.cwd(), input, ...args);
      run("project", "add", "demo");
      run("project", "add", "other");
      run("task", "create", "--type", "investigator", "--project", "demo", "--title", "T", "t");
      run("task", "create", "--type", "investigator", "--project", "demo", "u");
      run("task", "create", "--type", "investigator", "--project", "other", "v");
      swIn("n", "doc", "add", "--project", "demo", "--folder", "notes", "--title", "Notes", "--file", "-");
      expect(run("doc", "edit", "1", "--task", "1")).toMatchObject(ok("Moved doc 1 to task demo#1.\n"));
      expect(run("doc", "list", "--task", "1").out).toMatch(/^1  Notes  demo#1  /);
      expect(run("doc", "edit", "1", "--task", "2")).toMatchObject(ok("Moved doc 1 to task demo#2.\n"));
      expect(run("doc", "edit", "1", "--no-task")).toMatchObject(ok("Moved doc 1 to project demo.\n"));
      expect(run("doc", "list", "--project", "demo").out).toMatch(/^1  Notes  demo  /);
      expect(run("doc", "edit", "1", "--no-task")).toMatchObject(ok("Edited doc 1.\n"));
      expect(run("doc", "edit", "1", "--task", "3")).toMatchObject(
        refused("Task 3 is in project other; doc 1 is in project demo. A doc moves only within its project.\n"),
      );
      expect(run("doc", "edit", "1", "--task", "9")).toMatchObject(refused("Task 9 does not exist.\n"));
      expect(run("doc", "edit", "1", "--task", "1", "--no-task")).toMatchObject(refused("Give either --task or --no-task, not both.\n"));
      expect(run("doc", "edit", "1", "--task", "x")).toMatchObject(refused(`"x" is not a task number.\n`));
      swIn("other", "doc", "add", "--task", "1", "--title", "Notes", "--file", "-");
      expect(run("doc", "edit", "1", "--task", "1")).toMatchObject(refused(`Task 1 already has a doc titled "Notes" (doc 2).\n`));
      // The doc an investigator hands back stays on its open task (criterion 5), and moves once it is closed.
      swIn("f", "doc", "add", "--task", "1", "--title", "Findings", "--file", "-");
      expect(run("doc", "edit", "3", "--no-task")).toMatchObject(
        refused(`Doc 3, "Findings", is what task 1 hands back; it stays on the task until the task is closed (Done or Dropped).\n`),
      );
      run("task", "close", "1");
      expect(run("doc", "edit", "3", "--no-task")).toMatchObject(ok("Moved doc 3 to project demo.\n"));
    });

    it("moves a task's docs with it and refuses removing a project that has docs", () => {
      const swIn = (input: string, ...args: string[]) => runWithInput(process.cwd(), input, ...args);
      run("project", "add", "demo");
      run("project", "add", "other");
      swIn("r", "doc", "add", "--project", "demo", "--title", "House rules", "--file", "-");
      run("task", "create", "--type", "investigator", "--project", "demo", "a");
      swIn("p", "doc", "add", "--task", "1", "--title", "Plan", "--file", "-");
      run("task", "move", "1", "other");
      expect(run("doc", "list", "--project", "other").out).toMatch(/^2  Plan  other#1  /);
      expect(run("doc", "list", "--project", "demo").out).toMatch(/^1  House rules  demo  \S+ \S+\n$/);
      expect(run("project", "remove", "demo")).toMatchObject(
        refused("Project demo has docs, so it cannot be removed; remove them (sameboard doc remove) or archive it instead.\n"),
      );
      run("doc", "remove", "1");
      expect(run("project", "remove", "demo")).toMatchObject(ok("Removed project demo.\n"));
    });
  });
});

// ADR 0007, for the terminal: --depends-on, --no-depends-on, and what list and show say.
describe("dependencies", () => {
  const create = (...args: string[]) => runIn(home, "task", "create", "--type", "investigator", ...args);
  function core<T>(use: (db: ReturnType<typeof openDatabase>) => T): T {
    process.env.SAMEBOARD_HOME = home;
    const db = openDatabase();
    try {
      return use(db);
    } finally {
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
    }
  }
  const dependencies = () =>
    core((db) => db.prepare("SELECT task_id, depends_on FROM task_dependencies ORDER BY 1, 2").all());

  it("creates a task that depends on others and says on what, with each task's state", () => {
    create("--backlog", "one");
    create("two");
    const made = create("--depends-on", "1,2", "three");
    expect(made).toMatchObject({ code: 0, err: "" });
    expect(made.out).toBe(`Created task default#3 (ready, investigator) in ${home}\nDepends on: default#1 (backlog), default#2 (ready)\n`);
    expect(dependencies()).toEqual([
      { task_id: 3, depends_on: 1 },
      { task_id: 3, depends_on: 2 },
    ]);
    // Without the option, nothing more is said.
    expect(create("four").out).toBe(`Created task default#4 (ready, investigator) in ${home}\n`);
  });

  it("ends a held task's line with the tasks not yet Done, and no other line", () => {
    create("--backlog", "one");
    create("--backlog", "two");
    create("--depends-on", "1,2", "three");
    create("--backlog", "--depends-on", "1", "in the backlog");
    expect(run("task", "list").out).toBe(
      "default#1  backlog  [🕵️ investigator] one\n" +
        "default#2  backlog  [🕵️ investigator] two\n" +
        "default#3  ready    [🕵️ investigator] three  (depends on default#1, default#2)\n" +
        "default#4  backlog  [🕵️ investigator] in the backlog\n",
    );
    run("task", "close", "1");
    expect(run("task", "list").out).toContain("default#3  ready    [🕵️ investigator] three  (depends on default#2)\n");
    run("task", "close", "2");
    expect(run("task", "list").out).toBe("default#3  ready    [🕵️ investigator] three\ndefault#4  backlog  [🕵️ investigator] in the backlog\n");
  });

  it("says a Ready task waits for the hold on a limit, and a task held by a dependency only that (task 277)", () => {
    create("one");
    create("--backlog", "two");
    create("--depends-on", "2", "three");
    sql(`INSERT INTO holds (limit_key, since, until) VALUES ('five_hour', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 hours'))`);
    expect(run("task", "show", "1").out.split("\n")).toContainEqual(expect.stringMatching(/^Held: 5-hour limit reached, resumes after .+\.$/));
    expect(run("task", "show", "2").out).not.toContain("Held");
    const three = run("task", "show", "3").out;
    expect(three).toContain("Held: waiting for default#2 to be Done.");
    expect(three).not.toContain("limit reached");
    run("usage", "--lift");
    expect(run("task", "show", "1").out).not.toContain("Held");
  });

  it("says a threshold's hold on a Ready task never started only, and the limit's when one is reached (task 278)", () => {
    create("fresh");
    create("begun");
    sql(`UPDATE tasks SET session_id = 's' WHERE id = 2`);
    sql(`INSERT INTO claude_usage (key, used, resets_at, status, seen_at) VALUES ('five_hour', 0.6, strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 hours'), 'allowed', strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
    sql(`INSERT INTO holds (kind, limit_key, since, until) VALUES ('threshold', 'five_hour', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 hours'))`);
    expect(run("task", "show", "1").out.split("\n")).toContainEqual(expect.stringMatching(/^Held: 5-hour at 60%, starts after .+\.$/));
    expect(run("task", "show", "2").out).not.toContain("Held");
    sql(`INSERT INTO holds (limit_key, since, until) VALUES ('five_hour', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 hours'))`);
    expect(run("task", "show", "1").out).toContain("Held: 5-hour limit reached");
    expect(run("task", "show", "1").out).not.toContain("at 60%");
    expect(run("task", "show", "2").out).toContain("Held: 5-hour limit reached");
  });

  it("shows what a task depends on and what needs it, each with its state", () => {
    addProjectNamed("demo");
    create("--backlog", "--project", "demo", "one");
    create("--depends-on", "1", "two");
    const held = run("task", "show", "2").out.split("\n");
    expect(held.slice(1, 6)).toEqual([
      "Project: default",
      "Type: 🕵️ investigator",
      "Priority: Medium",
      "Depends on: demo#1 (backlog)",
      "Held: waiting for demo#1 to be Done.",
    ]);
    const needed = run("task", "show", "1").out;
    expect(needed).toContain("\nNeeded by: default#2 (ready)\n");
    expect(needed).not.toContain("Depends on");
    // Met: the dependency stays listed, and nothing holds the task.
    run("task", "close", "1");
    const met = run("task", "show", "2").out;
    expect(met).toContain("\nDepends on: demo#1 (done)\n");
    expect(met).not.toContain("Held");
    // A task with neither says neither.
    create("three");
    expect(run("task", "show", "3").out).not.toMatch(/Depends on|Needed by|Held/);
  });

  it("calls out a dropped dependency in words, with the two ways out", () => {
    create("--backlog", "one");
    create("--depends-on", "1", "two");
    create("--backlog", "--depends-on", "1", "three");
    run("task", "close", "1", "--drop");
    const held = run("task", "show", "2").out;
    expect(held).toContain("\nDepends on: default#1 (dropped)\n");
    expect(held).toContain(
      "\nHeld by a dropped task: default#1 was dropped, so this task will not start. " +
        "Remove the dependency (sameboard task edit 2 --no-depends-on) or drop this task (sameboard task close 2 --drop).\n",
    );
    expect(held).not.toContain("Held: waiting");
    expect(run("task", "show", "3").out).toContain(
      "\nDepends on a dropped task: default#1 was dropped, so this task will not start when made Ready. ",
    );
    expect(run("task", "list").out).toContain("default#2  ready    [🕵️ investigator] two  (depends on default#1)\n");
    // Freed: the line goes with the dependency.
    expect(run("task", "edit", "2", "--no-depends-on")).toMatchObject({ code: 0, out: "Task 2 depends on nothing now.\n" });
    expect(run("task", "show", "2").out).not.toMatch(/Depends on|Held/);
    expect(run("task", "list").out).toContain("default#2  ready    [🕵️ investigator] two\n");
    expect(dependencies()).toEqual([{ task_id: 3, depends_on: 1 }]);
  });

  it("replaces the list with edit --depends-on and clears it with --no-depends-on, on a started task too", () => {
    create("--backlog", "one");
    create("--backlog", "two");
    create("--depends-on", "1", "three");
    expect(run("task", "edit", "3", "--depends-on", "2")).toMatchObject({
      code: 0,
      out: "Task 3 depends on default#2 (backlog). It is held until default#2 is Done.\n",
    });
    expect(dependencies()).toEqual([{ task_id: 3, depends_on: 2 }]);
    // Together with another change, in one command.
    const both = run("task", "edit", "3", "--depends-on", "1, 2", "--model", "opus");
    expect(both.out).toBe(
      "Task 3 runs on model opus (was the default).\n" +
        "Task 3 depends on default#1 (backlog), default#2 (backlog). It is held until default#1, default#2 are Done.\n",
    );
    expect(run("task", "edit", "3", "--no-depends-on").out).toBe("Task 3 depends on nothing now.\n");
    expect(dependencies()).toEqual([]);
    // A started task takes dependencies and is not held by them.
    core((db) => claimNextReadyTask(db));
    expect(run("task", "edit", "3", "--depends-on", "1").out).toBe(
      "Task 3 depends on default#1 (backlog). It has already started, so it is not held.\n",
    );
    expect(run("task", "show", "3").out).not.toContain("Held");
    // A Backlog task is not held either, and is not said to have started.
    expect(run("task", "edit", "2", "--depends-on", "1").out).toBe("Task 2 depends on default#1 (backlog).\n");
  });

  it.each([
    ["a task that does not exist", ["--depends-on", "1,9"], "Task 9 does not exist.\n"],
    ["the task itself", ["--depends-on", "2"], "Task 2 cannot depend on itself.\n"],
    [
      "a circle, named",
      ["--depends-on", "3"],
      "That would close a circle: default#2 depends on default#3, which depends on default#2. Nothing was changed.\n",
    ],
    ["something that is not a list of numbers", ["--depends-on", "1,two"], "--depends-on takes task numbers separated by commas, as in 25,30.\n"],
    ["an empty list", ["--depends-on", ""], "--depends-on takes task numbers separated by commas, as in 25,30.\n"],
  ])("refuses to make a task depend on %s, changing nothing", (_, options, message) => {
    create("--backlog", "one");
    create("--backlog", "--depends-on", "1", "two");
    create("--backlog", "--depends-on", "2", "three");
    const before = dependencies();
    expect(run("task", "edit", "2", ...options, "--model", "opus")).toEqual({ code: 1, out: "", err: message });
    expect(dependencies()).toEqual(before);
    expect(core((db) => listTasks(db)[1]!.model)).toBeNull();
  });

  it("refuses both options at once, a closed task, and a task that does not exist", () => {
    create("--backlog", "one");
    create("--backlog", "two");
    const both = run("task", "edit", "2", "--depends-on", "1", "--no-depends-on");
    expect(both).toMatchObject({ code: 1, out: "" });
    expect(both.err).toContain("[--depends-on <id>,<id> | --no-depends-on]");
    run("task", "close", "2");
    expect(run("task", "edit", "2", "--depends-on", "1")).toEqual({ code: 1, out: "", err: "Task 2 is already closed (done).\n" });
    expect(run("task", "edit", "7", "--no-depends-on")).toEqual({ code: 1, out: "", err: "Task 7 does not exist.\n" });
    expect(dependencies()).toEqual([]);
  });

  it("creates nothing when a dependency does not exist or is not a number", () => {
    create("--backlog", "one");
    expect(create("--depends-on", "1,5", "two")).toEqual({ code: 1, out: "", err: "Task 5 does not exist.\n" });
    expect(create("--depends-on", "one", "two")).toMatchObject({ code: 1, out: "" });
    expect(core((db) => listTasks(db, { all: true }))).toHaveLength(1);
  });

  it("accepts a Done task, already met, and a Dropped one, which holds", () => {
    create("--backlog", "done");
    create("--backlog", "dropped");
    run("task", "close", "1");
    run("task", "close", "2", "--drop");
    expect(create("--depends-on", "1", "met").out).toContain("Depends on: default#1 (done)\n");
    expect(create("--depends-on", "2", "stuck").out).toContain("Depends on: default#2 (dropped)\n");
    expect(run("task", "list").out).toBe("default#3  ready  [🕵️ investigator] met\ndefault#4  ready  [🕵️ investigator] stuck  (depends on default#2)\n");
  });

  it("keeps dependencies when a task moves to another project", () => {
    addProjectNamed("demo");
    create("--backlog", "one");
    create("--depends-on", "1", "two");
    run("task", "move", "1", "demo");
    expect(run("task", "list").out).toContain("default#2  ready    [🕵️ investigator] two  (depends on demo#1)\n");
    expect(run("task", "show", "1").out).toContain("\nNeeded by: default#2 (ready)\n");
  });

  it("names the options in the help", () => {
    const help = run("--help").out;
    expect(help).toContain("[--depends-on <id>,<id>]");
    expect(help).toContain("[--depends-on <id>,<id> | --no-depends-on]");
    expect(help).toMatch(/held \(not started\) until each of\s+them is Done/);
    expect(run("task").err).toContain("[--depends-on <id>,<id> | --no-depends-on]");
  });

  function addProjectNamed(name: string): void {
    core((db) => addProject(db, name));
  }
});

describe("task watch", () => {
  const init = (n: number) => JSON.stringify({ type: "system", subtype: "init", model: `model-${n}` });
  const say = (text: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const ended = JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 2000 });
  const noise = JSON.stringify({ type: "rate_limit_event" });

  function makeTask(state?: "doing") {
    process.env.SAMEBOARD_HOME = home;
    const db = openDatabase();
    const task = createTask(db, "watch me", home, "investigator");
    if (state === "doing") claimNextReadyTask(db);
    db.close();
    process.env.SAMEBOARD_HOME = RUN_HOME;
    mkdirSync(join(home, "logs"), { recursive: true });
    return task.id;
  }
  const logOf = (id: number) => join(home, "logs", `task-${id}.log`);

  it("prints the last run, readable, and exits saying the state", () => {
    const id = makeTask();
    writeFileSync(
      logOf(id),
      [init(1), say("old story"), ended, init(2), noise, "garbage", say("new story"), ended].join("\n") + "\n",
    );
    const r = run("task", "watch", String(id));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Run started on model-2");
    expect(r.out).toContain("new story");
    expect(r.out).not.toContain("old story");
    expect(r.out).not.toContain("rate_limit");
    expect(r.out).not.toContain("\u001b[");
    expect(r.out).toContain(`Task ${id} is ready.`);
  });

  it("--all starts from the first run", () => {
    const id = makeTask();
    writeFileSync(logOf(id), [init(1), say("old story"), ended, init(2), say("new story"), ended].join("\n") + "\n");
    const r = run("task", "watch", String(id), "--all");
    expect(r.out).toContain("old story");
    expect(r.out).toContain("new story");
  });

  it("says so when there is no log, and refuses an unknown task", () => {
    const id = makeTask();
    const r = run("task", "watch", String(id));
    expect(r.code).toBe(0);
    expect(r.out).toContain("no log yet");
    const bad = run("task", "watch", "99");
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("does not exist");
    expect(run("task", "watch").code).toBe(1);
  });

  it("--follow waits for a log and prints what is appended", async () => {
    const id = makeTask();
    const child = spawn(process.execPath, [CLI, "task", "watch", String(id), "--follow"], {
      env: { ...process.env, SAMEBOARD_HOME: home },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const until = async (text: string) => {
      for (let i = 0; i < 100 && !out.includes(text); i++) await new Promise((r) => setTimeout(r, 100));
      expect(out).toContain(text);
    };
    await until("no log yet");
    writeFileSync(logOf(id), init(1) + "\n" + say("first words") + "\n");
    await until("first words");
    appendFileSync(logOf(id), say("later words") + "\n");
    await until("later words");
    child.kill();
  });

  it("a doing task is followed until it stops working", async () => {
    const id = makeTask("doing");
    writeFileSync(logOf(id), init(1) + "\n" + say("working") + "\n");
    const child = spawn(process.execPath, [CLI, "task", "watch", String(id)], {
      env: { ...process.env, SAMEBOARD_HOME: home },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    await new Promise((r) => setTimeout(r, 800));
    expect(out).toContain("working");
    appendFileSync(logOf(id), say("last words") + "\n" + ended + "\n");
    process.env.SAMEBOARD_HOME = home;
    const db = openDatabase();
    failTask(db, id, "boom");
    db.close();
    process.env.SAMEBOARD_HOME = RUN_HOME;
    expect(await exited).toBe(0);
    expect(out).toContain("last words");
    expect(out).toContain(`Task ${id} is failed.`);
  });

  it("prints the fake agent's activity: its run start, text, tool calls, failed result and its answer to a message", () => {
    const id = makeTask();
    const userLine = (text: string, uuid: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, uuid });
    // Both lines wait in its input: the prompt is taken at once, the message when its first action ends.
    const agent = spawnSync(process.execPath, [join(import.meta.dirname, "fixtures", "fake-agent.mjs")], {
      env: { ...process.env, FAKE_AGENT_ACTIVITY: "1", FAKE_AGENT_RECORD: "" },
      input: userLine("Look around.", "u1") + "\n" + userLine("Mind the tests.", "u2") + "\n",
      encoding: "utf8",
    });
    writeFileSync(logOf(id), agent.stdout);
    const r = run("task", "watch", String(id));
    expect(r.out.split("\n").slice(0, 12)).toEqual([
      "▶ Run started on fake-model",
      "Looking at the files.",
      "  → Bash ls -la",
      "Got your message: Mind the tests.",
      "Reading the notes.",
      "  → Read notes/missing.md",
      "  ✗ Failed: Read notes/missing.md",
      "      <tool_use_error>File does not exist.</tool_use_error>",
      "Writing it down.",
      "  → note halfway",
      "■ Run ended",
      `Task ${id} is ready.`,
    ]);
  });
});

describe("usage", () => {
  const t = (minutes: number) => `strftime('%Y-%m-%dT%H:%M:%fZ','now','${minutes} minutes')`;

  it("says that no agent has reported the usage yet, on a store with none", () => {
    expect(run("usage")).toEqual({
      code: 0,
      err: "",
      out: "No agent has reported your Claude usage yet.\nsameboard reads it from its agents' output: it shows once one has run.\n",
    });
  });

  it("prints each limit's share used, when it resets and when it was last seen, with no daemon running", () => {
    sql(
      `INSERT INTO claude_usage (key, used, resets_at, status, seen_at) VALUES
         ('five_hour', 0.36, ${t(125)}, 'allowed', ${t(-3)}),
         ('seven_day', 0.084, ${t(-10)}, 'allowed', ${t(-2 * 1440 - 60)})`,
    );
    const r = run("usage");
    expect(r).toMatchObject({ code: 0, err: "" });
    const lines = r.out.split("\n");
    expect(lines[0]).toBe("Your Claude usage, as your agents last reported it:");
    expect(lines[2]).toMatch(/^Limit {9}Used {10}Resets {17}Last seen$/);
    // The run takes time of its own, so the times may read a few minutes or seconds more.
    expect(lines[3]).toMatch(/^5-hour\s+36%\s+in 2 h [3-5] min(?: \d+ s)?\s+3 min(?: \d+ s)? ago$/);
    expect(lines[4]).toMatch(/^Weekly {8}0% {12}reset since last seen {2}2 d 1 h ago$/);
    expect(lines[5]).toBe("Fable weekly  not seen yet");
    expect(lines[7]).toBe("sameboard reads these from its agents' output: they move only while an agent works.");
  });

  it("says the hold on a limit above the limits, and in sameboard status, and --lift ends it (task 277)", () => {
    sql(`INSERT INTO holds (limit_key, since, until) VALUES ('five_hour', ${t(-5)}, ${t(90)})`);
    const held = /^Held: 5-hour limit reached, resumes after (\d\d:\d\d|\w{3} \d+ \w{3} \d\d:\d\d) \(since (\d\d:\d\d|\w{3} \d+ \w{3} \d\d:\d\d)\): no task starts until then\. To lift it: sameboard usage --lift$/;
    const usage = run("usage");
    expect(usage).toMatchObject({ code: 0, err: "" });
    expect(usage.out.split("\n")[0]).toMatch(held);
    expect(usage.out.split("\n")[2]).toBe("No agent has reported your Claude usage yet.");
    expect(run("status").out.split("\n").filter((l) => l.startsWith("Held: "))).toEqual([expect.stringMatching(held)]);
    expect(run("usage", "--lift")).toEqual({ code: 0, err: "", out: "Lifted the hold on the 5-hour limit: tasks start again at the daemon's next poll.\n" });
    expect(run("usage").out).not.toContain("Held");
    expect(run("status").out).not.toContain("Held");
    expect(run("usage", "--lift")).toEqual({ code: 0, err: "", out: "No hold to lift.\n" });
  });

  it("says a threshold's hold above the limits and in sameboard status, and --lift ends it (task 278)", () => {
    sql(`INSERT INTO claude_usage (key, used, resets_at, status, seen_at) VALUES ('five_hour', 0.92, ${t(90)}, 'allowed', ${t(-1)})`);
    sql(`INSERT INTO holds (kind, limit_key, since, until) VALUES ('threshold', 'five_hour', ${t(-5)}, ${t(90)})`);
    const held = /^Held: 5-hour at 92%, starts after (\d\d:\d\d|\w{3} \d+ \w{3} \d\d:\d\d) \(since (\d\d:\d\d|\w{3} \d+ \w{3} \d\d:\d\d)\): no new task starts until then; answers and retries go on\. To lift it: sameboard usage --lift$/;
    expect(run("usage").out.split("\n")[0]).toMatch(held);
    expect(run("status").out.split("\n").filter((l) => l.startsWith("Held: "))).toEqual([expect.stringMatching(held)]);
    expect(run("usage", "--lift")).toEqual({ code: 0, err: "", out: "Lifted the hold on the 5-hour window: tasks start again at the daemon's next poll.\n" });
    expect(run("usage").out).not.toContain("Held");
  });

  it("sets usage.hold-at for the user only, its three levels or one with --level (task 278, task 345)", () => {
    expect(run("config", "get", "usage.hold-at").out).toBe("90 / 100 / 100 (default)\n");
    expect(run("config", "set", "usage.hold-at", "80,90,95")).toEqual({ code: 0, err: "", out: "Set usage.hold-at to 80 / 90 / 95 for you.\n" });
    expect(run("config", "set", "usage.hold-at", "85", "--level", "2")).toEqual({ code: 0, err: "", out: "Set usage.hold-at to 80 / 85 / 95 for you.\n" });
    expect(run("config", "get", "usage.hold-at").out).toBe("80 / 85 / 95 (user)\n");
    // From the default when nothing is set yet.
    expect(run("config", "set", "usage.hold-at-weekly", "90", "--level", "3").out).toBe("Set usage.hold-at-weekly to 100 / 100 / 90 for you.\n");
    expect(run("config", "set", "usage.hold-at", "50").err).toMatch(/^usage\.hold-at takes 3 whole numbers from 1 to 100 separated by commas, one for each of new tasks, turns, stop \(e\.g\. 90,100,100\), not "50"; to change one alone, add --level <1 to 3>\.\n$/);
    expect(run("config", "set", "usage.hold-at", "50", "--level", "4").err).toBe("usage.hold-at has levels 1 to 3 (new tasks, turns, stop), not 4.\n");
    expect(run("config", "set", "usage.hold-at", "50", "--level", "two").err).toBe('--level takes the number of a level, not "two".\n');
    expect(run("config", "set", "agents.max", "5", "--level", "1").err).toBe("agents.max is one value: set it without --level.\n");
    expect(run("config", "set", "usage.hold-at", "50,90,95", "--project", "default").code).toBe(1);
  });

  it("says nothing of a hold whose reset time has passed", () => {
    sql(`INSERT INTO holds (limit_key, since, until) VALUES ('five_hour', ${t(-300)}, ${t(-1)})`);
    expect(run("usage").out).not.toContain("Held");
  });

  it("--from-logs gives a past task its usage from its log, and says when it adds nothing", () => {
    expect(run("task", "create", "--type", "investigator", "x").code).toBe(0);
    mkdirSync(join(home, "logs"), { recursive: true });
    writeFileSync(
      join(home, "logs", "task-1.log"),
      JSON.stringify({ type: "result", subtype: "success", session_id: "s", num_turns: 1, modelUsage: { m: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, costUSD: 0.5 } } }) + "\n",
    );
    expect(run("usage", "--from-logs").out).toContain("Filled 1 task: 1 session, 1 row recorded.");
    expect(run("task", "show", "1").out).toContain("Usage: ≈ $0.50");
    expect(run("usage", "--from-logs").out).toContain("Nothing to add");
  });

  it("takes no argument", () => {
    expect(run("usage", "now")).toEqual({ code: 1, out: "", err: "Usage: sameboard usage [--lift | --from-logs]\n" });
  });
});

describe("stats", () => {
  const noYours = (period: string) => `\nYour tasks (tasks of the type human, done in the same period)\n\nNo task of yours closed as done in the last ${period}.\n`;
  const NO_USAGE = `${noYours("7 days")}\nUsage (estimated cost, at API prices)\n\nNo usage recorded yet.\n`;
  // A time `minutes` from now, as SQL, in the form the store writes.
  const t = (minutes: number) => `strftime('%Y-%m-%dT%H:%M:%fZ','now','${minutes} minutes')`;
  const closeAs = (id: number, state: string, created: number, started: number, closed: number) =>
    sql(
      `UPDATE tasks SET state = '${state}', session_id = 's', permissions = 'confined', created_at = ${t(created)}, started_at = ${t(started)},
       state_since = ${t(closed)} WHERE id = ${id}`,
    );
  const question = (id: number, taskId: number, kind: string | null, asked: number) =>
    sql(
      `INSERT INTO messages (id, task_id, kind, body, ask_kind, created_at)
       VALUES (${id}, ${taskId}, 'question', 'q', ${kind === null ? "NULL" : `'${kind}'`}, ${t(asked)})`,
    );
  const answer = (questionId: number, taskId: number, text: string, answered: number) =>
    sql(
      `INSERT INTO messages (task_id, kind, body, answers, created_at)
       VALUES (${taskId}, 'developer', '${text}', ${questionId}, ${t(answered)})`,
    );

  // default#1: lead 100 min, 20 not started, a plan ask of 30 min and a hand-back
  // left open 20 min before the close. demo#2: lead 1 day, one ask from before kinds
  // answered after 2 h and one answered by sameboard. default#3 was dropped.
  function prepare(): void {
    run("project", "add", "demo");
    run("task", "create", "--type", "investigator", "first task");
    run("task", "create", "--type", "investigator", "--project", "demo", "second task");
    run("task", "create", "--type", "investigator", "given up");
    closeAs(1, "done", -200, -180, -100);
    question(1, 1, "plan", -170);
    answer(1, 1, "Approved.", -140);
    question(3, 1, "handback", -120);
    closeAs(2, "done", -3 * 1440, -3 * 1440, -2 * 1440);
    question(5, 2, null, -3 * 1440 + 60);
    answer(5, 2, "go on", -3 * 1440 + 180);
    question(7, 2, "handback", -3 * 1440 + 200);
    answer(7, 2, `${AUTOMATIC_ANSWER_START} CI failed`, -3 * 1440 + 230);
    closeAs(3, "dropped", -50, -50, -10);
  }

  it("prints each closed task's time, the totals and shares, and the waiting by ask kind", () => {
    prepare();
    expect(run("stats")).toEqual({
      code: 0,
      err: "",
      out: `Done in the last 7 days, all projects: 2 tasks (1 dropped task not counted)

Task       Lead        Not started  Agent        Waiting on you  Asks
demo#2     1 d         0 s          22 h         2 h             1     second task
default#1  1 h 40 min  20 min       30 min       50 min          2     first task
Total      1 d 1 h     20 min       22 h 30 min  2 h 50 min      3
Share                  1%           88%          11%

Waiting on you, by ask  Asks  Total   Share  Median
plan approval           1     30 min  2%     30 min
hand-back               1     20 min  1%     20 min
before kinds            1     2 h     8%     2 h

Median wait per ask: 30 min. Asks per task: 1.5. Answered by sameboard, not counted: 1.
Agent time includes queueing between runs and waiting for CI.
Waiting on you includes time paused and time Failed before a retry.
${NO_USAGE}`,
    });
  });

  it("counts an answer stored before the rename, with the old start, as answered by sameboard", () => {
    prepare();
    sql(`UPDATE messages SET body = '${OLD_AUTOMATIC_ANSWER_START} CI failed' WHERE body = '${AUTOMATIC_ANSWER_START} CI failed'`);
    expect(run("stats").out).toContain("Answered by sameboard, not counted: 1.");
  });

  it("takes a period and a project", () => {
    prepare();
    const day = run("stats", "--days", "1");
    expect(day.out).toMatch(/^Done in the last day, all projects: 1 task \(1 dropped task not counted\)\n/);
    expect(day.out).toContain("default#1");
    expect(day.out).not.toContain("demo#2");
    const demo = run("stats", "--project", "demo");
    expect(demo.out).toMatch(/^Done in the last 7 days, project demo: 1 task\n/);
    expect(demo.out).not.toContain("default#1");
    expect(run("stats", "--days", "1", "--project", "demo")).toEqual({
      code: 0,
      err: "",
      out: `No task closed as done in the last day, project demo.\n${noYours("day")}\nUsage (estimated cost, at API prices)\n\nNo usage recorded yet.\n`,
    });
  });

  it("says so when no task was closed", () => {
    expect(run("stats")).toEqual({
      code: 0,
      err: "",
      out: "No task closed as done in the last 7 days, all projects.\n\nYour tasks (tasks of the type human, done in the same period)\n\nNo task of yours closed as done in the last 7 days.\n\nUsage (estimated cost, at API prices)\n\nNo usage recorded yet.\n",
    });
  });

  it("adds a section Usage: totals per project, day, model and type, every figure an estimate", () => {
    run("project", "add", "demo");
    run("task", "create", "--type", "investigator", "first");
    run("task", "create", "--type", "builder", "--project", "demo", "second");
    run("task", "create", "--type", "builder", "--project", "demo", "third");
    const row = (task: number, when: string, model: string, cost: number) =>
      sql(
        `INSERT INTO runs (task_id, session_id, ended_at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
         VALUES (${task}, 's${task}', ${when}, '${model}', 1000, 38000, 11000000, 200000, ${cost})`,
      );
    row(1, "strftime('%Y-%m-%dT%H:%M:%fZ','now')", "claude-opus-5-5", 3);
    row(2, "strftime('%Y-%m-%dT%H:%M:%fZ','now')", "claude-haiku-4-5", 1);
    row(3, "strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 days')", "claude-opus-5-5", 2);
    row(3, "strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 days')", "claude-opus-5-5", 4);
    const out = run("stats").out;
    const usage = out.slice(out.indexOf("Usage (estimated cost, at API prices)"));
    expect(usage).toContain("Total: ≈ $10.00 · 152k out · 804k in · 44M cached");
    expect(usage).toMatch(/^demo\s+≈ \$7\.00\s+/m);
    expect(usage).toMatch(/^default\s+≈ \$3\.00\s+/m);
    expect(usage).toContain("Day (last 14)");
    expect(usage.match(/^\d{4}-\d\d-\d\d\s+≈/gm)).toHaveLength(2);
    expect(usage).toMatch(/^claude-opus-5-5\s+≈ \$9\.00$/m);
    expect(usage).toMatch(/^claude-haiku-4-5\s+≈ \$1\.00$/m);
    // builder: two tasks, 1 and 6 dollars: median 3.50, total 7.00; investigator: one task of 3.
    expect(usage).toMatch(/^builder\s+2\s+≈ \$3\.50\s+≈ \$7\.00$/m);
    expect(usage).toMatch(/^investigator\s+1\s+≈ \$3\.00\s+≈ \$3\.00$/m);
    // --project limits the section to that project's tasks.
    const demo = run("stats", "--project", "demo").out;
    expect(demo).toContain("Total: ≈ $7.00");
    expect(demo).not.toMatch(/^default\s+≈/m);
    expect(demo).not.toContain("investigator");
  });

  it.each(["0", "-1", "1.5", "week", ""])("refuses --days %j", (days) => {
    expect(run("stats", `--days=${days}`)).toEqual({
      code: 1,
      out: "",
      err: `--days must be a whole number of 1 or more, not "${days}".\n`,
    });
  });

  it("refuses an unknown project and an argument", () => {
    expect(run("stats", "--project", "nope")).toMatchObject({ code: 1, out: "", err: "There is no project named nope.\n" });
    expect(run("stats", "extra")).toEqual({ code: 1, out: "", err: "Usage: sameboard stats [--days <n>] [--project <name>]\n       sameboard stats --lead <task-id>\n" });
  });

  it("only reads: the store is the same after it", () => {
    prepare();
    const dump = () => {
      const db = new DatabaseSync(join(home, "sameboard.db"));
      const rows = JSON.stringify([db.prepare("SELECT * FROM tasks").all(), db.prepare("SELECT * FROM messages").all()]);
      db.close();
      return rows;
    };
    const before = dump();
    run("stats");
    expect(dump()).toBe(before);
  });
});

describe("the title of a task", () => {
  const ok = (out: string) => ({ out, err: "", code: 0 });
  const refused = (err: string) => ({ out: "", err, code: 1 });
  const LONG = "A sentence that goes on well past the eighty characters a title may hold, and then some more.";
  const LIMIT = "A task's title is one line of at most 80 characters.";

  it("creates a task with --title, shown by list and show; without it the first line of the description names it", () => {
    expect(run("task", "create", "--type", "investigator", "--backlog", "--title", "Short name", `${LONG}\n\nDo it.`).code).toBe(0);
    expect(run("task", "create", "--type", "investigator", "--backlog", "Fix the build\n\nDo it.").code).toBe(0);
    expect(run("task", "list")).toMatchObject(ok("default#1  backlog  [🕵️ investigator] Short name\ndefault#2  backlog  [🕵️ investigator] Fix the build\n"));
    expect(run("task", "show", "1").out).toContain("Project: default\nTitle: Short name\n");
    expect(run("task", "show", "1").out).toContain(LONG);
    expect(run("task", "show", "2").out).not.toContain("Title:");
  });

  it("refuses a title over 80 characters, a blank one and one with a line break, creating nothing", () => {
    expect(run("task", "create", "--type", "investigator", "--title", "x".repeat(81), "d")).toMatchObject(refused(`The title has 81 characters. ${LIMIT}\n`));
    expect(run("task", "create", "--type", "investigator", "--title", " ", "d")).toMatchObject(refused(`The title is blank. ${LIMIT}\n`));
    expect(run("task", "create", "--type", "investigator", "--title", "two\nlines", "d")).toMatchObject(refused(`The title holds a line break. ${LIMIT}\n`));
    expect(run("task", "list")).toMatchObject(ok("No open tasks.\n"));
  });

  it("changes the title with task edit --title and removes it with --no-title, the description untouched", () => {
    run("task", "create", "--type", "investigator", "--backlog", "First line\n\nrest");
    expect(run("task", "edit", "1", "--title", "Named")).toMatchObject(ok('Task 1 is titled "Named" now.\n'));
    expect(run("task", "list")).toMatchObject(ok("default#1  backlog  [🕵️ investigator] Named\n"));
    expect(run("task", "show", "1").out).toContain("First line\n\nrest");
    expect(run("task", "edit", "1", "--title", "x".repeat(81))).toMatchObject(refused(`The title has 81 characters. ${LIMIT}\n`));
    expect(run("task", "edit", "1", "--no-title")).toMatchObject(
      ok("Task 1 has no title now: it is named by the first line of its description.\n"),
    );
    expect(run("task", "list")).toMatchObject(ok("default#1  backlog  [🕵️ investigator] First line\n"));
    expect(run("task", "edit", "1", "--title", "a", "--no-title").err).toMatch(/^Usage: sameboard task edit /);
  });
});

describe("the type of a task", () => {
  const ok = (out: string) => ({ out, err: "", code: 0 });
  const refused = (err: string) => ({ out: "", err, code: 1 });
  let repo: string;
  let plain: string;
  beforeEach(() => {
    repo = join(home, "repo");
    plain = join(home, "plain");
    mkdirSync(plain);
    spawnSync("git", ["init", "-q", repo]);
  });

  it("creates a task with a type, shown by list and show", () => {
    expect(runIn(repo, "task", "create", "--backlog", "--type", "builder", "Add hello.txt")).toMatchObject(
      ok(`Created task default#1 (backlog, builder) in ${repo}\n`),
    );
    expect(runIn(plain, "task", "create", "--type", "investigator", "--backlog", "why?")).toMatchObject(ok(`Created task default#2 (backlog, investigator) in ${plain}\n`));
    expect(run("task", "list")).toMatchObject(ok("default#1  backlog  [👷 builder] Add hello.txt\ndefault#2  backlog  [🕵️ investigator] why?\n"));
    expect(run("task", "show", "1").out).toContain("Project: default\nType: 👷 builder\n");
    expect(run("task", "show", "2").out).toContain("Project: default\nType: 🕵️ investigator\n");
    expect(runIn(plain, "task", "create", "--backlog", "--type", "lead", "--title", "Try the lead", "Add a --json option to task list")).toMatchObject(
      ok(`Created task default#3 (backlog, lead) in ${plain}\n`),
    );
    expect(run("task", "show", "3").out).toContain("Type: 🧑‍✈️ lead\n");
  });

  it("refuses a task with no type, an unknown type, listing the types, and builder outside a git repository", () => {
    expect(runIn(repo, "task", "create", "x")).toMatchObject(
      refused("A task needs a type. The types are: builder, fixer, investigator, designer, lead, human.\n"),
    );
    expect(runIn(repo, "task", "create", "--type", "nonsense", "x")).toMatchObject(
      refused('"nonsense" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.\n'),
    );
    expect(runIn(plain, "task", "create", "--type", "builder", "x")).toMatchObject(
      refused(
        `A builder task works in a git worktree on its own branch, and ${plain} is not in a git repository. Create it in a directory of a repository, or give it a type that works without a branch (investigator, designer, lead).\n`,
      ),
    );
    expect(run("task", "list", "--all")).toMatchObject(ok("No tasks.\n"));
  });

  it("refuses an old type name on create and edit, naming the new one", () => {
    expect(runIn(repo, "task", "create", "--type", "feature", "x")).toMatchObject(
      refused('"feature" is no longer a type of task: it was renamed "builder". The types are: builder, fixer, investigator, designer, lead, human.\n'),
    );
    runIn(repo, "task", "create", "--backlog", "--type", "builder", "x");
    expect(run("task", "edit", "1", "--type", "design")).toMatchObject(
      refused('"design" is no longer a type of task: it was renamed "designer". The types are: builder, fixer, investigator, designer, lead, human.\n'),
    );
    expect(run("task", "list")).toMatchObject(ok("default#1  backlog  [👷 builder] x\n"));
  });

  it("changes the type until the task starts, then refuses, saying why", () => {
    runIn(repo, "task", "create", "--backlog", "--type", "builder", "x");
    expect(run("task", "edit", "1", "--type", "fixer")).toMatchObject(ok("Task 1 is a fixer task now.\n"));
    expect(run("task", "edit", "1", "--type", "investigator")).toMatchObject(ok("Task 1 is an investigator task now.\n"));
    expect(run("task", "edit", "1", "--type", "builder")).toMatchObject(ok("Task 1 is a builder task now.\n"));
    expect(run("task", "edit", "1", "--type", "nonsense")).toMatchObject(refused('"nonsense" is not a type of task. The types are: builder, fixer, investigator, designer, lead, human.\n'));
    expect(run("task", "edit", "1", "--type", " ")).toMatchObject(refused("A task needs a type. The types are: builder, fixer, investigator, designer, lead, human.\n"));
    sql("UPDATE tasks SET state = 'doing', session_id = 's-1', permissions = 'confined', started_at = '2026-12-02T00:00:00.000Z'");
    const fixed = refused("Task 1 has started, so its type can no longer change: its agent follows the routine the type chose.\n");
    expect(run("task", "edit", "1", "--type", "fixer")).toMatchObject(fixed);
    expect(run("task", "show", "1").out).toContain("Type: 👷 builder\n");
  });

  it("changes the directory with --dir, relative to the shell's, until the task starts, then refuses, saying why", () => {
    runIn(repo, "task", "create", "--backlog", "--type", "builder", "x");
    const other = join(repo, "sub");
    mkdirSync(other, { recursive: true });
    expect(runIn(repo, "task", "edit", "1", "--dir", "sub")).toMatchObject(ok(`Task 1 works in ${other} now.\n`));
    expect(run("task", "show", "1").out).toContain(`Directory: ${other}\n`);
    expect(runIn(repo, "task", "edit", "1", "--dir", "missing")).toMatchObject(
      refused(`${join(repo, "missing")} does not exist; a task's directory must be an existing directory.\n`),
    );
    sql("UPDATE tasks SET state = 'ready', session_id = 's-1', started_at = '2026-12-02T00:00:00.000Z'");
    expect(runIn(repo, "task", "edit", "1", "--dir", ".")).toMatchObject(
      refused("Task 1 has started or left the Backlog and Ready, so its directory can no longer change: its agent works there.\n"),
    );
    expect(run("task", "show", "1").out).toContain(`Directory: ${other}\n`);
  });

  it("has no --no-type: a type cannot be removed", () => {
    runIn(repo, "task", "create", "--type", "investigator", "--backlog", "x");
    const removed = run("task", "edit", "1", "--no-type");
    expect(removed).toMatchObject({ out: "", code: 1 });
    expect(removed.err).toMatch(/^Unknown option '--no-type'/);
    expect(run("task", "show", "1").out).toContain("Type: 🕵️ investigator\n");
    expect(run("--help").out).not.toContain("--no-type");
  });
});

describe("a reader that closes the pipe early", () => {
  /** Run the CLI with its stdout's read end closed at once, as `| head` does once it has its lines. */
  function runClosed(...args: string[]): Promise<{ err: string; code: number | null }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args], {
        env: { ...process.env, SAMEBOARD_HOME: home },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.destroy();
      let err = "";
      child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
      child.on("close", (code) => resolve({ err, code }));
    });
  }

  it.each([["status"], ["task", "list"], ["--help"]])("ends `%s` quietly, with no stack trace", async (...args) => {
    const r = await runClosed(...args);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });
});

describe("a lead and its slices (ADR 0010, task 137)", () => {
  // A lead (task 1) at work with a slice (task 2) it created; the store is left closed.
  function led(use: (db: DatabaseSync, lead: number, slice: number) => void): void {
    process.env.SAMEBOARD_HOME = home;
    const db = lead.openDatabase();
    try {
      const id = lead.createTask(db, "lead the tags", home, "lead").id;
      lead.claimNextReadyTask(db);
      const slice = lead.createTaskForAgent(db, id, { title: "Add a tag", description: "the contract", type: "investigator" }).id;
      lead.readyTask(db, slice);
      lead.askDeveloper(db, id, "waiting for #2", "waiting");
      lead.claimNextReadyTask(db);
      lead.askDeveloper(db, slice, "Tabs or spaces?");
      use(db, id, slice);
    } finally {
      db.close();
      process.env.SAMEBOARD_HOME = RUN_HOME;
    }
  }
  const woken = (db: DatabaseSync, id: number) => {
    lead.wakeLead(db, id, () => "woken");
    lead.claimNextReadyTask(db);
  };

  it("leaves a slice's ask with its lead out of ask list and the attention count, and says so in task list, task show and ask show", () => {
    led(() => undefined);
    expect(run("ask", "list").out).toBe("No open asks.\n");
    expect(run("status").out).toContain("with lead 1, leading 1\n");
    expect(run("status").out).not.toContain("attention");
    const list = run("task", "list").out.split("\n");
    expect(list[0]).toMatch(/^default#1 {2}attention {2}\[🧑‍✈️ lead\] lead the tags {2}\(waiting for its slices\)$/);
    expect(list[1]).toMatch(/^default#2 {2}attention {2}\[🕵️ investigator\] Add a tag {2}\(from default#1\) {2}\(with its lead default#1\)$/);
    const slice = run("task", "show", "2").out;
    expect(slice).toContain("With its lead: default#1 (its ask is not in your queue until the lead passes it on; you can still answer it)");
    expect(slice).toContain("Ask 2-1 · question (with its lead default#1)");
    const leadShown = run("task", "show", "1").out;
    expect(leadShown).toContain("\nWaiting for its slices\n");
    expect(leadShown).toContain("Ask 1-1 · waiting (waiting for its slices)");
    expect(run("ask", "show", "2-1").out).toContain("With its lead default#1, not in your queue; you can still answer it: sameboard task tell 2 <answer>.");
    expect(run("ask", "show", "1-1").out).toContain("Waiting for its slices, not for you.");
    expect(run("ask", "list", "--kind", "waiting").code).toBe(1);
  });

  it("says Sameboard's automatic answer over an answer sameboard wrote itself, in task show and ask show", () => {
    led((db, _id, slice) => {
      lead.tellTask(db, slice, `${AUTOMATIC_ANSWER_START} CI failed on a pull request.`);
    });
    const shown = run("task", "show", "2").out;
    expect(shown).toContain("Sameboard's automatic answer");
    expect(shown).not.toContain("Your answer");
    expect(run("ask", "show", "2-1").out).toContain("Sameboard's automatic answer:\nAutomatic (sameboard)");
  });

  it("says Sameboard's automatic answer over a lead's wake that started a new session, with its line, in task show; config sets lead.wake-up for the project", () => {
    process.env.SAMEBOARD_HOME = home;
    expect(run("config", "set", "lead.wake-up", "fresh-when-cold", "--project", "default").code).toBe(0);
    expect(run("config", "get", "lead.wake-up", "--project", "default").out).toContain("fresh-when-cold");
    led((db, id, slice) => {
      lead.writeAgentDoc(db, id, "task", "Brief", "# Brief\n\n## In flight\n\nThe slice is released.");
      lead.wakeLead(db, id, leadWakeAnswer);
      lead.claimNextReadyTask(db);
      lead.answerTaskForLead(db, id, slice, "Tabs.");
      lead.askDeveloper(db, id, "waiting for #2", "waiting");
      lead.claimNextReadyTask(db);
      lead.askDeveloper(db, slice, "And the width?");
      db.prepare("UPDATE messages SET created_at = ? WHERE task_id = ? AND ask_kind = 'waiting' AND id = (SELECT max(id) FROM messages WHERE task_id = ? AND ask_kind = 'waiting')").run(
        new Date(Date.now() - 2 * lead.COLD_WAKE_MS).toISOString(),
        id,
        id,
      );
      expect(lead.wakeLead(db, id, leadWakeAnswer, undefined, freshSessionLine)!.fresh).toBeDefined();
    });
    const shown = run("task", "show", "1").out;
    expect(shown).toContain(`Sameboard's automatic answer (not handed over yet):\n${AUTOMATIC_ANSWER_START} one event on the tasks you lead since your last turn, oldest first.\n\n${FRESH_SESSION_START}`);
    expect(shown).toContain(freshSessionLine());
    expect(shown).not.toContain("Your answer");
  });

  it("still says Sameboard's automatic answer over one stored before the rename, with the old start", () => {
    led((db, _id, slice) => {
      lead.tellTask(db, slice, `${OLD_AUTOMATIC_ANSWER_START} CI failed on a pull request.`);
    });
    const shown = run("task", "show", "2").out;
    expect(shown).toContain("Sameboard's automatic answer");
    expect(shown).not.toContain("Your answer");
    expect(run("ask", "show", "2-1").out).toContain("Sameboard's automatic answer:\nAutomatic (Switch)");
  });

  it("says Answered by lead over a lead's answer, in task show and ask show", () => {
    led((db, id, slice) => {
      woken(db, id);
      lead.answerTaskForLead(db, id, slice, "Spaces: Brief, Decisions, line 2.");
    });
    const shown = run("task", "show", "2").out;
    expect(shown).toContain("Answered by lead default#1 (not handed over yet):\nSpaces: Brief, Decisions, line 2.");
    expect(shown).not.toContain("Your answer");
    expect(shown).not.toContain("With its lead");
    expect(run("ask", "show", "2-1").out).toContain("Answered by lead default#1:\nSpaces: Brief, Decisions, line 2.");
    expect(run("task", "list").out).not.toContain("with its lead");
  });

  it("shows a passed-on ask in ask list with the lead's recommendation above the question, and in task show and ask show", () => {
    led((db, id, slice) => {
      woken(db, id);
      lead.passToDeveloper(db, id, slice, "Spaces, I think.\nNot answered: the Brief is silent.");
    });
    expect(run("ask", "list").out).toBe(
      "Ask 2-1 · question · task default#2 · Add a tag\n" +
        "    Passed on by lead default#1, who recommends:\n    Spaces, I think.\n    Not answered: the Brief is silent.\n\n" +
        "    Tabs or spaces?\n",
    );
    expect(run("status").out).toContain("doing 1, attention 1\n");
    const shown = run("task", "show", "2").out;
    expect(shown).toContain("Passed on by lead default#1, who recommends:\nSpaces, I think.\nNot answered: the Brief is silent.\n\nTabs or spaces?");
    expect(shown).toContain("Ask 2-1 · question (waiting for your answer)");
    expect(run("ask", "show", "2-1").out).toContain("Passed on by lead default#1, who recommends:\nSpaces, I think.");
    // The developer answers the slice directly, as always.
    expect(run("task", "tell", "2", "Tabs.").code).toBe(0);
    expect(run("task", "show", "2").out).toContain("Your answer (not handed over yet):\nTabs.");
  });

  it("puts a slice's ask in ask list at once when its lead is closed, and takes the developer's direct answer", () => {
    led(() => undefined);
    expect(run("ask", "list").out).toBe("No open asks.\n");
    expect(run("task", "close", "1").code).toBe(0);
    expect(run("ask", "list").out).toContain("Ask 2-1 · question · task default#2 · Add a tag");
    expect(run("task", "show", "2").out).not.toContain("With its lead");
    expect(run("task", "tell", "2", "Tabs.").out).toContain("2-1");
    expect(run("task", "show", "2").out).toContain("Your answer (not handed over yet):\nTabs.");
  });

  it("counts an ask a lead answered apart in stats", () => {
    led((db, id, slice) => {
      woken(db, id);
      lead.answerTaskForLead(db, id, slice, "Spaces.");
      lead.askDeveloper(db, id, "waiting for #2", "waiting");
      lead.closeTask(db, slice, "done");
      lead.closeTask(db, id, "done");
    });
    expect(run("stats").out).toContain("Answered by sameboard, not counted: 0. Answered by a lead, not counted: 1.\n");
  });
});

describe("config", () => {
  const ok = (out: string) => ({ out, err: "", code: 0 });
  const refused = (err: string) => ({ out: "", err, code: 1 });

  it("lists every option of a level with its value and where it comes from", () => {
    expect(run("config", "list")).toEqual(
      ok(
        "model                    Claude Code's default             default\n" +
          "model.builder            the user's model                  default\n" +
          "model.fixer              the user's model                  default\n" +
          "model.investigator       the user's model                  default\n" +
          "model.designer           the user's model                  default\n" +
          "model.lead               the user's model                  default\n" +
          "plan.approval            when-needed                       default\n" +
          "lead.conversation-limit  300000                            default\n" +
          "lead.wake-up             resume                            default\n" +
          "lead.side-wake           off                               default\n" +
          "agents.tasks-per-task    20                                default\n" +
          "rules                    none                              default\n" +
          "agents.max               10                                default\n" +
          "keep-awake               agents                            default\n" +
          "usage.hold-at            90 / 100 / 100                    default\n" +
          "usage.hold-at-weekly     100 / 100 / 100                   default\n" +
          "notify.enabled           on                                default\n" +
          "notify.events            ask,failure,dismissal,hold,phone  default\n" +
          "phone.asks               on                                default\n" +
          "notify.command           the system's notifier             default\n" +
          "ci.nudges                3                                 default\n" +
          "review.comments          on                                default\n" +
          "review.conflicts         off                               default\n" +
          "review.handback-checks   off                               default\n" +
          "page.conversation-order  newest                            default\n" +
          "permissions              confined                          default\n" +
          "permissions.hosts        none added                        default\n" +
          "permissions.read         none added                        default\n" +
          "permissions.write        none added                        default\n" +
          "permissions.mcp-servers  none                              default\n" +
          "task.start               ready                             default\n",
      ),
    );
    run("project", "add", "demo");
    expect(run("config", "set", "model", "sonnet")).toEqual(ok("Set model to sonnet for you.\n"));
    expect(run("config", "list", "--project", "demo")).toEqual(ok("model                    sonnet       user\nplan.approval            when-needed  default\nlead.conversation-limit  300000       default\nlead.wake-up             resume       default\nlead.side-wake           off          default\nagents.tasks-per-task    20           default\nrules                    none         default\nphone.asks               on           default\npermissions              confined     default\npermissions.hosts        none added   default\npermissions.read         none added   default\npermissions.write        none added   default\npermissions.mcp-servers  none         default\nproject.dir              none         default\n"));
    expect(run("config", "set", "model", "opus", "--project", "demo")).toEqual(ok("Set model to opus for project demo.\n"));
    expect(run("config", "set", "model.designer", "opus")).toEqual(ok("Set model.designer to opus for you.\n"));
    expect(run("config", "list", "--project", "demo")).toEqual(ok("model                    opus         project demo\nplan.approval            when-needed  default\nlead.conversation-limit  300000       default\nlead.wake-up             resume       default\nlead.side-wake           off          default\nagents.tasks-per-task    20           default\nrules                    none         default\nphone.asks               on           default\npermissions              confined     default\npermissions.hosts        none added   default\npermissions.read         none added   default\npermissions.write        none added   default\npermissions.mcp-servers  none         default\nproject.dir              none         default\n"));
    expect(run("config", "get", "model", "--project", "demo")).toEqual(ok("opus (project demo)\n"));
    expect(run("config", "get", "model")).toEqual(ok("sonnet (user)\n"));
    expect(run("config", "list").out).toContain("model.designer           opus                              user\n");
  });

  it("refuses an unknown option, a level the option does not have, a wrong value and an unknown project", () => {
    expect(run("config", "set", "colour", "blue")).toEqual(
      refused("There is no option colour. The options are: model, model.builder, model.fixer, model.investigator, model.designer, model.lead, plan.approval, lead.conversation-limit, lead.wake-up, lead.side-wake, agents.tasks-per-task, rules, agents.max, keep-awake, usage.hold-at, usage.hold-at-weekly, notify.enabled, notify.events, phone.asks, notify.command, ci.nudges, review.comments, review.conflicts, review.handback-checks, merge.checks-time-limit, merge.method, worktree.base, worktree.setup, page.conversation-order, permissions, permissions.hosts, permissions.read, permissions.write, permissions.mcp-servers, task.start, project.dir.\n"),
    );
    expect(run("config", "set", "model", "12", "--project", "nope")).toEqual(refused("There is no project named nope.\n"));
    expect(run("config", "set", "model.designer", "opus", "--project", "default")).toEqual(
      refused("model.designer cannot be set for a project: only for the user.\n"),
    );
    expect(run("config", "set", "model", " ")).toEqual(refused("model needs a value: give one, or unset it.\n"));
    expect(run("config", "get", "model.feature").code).toBe(1);
    expect(run("config", "set", "model")).toMatchObject({ code: 1, err: expect.stringContaining("sameboard config set <key> <value>") });
    expect(run("config", "list")).toMatchObject({ out: expect.stringMatching(/^model +Claude Code's default +default\n/) });
  });

  it("sets permissions at each level only once full is confirmed with --yes, never without a terminal, and asks nothing for confined or unset", () => {
    const warning = `${FULL_PERMISSIONS_WARNING}\n`;
    run("project", "add", "demo");
    // No terminal and no --yes: the warning, then refused naming --yes; nothing set.
    expect(run("config", "set", "permissions", "full")).toEqual({
      out: warning,
      err: "Setting permissions to full needs a confirmation: run it in a terminal, or add --yes.\n",
      code: 1,
    });
    expect(run("config", "get", "permissions")).toEqual(ok("confined (default)\n"));
    expect(run("config", "set", "permissions", "full", "--yes")).toEqual(ok("Set permissions to full for you.\n"));
    expect(run("config", "set", "permissions", "confined", "--project", "demo")).toEqual(ok("Set permissions to confined for project demo.\n"));
    expect(run("config", "set", "permissions", "full", "--repo", "acme/demo", "--yes")).toEqual(ok("Set permissions to full for repository acme/demo.\n"));
    expect(run("config", "get", "permissions")).toEqual(ok("full (user)\n"));
    expect(run("config", "get", "permissions", "--project", "demo")).toEqual(ok("confined (project demo)\n"));
    expect(run("config", "get", "permissions", "--repo", "acme/demo")).toEqual(ok("full (repository acme/demo)\n"));
    expect(run("config", "unset", "permissions")).toEqual(ok("Unset permissions for you.\n"));
    expect(run("config", "set", "permissions", "none")).toEqual(refused("permissions takes one of: confined, full.\n"));
    expect(run("config", "set", "permissions", "none", "--yes")).toEqual(refused("permissions takes one of: confined, full.\n"));
    expect(run("config", "get", "permissions")).toEqual(ok("confined (default)\n"));
  });

  it("asks for yes after the warning: only yes confirms, and an input that ends is a no", async () => {
    const ask = async (typed: string | null) => {
      const input = new PassThrough();
      const output = new PassThrough();
      let said = "";
      output.on("data", (c) => (said += c.toString()));
      const answer = confirmByTyping(input, output);
      if (typed === null) input.end();
      else input.write(`${typed}\n`);
      return { answer: await answer, said };
    };
    expect(await ask("yes")).toEqual({ answer: true, said: "Type yes to set it: " });
    expect(await ask(" yes ")).toMatchObject({ answer: true });
    for (const typed of ["y", "Yes", "no", ""]) expect((await ask(typed)).answer, typed).toBe(false);
    expect((await ask(null)).answer).toBe(false);
  });

  it("shows the level a task runs at in task show, and marks a task at full permissions in task list", () => {
    run("project", "add", "demo");
    for (let i = 1; i <= 4; i++) run("task", "create", "--type", "investigator", "--project", i === 1 ? "default" : "demo", `t${i}`);
    run("config", "set", "permissions", "full", "--project", "demo", "--yes");
    const sqlite = (statement: string) => {
      const db = new DatabaseSync(join(home, "sameboard.db"));
      db.exec(statement);
      db.close();
    };
    // 1: not started, confined by default. 2: not started, full from its project.
    // 3: started confined, recorded. 4: started before confinement, nothing recorded.
    sqlite(`UPDATE tasks SET session_id = 's3', started_at = '2026-12-08T00:00:00.000Z', permissions = 'confined' WHERE id = 3;
            UPDATE tasks SET session_id = 's4', started_at = '2026-12-01T00:00:00.000Z' WHERE id = 4`);
    expect(run("task", "show", "1").out).toContain("\nPermissions: confined\n");
    expect(run("task", "show", "2").out).toContain("\nPermissions: full (project demo)\n");
    expect(run("task", "show", "3").out).toContain("\nPermissions: confined\n");
    expect(run("task", "show", "4").out).toContain("\nPermissions: full (started before confinement)\n");
    expect(run("task", "list").out).toBe(
      "default#1  ready  [🕵️ investigator] t1\n" +
        "demo#2     ready  [🕵️ investigator] t2  full permissions\n" +
        "demo#3     ready  [🕵️ investigator] t3\n" +
        "demo#4     ready  [🕵️ investigator] t4  full permissions\n",
    );
    // A recorded level stays whatever is set since.
    run("config", "set", "permissions", "confined", "--project", "demo");
    sqlite("UPDATE tasks SET session_id = 's2', started_at = '2026-12-08T00:00:00.000Z', permissions = 'full' WHERE id = 2");
    expect(run("task", "show", "2").out).toContain("\nPermissions: full\n");
    expect(run("task", "list").out).toContain("demo#2     ready  [🕵️ investigator] t2  full permissions\n");
  });

  it("names a server of yours for confined agents with one line saying it runs outside the confinement, task show listing it", () => {
    const dir = process.env.CLAUDE_CONFIG_DIR!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://x.dev/mcp" } } }));
    try {
      run("task", "create", "--type", "investigator", "t1");
      expect(run("task", "show", "1").out).not.toContain("MCP servers");
      expect(run("config", "set", "permissions.mcp-servers", "docs")).toEqual(
        ok(
          "Added docs to permissions.mcp-servers for you; it now holds: docs.\n" +
            "A confined task reads it at its next run, a task waiting on an ask once answered.\n" +
            "A named server runs outside the confinement, with your full access, for every confined agent it is given to.\n",
        ),
      );
      expect(run("task", "show", "1").out).toContain("\nPermissions: confined\n  MCP servers: sameboard, docs (user)\n");
      expect(run("config", "set", "permissions.mcp-servers", "sameboard")).toEqual(refused("permissions.mcp-servers cannot hold sameboard: it is sameboard's own server, which every agent gets.\n"));
      expect(run("config", "set", "permissions.mcp-servers", "gone").err).toMatch(/^permissions\.mcp-servers cannot hold gone: no user-scope server of that name in .+\.claude\.json \(add it with claude mcp add --scope user, then set it again\)\.\n$/);
      run("config", "set", "permissions", "full", "--yes");
      expect(run("task", "show", "1").out).not.toContain("MCP servers");
    } finally {
      rmSync(join(dir, ".claude.json"), { force: true });
    }
  });

  it("adds one entry to a list with set and removes one with unset <key> <entry>, the entries shown with their level", () => {
    run("project", "add", "demo");
    expect(run("config", "set", "permissions.hosts", "example.com")).toEqual(
      ok("Added example.com to permissions.hosts for you; it now holds: example.com.\nA confined task reads it at its next run, a task waiting on an ask once answered.\n"),
    );
    expect(run("config", "set", "permissions.hosts", "*.internal.dev", "--project", "demo").out).toMatch(
      /^Added \*\.internal\.dev to permissions\.hosts for project demo; it now holds: \*\.internal\.dev\.\n/,
    );
    expect(run("config", "set", "permissions.hosts", "api.example.org:8443").out).toMatch(/; it now holds: example\.com, api\.example\.org:8443\.\n/);
    expect(run("config", "set", "permissions.hosts", "example.com")).toEqual(refused("permissions.hosts already holds example.com at this level: nothing added.\n"));
    expect(run("config", "get", "permissions.hosts", "--project", "demo")).toEqual(
      ok("*.internal.dev (project demo)\nexample.com (user)\napi.example.org:8443 (user)\n"),
    );
    const rows = run("config", "list", "--project", "demo").out.split("\n").map((l) => l.split(/ {2,}/));
    expect(rows.filter((r) => r[0]!.startsWith("permissions."))).toEqual([
      ["permissions.hosts", "*.internal.dev", "project demo"],
      ["permissions.hosts", "example.com", "user"],
      ["permissions.hosts", "api.example.org:8443", "user"],
      ["permissions.read", "none added", "default"],
      ["permissions.write", "none added", "default"],
      ["permissions.mcp-servers", "none", "default"],
    ]);
    expect(run("config", "unset", "permissions.hosts", "example.com")).toEqual(ok("Removed example.com from permissions.hosts for you.\n"));
    expect(run("config", "unset", "permissions.hosts", "example.com")).toEqual(refused("permissions.hosts does not hold example.com at this level: nothing removed.\n"));
    expect(run("config", "unset", "permissions.hosts")).toEqual(ok("Unset permissions.hosts for you.\n"));
    expect(run("config", "get", "permissions.hosts")).toEqual(ok("none added (default)\n"));
    expect(run("config", "unset", "model", "opus")).toEqual(refused("model is one value: unset it without naming an entry.\n"));
    // Each entry checked when set, refused with one line.
    expect(run("config", "set", "permissions.hosts", "https://example.com")).toEqual(
      refused('permissions.hosts takes a host name, *.name, or either with :port (e.g. example.com, *.example.com, example.com:8443), not "https://example.com".\n'),
    );
    expect(run("config", "set", "permissions.read", "notes")).toEqual(refused('permissions.read takes a path that is absolute or starts with ~/, not "notes".\n'));
    expect(run("config", "set", "permissions.write", "~/.claude").err).toMatch(/^permissions\.write cannot hold ~\/\.claude: Claude Code keeps it unwritable whatever is allowed .*\n$/);
    expect(run("config", "set", "permissions.read", "~/Library/Keychains").err).toMatch(/^permissions\.read cannot hold the keychain .*decision 17\)\.\n$/);
  });

  it("config set, get, list and unset rules at the user level, a project and a repository, each rule with its level", () => {
    run("project", "add", "demo");
    const user = "Never mention sameboard in anything you write outside it";
    expect(run("config", "set", "rules", user)).toEqual(
      ok(`Added ${user} to rules for you; it now holds: ${user}.\nEvery agent in scope is told it from its next run.\n`),
    );
    expect(run("config", "set", "rules", "Write pull requests in English", "--project", "demo").out).toMatch(
      /^Added Write pull requests in English to rules for project demo; it now holds: Write pull requests in English\.\n/,
    );
    expect(run("config", "set", "rules", "Use conventional commits", "--repo", "Acme/Demo").out).toMatch(
      /^Added Use conventional commits to rules for repository acme\/demo;/,
    );
    expect(run("config", "get", "rules", "--project", "demo")).toEqual(ok(`${user} (user)\nWrite pull requests in English (project demo)\n`));
    expect(run("config", "get", "rules", "--repo", "acme/demo")).toEqual(ok(`${user} (user)\nUse conventional commits (repository acme/demo)\n`));
    expect(run("config", "get", "rules")).toEqual(ok(`${user} (user)\n`));
    const rows = run("config", "list", "--project", "demo").out.split("\n").map((l) => l.split(/ {2,}/));
    expect(rows.filter((r) => r[0] === "rules")).toEqual([
      ["rules", user, "user"],
      ["rules", "Write pull requests in English", "project demo"],
    ]);
    expect(run("config", "unset", "rules", "Write pull requests in English", "--project", "demo")).toEqual(
      ok("Removed Write pull requests in English from rules for project demo.\n"),
    );
    expect(run("config", "get", "rules", "--project", "demo")).toEqual(ok(`${user} (user)\n`));
    expect(run("config", "set", "rules", "a\nb")).toEqual(refused("rules takes a rule of one line, of 1 to 500 characters: this one has several lines.\n"));
    expect(run("config", "set", "rules", "x".repeat(501))).toEqual(refused("rules takes a rule of one line, of 1 to 500 characters: this one has 501.\n"));
    expect(run("config", "unset", "rules", user)).toEqual(ok(`Removed ${user} from rules for you.\n`));
    expect(run("config", "get", "rules")).toEqual(ok("none (default)\n"));
  });

  it("lists in task show what a confined task adds to the built-in lists, and nothing for one at full permissions", () => {
    run("project", "add", "demo");
    run("task", "create", "--type", "investigator", "--project", "demo", "t1");
    expect(run("task", "show", "1").out).not.toContain("added:");
    run("config", "set", "permissions.hosts", "example.com");
    run("config", "set", "permissions.hosts", "x.dev", "--project", "demo");
    run("config", "set", "permissions.read", "~/.ssh/id_ed25519");
    run("config", "set", "permissions.write", "/srv/scratch", "--project", "demo");
    expect(run("task", "show", "1").out).toContain(
      "\nPermissions: confined\n" +
        "  Hosts added: x.dev (project demo), example.com (user)\n" +
        "  Readable added: ~/.ssh/id_ed25519 (user)\n" +
        "  Writable added: /srv/scratch (project demo)\n",
    );
    run("config", "set", "permissions", "full", "--project", "demo", "--yes");
    expect(run("task", "show", "1").out).not.toContain("added:");
  });

  it("sets a number and an on/off option, refusing what is not of the kind", () => {
    expect(run("config", "set", "agents.max", "3")).toEqual(ok("Set agents.max to 3 for you.\n"));
    expect(run("config", "get", "agents.max")).toEqual(ok("3 (user)\n"));
    expect(run("config", "set", "keep-awake", "off")).toEqual(ok("Set keep-awake to off for you.\n"));
    expect(run("config", "get", "keep-awake")).toEqual(ok("off (user)\n"));
    expect(run("config", "set", "agents.max", "0")).toEqual(refused("agents.max must be a whole number from 1 to 1000, not \"0\".\n"));
    expect(run("config", "set", "agents.max", "two")).toEqual(refused("agents.max must be a whole number from 1 to 1000, not \"two\".\n"));
    expect(run("config", "set", "keep-awake", "maybe")).toEqual(refused("keep-awake takes one of: agents, adapter, always, off.\n"));
    expect(run("config", "set", "keep-awake", "adapter")).toEqual(ok("Set keep-awake to adapter for you.\n"));
    expect(run("config", "get", "keep-awake")).toEqual(ok("adapter (user)\n"));
    expect(run("config", "set", "agents.max", "2", "--project", "default")).toEqual(
      refused("agents.max cannot be set for a project: only for the user.\n"),
    );
    expect(run("config", "get", "agents.max")).toEqual(ok("3 (user)\n"));
  });

  it("sets a repository's worktree set-up command, saying it runs unconfined, and only for a repository", () => {
    expect(run("config", "set", "worktree.setup", "cp \"$SAMEBOARD_CHECKOUT/.env\" . && npm ci", "--repo", "acme/demo")).toEqual(
      ok('Set worktree.setup to cp "$SAMEBOARD_CHECKOUT/.env" . && npm ci for repository acme/demo.\nThe command runs in each new worktree of the repository, unconfined, with your own permissions.\n'),
    );
    expect(run("config", "get", "worktree.setup", "--repo", "acme/demo")).toEqual(ok('cp "$SAMEBOARD_CHECKOUT/.env" . && npm ci (repository acme/demo)\n'));
    expect(run("config", "set", "worktree.setup", "npm ci")).toEqual(refused("worktree.setup cannot be set for a user: only for a repository.\n"));
  });

  it("sets, reads, lists and unsets a value for a repository, named in lower case", () => {
    expect(run("config", "set", "model", "opus", "--repo", "Acme/Demo")).toEqual(ok("Set model to opus for repository acme/demo.\n"));
    expect(run("config", "list", "--repo", "acme/demo")).toEqual(ok("model                    opus                         repository acme/demo\nplan.approval            when-needed                  default\nrules                    none                         default\nci.nudges                3                            default\nreview.comments          on                           default\nreview.conflicts         off                          default\nreview.handback-checks   off                          default\nmerge.checks-time-limit  30                           default\nmerge.method             merge                        default\nworktree.base            the remote's default branch  default\nworktree.setup           none                         default\npermissions              confined                     default\npermissions.hosts        none added                   default\npermissions.read         none added                   default\npermissions.write        none added                   default\npermissions.mcp-servers  none                         default\n"));
    expect(run("config", "set", "merge.method", "squash", "--repo", "acme/demo")).toEqual(ok("Set merge.method to squash for repository acme/demo.\n"));
    expect(run("config", "get", "merge.method", "--repo", "acme/demo")).toEqual(ok("squash (repository acme/demo)\n"));
    expect(run("config", "set", "merge.method", "fast", "--repo", "acme/demo")).toEqual(refused("merge.method takes one of: merge, squash, rebase.\n"));
    expect(run("config", "set", "merge.method", "squash")).toEqual(refused("merge.method cannot be set for a user: only for a repository.\n"));
    expect(run("config", "get", "model", "--repo", "acme/demo")).toEqual(ok("opus (repository acme/demo)\n"));
    expect(run("config", "get", "model")).toEqual(ok("Claude Code's default (default)\n"));
    expect(run("config", "unset", "model", "--repo", "acme/demo")).toEqual(ok("Unset model for repository acme/demo.\n"));
    expect(run("config", "get", "model", "--repo", "acme/demo")).toEqual(ok("Claude Code's default (default)\n"));
  });

  it("refuses a repository that is no owner/repo, an option with no repository level, and --repo with --project", () => {
    expect(run("config", "set", "model", "x", "--repo", "not-a-name")).toEqual(
      refused('"not-a-name" is not a GitHub repository: give it as owner/repo, e.g. acme/demo.\n'),
    );
    expect(run("config", "set", "model.builder", "x", "--repo", "acme/demo")).toEqual(
      refused("model.builder cannot be set for a repository: only for the user.\n"),
    );
    expect(run("config", "list", "--repo", "acme/demo", "--project", "default")).toEqual(
      refused("Give --repo or --project, not both: a value is set at one level.\n"),
    );
  });

  it("takes a choice from its list only, and shows it as typed", () => {
    expect(run("config", "set", "page.conversation-order", "sideways")).toEqual(
      refused("page.conversation-order takes one of: newest, oldest.\n"),
    );
    expect(run("config", "set", "page.conversation-order", "oldest")).toEqual(ok("Set page.conversation-order to oldest for you.\n"));
    expect(run("config", "get", "page.conversation-order")).toEqual(ok("oldest (user)\n"));
    expect(run("config", "unset", "page.conversation-order")).toEqual(ok("Unset page.conversation-order for you.\n"));
    expect(run("config", "get", "page.conversation-order")).toEqual(ok("newest (default)\n"));
  });

  it("unsets a value: the next level's acts", () => {
    run("config", "set", "model", "sonnet");
    run("config", "set", "model", "opus", "--project", "default");
    expect(run("config", "unset", "model", "--project", "default")).toEqual(ok("Unset model for project default.\n"));
    expect(run("config", "get", "model", "--project", "default")).toEqual(ok("sonnet (user)\n"));
    expect(run("config", "unset", "model")).toEqual(ok("Unset model for you.\n"));
    expect(run("config", "unset", "model")).toEqual(ok("model was not set for you.\n"));
    expect(run("config", "get", "model")).toEqual(ok("Claude Code's default (default)\n"));
  });
});
