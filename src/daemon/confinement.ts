// The settings that confine an agent (ADR 0013, decisions 1 to 5, 17 to 21): Claude
// Code's own sandbox and permission keys, passed with `--settings` on every run of a
// confined task. The profile is the one of doc 158 (the `Findings` of business#172),
// proven on Claude Code 2.1.323 and 2.1.332: the template of its section 3, what stays
// readable by the rules R1 to R7 of its section 4, the built-in hosts of its section 5,
// the writable caches of its section 6 replaced by one directory of the agents' own
// (slice K of business#118, decision 30): the developer's package caches are neither
// writable nor readable, and the daemon points each tool it knows at that directory
// (`cacheVariables`). Nothing here opens more than that profile.
//
// What the rules need from the machine is read by the daemon at each launch
// (`readMachine`), never by the agent; the settings are then a pure function of it
// (`confinedSettings`), and `settingsText` is the only way to the string passed.
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { globalConfig } from "./git.js";
import { KEYCHAIN } from "../core/settings.js";

/**
 * The hosts a confined agent's commands reach (doc 158, section 5): GitHub's, and the
 * package registries of npm, Python, Go, Ruby and Rust. Not `*.blob.core.windows.net`
 * (decision 18). Localhost needs no entry: `allowLocalBinding` gives it.
 */
export const BUILT_IN_HOSTS: readonly string[] = [
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "results-receiver.actions.githubusercontent.com",
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "proxy.golang.org",
  "sum.golang.org",
  "rubygems.org",
  "index.rubygems.org",
  "crates.io",
  "index.crates.io",
  "static.crates.io",
];

/**
 * The Mach services a confined command may look up (business#190, decided 12 Dec 2026):
 * macOS's trust service, which Apple's LibreSSL (/usr/bin/curl, /usr/bin/python3) asks
 * when a chain's root is not in /etc/ssl/cert.pem, so that confined TLS trusts what the
 * developer's shell trusts. It answers trust questions only and lists nothing; no
 * keychain file is opened (decision 17). Built in only: the person's lists add none.
 */
export const MACH_SERVICES: readonly string[] = ["com.apple.TrustEvaluationAgent"];

/** The roots the read block hides from commands, besides the home (doc 158, section 4). */
const HIDDEN_ROOTS: readonly string[] = ["/Users", "/home", "/root", "/Volumes", "/mnt", "/media", "/run/media", "/srv"];

/** What the rules read from the machine: everything `confinedSettings` needs, and nothing else. */
export interface Machine {
  /** The person's home directory. */
  home: string;
  /** The directories of PATH, in order, each with its symlinks resolved (the same when there are none). */
  path: readonly { written: string; resolved: string }[];
  /** For a `bin` directory's parent: the same, resolved. Defaults to itself. */
  resolve?: (path: string) => string;
  /** The SSH agent's socket, when SSH_AUTH_SOCK is set (decision 19). */
  sshAuthSock?: string;
  /** What `ssh -G <host>` says for the remote's host, when the remote is reached over SSH: its known-hosts and identity files. */
  ssh?: { knownHosts: readonly string[]; identityFiles: readonly string[] };
  /** `git config --global user.signingkey`, when set. */
  signingKey?: string;
  /** gh's configuration directory. */
  ghConfigDir: string;
  /** The package cache kept for confined agents, `<sameboard home>/agent-cache`, shared between confined tasks (decision 30). */
  agentCache: string;
  /** The agent's throwaway home (R7). */
  agentHome: string;
  /**
   * Files of sameboard's own that no confined command reads, and no list opens again: the page's
   * key (task 215). The read block hides the home and the common mount points only; a store
   * elsewhere (`/opt`, `/tmp`, `/data`) is hidden by `store`, and the key named here besides.
   */
  hidden?: readonly string[];
  /**
   * The data directory (`SAMEBOARD_HOME`), named whole in `denyRead` wherever it lies (task 239):
   * of it, only the run's working directory, the agents' cache and the agent's own home are
   * opened again, and no list opens the directory itself.
   */
  store?: string;
  /** The directory the agent starts in (a worktree's root), opened again when it lies in the store. */
  workingDirectory?: string;
}

/** The settings, as passed to Claude Code. */
export interface ConfinedSettings {
  sandbox: {
    enabled: true;
    failIfUnavailable: true;
    autoAllowBashIfSandboxed: true;
    allowUnsandboxedCommands: false;
    enableWeakerNetworkIsolation: true;
    network: {
      strictAllowlist: true;
      allowLocalBinding: true;
      allowUnixSockets: string[];
      allowedDomains: string[];
      allowMachLookup: string[];
    };
    filesystem: { allowWrite: string[]; allowRead: string[]; denyRead: string[] };
  };
  permissions: {
    blockWritesOutsideWorkingDirectories: true;
    blockReadsOutsideWorkingDirectories: true;
  };
}

