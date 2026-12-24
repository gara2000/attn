export function packageRoot(id: string): string | null;
export function licenceText(root: string): string | null;
export function bundledPackages(ids: Iterable<string>): { name: string; version: string; license: string; text: string }[];
export function renderNotices(packages: ReturnType<typeof bundledPackages>): string;
export function thirdPartyNotices(file?: URL | string): import("vite").Plugin;
