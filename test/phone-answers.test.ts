import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  AskNotWaitingError,
  addDoc,
  approvePullRequest,
  listPullRequests,
  recordPullRequestStatus,
  registerPullRequest,
  askDeveloper,
  claimNextReadyTask,
  closeTask,
  createTask,
  createTaskForAgent,
  getTask,
  openDatabase,
  readyTask,
  tellTask,
  openAskFor,
} from "../src/core/index.js";
import { APPROVED } from "../src/core/approval.js";
import {
  BUTTON_OUT_OF_DATE,
  COPY_OUT_OF_DATE,
  KEEP_MS,
  KEPT_EXPIRED,
  NOT_TEXT,
  UPDATE_FAILED,
  WHICH_ASK,
} from "../src/core/phone-answers.js";
import { NO_ASK_WAITS, phoneAskRows, queueAskForPhone, recordPartSent } from "../src/core/phone-asks.js";
import { handleUpdate, HELP_TEXT, phonePairing, recordBot, startPairing, WRONG_CODE_TEXT, type TelegramUpdate } from "../src/core/phone.js";
import { RUN_HOME } from "./run-home.js";

// An answer from the phone, as the core decides it (ADR 0017, task 322): no network.
const PHONE = 111;
const STRANGER = 999;
const BOT = "sameboard_test_bot";
let home: string;
let work: string;
let db: DatabaseSync;
let nextUpdate = 1;
let nextTelegramId = 100;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-answers-")));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
  pair();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const at = (ms: number) => new Date(Date.now() + ms);
const text = (chatId: number, body: string, extra: Record<string, unknown> = {}): TelegramUpdate => ({
  update_id: nextUpdate++,
  message: { message_id: nextTelegramId++, date: Math.floor(Date.now() / 1000) + 1, chat: { id: chatId, type: "private", first_name: "Firas" }, text: body, ...extra },
});
const reply = (chatId: number, body: string, to: number): TelegramUpdate => text(chatId, body, { reply_to_message: { message_id: to } });
const tap = (chatId: number, messageId: number, data: string, id = `cb${nextUpdate}`): TelegramUpdate => ({
  update_id: nextUpdate++,
  callback_query: { id, data, message: { message_id: messageId, chat: { id: chatId, type: "private" } } },
});
function pair(chatId = PHONE): void {
  recordBot(db, BOT);
  const { code } = startPairing(db);
  handleUpdate(db, text(chatId, code, { date: undefined }));
}
function working(title = "Phone"): number {
  const id = createTask(db, "Ask me things", work, "investigator", undefined, "ready", undefined, [], title).id;
  // At work, as a claim makes it (an earlier task answered is Ready again and would be claimed first).
  db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(id);
  return id;
}
/** An ask sent to the phone as Telegram message(s) `ids`. */
function sentAsk(taskId: number, question: string, kind: "question" | "plan" | "handback" = "question", ids = [nextTelegramId++]) {
  if (kind === "handback") addDoc(db, { task: taskId }, "Findings", "the findings");
  const ask = askDeveloper(db, taskId, question, kind);
  expect(queueAskForPhone(db, ask.id, PHONE)).toBe(true);
  const row = phoneAskRows(db).find((r) => r.messageId === ask.id)!;
  ids.forEach((id, i) => expect(recordPartSent(db, row.id, i, id, ids.length)).toBe(true));
  return { ask, ids, taskId };
}
const entries = (taskId: number) => (db.prepare("SELECT kind, body, answers FROM messages WHERE task_id = ? ORDER BY id").all(taskId) as { kind: string; body: string; answers: number | null }[]);
const state = (taskId: number) => getTask(db, taskId).state;
const answersOf = (taskId: number) => entries(taskId).filter((e) => e.answers !== null).map((e) => e.body);
const rowOf = (askId: number) => phoneAskRows(db).find((r) => r.messageId === askId)!;

