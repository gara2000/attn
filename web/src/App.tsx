import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, Route, Routes, useMatch, useNavigate } from "react-router";
import { asksQuery, isNoKey, taskQuery } from "./api.js";
import { AttentionView } from "./AttentionView.js";
import { BoardView } from "./BoardView.js";
import { ConnectionMark } from "./ConnectionMark.js";
import { EditDocView, NewDocView } from "./DocEditor.js";
import { DocsView } from "./DocsView.js";
import { DocView } from "./DocView.js";
import { useEvents } from "./events.js";
import { useBrowserNotifications } from "./notifications.js";
import { ProjectsView } from "./ProjectsView.js";
import { SettingsView } from "./SettingsView.js";
import { StatusView } from "./StatusView.js";
import { TaskView } from "./TaskView.js";

function NotFound() {
  return (
    <p>
      No such page. <Link className="underline" to="/">Back to the board</Link>
    </p>
  );
}

/** What a browser that was not given the page's key sees, in place of every screen: nothing of the store. */
function Locked() {
  return (
    <main className="mx-auto max-w-xl px-6 py-16" data-screen="locked">
      <h1 className="text-lg font-bold">Attn</h1>
      <p className="mt-4">This browser does not have the page's key.</p>
      <p className="mt-2">
        Run <code className="rounded bg-slate-100 px-1">attn status</code> in a terminal and open the address it prints, which ends in{" "}
        <code className="rounded bg-slate-100 px-1">#key=…</code>. It is needed once per browser.
      </p>
    </main>
  );
}

// The header's navigation: one entry per screen, in order. Later screens are added here.
const SCREENS = [
  { to: "/", name: "Board" },
  { to: "/attention", name: "Attention" },
  { to: "/docs", name: "Docs" },
  { to: "/projects", name: "Projects" },
  { to: "/status", name: "Status" },
  { to: "/settings", name: "Settings" },
];

export function App() {
  const connection = useEvents(useQueryClient());
  // The daemon's notifications, shown by this tab on every screen when the browser allows them; a click comes back here on its path.
  useBrowserNotifications(useNavigate());
  // How many asks and paused tasks wait, on every screen: beside "Attention" in the header and at the start of the tab's title.
  const asks = useQuery(asksQuery);
  const waiting = asks.data?.length ?? 0;
  // On a task's page the title names the task: `(2) demo#12 Fruit · Attn`; elsewhere `Attn`.
  const taskId = useMatch("/tasks/:id")?.params.id;
  const task = useQuery({ ...taskQuery(taskId ?? ""), enabled: taskId !== undefined }).data;
  const what = taskId !== undefined && task !== undefined ? `${task.project}#${task.id} ${task.title} · Attn` : "Attn";
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) ${what}` : what;
  }, [waiting, what]);
  if (isNoKey(asks.error)) return <div className="min-h-screen bg-white text-slate-900"><Locked /></div>;
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <header className="flex items-center gap-8 border-b border-slate-200 px-6 py-3">
        <span className="text-lg font-bold">Attn</span>
        <nav className="flex flex-1 gap-4">
          {SCREENS.map(({ to, name }) => (
            <NavLink key={to} to={to} end={to !== "/docs"} className={({ isActive }) => (isActive ? "font-semibold" : "text-slate-600")}>
              {name}
              {to === "/attention" && waiting > 0 && <span data-field="waiting"> ({waiting})</span>}
            </NavLink>
          ))}
        </nav>
        <ConnectionMark connection={connection} />
      </header>
      <main className="px-6 py-6">
        <Routes>
          <Route path="/" element={<BoardView />} />
          <Route path="/attention" element={<AttentionView />} />
          <Route path="/projects" element={<ProjectsView />} />
          <Route path="/status" element={<StatusView />} />
          <Route path="/settings" element={<SettingsView />} />
          <Route path="/tasks/:id" element={<TaskView />} />
          <Route path="/docs" element={<DocsView />} />
          <Route path="/docs/new" element={<NewDocView />} />
          <Route path="/docs/:id" element={<DocView />} />
          <Route path="/docs/:id/edit" element={<EditDocView />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}
