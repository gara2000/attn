#!/usr/bin/env node
// The secret scan: gitleaks, with the repository's .gitleaks.toml, over the commits of <base>..<head>, or over a text on stdin.
// Usage: node scripts/check-secrets.mjs <base> [<head>]   (head defaults to HEAD)
//        node scripts/check-secrets.mjs --text < file      (a pull request's title and description)
// Exits 0 when nothing is found, 1 naming each finding (its secret redacted), 2 on a usage error or gitleaks missing.
// Run by .github/workflows/secrets.yml, and by hand with `npm run check:secrets -- <base>`.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const config = join(root, ".gitleaks.toml");
const common = ["--config", config, "--redact", "--no-banner", "--verbose"];

const args = process.argv.slice(2);
let gitleaksArgs;
if (args[0] === "--text" && args.length === 1) {
  gitleaksArgs = ["stdin", ...common];
} else if (args.length >= 1 && args.length <= 2 && !args[0].startsWith("-")) {
  const [base, head = "HEAD"] = args;
  gitleaksArgs = ["git", ...common, `--log-opts=${base}..${head}`, root];
} else {
  console.error("usage: check-secrets <base> [<head>]\n       check-secrets --text < file");
  process.exit(2);
}

const run = spawnSync("gitleaks", gitleaksArgs, { stdio: "inherit" });
if (run.error) {
  if (run.error.code === "ENOENT") {
    console.error("check-secrets: gitleaks is not installed (https://github.com/gitleaks/gitleaks#installing, `brew install gitleaks` on a Mac)");
  } else {
    console.error(`check-secrets: gitleaks could not run: ${run.error.message}`);
  }
  process.exit(2);
}
process.exit(run.status === 0 ? 0 : 1);
