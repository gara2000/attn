// How a routine's text is put together from blocks. A block is a step written once,
// used by every routine that names it, so it never says a step's number itself: the
// assembler numbers the steps and gives a block the numbers it refers to.

/** What a routine's texts are filled in with. */
export interface RoutineContext {
  /** The branch of the task's worktree. */
  branch: string;
  /** The number a block has in this routine; throws when the routine does not use it. */
  stepOf(block: Block): number;
}

export interface BlockContext extends RoutineContext {
  /** The number of the step after this one; throws when this is the last. */
  next(): number;
}

/** One step, without its number. Its further lines are indented by three spaces. */
export interface Block {
  name: string;
  text(context: BlockContext): string;
}

/** The blocks a routine uses, in order, between its own opening and closing text. */
export interface Routine {
  opening(context: RoutineContext): string;
  steps: Block[];
  closing(context: RoutineContext): string;
}

/** The text of a routine, for a task on `branch`. */
export function assembleRoutine(routine: Routine, branch: string): string {
  const { steps } = routine;
  const stepOf = (block: Block): number => {
    const index = steps.indexOf(block);
    if (index === -1) throw new Error(`the routine refers to the step "${block.name}", which it does not have`);
    return index + 1;
  };
  const context: RoutineContext = { branch, stepOf };
  const numbered = steps.map((block, index) => {
    const next = (): number => {
      if (index + 1 === steps.length) throw new Error(`the step "${block.name}" refers to the next step, but it is the last`);
      return index + 2;
    };
    return `${index + 1}. ${block.text({ ...context, next })}`;
  });
  return [routine.opening(context), numbered.join("\n"), routine.closing(context)].join("\n\n");
}