/** The hidden root `path` lies under, the most specific one (the home before /Users), or undefined. */
function hiddenRoot(path: string, home: string): string | undefined {
  const roots = [home, ...HIDDEN_ROOTS].filter((root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep));
  return roots.sort((a, b) => b.length - a.length)[0];
}

/** How many directories `path` lies below `root`. */
function depthBelow(root: string, path: string): number {
  const rest = relative(root, path);
  return rest === "" ? 0 : rest.split(sep).length;
}

/** A path as the settings give it: `~/…` under the home, else absolute. */
export function settingsPath(path: string, home: string): string {
  if (path === home) return "~";
  const rest = relative(home, path);
  return rest !== "" && !rest.startsWith("..") && !isAbsolute(rest) ? `~/${rest.split(sep).join("/")}` : path;
}

/** A key's public half: the file itself when it is one, else `<file>.pub`; never the private key. */
function publicKey(path: string): string {
  return path.endsWith(".pub") ? path : `${path}.pub`;
}

/** Whether a path can be listed: absolute, and not the keychain, whoever listed it (decision 17). */
function allowed(path: string): boolean {
  if (!isAbsolute(path)) return false;
  return !KEYCHAIN.test(path);
}

/**
 * What stays readable outside the working directory (doc 158, section 4), each rule's
 * paths in order, without repeats: R1 PATH's directories under a hidden root, as written
 * and resolved; R2 for such a `bin`, its parent when it is at least two levels below its
 * root; R3 what SSH reads for the remote's host (known hosts, each identity's `.pub`,
 * `~/.ssh/config`); R4 the signing key's public half; R5 gh's configuration directory;
 * R6 every writable path; R7 the agent's home (writable, so in R6).
 */
export function readablePaths(m: Machine): string[] {
  const resolve = m.resolve ?? ((p: string) => p);
  const found: string[] = [];
  for (const dir of m.path) {
    for (const form of [dir.written, dir.resolved]) {
      // R1; a root itself (PATH holding the home) is never opened whole.
      const root = hiddenRoot(form, m.home);
      if (root !== undefined && depthBelow(root, form) >= 1) found.push(form);
    }
    for (const form of [dir.written, dir.resolved]) {
      const root = hiddenRoot(form, m.home);
      if (root === undefined || basename(form) !== "bin") continue;
      const prefix = dirname(form);
      if (depthBelow(root, prefix) < 2) continue; // R2: ~/.local/bin does not open ~/.local
      found.push(prefix, resolve(prefix));
    }
  }
  if (m.ssh !== undefined) {
    found.push(...m.ssh.knownHosts, ...m.ssh.identityFiles.map(publicKey), join(m.home, ".ssh", "config")); // R3
  }
  if (m.signingKey !== undefined) found.push(publicKey(m.signingKey)); // R4
  found.push(m.ghConfigDir); // R5
  found.push(...writablePaths(m)); // R6, R7
  return unique(found.filter(allowed));
}

/** What a confined agent may write outside its working directory: the agents' package cache, and its own home (R7). */
export function writablePaths(m: Machine): string[] {
  return unique([m.agentCache, m.agentHome].filter(allowed));
}

/**
 * The variables that point each package tool sameboard knows at the agents' cache, set in a
 * confined agent's environment only (decision 30), each tried in a real confined run:
 * npm, uv, pip, Go (its checksum database lies under GOPATH, not GOMODCACHE) and
 * RubyGems' spec cache. None for gh: its only setting, XDG_CACHE_HOME, would move
 * Claude Code's own cache there too, and gh works with its cache unwritable. A tool not
 * named here cannot write the developer's cache either: its install fails.
 */
export function cacheVariables(agentCache: string): Record<string, string> {
  return {
    npm_config_cache: join(agentCache, "npm"),
    UV_CACHE_DIR: join(agentCache, "uv"),
    PIP_CACHE_DIR: join(agentCache, "pip"),
    GOPATH: join(agentCache, "go"),
    GOMODCACHE: join(agentCache, "go", "pkg", "mod"),
    GOCACHE: join(agentCache, "go", "build"),
    GEM_SPEC_CACHE: join(agentCache, "gem", "specs"),
  };
}

/**
 * Node's built-in fetch ignores HTTPS_PROXY unless this is set, and a confined agent's DNS
 * is denied, so `fetch('https://api.github.com')` fails with ENOTFOUND although the host is allowed.
 * Set in a confined agent's environment only, so that Node clients reach the sandbox's proxy.
 */
export const NODE_PROXY_VARIABLES: Record<string, string> = { NODE_USE_ENV_PROXY: "1" };

function unique(paths: string[]): string[] {
  return [...new Set(paths)];
}

