// The API's shapes are written once, in the server code, and imported here type-only.
import type { TaskState } from "../../src/core/index.js";
import type { ErrorResponse, ProjectSummary, StatusResponse, TaskCard, TaskDetail } from "../../src/daemon/page.js";

export type { ProjectSummary, StatusResponse, TaskCard, TaskDetail, TaskState };

/** A request the API refused; `status` is the HTTP status, so a screen can tell "not found" from a failure. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    // A refusal says why in its body; anything else is named by its status.
    const said = await response
      .json()
      .then((body: Partial<ErrorResponse>) => body.error)
      .catch(() => undefined);
    throw new ApiError(typeof said === "string" ? said : `${path}: ${response.status} ${response.statusText}`, response.status);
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

/** Whether `error` is the API saying the thing asked for does not exist. */
export const isNotFound = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

/** One task in full, by the number in its address. "No such task" is an answer, so it is not asked again. */
export function taskQuery(id: string) {
  return {
    queryKey: ["task", id],
    queryFn: () => getJson<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`),
    retry: (failures: number, error: Error) => !isNotFound(error) && failures < 3,
  };
}
