// Pictures and PDFs attached to a conversation entry from the message box (task 243,
// slice S2 of media-support#128): what the core keeps and refuses, and the routes that
// take them and serve them back.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  addNote,
  askDeveloper,
  AttachmentError,
  attachmentKind,
  attachmentPath,
  checkAttachments,
  claimNextReadyTask,
  createTask,
  getTask,
  listAttachments,
  listConversation,
  MAX_PDF_BYTES,
  MAX_PICTURE_BYTES,
  openDatabase,
  pauseTask,
  requestPause,
  tellTask,
  undeliveredContext,
  type AttachmentInput,
} from "../src/core/index.js";
import { CONTENT_SECURITY_POLICY, MESSAGE_BODY_LIMIT, startPageListener, TOO_LARGE } from "../src/daemon/page.js";
import { BEFORE_ATTACHMENTS, TWO_DECISIONS } from "./asks.js";
import { keyedFetch, pageKey } from "./page-key.js";
import { RUN_HOME } from "./run-home.js";

// The smallest files of each kind, by their first bytes: what the core judges.
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, ...Buffer.from("JFIF")]);
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([4, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const TEXT = Buffer.from("just some text, named .png");

/** A file of `kind` padded to `size` bytes. */
const sized = (head: Buffer, size: number) => Buffer.concat([head, Buffer.alloc(size - head.length)]);

let home: string;
let work: string;
let db: DatabaseSync;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-attachments-")));
  work = join(home, "work");
  mkdirSync(work);
  process.env.SAMEBOARD_HOME = home;
  db = openDatabase();
});
afterEach(() => {
  db.close();
  process.env.SAMEBOARD_HOME = RUN_HOME;
  rmSync(home, { recursive: true, force: true });
});

const dir = () => join(home, "attachments");
const files = () => (existsSync(dir()) ? readdirSync(dir()).sort() : []);
const rows = () => db.prepare("SELECT * FROM attachments ORDER BY id").all();
const messages = () => db.prepare("SELECT kind, body FROM messages ORDER BY id").all();

/** A task whose agent is at work. */
const working = () => {
  const id = createTask(db, "Working", work, "investigator").id;
  // A task answered earlier is Ready again, and older: claimed on the way.
  while (getTask(db, id).state !== "doing") expect(claimNextReadyTask(db)).toBeDefined();
  return id;
};
/** A task waiting on a question, with `decisions` if given. */
const asking = (decisions = [] as typeof TWO_DECISIONS) => {
  const id = working();
  askDeveloper(db, id, "Which?", "question", decisions);
  return id;
};

describe("the kind of a file", () => {
  it("is judged by its first bytes: the four pictures and the PDF", () => {
    expect([PNG, JPEG, GIF, WEBP, PDF].map((b) => attachmentKind(b))).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "application/pdf",
    ]);
  });

  it("is none of them for an SVG, a text file, an empty file or a RIFF that is not WebP", () => {
    for (const bytes of [SVG, TEXT, Buffer.alloc(0), Buffer.from("RIFF\x04\x00\x00\x00WAVEfmt ")]) {
      expect(attachmentKind(bytes)).toBeUndefined();
    }
  });
});

describe("the checks", () => {
  const one = (name: string, content: Buffer): AttachmentInput[] => [{ name, content }];

  it("takes a picture of exactly 5 MB and a PDF of exactly 10 MB, the limits being decimal", () => {
    expect(MAX_PICTURE_BYTES).toBe(5_000_000);
    expect(MAX_PDF_BYTES).toBe(10_000_000);
    expect(checkAttachments(one("big.png", sized(PNG, 5_000_000)))).toMatchObject([{ name: "big.png", kind: "image/png" }]);
    expect(checkAttachments(one("big.pdf", sized(PDF, 10_000_000)))).toMatchObject([{ name: "big.pdf", kind: "application/pdf" }]);
  });

  it("refuses, naming the reason: a wrong kind, a picture over 5 MB, a PDF over 10 MB, a sixth file", () => {
    expect(() => checkAttachments(one("drawing.svg", SVG))).toThrow(
      "drawing.svg is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content. Nothing was sent.",
    );
    expect(() => checkAttachments(one("fake.png", TEXT))).toThrow("fake.png is not a PNG, JPEG, GIF or WebP picture or a PDF");
    expect(() => checkAttachments(one("huge.jpg", sized(JPEG, 5_000_001)))).toThrow(
      "huge.jpg is over 5 MB, the limit for a picture (it is 5.0 MB). Nothing was sent.",
    );
    expect(() => checkAttachments(one("huge.pdf", sized(PDF, 10_000_001)))).toThrow("huge.pdf is over 10 MB, the limit for a PDF (it is 10 MB).");
    // A PDF's limit is not a picture's: a picture of 6 MB is refused, a PDF of 6 MB taken.
    expect(() => checkAttachments(one("six.gif", sized(GIF, 6_000_000)))).toThrow(AttachmentError);
    expect(checkAttachments(one("six.pdf", sized(PDF, 6_000_000)))).toHaveLength(1);
    const six = Array.from({ length: 6 }, (_, i) => ({ name: `${i}.png`, content: PNG }));
    expect(() => checkAttachments(six)).toThrow("A message carries at most 5 attachments; this one has 6. Nothing was sent.");
    expect(checkAttachments(six.slice(0, 5))).toHaveLength(5);
    expect(() => checkAttachments(one("   ", PNG))).toThrow("An attachment has no name.");
  });
});

