import { describe, expect, it } from "vitest";
import { awakeLine } from "../src/cli.js";
import { parsePowerSource } from "../src/daemon/awake.js";

const unavailable = { holding: false, agents: 0, mode: "agents", unavailable: "unavailable" } as const;

describe("awakeLine where keeping awake is unavailable", () => {
  it("does not talk about the Mac off macOS", () => {
    expect(awakeLine(unavailable, "linux")).toBe("Not keeping this machine awake (caffeinate is macOS only).\n");
  });

  it("keeps the Mac's wording on macOS", () => {
    expect(awakeLine(unavailable, "darwin")).toBe("Not keeping the Mac awake (not available here).\n");
  });
});

describe("awakeLine with adapter on battery", () => {
  it("says it holds for the agents, as agents does", () => {
    expect(awakeLine({ holding: true, agents: 2, mode: "adapter", onBattery: true })).toBe(
      "Keeping the Mac awake, for 2 agents (on battery, adapter falls back to agents).\n",
    );
  });

  it("says no agent is working when it does not hold", () => {
    expect(awakeLine({ holding: false, agents: 0, mode: "adapter", onBattery: true })).toBe(
      "Not keeping the Mac awake (on battery, adapter falls back to agents; no agent is working).\n",
    );
  });

  it("keeps the adapter's wording on the adapter", () => {
    expect(awakeLine({ holding: true, agents: 0, mode: "adapter" })).toBe("Keeping the Mac awake, always on the power adapter.\n");
  });
});

describe("parsePowerSource", () => {
  it("reads pmset -g batt's first line", () => {
    expect(parsePowerSource("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t55%; discharging\n")).toBe("battery");
    expect(parsePowerSource("Now drawing from 'AC Power'\n")).toBe("ac");
    expect(parsePowerSource("Now drawing from 'UPS Power'\n")).toBeUndefined();
    expect(parsePowerSource("")).toBeUndefined();
  });
});