/** What the person added to the built-in lists for a run (`permissions.hosts`, `.read`, `.write`): paths absolute or `~/…`. */
export interface Added {
  hosts: readonly string[];
  read: readonly string[];
  write: readonly string[];
}

const NOTHING_ADDED: Added = { hosts: [], read: [], write: [] };

/**
 * The settings of a confined run, built from what was read of the machine (doc 158,
 * section 3, every key), and what the person added: hosts after the built-in ones,
 * paths to write also readable (the read block hides them otherwise, section 4), the
 * keychain left out of every list whoever listed it (decision 17).
 */
export function confinedSettings(m: Machine, added: Added = NOTHING_ADDED): ConfinedSettings {
  const shown = (paths: string[]) => unique(paths.map((p) => settingsPath(p, m.home)));
  const expand = (paths: readonly string[]) =>
    paths.map((p) => (p === "~" ? m.home : p.startsWith("~/") ? join(m.home, p.slice(2)) : p)).filter(allowed);
  const write = expand(added.write);
  const resolve = m.resolve ?? ((x: string) => x);
  // The store as written and as resolved (`/tmp` is `/private/tmp` on macOS), denied whole (task 239).
  const store = m.store === undefined ? [] : unique([m.store, resolve(m.store)]);
  const under = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
  const inStore = (p: string) => store.some((dir) => under(p, dir));
  // A path in both forms: resolved itself, and, inside the store, through the store's other
  // form (a path not made yet, such as the agent's home, cannot be resolved by itself).
  const forms = (p: string): string[] => {
    const found = [p, resolve(p)];
    for (const from of store.filter((dir) => under(p, dir))) {
      for (const to of store) found.push(to + p.slice(from.length));
    }
    return unique(found);
  };
  const both = (paths: string[]) => unique(paths.flatMap((p) => (inStore(p) ? forms(p) : [p])));
  // Each hidden file in both forms; a listed path never opens one again, nor the store itself.
  const hidden = unique((m.hidden ?? []).flatMap(forms));
  const open = (paths: string[]) => paths.filter((p) => !hidden.includes(p) && !store.includes(p));
  // Of the store, the rules open only the agents' cache, the agent's home and the working directory.
  const builtWrite = both(writablePaths(m));
  const cwd = m.workingDirectory;
  const reopened = cwd !== undefined && inStore(cwd) && allowed(cwd) ? forms(cwd) : [];
  const builtRead = unique([...readablePaths(m).filter((p) => !inStore(p)), ...builtWrite, ...reopened]);
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      enableWeakerNetworkIsolation: true,
      network: {
        strictAllowlist: true,
        allowLocalBinding: true,
        allowUnixSockets: m.sshAuthSock ? [m.sshAuthSock] : [],
        allowedDomains: unique([...BUILT_IN_HOSTS, ...added.hosts]),
        allowMachLookup: [...MACH_SERVICES],
      },
      filesystem: {
        allowWrite: shown(open([...builtWrite, ...write])),
        allowRead: shown(open([...builtRead, ...write, ...expand(added.read)])),
        denyRead: shown(unique([...store, ...hidden])),
      },
    },
    permissions: {
      blockWritesOutsideWorkingDirectories: true,
      blockReadsOutsideWorkingDirectories: true,
    },
  };
}

export class ConfinementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfinementError";
  }
}

/**
 * The string passed with `--settings`, checked (ADR 0013, m9): Claude Code accepts an
 * empty string silently and runs unconfined, and takes a string that is not JSON for a
 * file name. Throws ConfinementError unless it is JSON that turns the sandbox on, fails
 * when it cannot start, and blocks reads and writes outside the working directory.
 */
export function settingsText(settings: unknown): string {
  const text = typeof settings === "string" ? settings : JSON.stringify(settings);
  if (typeof text !== "string" || text.trim() === "") throw new ConfinementError("the confined settings are empty");
  let parsed: Partial<ConfinedSettings> | null;
  try {
    parsed = JSON.parse(text) as Partial<ConfinedSettings> | null;
  } catch {
    throw new ConfinementError("the confined settings are not JSON");
  }
  const s = parsed?.sandbox;
  const p = parsed?.permissions;
  const ok =
    s?.enabled === true &&
    s.failIfUnavailable === true &&
    s.allowUnsandboxedCommands === false &&
    s.network?.strictAllowlist === true &&
    Array.isArray(s.network.allowedDomains) &&
    Array.isArray(s.filesystem?.allowRead) &&
    Array.isArray(s.filesystem?.allowWrite) &&
    Array.isArray(s.filesystem?.denyRead) &&
    p?.blockWritesOutsideWorkingDirectories === true &&
    p.blockReadsOutsideWorkingDirectories === true;
  if (!ok) throw new ConfinementError("the confined settings do not turn the sandbox on");
  return text;
}