describe("keeping an entry's attachments", () => {
  it("keeps each file under attachments/, named by its row's id, the database holding its row and none of its content", () => {
    const id = working();
    tellTask(db, id, "the layout is broken", { attachments: [{ name: "screen shot.png", content: PNG }, { name: "spec.pdf", content: PDF }] });
    const [entry] = listConversation(db, id);
    expect(entry!.body).toBe("the layout is broken");
    expect(rows()).toEqual([
      { id: 1, message_id: entry!.id, name: "screen shot.png", kind: "image/png", size: PNG.length, created_at: expect.any(String) },
      { id: 2, message_id: entry!.id, name: "spec.pdf", kind: "application/pdf", size: PDF.length, created_at: expect.any(String) },
    ]);
    expect(files()).toEqual(["1", "2"]);
    expect(readFileSync(join(dir(), "1")).equals(PNG)).toBe(true);
    expect(readFileSync(join(dir(), "2")).equals(PDF)).toBe(true);
    expect(attachmentPath(db, 2)).toBe(join(home, "attachments", "2"));
    // No column of the database holds the content.
    const db2 = readFileSync(join(home, "sameboard.db"));
    expect(db2.includes(PDF)).toBe(false);
    expect([...listAttachments(db, id)]).toEqual([[entry!.id, [expect.objectContaining({ id: 1, name: "screen shot.png" }), expect.objectContaining({ id: 2 })]]]);
  });

  it("keeps a row fixed once written", () => {
    const id = working();
    tellTask(db, id, "see", { attachments: [{ name: "a.png", content: PNG }] });
    expect(() => db.prepare("UPDATE attachments SET name = 'b.png'").run()).toThrow("an attachment is fixed once written");
  });

  it("goes with every message the box sends: an answer, an answer by picks (the recommended ones too), what resumes, a message to a working agent, an urgent one", () => {
    const answer = asking();
    expect(tellTask(db, answer, "this one", { attachments: [{ name: "a.png", content: PNG }] }).outcome).toBe("answered");
    // Picks are the entry's text: files with picks and no comment are taken.
    const picked = asking(TWO_DECISIONS);
    expect(tellTask(db, picked, { picks: [1, 3] }, { attachments: [{ name: "b.jpg", content: JPEG }] }).outcome).toBe("answered");
    const recommended = asking(TWO_DECISIONS);
    expect(tellTask(db, recommended, { picks: "recommended" }, { attachments: [{ name: "c.gif", content: GIF }] }).outcome).toBe("answered");
    const paused = working();
    requestPause(db, paused);
    pauseTask(db, paused);
    expect(tellTask(db, paused, "go on", { attachments: [{ name: "d.webp", content: WEBP }] }).outcome).toBe("resumed");
    const busy = working();
    expect(tellTask(db, busy, "also", { attachments: [{ name: "e.pdf", content: PDF }] })).toMatchObject({ outcome: "kept", urgent: false });
    expect(tellTask(db, busy, "stop", { now: true, attachments: [{ name: "f.png", content: PNG }] })).toMatchObject({ outcome: "kept", urgent: true });
    const named = (task: number) => [...listAttachments(db, task).values()].flat().map((a) => a.name);
    expect([answer, picked, recommended, paused].map(named)).toEqual([["a.png"], ["b.jpg"], ["c.gif"], ["d.webp"]]);
    expect(named(busy)).toEqual(["e.pdf", "f.png"]);
    // Each on the entry the developer wrote, never on the question.
    for (const task of [answer, picked, recommended]) {
      const [entry] = [...listAttachments(db, task).keys()];
      expect(listConversation(db, task).find((m) => m.id === entry)).toMatchObject({ kind: "developer" });
    }
    expect(files()).toHaveLength(6);
  });

  it("refuses an attachment with no text, saying to add a line, and records nothing", () => {
    const id = asking();
    expect(() => tellTask(db, id, "   ", { attachments: [{ name: "a.png", content: PNG }] })).toThrow(
      "An attachment goes with a line of text: add a line saying what it is. Nothing was sent.",
    );
    // Without attachments, an empty message is refused as before.
    expect(() => tellTask(db, id, "  ")).toThrow("The message is empty. Write what the agent should know.");
    expect(getTask(db, id).state).toBe("attention");
    expect(rows()).toEqual([]);
    expect(files()).toEqual([]);
  });

  it("records nothing, neither the entry nor a file, when one file of several is refused", () => {
    const id = asking();
    const before = messages();
    for (const attachments of [
      [{ name: "ok.png", content: PNG }, { name: "bad.svg", content: SVG }],
      [{ name: "ok.png", content: PNG }, { name: "huge.png", content: sized(PNG, 5_000_001) }],
      [{ name: "ok.png", content: PNG }, { name: "huge.pdf", content: sized(PDF, 20_000_001) }],
      Array.from({ length: 6 }, (_, i) => ({ name: `${i}.png`, content: PNG })),
    ]) {
      expect(() => tellTask(db, id, "see", { attachments })).toThrow(AttachmentError);
    }
    expect(messages()).toEqual(before);
    expect(getTask(db, id).state).toBe("attention");
    expect(rows()).toEqual([]);
    expect(files()).toEqual([]);
  });

  it("removes the files written when the message is refused after them, the rows gone with the transaction", () => {
    const id = working();
    // A file already where the next one goes: writing it fails after the first is written.
    mkdirSync(dir());
    rmSync(join(dir(), "2"), { force: true });
    mkdirSync(join(dir(), "2"));
    expect(() => tellTask(db, id, "see", { attachments: [{ name: "a.png", content: PNG }, { name: "b.png", content: PNG }] })).toThrow();
    expect(rows()).toEqual([]);
    expect(messages()).toEqual([]);
    expect(files()).toEqual(["2"]);
  });

  it("overwrites a file left at the next id with no row, and goes on taking attachments", () => {
    // Left by a write that never committed: a full disk, a daemon that died, a database restored beside newer files.
    mkdirSync(dir());
    writeFileSync(join(dir(), "1"), "stale, half written");
    writeFileSync(join(dir(), "2"), "stale too");
    const id = working();
    tellTask(db, id, "first", { attachments: [{ name: "a.png", content: PNG }] });
    tellTask(db, id, "second", { attachments: [{ name: "b.pdf", content: PDF }] });
    expect(rows()).toHaveLength(2);
    expect(readFileSync(join(dir(), "1")).equals(PNG)).toBe(true);
    expect(readFileSync(join(dir(), "2")).equals(PDF)).toBe(true);
  });

  it("removes a file left by a write that failed part-way, so the same id is free next time", () => {
    const id = working();
    mkdirSync(dir());
    // The second file cannot be written (a directory stands at its name): the first, written, is removed with the rows.
    mkdirSync(join(dir(), "2"));
    expect(() => tellTask(db, id, "see", { attachments: [{ name: "a.png", content: PNG }, { name: "b.png", content: PNG }] })).toThrow();
    expect(files()).toEqual(["2"]);
    rmSync(join(dir(), "2"), { recursive: true });
    tellTask(db, id, "again", { attachments: [{ name: "a.png", content: PNG }, { name: "b.png", content: PNG }] });
    expect(files()).toEqual(["1", "2"]);
    expect(rows()).toHaveLength(2);
  });

  it("leaves the text the agent is given as it is: a message with attachments is its text alone", () => {
    const id = working();
    tellTask(db, id, "plain");
    tellTask(db, id, "with a picture", { attachments: [{ name: "a.png", content: PNG }] });
    expect(undeliveredContext(db, id).map((m) => m.body)).toEqual(["plain", "with a picture"]);
  });

  it("is a schema step that upgrades a store from before it, every entry kept", () => {
    const id = working();
    tellTask(db, id, "before");
    addNote(db, id, "a note");
    const before = messages();
    db.exec(BEFORE_ATTACHMENTS);
    db.close();
    db = openDatabase();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 56 });
    expect(messages()).toEqual(before);
    expect(rows()).toEqual([]);
    expect(readdirSync(join(home, "backups"))).toHaveLength(1);
  });
});

