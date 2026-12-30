#!/usr/bin/env node
// A stand-in for `pmset -g batt` in tests (SAMEBOARD_KEEP_AWAKE_POWER_CMD), given the same arguments.
// Prints the line for the power source FAKE_POWER_FILE holds ("battery" or "ac"), AC Power when it is unset or missing.
import { existsSync, readFileSync } from "node:fs";

const file = process.env.FAKE_POWER_FILE;
const battery = file !== undefined && existsSync(file) && readFileSync(file, "utf8").trim() === "battery";
process.stdout.write(
  battery
    ? "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t55%; discharging; 6:52 remaining present: true\n"
    : "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true\n",
);
