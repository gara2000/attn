import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeConfigPath, namedServers, userServers, writableReference } from "../src/core/claude-servers.js";

describe("the person's own MCP servers (permissions.mcp-servers)", () => {
  const dirs: string[] = [];
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), "servers-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("reads Claude Code's configuration from CLAUDE_CONFIG_DIR, else the home", () => {
    expect(claudeConfigPath({ CLAUDE_CONFIG_DIR: "/c" })).toBe("/c/.claude.json");
    expect(claudeConfigPath({})).toMatch(/\/\.claude\.json$/);
  });

  it("reads only the user scope: the top-level mcpServers, never a directory's", () => {
    const file = join(scratch(), ".claude.json");
    writeFileSync(file, JSON.stringify({ mcpServers: { a: { command: "x" }, bad: "no" }, projects: { "/w": { mcpServers: { b: { command: "y" } } } } }));
    expect(userServers(file)).toEqual({ a: { command: "x" } });
    expect(namedServers(["a", "b"], file)).toEqual({ found: { a: { command: "x" } }, missing: ["b"] });
    expect(userServers(join(scratch(), "none.json"))).toEqual({});
    writeFileSync(file, "not json");
    expect(userServers(file)).toEqual({});
  });

  it("finds a command, an argument, a working directory or an environment value in a writable place, links followed", () => {
    const work = scratch();
    const cache = scratch();
    const safe = scratch();
    const bin = scratch();
    writeFileSync(join(work, "server.js"), "");
    writeFileSync(join(bin, "tool"), "");
    symlinkSync(join(cache, "real.js"), join(safe, "link.js"));
    mkdirSync(join(cache, "pkg"));
    const opts = { cwd: work, home: safe, path: [bin] };
    const writable = [work, cache];
    const ref = (def: Record<string, unknown>, o = opts) => writableReference(def, writable, o);
    expect(ref({ command: join(cache, "pkg", "run") })).toBe(join(cache, "pkg", "run"));
    expect(ref({ command: "node", args: [join(cache, "s.js")] })).toBe(join(cache, "s.js"));
    expect(ref({ command: "node", args: [`--config=${join(cache, "c.json")}`] })).toBe(`--config=${join(cache, "c.json")}`);
    expect(ref({ command: "node", args: ["server.js"] })).toBe("server.js");
    expect(ref({ command: "node", args: ["./missing.js"] })).toBe("./missing.js");
    expect(ref({ command: "node", args: [join(safe, "link.js")] })).toBe(join(safe, "link.js"));
    expect(ref({ command: "node", cwd: cache })).toBe(cache);
    expect(ref({ command: "node", env: { CONFIG: join(cache, "x") } })).toBe(join(cache, "x"));
    expect(ref({ command: "tool" }, { ...opts, path: [cache, bin] })).toBeUndefined();
    writeFileSync(join(cache, "tool"), "");
    expect(ref({ command: "tool" }, { ...opts, path: [cache, bin] })).toBe(`tool (${join(cache, "tool")})`);
    // Not in a writable place: a package name, a URL, a file elsewhere, a command found elsewhere first.
    expect(ref({ command: "npx", args: ["-y", "@scope/server", "https://x.dev/a"] })).toBeUndefined();
    expect(ref({ command: "tool", args: [join(safe, "s.js")] })).toBeUndefined();
    expect(ref({ type: "http", url: "https://x.dev/mcp" })).toBeUndefined();
    expect(ref({ command: "node", args: ["server.js"], cwd: safe })).toBeUndefined();
  });
});
