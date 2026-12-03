// Every text Switch writes to an agent besides its instructions (instructions.ts):
// the prompts of resumed and retried runs, the answers Switch gives itself, and the
// lines over the developer's messages.

/** The prompt of a task's first run: its description, under its title when it has one, which may say what the description does not repeat. */
export function firstPrompt(task: { title: string | null; description: string }): string {
  return task.title === null ? task.description : `${task.title}\n\n${task.description}`;
}

// The prompt of a resumed run: the question the agent asked, then the developer's answer.
export function resumePrompt(question: string, answer: string): string {
  return `You asked the developer:

${question}

The developer answered:

${answer}

Continue the task with this answer. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;
}

// The prompt of a retried run, which resumes the session of a run that failed.
export const RETRY_PROMPT = `Your previous run on this task was interrupted before you handed it back. Look at what is already done, then continue the task. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// The prompt of the run Switch starts itself when the agent ended its turn without asking.
export const NO_ASK_PROMPT = `Your turn ended without a call to the \`ask\` tool, so the developer was told nothing and Switch resumed you. If the work is not finished, continue it. If you were waiting for something (a background command, a check), wait for it inside your turn. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// How every answer Switch writes itself begins (the CI and conflict nudges). The
// store marks such an answer only by this text, so it is also how one is recognised.
export const AUTOMATIC_ANSWER_START = "Automatic (Switch), not written by the developer:";

/** Whether an ask's answer was written by Switch itself, not by the developer. */
export function isAutomaticAnswer(answer: string): boolean {
  return answer.startsWith(AUTOMATIC_ANSWER_START);
}

// The answer Switch itself gives to a task's open ask when a check failed on its
// pull request (the CI nudge). Its first line says the developer did not write it.
export function ciFailureAnswer(
  url: string,
  head: string,
  checks: { name: string; link?: string }[],
  nudge: number,
  max: number,
): string {
  const list = checks.map((c) => `- ${c.name}${c.link ? `: ${c.link}` : ""}`).join("\n");
  return `${AUTOMATIC_ANSWER_START} CI failed on ${url} at commit ${head.slice(0, 7)}.

Failed checks:
${list}

Read the failing logs (\`gh pr checks ${url}\`, then \`gh run view <run id> --log-failed\`), fix the cause on the same branch and push. Other checks may still have been running when this was sent, and you will not be told again about this commit, so wait for all of them to finish and fix every failure. Then report again with \`ask\`. This is automatic nudge ${nudge} of ${max} for this pull request${nudge >= max ? ": there will be no other, so if CI still fails, say so in your ask" : ""}.`;
}

// The answer Switch itself gives when a pull request conflicts with its base (the
// conflict nudge), also naming the failed checks when some failed in the same round.
// Its first line says the developer did not write it.
export function conflictAnswer(
  url: string,
  head: string,
  checks: { name: string; link?: string }[],
  nudge: number,
  max: number,
): string {
  const failed =
    checks.length === 0
      ? ""
      : `\nChecks also failed on this commit:\n${checks.map((c) => `- ${c.name}${c.link ? `: ${c.link}` : ""}`).join("\n")}\nFix them too (\`gh pr checks ${url}\`, then \`gh run view <run id> --log-failed\`).\n`;
  return `${AUTOMATIC_ANSWER_START} ${url} has merge conflicts with its base branch, at commit ${head.slice(0, 7)}.
${failed}
Merge the base branch into your branch (\`git fetch\`, then \`git merge origin/<base>\`), resolve the conflicts keeping both sides' intent, run the repository's checks, and push. Then report again with \`ask\`. You will not be told again about this commit. This is automatic nudge ${nudge} of ${max} for this pull request${nudge >= max ? ": there will be no other, so if the conflicts remain, say so in your ask" : ""}.`;
}

// The fixed line over each message the developer sent as context (not an answer),
// whether it was kept from before the run or arrives while the agent works.
export const CONTEXT_MESSAGE_HEADING =
  "A message from the developer, sent while you work. It is not an answer to a question: take it into account from now on.";

// The fixed line over an urgent message (`task tell --now`), for which the agent's
// action was stopped. Claude Code tells the agent, as the stopped action's result,
// that the user rejected it and to wait: this says why, and to carry on.
export const URGENT_MESSAGE_HEADING =
  "An urgent message from the developer, who stopped your last action on purpose to give it to you. It is not an answer to a question. Read it before doing anything else, then carry on with the task in the light of it. Do not repeat the stopped action unless it still makes sense.";

// An urgent message as the agent gets it, its action having been stopped for it.
export function urgentMessage(body: string): string {
  return `${URGENT_MESSAGE_HEADING}\n\n${body}`;
}

// The fixed line over the message that resumes a task the developer paused
// (`task pause`): like an urgent one, it says why the last action was rejected. The
// run starts with it, so it also says again how a run must end.
export const PAUSE_MESSAGE_HEADING =
  "The developer paused your work on this task, stopping your last action on purpose, and now resumes it with the message that follows. It is not an answer to a question. Read it before doing anything else, then carry on with the task in the light of it. Do not repeat the stopped action unless it still makes sense. The same rules apply: the `ask` tool is the only way to reach the developer, and you must not end your turn without calling it.";

// The message that resumes a paused task, as the agent gets it.
export function pauseMessage(body: string): string {
  return `${PAUSE_MESSAGE_HEADING}\n\n${body}`;
}

// A context message as the agent gets it, on a line of its own after the run's
// prompt: the heading, then what the developer wrote.
export function contextMessage(body: string): string {
  return `${CONTEXT_MESSAGE_HEADING}\n\n${body}`;
}
