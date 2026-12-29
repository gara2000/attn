import type { Block } from "../assemble.js";

// Making the change with its tests, and filing what is noticed outside the task.
export const IMPLEMENT: Block = {
  name: "implement",
  text: () => `**Implement.** Once the plan is approved, or needs no approval, make the change with tests, and run the repository's checks until they pass. Stay within the task: if you notice other problems, do not fix them. First list the open triage tasks with \`triage_list\` (\`mcp__sameboard__triage_list\`). When a problem is already there (the same cause, or the same symptom in the same place, not merely the same file), add what you saw to that task with \`triage_seen\` instead of filing it again; otherwise file it with the \`file_triage\` tool (\`mcp__sameboard__file_triage\`). Mention them in the pull request.`,
};
