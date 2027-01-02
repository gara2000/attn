// Every text sameboard writes to an agent besides its instructions (instructions.ts):
// the prompts of resumed and retried runs, the answers sameboard gives itself, and the
// lines over the developer's messages; and the reason of a dismissal too long to write inline.
import { firstLine } from "./notify.js";
import { attachmentKindName, sizeText, type Attachment } from "../core/index.js";
import { HELD_LINE_START, NO_ASK_HELD_LINE_START, STOP_HELD_LINE_START } from "../core/index.js";
import { COLD_WAKE_MS, SEND_BACKS, commitLink, MAX_LAST_ANSWER, MAX_REPLY, pullRequestName, REPLY_FOOTER, type ConversationLimit, type FreshWake, type LastLeadAnswer, type LeadEvent, type SentBackAsk, type LeftAskWords, type ToldThread } from "../core/index.js";

/** The line that names an entry's attachments where the entry is given as text: after its body, never showing them. */
export function attachedLine(attachments: readonly Pick<Attachment, "name" | "kind" | "size">[]): string {
  return `Attached: ${attachments.map((a) => `${quotedName(a.name)} (${attachmentKindName(a.kind)}, ${sizeText(a.size)})`).join("; ")}`;
}

/** An attachment's name as any text sameboard writes quotes it: a name is the sender's, so control characters become spaces and it is quoted (JSON), so it can neither break the line nor pass for another attachment or for sameboard's own text. */
export function quotedName(name: string): string {
  return JSON.stringify(name.replace(/[\p{Cc}\u2028\u2029]/gu, " "));
}

/** An entry's body followed by the line naming its attachments, when it has any; the body alone otherwise. */
export function withAttached(body: string, attachments: readonly Pick<Attachment, "name" | "kind" | "size">[] | undefined): string {
  return attachments === undefined || attachments.length === 0 ? body : `${body}\n${attachedLine(attachments)}`;
}

/** The text of an ask's notification, which shows only its first line, cut: with attachments, the mention (a count) comes first so the cut never takes it. */
export function askNotification(question: string, attachments: readonly Pick<Attachment, "name" | "kind" | "size">[] | undefined): string {
  if (attachments === undefined || attachments.length === 0) return question;
  return `(${attachments.length} attached) ${firstLine(question)}`;
}

/** The prompt of a task's first run: its description, under its title when it has one, which may say what the description does not repeat. */
export function firstPrompt(task: { title: string | null; description: string }): string {
  return task.title === null ? task.description : `${task.title}\n\n${task.description}`;
}

/** The sentences the plan step understands (blocks/plan.ts), added by the `plan.approval` setting. */
export const PLAN_NEEDS_APPROVAL = "The plan needs approval.";
export const PLAN_APPROVED_IN_ADVANCE = "The plan is approved in advance.";

/**
 * The sentence that follows a first prompt's description for the `plan.approval` value
 * that acts: none for `when-needed`, and none when the title or the description already
 * says either sentence, which then wins.
 */
export function planApprovalLine(rule: string, task: { title: string | null; description: string }): string | undefined {
  const line = rule === "always" ? PLAN_NEEDS_APPROVAL : rule === "never" ? PLAN_APPROVED_IN_ADVANCE : undefined;
  if (line === undefined) return undefined;
  const said = `${task.title ?? ""}\n${task.description}`.toLowerCase();
  const already = [PLAN_NEEDS_APPROVAL, PLAN_APPROVED_IN_ADVANCE].some((s) => said.includes(s.slice(0, -1).toLowerCase()));
  return already ? undefined : line;
}

/**
 * The line a confined agent's first prompt ends with (ADR 0013, m5): what to do when a
 * host or a path is refused, Claude Code's own advice included.
 */
export const CONFINED_LINE =
  'You run confined. When a host or a path you need is refused, ask for it by name with `ask`; Claude Code\'s advice "ask the user to add the directory with /add-dir" means the same thing here.';

/**
 * The line a first prompt ends with when the task's branch starts from the branch its
 * repository's `worktree.base` names: `gh pr create` would target the default branch.
 */
export function baseBranchLine(branch: string): string {
  return `This task's branch starts from \`${branch}\`, not the repository's default branch: open its pull request against it (\`gh pr create --base ${branch}\`), and merge \`origin/${branch}\` in where the routine says to merge the base branch.`;
}

/**
 * The line that follows it when the task was created in a subdirectory of its repository:
 * a confined agent starts at its worktree's root, where git works, and is told where its task is.
 */
export function subdirectoryLine(subdirectory: string): string {
  return `This task was created in the subdirectory \`${subdirectory}/\` of the repository; you start at the repository's root, where git works, so that subdirectory is where the task's work is.`;
}

// The prompt of a resumed run: the question the agent asked, then the developer's answer.
export function resumePrompt(question: string, answer: string): string {
  return `You asked the developer:

${question}

The developer answered:

${answer}

Continue the task with this answer. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;
}

// The prompt of a run resumed with an answer its task's lead wrote (answer_task; ADR 0010,
// decision 11): the line over the answer says it is the lead's, not the developer's.
export function leadAnswerPrompt(question: string, answer: string, lead: { id: number; project: string }): string {
  return `You asked the developer:

${question}

Your lead answered, not the developer. The lead is task ${lead.project}#${lead.id}, the agent that scoped this work with the developer and answers from what was agreed; what it could not answer it passes on to the developer:

${answer}

Continue the task with this answer. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;
}