describe("a reply to an ask's message", () => {
  it("answers that ask through tellTask, from any of its parts: the entry, the task Ready, the confirmation, the mark", () => {
    const id = working();
    const { ask, ids } = sentAsk(id, "Which one?", "question", [500, 501, 502]);
    const effect = handleUpdate(db, reply(PHONE, "Use the second approach", 501));
    expect(answersOf(id)).toEqual(["Use the second approach"]);
    expect(entries(id).find((e) => e.answers === ask.id)).toMatchObject({ kind: "developer" });
    expect(state(id)).toBe("ready");
    expect(effect.replies).toEqual([{ chatId: PHONE, text: `Sent to default#${id}. Its agent resumes.` }]);
    expect(effect.log).toEqual([`Telegram: answer to ${id}-1 from the phone`]);
    expect(effect.actions).toEqual([{ kind: "edit", chatId: PHONE, messageId: ids[2], text: expect.stringContaining("✔️ Answered from this phone.") }]);
    expect(rowOf(ask.id)).toMatchObject({ ended: "phone" });
    // The answer's text never goes to the log.
    expect(effect.log.join()).not.toContain("second approach");
  });

  it("answers with the same entry and effects as the page: tellTask's own", () => {
    const a = working("A");
    const b = working("B");
    sentAsk(a, "Q?", "question", [510]);
    askDeveloper(db, b, "Q?");
    handleUpdate(db, reply(PHONE, "yes", 510));
    tellTask(db, b, "yes");
    expect(entries(a).map((e) => [e.kind, e.body])).toEqual(entries(b).map((e) => [e.kind, e.body]));
    expect(state(a)).toBe(state(b));
  });

  it("refuses an ask already answered, naming it, and writes nothing to the task", () => {
    const id = working();
    const { ids } = sentAsk(id, "Q?", "question", [520]);
    handleUpdate(db, reply(PHONE, "first", 520));
    const before = entries(id);
    const again = handleUpdate(db, reply(PHONE, "second", ids[0]!));
    expect(again.replies).toEqual([{ chatId: PHONE, text: `default#${id}: this ask was already answered. Nothing was sent.` }]);
    expect(entries(id)).toEqual(before);
    // Answered at the desk: the same.
    const other = working("Other");
    sentAsk(other, "Q?", "question", [521]);
    tellTask(db, other, "at the desk");
    expect(handleUpdate(db, reply(PHONE, "late", 521)).replies[0]!.text).toBe(`default#${other}: this ask was already answered. Nothing was sent.`);
    expect(answersOf(other)).toEqual(["at the desk"]);
  });

  it("refuses an ask taken back by its lead, a closed task, and an ask that left for another reason; nothing reaches the task, even as context", () => {
    const lead = createTask(db, "lead it", work, "lead").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "The slice", description: "do it", type: "investigator" }).id;
    readyTask(db, slice);
    claimNextReadyTask(db);
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(lead);
    sentAsk(slice, "Back to the lead?", "question", [530]);
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    const before = entries(slice);
    expect(handleUpdate(db, reply(PHONE, "too late", 530)).replies[0]!.text).toBe(`default#${slice}: this ask is with its lead again. Nothing was sent.`);
    expect(entries(slice)).toEqual(before);

    const closed = working("Closed");
    sentAsk(closed, "Q?", "question", [531]);
    closeTask(db, closed, "dropped");
    const effect = handleUpdate(db, reply(PHONE, "too late", 531));
    expect(effect.replies[0]!.text).toBe(`default#${closed} is closed.`);
    expect(entries(closed).map((e) => e.kind)).not.toContain("developer");

    const gone = working("Gone");
    sentAsk(gone, "Q?", "question", [532]);
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(gone);
    expect(handleUpdate(db, reply(PHONE, "too late", 532)).replies[0]!.text).toBe(`default#${gone}: this ask no longer waits for you. Nothing was sent.`);
    expect(entries(gone).filter((e) => e.kind === "developer")).toEqual([]);
  });

  it("is a plain text when the message replied to is no ask's", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [540]);
    const effect = handleUpdate(db, reply(PHONE, "ok", 9999));
    expect(effect.replies[0]!.text).toBe(`Sent to default#${id} (the only ask open).`);
  });

  it("answers with a text that begins with a slash, and treats a reply that is one bot command as that command", () => {
    const id = working();
    sentAsk(id, "Where?", "question", [550]);
    const command = handleUpdate(db, reply(PHONE, "/help", 550));
    expect(command.replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    expect(openAskFor(db, id)).toBeDefined();
    const path = handleUpdate(db, reply(PHONE, "/usr/local is fine", 550));
    expect(path.replies[0]!.text).toBe(`Sent to default#${id}. Its agent resumes.`);
    expect(answersOf(id)).toEqual(["/usr/local is fine"]);
  });

  it("answers a 6-digit reply while a pairing code is pending, and an answer dated before the code is not dropped", () => {
    const id = working();
    sentAsk(id, "Number?", "question", [560]);
    startPairing(db, at(0));
    const old = reply(PHONE, "123456", 560);
    old.message!.date = Math.floor(Date.now() / 1000) - 3600;
    expect(handleUpdate(db, old).replies[0]!.text).toBe(`Sent to default#${id}. Its agent resumes.`);
    expect(answersOf(id)).toEqual(["123456"]);
    expect(phonePairing(db)!.codeAttempts).toBe(0);
  });
});

