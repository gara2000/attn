// The API's shapes are written once, in the server code, and imported here type-only.
import type { TaskState } from "../../src/core/index.js";
import type { ErrorResponse, ProjectSummary, StatusResponse, TaskCard } from "../../src/daemon/page.js";

export type { ProjectSummary, StatusResponse, TaskCard, TaskState };

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    // A refusal says why in its body; anything else is named by its status.
    const said = await response
      .json()
      .then((body: Partial<ErrorResponse>) => body.error)
      .catch(() => undefined);
    throw new Error(typeof said === "string" ? said : `${path}: ${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

export const statusQuery = {
  queryKey: ["status"],
  queryFn: () => getJson<StatusResponse>("/api/status"),
};

/** The projects the board offers: active ones, in the order they were created. */
export const projectsQuery = {
  queryKey: ["projects"],
  queryFn: () => getJson<ProjectSummary[]>("/api/projects"),
};

/** The board's tasks: of one project or of every active one, open ones or closed ones too. */
export function tasksQuery(options: { project?: string; closed?: boolean } = {}) {
  const params = new URLSearchParams();
  if (options.project !== undefined) params.set("project", options.project);
  if (options.closed) params.set("closed", "1");
  const query = params.toString();
  return {
    queryKey: ["tasks", options.project ?? null, options.closed === true],
    queryFn: () => getJson<TaskCard[]>(`/api/tasks${query === "" ? "" : `?${query}`}`),
  };
}