// The prompt of a retried run, which resumes the session of a run that failed.
export const RETRY_PROMPT = `Your previous run on this task was interrupted before you handed it back. Look at what is already done, then continue the task. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// The prompt of a run started again after its last request failed on a network error (task 435).
export const NETWORK_RETRY_PROMPT = `Your last request failed on a network error, and sameboard started you again. Look at the conversation: if an event or an answer was not yet dealt with, deal with it; if the work is not finished, continue it. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// A time a hold ends, as the developer reads it: the machine's local time, `06:00` on the
// day of `now`, else with its day (`Fri 18 Dec 06:00`).
export function holdTime(iso: string, now: Date = new Date()): string {
  const t = new Date(iso);
  const hm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  if (t.toDateString() === now.toDateString()) return hm;
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][t.getDay()];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][t.getMonth()];
  return `${day} ${t.getDate()} ${month} ${hm}`;
}

// What a hold is, in the one wording every place shows it (task show, sameboard status, sameboard usage,
// the page): `Held: 5-hour limit reached, resumes after 06:00`.
export function heldLine(hold: { name: string; until: string }, now: Date = new Date()): string {
  return `${HELD_LINE_START}${hold.name} limit reached, resumes after ${holdTime(hold.until, now)}`;
}

// The line sameboard writes in the conversation of a task whose agent stopped without asking while
// every start is held: resumed after the hold, with NO_ASK_PROMPT. A level of a window's
// thresholds (`turns`, `stop`) is said as such, since no limit was reached.
export function noAskHeldLine(hold: { kind?: string; name: string; until: string }, now: Date = new Date()): string {
  const why = hold.kind === "turns" || hold.kind === "stop" ? `${hold.name} window at its threshold` : `${hold.name} limit reached`;
  return `${NO_ASK_HELD_LINE_START} (${why}); sameboard resumes it after ${holdTime(hold.until, now)}.`;
}

// The notification of a new hold, told once (the event \`hold\`).
export function holdNotification(hold: { name: string; until: string }, now: Date = new Date()): { title: string; message: string } {
  return {
    title: `sameboard — ${hold.name} limit reached`,
    message: `No task starts until ${holdTime(hold.until, now)}; held tasks resume by themselves then.`,
  };
}

// What a threshold hold is, in the one wording every place shows it (task show, sameboard status,
// sameboard usage, the page), with the window's share now (`holdShare`), when known:
// `Held: 5-hour at 92%, starts after 14:00`. Said only of tasks never started.
export function thresholdLine(hold: { name: string; until: string }, share: number | undefined, now: Date = new Date()): string {
  const at = share === undefined ? "" : ` at ${share}%`;
  return `${HELD_LINE_START}${hold.name}${at}, starts after ${holdTime(hold.until, now)}`;
}

// What a hold of the levels 2 and 3 of a window's thresholds is (task 345), in the one wording
// every place shows it, with the window's share now when known: `Held: 5-hour at 92%, resumes
// after 14:00` (\`turns\`), `Held: 5-hour at 96%, stopped until 14:00` (\`stop\`).
export function levelLine(hold: { kind: "turns" | "stop"; name: string; until: string }, share: number | undefined, now: Date = new Date()): string {
  const at = share === undefined ? "" : ` at ${share}%`;
  const what = hold.kind === "stop" ? "stopped until" : "resumes after";
  return `${HELD_LINE_START}${hold.name}${at}, ${what} ${holdTime(hold.until, now)}`;
}

// The line sameboard writes in the conversation of a task whose agent the \`stop\` level stopped
// (STOP_HELD_LINE_START first): `Held: stopped at 96% of the 5-hour window, resumes after 14:00`.
export function stoppedLine(hold: { name: string; until: string }, share: number | undefined, now: Date = new Date()): string {
  const at = share === undefined ? `the threshold of the ${hold.name} window` : `${share}% of the ${hold.name} window`;
  return `${STOP_HELD_LINE_START}${at}, resumes after ${holdTime(hold.until, now)}`;
}

// The line of whichever hold a place shows (\`shownHold\`): a limit's (\`heldLine\`) or a level's of a window's thresholds.
export function holdText(hold: { kind: "limit" | "threshold" | "turns" | "stop"; name: string; until: string }, share: number | undefined, now: Date = new Date()): string {
  if (hold.kind === "threshold") return thresholdLine(hold, share, now);
  if (hold.kind === "turns" || hold.kind === "stop") return levelLine({ ...hold, kind: hold.kind }, share, now);
  return heldLine(hold, now);
}

// The notification of a new threshold hold, told once (the event \`hold\`).
export function thresholdNotification(hold: { name: string; until: string }, share: number | undefined, now: Date = new Date()): { title: string; message: string } {
  return {
    title: `sameboard — ${hold.name} window${share === undefined ? "" : ` at ${share}%`}`,
    message: `No new task starts until ${holdTime(hold.until, now)}; answers and retries go on.`,
  };
}

// The notifications of the paired phone, the event \`phone\`: Telegram refused the bot's token or accepts it again (task 355);
// another program has read the bot's updates for a lasting while, or no longer does; Telegram has refused the asks sent to the
// paired chat for a lasting while, or accepts one again (task 359).
export function phoneNotification(state: "stopped" | "working" | "conflict" | "conflict-ended" | "sends-refused" | "sends-accepted"): { title: string; message: string } {
  switch (state) {
    case "stopped":
      return {
        title: "sameboard — the phone no longer gets the asks",
        message: "Telegram refused the bot's token. sameboard checks it again every 5 minutes; if it was revoked, run sameboard phone remove, then sameboard phone pair.",
      };
    case "working":
      return { title: "sameboard — the phone works again", message: "Telegram accepts the bot's token again: the asks reach the phone." };
    case "conflict":
      return {
        title: "sameboard — the phone's answers may not reach sameboard",
        message: "Another program reads this bot's updates (Telegram answers 409): another sameboard daemon or client using the bot's token. Stop it; sameboard phone status says since when.",
      };
    case "conflict-ended":
      return { title: "sameboard — the phone works again", message: "No other program reads this bot's updates any more: the phone's answers reach sameboard." };
    case "sends-refused":
      return {
        title: "sameboard — the phone no longer gets the asks",
        message: "Telegram refuses the asks sent to the paired chat (it may have blocked the bot). Unblock the bot, or run sameboard phone pair again.",
      };
    case "sends-accepted":
      return { title: "sameboard — the phone works again", message: "Telegram accepts the asks sent to the paired chat again." };
  }
}

