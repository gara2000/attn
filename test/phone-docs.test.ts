import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { addDoc, askDeveloper, createTask, listOpenAsks, openDatabase, removeDoc, tellTask, editDoc, type OpenAsk } from "../src/core/index.js";
import { BUTTON_OUT_OF_DATE, COPY_OUT_OF_DATE, DOC_CHANGED, DOC_REMOVED, docsClosedLine } from "../src/core/phone-answers.js";
import { askButtons, docsOf, forgetAllAsks, moreData, phoneAskRows, queueAskForPhone, recordPartSent, refreshOf, setStaged, stagedOf, DOCS_NOT_SHOWN, nextToSend } from "../src/core/phone-asks.js";
import { handleUpdate, HELP_TEXT, recordBot, startPairing, type TelegramUpdate } from "../src/core/phone.js";
import { RUN_HOME } from "./run-home.js";

// Reading an ask's docs from the phone (ADR 0017, decision 9, task 324), as the core decides it: no network.
const PHONE = 111;
const STRANGER = 999;
let home: string;
let work: string;
let db: DatabaseSync;
let nextUpdate = 1;
let nextTelegramId = 100;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-phone-docs-")));
  process.env.SAMEBOARD_HOME = home;
  work = join(home, "work");
  mkdirSync(work);
  execFileSync("git", ["init", "-q", work]);
  db = openDatabase();
  recordBot(db, "sameboard_test_bot");
  const { code } = startPairing(db);
  handleUpdate(db, text(PHONE, code));
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

function text(chatId: number, body: string): TelegramUpdate {
  return { update_id: nextUpdate++, message: { message_id: nextTelegramId++, date: Math.floor(Date.now() / 1000) + 1, chat: { id: chatId, type: "private", first_name: "Firas" }, text: body } };
}
const tap = (chatId: number, messageId: number, data: string): TelegramUpdate => ({
  update_id: nextUpdate++,
  callback_query: { id: `cb${nextUpdate}`, data, message: { message_id: messageId, chat: { id: chatId, type: "private" } } },
});

function working(title = "Phone"): number {
  const id = createTask(db, "Ask me things", work, "investigator", undefined, "ready", undefined, [], title).id;
  db.prepare("UPDATE tasks SET state = 'doing' WHERE id = ?").run(id);
  return id;
}
const LONG = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}: ${"words ".repeat(30)}`.trim()).join("\n\n");
function sentAsk(kind: "question" | "plan" = "plan", taskId = working()) {
  const ask = askDeveloper(db, taskId, "Plan is in the doc.", kind);
  expect(queueAskForPhone(db, ask.id, PHONE)).toBe(true);
  const msg = nextTelegramId++;
  expect(recordPartSent(db, rowOf(ask.id).id, 0, msg, 1)).toBe(true);
  return { ask, msg, taskId, label: `default#${taskId}` };
}
const rowOf = (askId: number) => phoneAskRows(db).find((r) => r.messageId === askId)!;
const conversation = (taskId: number) => db.prepare("SELECT id, body FROM messages WHERE task_id = ? ORDER BY id").all(taskId);
const doc = (taskId: number, title = "Plan", body = LONG) => addDoc(db, { task: taskId }, title, body);
const stampOf = (data: string) => data.split(":")[4]!;