describe("a reply to the ask of a lead in a side run (task 498)", () => {
  it("says the core's refusal, sends nothing, and leaves the ask's message answerable", () => {
    const lead = createTask(db, "Lead it", work, "lead", undefined, "ready", undefined, [], "Lead").id;
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    const { ask } = sentAsk(lead, "Which colour?", "question", [520]);
    // Woken for its slices beside its ask: at work, the ask still open.
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    const effect = handleUpdate(db, reply(PHONE, "Blue", 520));
    expect(effect.replies).toEqual([
      { chatId: PHONE, text: `default#${lead} is answering its slices: sameboard woke it while its ask ${lead}-1 waits for you. Nothing was sent. Send it again in a moment.` },
    ]);
    expect(effect.actions).toEqual([]);
    expect(answersOf(lead)).toEqual([]);
    expect(rowOf(ask.id).ended).toBeNull();
    // Back in Attention, the same reply answers it.
    db.prepare("UPDATE tasks SET state = 'attention' WHERE id = ?").run(lead);
    handleUpdate(db, reply(PHONE, "Blue", 520));
    expect(answersOf(lead)).toEqual(["Blue"]);
  });
});

describe("bot commands", () => {
  it("takes a reply that is one command (with digits, with @bot) as the command, and answers with any other reply", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [570]);
    for (const body of ["/asks", "/help@sameboard_test_bot", "/help2", "/start"]) {
      expect(handleUpdate(db, reply(PHONE, body, 570)).log.join()).not.toContain("answer to");
    }
    expect(handleUpdate(db, reply(PHONE, "/help2", 570)).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    expect(answersOf(id)).toEqual([]);
    // `/asks` started the row over: its older copy is a plain text now, so use a fresh ask for the answer.
    const other = sentAsk(working("Other"), "Q2?", "question", [571]);
    expect(handleUpdate(db, reply(PHONE, "/asks now", 571)).replies[0]!.text).toBe(`Sent to default#${other.taskId}. Its agent resumes.`);
    expect(answersOf(other.taskId)).toEqual(["/asks now"]);
  });

  it("keeps a message that is no reply and begins with a command a command, whatever follows, never answering the one ask open", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [580]);
    expect(handleUpdate(db, text(PHONE, "/help me")).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    expect(handleUpdate(db, text(PHONE, "/start some payload")).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    expect(handleUpdate(db, text(PHONE, "/help2")).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
    expect(handleUpdate(db, text(PHONE, "/asks now")).log[0]).toContain("/asks");
    expect(answersOf(id)).toEqual([]);
    expect(openAskFor(db, id)).toBeDefined();
  });
});

