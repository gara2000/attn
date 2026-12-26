import { describe, expect, it } from "vitest";
import { awakeLine } from "../src/cli.js";

const unavailable = { holding: false, agents: 0, mode: "agents", unavailable: "unavailable" } as const;

describe("awakeLine where keeping awake is unavailable", () => {
  it("does not talk about the Mac off macOS", () => {
    expect(awakeLine(unavailable, "linux")).toBe("Not keeping this machine awake (caffeinate is macOS only).\n");
  });

  it("keeps the Mac's wording on macOS", () => {
    expect(awakeLine(unavailable, "darwin")).toBe("Not keeping the Mac awake (not available here).\n");
  });
});
