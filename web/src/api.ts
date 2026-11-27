// The API's shapes are written once, in the server code, and imported here type-only.
import type { StatusResponse } from "../../src/daemon/page.js";

export type { StatusResponse };

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${response.statusText}`);
  return (await response.json()) as T;
}

export const statusQuery = {
  queryKey: ["status"],
  queryFn: () => getJson<StatusResponse>("/api/status"),
};