describe("a plain text", () => {
  it("answers the one ask sent and open, saying so", () => {
    const id = working();
    sentAsk(id, "Q?");
    const effect = handleUpdate(db, text(PHONE, "Use the second approach"));
    expect(effect.replies).toEqual([{ chatId: PHONE, text: `Sent to default#${id} (the only ask open).` }]);
    expect(answersOf(id)).toEqual(["Use the second approach"]);
  });

  it("says no ask waits, writing nothing to any task", () => {
    const id = working();
    expect(handleUpdate(db, text(PHONE, "hello")).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
    expect(entries(id).filter((e) => e.kind === "developer")).toEqual([]);
    // An ask not yet sent to the phone does not count.
    const ask = askDeveloper(db, id, "Q?");
    queueAskForPhone(db, ask.id, PHONE);
    expect(handleUpdate(db, text(PHONE, "hello")).replies).toEqual([{ chatId: PHONE, text: NO_ASK_WAITS }]);
  });

  it("keeps the text with several open, offers a button per ask, and a tap sends the kept text to that ask", () => {
    const a = working("Alpha");
    const b = working("Beta");
    sentAsk(a, "A?");
    const second = sentAsk(b, "B?");
    const kept = handleUpdate(db, text(PHONE, "The kept answer"), at(0));
    expect(kept.replies).toHaveLength(1);
    expect(kept.replies[0]!.text).toBe(WHICH_ASK);
    expect(kept.replies[0]!.buttons!.flat().map((x) => x.text)).toEqual([`default#${a} Alpha`, `default#${b} Beta`]);
    expect(phonePairing(db)).toMatchObject({ keptText: "The kept answer" });
    expect(entries(a).filter((e) => e.kind === "developer")).toEqual([]);
    for (const button of kept.replies[0]!.buttons!.flat()) expect(Buffer.byteLength(button.data)).toBeLessThanOrEqual(64);
    const chosen = kept.replies[0]!.buttons!.flat()[1]!;
    const effect = handleUpdate(db, tap(PHONE, 700, chosen.data), at(1000));
    expect(effect.toast).toEqual({ id: expect.any(String), text: `Sent to default#${b}.` });
    expect(effect.replies).toEqual([{ chatId: PHONE, text: `Sent to default#${b}. Its agent resumes.` }]);
    expect(effect.actions).toContainEqual({ kind: "unbutton", chatId: PHONE, messageId: 700 });
    expect(answersOf(b)).toEqual(["The kept answer"]);
    expect(rowOf(second.ask.id)).toMatchObject({ ended: "phone" });
    expect(phonePairing(db)).toMatchObject({ keptText: null, keptTextAt: null });
    // The text is gone: the same button again sends nothing.
    const again = handleUpdate(db, tap(PHONE, 700, chosen.data), at(2000));
    expect(again.toast!.text).toBe(KEPT_EXPIRED);
  });

  it("keeps only the latest text, and a button belongs to the text it was offered for", () => {
    sentAsk(working("Alpha"), "A?");
    const b = sentAsk(working("Beta"), "B?");
    const first = handleUpdate(db, text(PHONE, "first"), at(0)).replies[0]!.buttons!.flat()[1]!;
    const second = handleUpdate(db, text(PHONE, "second"), at(5000)).replies[0]!.buttons!.flat()[1]!;
    expect(first.data).not.toBe(second.data);
    expect(handleUpdate(db, tap(PHONE, 701, first.data), at(6000)).toast!.text).toBe(KEPT_EXPIRED);
    expect(answersOf(b.taskId)).toEqual([]);
    expect(phonePairing(db)!.keptText).toBe("second");
    handleUpdate(db, tap(PHONE, 702, second.data), at(7000));
    expect(answersOf(b.taskId)).toEqual(["second"]);
  });

  it("lets the kept text expire after 10 minutes, and clears it from the store when found expired", () => {
    sentAsk(working("Alpha"), "A?");
    const b = sentAsk(working("Beta"), "B?");
    const button = handleUpdate(db, text(PHONE, "late"), at(0)).replies[0]!.buttons!.flat()[1]!;
    const effect = handleUpdate(db, tap(PHONE, 703, button.data), at(KEEP_MS + 5000));
    expect(effect.toast!.text).toBe(KEPT_EXPIRED);
    expect(effect.replies).toEqual([{ chatId: PHONE, text: KEPT_EXPIRED }]);
    expect(answersOf(b.taskId)).toEqual([]);
    expect(phonePairing(db)).toMatchObject({ keptText: null, keptTextAt: null });
  });

  it("refuses a tap on a kept text's button when its ask was answered meanwhile, keeping the text for the others", () => {
    const a = sentAsk(working("Alpha"), "A?");
    const b = sentAsk(working("Beta"), "B?");
    const buttons = handleUpdate(db, text(PHONE, "words"), at(0)).replies[0]!.buttons!.flat();
    tellTask(db, a.taskId, "at the desk");
    const effect = handleUpdate(db, tap(PHONE, 704, buttons[0]!.data), at(1000));
    expect(effect.replies[0]!.text).toBe(`default#${a.taskId}: this ask was already answered. Nothing was sent.`);
    expect(answersOf(a.taskId)).toEqual(["at the desk"]);
    expect(phonePairing(db)!.keptText).toBe("words");
    void b;
  });

  it("clears the kept text at a new pairing", () => {
    sentAsk(working("Alpha"), "A?");
    sentAsk(working("Beta"), "B?");
    handleUpdate(db, text(PHONE, "kept"));
    expect(phonePairing(db)!.keptText).toBe("kept");
    const { code } = startPairing(db);
    handleUpdate(db, text(222, code));
    expect(phonePairing(db)).toMatchObject({ chatId: 222, keptText: null, keptTextAt: null });
  });
});

describe("Approve", () => {
  it("answers a plan and a hand-back with the page's own text, as tellTask does", () => {
    const plan = sentAsk(working("Plan"), "The plan?", "plan", [600]);
    const handback = sentAsk(working("Back"), "Done?", "handback", [601]);
    const effect = handleUpdate(db, tap(PHONE, 600, `ok:${plan.ask.id}`));
    expect(effect.toast).toMatchObject({ text: `Sent to default#${plan.taskId}.` });
    expect(effect.replies).toEqual([{ chatId: PHONE, text: `Sent to default#${plan.taskId}. Its agent resumes.` }]);
    expect(answersOf(plan.taskId)).toEqual([APPROVED]);
    expect(APPROVED).toBe("Approved.");
    handleUpdate(db, tap(PHONE, 601, `ok:${handback.ask.id}`));
    expect(answersOf(handback.taskId)).toEqual([APPROVED]);
    expect(state(handback.taskId)).toBe("ready");
    expect(rowOf(plan.ask.id)).toMatchObject({ ended: "phone" });
  });

  it("is the constant the page imports, in a module with no import", () => {
    expect(readFileSync(join(import.meta.dirname, "..", "src", "core", "approval.ts"), "utf8")).not.toMatch(/^import /m);
    const page = readFileSync(join(import.meta.dirname, "..", "web", "src", "MessageBox.tsx"), "utf8");
    expect(page).toContain('import { APPROVED } from "../../src/core/approval.js"');
    expect(page).not.toMatch(/=\s*"Approved\."/);
  });

  it("refuses a second tap, a tap on an old copy, an ask that is not a plan, and a button of nothing", () => {
    const plan = sentAsk(working("Plan"), "The plan?", "plan", [610]);
    const question = sentAsk(working("Question"), "Q?", "question", [611]);
    handleUpdate(db, tap(PHONE, 610, `ok:${plan.ask.id}`));
    const second = handleUpdate(db, tap(PHONE, 610, `ok:${plan.ask.id}`));
    expect(second.replies[0]!.text).toBe(`default#${plan.taskId}: this ask was already answered. Nothing was sent.`);
    expect(answersOf(plan.taskId)).toEqual([APPROVED]);
    const other = sentAsk(working("Other"), "Plan?", "plan", [612]);
    const old = handleUpdate(db, tap(PHONE, 8888, `ok:${other.ask.id}`));
    expect(old.toast!.text).toBe(COPY_OUT_OF_DATE);
    expect(old.replies[0]!.text).toBe(COPY_OUT_OF_DATE);
    expect(answersOf(other.taskId)).toEqual([]);
    const wrong = handleUpdate(db, tap(PHONE, 611, `ok:${question.ask.id}`));
    expect(wrong.replies[0]!.text).toContain("is not a plan or a hand-back");
    expect(answersOf(question.taskId)).toEqual([]);
    expect(handleUpdate(db, tap(PHONE, 611, "whatever")).toast!.text).toBe(BUTTON_OUT_OF_DATE);
    expect(handleUpdate(db, tap(PHONE, 611, "ok:99999")).toast!.text).toBe(BUTTON_OUT_OF_DATE);
  });
});

describe("a tap on an ask that no longer waits", () => {
  function takenBack(kind: "plan" | "question") {
    const lead = createTask(db, "lead it", work, "lead").id;
    claimNextReadyTask(db);
    const slice = createTaskForAgent(db, lead, { title: "The slice", description: "do it", type: "investigator" }).id;
    readyTask(db, slice);
    claimNextReadyTask(db);
    db.prepare("UPDATE tasks SET state = 'failed' WHERE id = ?").run(lead);
    const sent = sentAsk(slice, "Back?", kind, [700]);
    db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(lead);
    return sent;
  }
  const tapData = (sent: { ask: { id: number } }, kind: "ok" | "k") => (kind === "ok" ? `ok:${sent.ask.id}` : `k:${sent.ask.id}:${Date.parse(phonePairing(db)!.keptTextAt!)}`);

  it("refuses Approve and a kept text's button on an ask taken back by its lead, the task's entries unchanged", () => {
    const sent = takenBack("plan");
    const before = entries(sent.taskId);
    const approve = handleUpdate(db, tap(PHONE, 700, tapData(sent, "ok")));
    expect(approve.replies[0]!.text).toBe(`default#${sent.taskId}: this ask is with its lead again. Nothing was sent.`);
    expect(entries(sent.taskId)).toEqual(before);
    db.prepare("UPDATE phone_pairing SET kept_text = 'words', kept_text_at = ? WHERE id = 1").run(new Date().toISOString());
    const kept = handleUpdate(db, tap(PHONE, 701, tapData(sent, "k")));
    expect(kept.replies[0]!.text).toContain("this ask is with its lead again");
    expect(entries(sent.taskId)).toEqual(before);
  });

  it("refuses them on an ask whose task is closed, the entries unchanged", () => {
    const sent = sentAsk(working("Closed"), "Plan?", "plan", [710]);
    closeTask(db, sent.taskId, "dropped");
    const before = entries(sent.taskId);
    expect(handleUpdate(db, tap(PHONE, 710, `ok:${sent.ask.id}`)).replies[0]!.text).toBe(`default#${sent.taskId} is closed.`);
    db.prepare("UPDATE phone_pairing SET kept_text = 'words', kept_text_at = ? WHERE id = 1").run(new Date().toISOString());
    const kept = handleUpdate(db, tap(PHONE, 711, `k:${sent.ask.id}:${Date.parse(phonePairing(db)!.keptTextAt!)}`));
    expect(kept.replies[0]!.text).toBe(`default#${sent.taskId} is closed.`);
    expect(entries(sent.taskId)).toEqual(before);
  });

  it("says already answered, not out of date, to Approve on a part that has no copy once the ask has ended", () => {
    const sent = sentAsk(working("Plan"), "Plan?", "plan", [720]);
    handleUpdate(db, reply(PHONE, "in words", 720));
    const stale = handleUpdate(db, tap(PHONE, 5555, `ok:${sent.ask.id}`));
    expect(stale.replies[0]!.text).toBe(`default#${sent.taskId}: this ask was already answered. Nothing was sent.`);
    expect(stale.replies[0]!.text).not.toBe(COPY_OUT_OF_DATE);
    expect(answersOf(sent.taskId)).toEqual(["in words"]);
  });
});

describe("an answer from the phone and a pull request's approval", () => {
  it("withdraws it as an answer from the page does, in the same transaction", () => {
    const id = createTask(db, "Widgets", work, "builder").id;
    claimNextReadyTask(db);
    const link = "https://github.com/acme/widgets/pull/1";
    const { pullRequest } = registerPullRequest(db, id, link);
    recordPullRequestStatus(db, pullRequest.id, { state: "open", head: "abc1234" + "0".repeat(33), base: "main" });
    sentAsk(id, "A question about it?", "question", [730]);
    approvePullRequest(db, id);
    expect(listPullRequests(db, id)[0]!.approvedHead).not.toBeNull();
    handleUpdate(db, reply(PHONE, "change the colour", 730));
    expect(listPullRequests(db, id)[0]!.approvedHead).toBeNull();
    const lines = (db.prepare("SELECT body FROM messages WHERE task_id = ? AND kind = 'system'").all(id) as { body: string }[]).map((m) => m.body);
    expect(lines.at(-1)).toBe("Approval of acme/widgets#1 withdrawn: you sent a message");
  });
});

describe("what is not the paired chat's, and what is not text", () => {
  it("ignores a stranger's text, reply and tap with valid data: nothing answered, not even a toast", () => {
    const plan = sentAsk(working("Plan"), "The plan?", "plan", [620]);
    expect(handleUpdate(db, text(STRANGER, "hello"))).toEqual({ replies: [], actions: [], log: [] });
    expect(handleUpdate(db, reply(STRANGER, "stolen", 620))).toEqual({ replies: [], actions: [], log: [] });
    expect(handleUpdate(db, tap(STRANGER, 620, `ok:${plan.ask.id}`))).toEqual({ replies: [], actions: [], log: [] });
    // A tap of the paired chat's id on a message of a group is no tap of the paired chat.
    const group: TelegramUpdate = { update_id: nextUpdate++, callback_query: { id: "g", data: `ok:${plan.ask.id}`, message: { message_id: 620, chat: { id: PHONE, type: "group" } } } };
    expect(handleUpdate(db, group)).toEqual({ replies: [], actions: [], log: [] });
    expect(answersOf(plan.taskId)).toEqual([]);
    expect(state(plan.taskId)).toBe("attention");
  });

  it("says text only to anything that is not text, from the paired chat alone", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [630]);
    const photo = (chatId: number): TelegramUpdate => ({ update_id: nextUpdate++, message: { message_id: 1, chat: { id: chatId, type: "private" }, reply_to_message: { message_id: 630 } } });
    expect(handleUpdate(db, photo(PHONE)).replies).toEqual([{ chatId: PHONE, text: NOT_TEXT }]);
    expect(handleUpdate(db, photo(STRANGER))).toEqual({ replies: [], actions: [], log: [] });
    expect(answersOf(id)).toEqual([]);
  });
});

