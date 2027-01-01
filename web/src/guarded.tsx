import { createContext, useContext, useState, type ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { LeaveGuard } from "./LeaveGuard.js";

const Shown = createContext<ReactNode>(null);
const Slot = () => <LeaveGuard>{useContext(Shown)}</LeaveGuard>;

/**
 * For the component tests: `children` at the address `at`, under a data router and the page's `LeaveGuard`, as
 * `main.tsx` mounts the application. The children are read at each render, so a test can render again.
 */
export function Guarded({ at = "/", children }: { at?: string; children: ReactNode }) {
  const [router] = useState(() => createMemoryRouter([{ path: "*", element: <Slot /> }], { initialEntries: [at] }));
  return (
    <Shown value={children}>
      <RouterProvider router={router} />
    </Shown>
  );
}

/** The browser asking whether the page may be closed, reloaded or left: true when the page asks it to warn. */
export function asksToStay(): boolean {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return leaving.defaultPrevented;
}
