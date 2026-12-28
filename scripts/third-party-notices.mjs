// THIRD-PARTY-NOTICES: the licence texts of the packages the page's bundle holds.
// A Vite plugin run by `npm run build` (web/vite.config.ts): it reads the modules the bundle really
// contains (JS and CSS, so the font too), finds each one's package under node_modules, and writes
// the file at the package root, which package.json's `files` sends. A package with no licence text fails the build.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HEADING = `THIRD-PARTY NOTICES

The page sameboard serves (dist/web) is built from the packages below, copied into minified files.
Each is listed with its version, its licence, and the licence text it ships.
The four runtime dependencies of sameboard (hono, @hono/node-server, @modelcontextprotocol/sdk, zod) are installed by npm as their own packages, with their own licence files, and need no entry here.
`;

/** The package root (the directory of its package.json) of a module id under node_modules, or null. */
export function packageRoot(id) {
  const clean = id.split("?")[0].replace(/\\/g, "/");
  const at = clean.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const parts = clean.slice(at + "/node_modules/".length).split("/");
  const name = parts[0].startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  return clean.slice(0, at) + "/node_modules/" + name;
}

/** The text of the package's own licence file, or null when it has none. */
export function licenceText(root) {
  const file = readdirSync(root).find((f) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f) && !/\.(d\.ts|js)$/i.test(f));
  return file ? readFileSync(join(root, file), "utf8").trim() : null;
}

/** The packages of these module ids, sorted: { name, version, license, text }. Throws when one has no licence text. */
export function bundledPackages(ids) {
  const roots = new Set();
  for (const id of ids) {
    const root = packageRoot(id);
    if (root && existsSync(join(root, "package.json"))) roots.add(root);
  }
  const missing = [];
  const found = [];
  for (const root of roots) {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const text = licenceText(root);
    if (!text) missing.push(`${pkg.name}@${pkg.version}`);
    else found.push({ name: pkg.name, version: pkg.version, license: licenceName(pkg), text });
  }
  if (missing.length > 0) {
    throw new Error(`THIRD-PARTY-NOTICES: no licence text found for ${missing.sort().join(", ")}`);
  }
  return found.sort((a, b) => (a.name + a.version).localeCompare(b.name + b.version));
}

function licenceName(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  return "see the licence text";
}

export function renderNotices(packages) {
  const sections = packages.map(
    (p) => `${"=".repeat(78)}\n${p.name} ${p.version}\nLicence: ${p.license}\n${"-".repeat(78)}\n${p.text}\n`,
  );
  return `${HEADING}\n${sections.join("\n")}`;
}

/** The Vite plugin: writes `file` (default THIRD-PARTY-NOTICES at the package root) when the bundle is written. */
export function thirdPartyNotices(file = new URL("../THIRD-PARTY-NOTICES", import.meta.url)) {
  const ids = new Set();
  let root = process.cwd();
  return {
    name: "third-party-notices",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_options, bundle) {
      for (const id of this.getModuleIds()) ids.add(id);
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk") for (const id of Object.keys(chunk.modules ?? {})) ids.add(id);
        // A file copied in from a package (the font's) is an asset, named by the file it came from.
        else for (const name of chunk.originalFileNames ?? []) ids.add(resolve(root, name));
      }
    },
    closeBundle() {
      writeFileSync(file, renderNotices(bundledPackages(ids)));
    },
  };
}
