import { useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, Route, Routes } from "react-router";
import { BoardView } from "./BoardView.js";
import { ConnectionMark } from "./ConnectionMark.js";
import { useEvents } from "./events.js";
import { StatusView } from "./StatusView.js";
import { TaskView } from "./TaskView.js";

function NotFound() {
  return (
    <p>
      No such page. <Link className="underline" to="/">Back to the board</Link>
    </p>
  );
}

// The header's navigation: one entry per screen, in order. Later screens are added here.
const SCREENS = [
  { to: "/", name: "Board" },
  { to: "/status", name: "Status" },
];

export function App() {
  const connection = useEvents(useQueryClient());
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <header className="flex items-center gap-8 border-b border-slate-200 px-6 py-3">
        <span className="text-lg font-bold">Switch</span>
        <nav className="flex flex-1 gap-4">
          {SCREENS.map(({ to, name }) => (
            <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? "font-semibold" : "text-slate-600")}>
              {name}
            </NavLink>
          ))}
        </nav>
        <ConnectionMark connection={connection} />
      </header>
      <main className="px-6 py-6">
        <Routes>
          <Route path="/" element={<BoardView />} />
          <Route path="/status" element={<StatusView />} />
          <Route path="/tasks/:id" element={<TaskView />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}
