// The package checked as installed (`npm run check:package`, run by `npm run verify`, the `ci` workflow and the
// `release` workflow): packs the tarball as `npm publish` does (`prepack` builds), refuses a file outside what is
// meant to be published, installs it into an empty directory with `npm i --prefix`, and runs the installed
// `sameboard --version` and `sameboard doctor` there. What is published is what was tried.
// `doctor` runs against the tests' fakes for `claude` and `gh`, as `npm test` does: what is checked is that the
// installed package loads and runs, not the machine's setup (CI has no `claude`).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const command = Object.keys(pkg.bin)[0];

/** Whether a path of the tarball (under `package/`) is meant to be published. */
function published(path) {
  const inside = path.replace(/^package\//, "");
  return inside.startsWith("dist/") || ["LICENSE", "THIRD-PARTY-NOTICES", "README.md", "package.json"].includes(inside);
}

function run(file, args, options = {}) {
  return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options });
}

const work = mkdtempSync(join(tmpdir(), "sameboard-package-"));
let failed = false;
try {
  const packed = join(work, "packed");
  const prefix = join(work, "installed");
  const home = join(work, "home");
  mkdirSync(packed);
  run("npm", ["pack", "--loglevel", "warn", "--pack-destination", packed], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  const tarballs = readdirSync(packed).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length !== 1) throw new Error(`expected one tarball, found ${tarballs.length}`);
  const tarball = join(packed, tarballs[0]);

  const files = run("tar", ["-tzf", tarball]).split("\n").filter((line) => line !== "" && !line.endsWith("/"));
  const extra = files.filter((path) => !published(path));
  if (extra.length > 0) throw new Error(`the tarball holds files not meant to be published:\n  ${extra.join("\n  ")}`);
  for (const needed of ["package/dist/bin.js", "package/LICENSE", "package/THIRD-PARTY-NOTICES", "package/README.md", "package/package.json"]) {
    if (!files.includes(needed)) throw new Error(`the tarball lacks ${needed.replace(/^package\//, "")}`);
  }
  console.log(`${tarballs[0]}: ${files.length} files`);

  run("npm", ["install", "--prefix", prefix, "--no-audit", "--no-fund", "--loglevel", "error", tarball], { cwd: work, stdio: ["ignore", "ignore", "inherit"] });
  const bin = join(prefix, "node_modules", ".bin", command);
  const env = {
    ...process.env,
    SAMEBOARD_HOME: home,
    SAMEBOARD_CLAUDE_BIN: join(root, "test", "fixtures", "fake-agent.mjs"),
    SAMEBOARD_GH_BIN: join(root, "test", "fixtures", "fake-gh.mjs"),
  };
  const version = run(bin, ["--version"], { cwd: work, env }).trim();
  console.log(`installed ${command} --version: ${version}`);
  if (!version.startsWith(`${command} ${pkg.version} `)) throw new Error(`expected "${command} ${pkg.version} (…)"`);
  try {
    const doctor = run(bin, ["doctor"], { cwd: work, env });
    console.log(`installed ${command} doctor:\n${doctor.trimEnd()}`);
  } catch (error) {
    throw new Error(`installed ${command} doctor failed (exit ${error.status}):\n${error.stdout ?? ""}`);
  }
  console.log("The package works as installed.");
} catch (error) {
  failed = true;
  console.error(`check:package: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
