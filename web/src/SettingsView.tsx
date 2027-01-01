import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { Bell, FolderGit2, GitBranch, Pencil, Plus, RotateCcw, User, X } from "lucide-react";
import type { SettingOrigin } from "../../src/core/index.js";
import {
  levelSettingsQuery,
  projectsQuery,
  repositoriesQuery,
  resetSetting,
  sendTestNotification,
  setSetting,
  type SettingLevel,
  type SettingRow,
} from "./api.js";
import { PERMISSION_EVENT, permissionState, useListening, type Listening, type PermissionState } from "./notifications.js";

/** The level the address names: `?repo=owner/repo`, else `?project=name`, else the user's. */
function levelOf(params: URLSearchParams): SettingLevel {
  const repo = params.get("repo");
  if (repo !== null && repo !== "") return { repo };
  const project = params.get("project");
  if (project !== null && project !== "") return { project };
  return {};
}

/** Where a value comes from, said against the level shown: `set here`, `from User`, `from Project demo`, `set by SAMEBOARD_MODEL for this daemon`, `default`. */
export function originWords(from: SettingOrigin, level: SettingLevel): string {
  switch (from.kind) {
    case "user":
      return level.repo === undefined && level.project === undefined ? "set here" : "from User";
    case "project":
      return level.project !== undefined ? "set here" : `from Project ${from.project}`;
    case "repository":
      return level.repo !== undefined ? "set here" : `from Repository ${from.repository}`;
    case "variable":
      return `set by ${from.name} for this daemon`;
    case "task":
      return "the task's own";
    case "default":
      return "default";
  }
}

/** The value as the field starts with it, typed as `sameboard config set` takes it. */
function typedValue(row: SettingRow): string {
  const { value } = row;
  if (Array.isArray(value) && (row.kind === "multichoice" || row.kind === "levels")) return value.join(",");
  if (value === null || Array.isArray(value)) return row.kind === "choice" ? (row.choices?.[0] ?? "") : "";
  if (typeof value === "boolean") return value ? "on" : "off";
  return String(value);
}

type Change = { action: "set"; value: string; confirmed?: boolean } | { action: "reset"; entry?: string };

function useChange(row: SettingRow, level: SettingLevel, done: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (c: Change) => (c.action === "set" ? setSetting(row.key, c.value, level, c.confirmed) : resetSetting(row.key, level, c.entry)),
    onSuccess: () => {
      done();
      return queryClient.invalidateQueries();
    },
  });
}