describe("the same update, and a failure", () => {
  it("answers a delivered-twice update once", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [640]);
    const update = reply(PHONE, "once", 640);
    const first = handleUpdate(db, update);
    const second = handleUpdate(db, update);
    expect(first.replies).toHaveLength(1);
    expect(second).toEqual({ replies: [], actions: [], log: [] });
    expect(answersOf(id)).toEqual(["once"]);
    // With ids not trusted (a week of silence) the second delivery is refused by the ask's own check.
    const third = handleUpdate(db, update, new Date(), false);
    expect(third.replies[0]!.text).toContain("already answered");
    expect(answersOf(id)).toEqual(["once"]);
  });

  it("tells the chat and records the update when something other than a refusal fails: nothing reaches the task, the poller does not read it again", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [650]);
    db.exec("CREATE TRIGGER boom BEFORE INSERT ON messages WHEN NEW.answers IS NOT NULL BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const update = reply(PHONE, "fails", 650);
    const effect = handleUpdate(db, update);
    expect(effect.replies).toEqual([{ chatId: PHONE, text: UPDATE_FAILED }]);
    expect(effect.log[0]).toContain("boom");
    expect(effect.log[0]).not.toContain("fails");
    expect(phonePairing(db)!.lastUpdateId).toBe(update.update_id);
    expect(answersOf(id)).toEqual([]);
    expect(rowOf(openAskFor(db, id)!.id)).toMatchObject({ ended: null });
    expect(state(id)).toBe("attention");
    expect(handleUpdate(db, update)).toEqual({ replies: [], actions: [], log: [] });
  });
});

