import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { addDoc, askDeveloper, closeTask, listOpenAsks, createTask, createTaskForAgent, getTask, openDatabase, tellTask, type OpenAsk } from "../src/core/index.js";
import { composeAnswer, type Decision } from "../src/core/decisions.js";
import {
  ASK_CHANGED,
  BUTTON_OUT_OF_DATE,
  COMMENT_NOT_SENT,
  commentKept,
  commentPrompt,
  COPY_OUT_OF_DATE,
  PICKS_NOT_SENT,
  PROMPT_OUT_OF_DATE,
  REPLY_WITH_COMMENT,
} from "../src/core/phone-answers.js";
import {
  askButtons,
  askMessages,
  editOf,
  pendingMarks,
  phoneAskRows,
  queueAskForPhone,
  recordCommentPrompt,
  recordPartSent,
  refreshOf,
  resendAsk,
  stagedOf,
  TELEGRAM_LIMIT,
  type AskFacts,
} from "../src/core/phone-asks.js";
import { handleUpdate, HELP_TEXT, phonePairing, recordBot, startPairing, type TelegramUpdate } from "../src/core/phone.js";
import { RUN_HOME } from "./run-home.js";

// Picking an ask's choices from the phone (ADR 0017, decision 7, task 323), as the core decides it: no network.
const PHONE = 111;
const STRANGER = 999;
let home: string;
let work: string;
let db: DatabaseSync;
let nextUpdate = 1;
let nextTelegramId = 100;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-picks-")));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
  recordBot(db, "sameboard_test_bot");
  const { code } = startPairing(db);
  handleUpdate(db, text(PHONE, code, { date: undefined }));
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

function text(chatId: number, body: string, extra: Record<string, unknown> = {}): TelegramUpdate {
  return { update_id: nextUpdate++, message: { message_id: nextTelegramId++, date: Math.floor(Date.now() / 1000) + 1, chat: { id: chatId, type: "private", first_name: "Firas" }, text: body, ...extra } };
}
const reply = (chatId: number, body: string, to: number, extra: Record<string, unknown> = {}): TelegramUpdate => text(chatId, body, { reply_to_message: { message_id: to, ...extra } });
const tap = (chatId: number, messageId: number, data: string): TelegramUpdate => ({
  update_id: nextUpdate++,
  callback_query: { id: `cb${nextUpdate}`, data, message: { message_id: messageId, chat: { id: chatId, type: "private" } } },
});

const TWO: Decision[] = [
  { title: "Button text", options: [{ label: "The option's label" }, { label: "Its number only" }], recommended: 1 },
  { title: "Where Send goes", options: [{ label: "Last row" }, { label: "First row" }] },
];
const TWO_RECOMMENDED: Decision[] = [TWO[0]!, { ...TWO[1]!, recommended: 2 }];
const ONE: Decision[] = [{ title: "Which", options: [{ label: "A" }, { label: "B" }, { label: "C" }] }];

function working(title = "Phone"): number {
  const id = createTask(db, "Ask me things", work, "investigator", undefined, "ready", undefined, [], title).id;
  db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(id);
  return id;
}
/** An ask with decisions sent to the phone as one message; returns its ids. */
function sentAsk(decisions: Decision[], kind: "question" | "plan" = "question", taskId = working()) {
  const ask = askDeveloper(db, taskId, "Which layout?", kind, decisions);
  expect(queueAskForPhone(db, ask.id, PHONE)).toBe(true);
  const msg = nextTelegramId++;
  expect(recordPartSent(db, rowOf(ask.id).id, 0, msg, 1)).toBe(true);
  return { ask, msg, taskId, label: `default#${taskId}` };
}
const rowOf = (askId: number) => phoneAskRows(db).find((r) => r.messageId === askId)!;
const answersOf = (taskId: number) =>
  (db.prepare("SELECT body FROM messages WHERE task_id = ? AND answers IS NOT NULL ORDER BY id").all(taskId) as { body: string }[]).map((e) => e.body);
const askOf = (id: number) => ({ decisions: (JSON.parse((db.prepare("SELECT decisions FROM messages WHERE id = ?").get(id) as { decisions: string }).decisions) as Decision[]) });

