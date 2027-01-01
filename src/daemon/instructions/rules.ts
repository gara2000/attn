// The developer's rules (the setting `rules`, D3 of the Brief of rules-support#482): told
// after the base and the routine, at every run, read from the store at each launch. The
// agent is told the rules alone, not the level each comes from (P1).

/** The heading the rules come under, as the developer approved it (P1). */
export const RULES_HEADING =
  "**The developer's rules.** The developer set these rules for every agent working here. Follow each of them throughout the task, in everything you do and write, inside sameboard and outside it. Where one is stricter than the instructions above or the repository's own rules, it wins.";

/** The instructions with the rules after them, one `- <rule>` per line; the instructions themselves when there is none (m6). */
export function withRules(instructions: string, rules: readonly string[]): string {
  if (rules.length === 0) return instructions;
  return `${instructions}\n\n${RULES_HEADING}\n\n${rules.map((r) => `- ${r}`).join("\n")}`;
}
