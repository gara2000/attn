// Writes dist/build-info.json: the git commit this build came from. Run by `npm run build`.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

let info = { commit: "unknown", dirty: false };
try {
  info = { commit: git("rev-parse", "--short", "HEAD"), dirty: git("status", "--porcelain") !== "" };
} catch {
  // not a git checkout, or git is missing: leave it unknown
}
mkdirSync("dist", { recursive: true });
writeFileSync("dist/build-info.json", JSON.stringify(info) + "\n");
