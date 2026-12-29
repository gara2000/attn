import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, Route, Routes, useMatch, useNavigate, useSearchParams } from "react-router";
import { Activity, Bell, FileText, FolderGit2, KeyRound, PanelLeftClose, PanelLeftOpen, Settings2, Shapes, SquareKanban, type LucideIcon } from "lucide-react";
import { asksQuery, isNoKey, projectsQuery, taskQuery } from "./api.js";
import { AttentionView } from "./AttentionView.js";
import { BoardView } from "./BoardView.js";
import { ConnectionMark } from "./ConnectionMark.js";
import { EditDocView, NewDocView } from "./DocEditor.js";
import { DocsView } from "./DocsView.js";
import { MAIN_PADDING } from "./shell.js";
import { DocView } from "./DocView.js";
import { type Connection, useEvents } from "./events.js";
import { useBrowserNotifications } from "./notifications.js";
import { ProjectsView } from "./ProjectsView.js";
import { SettingsView } from "./SettingsView.js";
import { StatusView } from "./StatusView.js";
import { TaskView } from "./TaskView.js";
import { TypeFormView, TypesView } from "./TypesView.js";

function NotFound() {
  return (
    <div className="card mx-auto mt-10 max-w-xl px-6 py-5">
      <p>
        No such page. <Link className="text-link underline underline-offset-2" to="/">Back to the board</Link>
      </p>
    </div>
  );
}

/** What a browser that was not given the page's key sees, in place of every screen: nothing of the store. */
function Locked() {
  return (
    <main className="mx-auto max-w-xl px-6 py-16" data-screen="locked">
      <div className="card px-7 py-6">
        <h1 className="flex items-center gap-2 text-lg font-bold text-ink-strong">
          <KeyRound aria-hidden="true" className="size-5 text-accent" strokeWidth={2} />
          Sameboard
        </h1>
        <p className="mt-4">This browser does not have the page's key.</p>
        <p className="mt-2 text-ink-muted">
          Run <code className="rounded bg-sunken px-1 font-mono text-ink">sameboard status</code> in a terminal and open the address it prints, which ends in{" "}
          <code className="rounded bg-sunken px-1 font-mono text-ink">#key=…</code>. It is needed once per browser.
        </p>
      </div>
    </main>
  );
}

// The sidebar's screens: one entry per screen, in order. Later screens are added here.
const SCREENS: { to: string; name: string; icon: LucideIcon }[] = [
  { to: "/", name: "Board", icon: SquareKanban },
  { to: "/attention", name: "Attention", icon: Bell },
  { to: "/docs", name: "Docs", icon: FileText },
  { to: "/projects", name: "Projects", icon: FolderGit2 },
  { to: "/status", name: "Status", icon: Activity },
  { to: "/types", name: "Types", icon: Shapes },
  { to: "/settings", name: "Settings", icon: Settings2 },
];

/** Where this browser keeps whether the sidebar is collapsed: `collapsed` or `open`; a browser that never chose starts open. */
const NAV_KEY = "sameboard.nav";

function storedCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_KEY) === "collapsed";
  } catch {
    return false;
  }
}

function storeCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(NAV_KEY, collapsed ? "collapsed" : "open");
  } catch {
    // A browser that keeps nothing still collapses, until the next load.
  }
}

/** The Board's filters a project picked in the sidebar keeps from the address it is picked on. */
const KEPT_FILTERS = ["type", "priority", "closed"];

function boardAddress(project: string | undefined, current: URLSearchParams): string {
  const next = new URLSearchParams();
  if (project !== undefined) next.set("project", project);
  for (const name of KEPT_FILTERS) {
    const value = current.get(name);
    if (value !== null) next.set(name, value);
  }
  const search = next.toString();
  return search === "" ? "/" : `/?${search}`;
}

/**
 * The shell's sidebar: the screens, the projects (each opening the Board on it), the connection mark,
 * and the button that collapses it to a rail of icons, kept by this browser.
 */
