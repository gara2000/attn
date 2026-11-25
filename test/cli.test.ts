import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askDeveloper, claimNextReadyTask, openDatabase } from "../src/core/index.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-cli-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, SWITCH_HOME: home },
    encoding: "utf8",
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

function ask(question: string): void {
  process.env.SWITCH_HOME = home;
  const db = openDatabase();
  const task = claimNextReadyTask(db)!;
  askDeveloper(db, task.id, question);
  db.close();
  delete process.env.SWITCH_HOME;
}

describe("cli", () => {
  it("creates a task", () => {
    expect(run("create", "fix the login bug")).toMatchObject({
      out: "Created task 1 (ready)\n",
      code: 0,
    });
  });

  it.each([[[]], [["   "]]])("refuses a missing or blank description %j", (args) => {
    const r = run("create", ...args);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/description is required/);
    expect(run("tasks").out).toBe("No tasks.\n");
  });

  it("says so when there are no tasks", () => {
    expect(run("tasks")).toMatchObject({ out: "No tasks.\n", code: 0 });
  });

  it("lists tasks with aligned columns", () => {
    run("create", "fix the login bug");
    run("create", "add dark mode");
    expect(run("tasks")).toMatchObject({
      out: "1  ready  fix the login bug\n2  ready  add dark mode\n",
      code: 0,
    });
  });

  it("cuts long descriptions to one line of about 60 characters", () => {
    run("create", "x".repeat(200));
    const line = run("tasks").out.trimEnd();
    expect(line.split("\n")).toHaveLength(1);
    expect(line.length).toBeLessThanOrEqual(75);
    expect(line.endsWith("…")).toBe(true);
  });

  it("shows the reason after the description of a failed task", () => {
    run("create", "fix the login bug");
    process.env.SWITCH_HOME = home;
    const db = openDatabase();
    db.exec("UPDATE tasks SET state = 'failed', failure_reason = 'exit code 1'");
    db.close();
    delete process.env.SWITCH_HOME;
    expect(run("tasks").out).toBe("1  failed  fix the login bug  (exit code 1)\n");
  });

  it("refuses to start a daemon when one is already running", () => {
    writeFileSync(join(home, "daemon.pid"), `${process.pid}\n`);
    const r = run("daemon");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already running/);
  });

  it("stops the daemon on SIGINT: exit 0, pid file removed", async () => {
    const child = spawn(process.execPath, [CLI, "daemon"], {
      env: { ...process.env, SWITCH_HOME: home },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    const pidFile = join(home, "daemon.pid");
    for (let i = 0; i < 250 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(pidFile)).toBe(true);
    child.kill("SIGINT");
    expect(await exited).toBe(0);
    expect(existsSync(pidFile)).toBe(false);
    expect(out).toMatch(/Started/);
    expect(out).toMatch(/Stopped/);
  });

  it.each([[[]], [["--help"]]])("prints usage for %j", (args) => {
    const r = run(...args);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/switch create/);
    expect(r.out).toMatch(/switch tasks/);
    expect(r.out).toMatch(/switch daemon/);
    expect(r.out).toMatch(/switch asks/);
    expect(r.out).toMatch(/switch answer <ask-id>/);
  });

  it("rejects unknown commands", () => {
    const r = run("nonsense");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^Unknown command: nonsense\n/);
    expect(r.err).toMatch(/Usage:/);
  });

  it("says so when there are no open asks", () => {
    expect(run("asks")).toMatchObject({ out: "No open asks.\n", code: 0 });
  });

  it("shows an ask's header and its full question indented, line breaks kept", () => {
    run("create", "pick a fruit");
    ask("Apples or pears?\n\nI need one before I go on.");
    expect(run("asks")).toMatchObject({
      out:
        "Ask 1 · task 1 · pick a fruit\n" +
        "    Apples or pears?\n" +
        "\n" +
        "    I need one before I go on.\n",
      code: 0,
    });
  });

  it("lists two asks oldest first", () => {
    run("create", "first task");
    run("create", "x".repeat(100));
    ask("one?");
    ask("two?");
    const out = run("asks").out;
    expect(out).toBe(
      "Ask 1 · task 1 · first task\n    one?\n\n" +
        `Ask 2 · task 2 · ${"x".repeat(59)}…\n    two?\n`,
    );
  });

  describe("answer", () => {
    it("answers an open ask, sets the task ready and drops it from asks", () => {
      run("create", "pick a fruit");
      ask("apples or pears?");
      expect(run("answer", "1", "pears")).toMatchObject({
        out: "Answered ask 1. Task 1 is ready for the agent.\n",
        err: "",
        code: 0,
      });
      expect(run("tasks").out).toBe("1  ready  pick a fruit\n");
      expect(run("asks").out).toBe("No open asks.\n");
    });

    it("refuses an ask already answered", () => {
      run("create", "x");
      ask("q");
      run("answer", "1", "pears");
      expect(run("answer", "1", "apples")).toMatchObject({
        out: "",
        err: "Ask 1 is already answered.\n",
        code: 1,
      });
    });

    it("refuses an unknown ask", () => {
      expect(run("answer", "7", "pears")).toMatchObject({
        out: "",
        err: "Ask 7 does not exist.\n",
        code: 1,
      });
    });

    it("refuses an ask whose task is not in attention", () => {
      run("create", "x");
      ask("q");
      process.env.SWITCH_HOME = home;
      const db = openDatabase();
      db.exec("UPDATE tasks SET state = 'failed'");
      db.close();
      delete process.env.SWITCH_HOME;
      expect(run("answer", "1", "pears")).toMatchObject({
        err: "Ask 1 cannot be answered: task 1 is failed, not attention.\n",
        code: 1,
      });
    });

    it("refuses an empty answer", () => {
      run("create", "x");
      ask("q");
      expect(run("answer", "1", "   ")).toMatchObject({
        err: "The answer is empty. Write what the agent should know.\n",
        code: 1,
      });
      expect(run("asks").out).toMatch(/^Ask 1/);
    });

    it.each([[[]], [["1"]], [["abc", "pears"]], [["0", "pears"]], [["1.5", "pears"]]])(
      "prints the command's usage for %j",
      (args) => {
        expect(run("answer", ...args)).toMatchObject({
          out: "",
          err: 'Usage: switch answer <ask-id> "<text>"\n',
          code: 1,
        });
      },
    );
  });
});
