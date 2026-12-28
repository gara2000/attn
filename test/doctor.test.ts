import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeProblem } from "../src/node-check.js";
import { olderThan } from "../src/daemon/prerequisites.js";
import { checkConfinement, checkSsh } from "../src/daemon/prerequisites.js";
import { CHECKED_CLAUDE_VERSION } from "../src/daemon/channel.js";

const BIN = join(import.meta.dirname, "..", "dist", "bin.js");
const NOWHERE = "/nonexistent/program";

/** Runs `sameboard <args>` in a home of its own, with the fakes (vitest.config.ts) unless `extra` says otherwise. */
function sameboard(extra: Record<string, string>, ...args: string[]) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-doctor-")));
  try {
    const r = spawnSync(process.execPath, [BIN, ...args], { env: { ...process.env, SAMEBOARD_HOME: home, ...extra }, encoding: "utf8" });
    return { out: r.stdout, err: r.stderr, code: r.status };
  } finally {
    // a daemon, if one was started, is stopped here
    spawnSync(process.execPath, [BIN, "stop"], { env: { ...process.env, SAMEBOARD_HOME: home } });
    rmSync(home, { recursive: true, force: true });
  }
}

describe("the Node check", () => {
  it("accepts Node 24 and newer", () => {
    expect(nodeProblem("24.0.0")).toBeUndefined();
    expect(nodeProblem("26.13.1")).toBeUndefined();
  });
  it("says what to do on an older Node", () => {
    expect(nodeProblem("20.11.1")).toBe("sameboard needs Node 24 or newer; this is Node 20.11. On macOS: brew install node");
    expect(nodeProblem("23.9.0")).toMatch(/this is Node 23\.9/);
  });
  it("is made before the CLI is loaded: the bin runs with the CLI's own arguments", () => {
    const r = sameboard({}, "--version");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^sameboard \d+\.\d+\.\d+/);
  });
});

describe("versions", () => {
  it("compares dotted versions", () => {
    expect(olderThan("2.0.9", "2.1.323")).toBe(true);
    expect(olderThan("2.1.322", "2.1.323")).toBe(true);
    expect(olderThan("2.1.323", "2.1.323")).toBe(false);
    expect(olderThan("2.2.0", "2.1.323")).toBe(false);
  });
});