function Sidebar(props: { connection: Connection; waiting: { project: string }[] }) {
  const [collapsed, setCollapsed] = useState(storedCollapsed);
  const toggle = () =>
    setCollapsed((was) => {
      storeCollapsed(!was);
      return !was;
    });
  const [params] = useSearchParams();
  const onBoard = useMatch("/") !== null;
  const picked = params.get("project") ?? undefined;
  const projects = useQuery(projectsQuery).data ?? [];
  const waiting = props.waiting.length;
  const byProject = new Map<string, number>();
  for (const ask of props.waiting) byProject.set(ask.project, (byProject.get(ask.project) ?? 0) + 1);
  // A project named in the address but not listed (archived, unknown) shows while it is picked.
  const shown = projects.map((p) => p.name);
  if (picked !== undefined && !shown.includes(picked)) shown.push(picked);
  const link = `side-link ${collapsed ? "side-link-icon" : ""}`;
  // Collapsed, a name is for screen readers and the tooltip only.
  const label = (text: string) => (collapsed ? <span className="sr-only">{text}</span> : <span className="min-w-0 flex-1 truncate">{text}</span>);
  const toggleName = collapsed ? "Expand the sidebar" : "Collapse the sidebar";
  return (
    <div className={`shrink-0 border-r border-line bg-sidebar ${collapsed ? "w-15" : "w-60"}`}>
      <aside className={`sticky top-0 flex h-screen flex-col ${collapsed ? "items-center" : ""}`} data-nav={collapsed ? "collapsed" : "open"}>
        <div className={`flex h-14 shrink-0 items-center gap-2.5 ${collapsed ? "justify-center" : "px-4"}`}>
          <span className="logo-mark" aria-hidden="true">
            s
          </span>
          {collapsed ? <span className="sr-only">Sameboard</span> : <span className="text-[15px] font-semibold tracking-tight text-ink-strong">Sameboard</span>}
        </div>
        <nav aria-label="Screens" className={`flex w-full shrink-0 flex-col gap-px px-2 pt-1 ${collapsed ? "items-center" : ""}`}>
          {SCREENS.map(({ to, name, icon: Icon }) => (
            <NavLink key={to} to={to} end={to !== "/docs" && to !== "/types"} title={collapsed ? name : undefined} className={link}>
              {/* Collapsed, the name comes first for a screen reader: "Attention 2", as expanded. */}
              {collapsed && label(name)}
              <span className="relative flex">
                <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={2} />
                {collapsed && to === "/attention" && waiting > 0 && (
                  <span data-field="waiting" className="rail-dot">
                    {waiting}
                  </span>
                )}
              </span>
              {!collapsed && label(name)}
              {!collapsed && to === "/attention" && waiting > 0 && (
                <span data-field="waiting" className="count-pill count-pill-warn">
                  {waiting}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        {collapsed && <hr aria-hidden="true" className="mx-auto my-3 w-6 shrink-0 border-line" />}
        <h2 id="sidebar-projects" className={collapsed ? "sr-only" : "mt-6 shrink-0 px-4 pb-1 text-xs font-medium text-ink-muted"}>
          Projects
        </h2>
        <nav aria-labelledby="sidebar-projects" className={`flex min-h-0 w-full flex-1 flex-col gap-px overflow-y-auto px-2 pb-2 ${collapsed ? "items-center" : ""}`}>
          <Link
            to={boardAddress(undefined, params)}
            title={collapsed ? "All projects" : undefined}
            aria-current={onBoard && picked === undefined ? "page" : undefined}
            className={link}
          >
            <span aria-hidden="true" className="project-swatch project-swatch-all">
              *
            </span>
            {label("All projects")}
            {!collapsed && waiting > 0 && <span className="count-pill">{waiting}</span>}
          </Link>
          {shown.map((name) => {
            const count = byProject.get(name) ?? 0;
            return (
              <Link
                key={name}
                to={boardAddress(name, params)}
                title={collapsed ? name : undefined}
                aria-current={onBoard && picked === name ? "page" : undefined}
                className={link}
              >
                {collapsed && label(name)}
                <span className="relative flex">
                  <span aria-hidden="true" className="project-swatch">
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                  {collapsed && count > 0 && (
                    <span data-field="waiting" className="rail-dot rail-dot-swatch">
                      {count}
                    </span>
                  )}
                </span>
                {!collapsed && label(name)}
                {!collapsed && count > 0 && <span className="count-pill">{count}</span>}
              </Link>
            );
          })}
        </nav>
        <div className={`flex w-full shrink-0 border-t border-line ${collapsed ? "flex-col items-center gap-3 py-3" : "items-center gap-2 py-2.5 pl-4 pr-2"}`}>
          <ConnectionMark connection={props.connection} compact={collapsed} />
          <button
            type="button"
            onClick={toggle}
            aria-expanded={!collapsed}
            aria-label={toggleName}
            title={toggleName}
            className="grid size-7 shrink-0 place-items-center rounded-(--radius-control) text-ink-muted hover:bg-sunken hover:text-ink-strong"
          >
            {collapsed ? <PanelLeftOpen aria-hidden="true" className="size-4" /> : <PanelLeftClose aria-hidden="true" className="size-4" />}
          </button>
        </div>
      </aside>
    </div>
  );
}

export function App() {
  const connection = useEvents(useQueryClient());
  // The daemon's notifications, shown by this tab on every screen when the browser allows them; a click comes back here on its path.
  useBrowserNotifications(useNavigate());
  // How many asks and paused tasks wait, on every screen: beside "Attention" in the sidebar and at the start of the tab's title.
  const asks = useQuery(asksQuery);
  const waiting = asks.data?.length ?? 0;
  // On a task's page the title names the task: `(2) demo#12 Fruit · Sameboard`; elsewhere `Sameboard`.
  const taskId = useMatch("/tasks/:id")?.params.id;
  const task = useQuery({ ...taskQuery(taskId ?? ""), enabled: taskId !== undefined }).data;
  const what = taskId !== undefined && task !== undefined ? `${task.project}#${task.id} ${task.title} · Sameboard` : "Sameboard";
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) ${what}` : what;
  }, [waiting, what]);
  if (isNoKey(asks.error)) return <div className="min-h-screen bg-canvas text-ink"><Locked /></div>;
  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <Sidebar connection={connection} waiting={asks.data ?? []} />
      <main className={`min-w-0 flex-1 ${MAIN_PADDING}`}>
        <Routes>
          <Route path="/" element={<BoardView />} />
          <Route path="/attention" element={<AttentionView />} />
          <Route path="/projects" element={<ProjectsView />} />
          <Route path="/status" element={<StatusView />} />
          <Route path="/types" element={<TypesView />} />
          <Route path="/types/new" element={<TypeFormView />} />
          <Route path="/types/:name" element={<TypeFormView />} />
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
