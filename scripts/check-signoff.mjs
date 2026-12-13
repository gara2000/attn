#!/usr/bin/env node
// The DCO check: every commit of <base>..<head> (merge commits left out) carries a `Signed-off-by:` trailer.
// Usage: node scripts/check-signoff.mjs <base> [<head>]   (head defaults to HEAD)
// Exits 0 when every commit is signed off, 1 naming each one that is not, 2 on a usage or git error.
// Run by .github/workflows/dco.yml on pull requests from forks, and by hand with `npm run check:signoff -- <base>`.
import { execFileSync } from "node:child_process";

const [base, head = "HEAD"] = process.argv.slice(2);
if (!base) {
  console.error("usage: check-signoff <base> [<head>]");
  process.exit(2);
}

const SEP = "\u001e";
let out;
try {
  out = execFileSync("git", ["log", "--no-merges", `--format=%H%x1f%s%x1f%(trailers:key=Signed-off-by,valueonly)${SEP}`, `${base}..${head}`], {
    encoding: "utf8",
  });
} catch (err) {
  console.error(`check-signoff: git log ${base}..${head} failed`);
  process.exit(2);
}

const commits = out
  .split(SEP)
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => {
    const [sha, subject, signers] = entry.split("\u001f");
    return { sha, subject, signed: signers.trim() !== "" };
  });

const unsigned = commits.filter((c) => !c.signed);
if (unsigned.length === 0) {
  console.log(`check-signoff: ${commits.length} commit(s) signed off`);
  process.exit(0);
}
console.error("check-signoff: these commits lack a Signed-off-by: line (see CONTRIBUTING.md; `git commit -s`, then `git rebase --signoff` to fix older ones):");
for (const c of unsigned) console.error(`  ${c.sha.slice(0, 12)} ${c.subject}`);
process.exit(1);
