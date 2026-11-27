import { useEffect, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { PageEventName } from "../../src/daemon/page.js";

/** Whether the page hears from the daemon. */
export type Connection = "connecting" | "connected" | "disconnected";

export interface EventsOptions {
  url?: string;
  /** Milliseconds before trying again after the stream is lost. */
  retryMs?: number;
  /** Called when the daemon runs another build than the one this page was loaded from. */
  reload?: () => void;
}

const reloadPage = () => window.location.reload();

const event: Record<PageEventName, PageEventName> = { build: "build", changed: "changed" };

/**
 * Keep the page current: listen to the daemon's event stream and refetch every
 * query when it says something changed, and on every (re)connection. The stream
 * is closed while the tab is hidden. A lost stream is retried every `retryMs`.
 * The first build heard is the page's own; a later stream announcing another one
 * means the daemon was upgraded, and the page reloads.
 */
export function useEvents(queryClient: QueryClient, options: EventsOptions = {}): Connection {
  const { url = "/api/events", retryMs = 2000, reload = reloadPage } = options;
  const [connection, setConnection] = useState<Connection>("connecting");

  useEffect(() => {
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let pageBuild: string | undefined;

    const close = () => {
      clearTimeout(retry);
      source?.close();
      source = undefined;
    };
    const open = () => {
      close();
      if (document.hidden) return;
      const current = new EventSource(url);
      source = current;
      current.addEventListener(event.build, (e) => {
        const build = (e as MessageEvent<string>).data;
        pageBuild ??= build;
        if (build !== pageBuild) return reload();
        setConnection("connected");
        void queryClient.invalidateQueries();
      });
      current.addEventListener(event.changed, () => void queryClient.invalidateQueries());
      current.onerror = () => {
        if (source !== current) return;
        close();
        setConnection("disconnected");
        retry = setTimeout(open, retryMs);
      };
    };
    const onVisibility = () => (document.hidden ? close() : open());

    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      close();
    };
  }, [queryClient, url, retryMs, reload]);

  return connection;
}
