import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatVersion, readBuildInfo } from "../src/version.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sameboard-version-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("build info", () => {
  it("reads the commit and dirty flag from the file", () => {
    const path = join(dir, "build-info.json");
    writeFileSync(path, JSON.stringify({ commit: "0d2c00e", dirty: true }));
    expect(readBuildInfo(path)).toEqual({ commit: "0d2c00e", dirty: true });
  });

  it("says unknown when the file is missing", () => {
    expect(readBuildInfo(join(dir, "absent.json"))).toEqual({ commit: "unknown", dirty: false });
  });

  it.each(["not json", "null", "{}", '{"commit":""}', '{"commit":5}'])(
    "says unknown for malformed content %j",
    (content) => {
      const path = join(dir, "build-info.json");
      writeFileSync(path, content);
      expect(readBuildInfo(path)).toEqual({ commit: "unknown", dirty: false });
    },
  );
});

describe("formatVersion", () => {
  it("prints version and commit, with +dirty for uncommitted changes", () => {
    expect(formatVersion("0.1.0", { commit: "0d2c00e", dirty: false })).toBe("sameboard 0.1.0 (0d2c00e)");
    expect(formatVersion("0.1.0", { commit: "0d2c00e", dirty: true })).toBe("sameboard 0.1.0 (0d2c00e+dirty)");
    expect(formatVersion("0.1.0", { commit: "unknown", dirty: false })).toBe("sameboard 0.1.0 (unknown)");
  });
});
