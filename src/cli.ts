#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createTask, listTasks, openDatabase } from "./core/index.js";

const USAGE = `Usage:
  switch create "<description>"   Create a task
  switch tasks                    List tasks
`;

const MAX_DESCRIPTION = 60;

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  return flat.length > MAX_DESCRIPTION ? flat.slice(0, MAX_DESCRIPTION - 1) + "…" : flat;
}

function main(argv: string[]): number {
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
      process.stdout.write(
        `${String(t.id).padStart(idWidth)}  ${t.state.padEnd(stateWidth)}  ${oneLine(t.description)}\n`,
      );
    }
    return 0;
  }

  process.stderr.write(`Unknown command: ${command}\n${USAGE}`);
  return 1;
}

process.exitCode = main(process.argv.slice(2));
