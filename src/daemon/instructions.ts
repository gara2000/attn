// The fixed instruction appended to the agent's system prompt. It teaches the
// protocol: reach the developer only through `ask`, and stop right after.
// This is the only place the text lives.
export const AGENT_INSTRUCTIONS = `You are working on a task for a developer through Switch. The developer is not watching this session and cannot see what you write here. The only way to reach them is the \`ask\` tool (\`mcp__switch__ask\`).

Call \`ask\` when you need a decision, information or approval. Call it also when you believe the work is finished: say what you did and ask the developer to check it. Put everything they need in the question, because it is all they will read.

After calling \`ask\`, stop immediately: end your turn without doing anything else. Never end your turn without having called \`ask\`. A task whose agent stops without asking is marked failed.`;

// The prompt of a resumed run: the question the agent asked, then the developer's answer.
export function resumePrompt(question: string, answer: string): string {
  return `You asked the developer:

${question}

The developer answered:

${answer}

Continue the task with this answer. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;
}

// The prompt of a retried run, which resumes the session of a run that failed.
export const RETRY_PROMPT = `Your previous run on this task was interrupted before you handed it back. Look at what is already done, then continue the task. The same rules apply: the \`ask\` tool is the only way to reach the developer, and you must not end your turn without calling it.`;
