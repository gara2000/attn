// The hold on a limit of the Claude subscription (decision 5 of the Brief of cost-tracking#119):
// while one acts no task starts. Said on the Status screen, with the button that lifts it, and
// at the top of the board. The text is the server's (`holdText`), the same everywhere. A
// threshold's hold (task 278) holds only tasks never started: answers and retries go on.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { holdQuery, liftHold, type HoldResponse } from "./api.js";

/** The hold's line on the Status screen, with the button that lifts it; nothing when none acts. */
export function HoldLine({ hold }: { hold: HoldResponse }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const lift = useMutation({
    mutationFn: liftHold,
    onSuccess: (data) => {
      setError(null);
      queryClient.setQueryData(holdQuery.queryKey, data);
      void queryClient.invalidateQueries();
    },
    onError: (err) => setError(err.message),
  });
  if (hold === null) return null;
  return (
    <div data-hold={hold.key} role="status" className="mb-6 max-w-xl rounded border border-amber-300 bg-amber-50 px-3 py-2">
      <p>
        <span className="font-semibold">{hold.text}</span>.{" "}
        {hold.kind === "threshold"
          ? "No new task starts until then; answers, retries and agents at work go on."
          : hold.kind === "stop"
            ? "Agents at work are stopped, and no task starts or resumes until then."
            : hold.kind === "turns"
              ? "No task starts or resumes until then; agents at work finish their turn."
              : "No task starts or resumes until then; agents at work go on."}
      </p>
      <button
        type="button"
        className="mt-2 rounded border border-amber-700 px-3 py-1 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
        disabled={lift.isPending}
        onClick={() => lift.mutate()}
      >
        Lift the hold
      </button>
      {error !== null ? <p className="mt-1 text-sm text-red-600">Could not lift the hold: {error}</p> : null}
    </div>
  );
}

/** The hold's line at the top of the board, linking to the Status screen where it is lifted; nothing when none acts. */
export function HoldBanner() {
  const { data } = useQuery(holdQuery);
  if (data === undefined || data === null) return null;
  return (
    <p data-hold={data.key} role="status" className="rounded-(--radius-card) border border-warn/40 bg-warn-soft px-4 py-2.5 text-sm text-warn-ink">
      <span className="font-semibold">{data.text}</span>: {data.kind === "threshold" ? "no new task starts" : "no task starts"} until then.{" "}
      <Link to="/status" className="font-medium underline underline-offset-2">
        Status
      </Link>
    </p>
  );
}