describe("sameboard doctor", () => {
  it("says OK for every prerequisite and exits 0", () => {
    const r = sameboard({}, "doctor");
    expect(r.code).toBe(0);
    const lines = r.out.trimEnd().split("\n");
    expect(lines.map((l) => l.split(":")[0]).slice(0, 5)).toEqual(["node", "git", "claude", "gh", "confinement"]);
    expect(lines.filter((l) => !l.startsWith("ssh:") && !l.startsWith("confinement:")).every((l) => l.includes(": OK"))).toBe(true);
    expect(r.err).toBe("");
  });

  it("blocks on a claude that is not found", () => {
    const r = sameboard({ SAMEBOARD_CLAUDE_BIN: NOWHERE }, "doctor");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^claude: not found \(\/nonexistent\/program\)\. Install Claude Code/m);
    expect(r.out).toMatch(/^gh: OK/m);
  });

  it("blocks on a claude that is not logged in", () => {
    const r = sameboard({ FAKE_AGENT_LOGGED_OUT: "1" }, "doctor");
    expect(r.code).toBe(1);
    expect(r.out).toContain("claude: not logged in. Run: claude auth login\n");
  });

  it("only warns on a gh that is not found or not logged in", () => {
    const missing = sameboard({ SAMEBOARD_GH_BIN: NOWHERE }, "doctor");
    expect(missing.code).toBe(0);
    expect(missing.out).toMatch(/^gh: not found\. Pull request features are off: .*gh auth login/m);
    const out = sameboard({ FAKE_GH_LOGGED_OUT: "1" }, "doctor");
    expect(out.code).toBe(0);
    expect(out.out).toContain("gh: not logged in. Pull request features are off: run: gh auth login\n");
  });

  it("only warns on a Claude Code older than the one sameboard was checked against", () => {
    const r = sameboard({ FAKE_AGENT_VERSION: "2.0.1" }, "doctor");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`claude: 2.0.1 is older than ${CHECKED_CLAUDE_VERSION}`);
    expect(r.out).toContain("claude: OK (2.0.1), logged in");
  });

  it("only warns when claude's login cannot be read", () => {
    const r = sameboard({ FAKE_AGENT_AUTH_GARBAGE: "not json" }, "doctor");
    expect(r.code).toBe(0);
    expect(r.out).toContain("claude: its login could not be read");
  });

  it("blocks on a git that is not found", () => {
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-nopath-")));
    try {
      // PATH holds no git; node is run by its full path, and the fakes by theirs.
      const r = sameboard({ PATH: empty }, "doctor");
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/^git: not found\. On macOS: xcode-select --install$/m);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("takes no argument", () => {
    const r = sameboard({}, "doctor", "now");
    expect(r.code).toBe(1);
    expect(r.err).toBe("Usage: sameboard doctor\n");
  });

  it("works in an agent's home", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-agent-home-")));
    try {
      writeFileSync(join(home, ".sameboard-agent-home"), "");
      const r = spawnSync(process.execPath, [BIN, "doctor"], { env: { ...process.env, SAMEBOARD_HOME: home }, encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^node: OK/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the confinement checks", () => {
  it("say the sandbox can start on macOS, and on Linux with bubblewrap and socat found", async () => {
    expect(await checkConfinement("darwin", "")).toMatchObject({ level: "ok" });
    const bin = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-bin-")));
    try {
      expect(await checkConfinement("linux", bin)).toMatchObject({ level: "warn", text: expect.stringContaining("bubblewrap (bwrap) and socat not found") });
      writeFileSync(join(bin, "bwrap"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, "bwrap"), 0o755);
      expect((await checkConfinement("linux", bin)).text).toMatch(/cannot start here: socat not found.*apt install/);
      writeFileSync(join(bin, "socat"), "");
      expect(await checkConfinement("linux", bin)).toMatchObject({ level: "ok" });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("try bwrap on Linux, and warn with its message and the known fixes when it cannot start", async () => {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-bin-")));
    try {
      writeFileSync(join(bin, "socat"), "");
      // bwrap present, but the kernel refuses its namespaces, as on Ubuntu 24.04 (task 368)
      writeFileSync(
        join(bin, "bwrap"),
        `#!/bin/sh\necho "bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces." >&2\nexit 1\n`,
      );
      chmodSync(join(bin, "bwrap"), 0o755);
      const check = await checkConfinement("linux", bin);
      expect(check.level).toBe("warn");
      expect(check.text).toContain("bwrap: No permissions to create new namespace");
      expect(check.text).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
      expect(check.text).toContain("systempaths=unconfined");
      // one that starts is OK, given the namespaces Claude Code's sandbox uses
      writeFileSync(join(bin, "bwrap"), `#!/bin/sh\necho "$@" > "${join(bin, "args")}"\nexit 0\n`);
      expect(await checkConfinement("linux", bin)).toMatchObject({ level: "ok" });
      expect(readFileSync(join(bin, "args"), "utf8")).toMatch(/--unshare-all.* true$/m);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("only warn, for a platform without the sandbox", async () => {
    expect(await checkConfinement("win32", "")).toMatchObject({ level: "warn", text: expect.stringContaining("cannot start on win32") });
  });

  it("warn about no SSH agent only when the remote is SSH", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-ssh-")));
    try {
      spawnSync("git", ["init", "-q"], { cwd: repo });
      expect(await checkSsh(repo, undefined)).toBeUndefined(); // no remote
      spawnSync("git", ["remote", "add", "origin", "https://github.com/o/r.git"], { cwd: repo });
      expect(await checkSsh(repo, undefined)).toBeUndefined();
      spawnSync("git", ["remote", "set-url", "origin", "git@github.com:o/r.git"], { cwd: repo });
      expect(await checkSsh(repo, "/tmp/agent.sock")).toBeUndefined();
      const warned = await checkSsh(repo, undefined);
      expect(warned).toMatchObject({ name: "ssh", level: "warn", text: expect.stringContaining("no SSH agent is running") });
      const r = sameboard({ SSH_AUTH_SOCK: "" }, "doctor");
      expect(r.out).toMatch(/^confinement: /m);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("doctor says when the user level is full permissions", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-full-")));
    try {
      const env = { ...process.env, SAMEBOARD_HOME: home };
      expect(spawnSync(process.execPath, [BIN, "doctor"], { env, encoding: "utf8" }).stdout).not.toContain("permissions:");
      spawnSync(process.execPath, [BIN, "config", "set", "permissions", "full", "--yes"], { env });
      expect(spawnSync(process.execPath, [BIN, "doctor"], { env, encoding: "utf8" }).stdout).toMatch(/^permissions: your user level is full/m);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("sameboard start and sameboard daemon run the checks", () => {
  it.each([["start"], ["daemon"]])("%s refuses on a blocking failure, naming it and --skip-checks, and starts nothing", (command) => {
    const r = sameboard({ SAMEBOARD_CLAUDE_BIN: NOWHERE }, command);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^claude: not found/m);
    expect(r.err).toContain(`sameboard ${command} --skip-checks`);
    expect(r.out).toBe("");
  });

  it("start refuses for a claude not logged in", () => {
    const r = sameboard({ FAKE_AGENT_LOGGED_OUT: "1" }, "start");
    expect(r.code).toBe(1);
    expect(r.err).toContain("claude: not logged in. Run: claude auth login\n");
  });

  it("start prints only what fails: nothing when all is well", () => {
    const r = sameboard({}, "start");
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toMatch(/^Started \(pid \d+\)/);
  });

  it("start warns about gh and starts", () => {
    const r = sameboard({ SAMEBOARD_GH_BIN: NOWHERE }, "start");
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/^gh: not found\. Pull request features are off/);
    expect(r.out).toMatch(/^Started/);
  });

  it("--skip-checks starts anyway, with nothing said of the checks", () => {
    const r = sameboard({ SAMEBOARD_CLAUDE_BIN: NOWHERE }, "start", "--skip-checks");
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toMatch(/^Started/);
  });

  it("restart refuses on a blocking failure before stopping anything, and --skip-checks restarts anyway", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-doctor-")));
    const run = (extra: Record<string, string>, ...args: string[]) => {
      const r = spawnSync(process.execPath, [BIN, ...args], { env: { ...process.env, SAMEBOARD_HOME: home, ...extra }, encoding: "utf8" });
      return { out: r.stdout, err: r.stderr, code: r.status };
    };
    try {
      const started = run({}, "start");
      expect(started.code).toBe(0);
      const pid = /pid (\d+)/.exec(started.out)![1];

      const refused = run({ SAMEBOARD_CLAUDE_BIN: NOWHERE }, "restart");
      expect(refused.code).toBe(1);
      expect(refused.out).toBe("");
      expect(refused.err).toMatch(/^claude: not found/m);
      expect(refused.err).toContain("sameboard did not restart, and nothing was stopped. To restart anyway: sameboard restart --skip-checks\n");
      // The same daemon still runs.
      expect(run({}, "status").out).toContain(`Running (pid ${pid})`);

      const forced = run({ SAMEBOARD_CLAUDE_BIN: NOWHERE }, "restart", "--skip-checks");
      expect(forced.code).toBe(0);
      expect(forced.err).toBe("");
      expect(forced.out).toMatch(/^Stopped\.\nStarted \(pid \d+\)/);
      expect(forced.out).not.toContain(`pid ${pid})`);
    } finally {
      spawnSync(process.execPath, [BIN, "stop"], { env: { ...process.env, SAMEBOARD_HOME: home } });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a check that does not answer in time is a warning, not a block", () => {
    const r = sameboard({ FAKE_AGENT_AUTH_HANG: "1" }, "doctor");
    expect(r.code).toBe(0);
    expect(r.out).toContain("claude: did not answer in time");
  }, 20_000);
});
