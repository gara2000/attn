import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import type { SettingOrigin } from "../../src/core/index.js";
import { BUTTON, PLAIN } from "./MessageBox.js";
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

const PRIMARY = `${BUTTON} btn-primary`;
const DANGER = `${BUTTON} btn-danger-fill`;
const INPUT = "rounded border border-slate-300 bg-white px-2 py-1 font-mono text-sm";
const SMALL = "rounded border border-slate-300 bg-white px-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";

/** The level the address names: `?repo=owner/repo`, else `?project=name`, else the user's. */
function levelOf(params: URLSearchParams): SettingLevel {
  const repo = params.get("repo");
  if (repo !== null && repo !== "") return { repo };
  const project = params.get("project");
  if (project !== null && project !== "") return { project };
  return {};
}

/** Where a value comes from, said against the level shown: `set here`, `from User`, `from Project demo`, `set by ATTN_MODEL for this daemon`, `default`. */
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

/** The value as the field starts with it, typed as `attn config set` takes it. */
function typedValue(row: SettingRow): string {
  const { value } = row;
  if (Array.isArray(value) && (row.kind === "multichoice" || row.kind === "levels")) return value.join(",");
  if (value === null || Array.isArray(value)) return row.kind === "choice" ? (row.choices?.[0] ?? "") : "";
  if (typeof value === "boolean") return value ? "on" : "off";
  return String(value);
}