describe("the buttons", () => {
  it("is one per doc of the asking task, last, two to a row, with no cap, each under 64 bytes", () => {
    const { ask, taskId } = sentAsk("plan");
    for (let i = 1; i <= 25; i++) doc(taskId, `Doc number ${i}`, "x");
    addDoc(db, { project: "default" }, "A project doc", "never");
    const open = listOpenAsks(db).find((a) => a.id === ask.id)!;
    const rows = askButtons(open, docsOf(db, open))!;
    expect(rows[0]).toEqual([{ text: "✅ Approve", data: `ok:${ask.id}` }]);
    expect(rows.slice(1).flat()).toHaveLength(25);
    expect(rows.slice(1).every((r, i, all) => r.length === (i === all.length - 1 ? 1 : 2))).toBe(true);
    expect(rows.slice(1).flat().map((b) => b.text)).not.toContain("📄 A project doc");
    expect(rows.flat().every((b) => Buffer.byteLength(b.data) <= 64)).toBe(true);
  });

  it("is there for a question with no decision, labelled and cut at 40", () => {
    const { ask, taskId } = sentAsk("question");
    doc(taskId, "Plan");
    doc(taskId, "T".repeat(80));
    const open = listOpenAsks(db).find((a) => a.id === ask.id)!;
    const rows = askButtons(open, docsOf(db, open))!;
    expect(rows).toHaveLength(1);
    expect(rows[0]![0]!.text).toBe("📄 Plan");
    expect([...rows[0]![1]!.text]).toHaveLength(40);
    expect(askButtons(open, [])).toBeUndefined();
  });

  it("stay on a refreshed message after a pick", () => {
    const taskId = working();
    doc(taskId);
    const ask = askDeveloper(db, taskId, "Which?", "question", [
      { title: "A", options: [{ label: "x" }, { label: "y" }] },
      { title: "B", options: [{ label: "z" }, { label: "w" }] },
    ]);
    queueAskForPhone(db, ask.id, PHONE);
    const msg = nextTelegramId++;
    recordPartSent(db, rowOf(ask.id).id, 0, msg, 1);
    const effect = handleUpdate(db, tap(PHONE, msg, `p:${ask.id}:1:1`));
    expect(effect.actions).toEqual([{ kind: "refresh", rowId: rowOf(ask.id).id }]);
    const edit = refreshOf(db, rowOf(ask.id).id)!;
    expect(edit.buttons!.at(-1)).toEqual([{ text: "📄 Plan", data: expect.stringMatching(/^d:\d+:\d+:1$/) }]);
    expect(edit.fallback!.text).toContain(DOCS_NOT_SHOWN);
    expect(edit.fallback!.buttons!.flat().map((b) => b.text)).not.toContain("📄 Plan");
    expect(edit.fallback!.buttons!.flat().map((b) => b.text)).toContain("● 1.1 x");
  });

  it("has a fallback without them only when there are docs, and the sender carries it", () => {
    const { taskId } = working() && { taskId: working() };
    const ask = askDeveloper(db, taskId, "Which?", "plan");
    queueAskForPhone(db, ask.id, PHONE);
    expect(nextToSend(db)!.fallback).toBeUndefined();
    doc(taskId);
    const next = nextToSend(db)!;
    expect(next.buttons!.flat().map((b) => b.text)).toEqual(["✅ Approve", "📄 Plan"]);
    expect(next.fallback!.buttons).toEqual([[{ text: "✅ Approve", data: `ok:${ask.id}` }]]);
  });
});

