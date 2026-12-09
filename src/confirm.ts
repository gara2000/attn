// Asking the person at the terminal to confirm by typing `yes` (ADR 0013, decision 14).
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/** The question asked after a warning. */
export const TYPE_YES = "Type yes to set it: ";

/** Ask on `output`, read one line from `input`: true only when it is `yes`. An input that ends first is a no. */
export async function confirmByTyping(input: Readable, output: Writable): Promise<boolean> {
  const lines = createInterface({ input, output, terminal: false });
  output.write(TYPE_YES);
  try {
    for await (const line of lines) return line.trim() === "yes";
    return false;
  } finally {
    lines.close();
  }
}