describe("an ask with one decision", () => {
  it("answers at once with the pick, the page's composed text", () => {
    const { ask, msg, taskId, label } = sentAsk(ONE);
    const effect = handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`));
    expect(effect.toast).toEqual({ id: expect.any(String), text: `Sent to ${label}.` });
    expect(answersOf(taskId)).toEqual([composeAnswer(ONE, [2])]);
    expect(getTask(db, taskId).state).toBe("ready");
    expect(rowOf(ask.id).ended).toBe("phone");
    // The mark shows the pick sent.
    expect(effect.actions).toEqual([{ kind: "edit", chatId: PHONE, messageId: msg, text: expect.stringContaining("Picked: 1 → B") }]);
    expect((effect.actions[0] as { text: string }).text).toContain("✔️ Answered from this phone.");
  });

  it("sends the comment added before the tap with the pick", () => {
    const { ask, msg, taskId, label } = sentAsk(ONE);
    const prompt = handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    expect(prompt.toast?.text).toBe(REPLY_WITH_COMMENT);
    expect(prompt.replies).toEqual([{ chatId: PHONE, text: commentPrompt(label, false), forceReply: true, promptFor: rowOf(ask.id).id }]);
    recordCommentPrompt(db, rowOf(ask.id).id, 700);
    const kept = handleUpdate(db, reply(PHONE, "but keep it short", 700));
    expect(kept.replies).toEqual([{ chatId: PHONE, text: commentKept(label, false) }]);
    expect(answersOf(taskId)).toEqual([]);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:3`));
    expect(answersOf(taskId)).toEqual([composeAnswer(ONE, [3], "but keep it short")]);
  });

  it("has no Send, and All recommended only when its decision recommends one", () => {
    const one = askButtons({ ...fakeAsk(ONE) }, [])!;
    expect(one.flat().map((b) => b.text)).toEqual(["1.1 A", "1.2 B", "1.3 C", "💬 Add a comment"]);
    const rec = askButtons(fakeAsk([{ ...ONE[0]!, recommended: 1 }]), [])!;
    expect(rec.flat().map((b) => b.text)).toEqual(["1.1 A", "1.2 B", "1.3 C", "★ All recommended", "💬 Add a comment"]);
  });
});

