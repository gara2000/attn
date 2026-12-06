// attn's environment variables, and the old names they had while the product was
// called Switch. Every variable attn reads goes through `env`, so the slice that drops
// the old names changes this file only (with the old store's names in `index.ts` and
// `registry.ts`).
import { existsSync } from "node:fs";
import { join } from "node:path";

/** `ATTN_<name>`, else, when it is not set, the old `SWITCH_<name>`. */
export function env(name: string, vars: NodeJS.ProcessEnv = process.env): string | undefined {
  return vars[`ATTN_${name}`] ?? vars[`SWITCH_${name}`];
}

/**
 * The path of something attn keeps in `dir` under a new name and once had under an
 * old one: the new name if it exists, else the old one if it exists (used in place,
 * nothing is moved), else the new name.
 */
export function newOrOld(dir: string, name: string, oldName: string): string {
  const path = join(dir, name);
  if (existsSync(path)) return path;
  const old = join(dir, oldName);
  return existsSync(old) ? old : path;
}
