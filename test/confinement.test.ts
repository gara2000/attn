import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUILT_IN_HOSTS,
  cacheVariables,
  ConfinementError,
  confinedSettings,
  type Machine,
  parseSshConfig,
  readablePaths,
  readMachine,
  settingsPath,
  settingsText,
  sshRemote,
  writablePaths,
} from "../src/daemon/confinement.js";

const HOME = "/Users/dev";
const MISE = `${HOME}/.local/share/mise/installs`;

// This machine as doc 158 found it: mise's installs on PATH, an SSH remote, a signing key, gh; the agents' cache in sameboard's home.
const machine = (over: Partial<Machine> = {}): Machine => ({
  home: HOME,
  path: [
    { written: `${MISE}/node/lts/bin`, resolved: `${MISE}/node/26.13.1/bin` },
    { written: `${MISE}/pnpm/latest`, resolved: `${MISE}/pnpm/12.21.0` },
    { written: `${HOME}/.local/share/mise/shims`, resolved: `${HOME}/.local/share/mise/shims` },
    { written: `${HOME}/.local/bin`, resolved: `${HOME}/.local/bin` },
    { written: "/opt/homebrew/bin", resolved: "/opt/homebrew/bin" },
    { written: "/usr/bin", resolved: "/usr/bin" },
  ],
  resolve: (p) => (p === `${MISE}/node/lts` ? `${MISE}/node/26.13.1` : p),
  sshAuthSock: "/private/tmp/com.apple.launchd.x/Listeners",
  ssh: {
    knownHosts: [`${HOME}/.ssh/known_hosts`, `${HOME}/.ssh/known_hosts2`],
    identityFiles: [`${HOME}/.ssh/id_ed25519`],
  },
  signingKey: `${HOME}/.ssh/id_ed25519.pub`,
  ghConfigDir: `${HOME}/.config/gh`,
  agentCache: `${HOME}/.sameboard/agent-cache`,
  agentHome: `${HOME}/.sameboard/runs/task-7.home`,
  ...over,
});

