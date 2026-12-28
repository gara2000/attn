// The decisions an agent attaches to an ask: what they may be, and the plain-text
// answer composed from the developer's choices. Nothing here needs Node.

/** One way to settle a decision. */
export interface DecisionOption {
  /** One line. */
  label: string;
  /** A few lines at most. */
  detail?: string;
}

/** One choice between named alternatives, attached to an ask. */
export interface Decision {
  /** One line. */
  title: string;
  options: DecisionOption[];
  /** The recommended option's number, counted from 1. Marked, never chosen by itself. */
  recommended?: number;
}

export const MAX_DECISIONS = 5;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
export const MAX_DETAIL_LINES = 5;

/** Decisions outside the limits; the message says which one and what to change. */
export class DecisionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionsError";
  }
}

/** Choices that do not fit the decisions of the question they answer. */
export class PicksError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PicksError";
  }
}

const LINE_BREAK = /[\r\n]/;

function oneLine(text: string, what: string): string {
  const trimmed = text.trim();
  if (trimmed === "") throw new DecisionsError(`${what} is empty: write one line.`);
  if (LINE_BREAK.test(trimmed)) throw new DecisionsError(`${what} has several lines: keep it to one.`);
  return trimmed;
}

/** The decisions as they are stored, trimmed; throws DecisionsError when one is outside the limits. */
export function checkDecisions(decisions: readonly Decision[]): Decision[] {
  if (decisions.length > MAX_DECISIONS) {
    throw new DecisionsError(`${decisions.length} decisions: an ask takes at most ${MAX_DECISIONS}. Keep the ones that matter most.`);
  }
  return decisions.map((decision, i) => {
    const name = `Decision ${i + 1}`;
    const title = oneLine(decision.title, `${name}: the title`);
    const count = decision.options.length;
    if (count < MIN_OPTIONS || count > MAX_OPTIONS) {
      throw new DecisionsError(`${name} has ${count} option${count === 1 ? "" : "s"}: give ${MIN_OPTIONS} to ${MAX_OPTIONS}.`);
    }
    const labels = new Set<string>();
    const options = decision.options.map((option, j): DecisionOption => {
      const which = `${name}, option ${j + 1}`;
      const label = oneLine(option.label, `${which}: the label`);
      if (labels.has(label)) throw new DecisionsError(`${which}: the label is the same as another option's. Make them different.`);
      labels.add(label);
      const detail = option.detail?.trim() ?? "";
      const lines = detail.split(/\r\n|[\r\n]/).length;
      if (lines > MAX_DETAIL_LINES) {
        throw new DecisionsError(`${which}: the detail has ${lines} lines, at most ${MAX_DETAIL_LINES}. Put the rest in the question or a doc.`);
      }
      return detail === "" ? { label } : { label, detail };
    });
    const { recommended } = decision;
    if (recommended === undefined) return { title, options };
    if (!Number.isInteger(recommended) || recommended < 1 || recommended > count) {
      throw new DecisionsError(`${name}: recommended is ${recommended}, but it is an option's number, 1 to ${count}. Leave it out to recommend none.`);
    }
    return { title, options, recommended };
  });
}

/**
 * Each decision's chosen option by number, in order, null for a decision left without
 * a choice (allowed only beside a comment, which then speaks for it); or the
 * recommended option of every one.
 */
export type Picks = readonly (number | null)[] | "recommended";

/**
 * The plain-text answer made from the developer's choices: one line per decision,
 * then the comment if there is one. A decision left without a choice has no line and
 * the others keep their numbers. Throws PicksError when the choices do not fit.
 */
export function composeAnswer(decisions: readonly Decision[], picks: Picks, comment = ""): string {
  if (decisions.length === 0) throw new PicksError("The question has no options to pick from. Answer it in words.");
  if (picks !== "recommended" && picks.length !== decisions.length) {
    throw new PicksError(
      `The question has ${decisions.length} decision${decisions.length === 1 ? "" : "s"}, but ${picks.length} ${picks.length === 1 ? "was" : "were"} picked. Give one option number per decision, in order.`,
    );
  }
  const said = comment.trim();
  if (picks !== "recommended" && picks.every((pick) => pick === null)) {
    throw new PicksError("No option is picked. Pick one per decision, or answer in words.");
  }
  const lines = decisions.flatMap((decision, i) => {
    const name = `Decision ${i + 1} (${decision.title})`;
    const pick = picks === "recommended" ? decision.recommended : picks[i];
    if (pick === undefined) throw new PicksError(`${name} has no recommended option. Pick each option by number, or answer in words.`);
    if (pick === null) {
      if (said === "") throw new PicksError(`${name} has no choice. Pick an option for it, or add a comment that says what you want instead.`);
      return [];
    }
    const option = decision.options[pick - 1];
    if (option === undefined) throw new PicksError(`${name} has no option ${pick}: its options are 1 to ${decision.options.length}.`);
    return [`${i + 1}. ${decision.title}: ${option.label}`];
  });
  return lines.join("\n") + (said === "" ? "" : `\n\nComment: ${said}`);
}

/**
 * The choices read back from an answer `composeAnswer` made: each decision's chosen option by
 * number, in order, null for a decision with no line of its own (left without a choice, or an
 * answer written in words). Only the lines before the comment are read, each matched exactly.
 */
export function readPicks(decisions: readonly Decision[], answer: string): (number | null)[] {
  const head = answer.split("\n\nComment: ")[0]!;
  const lines = new Set(head.split("\n").map((l) => l.trim()));
  return decisions.map((decision, i) => {
    const index = decision.options.findIndex((option) => lines.has(`${i + 1}. ${decision.title}: ${option.label}`));
    return index === -1 ? null : index + 1;
  });
}