// The notification of a new hold of the levels 2 and 3 of a window's thresholds, told once (the event \`hold\`).
export function levelNotification(hold: { kind: "turns" | "stop"; name: string; until: string }, share: number | undefined, now: Date = new Date()): { title: string; message: string } {
  const until = holdTime(hold.until, now);
  return {
    title: `sameboard — ${hold.name} window${share === undefined ? "" : ` at ${share}%`}`,
    message:
      hold.kind === "stop"
        ? `Every agent at work is stopped, and no task starts or resumes until ${until}; stopped and held tasks resume by themselves then.`
        : `No task starts or resumes until ${until}; agents at work finish their turn, and held tasks resume by themselves then.`,
  };
}

// The paragraph that opens the prompt of a run resumed after a hold on a limit, before the
// answer it carries, if any.
export const HELD_PARAGRAPH = `Your previous run on this task was stopped by the Claude subscription's usage limit, not by anything you did; the limit has reset and sameboard resumed you.`;

// The paragraph that opens the prompt of a run resumed after the \`stop\` level of a window's
// thresholds stopped it (task 345), before the answer it carries, if any.
export const STOPPED_PARAGRAPH = `Your previous run on this task was stopped by sameboard, not by anything you did: the Claude subscription's usage reached the share at which the developer asked sameboard to stop every agent. The usage window has reset and sameboard resumed you.`;

// The prompt of a run resumed after the \`stop\` level stopped it, carrying no answer.
export const STOPPED_RESUME_PROMPT = `${STOPPED_PARAGRAPH} Look at what is already done, then continue the task where you left off. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// The prompt of a run resumed after a hold on a limit, carrying no answer.
export const HELD_RESUME_PROMPT = `${HELD_PARAGRAPH} Look at what is already done, then continue the task where you left off. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// The prompt of the run sameboard starts itself when the agent ended its turn without asking.
export const NO_ASK_PROMPT = `Your turn ended without a call to the \`ask\` tool, so the developer was told nothing and sameboard resumed you. If the work is not finished, continue it. If you were waiting for something (a background command, a check), wait for it inside your turn. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;

// How every answer sameboard writes itself begins (the CI nudge, the resolution of conflicts). The
// store marks such an answer only by this text, so it is also how one is recognised.
export const AUTOMATIC_ANSWER_START = "Automatic (sameboard), not written by the developer:";

// How such an answer began before the rename to attn. Old conversations stay in the store,
// so it is recognised for good.
export const OLD_AUTOMATIC_ANSWER_START = "Automatic (Switch), not written by the developer:";

// How such an answer began before the rename to sameboard, recognised for good as well.
export const PREVIOUS_AUTOMATIC_ANSWER_START = "Automatic (attn), not written by the developer:";

/** Whether an ask's answer was written by sameboard itself, not by the developer: any start, new or old. */
export function isAutomaticAnswer(answer: string): boolean {
  return [AUTOMATIC_ANSWER_START, PREVIOUS_AUTOMATIC_ANSWER_START, OLD_AUTOMATIC_ANSWER_START].some((start) => answer.startsWith(start));
}

// The answer sameboard itself gives to a task's open ask when a check failed on its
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

Read the failed checks' logs with the tool \`check_log\`, which fetches them for you (\`gh run view --log-failed\` cannot reach the logs' host when you run confined), fix the cause on the same branch and push. Other checks may still have been running when this was sent, and you will not be told again about this commit, so wait for all of them to finish and fix every failure. Then report again with \`ask\`. This is automatic nudge ${nudge} of ${max} for this pull request${nudge >= max ? ": there will be no other, so if CI still fails, say so in your ask" : ""}.`;
}

// A text quoted line by line, under a numbered item.
const quoted = (text: string): string =>
  text
    .split("\n")
    .map((line) => `   > ${line}`.trimEnd())
    .join("\n");

// Where a thread is: its file and line, or its file alone.
function threadPlace(thread: ToldThread): string {
  if (thread.line === null) return `${thread.path}, on the whole file (no line)`;
  return `${thread.path}, line ${thread.line}${thread.outdated ? " (since changed, outdated)" : ""}`;
}

/** The line standing in a thread for a comment whose author may not write to the repository: neither its author, its text nor its number (task 371). */
export const HELD_BACK_COMMENT = "   (a comment held back by sameboard: its author cannot write to this repository)";

// How one comment of a thread is shown in the answer: its author and number (what
// `reply_comment` takes), or sameboard's own reply, and whether it is new, then its text quoted;
// a held-back comment is one line alone.
function commentText(c: ToldThread["comments"][number]): string {
  if ("heldBack" in c) return HELD_BACK_COMMENT;
  const heading = c.posted ? "   sameboard, your reply (earlier in the thread):" : `   ${c.author}, comment ${c.githubId} (${c.isNew ? "new" : "earlier in the thread"}):`;
  return `${heading}\n${quoted(c.body)}`;
}