describe("the pairing code and the answers", () => {
  it("keeps a 6-digit text from the paired chat a pairing attempt while a code is pending, unless it replies to an ask", () => {
    const id = working();
    sentAsk(id, "Q?", "question", [660]);
    const { code } = startPairing(db);
    const wrong = code === "000000" ? "111111" : "000000";
    expect(handleUpdate(db, text(PHONE, wrong)).replies).toEqual([{ chatId: PHONE, text: WRONG_CODE_TEXT }]);
    expect(answersOf(id)).toEqual([]);
    expect(handleUpdate(db, reply(PHONE, wrong, 660)).replies[0]!.text).toBe(`Sent to default#${id}. Its agent resumes.`);
    expect(answersOf(id)).toEqual([wrong]);
    expect(phonePairing(db)!.codeAttempts).toBe(1);
  });
});

describe("tellTask with the ask's label for a text", () => {
  it("refuses a text for a question that is no longer the one waiting, and leaves the page's and the CLI's behaviour alone", () => {
    const id = working();
    askDeveloper(db, id, "First?");
    expect(() => tellTask(db, id, "late", { ask: `${id}-9` })).toThrow(AskNotWaitingError);
    expect(entries(id).filter((e) => e.kind === "developer")).toEqual([]);
    // A text with no label is the answer, and with the right one too.
    expect(tellTask(db, id, "ok", { ask: `${id}-1` })).toMatchObject({ outcome: "answered" });
    // Once answered, the same label refuses; no label keeps it as context.
    expect(() => tellTask(db, id, "again", { ask: `${id}-1` })).toThrow(AskNotWaitingError);
    expect(tellTask(db, id, "again")).toMatchObject({ outcome: "kept" });
  });
});