describe("a tap on a doc's button", () => {
  it("sends the title and the first part, with More, and changes nothing", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId, "Plan <v1> & more");
    const before = { conversation: conversation(taskId), rows: phoneAskRows(db), open: listOpenAsks(db).map((a) => a.id), docs: db.prepare("SELECT * FROM docs").all() };
    const effect = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`));
    expect(effect.toast).toEqual({ id: expect.any(String), text: expect.stringMatching(/^Sending part 1\/\d+\.$/) });
    expect(effect.log).toEqual([]);
    expect(effect.actions).toEqual([]);
    const [part] = effect.replies;
    expect(effect.replies).toHaveLength(1);
    expect(part!.html).toBe(true);
    expect(part!.text).toMatch(/^📄 <b>Plan &lt;v1&gt; &amp; more<\/b> \(1\/\d+\)\n\nParagraph 1: /);
    expect(part!.text.length).toBeLessThanOrEqual(3800);
    expect(part!.buttons).toEqual([[{ text: expect.stringMatching(/^More ▸ 2\/\d+$/), data: moreData(ask.id, d.id, 2, stampOf(part!.buttons![0]![0]!.data)) }]]);
    expect(Buffer.byteLength(part!.buttons![0]![0]!.data)).toBeLessThanOrEqual(64);
    expect({ conversation: conversation(taskId), rows: phoneAskRows(db), open: listOpenAsks(db).map((a) => a.id), docs: db.prepare("SELECT * FROM docs").all() }).toEqual(before);
  });

  it("sends a short doc whole with no count and no More", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId, "Short", "Just this.");
    const [part] = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`)).replies;
    expect(part!.text).toBe("📄 <b>Short</b>\n\nJust this.");
    expect(part!.buttons).toBeUndefined();
  });

  it("walks every part with More, each under the limit, the last with none, and the parts make the whole text", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    let reply = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`)).replies[0]!;
    const bodies: string[] = [];
    for (let n = 1; ; n++) {
      expect(reply.text.length).toBeLessThanOrEqual(3800);
      bodies.push(reply.text.replace(/^[^\n]*\n\n/, ""));
      const more = reply.buttons?.[0]?.[0];
      if (more === undefined) break;
      expect(more.text).toMatch(new RegExp(`^More ▸ ${n + 1}/`));
      // A "More" message is in no row: any message id taps it.
      reply = handleUpdate(db, tap(PHONE, 9999 + n, more.data)).replies[0]!;
      expect(reply.text).toContain(`(${n + 1}/`);
    }
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.join("\n\n").replace(/\s+/g, " ")).toBe(LONG.replace(/\s+/g, " "));
  });

  it("says the doc changed since part 1 when it was written between the parts, and keeps saying it", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    const first = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`)).replies[0]!;
    expect(first.text).not.toContain(DOC_CHANGED);
    const unchanged = handleUpdate(db, tap(PHONE, 500, first.buttons![0]![0]!.data)).replies[0]!;
    expect(unchanged.text).not.toContain(DOC_CHANGED);
    editDoc(db, d.id, { body: LONG.replace("Paragraph 1:", "Paragraph one:"), since: d.updatedAt });
    const second = handleUpdate(db, tap(PHONE, 500, first.buttons![0]![0]!.data)).replies[0]!;
    expect(second.text).toContain(`\n${DOC_CHANGED}\n\n`);
    const third = handleUpdate(db, tap(PHONE, 501, second.buttons![0]![0]!.data)).replies[0]!;
    expect(third.text).toContain(DOC_CHANGED);
  });

  it("tells a part that is gone when the doc became shorter, and sends nothing of the doc", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    const first = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`)).replies[0]!;
    const later = moreData(ask.id, d.id, 3, stampOf(first.buttons![0]![0]!.data));
    editDoc(db, d.id, { body: "Now very short.", since: d.updatedAt });
    const effect = handleUpdate(db, tap(PHONE, 501, later));
    expect(effect.toast!.text).toBe("Part 3 no longer exists.");
    expect(effect.replies[0]!.text).toBe(`📄 <b>Plan</b>: the doc is now shorter (1 part): part 3 no longer exists.\n${DOC_CHANGED}`);
    expect(effect.replies[0]!.text).not.toContain("short.");
  });

  it("says a doc removed was removed, and the same for a doc moved to another task", () => {
    const { ask, msg, taskId } = sentAsk();
    const gone = doc(taskId, "Gone");
    const moved = doc(taskId, "Moved");
    removeDoc(db, gone.id);
    const other = working("Other");
    db.prepare("UPDATE docs SET task_id = ? WHERE id = ?").run(other, moved.id);
    for (const id of [gone.id, moved.id, 987654]) {
      const effect = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${id}:1`));
      expect(effect.toast!.text).toBe(DOC_REMOVED);
      expect(effect.replies).toEqual([{ chatId: PHONE, text: DOC_REMOVED }]);
    }
  });

  it("reaches no project doc and no other task's doc, by a button's data made by hand", () => {
    const { ask, msg } = sentAsk();
    const project = addDoc(db, { project: "default" }, "Secret project doc", "project text");
    const other = doc(working("Other"), "Other plan", "other text");
    for (const id of [project.id, other.id]) {
      const effect = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${id}:1`));
      expect(JSON.stringify(effect)).not.toMatch(/project text|other text|Secret|Other plan/);
      expect(effect.replies[0]!.text).toBe(DOC_REMOVED);
      const more = handleUpdate(db, tap(PHONE, 800, moreData(ask.id, id, 2, "abc")));
      expect(JSON.stringify(more)).not.toMatch(/project text|other text/);
    }
    // No bot command for a doc: it is any other command, the help text.
    expect(handleUpdate(db, text(PHONE, "/doc Plan")).replies).toEqual([{ chatId: PHONE, text: HELP_TEXT }]);
  });

  it("gets nothing, not even a toast, from a chat that is not the paired one", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    expect(handleUpdate(db, tap(STRANGER, msg, `d:${ask.id}:${d.id}:1`))).toEqual({ replies: [], actions: [], log: [] });
    expect(handleUpdate(db, tap(STRANGER, msg, moreData(ask.id, d.id, 2, "abc")))).toEqual({ replies: [], actions: [], log: [] });
  });

  it("is refused once the ask no longer waits: answered on the Mac and not yet marked, answered from the phone", () => {
    const first = sentAsk();
    const d = doc(first.taskId);
    const part1 = handleUpdate(db, tap(PHONE, first.msg, `d:${first.ask.id}:${d.id}:1`)).replies[0]!;
    // Answered on the Mac: its row is not marked yet.
    tellTask(db, first.taskId, "Approved.");
    expect(rowOf(first.ask.id).ended).toBeNull();
    for (const data of [`d:${first.ask.id}:${d.id}:1`, part1.buttons![0]![0]!.data]) {
      const effect = handleUpdate(db, tap(PHONE, first.msg, data));
      expect(effect.toast!.text).toBe("Not shown.");
      expect(effect.replies).toEqual([{ chatId: PHONE, text: docsClosedLine(first.label) }]);
    }
    // Answered from the phone.
    const second = sentAsk();
    const e = doc(second.taskId, "Plan");
    const p1 = handleUpdate(db, tap(PHONE, second.msg, `d:${second.ask.id}:${e.id}:1`)).replies[0]!;
    handleUpdate(db, tap(PHONE, second.msg, `ok:${second.ask.id}`));
    expect(rowOf(second.ask.id).ended).toBe("phone");
    for (const data of [`d:${second.ask.id}:${e.id}:1`, p1.buttons![0]![0]!.data]) {
      expect(handleUpdate(db, tap(PHONE, second.msg, data)).replies).toEqual([{ chatId: PHONE, text: docsClosedLine(second.label) }]);
    }
  });

  it("says an old copy of the ask's message is out of date, but reads from a More message of no row", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    const effect = handleUpdate(db, tap(PHONE, msg + 50, `d:${ask.id}:${d.id}:1`));
    expect(effect.toast!.text).toBe(COPY_OUT_OF_DATE);
    expect(effect.replies).toEqual([{ chatId: PHONE, text: COPY_OUT_OF_DATE }]);
  });

  it("is out of date after a new pairing or `phone remove` forgot the asks", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    const more = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`)).replies[0]!.buttons![0]![0]!.data;
    forgetAllAsks(db);
    for (const data of [`d:${ask.id}:${d.id}:1`, more]) {
      const effect = handleUpdate(db, tap(PHONE, msg, data));
      expect(effect.toast!.text).toBe(BUTTON_OUT_OF_DATE);
      expect(effect.replies).toEqual([]);
    }
  });

  it("is out of date for data of another shape", () => {
    const { ask, msg, taskId } = sentAsk();
    const d = doc(taskId);
    const bad = [
      `d:${ask.id}:${d.id}:0`,
      `d:${ask.id}:${d.id}:1:abc`,
      `d:${ask.id}:${d.id}:2`,
      `d:${ask.id}:${d.id}:2:not-a-number`,
      `d:${ask.id}:${d.id}:2:ABC`,
      `d:${ask.id}:${d.id}`,
      `d:${ask.id}:x:1`,
      `d:${ask.id}:${d.id}:-1`,
      `d:${ask.id}:${d.id}:1:`,
      `d:${ask.id}:${d.id}:2:abc:def`,
      `d::${d.id}:1`,
      `d:99999999999999999999:${d.id}:1`,
      `d:${ask.id}:${d.id}:9999999`,
      `d:${ask.id + 777}:${d.id}:1`,
      `doc:${ask.id}:${d.id}:1`,
    ];
    for (const data of bad) {
      const effect = handleUpdate(db, tap(PHONE, msg, data));
      expect(effect.toast!.text, data).toBe(BUTTON_OUT_OF_DATE);
      expect(effect.replies, data).toEqual([]);
    }
  });

  it("leaves what is staged alone, and works while the ask's parts no longer match", () => {
    const taskId = working();
    const d = doc(taskId, "Plan", "text");
    const ask = askDeveloper(db, taskId, "Which?", "question", [
      { title: "A", options: [{ label: "x" }, { label: "y" }] },
      { title: "B", options: [{ label: "z" }, { label: "w" }] },
    ]);
    queueAskForPhone(db, ask.id, PHONE);
    const msg = nextTelegramId++;
    recordPartSent(db, rowOf(ask.id).id, 0, msg, 1);
    setStaged(db, rowOf(ask.id).id, { picks: [1, null], comment: "kept" });
    // The ask's text would now be longer than what was sent: picks are refused, a doc is still read.
    db.prepare("UPDATE phone_asks SET telegram_message_ids = ? WHERE id = ?").run(JSON.stringify([msg, msg + 1]), rowOf(ask.id).id);
    const effect = handleUpdate(db, tap(PHONE, msg, `d:${ask.id}:${d.id}:1`));
    expect(effect.replies[0]!.text).toContain("text");
    expect(stagedOf(rowOf(ask.id), { decisions: ask.decisions })).toEqual({ picks: [1, null], comment: "kept" });
  });
});