/** How the agent is told to handle the comments of `reviewCommentsAnswer`, in order (slice 3 of main#248, criterion 5). */
export const REVIEW_COMMENTS_STEPS = `Handle them in this order:
1. Assess each new comment before acting: is it relevant to this pull request, and does it ask for a change, ask a question, or neither?
2. Where a comment is relevant and asks for a change, make the change on the same branch, run the checks and push.
3. Reply to every new comment with the tool \`reply_comment\`, giving the comment's number shown below, whether you addressed it or not: say what you changed, or answer the question, or say that the comment is irrelevant or that you intentionally do not address it, and why. Reply only with \`reply_comment\`: a reply sameboard did not post comes back to you as a new comment.
4. Keep each reply to one or two sentences (at most ${MAX_REPLY} characters); sameboard adds the line \`${REPLY_FOOTER}\` under it.
5. Then report again with \`ask\`, naming comment by comment what you did, and any reply GitHub refused.`;

// The answer sameboard itself gives to a task's open ask when comments were left on the lines
// and files of its pull request on GitHub (main#248): each thread with a new comment, its
// earlier comments too, sameboard's own replies shown as such, and how to handle and answer them
// (slice 3). Its first line says the developer did not write it.
export function reviewCommentsAnswer(url: string, threads: ToldThread[]): string {
  const count = threads.reduce((n, t) => n + t.comments.filter((c) => !("heldBack" in c) && c.isNew).length, 0);
  const list = threads
    .map((thread, i) => `${i + 1}. ${threadPlace(thread)}:\n${thread.comments.map(commentText).join("\n")}`)
    .join("\n\n");
  return `${AUTOMATIC_ANSWER_START} ${count === 1 ? "a new comment was" : `${count} new comments were`} left on ${url} on GitHub, on its lines and files.

${REVIEW_COMMENTS_STEPS}

${list}`;
}

// Why the approval of a human task's pull request is dismissed when it conflicts with its
// base at the head of its queue: no agent is sent, the developer resolves it (slice F of
// human-tasks#362). `name` is the pull request's name.
export const humanConflictReason = (name: string, head: string): string =>
  `${name} conflicts with its base at ${head.slice(0, 7)}, and its task is yours: merge the base in yourself, then approve again`;

// The answer sameboard itself gives to the task's open ask when its pull request, not approved,
// conflicts with its base and `review.conflicts` is on (task 412): merge the base in and hand back.
export function conflictAnswer(url: string, head: string, base: string): string {
  return `${AUTOMATIC_ANSWER_START} ${url} conflicts with its base branch ${base} at commit ${head.slice(0, 7)}.

Merge the base branch into your branch: \`git fetch origin\`, then \`git merge origin/${base}\`. Resolve the conflicts keeping both sides' intent, and change nothing else. Run the repository's checks, push, wait for the pull request's checks, then hand back with \`ask\`, kind \`handback\`, saying how you resolved each conflict. If you cannot resolve it, push nothing and say so with \`ask\`.`;
}

// The answer sameboard itself gives to the task's open ask when its approved pull request
// conflicts with its base at the head of its merge queue (ADR 0009, task 103): resolve
// it as one merge commit and hand back. Its first line says the developer did not write it.
export function resolutionAnswer(url: string, approved: string, base: string): string {
  const commit = approved.slice(0, 7);
  return `${AUTOMATIC_ANSWER_START} the developer approved ${url} at commit ${commit} and it is next to merge, but it conflicts with its base branch ${base}.

Merge the base branch into your branch as exactly one merge commit on top of ${commit}: \`git fetch origin\`, then \`git merge origin/${base}\`, with no other commit before or after it (no rebase, no squash, no separate fix-up commit: if a check fails because of the merge, amend the merge commit before pushing). Resolve the conflicts keeping both sides' intent, and change nothing else. Run the repository's checks, push, wait for the pull request's checks, then hand back with \`ask\`, kind \`handback\`, saying how you resolved each conflict. Sameboard then checks that the new head is one merge commit of ${base} on ${commit}, carries the approval to it and merges it once its checks are green; anything else dismisses the approval. This is the one attempt for this approval: if you cannot resolve it that way, push nothing and say so with \`ask\`.`;
}

