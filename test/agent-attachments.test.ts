// Pictures and PDFs an agent attaches to its ask or note (task 246, slice S5 of
// media-support#128): what the core keeps and refuses for an agent, and the `ask` and
// `note` tools reading files from inside the run's working directory, and nowhere else.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  addNote,
  askDeveloper,
  AttachmentError,
  checkAttachments,
  claimNextReadyTask,
  createTask,
  getTask,
  listAttachments,
  MAX_ATTACHMENTS,
  MAX_PDF_BYTES,
  MAX_PICTURE_BYTES,
  openDatabase,
  WAITING_NO_ATTACHMENTS,
} from "../src/core/index.js";
import {
  ASK_RECORDED,
  ATTACHMENTS_DESCRIPTION,
  NO_PLACE_FOR_ATTACHMENTS,
  NOTE_RECORDED,
  readAttachments,
  startToolEndpoint,
  type RunPlace,
  type ToolEndpoint,
} from "../src/daemon/endpoint.js";
import { RUN_HOME } from "./run-home.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const TEXT = Buffer.from("just some text, named .png");
const sized = (head: Buffer, size: number) => Buffer.concat([head, Buffer.alloc(size - head.length)]);

let home: string;
let work: string;
let db: DatabaseSync;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-agent-attachments-")));
  work = join(home, "task-24");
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
const rows = () => db.prepare("SELECT message_id, name, kind, size FROM attachments ORDER BY id").all();
const entries = () => db.prepare("SELECT kind, body FROM messages ORDER BY id").all();

/** A task whose agent is at work, in `work`. */
const working = () => {
  const id = createTask(db, "Working", work, "investigator").id;
  while (getTask(db, id).state !== "doing") expect(claimNextReadyTask(db)).toBeDefined();
  return id;
};

