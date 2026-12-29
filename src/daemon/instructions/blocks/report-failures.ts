import type { Block } from "../assemble.js";

// A lead's report of a slice that failed or was dropped (ADR 0010, the smaller points):
// to the developer, on its own task; retrying stays the developer's.
export const REPORT_FAILURES: Block = {
  name: "report-failures",
  text: () => `**Report a failed or dropped slice.** For an event saying a slice failed, read its conversation with \`task_read\`, then ask the developer with \`ask\` on your own task: which slice, the reason sameboard gave, what you read in its conversation, and what you recommend. Never retry it, and never ask its agent: retrying is the developer's. For a slice the developer dropped, ask what to do with the slices that depend on it, with your recommendation; when none does, a note is enough. One ask at a time: handle the other events first when they need no answer, and name every failure in the same ask.`,
};