// One event as a lead is told it: a task of its asked, the developer answered one
// themselves, one was merged, failed, or was closed or dropped by the developer.
function leadEventText(event: LeadEvent): string {
  const { slice, ask, answer } = event;
  const task = `${slice.project}#${slice.id} (${slice.title})`;
  const now = slice.state === "done" || slice.state === "dropped" ? "" : ` It is ${slice.state} now.`;
  switch (event.kind) {
    case "merged":
      return `${task} was merged (${event.merged.join(", ")}) and is Done. Read what was merged, revise the contracts of the slices that depend on it, then release those whose dependencies are all Done, as your routine says.`;
    case "closed":
      return `The developer closed ${task} as Done${event.merged.length === 0 ? ", with no pull request merged" : ` (merged: ${event.merged.join(", ")})`}.${now} Treat it as a merge: read what it delivered, revise the slices that depend on it, and release those whose dependencies are all Done.`;
    case "failed":
      return slice.state === "failed"
        ? `${task} failed: ${slice.failureReason ?? "no reason recorded"}. Read its conversation with \`task_read\` and report it to the developer with \`ask\` on your own task. Do not retry it: retrying is the developer's.`
        : `${task} failed, and was retried meanwhile.${now} Nothing to report.`;
    case "dropped":
      return `The developer dropped ${task}. Ask the developer with \`ask\` on your own task what to do with the slices that depend on it, if any.`;
    case "reopened":
      return `The developer reopened ${task}.${now} Its ask, if it has one, is with the developer: nothing to do but take it into account.`;
    case "passed":
      return `Sameboard passed ask ${ask === null ? "" : `${ask.label} (${ask.kind}) `}of ${task} on to the developer, since you left it after ${SEND_BACKS} send-backs. It is no longer yours: nothing to do but take it into account.`;
  }
  if (ask === null) return `${task}: ${event.kind}.${now}`;
  if (event.kind === "answered") {
    return `The developer answered ask ${ask.label} (${ask.kind}) of ${task} themselves${ask.passedAt === null ? "" : ", which you had passed on"}. Nothing to answer: take it into account, and correct the Brief if it changes what was agreed.

The ask:
${withAttached(ask.question, ask.attachments)}

The developer's answer:
${withAttached(answer ?? "", event.answerAttachments)}`;
  }
  const asked = `${task} asked, kind \`${ask.kind}\` (ask ${ask.label}):

${withAttached(ask.question, ask.attachments)}`;
  if (answer !== null) {
    const who = isAutomaticAnswer(answer) ? "sameboard itself" : "the developer";
    return `${asked}

It was answered meanwhile by ${who}, so there is nothing to answer: take it into account.

The answer:
${withAttached(answer, event.answerAttachments)}`;
  }
  if (ask.passedAt !== null) return `${asked}\n\nYou already passed it on to the developer: there is nothing to answer.`;
  if (slice.waitsToMerge) return `${asked}\n\nThe developer approved its pull request meanwhile, and it waits to merge: there is nothing to answer.`;
  if (slice.state !== "attention") return `${asked}\n\nThe task is ${slice.state} now and no longer waits for an answer: there is nothing to answer.`;
  return `${asked}

It waits for you: answer it with \`answer_task\` or pass it on with \`pass_to_developer\`, task ${slice.id}.`;
}

// The answer sameboard itself gives to a lead's open \`waiting\` ask when tasks it created
// asked (ADR 0010, decision 10): every event since it was last told, oldest first. Its
// first line says the developer did not write it.
// When its conversation is over its limit (`limit`, told once), a last paragraph says
// so, complete in itself: a running lead may still read the routine of its first run.
export function leadWakeAnswer(events: readonly LeadEvent[], limit?: ConversationLimit, fresh?: FreshWake): string {
  const n = events.length;
  const list = events.map((e, i) => `Event ${i + 1} of ${n}. ${leadEventText(e)}`).join("\n\n---\n\n");
  const first = `${AUTOMATIC_ANSWER_START} ${n === 1 ? "one event" : `${n} events`} on the tasks you lead since your last turn, oldest first.`;
  const last = "Handle each in order, as your routine says, then end your turn on `ask`, kind `waiting`, again.";
  // A fresh wake (`lead.wake-up`): its paragraph right after the first line, where `isFreshWake`
  // reads it, its last answers after the events, and never the limit's paragraph.
  if (fresh !== undefined) {
    return [first, freshSessionParagraph(fresh.brief), list, "---", lastAnswersText(fresh.lastAnswers), "---", last].join("\n\n");
  }
  const answer = `${first}

${list}

---

${last}`;
  return limit === undefined ? answer : `${answer}\n\n${conversationLimitParagraph(limit)}`;
}

/**
 * How the message of a side wake begins (task 498): what marks the entry, which answers nothing, as
 * sameboard's own wherever a conversation is shown, and as the side wake's for the run that gives it (`isSideWake`).
 */
export const SIDE_WAKE_START = `${AUTOMATIC_ANSWER_START} sameboard woke you for the tasks you lead while your own ask`;

/** Whether a conversation entry's text is a side wake's message (`sideWakeMessage`). */
export function isSideWake(body: string): boolean {
  return body.startsWith(SIDE_WAKE_START);
}

// What a lead reads when sameboard wakes it for its slices while its own `question` or `plan`
// (`label`) stays open (decisions 1 and 5 of the doc `Decision` of kaizen#434): that it is not the
// answer, the events as a wake words them, the asks it was told of and left (`sentBack`, task 499),
// and that it addresses every ask with it, then ends its turn without asking.
export function sideWakeMessage(label: string, events: readonly LeadEvent[], sentBack: readonly SentBackAsk[] = []): string {
  const n = events.length;
  const parts = [`${SIDE_WAKE_START} ${label} is still open. The developer has not answered it, and this is not its answer.`];
  if (n > 0) {
    const list = events.map((e, i) => `Event ${i + 1} of ${n}. ${leadEventText(e)}`).join("\n\n---\n\n");
    parts.push(`${n === 1 ? "One event" : `${n} events`} on the tasks you lead since your last turn, oldest first.`, list);
  }
  if (sentBack.length > 0) {
    const m = sentBack.length;
    parts.push(
      `${m === 1 ? "1 ask you were told of is" : `${m} asks you were told of are`} still with you, and you ended your turn without answering ${m === 1 ? "it" : "them"}:`,
      sentBack.map(sentBackText).join("\n\n"),
    );
  }
  return `${parts.join("\n\n")}

---

Address every ask with you before you come back, whether or not you were told of it before: answer it with \`answer_task\`, or pass it on with \`pass_to_developer\`, also when you need the developer's answer to your own ask first, saying so. Then end your turn without calling \`ask\`: your ask ${label} stays open, and any \`ask\` is refused until the developer answers it. This is the one case where you end a turn without \`ask\`.`;
}

