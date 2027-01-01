import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { App } from "./App.js";
import { isNoKey } from "./api.js";
import { listenForKey, takeKeyFromAddress } from "./key.js";
import { LeaveGuard } from "./LeaveGuard.js";
import "./index.css";

// The event stream says when to fetch again; no refetching on a timer or on focus.
const queryClient = new QueryClient({
  // A browser without the page's key is told so at once: asking again changes nothing.
  defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: (failures, error) => !isNoKey(error) && failures < 3 } },
});

// The address `sameboard status` prints carries the key: at load, and when it is pasted into a tab already open.
takeKeyFromAddress();
listenForKey(queryClient);

// A data router, which the guard's blocker needs; the screens stay the `<Routes>` of `App`.
const router = createBrowserRouter([
  {
    path: "*",
    element: (
      <LeaveGuard>
        <App />
      </LeaveGuard>
    ),
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