describe("the routes", () => {
  let url: string;
  let close: () => Promise<void>;
  beforeEach(async () => {
    const page = await startPageListener(db, {
      key: pageKey(),
      port: 0,
      home,
      build: "sameboard 9.9.9 (test)",
      startedAt: new Date().toISOString(),
      maxAgents: () => 1,
      watch: openDatabase(),
      watchMs: 20,
    });
    url = page.url;
    close = () => page.close();
  });
  afterEach(() => close());

  const post = async (path: string, body: unknown) => {
    const response = await keyedFetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const upload = (name: string, content: Buffer) => ({ name, data: content.toString("base64") });
  const conversation = async (id: number) => (await (await keyedFetch(`${url}/api/tasks/${id}`)).json()).conversation;

  it("takes files in base64 with a message, and the conversation names them under their entry", async () => {
    const id = asking();
    const r = await post(`/api/tasks/${id}/messages`, { text: "look", attachments: [upload("shot.png", PNG), upload("spec.pdf", PDF)] });
    expect(r).toMatchObject({ status: 200, body: { outcome: "answered" } });
    const said = await conversation(id);
    expect(said[0].attachments).toEqual([]);
    expect(said[1]).toMatchObject({
      kind: "developer",
      text: "look",
      attachments: [
        { id: 1, name: "shot.png", kind: "image/png", size: PNG.length, missing: false },
        { id: 2, name: "spec.pdf", kind: "application/pdf", size: PDF.length, missing: false },
      ],
    });
  });

  it("takes files with the developer's note on a human task, and refuses a note on an agent's task and a message on a human task (slice E)", async () => {
    const id = createTask(db, "Mine", work, "human").id;
    const r = await post(`/api/tasks/${id}/notes`, { text: "the bank's letter", attachments: [upload("letter.pdf", PDF)] });
    expect(r).toEqual({ status: 200, body: { id, project: "default", state: "ready" } });
    expect((await conversation(id))[0]).toMatchObject({
      kind: "developer",
      text: "the bank's letter",
      handedOver: false,
      attachments: [{ name: "letter.pdf", kind: "application/pdf", size: PDF.length, missing: false }],
    });
    const told = await post(`/api/tasks/${id}/messages`, { text: "hi" });
    expect(told).toEqual({ status: 409, body: { error: `default#${id} is a human task: no agent reads messages on it. Write a note with sameboard task note ${id}.` } });
    const agent = working();
    const noted = await post(`/api/tasks/${agent}/notes`, { text: "hi" });
    expect(noted).toEqual({ status: 409, body: { error: expect.stringContaining(`Write to its agent with sameboard task tell ${agent}.`) } });
    expect(await post(`/api/tasks/${id}/notes`, { text: " " })).toMatchObject({ status: 400 });
    expect(await post(`/api/tasks/${id}/notes`, { text: "x", now: true })).toMatchObject({ status: 400 });
    expect(await post(`/api/tasks/999/notes`, { text: "x" })).toMatchObject({ status: 404 });
  });

  it("shows what an agent attached to its hand-back and note, in the conversation and in the Attention queue (task 246)", async () => {
    const id = working();
    addNote(db, id, "a milestone", [{ name: "plot.png", content: PNG }]);
    askDeveloper(db, id, "Done: see the page", "handback", [], "nothing to deliver in a test", [{ name: "page.png", content: PNG }]);
    const said = await conversation(id);
    expect(said.map((m: { kind: string; attachments: { name: string }[] }) => [m.kind, m.attachments.map((a) => a.name)])).toEqual([
      ["note", ["plot.png"]],
      ["question", ["page.png"]],
    ]);
    const asks = await (await keyedFetch(`${url}/api/asks`)).json();
    expect(asks).toMatchObject([{ kind: "handback", attachments: [{ id: 2, name: "page.png", kind: "image/png", size: PNG.length, missing: false }] }]);
  });

  it("takes files with picks, the recommended ones too, and with an urgent message", async () => {
    const id = asking(TWO_DECISIONS);
    expect(await post(`/api/tasks/${id}/messages`, { picks: "recommended", ask: `${id}-1`, attachments: [upload("a.png", PNG)] })).toMatchObject({
      status: 200,
      body: { outcome: "answered" },
    });
    const busy = working();
    expect(await post(`/api/tasks/${busy}/messages`, { text: "now", now: true, attachments: [upload("b.pdf", PDF)] })).toMatchObject({ status: 200 });
    expect((await conversation(busy))[0]).toMatchObject({ urgent: true, attachments: [{ name: "b.pdf" }] });
  });

  it("refuses, with the reason and nothing recorded: a wrong kind, too large, too many, no text", async () => {
    const id = asking();
    const refusals: [unknown, string][] = [
      [{ text: "x", attachments: [upload("a.svg", SVG)] }, "a.svg is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content. Nothing was sent."],
      [{ text: "x", attachments: [upload("a.png", TEXT)] }, "a.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content. Nothing was sent."],
      [{ text: "x", attachments: [upload("a.png", sized(PNG, 5_000_001))] }, "a.png is over 5 MB, the limit for a picture (it is 5.0 MB). Nothing was sent."],
      [{ text: "x", attachments: Array.from({ length: 6 }, () => upload("a.png", PNG)) }, "A message carries at most 5 attachments; this one has 6. Nothing was sent."],
      [{ text: " ", attachments: [upload("a.png", PNG)] }, "An attachment goes with a line of text: add a line saying what it is. Nothing was sent."],
    ];
    for (const [body, error] of refusals) expect(await post(`/api/tasks/${id}/messages`, body)).toEqual({ status: 400, body: { error } });
    expect(rows()).toEqual([]);
    expect(files()).toEqual([]);
    expect(getTask(db, id).state).toBe("attention");
  });

  it("takes five PDFs at their limit in one message, and refuses a body over that with 413, recording nothing", async () => {
    const id = working();
    const big = upload("big.pdf", sized(PDF, MAX_PDF_BYTES));
    const five = { text: "five", attachments: Array.from({ length: 5 }, () => big) };
    expect(JSON.stringify(five).length).toBeLessThan(MESSAGE_BODY_LIMIT);
    expect(await post(`/api/tasks/${id}/messages`, five)).toMatchObject({ status: 200 });
    expect(files()).toHaveLength(5);
    const over = { text: "x".repeat(MESSAGE_BODY_LIMIT), attachments: [] };
    expect(await post(`/api/tasks/${id}/messages`, over)).toEqual({ status: 413, body: { error: TOO_LARGE } });
    expect(listConversation(db, id)).toHaveLength(1);
  }, 60_000);

  it("leaves a message without attachments as it was: the same answer, no attachments in the conversation", async () => {
    const id = working();
    expect(await post(`/api/tasks/${id}/messages`, { text: "plain" })).toEqual({
      status: 200,
      body: { outcome: "kept", id, project: "default", state: "doing", withdrawn: [] },
    });
    expect((await conversation(id))[0]).toMatchObject({ text: "plain", attachments: [] });
    expect(rows()).toEqual([]);
  });

  it("serves an attachment with its stored kind, never sniffed, under the page's key only", async () => {
    const id = working();
    tellTask(db, id, "see", { attachments: [{ name: "spec.pdf", content: PDF }, { name: "shot.png", content: PNG }] });
    const pdf = await keyedFetch(`${url}/api/attachments/1`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await pdf.arrayBuffer()).equals(PDF)).toBe(true);
    const png = await keyedFetch(`${url}/api/attachments/2`);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG)).toBe(true);
    // Without the key, or with another, refused as every /api route.
    const keyless = await fetch(`${url}/api/attachments/1`);
    expect(keyless.status).toBe(401);
    expect(await keyless.json()).toEqual({ error: expect.stringContaining("does not have the page's key") });
    expect((await fetch(`${url}/api/attachments/1`, { headers: { "X-Sameboard-Key": "another" } })).status).toBe(401);
    // No such attachment.
    for (const path of ["3", "0", "x", "1.png"]) expect((await keyedFetch(`${url}/api/attachments/${path}`)).status).toBe(404);
  });

  it("says a file missing behind its row is missing, in the conversation and from its route, and the page still answers", async () => {
    const id = working();
    tellTask(db, id, "see", { attachments: [{ name: "gone.png", content: PNG }, { name: "kept.pdf", content: PDF }] });
    rmSync(join(dir(), "1"));
    expect((await conversation(id))[0]).toMatchObject({
      text: "see",
      attachments: [
        { name: "gone.png", missing: true },
        { name: "kept.pdf", missing: false },
      ],
    });
    const r = await keyedFetch(`${url}/api/attachments/1`);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "The file of gone.png is missing." });
  });

  it("lets images come from blob: addresses, made by the page alone, and from nowhere else new", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("img-src 'self' blob:;");
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; " +
        "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  });
});