// One ask a side wake sends the lead back for: which, of which task, and how many send-backs so far.
function sentBackText(a: SentBackAsk): string {
  const last = a.sentBack >= SEND_BACKS ? ": if you leave it again, sameboard passes it to the developer without your recommendation" : "";
  return `Ask ${a.label} of ${a.slice.project}#${a.slice.id} (${a.slice.title}), kind \`${a.kind}\`: sent back ${a.sentBack} of ${SEND_BACKS}${last}. Read it with \`task_read\` (part \`ask\`), task ${a.slice.id}.`;
}

/** The prompt of a side run started again after its message was taken: it still ends without asking. */
export function sideRetryPrompt(label: string): string {
  return `Sameboard woke you for the tasks you lead while your own ask ${label} is still open, and that run was interrupted. Look at the conversation: answer or pass on each ask you were told of and have not dealt with, then end your turn without calling \`ask\`: your ask ${label} stays open.`;
}

/** The line in a lead's conversation when sameboard wakes it for its slices beside its own open ask. */
export function sideWakeLine(label: string, events: readonly LeadEvent[], sentBack: readonly SentBackAsk[] = []): string {
  const counts = [
    events.length === 0 ? "" : events.length === 1 ? "1 event" : `${events.length} events`,
    sentBack.length === 0 ? "" : sentBack.length === 1 ? "1 ask sent back" : `${sentBack.length} asks sent back`,
  ].filter((c) => c !== "");
  return `Woken by sameboard for its slices (${counts.join(", ")}); its ask ${label} still waits for you`;
}

/** What sameboard writes when it passes on an ask a lead left after two send-backs (`passLeftAsks`, task 499). */
export const LEFT_ASK_WORDS: LeftAskWords = {
  recommendation: (lead, own) =>
    `Passed on by sameboard, not by its lead: lead ${lead.project}#${lead.id} was woken for this ask while it waited for your answer to its own ask ${own}, sent back for it twice, and left it each time. Its lead has not judged it.`,
  sliceLine: (ask, lead) => `Ask ${ask} passed on to you by sameboard: its lead ${lead.project}#${lead.id} left it after ${SEND_BACKS} send-backs`,
  leadLine: (ask, slice) => `Sameboard passed ask ${ask} of ${slice.project}#${slice.id} on to you: left after ${SEND_BACKS} send-backs`,
};

/** How the paragraph of a lead's wake that starts a new session begins: what marks such a wake, read by `isFreshWake`. */
export const FRESH_SESSION_START = "This wake-up starts a new session:";

// The paragraph of a lead's wake that starts a new session (`lead.wake-up` = `fresh-when-cold`),
// right after the answer's first line: `brief` is the number of its task doc `Brief`.
export function freshSessionParagraph(brief: number): string {
  return `${FRESH_SESSION_START} your last run ended more than ${COLD_WAKE_MS / 60_000} minutes ago and \`lead.wake-up\` is \`fresh-when-cold\`, so nothing of your earlier conversation is here. You are the lead of this task, which you already scoped: its slices exist, and you were waiting for them. What you knew is in your doc \`Brief\` (doc ${brief}): before you handle any event below, read it whole with \`doc_read\`, its last section \`In flight\` above all, and take it as what you decided. After the events comes your last answer to each task they name, with its entry number: to read what came after it, call \`task_read\` with \`after\` that number. Then handle the events as your routine says for a lead that waits for its slices, not from its first step. Before you end your turn, bring \`In flight\` up to date with \`doc_edit\`: your next wake-up may start a new session too.`;
}

// A last answer's text quoted, cut to MAX_LAST_ANSWER characters, saying so with the entry to read it whole.
function lastAnswerQuote(text: string, entry: number): string {
  const cut = text.length > MAX_LAST_ANSWER;
  const quote = (cut ? text.slice(0, MAX_LAST_ANSWER) : text).split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
  return cut ? `${quote}\n(cut at ${MAX_LAST_ANSWER} characters: read entry #${entry} whole with \`task_read\`)` : quote;
}

