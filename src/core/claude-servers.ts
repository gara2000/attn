/**
 * The MCP servers of the person's own Claude Code configuration that a confined agent may
 * be given by name (`permissions.mcp-servers`, ADR 0013, decision 4 as revised on 10 Dec 2026).
 *
 * Only the user scope is read: the top-level `mcpServers` of `~/.claude.json` (or of
 * `$CLAUDE_CONFIG_DIR/.claude.json`, Claude Code's own variable), which `claude mcp add
 * --scope user` writes. No confined agent can write that file: it is outside every
 * worktree, Claude Code keeps it unwritable whatever is allowed, and `permissions.write`
 * refuses it. Local scope (one directory's) and project scope (a repository's `.mcp.json`,
 * which a worktree can change) are never read.
 */
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath, sep } from "node:path";

/** One server's definition as Claude Code keeps it, passed on unchanged. */
export type ServerDefinition = Record<string, unknown>;

/** The file the user-scope servers are read from. */
export function claudeConfigPath(vars: NodeJS.ProcessEnv = process.env): string {
  const dir = vars.CLAUDE_CONFIG_DIR;
  return dir !== undefined && dir.trim() !== "" ? join(dir.trim(), ".claude.json") : join(homedir(), ".claude.json");
}

/** The user-scope servers by name; none when the file is missing, unreadable or holds none. */
export function userServers(path: string = claudeConfigPath()): Record<string, ServerDefinition> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  const servers = (parsed as { mcpServers?: unknown } | null)?.mcpServers;
  if (servers === null || typeof servers !== "object" || Array.isArray(servers)) return {};
  const found: Record<string, ServerDefinition> = {};
  for (const [name, def] of Object.entries(servers as Record<string, unknown>)) {
    if (def !== null && typeof def === "object" && !Array.isArray(def)) found[name] = def as ServerDefinition;
  }
  return found;
}

/** The named servers found, and the names not found, in the order given. */
export function namedServers(
  names: readonly string[],
  path: string = claudeConfigPath(),
): { found: Record<string, ServerDefinition>; missing: string[] } {
  const all = userServers(path);
  const found: Record<string, ServerDefinition> = {};
  const missing: string[] = [];
  for (const name of names) {
    if (Object.hasOwn(all, name)) found[name] = all[name]!;
    else missing.push(name);
  }
  return { found, missing };
}

/**
 * The first path a server's definition refers to that lies in a place a confined agent may
 * write (`writable`: absolute directories), or undefined. A server runs outside the sandbox,
 * so a command, an argument, a working directory or an environment value pointing there
 * would let the agent choose what runs with the person's full access. A relative path is
 * taken from the server's `cwd`, else `cwd` (where Claude Code starts it: the agent's
 * working directory); a bare command is looked up on `PATH`; links are followed.
 */
export function writableReference(
  def: ServerDefinition,
  writable: readonly string[],
  options: { cwd: string; home: string; path: readonly string[] },
): string | undefined {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      // A link to nothing yet: where it points, which the agent could create.
      try {
        return resolvePath(dirname(p), readlinkSync(p));
      } catch {
        return p;
      }
    }
  };
  const places = [...new Set(writable.flatMap((w) => [resolvePath(w), real(w)]))];
  const inside = (p: string) => places.some((w) => p === w || p.startsWith(w.endsWith(sep) ? w : w + sep));
  const expand = (p: string) => (p === "~" ? options.home : p.startsWith("~/") ? join(options.home, p.slice(2)) : p);
  const base = typeof def.cwd === "string" ? resolvePath(options.cwd, expand(def.cwd)) : options.cwd;
  const found = (p: string) => inside(p) || inside(real(p));
  const candidates: string[] = [];
  if (typeof def.cwd === "string") candidates.push(def.cwd);
  const command = typeof def.command === "string" ? def.command : undefined;
  const args = Array.isArray(def.args) ? def.args.filter((a): a is string => typeof a === "string") : [];
  const env = def.env !== null && typeof def.env === "object" ? Object.values(def.env as Record<string, unknown>).filter((v): v is string => typeof v === "string") : [];
  for (const text of [...(command ? [command] : []), ...args, ...env]) candidates.push(text);
  for (const text of candidates) {
    // An option's value too: --config=/path.
    const value = text.includes("=") && text.startsWith("-") ? text.slice(text.indexOf("=") + 1) : text;
    if (value === "") continue;
    const absolute = value.startsWith("/") || value === "~" || value.startsWith("~/");
    const full = resolvePath(base, expand(value));
    if (absolute && found(full)) return text;
    // A relative path, or a bare name the server would open where it starts (node server.js),
    // when that is a writable place; a package name (@scope/name) or a URL is not a file there.
    if (!absolute && found(base) && (value.startsWith("./") || value.startsWith("../") || existsSync(full))) return text;
  }
  if (command !== undefined && !command.includes("/")) {
    for (const dir of options.path) {
      const at = join(dir, command);
      if (existsSync(at)) {
        if (found(at) || found(dir)) return `${command} (${at})`;
        break;
      }
    }
  }
  return undefined;
}