function Editor({ row, level, onClose }: { row: SettingRow; level: SettingLevel; onClose: () => void }) {
  const [typed, setTyped] = useState(row.kind === "list" ? "" : typedValue(row));
  const [confirming, setConfirming] = useState(false);
  const change = useChange(row, level, onClose);
  const busy = change.isPending;
  // The focus is moved by effects, not `autoFocus`: on the field when the editor opens or the warning is cancelled, on the warning's Cancel when it asks.
  // The page is not scrolled by the focus: it moves only as far as the editor (or the warning) needs to be whole in view, and not at all when it is.
  const fieldRef = useRef<HTMLInputElement & HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLFormElement & HTMLDivElement>(null);
  useEffect(() => {
    (confirming ? cancelRef : fieldRef).current?.focus({ preventScroll: true });
    boxRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [confirming]);
  const label = row.kind === "list" ? `Entry to add to ${row.key}` : `New value of ${row.key}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    change.reset();
    // A value with a warning (the option's `confirm`) is sent only once the warning was shown and confirmed, as today.
    if (row.confirm !== null && typed.trim() === row.confirm.value) setConfirming(true);
    else change.mutate({ action: "set", value: typed });
  };
  if (confirming && row.confirm !== null)
    return (
      <div ref={boxRef} role="group" aria-label={`Confirm ${row.key} ${row.confirm.value}`} className="mt-2 flex scroll-mt-(--settings-bar) flex-col gap-2 rounded-(--radius-control) border border-danger/40 bg-danger-soft p-3">
        <p data-field="warning" className="text-[13px] text-danger-ink">{row.confirm.warning}</p>
        <span className="flex justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn btn-quiet h-8" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
          <button type="button" className="btn btn-danger-fill h-8" disabled={busy} onClick={() => change.mutate({ action: "set", value: typed, confirmed: true })}>Yes, set {row.key} to {row.confirm.value}</button>
        </span>
        {change.error !== null && <p role="alert" className="text-[13px] text-danger-ink">{change.error.message}</p>}
      </div>
    );
  let field: ReactNode;
  if (row.kind === "number")
    field = <input type="number" aria-label={label} className="field h-8 w-28 py-1 tabular-nums" min={row.range?.min} max={row.range?.max} step={1} value={typed} disabled={busy} ref={fieldRef} onChange={(e) => setTyped(e.target.value)} />;
  else if (row.kind === "choice")
    field = (
      <div role="group" aria-label={label} className="segmented">
        {(row.choices ?? []).map((c) => (
          // The segment held takes the focus when the editor opens, as today's select did.
          <button key={c} ref={c === typed ? fieldRef : undefined} type="button" aria-pressed={typed === c} disabled={busy} className="segment" onClick={() => setTyped(c)}>{c}</button>
        ))}
      </div>
    );
  else if (row.kind === "levels") {
    // One field per level, the value typed as `sameboard config set` takes it: the numbers comma-separated.
    const parts = row.parts ?? [];
    const numbers = typed.split(",");
    const change = (i: number, n: string) => setTyped(parts.map((_, j) => (j === i ? n : (numbers[j] ?? ""))).join(","));
    field = (
      <span className="flex flex-wrap items-center gap-3">
        {parts.map((part, i) => (
          <label key={part} className="flex items-center gap-1.5 text-[13px] text-ink-strong">
            <span className="capitalize">{part}</span>
            <input ref={i === 0 ? fieldRef : undefined} type="number" aria-label={`${row.key} level ${i + 1}, ${part}`} className="field h-8 w-20 py-1 tabular-nums" min={row.range?.min} max={row.range?.max} step={1} value={numbers[i] ?? ""} disabled={busy} onChange={(e) => change(i, e.target.value)} />
          </label>
        ))}
      </span>
    );
  } else if (row.kind === "multichoice") {
    const picked = typed.split(",").map((x) => x.trim()).filter(Boolean);
    // Sent comma-separated in the choices' own order, whatever order they were ticked in.
    const toggle = (c: string, on: boolean) => setTyped((row.choices ?? []).filter((x) => (x === c ? on : picked.includes(x))).join(","));
    field = (
      <div role="group" aria-label={label} className="flex flex-wrap gap-x-4 gap-y-1.5">
        {(row.choices ?? []).map((c, i) => (
          <label key={c} className="flex items-center gap-1.5 text-[13px] text-ink-strong">
            <input ref={i === 0 ? fieldRef : undefined} type="checkbox" className="size-3.5 accent-(--color-accent)" checked={picked.includes(c)} disabled={busy} onChange={(e) => toggle(c, e.target.checked)} />
            {c}
          </label>
        ))}
      </div>
    );
  } else field = <input aria-label={label} className="field h-8 min-w-80 flex-1 py-1 font-mono" value={typed} disabled={busy} placeholder={row.entryKind === "rule" ? "one line every agent here is told, at most 500 characters" : row.kind === "list" ? "a host, a path or a server's name" : undefined} ref={fieldRef} onChange={(e) => setTyped(e.target.value)} />;
  return (
    <form ref={boxRef} aria-label={`Change ${row.key}`} noValidate onSubmit={submit} className="mt-2 flex scroll-mt-(--settings-bar) flex-wrap items-center gap-2 rounded-(--radius-control) border border-line bg-lane p-2.5">
      {field}
      {row.range !== null && <span className="text-xs text-ink-muted">{row.range.min} to {row.range.max}</span>}
      <span className="flex-1" />
      <button type="button" className="btn btn-quiet h-8" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="btn btn-primary h-8" disabled={busy}>{row.kind === "list" ? "Add" : "Save"}</button>
      {change.error !== null && <p role="alert" className="w-full text-[13px] text-danger-ink">{change.error.message}</p>}
    </form>
  );
}

/** Where a value comes from, as a quiet tag: "set here" in the accent, the rest muted. */
function Origin({ from, level }: { from: SettingOrigin; level: SettingLevel }) {
  const words = originWords(from, level);
  return (
    <span data-field="origin" className={`text-xs ${words === "set here" ? "font-medium text-accent-soft-ink" : "text-ink-muted"}`}>
      {words === "set here" && <span aria-hidden="true" className="mr-1 inline-block size-1.5 -translate-y-px rounded-full bg-accent align-middle" />}
      {words}
    </span>
  );
}

/** One option as a settings-like row: label and line | value | where it comes from | Change, Reset. */
function SettingRowView({ row, level }: { row: SettingRow; level: SettingLevel }) {
  const [editing, setEditing] = useState(false);
  // After the editor closes (Cancel, Save, Add) or a Reset or Remove took its button away, the focus goes back to the row's Change or Add, never to the page.
  const changeRef = useRef<HTMLButtonElement>(null);
  // An on/off row has no Change: its switch takes the focus back instead.
  const switchRef = useRef<HTMLInputElement>(null);
  const refocus = useRef(false);
  const close = () => {
    refocus.current = true;
    setEditing(false);
  };
  const reset = useChange(row, level, () => (refocus.current = true));
  const busy = reset.isPending;
  useEffect(() => {
    if (!refocus.current || editing) return;
    const now = document.activeElement;
    if (now === null || now === document.body || !now.isConnected || (now as HTMLButtonElement).disabled) {
      const back = changeRef.current ?? switchRef.current;
      back?.focus({ preventScroll: true });
      back?.scrollIntoView?.({ block: "nearest" });
    }
    if (!busy) refocus.current = false;
  }, [editing, row, busy]);
  const here = (f: SettingOrigin) => originWords(f, level) === "set here";
  const list = row.entries;
  const value =
    list !== null && list.length > 0 ? (
      <ul aria-label={`Entries of ${row.key}`} className="flex flex-col gap-1">
        {list.map((e) => (
          <li key={e.entry} data-entry={e.entry} className="flex min-h-6 flex-wrap items-center gap-x-2">
            {/* A rule is prose: the body font, wrapping at words; a host, a path or a server's name is code. */}
            <span className={`text-[13px] text-ink-strong ${row.entryKind === "rule" ? "break-words" : "break-all font-mono"}`}>{e.entry}</span>
            <Origin from={e.from} level={level} />
            {here(e.from) && (
              <button type="button" aria-label={`Remove ${e.entry}`} title={`Remove ${e.entry}`} disabled={busy} onClick={() => reset.mutate({ action: "reset", entry: e.entry })} className="grid size-5 place-items-center rounded text-ink-muted hover:bg-sunken hover:text-danger-ink">
                <X aria-hidden="true" className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
    ) : row.kind === "onoff" && !row.readOnly ? (
      // One click turns it on or off at the level shown (task 412): no editor, no Save.
      <label data-field="value" className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink-strong">
        <input ref={switchRef} type="checkbox" role="switch" aria-label={`${row.key} at this level`} className="switch" checked={row.value === true} disabled={busy} onChange={(e) => reset.mutate({ action: "set", value: e.target.checked ? "on" : "off" })} />
        {row.shown}
      </label>
    ) : row.kind === "onoff" ? (
      <span data-field="value" className="inline-flex items-center gap-2 text-[13px] text-ink-strong">
        <span aria-hidden="true" className={`inline-block size-2 rounded-full ${row.value === true ? "bg-ok" : "bg-ink-faint"}`} />
        {row.shown}
      </span>
    ) : (
      <span data-field="value" className={`text-[13px] ${row.value === null || (Array.isArray(row.value) && row.value.length === 0) ? "text-ink-muted" : `text-ink-strong ${row.kind === "text" ? "break-all font-mono" : ""}`}`}>{row.shown}</span>
    );
  return (
    <li data-setting={row.key} className="border-b border-line px-4 py-3 last:border-b-0">
      {/* Wide (the panel 48 rem or more): label | value | where it comes from | buttons. Narrow: the label across, then the value and its origin, the buttons at the right. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5 @3xl:grid-cols-[18rem_minmax(0,1fr)_8rem_10.5rem] @3xl:gap-y-0">
        <div className="col-span-2 min-w-0 @3xl:col-span-1">
          <p className="text-[13px] font-medium text-ink-strong">{row.key}</p>
          <p className="mt-0.5 text-xs text-ink-muted">{row.about}</p>
        </div>
        <div className="col-start-1 min-w-0 pt-px @3xl:col-start-auto">{value}</div>
        {row.readOnly ? (
          // The read-only sentence names where the value comes from: it takes both last columns.
          <span data-field="read-only" className="col-span-2 pt-0.5 text-xs text-ink-muted @3xl:text-right">read only: {originWords(row.from, level)}; restart the daemon without it to change it here</span>
        ) : (
          <>
            <div className="col-start-1 pt-0.5 @3xl:col-start-auto">{(list === null || list.length === 0) && <Origin from={row.from} level={level} />}</div>
            <div className="col-start-2 row-start-2 flex justify-end gap-1 @3xl:col-start-auto @3xl:row-start-auto">
              {!editing && (
                <>
                  {/* An on/off row is its switch: no Change. */}
                  {row.kind !== "onoff" && <button ref={changeRef} type="button" className="btn btn-quiet h-7 px-2 text-[13px]" disabled={busy} onClick={() => { reset.reset(); setEditing(true); }}>
                    {row.kind === "list" ? <Plus aria-hidden="true" className="size-3.5" /> : <Pencil aria-hidden="true" className="size-3.5" />}
                    {row.kind === "list" ? "Add" : "Change"}
                  </button>}
                  {row.stored && (
                    <button type="button" title={`Reset ${row.key} at this level`} className="btn btn-quiet h-7 px-2 text-[13px]" disabled={busy} onClick={() => reset.mutate({ action: "reset" })}>
                      <RotateCcw aria-hidden="true" className="size-3.5" />Reset
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
      {editing && <Editor row={row} level={level} onClose={close} />}
      {reset.error !== null && <p role="alert" className="mt-1 text-[13px] text-danger-ink">{reset.error.message}</p>}
    </li>
  );
}

const PERMISSION_WORDS: Record<PermissionState, string> = {
  allowed: "Allowed: an open tab of this page shows sameboard's notifications, and a click on one opens its task.",
  blocked: "Blocked: allow notifications for this page in the browser's site settings to have them shown here.",
  "not asked": "Not asked yet.",
  "not supported": "This browser cannot show notifications.",
};

/** Whether a tab of this browser is connected to the daemon to show its notifications, and when not, why. */
export function listeningWords(l: Listening): { ok: boolean; text: string } {
  switch (l.state) {
    case "listening":
      return { ok: true, text: "Listening: this tab is connected to sameboard and shows its notifications." };
    case "other tab":
      return { ok: true, text: "Listening: another tab of this page in this browser is connected to sameboard and shows its notifications." };
    case "not allowed":
      return { ok: false, text: "Not listening: notifications are not allowed for this page in this browser." };
    case "not supported":
      return { ok: false, text: "Not listening: this browser cannot show notifications." };
    case "no key":
      return { ok: false, text: "Not listening: this tab has no page key. Open the address `sameboard status` prints, which carries it." };
    case "failing":
      return {
        ok: false,
        text: `Not listening: the request to sameboard fails (${l.status !== undefined ? `status ${l.status}` : l.reason}); it is tried again every few seconds.`,
      };
    case "starting":
      return { ok: false, text: "Not listening yet: connecting to sameboard…" };
  }
}

/** The Notifications group's browser lines, as rows of a second panel: today's states and actions, unchanged in what they say. */
function BrowserRows() {
  const [state, setState] = useState<PermissionState>(permissionState);
  const [asking, setAsking] = useState(false);
  const words = listeningWords(useListening());
  const test = useMutation({ mutationFn: sendTestNotification });
  const ask = async () => {
    setAsking(true);
    try {
      await Notification.requestPermission();
    } finally {
      setAsking(false);
      setState(permissionState());
      window.dispatchEvent(new Event(PERMISSION_EVENT));
    }
  };
  // Wide (the panel 48 rem or more): label | value, its button at the right. Narrow: the label across, then the value with its button at the right,
  // the button going under the value when both do not fit on one line; a label and a button's words never wrap.
  const row = (label: string, value: ReactNode, action?: ReactNode, testid?: string) => (
    <li data-testid={testid} className="grid grid-cols-1 items-center gap-y-1.5 border-b border-line px-4 py-3 last:border-b-0 @3xl:grid-cols-[18rem_minmax(0,1fr)] @3xl:gap-x-4">
      <p className="whitespace-nowrap text-[13px] font-medium text-ink-strong">{label}</p>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_14rem] text-[13px] text-ink">{value}</div>
        {action !== undefined && <div className="shrink-0 [&_button]:whitespace-nowrap">{action}</div>}
      </div>
    </li>
  );
  return (
    <ul aria-label="This browser" className="mt-3 rounded-(--radius-card) border border-line bg-lane @container">
      {row("In this browser", <><span data-field="permission" className="font-medium text-ink-strong">{state}</span>. {PERMISSION_WORDS[state]}</>, state === "not asked" ? <button type="button" className="btn btn-primary h-8" disabled={asking} onClick={() => void ask()}>Allow notifications in this browser</button> : undefined, "notify-browser")}
      {row("This tab", <span className={words.ok ? "text-ok-ink" : "text-danger-ink"}>{words.text}</span>, undefined, "notify-listening")}
      {row(
        "Test",
        test.isPending ? <span className="text-ink-muted">Sending…</span> : test.data !== undefined ? <span role="status" className={test.data.sent ? "text-ok-ink" : "text-danger-ink"}>{test.data.message}</span> : test.error !== null ? <span role="alert" className="text-danger-ink">{test.error.message}</span> : <span className="text-ink-muted">Sends one through the notifier a real event uses.</span>,
        <button type="button" className="btn h-8" disabled={test.isPending} onClick={() => test.mutate()}><Bell aria-hidden="true" className="size-4" />Send a test notification</button>,
        "notify-test",
      )}
    </ul>
  );
}

function Groups({ level, rows }: { level: SettingLevel; rows: SettingRow[] }) {
  return (
    <>
      {grouped(rows).map((g) => (
        <section key={g.name} aria-label={g.name} className="mb-8">
          <div className="mb-2 flex items-baseline gap-2">
            <h3 className="text-base font-semibold text-ink-strong">{g.name}</h3>
            {g.rows.some((r) => r.stored) && <span className="text-xs text-ink-muted">{g.rows.filter((r) => r.stored).length} set here</span>}
          </div>
          <ul className="card @container">
            {g.rows.map((r) => <SettingRowView key={`${levelTitle(level)}:${r.key}`} row={r} level={level} />)}
          </ul>
          {g.name === "Notifications" && level.repo === undefined && level.project === undefined && <BrowserRows />}
        </section>
      ))}
    </>
  );
}

function useNames(level: SettingLevel) {
  const repositories = useQuery(repositoriesQuery).data ?? [];
  const projects = (useQuery(projectsQuery).data ?? []).map((p) => p.name);
  const repos = level.repo !== undefined && !repositories.includes(level.repo) ? [level.repo, ...repositories] : repositories;
  if (level.project !== undefined && !projects.includes(level.project)) projects.unshift(level.project);
  return { repos, projects };
}

const levelTitle = (l: SettingLevel) => (l.repo !== undefined ? `Repository ${l.repo}` : l.project !== undefined ? `Project ${l.project}` : "User");

/**
 * What the level shows, said without any rule of precedence: which value acts, and where it comes from, is each row's
 * (`settingValue` in the core, and nowhere else; lists add up, a task's own model and a type's model are their own).
 */
const levelLine = (l: SettingLevel) =>
  l.repo !== undefined
    ? `The options of the repository ${l.repo}: each row says the value that acts here and where it comes from.`
    : l.project !== undefined
      ? `The options of the project ${l.project}: each row says the value that acts here and where it comes from.`
      : "Your options: each row says the value that acts here and where it comes from.";

function grouped(rows: SettingRow[]) {
  const groups: { name: string; rows: SettingRow[] }[] = [];
  for (const row of rows) {
    const g = groups.find((x) => x.name === row.group);
    if (g === undefined) groups.push({ name: row.group, rows: [row] });
    else g.rows.push(row);
  }
  return groups;
}

/**
 * The Settings screen, at `/settings`: a pinned bar with the level (the user's, a repository's or a project's, kept in the
 * address as `?repo=owner/repo` or `?project=name`), then every option that can be set there, in its group, as the daemon
 * lists them: an option added to the core shows with no change here. Kept current by the event stream.
 */
export function SettingsView() {
  const [params, setParams] = useSearchParams();
  const level = levelOf(params);
  const settings = useQuery(levelSettingsQuery(level));
  const { repos, projects } = useNames(level);
  const onLevel = (next: SettingLevel) =>
    setParams(() => {
      const to = new URLSearchParams();
      if (next.repo !== undefined) to.set("repo", next.repo);
      if (next.project !== undefined) to.set("project", next.project);
      return to;
    });
  const kind = level.repo !== undefined ? "repo" : level.project !== undefined ? "project" : "user";
  // The pinned bar's height, followed as its line wraps: what the keyboard brings into view stops just under it, and a control already in view below it stays put.
  const bar = useRef<HTMLDivElement>(null);
  const [barHeight, setBarHeight] = useState(0);
  useEffect(() => {
    const el = bar.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setBarHeight(el.getBoundingClientRect().height));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div style={{ "--settings-bar": `${barHeight + 8}px` } as CSSProperties}>
      {/* The pinned bar spans the content's whole width, as the Board's, its line from the sidebar to the window's edge. */}
      <div ref={bar} className="sticky top-0 z-20 -mx-8 -mt-6 mb-6 border-b border-line bg-canvas/95 px-8 pb-3 pt-6 backdrop-blur">
        <div className="max-w-[76rem]">
        <h1 className="text-2xl font-semibold tracking-tight text-ink-strong">Settings</h1>
        <p className="mt-0.5 text-sm text-ink-muted">{levelLine(level)}</p>
        <div role="group" aria-label="Level" className="mt-3 flex flex-wrap items-center gap-2">
          <div className="segmented">
            <button type="button" aria-pressed={kind === "user"} className="segment" onClick={() => onLevel({})}>
              <User aria-hidden="true" className="size-3.5" />
              User
            </button>
            <button
              type="button"
              aria-pressed={kind === "repo"}
              className="segment disabled:opacity-55"
              disabled={repos.length === 0}
              title={repos.length === 0 ? "No repository seen yet: sameboard learns one when a task runs in it" : undefined}
              onClick={() => kind !== "repo" && repos[0] !== undefined && onLevel({ repo: repos[0] })}
            >
              <GitBranch aria-hidden="true" className="size-3.5" />
              Repository
            </button>
            <button
              type="button"
              aria-pressed={kind === "project"}
              className="segment"
              onClick={() => kind !== "project" && projects[0] !== undefined && onLevel({ project: projects[0] })}
            >
              <FolderGit2 aria-hidden="true" className="size-3.5" />
              Project
            </button>
          </div>
          {kind === "repo" && (
            <select aria-label="Repository" className="filter min-w-0 max-w-full" value={level.repo} onChange={(e) => onLevel({ repo: e.target.value })}>
              {repos.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )}
          {kind === "project" && (
            <select aria-label="Project" className="filter min-w-0 max-w-full" value={level.project} onChange={(e) => onLevel({ project: e.target.value })}>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </div>
        </div>
      </div>
      {/* What the keyboard brings into view clears the pinned bar above it. */}
      <div className="max-w-[76rem] [&_button]:scroll-mt-(--settings-bar) [&_input]:scroll-mt-(--settings-bar)">
      {/* The level's name, for screen readers and the tests' handle: the segments and the line say it on screen. */}
      <h2 className="sr-only">{levelTitle(level)}</h2>
      {settings.data !== undefined ? (
        <Groups level={level} rows={settings.data} />
      ) : settings.error !== null ? (
        <p role="alert" className="rounded-(--radius-card) border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger-ink">
          Could not read the settings: {settings.error.message}
        </p>
      ) : (
        <p className="text-sm text-ink-muted">Loading…</p>
      )}
      </div>
    </div>
  );
}
