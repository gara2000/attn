import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { jsonLines } from "./json-lines.js";

describe("jsonLines", () => {
  const dir = mkdtempSync(join(tmpdir(), "sameboard-json-lines-"));
  afterEach(() => rmSync(join(dir, "r.jsonl"), { force: true }));

  it("gives none when the record does not exist yet", () => {
    expect(jsonLines(join(dir, "r.jsonl"))).toEqual([]);
  });

  it("skips a last line the fake is still writing: the next read has it", () => {
    const path = join(dir, "r.jsonl");
    writeFileSync(path, '{"event":"start"}\n{"event":"prompt","text":"hi"}\n{"event":"pro');
    expect(jsonLines(path)).toEqual([{ event: "start" }, { event: "prompt", text: "hi" }]);
    writeFileSync(path, '{"event":"start"}\n{"event":"prompt","text":"hi"}\n{"event":"prompt","text":"again"}\n');
    expect(jsonLines<{ event: string }>(path).map((r) => r.event)).toEqual(["start", "prompt", "prompt"]);
  });
});
