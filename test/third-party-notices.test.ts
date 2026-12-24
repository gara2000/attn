import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bundledPackages, packageRoot, renderNotices } from "../scripts/third-party-notices.mjs";

// THIRD-PARTY-NOTICES: scripts/third-party-notices.mjs, run by the page's build.
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeModule(name: string, files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), "notices-"));
  made.push(base);
  const root = join(base, "node_modules", name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name, version: "1.2.3", license: "MIT" }));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
  return join(root, "index.js");
}

describe("third-party notices", () => {
  it("finds a package's root, scoped or not, nested or not", () => {
    expect(packageRoot("/a/node_modules/react/index.js")).toBe("/a/node_modules/react");
    expect(packageRoot("/a/node_modules/@x/y/dist/z.js?v=1")).toBe("/a/node_modules/@x/y");
    expect(packageRoot("/a/node_modules/p/node_modules/q/i.js")).toBe("/a/node_modules/p/node_modules/q");
    expect(packageRoot("/a/src/main.tsx")).toBeNull();
  });

  it("lists each package once with its version, licence and text, the font included", () => {
    const packages = bundledPackages([
      "node_modules/react/index.js",
      "node_modules/react/cjs/react.js",
      "node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2",
      "web/src/main.tsx",
    ].map((p) => join(process.cwd(), p)));
    expect(packages.map((p) => p.name)).toEqual(["@fontsource-variable/ibm-plex-sans", "react"]);
    const font = packages[0]!;
    expect(font.license).toBe("OFL-1.1");
    expect(font.text).toContain("SIL OPEN FONT LICENSE");
    const text = renderNotices(packages);
    expect(text).toContain("zod) are installed by npm as their own packages");
    expect(text).toContain("react ");
  });

  it("fails when a bundled package has no licence text", () => {
    expect(() => bundledPackages([fakeModule("no-licence", { "README.md": "hi" })])).toThrow(/no-licence@1.2.3/);
    expect(bundledPackages([fakeModule("with-licence", { LICENSE: "Copyright me\n" })])[0]?.text).toBe("Copyright me");
  });
});
