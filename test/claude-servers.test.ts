import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeConfigPath, namedServers, packageRunner, userServers, writableReference } from "../src/core/claude-servers.js";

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

  // Several test files write and remove $CLAUDE_CONFIG_DIR/.claude.json while files run in parallel (task 205):
  // shared across the run, one file's removal made another's `config set permissions.mcp-servers` find no server.
  it("gives each test file a CLAUDE_CONFIG_DIR of its own inside the run's directory, never one shared by the run", () => {
    const runDir = process.env.SAMEBOARD_RUN_HOME!;
    const dir = process.env.CLAUDE_CONFIG_DIR!;
    expect(dir).not.toBe(join(runDir, "claude"));
    expect(dir.startsWith(join(runDir, "claude") + "/")).toBe(true);
    expect(existsSync(dir)).toBe(true);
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

  it("names the package runner a server is started by: the common ones, through env, and a shell with -c", () => {
    const runner = (command: string, ...args: string[]) => packageRunner({ command, args });
    expect(runner("npx", "-y", "@scope/server")).toBe("npx");
    expect(runner("/opt/homebrew/bin/npx", "@scope/server")).toBe("npx");
    expect(runner("npm", "exec", "@scope/server")).toBe("npm exec");
    expect(runner("npm", "--yes", "x", "@scope/server")).toBe("npm exec");
    expect(runner("pnpm", "dlx", "s")).toBe("pnpm dlx");
    expect(runner("yarn", "dlx", "s")).toBe("yarn dlx");
    expect(runner("bunx", "s")).toBe("bunx");
    expect(runner("bun", "x", "s")).toBe("bunx");
    expect(runner("uvx", "mcp-server-git")).toBe("uvx");
    expect(runner("uv", "tool", "run", "s")).toBe("uv tool run");
    expect(runner("pipx", "run", "s")).toBe("pipx run");
    expect(runner("deno", "run", "-A", "npm:s")).toBe("deno run");
    expect(runner("bash", "-c", "node s.js")).toBe("bash -c");
    expect(runner("/bin/zsh", "-lc", "x")).toBe("zsh -c");
    expect(runner("/usr/bin/env", "FOO=1", "npx", "s")).toBe("npx");
    expect(runner("env", "-i", "uvx", "s")).toBe("uvx");
    // A fixed command is not a runner, nor are other subcommands.
    expect(runner("/usr/local/bin/mcp-server-github")).toBeUndefined();
    expect(runner("node", "/opt/servers/s.js")).toBeUndefined();
    expect(runner("npm", "start")).toBeUndefined();
    expect(runner("uv", "run", "s")).toBeUndefined();
    expect(runner("bash", "/opt/s.sh")).toBeUndefined();
    expect(packageRunner({ type: "http", url: "https://x.dev/mcp" })).toBeUndefined();
  });
});