describe("an ask with several decisions", () => {
  it("stages each pick, shows it, and sends nothing until Send", () => {
    const { ask, msg, taskId } = sentAsk(TWO);
    const first = handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:1`));
    expect(first.toast?.text).toBe("Picked 1.1.");
    expect(first.actions).toEqual([{ kind: "refresh", rowId: rowOf(ask.id).id }]);
    expect(answersOf(taskId)).toEqual([]);
    expect(getTask(db, taskId).state).toBe("attention");
    const shown = refreshOf(db, rowOf(ask.id).id)!;
    expect(shown.text).toContain("Picked: 1 → The option&#39;s label · 2 → none yet".replace("&#39;", "'"));
    expect(shown.buttons![0]!.map((b) => b.text)).toEqual(["● 1.1 The option's label", "1.2 Its number only"]);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:2:2`));
    expect(refreshOf(db, rowOf(ask.id).id)!.text).toContain("Picked: 1 → The option's label · 2 → First row");
    const sent = handleUpdate(db, tap(PHONE, msg, `sd:${ask.id}`));
    expect(sent.toast?.text).toBe(`Sent to default#${taskId}.`);
    expect(answersOf(taskId)).toEqual([composeAnswer(TWO, [1, 2])]);
  });

  it("unpicks an option tapped again, and a new pick of a decision replaces the old one", () => {
    const { ask, msg } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:1`));
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`));
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([2, null]);
    expect(handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`)).toast?.text).toBe("Unpicked 1.2.");
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([null, null]);
  });

  it("refuses Send with no option picked with composeAnswer's own message, comment or not, keeping the comment", () => {
    const { ask, msg, taskId } = sentAsk(TWO);
    let effect = handleUpdate(db, tap(PHONE, msg, `sd:${ask.id}`));
    expect(effect.toast?.text).toBe("Not sent.");
    expect(effect.replies).toEqual([{ chatId: PHONE, text: "No option is picked. Pick one per decision, or answer in words." }]);
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    recordCommentPrompt(db, rowOf(ask.id).id, 701);
    handleUpdate(db, reply(PHONE, "just do what you think", 701));
    effect = handleUpdate(db, tap(PHONE, msg, `sd:${ask.id}`));
    expect(effect.replies).toEqual([{ chatId: PHONE, text: "No option is picked. Pick one per decision, or answer in words." }]);
    expect(answersOf(taskId)).toEqual([]);
    expect(rowOf(ask.id).comment).toBe("just do what you think");
  });

  it("refuses a decision left unpicked without a comment, and sends it with one, as composeAnswer says", () => {
    const { ask, msg, taskId } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`));
    const refused = handleUpdate(db, tap(PHONE, msg, `sd:${ask.id}`));
    expect(refused.replies[0]!.text).toBe("Decision 2 (Where Send goes) has no choice. Pick an option for it, or add a comment that says what you want instead.");
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([2, null]);
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    recordCommentPrompt(db, rowOf(ask.id).id, 702);
    handleUpdate(db, reply(PHONE, "Send goes wherever fits", 702));
    handleUpdate(db, tap(PHONE, msg, `sd:${ask.id}`));
    expect(answersOf(taskId)).toEqual([composeAnswer(TWO, [2, null], "Send goes wherever fits")]);
  });

  it("offers All recommended only when every decision recommends one, and it sends them with the comment", () => {
    expect(askButtons(fakeAsk(TWO), [])!.flat().map((b) => b.text)).not.toContain("★ All recommended");
    const { ask, msg, taskId } = sentAsk(TWO_RECOMMENDED);
    expect(askButtons(fakeAsk(TWO_RECOMMENDED), [])!.slice(-2).map((r) => r.map((b) => b.text))).toEqual([["★ All recommended", "💬 Add a comment"], ["📨 Send"]]);
    // A pick staged otherwise does not count: All recommended sends the recommended ones.
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`));
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    recordCommentPrompt(db, rowOf(ask.id).id, 703);
    handleUpdate(db, reply(PHONE, "ok", 703));
    const effect = handleUpdate(db, tap(PHONE, msg, `ar:${ask.id}`));
    expect(answersOf(taskId)).toEqual([composeAnswer(TWO_RECOMMENDED, "recommended", "ok")]);
    expect((effect.actions[0] as { text: string }).text).toContain("Picked: 1 → The option's label · 2 → First row");
    // An ask whose decisions do not all recommend refuses the button.
    const other = sentAsk(TWO);
    expect(handleUpdate(db, tap(PHONE, other.msg, `ar:${other.ask.id}`)).toast?.text).toBe(BUTTON_OUT_OF_DATE);
  });

  it("shows no Approve on a plan with decisions, as the page", () => {
    const buttons = askButtons(fakeAsk(TWO, "plan"), [])!.flat().map((b) => b.text);
    expect(buttons).not.toContain("✅ Approve");
    expect(askButtons(fakeAsk([], "plan"), [])).toEqual([[{ text: "✅ Approve", data: "ok:1" }]]);
  });
});

describe("criterion 5: the same text as the page", () => {
  it("stores exactly composeAnswer's text for staged picks, a one-decision tap, All recommended, and a decision left with a comment", () => {
    const cases: { decisions: Decision[]; taps: string[]; comment?: string; expected: string }[] = [
      { decisions: TWO, taps: ["p:1:1", "p:2:2", "sd"], expected: composeAnswer(TWO, [1, 2]) },
      { decisions: ONE, taps: ["p:1:1"], comment: "fine", expected: composeAnswer(ONE, [1], "fine") },
      { decisions: TWO_RECOMMENDED, taps: ["ar"], expected: composeAnswer(TWO_RECOMMENDED, "recommended") },
      { decisions: TWO, taps: ["p:2:1", "sd"], comment: "the first: your call", expected: composeAnswer(TWO, [null, 1], "the first: your call") },
    ];
    for (const c of cases) {
      const { ask, msg, taskId } = sentAsk(c.decisions);
      if (c.comment !== undefined) {
        handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
        recordCommentPrompt(db, rowOf(ask.id).id, 800 + taskId);
        handleUpdate(db, reply(PHONE, c.comment, 800 + taskId));
      }
      for (const t of c.taps) handleUpdate(db, tap(PHONE, msg, t.startsWith("p:") ? `p:${ask.id}:${t.slice(2)}` : `${t}:${ask.id}`));
      expect(answersOf(taskId)).toEqual([c.expected]);
      // The page sends the same picks through tellTask: the same text.
      const page = sentAsk(c.decisions);
      const picks = c.taps.includes("ar") ? ("recommended" as const) : stagedPicks(c);
      tellTask(db, page.taskId, { picks, comment: c.comment, ask: `${page.taskId}-1` });
      expect(answersOf(page.taskId)).toEqual([c.expected]);
    }
  });
});

describe("the comment's prompt", () => {
  it("takes a 6-digit reply as the comment while a pairing code is pending, and a reply beginning with / too", () => {
    const { ask, msg } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    recordCommentPrompt(db, rowOf(ask.id).id, 710);
    startPairing(db);
    expect(handleUpdate(db, reply(PHONE, "123456", 710)).replies[0]!.text).toMatch(/^Comment kept/);
    expect(rowOf(ask.id).comment).toBe("123456");
    handleUpdate(db, reply(PHONE, "/tmp is fine", 710));
    expect(rowOf(ask.id).comment).toBe("/tmp is fine");
    // One bot command alone stays the command.
    expect(handleUpdate(db, reply(PHONE, "/help", 710)).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    expect(rowOf(ask.id).comment).toBe("/tmp is fine");
  });

  it("finds a prompt whose id is not recorded yet by its text, naming the ask that waits for it", () => {
    const { ask, msg, label } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    // The daemon stopped between Telegram's answer and the record: the id is unknown (-1).
    expect(rowOf(ask.id).commentPromptId).toBe(-1);
    const effect = handleUpdate(db, reply(PHONE, "a comment", 999_001, { text: commentPrompt(label, true), from: { is_bot: true } }));
    expect(effect.replies[0]!.text).toBe(commentKept(label, true));
    expect(rowOf(ask.id).comment).toBe("a comment");
  });

  it("never lets an old prompt's reply land on a newer ask of the same task, nor fall through to an answer", () => {
    const first = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, first.msg, `cm:${first.ask.id}`));
    recordCommentPrompt(db, rowOf(first.ask.id).id, 720);
    handleUpdate(db, tap(PHONE, first.msg, `p:${first.ask.id}:1:1`));
    handleUpdate(db, tap(PHONE, first.msg, `p:${first.ask.id}:2:1`));
    handleUpdate(db, tap(PHONE, first.msg, `sd:${first.ask.id}`));
    // The task asks again; it is the only ask open.
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(first.taskId);
    const second = sentAsk(TWO, "question", first.taskId);
    // By its id: the old prompt is the answered ask's.
    const byId = handleUpdate(db, reply(PHONE, "late comment", 720));
    expect(byId.replies).toEqual([{ chatId: PHONE, text: `${first.label}: this ask was already answered. Nothing was sent.` }]);
    // By its text, with the newer ask waiting for no prompt: refused, not a plain text.
    const byText = handleUpdate(db, reply(PHONE, "late comment", 999_002, { text: commentPrompt(first.label, true), from: { is_bot: true } }));
    expect(byText.replies).toEqual([{ chatId: PHONE, text: PROMPT_OUT_OF_DATE }]);
    expect(answersOf(first.taskId)).toHaveLength(1);
    expect(rowOf(second.ask.id).comment).toBeNull();
  });

  it("refuses a reply to a prompt whose row is gone, and answers a prompt's reply that is not text with the text-only line", () => {
    const { ask, msg, label } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    recordCommentPrompt(db, rowOf(ask.id).id, 730);
    const notText = handleUpdate(db, { update_id: nextUpdate++, message: { message_id: nextTelegramId++, chat: { id: PHONE, type: "private" }, reply_to_message: { message_id: 730 } } });
    expect(notText.replies[0]!.text).toBe("Only text answers an ask here: files stay on the Mac.");
    db.prepare("DELETE FROM phone_asks").run();
    const effect = handleUpdate(db, reply(PHONE, "orphan", 730, { text: commentPrompt(label, true), from: { is_bot: true } }));
    expect(effect.replies).toEqual([{ chatId: PHONE, text: PROMPT_OUT_OF_DATE }]);
    expect(answersOf(ask.taskId)).toEqual([]);
  });
});

describe("answering in words while something is staged (Q18)", () => {
  it("answers a reply in words, the picks dropped, the bot saying so, and the mark shows no picks", () => {
    const { ask, msg, taskId, label } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:1`));
    const effect = handleUpdate(db, reply(PHONE, "Neither, do it my way", msg));
    expect(answersOf(taskId)).toEqual(["Neither, do it my way"]);
    expect(effect.replies.map((r) => r.text)).toEqual([`Sent to ${label}. Its agent resumes.`, PICKS_NOT_SENT]);
    const mark = (effect.actions[0] as { text: string }).text;
    expect(mark).not.toContain("Picked: 1 →");
    expect(mark).not.toContain("Comment:");
  });

  it("says the comment was not sent when only a comment was staged, for a plain text too", () => {
    const { ask, msg, taskId } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`));
    recordCommentPrompt(db, rowOf(ask.id).id, 740);
    handleUpdate(db, reply(PHONE, "staged words", 740));
    const effect = handleUpdate(db, text(PHONE, "In words then"));
    expect(answersOf(taskId)).toEqual(["In words then"]);
    expect(effect.replies.map((r) => r.text)).toContain(COMMENT_NOT_SENT);
    expect((effect.actions[0] as { text: string }).text).not.toContain("staged words");
  });

  it("says nothing more when nothing was staged", () => {
    const { msg } = sentAsk(TWO);
    expect(handleUpdate(db, reply(PHONE, "words", msg)).replies).toHaveLength(1);
  });
});

describe("more rulings", () => {
  it("refuses an option and Send on an ask taken back by its lead, the task's entries unchanged", () => {
    const lead = createTask(db, "lead it", work, "lead").id;
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    const slice = createTaskForAgent(db, lead, { title: "The slice", description: "do it", type: "investigator" }).id;
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(slice);
    // The lead cannot act: the slice's ask is the developer's, and is sent.
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(lead);
    const { ask, msg } = sentAsk(TWO, "question", slice);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:1`));
    // The lead can act again: the ask is with it.
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    const entries = () => db.prepare("SELECT id, kind, body FROM messages WHERE task_id = ? ORDER BY id").all(slice);
    const before = entries();
    for (const data of [`p:${ask.id}:2:1`, `sd:${ask.id}`]) {
      const effect = handleUpdate(db, tap(PHONE, msg, data));
      expect(effect.toast?.text).toBe("Not sent.");
      expect(effect.replies).toEqual([{ chatId: PHONE, text: `default#${slice}: this ask is with its lead again. Nothing was sent.` }]);
    }
    expect(entries()).toEqual(before);
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([1, null]);
  });

  it("says the picks were not sent when a kept text's button answers in words", () => {
    const a = sentAsk(TWO);
    const b = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, a.msg, `p:${a.ask.id}:1:1`));
    const which = handleUpdate(db, text(PHONE, "Do it in words"));
    const data = which.replies[0]!.buttons!.flat().find((x) => x.data.startsWith(`k:${a.ask.id}:`))!.data;
    const effect = handleUpdate(db, tap(PHONE, 9999, data));
    expect(answersOf(a.taskId)).toEqual(["Do it in words"]);
    expect(effect.replies.map((r) => r.text)).toContain(PICKS_NOT_SENT);
    expect(answersOf(b.taskId)).toEqual([]);
    expect(phonePairing(db)?.keptText).toBeNull();
  });

  it("answers no stranger's tap on Send, All recommended or Add a comment, not even with a toast", () => {
    const { ask, msg } = sentAsk(TWO_RECOMMENDED);
    for (const data of [`sd:${ask.id}`, `ar:${ask.id}`, `cm:${ask.id}`]) expect(handleUpdate(db, tap(STRANGER, msg, data))).toEqual({ replies: [], actions: [], log: [] });
    expect(rowOf(ask.id)).toMatchObject({ commentPromptId: null, ended: null });
  });

  it("refuses a forged Send on an ask with one decision", () => {
    const { ask, msg, taskId } = sentAsk(ONE);
    expect(handleUpdate(db, tap(PHONE, msg, `sd:${ask.id}`)).toast?.text).toBe(BUTTON_OUT_OF_DATE);
    expect(answersOf(taskId)).toEqual([]);
  });

  it("refuses to stage on an ask whose parts changed since it was sent, saying to use /asks", () => {
    const { ask, msg, taskId } = sentAsk(TWO);
    // Recorded as two parts while the ask is one now.
    db.prepare("UPDATE phone_asks SET telegram_message_ids = ? WHERE message_id = ?").run(JSON.stringify([msg - 1, msg]), ask.id);
    const effect = handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:1`));
    expect(effect.replies).toEqual([{ chatId: PHONE, text: ASK_CHANGED }]);
    expect(rowOf(ask.id).picks).toBeNull();
    expect(handleUpdate(db, tap(PHONE, msg, `cm:${ask.id}`)).replies).toEqual([{ chatId: PHONE, text: ASK_CHANGED }]);
    expect(answersOf(taskId)).toEqual([]);
  });

  it("refuses an old prompt's reply by its text while the newer ask of the task waits for its own prompt (-1)", () => {
    const first = sentAsk(TWO);
    // The first ask's prompt, sent after it, whose id was never recorded.
    handleUpdate(db, tap(PHONE, first.msg, `cm:${first.ask.id}`));
    const oldPrompt = nextTelegramId++;
    handleUpdate(db, tap(PHONE, first.msg, `p:${first.ask.id}:1:1`));
    handleUpdate(db, tap(PHONE, first.msg, `p:${first.ask.id}:2:1`));
    handleUpdate(db, tap(PHONE, first.msg, `sd:${first.ask.id}`));
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(first.taskId);
    const second = sentAsk(TWO, "question", first.taskId);
    handleUpdate(db, tap(PHONE, second.msg, `cm:${second.ask.id}`));
    expect(rowOf(second.ask.id).commentPromptId).toBe(-1);
    // An old prompt, sent before the newer ask (a lower id), whose id was never recorded.
    const effect = handleUpdate(db, reply(PHONE, "late comment", oldPrompt, { text: commentPrompt(first.label, true), from: { is_bot: true } }));
    expect(effect.replies).toEqual([{ chatId: PHONE, text: `${first.label}: this ask was already answered. Nothing was sent.` }]);
    expect(rowOf(second.ask.id).comment).toBeNull();
  });

  it("marks show no Picked line when nothing was sent with it, and keep the invitation as slice 3's marks did", () => {
    const { ask, taskId } = sentAsk(TWO);
    tellTask(db, taskId, "answered at the desk");
    const [mark] = pendingMarks(db);
    expect(mark!.text).not.toContain("Picked:");
    expect(mark!.text).toContain("Tap an option per decision, then Send; or reply to this message to answer in words.\n\n✔️ Answered on the Mac.");
    expect(editOf(db, rowOf(ask.id), "x")!.text).not.toContain("Picked:");
  });

  it("refreshes the last part with a doc added since, keeping what is staged", () => {
    const { ask, msg, taskId } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`));
    addDoc(db, { task: taskId }, "Plan", "the plan");
    const shown = refreshOf(db, rowOf(ask.id).id)!;
    expect(shown.text).toContain("Docs: Plan");
    expect(shown.text).toContain("Picked: 1 → Its number only");
  });
});