describe("the confined settings (doc 158, section 3)", () => {
  // Task 215: the read block hides the home and the common mount points, not a store kept elsewhere.
  it("hide the page's key from commands by name, wherever the store lies, and no listed path opens it again", () => {
    const key = "/opt/sameboard/page.key";
    const m = machine({ agentCache: "/opt/sameboard/agent-cache", agentHome: "/opt/sameboard/runs/task-7.home", hidden: [key], resolve: (p) => p.replace(/^\/opt\//, "/private/opt/") });
    const s = confinedSettings(m, { hosts: [], read: [key, "/opt/sameboard"], write: ["/private/opt/sameboard/page.key"] });
    expect(s.sandbox.filesystem.denyRead).toEqual([key, "/private/opt/sameboard/page.key"]);
    for (const list of [s.sandbox.filesystem.allowRead, s.sandbox.filesystem.allowWrite]) {
      expect(list.filter((p) => p.endsWith("page.key"))).toEqual([]);
    }
    expect(s.sandbox.filesystem.allowRead).toContain("/opt/sameboard"); // a broader path stays; the exact entry wins inside it
    expect(JSON.parse(settingsText(s))).toEqual(s);
    // Under the home it is written as the settings write the home's paths.
    expect(confinedSettings(machine({ hidden: [`${HOME}/.sameboard/page.key`] })).sandbox.filesystem.denyRead).toEqual(["~/.sameboard/page.key"]);
    expect(confinedSettings(machine()).sandbox.filesystem.denyRead).toEqual([]);
  });

  // Task 239: the whole store is denied wherever it lies, and only the run's working directory, the agents' cache and its own home are opened again.
  describe("hide the whole store from commands", () => {
    const opt = (p: string) => p.replace(/^\/opt\//, "/private/opt/");
    const outside = (over: Partial<Machine> = {}) =>
      machine({
        store: "/opt/sameboard",
        workingDirectory: "/opt/sameboard/worktrees/task-7",
        agentCache: "/opt/sameboard/agent-cache",
        agentHome: "/opt/sameboard/runs/task-7.home",
        hidden: ["/opt/sameboard/page.key"],
        resolve: opt,
        ...over,
      });
    const inStore = (p: string) => /^(\/private)?\/opt\/sameboard(\/|$)/.test(p);

    it("outside the home: the store and the key denied, as written and as resolved", () => {
      const s = confinedSettings(outside());
      expect(s.sandbox.filesystem.denyRead).toEqual(["/opt/sameboard", "/private/opt/sameboard", "/opt/sameboard/page.key", "/private/opt/sameboard/page.key"]);
      expect(s.sandbox.filesystem.allowRead.filter(inStore).sort()).toEqual(
        [
          "/opt/sameboard/worktrees/task-7",
          "/private/opt/sameboard/worktrees/task-7",
          "/opt/sameboard/agent-cache",
          "/private/opt/sameboard/agent-cache",
          "/opt/sameboard/runs/task-7.home",
          "/private/opt/sameboard/runs/task-7.home",
        ].sort(),
      );
      expect(JSON.parse(settingsText(s))).toEqual(s);
    });

    it("gives a path in the store in both forms even when it is not there yet to be resolved", () => {
      // The resolver knows only the store (the agent's home is made after the settings are read).
      const s = confinedSettings(outside({ resolve: (p) => (p === "/opt/sameboard" ? "/private/opt/sameboard" : p) }));
      expect(s.sandbox.filesystem.allowRead).toContain("/private/opt/sameboard/runs/task-7.home");
      expect(s.sandbox.filesystem.allowRead).toContain("/private/opt/sameboard/worktrees/task-7");
      expect(s.sandbox.filesystem.denyRead).toContain("/private/opt/sameboard/page.key");
    });

    it("under the home: the store denied as the settings write the home's paths, its three paths opened", () => {
      const s = confinedSettings(
        machine({ store: `${HOME}/.sameboard`, workingDirectory: `${HOME}/.sameboard/worktrees/task-7`, hidden: [`${HOME}/.sameboard/page.key`] }),
      );
      expect(s.sandbox.filesystem.denyRead).toEqual(["~/.sameboard", "~/.sameboard/page.key"]);
      expect(s.sandbox.filesystem.allowRead.filter((p) => p.startsWith("~/.sameboard"))).toEqual([
        "~/.sameboard/agent-cache",
        "~/.sameboard/runs/task-7.home",
        "~/.sameboard/worktrees/task-7",
      ]);
      expect(s.sandbox.filesystem.allowWrite).toEqual(["~/.sameboard/agent-cache", "~/.sameboard/runs/task-7.home"]);
    });

    it("does not open a working directory that lies outside the store", () => {
      const s = confinedSettings(outside({ workingDirectory: "/opt/code/repo" }));
      expect(s.sandbox.filesystem.allowRead.some((p) => p.includes("/opt/code"))).toBe(false);
      expect(s.sandbox.filesystem.denyRead).toContain("/opt/sameboard");
    });

    it("opens nothing else of the store from the rules, a gh directory or PATH's directories kept there", () => {
      const s = confinedSettings(
        outside({ ghConfigDir: "/opt/sameboard/gh", path: [{ written: "/opt/sameboard/tools/node/bin", resolved: "/opt/sameboard/tools/node/bin" }] }),
      );
      expect(s.sandbox.filesystem.allowRead.filter(inStore)).toHaveLength(6);
    });

    it("lets no listed path open the store itself or the key; a path inside it listed is opened as today", () => {
      const s = confinedSettings(outside(), {
        hosts: [],
        read: ["/opt/sameboard", "/private/opt/sameboard", "/opt/sameboard/page.key", "/opt/sameboard/logs"],
        write: ["/opt/sameboard", "/private/opt/sameboard/page.key", "/opt/sameboard/backups"],
      });
      for (const list of [s.sandbox.filesystem.allowRead, s.sandbox.filesystem.allowWrite]) {
        expect(list).not.toContain("/opt/sameboard");
        expect(list).not.toContain("/private/opt/sameboard");
        expect(list.filter((p) => p.endsWith("page.key"))).toEqual([]);
      }
      expect(s.sandbox.filesystem.allowRead).toContain("/opt/sameboard/logs");
      expect(s.sandbox.filesystem.allowRead).toContain("/opt/sameboard/backups");
      expect(s.sandbox.filesystem.allowWrite).toContain("/opt/sameboard/backups");
    });
  });

  it("hold every key of the template, the hosts, the socket, and the paths worked out by the rules", () => {
    expect(confinedSettings(machine())).toEqual({
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        enableWeakerNetworkIsolation: true,
        network: {
          strictAllowlist: true,
          allowLocalBinding: true,
          allowUnixSockets: ["/private/tmp/com.apple.launchd.x/Listeners"],
          allowedDomains: [...BUILT_IN_HOSTS],
          allowMachLookup: ["com.apple.TrustEvaluationAgent"],
        },
        filesystem: {
          allowWrite: ["~/.sameboard/agent-cache", "~/.sameboard/runs/task-7.home"],
          allowRead: [
            "~/.local/share/mise/installs/node/lts/bin",
            "~/.local/share/mise/installs/node/26.13.1/bin",
            "~/.local/share/mise/installs/node/lts",
            "~/.local/share/mise/installs/node/26.13.1",
            "~/.local/share/mise/installs/pnpm/latest",
            "~/.local/share/mise/installs/pnpm/12.21.0",
            "~/.local/share/mise/shims",
            "~/.local/bin",
            "~/.ssh/known_hosts",
            "~/.ssh/known_hosts2",
            "~/.ssh/id_ed25519.pub",
            "~/.ssh/config",
            "~/.config/gh",
            "~/.sameboard/agent-cache",
            "~/.sameboard/runs/task-7.home",
          ],
          denyRead: [],
        },
      },
      permissions: { blockWritesOutsideWorkingDirectories: true, blockReadsOutsideWorkingDirectories: true },
    });
  });

  it("list the built-in hosts of section 5: GitHub's, the registries, crates.io's three, no Azure blob", () => {
    expect(BUILT_IN_HOSTS).toHaveLength(17);
    for (const host of ["github.com", "api.github.com", "registry.npmjs.org", "pypi.org", "proxy.golang.org", "rubygems.org", "crates.io", "index.crates.io", "static.crates.io"]) {
      expect(BUILT_IN_HOSTS).toContain(host);
    }
    expect(BUILT_IN_HOSTS.some((h) => h.includes("blob.core.windows.net"))).toBe(false);
  });

  it("give no socket without an SSH agent, and nothing of SSH without an SSH remote", () => {
    const s = confinedSettings(machine({ sshAuthSock: undefined, ssh: undefined, signingKey: undefined }));
    expect(s.sandbox.network.allowUnixSockets).toEqual([]);
    expect(s.sandbox.filesystem.allowRead.filter((p) => p.includes(".ssh"))).toEqual([]);
  });
});

describe("what stays readable (doc 158, section 4)", () => {
  it("R2 opens a bin's prefix only two levels below the home: ~/.local/bin does not open ~/.local, nor ~/.cargo/bin ~/.cargo", () => {
    const paths = readablePaths(
      machine({
        path: [
          { written: `${HOME}/.local/bin`, resolved: `${HOME}/.local/bin` },
          { written: `${HOME}/.cargo/bin`, resolved: `${HOME}/.cargo/bin` },
          { written: `${HOME}/tools/go/bin`, resolved: `${HOME}/tools/go/bin` },
        ],
      }),
    );
    expect(paths).toContain(`${HOME}/.local/bin`);
    expect(paths).not.toContain(`${HOME}/.local`);
    expect(paths).not.toContain(`${HOME}/.cargo`);
    expect(paths).toContain(`${HOME}/tools/go`);
  });

  it("R1 leaves out PATH's directories outside the hidden roots, and never opens a root whole", () => {
    const paths = readablePaths(
      machine({
        path: [
          { written: "/opt/homebrew/bin", resolved: "/opt/homebrew/bin" },
          { written: HOME, resolved: HOME },
          { written: "/Users", resolved: "/Users" },
          { written: "/Volumes/tools/node/bin", resolved: "/Volumes/tools/node/bin" },
        ],
      }),
    );
    expect(paths).not.toContain("/opt/homebrew/bin");
    expect(paths).not.toContain(HOME);
    expect(paths).not.toContain("/Users");
    expect(paths).toContain("/Volumes/tools/node/bin");
    expect(paths).toContain("/Volumes/tools/node");
  });

  it("never lists a private key nor the keychain: an identity and a signing key are opened as their .pub", () => {
    const paths = readablePaths(
      machine({
        ssh: { knownHosts: [], identityFiles: [`${HOME}/.ssh/id_rsa`, `${HOME}/.ssh/work.pub`] },
        signingKey: `${HOME}/.ssh/signing`,
        agentCache: `${HOME}/Library/Keychains`,
      }),
    );
    expect(paths).toContain(`${HOME}/.ssh/id_rsa.pub`);
    expect(paths).toContain(`${HOME}/.ssh/work.pub`);
    expect(paths).toContain(`${HOME}/.ssh/signing.pub`);
    expect(paths).not.toContain(`${HOME}/.ssh/id_rsa`);
    expect(paths).not.toContain(`${HOME}/.ssh/signing`);
    expect(paths.some((p) => p.includes("Keychains"))).toBe(false);
    expect(writablePaths(machine({ agentCache: `${HOME}/Library/Keychains/x` })).some((p) => p.includes("Keychains"))).toBe(false);
  });

  it("writes none of the developer's package caches, only the agents' own (decision 30)", () => {
    const s = confinedSettings(machine());
    for (const list of [s.sandbox.filesystem.allowWrite, s.sandbox.filesystem.allowRead]) {
      for (const cache of ["~/.npm", "~/.cache", "~/.cache/uv", "~/.cache/gh", "~/go", "~/go/pkg", "~/Library/Caches", "~/.gem", "~/Library/pnpm"]) {
        expect(list).not.toContain(cache);
      }
    }
    expect(s.sandbox.filesystem.allowWrite).toContain("~/.sameboard/agent-cache");
  });

  it("points npm, uv, pip, Go and gem at the agents' cache, and nothing at gh's (XDG_CACHE_HOME)", () => {
    const dir = "/Users/dev/.sameboard/agent-cache";
    expect(cacheVariables(dir)).toEqual({
      npm_config_cache: `${dir}/npm`,
      UV_CACHE_DIR: `${dir}/uv`,
      PIP_CACHE_DIR: `${dir}/pip`,
      GOPATH: `${dir}/go`,
      GOMODCACHE: `${dir}/go/pkg/mod`,
      GOCACHE: `${dir}/go/build`,
      GEM_SPEC_CACHE: `${dir}/gem/specs`,
    });
    expect(Object.keys(cacheVariables(dir))).not.toContain("XDG_CACHE_HOME");
  });

  it("makes every writable path readable, the agent's home among them", () => {
    const m = machine();
    for (const p of writablePaths(m)) expect(readablePaths(m)).toContain(p);
    expect(writablePaths(m)).toContain(m.agentHome);
  });

  it("writes a path under the home as ~/…, any other as it is", () => {
    expect(settingsPath(`${HOME}/.npm`, HOME)).toBe("~/.npm");
    expect(settingsPath("/var/folders/x", HOME)).toBe("/var/folders/x");
    expect(settingsPath("/Users/devil/x", HOME)).toBe("/Users/devil/x");
  });
});

describe("what the person adds (permissions.hosts, .read, .write)", () => {
  const added = { hosts: ["example.com", "*.internal.dev:8443"], read: ["~/.ssh/id_ed25519", "/srv/data"], write: ["~/scratch"] };

  it("comes after the built-in lists, each path to write also readable, and still passes settingsText", () => {
    const s = confinedSettings(machine(), added);
    expect(s.sandbox.network.allowedDomains).toEqual([...BUILT_IN_HOSTS, "example.com", "*.internal.dev:8443"]);
    expect(s.sandbox.filesystem.allowWrite).toEqual([...confinedSettings(machine()).sandbox.filesystem.allowWrite, "~/scratch"]);
    expect(s.sandbox.filesystem.allowRead).toEqual([
      ...confinedSettings(machine()).sandbox.filesystem.allowRead,
      "~/scratch",
      "~/.ssh/id_ed25519",
      "/srv/data",
    ]);
    expect(JSON.parse(settingsText(s))).toEqual(s);
  });

  it("never opens the keychain, even from a row written by hand, nor repeats a built-in entry", () => {
    const s = confinedSettings(machine(), {
      hosts: ["github.com"],
      read: ["~/Library/Keychains", `${HOME}/Library/Keychains/login.keychain-db`, "relative/path"],
      write: ["~/Library/Keychains/x", "~/.sameboard/agent-cache"],
    });
    expect(s.sandbox.network.allowedDomains).toEqual([...BUILT_IN_HOSTS]);
    expect(s.sandbox.filesystem).toEqual(confinedSettings(machine()).sandbox.filesystem);
  });

  it("adds no Mach service: the trust service alone, whatever the person listed (business#190)", () => {
    const s = confinedSettings(machine(), { hosts: ["com.apple.sysmond"], read: ["com.apple.sysmond"], write: [] });
    expect(s.sandbox.network.allowMachLookup).toEqual(["com.apple.TrustEvaluationAgent"]);
  });

  it("still lets the person share a cache of their own by typing it (permissions.write ~/.npm)", () => {
    const s = confinedSettings(machine(), { hosts: [], read: [], write: ["~/.npm"] });
    expect(s.sandbox.filesystem.allowWrite).toContain("~/.npm");
    expect(s.sandbox.filesystem.allowRead).toContain("~/.npm");
  });
});

describe("SSH", () => {
  it("knows a remote reached over SSH, and no other", () => {
    expect(sshRemote("git@github.com:acme/demo.git")).toEqual({ host: "github.com" });
    expect(sshRemote("ssh://git@github.com/acme/demo.git")).toEqual({ host: "github.com" });
    expect(sshRemote("ssh://git@git.example.com:2222/acme/demo.git")).toEqual({ host: "git.example.com", port: "2222" });
    expect(sshRemote("https://github.com/acme/demo.git")).toBeUndefined();
    expect(sshRemote("/srv/repos/demo.git")).toBeUndefined();
  });

  it("reads the known-hosts and identity files of ssh -G, ~ and %d expanded, other tokens and /dev/null left out", () => {
    const out = [
      "user git",
      "hostname github.com",
      "identityfile ~/.ssh/id_ed25519",
      "identityfile %d/.ssh/id_rsa",
      "identityfile ~/.ssh/id_%h",
      "userknownhostsfile ~/.ssh/known_hosts /Users/dev/.ssh/known_hosts2 /dev/null",
    ].join("\n");
    expect(parseSshConfig(out, HOME)).toEqual({
      knownHosts: [`${HOME}/.ssh/known_hosts`, `${HOME}/.ssh/known_hosts2`],
      identityFiles: [`${HOME}/.ssh/id_ed25519`, `${HOME}/.ssh/id_rsa`],
    });
  });
});

describe("the settings string (m9)", () => {
  it("is the settings as JSON, and never an empty or sandbox-less string", () => {
    const s = confinedSettings(machine());
    expect(JSON.parse(settingsText(s))).toEqual(s);
    for (const bad of ["", "  ", "settings.json", "null", "{}", '{"sandbox":{"enabled":true}}', JSON.stringify({ ...s, permissions: {} })]) {
      expect(() => settingsText(bad), bad).toThrow(ConfinementError);
    }
  });

  it("does not require the trust service's Mach lookup, which only widens what TLS trusts", () => {
    const s = confinedSettings(machine());
    const { allowMachLookup: _, ...network } = s.sandbox.network;
    const without = { ...s, sandbox: { ...s.sandbox, network } };
    expect(JSON.parse(settingsText(without))).toEqual(without);
  });
});

describe("reading the machine at launch", () => {
  let dir: string;
  let bin: string;
  const saved: Record<string, string | undefined> = {};
  const tool = (name: string, script: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-confinement-")));
    bin = join(dir, "home", "tools", "bin");
    mkdirSync(bin, { recursive: true });
    saved.GIT_CONFIG_GLOBAL = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  });
  afterEach(() => {
    if (saved.GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved.GIT_CONFIG_GLOBAL;
    rmSync(dir, { recursive: true, force: true });
  });

  const read = (vars: NodeJS.ProcessEnv, remote?: string) =>
    readMachine({ agentHome: join(dir, "agent.home"), agentCache: join(dir, "agent-cache"), remote, home: join(dir, "home"), vars: { PATH: `${bin}:/bin`, ...vars } });

  it("runs none of the package tools, and takes the agents' cache as given", async () => {
    for (const name of ["npm", "uv", "go", "gem", "gh"]) tool(name, `touch "${dir}/ran-${name}"`);
    const m = await read({});
    expect(m.agentCache).toBe(join(dir, "agent-cache"));
    for (const name of ["npm", "uv", "go", "gem", "gh"]) expect(existsSync(join(dir, `ran-${name}`))).toBe(false);
  });

  it("reads PATH with symlinks resolved, the SSH agent's socket, gh's configuration directory and the signing key", async () => {
    const home = join(dir, "home");
    const link = join(home, "tools", "current");
    symlinkSync(join(home, "tools"), link);
    writeFileSync(join(dir, "gitconfig"), "[user]\n\tsigningkey = ~/.ssh/signing.pub\n");
    const m = await read({ PATH: `${join(link, "bin")}:/usr/bin`, SSH_AUTH_SOCK: "/tmp/agent.sock", GH_CONFIG_DIR: join(home, "ghcfg") });
    expect(m.path[0]).toEqual({ written: join(link, "bin"), resolved: bin });
    expect(m.sshAuthSock).toBe("/tmp/agent.sock");
    expect(m.ghConfigDir).toBe(join(home, "ghcfg"));
    expect(m.signingKey).toBe(join(home, ".ssh", "signing.pub"));
    expect((await read({ XDG_CONFIG_HOME: join(home, "xdg") })).ghConfigDir).toBe(join(home, "xdg", "gh"));
    expect((await read({})).ghConfigDir).toBe(join(home, ".config", "gh"));
    expect((await read({})).sshAuthSock).toBeUndefined();
  });

  it("asks ssh -G for an SSH remote's host only", async () => {
    const home = join(dir, "home");
    tool("ssh", `echo "identityfile ~/.ssh/id_ed25519"; echo "userknownhostsfile ~/.ssh/known_hosts"; echo "$@" > "${dir}/ssh-args"`);
    expect((await read({}, "https://github.com/acme/demo.git")).ssh).toBeUndefined();
    expect((await read({}, "git@github.com:acme/demo.git")).ssh).toEqual({
      knownHosts: [join(home, ".ssh", "known_hosts")],
      identityFiles: [join(home, ".ssh", "id_ed25519")],
    });
  });
});
