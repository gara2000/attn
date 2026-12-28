import { readFileSync } from "node:fs";

export interface BuildInfo {
  commit: string;
  dirty: boolean;
}

const UNKNOWN: BuildInfo = { commit: "unknown", dirty: false };

/** Read the file the build wrote beside the compiled code. Never throws. */
export function readBuildInfo(path: string): BuildInfo {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return UNKNOWN;
    const { commit, dirty } = parsed as { commit?: unknown; dirty?: unknown };
    if (typeof commit !== "string" || commit === "") return UNKNOWN;
    return { commit, dirty: dirty === true };
  } catch {
    return UNKNOWN;
  }
}

export function formatVersion(version: string, info: BuildInfo): string {
  return `sameboard ${version} (${info.commit}${info.dirty ? "+dirty" : ""})`;
}

/** "sameboard 0.1.0 (0d2c00e)" for the running build; reads package.json and dist/build-info.json. */
export function versionString(): string {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  return formatVersion(version, readBuildInfo(new URL("./build-info.json", import.meta.url).pathname));
}
