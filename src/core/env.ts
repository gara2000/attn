// attn's environment variables. Every variable attn reads goes through `env`.
// The product was called Switch; its variables (SWITCH_X) are no longer read, and
// `ignoredOldVariables` names those still set so the developer can rename them.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** `ATTN_<name>`. */
export function env(name: string, vars: NodeJS.ProcessEnv = process.env): string | undefined {
  return vars[`ATTN_${name}`];
}

/** One line for each old `SWITCH_<name>` set: it is ignored, whether or not its `ATTN_<name>` is set. */
export function ignoredOldVariables(vars: NodeJS.ProcessEnv = process.env): string[] {
  return Object.keys(vars)
    .filter((name) => name.startsWith("SWITCH_"))
    .sort()
    .map((name) => `${name} is ignored; use ATTN_${name.slice("SWITCH_".length)}.`);
}

/**
 * The path of something attn keeps in `dir` under a new name and once had under an
 * old one: the new name if it exists, else the old one if it exists (used in place
 * until `attn move-store` moves it), else the new name.
 */
export function newOrOld(dir: string, name: string, oldName: string): string {
  const path = join(dir, name);
  if (existsSync(path)) return path;
  const old = join(dir, oldName);
  return existsSync(old) ? old : path;
}
