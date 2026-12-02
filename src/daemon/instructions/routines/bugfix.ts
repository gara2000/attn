import type { Routine } from "../assemble.js";
import { DIAGNOSE } from "../blocks/diagnose.js";
import { GREEN } from "../blocks/green.js";
import { HAND_BACK } from "../blocks/hand-back.js";
import { IMPLEMENT } from "../blocks/implement.js";
import { PLAN } from "../blocks/plan.js";
import { PULL_REQUEST } from "../blocks/pull-request.js";
import { READ_RULES } from "../blocks/read-rules.js";
import { REPRODUCE } from "../blocks/reproduce.js";
import { SHOW_THE_TEST } from "../blocks/show-the-test.js";
import { CODE_CLOSING, CODE_OPENING } from "./code.js";

// The routine for a bug fix: reproduce, diagnose, then the code routine's steps, with
// the test's evidence between implementing and the pull request.
export const BUGFIX_ROUTINE: Routine = {
  opening: CODE_OPENING,
  steps: [READ_RULES, REPRODUCE, DIAGNOSE, PLAN, IMPLEMENT, SHOW_THE_TEST, PULL_REQUEST, GREEN, HAND_BACK],
  closing: CODE_CLOSING,
};