describe("refusals", () => {
  it("refuses a tap on an ask already answered, with its lead, or closed, saying why; an old copy is out of date", () => {
    const { ask, msg, taskId, label } = sentAsk(TWO);
    tellTask(db, taskId, "answered on the Mac");
    for (const data of [`p:${ask.id}:1:1`, `sd:${ask.id}`, `cm:${ask.id}`]) {
      const effect = handleUpdate(db, tap(PHONE, msg, data));
      expect(effect.toast?.text).toBe("Not sent.");
      expect(effect.replies).toEqual([{ chatId: PHONE, text: `${label}: this ask was already answered. Nothing was sent.` }]);
    }
    const closed = sentAsk(ONE);
    closeTask(db, closed.taskId, "done");
    expect(handleUpdate(db, tap(PHONE, closed.msg, `p:${closed.ask.id}:1:1`)).replies[0]!.text).toMatch(/closed/);
    const live = sentAsk(TWO);
    expect(handleUpdate(db, tap(PHONE, 5, `p:${live.ask.id}:1:1`)).toast?.text).toBe(COPY_OUT_OF_DATE);
    expect(handleUpdate(db, tap(PHONE, live.msg, `p:${live.ask.id}:3:1`)).toast?.text).toBe(BUTTON_OUT_OF_DATE);
    expect(handleUpdate(db, tap(PHONE, live.msg, `p:${live.ask.id}:1:9`)).toast?.text).toBe(BUTTON_OUT_OF_DATE);
  });

  it("answers no tap from another chat, not even with a toast", () => {
    const { ask, msg } = sentAsk(TWO);
    const effect = handleUpdate(db, tap(STRANGER, msg, `p:${ask.id}:1:1`));
    expect(effect).toEqual({ replies: [], actions: [], log: [] });
    expect(rowOf(ask.id).picks).toBeNull();
  });
});

