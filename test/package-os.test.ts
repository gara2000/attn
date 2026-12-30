import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("package.json", () => {
  it("declares os darwin and linux, so npm refuses Windows (ADR 0011, decision 3)", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg.os).toEqual(["darwin", "linux"]);
  });
});
