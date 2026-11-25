#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createTask, listOpenAsks, listTasks, openDatabase } from "./core/index.js";
import { startDaemon } from "./daemon/index.js";

const USAGE = `Usage:
  switch create "<description>"   Create a task
  switch tasks                    List tasks
  switch asks                     List the questions agents are waiting on
  switch daemon                   Run agents on Ready tasks (until Ctrl-C)
`;

const MAX_DESCRIPTION = 60;

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  return flat.length > MAX_DESCRIPTION ? flat.slice(0, MAX_DESCRIPTION - 1) + "…" : flat;
}

async function main(argv: string[]): Promise<number> {
  let positionals: string[];
  let help: boolean;
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { help: { type: "boolean", short: "h" } },
    });
    positionals = parsed.positionals;
    help = parsed.values.help === true;
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n${USAGE}`);
    return 1;
  }

  const [command, ...rest] = positionals;
  if (command === undefined || help) {
    process.stdout.write(USAGE);
    return 0;
  }

  if (command === "create") {
    const description = rest.join(" ");
    if (description.trim() === "") {
      process.stderr.write("A task description is required: switch create \"<description>\"\n");
      return 1;
    }
    const db = openDatabase();
    const task = createTask(db, description);
    db.close();
    process.stdout.write(`Created task ${task.id} (${task.state})\n`);
    return 0;
  }

  if (command === "tasks") {
    const db = openDatabase();
    const tasks = listTasks(db);
    db.close();
    if (tasks.length === 0) {
      process.stdout.write("No tasks.\n");
      return 0;
    }
    const idWidth = Math.max(...tasks.map((t) => String(t.id).length));
    const stateWidth = Math.max(...tasks.map((t) => t.state.length));
    for (const t of tasks) {
      const reason = t.state === "failed" && t.failureReason ? `  (${t.failureReason})` : "";
      process.stdout.write(
        `${String(t.id).padStart(idWidth)}  ${t.state.padEnd(stateWidth)}  ${oneLine(t.description)}${reason}\n`,
      );
    }
    return 0;
  }

  if (command === "asks") {
    const db = openDatabase();
    const asks = listOpenAsks(db);
    db.close();
    if (asks.length === 0) {
      process.stdout.write("No open asks.\n");
      return 0;
    }
    const entries = asks.map((a) => {
      const question = a.question.replace(/^(?=.)/gm, "    ");
      return `Ask ${a.id} · task ${a.taskId} · ${oneLine(a.taskDescription)}\n${question}\n`;
    });
    process.stdout.write(entries.join("\n"));
    return 0;
  }

  if (command === "daemon") {
    const started = await startDaemon();
    if ("alreadyRunning" in started) {
      process.stderr.write(`A daemon is already running (pid ${started.alreadyRunning}).\n`);
      return 1;
    }
    const { daemon } = started;
    await new Promise<void>((resolve) => {
      const stop = () => void daemon.stop().then(resolve);
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }

  process.stderr.write(`Unknown command: ${command}\n${USAGE}`);
  return 1;
}

process.exitCode = await main(process.argv.slice(2));