describe("the core, for an agent", () => {
  it("keeps the files of an ask and of a note with their entry, a row and a file each", () => {
    const id = working();
    addNote(db, id, "a milestone", [{ name: "plot.png", content: PNG }]);
    const ask = askDeveloper(db, id, "Done: see the spec", "handback", [], "nothing to deliver in a test", [
      { name: "spec.pdf", content: PDF },
      { name: "spec.pdf", content: PDF },
    ]);
    const byEntry = listAttachments(db, id);
    expect([...byEntry.values()].flat().map((a) => [a.name, a.kind])).toEqual([
      ["plot.png", "image/png"],
      ["spec.pdf", "application/pdf"],
      ["spec.pdf", "application/pdf"],
    ]);
    expect(byEntry.get(ask.id)).toHaveLength(2);
    expect(files()).toEqual(["1", "2", "3"]);
    expect(readFileSync(join(dir(), "1")).equals(PNG)).toBe(true);
  });

  it("words its refusals for a tool call, ending that nothing was recorded; the developer's wording stays", () => {
    const six = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => ({ name: `${i}.png`, content: PNG }));
    expect(() => checkAttachments(six, "agent")).toThrow(
      `An entry carries at most ${MAX_ATTACHMENTS} attachments; this call gives ${MAX_ATTACHMENTS + 1}. Nothing was recorded.`,
    );
    expect(() => checkAttachments(six)).toThrow(
      `A message carries at most ${MAX_ATTACHMENTS} attachments; this one has ${MAX_ATTACHMENTS + 1}. Nothing was sent.`,
    );
    expect(() => checkAttachments([{ name: "x".repeat(256), content: PNG }], "agent")).toThrow(
      "An attachment's name is at most 255 characters. Nothing was recorded.",
    );
  });

  it("refuses the whole ask or note, recording nothing: a wrong kind, a name over 255 characters, a sixth file, a lead's waiting ask", () => {
    const id = working();
    const refused: [() => unknown, string | RegExp][] = [
      [() => addNote(db, id, "see", [{ name: "a.png", content: TEXT }]), /^a\.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content\. Nothing was recorded\.$/],
      [() => askDeveloper(db, id, "see", "question", [], undefined, [{ name: "x".repeat(256), content: PNG }]), /at most 255 characters/],
      [() => askDeveloper(db, id, "see", "question", [], undefined, Array.from({ length: 6 }, () => ({ name: "a.png", content: PNG }))), /this call gives 6/],
      [() => askDeveloper(db, id, "wait", "waiting", [], undefined, [{ name: "a.png", content: PNG }]), `${WAITING_NO_ATTACHMENTS} Nothing was recorded.`],
    ];
    for (const [call, reason] of refused) expect(call).toThrow(reason);
    expect(entries()).toEqual([]);
    expect(rows()).toEqual([]);
    expect(files()).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("removes the files written when the ask or the note is refused after them, the rows gone with the transaction", () => {
    const id = working();
    mkdirSync(join(dir(), "2"), { recursive: true });
    const two = [{ name: "a.png", content: PNG }, { name: "b.png", content: PNG }];
    expect(() => addNote(db, id, "see", two)).toThrow();
    expect(() => askDeveloper(db, id, "see", "question", [], undefined, two)).toThrow();
    expect(files()).toEqual(["2"]);
    expect(rows()).toEqual([]);
    expect(entries()).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("keeps an ask refused for another reason from writing any file", () => {
    const id = working();
    askDeveloper(db, id, "first");
    expect(() => askDeveloper(db, id, "second", "question", [], undefined, [{ name: "a.png", content: PNG }])).toThrow(/already/);
    expect(rows()).toEqual([]);
    expect(files()).toEqual([]);
  });
});

describe("the ask and note tools", () => {
  let endpoint: ToolEndpoint;
  let client: Client | undefined;
  beforeEach(async () => {
    endpoint = await startToolEndpoint(db);
  });
  afterEach(async () => {
    await client?.close();
    client = undefined;
    await endpoint.close();
  });

  async function connect(id: number, place?: RunPlace): Promise<Client> {
    client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${endpoint.port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${endpoint.issueToken(id, place)}` } },
      }),
    );
    return client;
  }
  const call = async (c: Client, name: string, args: Record<string, unknown>) => {
    const result = await c.callTool({ name, arguments: args });
    return { text: (result.content as { text: string }[])[0]!.text, isError: result.isError === true };
  };
  const put = (path: string, content: Buffer) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  };

  it("describes the parameter with the kinds and the limits the core checks", () => {
    expect(ATTACHMENTS_DESCRIPTION).toContain("PNG, JPEG, GIF, WebP");
    expect(ATTACHMENTS_DESCRIPTION).toContain(`${MAX_PICTURE_BYTES / 1_000_000} MB`);
    expect(ATTACHMENTS_DESCRIPTION).toContain(`PDFs of at most ${MAX_PDF_BYTES / 1_000_000} MB`);
    expect(ATTACHMENTS_DESCRIPTION).toContain(`at most ${MAX_ATTACHMENTS} per entry`);
    expect(ATTACHMENTS_DESCRIPTION).toContain("at most 255 characters");
  });

  it("attaches files by a path relative to where the agent starts, or absolute inside its working directory, each named by its file", async () => {
    const id = working();
    put(join(work, "shots", "page.png"), PNG);
    put(join(work, "docs", "spec.pdf"), PDF);
    put(join(work, "other", "page.png"), PNG);
    const c = await connect(id, { cwd: work, root: work });
    expect(await call(c, "note", { text: "the page", attachments: ["shots/page.png"] })).toEqual({ text: NOTE_RECORDED, isError: false });
    expect(await call(c, "ask", { question: "look", attachments: [join(work, "docs", "spec.pdf"), "./shots/page.png", "other/page.png"] })).toEqual({
      text: ASK_RECORDED,
      isError: false,
    });
    expect(rows()).toEqual([
      { message_id: 1, name: "page.png", kind: "image/png", size: PNG.length },
      { message_id: 2, name: "spec.pdf", kind: "application/pdf", size: PDF.length },
      { message_id: 2, name: "page.png", kind: "image/png", size: PNG.length },
      { message_id: 2, name: "page.png", kind: "image/png", size: PNG.length },
    ]);
    expect(files()).toEqual(["1", "2", "3", "4"]);
  });

  it("reads from a subdirectory the agent starts in, and from anywhere else inside the worktree, never outside it", async () => {
    const id = working();
    const app = join(work, "pkg", "app");
    put(join(app, "shot.png"), PNG);
    put(join(work, "top.png"), PNG);
    put(join(home, "outside.png"), PNG);
    const c = await connect(id, { cwd: app, root: work });
    expect((await call(c, "note", { text: "both", attachments: ["shot.png", "../../top.png"] })).isError).toBe(false);
    const refused = await call(c, "note", { text: "out", attachments: ["../../../outside.png"] });
    expect(refused).toEqual({ text: `../../../outside.png is not a file inside the working directory ${work}. Nothing was recorded.`, isError: true });
    expect(rows()).toHaveLength(2);
  });

  it("follows a link inside the working directory to a file inside it, named by the link", async () => {
    const id = working();
    put(join(work, "real.png"), PNG);
    symlinkSync(join(work, "real.png"), join(work, "link.png"));
    const c = await connect(id, { cwd: work, root: work });
    expect((await call(c, "note", { text: "linked", attachments: ["link.png"] })).isError).toBe(false);
    expect(rows()).toMatchObject([{ name: "link.png" }]);
  });

  it("refuses the whole call, with the reason, recording nothing", async () => {
    const id = working();
    const sibling = join(home, "task-246");
    put(join(sibling, "x.png"), PNG);
    put(join(home, "outside.png"), PNG);
    put(join(work, "shot.png"), PNG);
    put(join(work, "notes.png"), TEXT);
    put(join(work, "big.png"), sized(PNG, MAX_PICTURE_BYTES + 1));
    put(join(work, "big.pdf"), sized(PDF, MAX_PDF_BYTES + 1));
    mkdirSync(join(work, "folder"));
    symlinkSync(join(home, "outside.png"), join(work, "escape.png"));
    symlinkSync(home, join(work, "up"));
    // A link inside to a file outside that does not exist: the same answer as one that does.
    symlinkSync(join(home, "nothing-here.png"), join(work, "dangling.png"));
    // A named pipe: opening it for reading would wait for a writer, and the daemon with it.
    execFileSync("mkfifo", [join(work, "pipe.png")]);
    const c = await connect(id, { cwd: work, root: work });
    const cases: [string[], string][] = [
      [["../outside.png"], `../outside.png is not a file inside the working directory ${work}.`],
      [[join(home, "outside.png")], `${join(home, "outside.png")} is not a file inside the working directory ${work}.`],
      [[join(sibling, "x.png")], `${join(sibling, "x.png")} is not a file inside the working directory ${work}.`],
      [["../task-246/x.png"], `../task-246/x.png is not a file inside the working directory ${work}.`],
      [["escape.png"], `escape.png is not a file inside the working directory ${work}.`],
      [["up/outside.png"], `up/outside.png is not a file inside the working directory ${work}.`],
      [["../nowhere.png"], `../nowhere.png is not a file inside the working directory ${work}.`],
      [["missing.png"], `missing.png is not a file inside the working directory ${work}.`],
      [["dangling.png"], `dangling.png is not a file inside the working directory ${work}.`],
      [["pipe.png"], "pipe.png is not a file."],
      [["folder"], "folder is not a file."],
      [["notes.png"], "notes.png is not a PNG, JPEG, GIF or WebP picture or a PDF, judged by its content."],
      [["big.png"], `big.png is over ${MAX_PICTURE_BYTES / 1_000_000} MB, the limit for a picture (it is 5.0 MB).`],
      [["big.pdf"], `big.pdf is over ${MAX_PDF_BYTES / 1_000_000} MB, the limit for a PDF`],
      [Array.from({ length: MAX_ATTACHMENTS + 1 }, () => "shot.png"), `An entry carries at most ${MAX_ATTACHMENTS} attachments; this call gives ${MAX_ATTACHMENTS + 1}.`],
      [["shot.png", "missing.png"], `missing.png is not a file inside the working directory ${work}.`],
    ];
    for (const [attachments, reason] of cases) {
      for (const [tool, args] of [["ask", { question: "see" }], ["note", { text: "see" }]] as const) {
        const result = await call(c, tool, { ...args, attachments });
        expect(result.isError, `${tool} ${attachments.join(", ")}`).toBe(true);
        expect(result.text).toContain(reason);
        expect(result.text).toMatch(/Nothing was recorded\.$/);
      }
    }
    expect(entries()).toEqual([]);
    expect(rows()).toEqual([]);
    expect(files()).toEqual([]);
    expect(getTask(db, id).state).toBe("doing");
  });

  it("refuses a file in sameboard's home when the task's directory holds the home, and takes one from the run's own worktree there", async () => {
    // The task works in the directory that holds the home (a task in $HOME, say): the store is inside it.
    const id = createTask(db, "In the home's parent", home, "investigator").id;
    while (getTask(db, id).state !== "doing") expect(claimNextReadyTask(db)).toBeDefined();
    const other = working();
    addNote(db, other, "another task's picture", [{ name: "theirs.png", content: PNG }]);
    const stored = join(dir(), "1");
    const worktree = join(home, "worktrees", "task-9");
    put(join(worktree, "shot.png"), PNG);
    const c = await connect(id, { cwd: home, root: home, store: home });
    for (const path of [stored, "attachments/1", "worktrees/task-9/shot.png"]) {
      expect(await call(c, "note", { text: "theirs", attachments: [path] })).toEqual({
        text: `${path} is not a file inside the working directory ${home}. Nothing was recorded.`,
        isError: true,
      });
    }
    // A worktree under the home is the run's own working directory: its files are taken.
    expect(readAttachments(["shot.png"], { cwd: worktree, root: worktree, store: home })).toMatchObject([{ name: "shot.png" }]);
    expect(rows()).toHaveLength(1);
  });

  it("refuses a file swapped out of the working directory between the check and the open", () => {
    const outside = join(home, "outside");
    put(join(work, "shots", "page.png"), PNG);
    put(join(outside, "page.png"), PNG);
    const place = { cwd: work, root: work };
    expect(readAttachments(["shots/page.png"], place)).toHaveLength(1);
    // Checked inside; then, before the open, its directory is swapped for a link to a directory outside.
    const swap = () => {
      renameSync(join(work, "shots"), join(work, "shots-was"));
      symlinkSync(outside, join(work, "shots"));
    };
    expect(() => readAttachments(["shots/page.png"], place, { beforeOpen: swap })).toThrow(
      `shots/page.png is not a file inside the working directory ${work}. Nothing was recorded.`,
    );
  });

  it("refuses attachments on a run that knows no working directory", async () => {
    const id = working();
    put(join(work, "shot.png"), PNG);
    const c = await connect(id);
    expect(await call(c, "note", { text: "see", attachments: [join(work, "shot.png")] })).toEqual({
      text: `${NO_PLACE_FOR_ATTACHMENTS} Nothing was recorded.`,
      isError: true,
    });
    expect(entries()).toEqual([]);
  });

  it("behaves as before without attachments, or with none", async () => {
    const id = working();
    const c = await connect(id, { cwd: work, root: work });
    expect(await call(c, "note", { text: "plain" })).toEqual({ text: NOTE_RECORDED, isError: false });
    expect(await call(c, "note", { text: "empty list", attachments: [] })).toEqual({ text: NOTE_RECORDED, isError: false });
    expect(await call(c, "ask", { question: "plain" })).toEqual({ text: ASK_RECORDED, isError: false });
    expect(rows()).toEqual([]);
    expect(entries()).toEqual([
      { kind: "note", body: "plain" },
      { kind: "note", body: "empty list" },
      { kind: "question", body: "plain" },
    ]);
  });

  it("is refused as AttachmentError, so a refusal never fails the call", () => {
    expect(new AttachmentError("x", "agent").message).toBe("x Nothing was recorded.");
    expect(new AttachmentError("x").message).toBe("x Nothing was sent.");
  });
});