/** The host and port of a git remote reached over SSH (`git@host:o/r`, `ssh://[user@]host[:port]/o/r`); undefined for any other. */
export function sshRemote(url: string): { host: string; port?: string } | undefined {
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)/.exec(url);
  if (scp !== null && !url.includes("://")) return { host: scp[1]! };
  const ssh = /^(?:ssh|git\+ssh|ssh\+git):\/\/(?:[^@/\s]+@)?(\[[^\]]+\]|[^:/\s]+)(?::(\d+))?\//.exec(url);
  if (ssh !== null) return { host: ssh[1]!, ...(ssh[2] !== undefined ? { port: ssh[2] } : {}) };
  return undefined;
}

/**
 * The known-hosts and identity files of `ssh -G`'s output, `~` and `%d` expanded; an
 * entry with another `%` token, and `none` or `/dev/null`, left out.
 */
export function parseSshConfig(output: string, home: string): { knownHosts: string[]; identityFiles: string[] } {
  const knownHosts: string[] = [];
  const identityFiles: string[] = [];
  const expand = (word: string): string | undefined => {
    let path = word.replace(/%d/g, home).replace(/%%/g, "%");
    if (path.includes("%")) return undefined;
    if (path === "~") path = home;
    else if (path.startsWith("~/")) path = join(home, path.slice(2));
    if (!isAbsolute(path) || path === "/dev/null") return undefined;
    return path;
  };
  for (const line of output.split("\n")) {
    const [key, ...words] = line.trim().split(/\s+/);
    if (key === "userknownhostsfile") {
      for (const w of words) {
        const path = expand(w);
        if (path !== undefined) knownHosts.push(path);
      }
    }
    if (key === "identityfile" && words.length > 0) {
      const path = expand(words.join(" "));
      if (path !== undefined) identityFiles.push(path);
    }
  }
  return { knownHosts, identityFiles };
}

/** Run a program with a short time limit; its standard output, or undefined when it fails. */
function output(program: string, args: string[], timeout = 5_000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(program, args, { timeout, env: process.env }, (err, stdout) => resolve(err ? undefined : stdout));
  });
}

/** The executable file `name` in the first of `dirs` that has it, or undefined. */
function onPath(name: string, dirs: readonly string[]): string | undefined {
  for (const dir of dirs) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      // Not here.
    }
  }
  return undefined;
}

function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Read from the machine what the rules need, for one launch: PATH, the SSH agent's
 * socket, `ssh -G` for the remote's host (when it is reached over SSH), the signing key
 * (through git.ts), gh's configuration directory. Whatever cannot be read
 * leaves its entries out: confinement only gets narrower.
 */
export async function readMachine(options: {
  agentHome: string;
  /** The agents' package cache (`<sameboard home>/agent-cache`). */
  agentCache: string;
  /** The address of the task's remote `origin`, when it has one. */
  remote?: string;
  /** Files no confined command reads (`Machine.hidden`): the page's key. */
  hidden?: readonly string[];
  /** The data directory, denied whole (`Machine.store`). */
  store?: string;
  /** The directory the agent starts in (`Machine.workingDirectory`). */
  workingDirectory?: string;
  vars?: NodeJS.ProcessEnv;
  home?: string;
}): Promise<Machine> {
  const vars = options.vars ?? process.env;
  const home = options.home ?? homedir();
  const dirs = (vars.PATH ?? "").split(delimiter).filter((d) => d !== "" && isAbsolute(d));
  const remote = options.remote === undefined ? undefined : sshRemote(options.remote);
  let ssh: Machine["ssh"];
  const sshProgram = onPath("ssh", dirs);
  if (remote !== undefined && sshProgram) {
    const args = ["-G", ...(remote.port !== undefined ? ["-p", remote.port] : []), remote.host];
    const text = await output(sshProgram, args);
    if (text !== undefined) ssh = parseSshConfig(text, home);
  }
  const signing = await globalConfig("user.signingkey");
  const signingKey =
    signing === undefined ? undefined : signing.startsWith("~/") ? join(home, signing.slice(2)) : isAbsolute(signing) ? signing : undefined;
  const ghConfigDir = vars.GH_CONFIG_DIR || join(vars.XDG_CONFIG_HOME || join(home, ".config"), "gh");
  return {
    home,
    path: dirs.map((d) => ({ written: d, resolved: realpath(d) })),
    resolve: realpath,
    sshAuthSock: vars.SSH_AUTH_SOCK || undefined,
    ssh,
    signingKey,
    ghConfigDir,
    agentCache: options.agentCache,
    agentHome: options.agentHome,
    hidden: options.hidden ?? [],
    ...(options.store !== undefined ? { store: options.store } : {}),
    ...(options.workingDirectory !== undefined ? { workingDirectory: options.workingDirectory } : {}),
  };
}
