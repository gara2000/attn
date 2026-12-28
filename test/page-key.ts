import { ensurePageKey, PAGE_KEY_HEADER } from "../src/daemon/control.js";

/** The page's key of the home a test runs in (SAMEBOARD_HOME), made when the test asks before its daemon does. */
export const pageKey = (): string => ensurePageKey();

/** The header a request of the developer's browser carries. */
export const keyHeader = (): Record<string, string> => ({ [PAGE_KEY_HEADER]: pageKey() });

/** `fetch` as the developer's page does it: with the key, unless the request names its own. */
export const keyedFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  if (!headers.has(PAGE_KEY_HEADER)) headers.set(PAGE_KEY_HEADER, pageKey());
  return fetch(input, { ...init, headers });
};