// The section of a fresh wake after its events: the lead's last answer to each task they name.
function lastAnswersText(answers: readonly LastLeadAnswer[]): string {
  const items = answers.map(({ slice, last }) => {
    const task = `${slice.project}#${slice.id} (${slice.title})`;
    if (last === null) return `${task}: you have not answered it yet.`;
    if (last.how === "answered") {
      return `${task}: you answered its ask ${last.ask} (entry #${last.entry})${last.verdict === null ? "" : `, verdict \`${last.verdict}\``}:\n${lastAnswerQuote(last.text, last.entry)}`;
    }
    const passed = `${task}: you passed its ask ${last.ask} on to the developer (entry #${last.entry}) with this recommendation:\n${lastAnswerQuote(last.text, last.entry)}`;
    if (last.developer === null) return `${passed}\nThe developer has not answered it yet.`;
    if (last.developer.told) return `${passed}\nThe developer answered (entry #${last.developer.entry}): their answer is in the events above.`;
    return `${passed}\nThe developer answered (entry #${last.developer.entry}):\n${lastAnswerQuote(last.developer.text, last.developer.entry)}`;
  });
  return `Your last answer to each task named above, written by an earlier session of yours:\n\n${items.join("\n\n")}`;
}

/**
 * Whether an ask's answer is a lead's wake that starts a new session: sameboard's own, with the
 * fresh-session paragraph as its second paragraph, there only (a slice's text quoted in an
 * event cannot stand for it). The store marks such a wake only by this text.
 */
export function isFreshWake(answer: string): boolean {
  return answer.startsWith(AUTOMATIC_ANSWER_START) && (answer.split("\n\n", 2)[1] ?? "").startsWith(FRESH_SESSION_START);
}

// The first line a lead's new session gets, from its wake's answer: the fresh-session
// paragraph first, then the answer's own first line, its events and the rest. Never
// `resumePrompt` (the new session asked nothing) nor `firstPrompt`.
export function freshWakePrompt(answer: string): string {
  const [first, paragraph, ...rest] = answer.split("\n\n");
  return [paragraph, first, ...rest].join("\n\n");
}

// The line in a lead's conversation saying its wake started a new session.
export function freshSessionLine(): string {
  return `Woken in a new session: its last run ended more than ${COLD_WAKE_MS / 60_000} minutes before and \`lead.wake-up\` is \`fresh-when-cold\`, so its earlier conversation is not resumed and it reads its doc \`Brief\` first.`;
}

// The paragraph that tells a lead its conversation is over its limit, after the events of its wake.
export function conversationLimitParagraph({ tokens, limit }: ConversationLimit): string {
  return `Your conversation has reached ${tokens} tokens, over the limit of ${limit} set for leads (\`lead.conversation-limit\`): at your next wake-up it will be renewed, replaced by a summary of itself, and what the summary drops is lost unless it is written down. You are told this once. In this run: handle the events above as usual; then bring your doc \`Brief\` and its last section, \`In flight\`, up to date with \`doc_edit\`, adding the section if it has none, so that they hold everything that is only in your conversation: what the developer said that the Brief lacks, what you told your slices that still holds, the asks you passed on and not yet answered, the slices released and what each waits for, and what you mean to do next; then end your turn on \`ask\`, kind \`waiting\`, as usual.`;
}

// The line in a lead's conversation saying it was told so.
export function conversationLimitLine({ tokens, limit }: ConversationLimit): string {
  return `Its conversation has reached ${tokens} tokens, over the limit of ${limit} (\`lead.conversation-limit\`): told with this wake-up to write down what is only in its conversation, as it will be renewed at its next wake-up.`;
}

// What the summary of a lead's conversation is asked to keep when sameboard renews it (D1 of
// lead-optimization#195): written after `/compact ` as the renewed run's first line.
export const RENEWAL_INSTRUCTIONS = `This summary replaces the conversation of a lead task of sameboard, which carries on from it and from its doc \`Brief\`. Copy word for word, each under a heading of its own: every ask the lead has open, and every ask it passed on to the developer that is not yet answered, each with its task and ask number; what the lead last wrote in the Brief's last section, \`In flight\`, as far as the conversation shows it; everything the developer said to the lead that the Brief does not hold yet; and every task (as project#number), pull request (with its link) and doc (with its number) named in the conversation, each with a few words on what it is. Then summarise the rest briefly.`;

// The first paragraph of a renewed lead's wake text, before its resumed prompt: `brief`
// is the number of its task doc `Brief`, null when it has none.
export function renewedParagraph(brief: number | null): string {
  const doc = brief === null ? "your doc `Brief` (`doc_list` names it)" : `your doc \`Brief\` (doc ${brief})`;
  return `Your conversation was renewed just before this message, as sameboard told you it would be: it is now a summary of itself, which may have dropped what only the conversation held. Before you answer anything, read ${doc} with \`doc_read\`, its last section \`In flight\` above all, then handle the events below as usual.`;
}

// The line in a lead's conversation saying it was renewed, from what size to what size.
export function renewedLine({ pre, post }: { pre: number; post: number }): string {
  return `Its conversation was renewed at this wake-up, replaced by a summary of itself (\`/compact\`): from ${pre} tokens to ${post}.`;
}

// The line in a lead's conversation saying its renewal failed.
export function renewalFailedLine(reason: string): string {
  return `Its conversation could not be renewed at this wake-up (\`/compact\`: ${reason}): it was woken with its events as usual, and sameboard tries again at its next wake-up.`;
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

/** How much of the diff outside the conflict a dismissal shows, in characters. */
export const OUTSIDE_DIFF_MAX = 3000;

// The reason of the dismissal of a resolution that differs from git's automatic merge
// of its parents outside the files git reports as conflicted (ADR 0009, decision 5):
// on its first line, which a notification shows, the files; then the merge commit's
// link, and the diff from git's merge to the resolution, cut at a line past
// OUTSIDE_DIFF_MAX characters with the command that shows all of it, in the repository.
export function outsideConflictReason(
  url: string,
  merge: string,
  difference: { tree: string; conflicted: string[]; outside: string[]; diff: string },
): string {
  const { tree, conflicted, outside, diff } = difference;
  const files = `${outside.length} file${outside.length === 1 ? "" : "s"}`;
  const where = conflicted.length === 0 ? "git merges cleanly" : `the conflicted files are ${conflicted.join(", ")}`;
  let shown = diff.trimEnd();
  let cut = "";
  if (shown.length > OUTSIDE_DIFF_MAX) {
    const end = shown.lastIndexOf("\n", OUTSIDE_DIFF_MAX);
    shown = shown.slice(0, end > 0 ? end : OUTSIDE_DIFF_MAX);
    cut = `\n… cut at ${OUTSIDE_DIFF_MAX} characters; all of it, in the task's repository: git diff ${tree} ${merge}`;
  }
  return (
    `the resolution of ${pullRequestName(url)} changes ${files} outside the conflict: ${outside.join(", ")}\n` +
    `Compared with git's own merge of its parents (${where}), merge commit ${commitLink(url, merge) ?? merge}:\n` +
    `${shown}${cut}`
  );
}

/** The title of the task `sameboard try` creates; an open task of this title in the repository is the one a second `sameboard try` names. */
export const TRY_TASK_TITLE = "First look at this repository";

/** The description of the task `sameboard try` creates: a first investigation, which changes nothing and ends with a doc and a hand-back. */
export const TRY_TASK_DESCRIPTION = `Take a first look at this repository, for someone who has never seen it.
Find out and say:
- what the repository is, and what it is for;
- how to build it and how to test it, and whether you ran them and what they printed;
- three things worth doing next, each in a line with the reason.
Change nothing in the repository.
Hand back a doc \`Findings\` with the answers, and ask the developer to check it.`;

/** Why a confined task failed: a server named in permissions.mcp-servers is not in the user scope of Claude Code's configuration. */
export function mcpServerMissing(names: readonly string[], file: string): string {
  const list = names.join(", ");
  return `MCP server${names.length > 1 ? "s" : ""} ${list} named in permissions.mcp-servers not found among the user-scope servers of ${file}; add ${names.length > 1 ? "them" : "it"} with claude mcp add --scope user, or remove ${names.length > 1 ? "them" : "it"} with sameboard config unset permissions.mcp-servers <name>; the agent was not started`;
}

/** Why a confined task failed: a named server is started by a package runner (`why`: runnerRefusal's words). */
export function mcpServerRunner(name: string, why: string): string {
  return `MCP server ${name} named in permissions.mcp-servers ${why}, or remove it from permissions.mcp-servers; the agent was not started`;
}

/** Why a confined task failed: a named server's definition points where a confined agent may write. */
export function mcpServerWritable(name: string, at: string): string {
  return `MCP server ${name} refers to ${at}, where a confined agent may write, and it would run outside the confinement; point it elsewhere or remove it from permissions.mcp-servers; the agent was not started`;
}

/** What the welcome and `sameboard try` say before a first agent runs (ADR 0013; slice H of business#118): three lines. */
export const CONFINEMENT_LINES = [
  "Agents run confined to their task's worktree: they cannot write elsewhere or read your private SSH keys, ~/.claude or your other projects.",
  "They can still reach GitHub with your login and the package registries (npm, PyPI, Go, RubyGems, crates.io); other hosts are refused.",
  'To change it: sameboard config set permissions full (you are asked to confirm what that means); see the guide, docs/guide/agents.md, "Agents run confined".',
];

export const confinementLines = (indent = ""): string => CONFINEMENT_LINES.map((l) => `${indent}${l}\n`).join("");

/** `sameboard doctor`'s texts on confinement. */
export const CONFINEMENT_OK = "OK, agents can run confined";
export const confinementMissing = (missing: string[]): string =>
  `cannot start here: ${missing.join(" and ")} not found. Confined tasks will fail rather than run unconfined; install them (on Debian or Ubuntu: sudo apt install bubblewrap socat) or choose sameboard config set permissions full`;
export const confinementBwrapFailed = (message: string): string =>
  `cannot start here: bwrap is installed but could not create its namespaces (${message}). Confined tasks will fail rather than run unconfined. On Ubuntu 24.04 and later: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0, or give bwrap an AppArmor profile; in Docker: --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined; or choose sameboard config set permissions full`;
export const confinementUnsupported = (platform: string): string =>
  `cannot start on ${platform}: Claude Code's sandbox runs on macOS and Linux. Confined tasks will fail rather than run unconfined`;
export const PERMISSIONS_FULL_WARNING =
  "your user level is full: agents run with every permission check off and no sandbox. To confine them again: sameboard config unset permissions";
export const SSH_NO_AGENT_WARNING =
  "this repository's remote is SSH but no SSH agent is running (SSH_AUTH_SOCK is not set): a confined agent cannot push or sign. Start an agent and add your key (ssh-add), or allow the key with permissions.read";

/**
 * A task's failure reason when its worktree's set-up command (`worktree.setup`) failed:
 * how, the command, and its last lines of output on one line (the whole output is in the task's log).
 */
export function setupFailed(
  command: string,
  result: { exit: number | null; signal: string | null; timedOut: boolean; lastLines: string },
): string {
  const how = result.timedOut
    ? "ran over its time limit and was killed"
    : result.exit !== null
      ? `failed (exit ${result.exit})`
      : result.signal !== null
        ? `was killed by ${result.signal}`
        : "could not start";
  const out = result.lastLines === "" ? ", with no output" : `: ${result.lastLines.split("\n").map((l) => l.trim()).filter((l) => l !== "").join(" | ")}`;
  return `set-up command ${how} (${command})${out}`;
}

// The line after an entry's text naming a PDF the developer attached, copied into the agent's
// own home, where its Read tool opens it (decision 2 of media-support#128 as applied): a PDF
// travels as a file, never in the message.
export function attachedPdfLine(name: string, path: string): string {
  return `Attached PDF ${quotedName(name)}: open it with your Read tool at ${path}`;
}

// The line after an entry's text naming an attachment that is not given: its file is absent
// (`missing`), or there and could not be read or copied. The text is delivered without it.
export function unreadableAttachmentLine(name: string, missing: boolean): string {
  return `Attached ${quotedName(name)} could not be read${missing ? ": its file is missing" : ""}, so it is not given to you.`;
}

// The line at the end of a run's first message naming the PDFs of earlier messages whose
// copies could not be made again in the agent's home for this run: the paths given for them
// in an earlier run no longer open.
export function lostPdfsLine(names: readonly string[]): string {
  return `The ${names.length === 1 ? "PDF" : "PDFs"} ${names.map(quotedName).join(", ")} you were given earlier could not be copied again for this run: the ${names.length === 1 ? "path" : "paths"} given for ${names.length === 1 ? "it" : "them"} no longer ${names.length === 1 ? "opens" : "open"}.`;
}
