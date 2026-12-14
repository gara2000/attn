// The priority of a task: five levels, the one place that lists them, their order and
// the default. The store keeps the rank (1 to 5, 5 the highest, in the CHECK of schema
// step 42); everything outside the store speaks the names.

/** The levels, lowest first: a level's rank in the store is its position here plus one. */
export const PRIORITIES = ["lowest", "low", "medium", "high", "highest"] as const;

export type Priority = (typeof PRIORITIES)[number];

/** What a task has when none is given. */
export const DEFAULT_PRIORITY: Priority = "medium";

/** The rank of a level as the store keeps it, 1 (lowest) to 5 (highest). */
export function priorityRank(priority: Priority): number {
  return PRIORITIES.indexOf(priority) + 1;
}

/** The level of a stored rank. */
export function priorityOfRank(rank: number): Priority {
  const level = PRIORITIES[rank - 1];
  if (level === undefined) throw new Error(`No priority has the rank ${rank}.`);
  return level;
}

/** A level's name as shown: `High`. */
export function priorityLabel(priority: Priority): string {
  return priority.charAt(0).toUpperCase() + priority.slice(1);
}

export class UnknownPriorityError extends Error {
  constructor(given: string) {
    super(`"${given}" is not a priority: it is one of ${[...PRIORITIES].reverse().join(", ")}.`);
    this.name = "UnknownPriorityError";
  }
}

/** A level typed in lower case; anything else is refused naming the five. */
export function checkPriority(given: string): Priority {
  const found = PRIORITIES.find((p) => p === given);
  if (found === undefined) throw new UnknownPriorityError(given);
  return found;
}
