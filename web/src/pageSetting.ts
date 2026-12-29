import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { setSetting, settingsQuery } from "./api.js";

/**
 * A page preference: a user setting of the daemon (`page.<name>` in `src/core/settings.ts`), the
 * same in every browser. `value` is the choice made on this visit, else the stored value, else
 * `fallback` (while it loads, or when the daemon has no such option). `choose` takes effect at
 * once and writes without waiting; a failed write is in `error` and the choice stays for the
 * visit, until the stored value changes (here or with `sameboard config`), which the page follows.
 * A new preference is an entry in SETTING_OPTIONS and a call of this hook.
 */
export function usePageSetting(key: string, fallback: string) {
  const rows = useQuery(settingsQuery).data;
  const found = Array.isArray(rows) ? rows.find((r) => r.key === key)?.value : undefined;
  const stored = typeof found === "string" ? found : undefined;
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The first answer is not a change: a choice made before it came stays.
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (seen.current !== undefined && stored !== seen.current) {
      setChosen(null);
      setError(null);
    }
    if (stored !== undefined) seen.current = stored;
  }, [stored]);
  const choose = (value: string) => {
    setChosen(value);
    setError(null);
    setSetting(key, value).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  return { value: chosen ?? stored ?? fallback, choose, error };
}