/** The field of an option's kind; a kind the screen does not know is a line of text. */
function Field({ row, value, onChange, disabled }: { row: SettingRow; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const label = row.kind === "list" ? `Entry to add to ${row.key}` : `New value of ${row.key}`;
  switch (row.kind) {
    case "levels": {
      // One field per level, the value typed as `attn config set` takes it: the numbers comma-separated.
      const parts = row.parts ?? [];
      const numbers = value.split(",");
      const change = (i: number, n: string) => onChange(parts.map((_, j) => (j === i ? n : (numbers[j] ?? ""))).join(","));
      return (
        <span className="flex flex-wrap items-center gap-3">
          {parts.map((part, i) => (
            <label key={part} className="flex items-center gap-1.5 text-sm">
              <span className="capitalize">{part}</span>
              <input
                type="number"
                aria-label={`${row.key} level ${i + 1}, ${part}`}
                className={`${INPUT} w-20`}
                min={row.range?.min}
                max={row.range?.max}
                step={1}
                value={numbers[i] ?? ""}
                disabled={disabled}
                autoFocus={i === 0}
                onChange={(e) => change(i, e.target.value)}
              />
            </label>
          ))}
        </span>
      );
    }
    case "number":
      return (
        <input
          type="number"
          aria-label={label}
          className={`${INPUT} w-28`}
          min={row.range?.min}
          max={row.range?.max}
          step={1}
          value={value}
          disabled={disabled}
          autoFocus
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "onoff":
      return (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            role="switch"
            aria-label={label}
            checked={value === "on"}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? "on" : "off")}
          />
          {value === "on" ? "on" : "off"}
        </label>
      );
    case "choice":
      return (
        <select aria-label={label} className={INPUT} value={value} disabled={disabled} autoFocus onChange={(e) => onChange(e.target.value)}>
          {(row.choices ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      );
    default:
      return <input aria-label={label} className={INPUT} value={value} disabled={disabled} autoFocus onChange={(e) => onChange(e.target.value)} />;
  }
}

const PERMISSION_WORDS: Record<PermissionState, string> = {
  allowed: "Allowed: an open tab of this page shows attn's notifications, and a click on one opens its task.",
  blocked: "Blocked: allow notifications for this page in the browser's site settings to have them shown here.",
  "not asked": "Not asked yet.",
  "not supported": "This browser cannot show notifications.",
};

/** The browser's state for this page's notifications and, when not asked yet, the button that asks it. */
function BrowserPermission() {
  const [state, setState] = useState<PermissionState>(permissionState);
  const [asking, setAsking] = useState(false);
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
  return (
    <div data-testid="notify-browser" className="mt-2 flex flex-wrap items-baseline gap-3">
      <span className="text-sm">
        In this browser: <span data-field="permission">{state}</span>. {PERMISSION_WORDS[state]}
      </span>
      {state === "not asked" ? (
        <button type="button" className={PRIMARY} disabled={asking} onClick={() => void ask()}>
          Allow notifications in this browser
        </button>
      ) : null}
    </div>
  );
}

/** Whether a tab of this browser is connected to the daemon to show its notifications, and when not, why. */
export function listeningWords(l: Listening): { ok: boolean; text: string } {
  switch (l.state) {
    case "listening":
      return { ok: true, text: "Listening: this tab is connected to attn and shows its notifications." };
    case "other tab":
      return { ok: true, text: "Listening: another tab of this page in this browser is connected to attn and shows its notifications." };
    case "not allowed":
      return { ok: false, text: "Not listening: notifications are not allowed for this page in this browser." };
    case "not supported":
      return { ok: false, text: "Not listening: this browser cannot show notifications." };
    case "no key":
      return { ok: false, text: "Not listening: this tab has no page key. Open the address `attn status` prints, which carries it." };
    case "failing":
      return {
        ok: false,
        text: `Not listening: the request to attn fails (${l.status !== undefined ? `status ${l.status}` : l.reason}); it is tried again every few seconds.`,
      };
    case "starting":
      return { ok: false, text: "Not listening yet: connecting to attn…" };
  }
}

function BrowserListening() {
  const words = listeningWords(useListening());
  return (
    <div data-testid="notify-listening" className={`mt-1 text-sm ${words.ok ? "text-green-700" : "text-red-700"}`}>
      {words.text}
    </div>
  );
}

/** The button of the Notifications group: sends a test notification now and shows what happened beside it. */
function TestNotification() {
  const test = useMutation({ mutationFn: sendTestNotification });
  return (
    <div data-testid="notify-test" className="mt-2 flex flex-wrap items-baseline gap-3">
      <button type="button" className={PRIMARY} disabled={test.isPending} onClick={() => test.mutate()}>
        Send a test notification
      </button>
      {test.isPending ? <span className="text-sm text-slate-500">Sending…</span> : null}
      {test.data !== undefined ? (
        <span role="status" className={`text-sm ${test.data.sent ? "text-green-700" : "text-red-700"}`}>
          {test.data.message}
        </span>
      ) : null}
      {test.error !== null ? (
        <span role="alert" className="text-sm text-red-700">
          {test.error.message}
        </span>
      ) : null}
    </div>
  );
}

type Change = { action: "set"; value: string; confirmed?: boolean } | { action: "reset"; entry?: string };

/**
 * One option at the level shown: its value and where it comes from, with Change (the field of
 * its kind, opened in place) and Reset (when a value is set at this level). A list shows each
 * entry with where it comes from, Remove on those set here, and Add… for one more. A row whose
 * value a variable or the command's option of this daemon sets is read only. A value with a
 * warning (the option's `confirm`) is sent only once the warning was shown and confirmed.
 * A refusal is shown as said, and what was typed stays.
 */
function SettingRowView({ row, level }: { row: SettingRow; level: SettingLevel }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState("");
  const [confirming, setConfirming] = useState(false);
  const change = useMutation({
    mutationFn: (c: Change) => (c.action === "set" ? setSetting(row.key, c.value, level, c.confirmed) : resetSetting(row.key, level, c.entry)),
    onSuccess: () => {
      setEditing(false);
      setConfirming(false);
      return queryClient.invalidateQueries();
    },
  });
  const busy = change.isPending;
  const open = () => {
    change.reset();
    setTyped(row.kind === "list" ? "" : typedValue(row));
    setConfirming(false);
    setEditing(true);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    change.reset();
    if (row.confirm !== null && typed.trim() === row.confirm.value) setConfirming(true);
    else change.mutate({ action: "set", value: typed });
  };
  const list = row.entries;
  const here = (from: SettingOrigin) => originWords(from, level) === "set here";

  return (
    <li data-setting={row.key} className="flex flex-col gap-1 px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="w-56 font-mono text-sm font-medium">{row.key}</span>
        {list === null || list.length === 0 ? (
          <>
            <span data-field="value" className="font-mono text-sm">
              {row.shown}
            </span>
            <span data-field="origin" className="text-xs text-slate-500">
              {originWords(row.from, level)}
            </span>
          </>
        ) : (
          <ul aria-label={`Entries of ${row.key}`} className="flex flex-col gap-0.5">
            {list.map((e) => (
              <li key={e.entry} data-entry={e.entry} className="flex items-baseline gap-2">
                <span className="font-mono text-sm">{e.entry}</span>
                <span data-field="origin" className="text-xs text-slate-500">
                  {originWords(e.from, level)}
                </span>
                {here(e.from) && (
                  <button type="button" className={SMALL} disabled={busy} aria-label={`Remove ${e.entry}`} onClick={() => change.mutate({ action: "reset", entry: e.entry })}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <span className="flex-1" />
        {row.readOnly ? (
          <span data-field="read-only" className="text-xs text-slate-500">
            read only: {originWords(row.from, level)}; restart the daemon without it to change it here
          </span>
        ) : (
          !editing && (
            <span className="flex gap-2">
              <button type="button" className={PLAIN} disabled={busy} onClick={open}>
                {row.kind === "list" ? "Add…" : "Change"}
              </button>
              {row.stored && (
                <button type="button" className={PLAIN} disabled={busy} onClick={() => change.mutate({ action: "reset" })}>
                  Reset
                </button>
              )}
            </span>
          )
        )}
      </div>
      <p className="text-xs text-slate-500">{row.about}</p>
      {editing && !confirming && (
        <form aria-label={`Change ${row.key}`} noValidate className="flex flex-wrap items-center gap-2" onSubmit={submit}>
          <Field row={row} value={typed} onChange={setTyped} disabled={busy} />
          {row.range !== null && (
            <span className="text-xs text-slate-500">
              {row.range.min} to {row.range.max}
            </span>
          )}
          <button type="submit" className={PRIMARY} disabled={busy}>
            {row.kind === "list" ? "Add" : "Save"}
          </button>
          <button type="button" className={PLAIN} disabled={busy} onClick={() => setEditing(false)}>
            Cancel
          </button>
        </form>
      )}
      {editing && confirming && row.confirm !== null && (
        <div role="group" aria-label={`Confirm ${row.key} ${row.confirm.value}`} className="flex flex-col gap-2 rounded border border-red-300 bg-red-50 p-2">
          <p data-field="warning" className="text-sm">
            {row.confirm.warning}
          </p>
          <span className="flex gap-2">
            <button type="button" className={DANGER} disabled={busy} onClick={() => change.mutate({ action: "set", value: typed, confirmed: true })}>
              Yes, set {row.key} to {row.confirm.value}
            </button>
            <button type="button" className={PLAIN} disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </span>
        </div>
      )}
      {change.error !== null && (
        <p role="alert" className="text-sm text-red-700">
          {change.error.message}
        </p>
      )}
    </li>
  );
}

/** The level picker: the user, a repository attn has seen, a project; the choice goes in the address. */
function LevelPicker({ level, onLevel }: { level: SettingLevel; onLevel: (l: SettingLevel) => void }) {
  const repositories = useQuery(repositoriesQuery).data ?? [];
  const projects = useQuery(projectsQuery).data ?? [];
  const repoNames = level.repo !== undefined && !repositories.includes(level.repo) ? [level.repo, ...repositories] : repositories;
  const projectNames = projects.map((p) => p.name);
  if (level.project !== undefined && !projectNames.includes(level.project)) projectNames.unshift(level.project);
  const user = level.repo === undefined && level.project === undefined;
  return (
    <div role="group" aria-label="Level" className="mb-6 flex flex-wrap items-center gap-3">
      <button type="button" aria-pressed={user} className={user ? PRIMARY : PLAIN} onClick={() => onLevel({})}>
        User
      </button>
      <label className="flex items-center gap-2 text-sm">
        Repository
        <select
          aria-label="Repository"
          className={`${INPUT} ${level.repo !== undefined ? "border-sky-700" : ""}`}
          value={level.repo ?? ""}
          onChange={(e) => onLevel(e.target.value === "" ? {} : { repo: e.target.value })}
        >
          <option value="">—</option>
          {repoNames.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        Project
        <select
          aria-label="Project"
          className={`${INPUT} ${level.project !== undefined ? "border-sky-700" : ""}`}
          value={level.project ?? ""}
          onChange={(e) => onLevel(e.target.value === "" ? {} : { project: e.target.value })}
        >
          <option value="">—</option>
          {projectNames.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/**
 * The Settings screen, at `/settings`: the level picked at the top and kept in the address
 * (`?repo=owner/repo`, `?project=name`, else the user's), then every option that can be set
 * there, in its group, as the daemon lists them: an option added to the core shows with no
 * change here. Kept current by the event stream, so a `config set` in a terminal shows.
 */
export function SettingsView() {
  const [params, setParams] = useSearchParams();
  const level = levelOf(params);
  const settings = useQuery(levelSettingsQuery(level));
  const onLevel = (next: SettingLevel) =>
    setParams(() => {
      const to = new URLSearchParams();
      if (next.repo !== undefined) to.set("repo", next.repo);
      if (next.project !== undefined) to.set("project", next.project);
      return to;
    });
  const title = level.repo !== undefined ? `Repository ${level.repo}` : level.project !== undefined ? `Project ${level.project}` : "User";
  const groups: { name: string; rows: SettingRow[] }[] = [];
  for (const row of settings.data ?? []) {
    const group = groups.find((g) => g.name === row.group);
    if (group === undefined) groups.push({ name: row.group, rows: [row] });
    else group.rows.push(row);
  }
  return (
    <section>
      <h1 className="mb-4 text-xl font-semibold">Settings</h1>
      <LevelPicker level={level} onLevel={onLevel} />
      <h2 className="mb-3 text-lg font-medium">{title}</h2>
      {settings.data !== undefined ? (
        groups.map((g) => (
          <section key={g.name} aria-label={g.name} className="mb-6 max-w-5xl">
            <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-600">{g.name}</h3>
            <ul className="flex flex-col divide-y divide-slate-200 rounded border border-slate-200">
              {g.rows.map((row) => (
                // Keyed by level too: what was typed at one level does not linger at another.
                <SettingRowView key={`${title}:${row.key}`} row={row} level={level} />
              ))}
            </ul>
            {g.name === "Notifications" && level.repo === undefined && level.project === undefined ? (
              <>
                <BrowserPermission />
                <BrowserListening />
                <TestNotification />
              </>
            ) : null}
          </section>
        ))
      ) : settings.error !== null ? (
        <p role="alert" className="text-red-600">
          Could not read the settings: {settings.error.message}
        </p>
      ) : (
        <p className="text-slate-500">Loading…</p>
      )}
    </section>
  );
}
