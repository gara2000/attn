import { useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, Route, Routes } from "react-router";
import { ConnectionMark } from "./ConnectionMark.js";
import { useEvents } from "./events.js";
import { StatusView } from "./StatusView.js";

function NotFound() {
  return (
    <p>
      No such page. <Link className="underline" to="/">Back to the status</Link>
    </p>
  );
}

export function App() {
  const connection = useEvents(useQueryClient());
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <header className="flex items-center gap-8 border-b border-slate-200 px-6 py-3">
        <span className="text-lg font-bold">Switch</span>
        <nav className="flex flex-1 gap-4">
          <NavLink to="/" end className={({ isActive }) => (isActive ? "font-semibold" : "text-slate-600")}>
            Status
          </NavLink>
        </nav>
        <ConnectionMark connection={connection} />
      </header>
      <main className="px-6 py-6">
        <Routes>
          <Route path="/" element={<StatusView />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}