describe("what is staged is kept", () => {
  it("lives in the row, read again from a new connection; picks that do not fit the ask are treated as none", () => {
    const { ask, msg } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:2:2`));
    const again = openDatabase();
    try {
      const row = phoneAskRows(again).find((r) => r.messageId === ask.id)!;
      expect(stagedOf(row, askOf(ask.id)).picks).toEqual([null, 2]);
    } finally {
      again.close();
    }
    db.prepare("UPDATE phone_asks SET picks = '[1]' WHERE message_id = ?").run(ask.id);
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([null, null]);
    db.prepare("UPDATE phone_asks SET picks = '[1, 7]' WHERE message_id = ?").run(ask.id);
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([null, null]);
    db.prepare("UPDATE phone_asks SET picks = 'junk' WHERE message_id = ?").run(ask.id);
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([null, null]);
  });

  it("is kept when a tap on the /asks list sends the ask again, and dropped when an ended ask is queued again", () => {
    const { ask, msg } = sentAsk(TWO);
    handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:2`));
    expect(resendAsk(db, PHONE, listOpenAsks(db).find((a) => a.id === ask.id)!).kind).toBe("sending");
    expect(stagedOf(rowOf(ask.id), askOf(ask.id)).picks).toEqual([2, null]);
    db.prepare("UPDATE phone_asks SET ended = 'lead', ended_at = 'x' WHERE message_id = ?").run(ask.id);
    queueAskForPhone(db, ask.id, PHONE);
    expect(rowOf(ask.id)).toMatchObject({ picks: null, comment: null, commentPromptId: null });
  });
});

describe("the room under Telegram's limit", () => {
  it("fits the picks and the comment at the maximum: five decisions, long labels, a long comment, characters outside the basic plane", () => {
    const long = "𝔘𝔫𝔦𝔠𝔬𝔡𝔢 label ".repeat(10).trim(); // astral characters, two units each
    const decisions: Decision[] = Array.from({ length: 5 }, (_, i) => ({
      title: `Decision ${i} ${"t".repeat(60)}`,
      options: Array.from({ length: 4 }, (_, j) => ({ label: [...`${j} ${long}`].slice(0, 80).join(""), detail: "d".repeat(200) })),
    }));
    const question = "q ".repeat(3000);
    const ask = fakeAsk(decisions, "question", question);
    const facts: AskFacts = { attachments: 3, docs: ["Plan", "Findings"], pullRequests: [] };
    const plain = askMessages(ask, facts);
    const staged = askMessages(ask, facts, { picks: [1, 2, 3, 4, 1], comment: "😀 ".repeat(2000) });
    expect(staged.length).toBe(plain.length);
    const visible = (html: string) => html.replace(/<\/?b>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    for (const part of staged) {
      // With the longest mark line added below it.
      const marked = visible(part) + "\n\n↩️ No longer waiting for you (with its lead again).";
      expect(marked.length).toBeLessThanOrEqual(TELEGRAM_LIMIT);
      // Never a lone half of a surrogate pair.
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(marked)).toBe(false);
    }
    const last = staged[staged.length - 1]!;
    expect(last).toContain("Picked: 1 → ");
    expect(last).toContain("Comment: 😀");
    // Parts stay cut at 3 800 characters of the ask's own text.
    expect(plain.every((p) => visible(p).length <= 3800)).toBe(true);
  });
});

function fakeAsk(decisions: Decision[], kind: OpenAsk["kind"] = "question", question = "Which?"): OpenAsk {
  return {
    id: 1,
    taskId: 323,
    seq: 1,
    question,
    kind,
    decisions,
    createdAt: "",
    passedAt: null,
    recommendation: null,
    passedBy: null,
    taskName: "Picks",
    taskDescription: "",
    taskProject: "sameboard",
    dismissal: null,
    priority: "medium",
  } as OpenAsk;
}

function stagedPicks(c: { decisions: Decision[]; taps: string[] }): (number | null)[] {
  const picks: (number | null)[] = c.decisions.map(() => null);
  for (const t of c.taps) {
    const m = /^p:(\d+):(\d+)$/.exec(t);
    if (m !== null) picks[Number(m[1]) - 1] = Number(m[2]);
  }
  return picks;
}
