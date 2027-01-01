#!/usr/bin/env node
// `npm run demo [-- [--scenario first|lead] <directory>]`: the walk-throughs shown in the README (ADR 0019, decisions 7 and 14),
// recorded on the real page. Each plays one scenario in a throwaway home with the fake agent and the fake `gh`, and leaves the
// recording in the directory (default `docs/`): an animated WebP the README shows (`demo.webp`, `demo-lead.webp`), and the
// Playwright video it is made from (`demo.webm`, `demo-lead.webm`, ignored by git). Build first (`npm run build`),
// `npx playwright install chromium` once, and the converter once: `brew install ffmpeg webp` (ffmpeg takes the frames, img2webp
// makes the WebP; an ffmpeg with a WebP encoder, such as `ffmpeg-full`, does both). Recorded again by hand before a release.
// Never part of `npm test` or `npm run verify`.
// The first scenario (`first`, the default; task 399), the proofs in order:
//   1. you create a task of your own and an agent's task that waits for it;
//   2. you close yours and the agent starts;
//   3. it writes its plan in a doc and asks a decision with options; you read the plan and pick one;
//   4. its pull request fails CI and it goes back to the agent by itself;
//   5. you approve, the queue waits for CI and merges; the task closes.
// The lead's (`lead`, proof 3 of ADR 0019; task 448):
//   1. you create a lead; it asks you to confirm the outcome and the boundaries;
//   2. it asks the critical decisions in a round; you accept its recommendations;
//   3. it cuts the slices, writes their contracts, rehearses their questions and asks the plan decision left open; you pick;
//   4. it reads back its Brief (kind plan); you read it and approve; it creates the slices (`create_task`) and releases the first;
//   5. a slice asks, and the lead answers it (`answer_task`): the ask never reaches you;
//   6. another slice hands back its pull request, the lead passes it on to you (`pass_to_developer`), you approve it, the queue
//      merges it, and the board counts the lead's slices done;
//   7. `sameboard stats --lead` shows its scoping, your picks and the asks it answered or passed on to you.
// The daemon runs in this process (`startDaemon` from dist/), its pull request check every second instead of every minute,
// so the scenario does not wait a minute for GitHub's answer; nothing of the daemon or the page is changed. Every wait is on
// the page or on the daemon; the only holds are a caption's reading time, after the page shows what the caption says.
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const { positionals, values } = parseArgs({ allowPositionals: true, options: { scenario: { type: "string", default: "first" } } });
const SCENARIO = values.scenario;
if (SCENARIO !== "first" && SCENARIO !== "lead") {
  console.error(`No scenario "${SCENARIO}": --scenario first (the default) or --scenario lead.`);
  process.exit(1);
}
// The recording's name in the directory: demo.webp, demo-lead.webp.
const NAME = SCENARIO === "first" ? "demo" : "demo-lead";
const OUT = resolve(positionals[0] ?? join(ROOT, "docs"));
const KEY = "demo-page-key-0123456789abcdefghijklmnopqrstuvw";
const SIZE = { width: 1280, height: 800 };
// The picture: this wide, this many frames a second (the WebP's size, about a minute, stays fit for git).
const PICTURE_WIDTH = 960;
const FPS = 10;
const PR = SCENARIO === "first" ? "https://github.com/acme/widgets/pull/42" : "https://github.com/acme/widgets/pull/52";
const HEAD_RED = "3f9c2e1" + "0".repeat(33);
const HEAD_FIXED = "c5e7a90" + "0".repeat(33);
const PLAN = [
  "# Plan: export the board as CSV",
  "",
  "## Acceptance criteria",
  "",
  "- `sameboard export` prints every open task as one CSV line: id, title, type, state, priority.",
  "- `--closed` adds the closed tasks.",
  "- A field holding a comma or a quote is quoted, as RFC 4180 says.",
  "",
  "## How",
  "",
  "1. A function `exportRows` in the core, reading `listTasks`.",
  "2. The command in `src/cli.ts`, writing where the decision below says.",
  "3. Tests: an empty board, a board with each state, a title with a comma.",
].join("\n");
const DECISIONS = [
  {
    title: "Where the export is written",
    options: [
      { label: "A file beside the store", detail: "No new setting; the path is printed." },
      { label: "Standard output", detail: "Piped by the user wherever they like." },
    ],
    recommended: 1,
  },
];

// The first scenario's agent, three runs: its plan in a doc and a decision; its pull request and its hand-back; sent back by the
// failed check, a fix and its hand-back.
const FIRST_RUNS = [
  { sleepMs: 2500, calls: [{ name: "doc_write", arguments: { title: "Plan", body: PLAN } }], ask: "My plan is in the doc Plan. One choice before I build it:", decisions: DECISIONS },
  { sleepMs: 3000, pullRequests: [PR], ask: "The export is in acme/widgets#42. Please check it.", askKind: "handback" },
  { sleepMs: 3500, ask: "The failing test is fixed in acme/widgets#42. Please check it again.", askKind: "handback" },
];

// The lead's scenario: task 1 is the lead, 2 to 4 its slices. Two agents at most, and a claim takes an answer before a task
// never started, so each run below is a known task's (as in e2e/lead.spec.ts).
const LEAD = 1;
const ROWS = 2;
const QUOTING = 3;
const COMMAND = 4;
const HEAD_SLICE = "8d41b07" + "0".repeat(33);
const RECOMMENDATION = "Approve: it quotes as the Brief decided, its tests cover a comma, a quote and a line break, and its checks pass.";
const slice = (title, description, extra = {}) => ({ name: "create_task", arguments: { title, description, type: "builder", ...extra } });
// The lead's Brief, as it stands at its read-back (steps 3 to 11 of its routine, shortened).
const BRIEF = [
  "# Brief: export the board as CSV",
  "",
  "## Outcome",
  "",
  "You can take the board into a spreadsheet. Reached when: you have run `sameboard export > board.csv` and opened it, one row per task.",
  "",
  "## Boundaries",
  "",
  "- In: the open tasks, `--closed` for the others.",
  "- Out: importing, any other format.",
  "- Must not change: the output of `task list`.",
  "",
  "## Decisions",
  "",
  "1. Written to standard output: piped wherever you like, no new setting.",
  "2. Columns: id, title, type, state, priority.",
  "3. The quoting written in the repository, no new dependency.",
  "",
  "## Slices",
  "",
  "1. Write the board's rows as CSV (builder).",
  "2. Quote the fields as RFC 4180 says (builder).",
  "3. The sameboard export command (builder), after 1 and 2.",
  "",
  "## Delegation",
  "",
  "- Answered without you: what this Brief settles, citing its line; a detail inside one slice, cheap to undo.",
  "- Always passed to you: a hand-back whose criteria the reading finds met; anything that changes a criterion, the scope or a decision.",
  "- Never: approving a pull request, closing a slice, widening the scope.",
].join("\n");
const SCOPING_DECISIONS = [
  {
    title: "Where the export is written",
    options: [
      { label: "Standard output", detail: "Piped wherever you like; no new setting." },
      { label: "A file beside the store", detail: "A path to choose and print; one more setting." },
    ],
    recommended: 1,
  },
  {
    title: "Which columns",
    options: [
      { label: "Id, title, type, state, priority", detail: "What the board shows." },
      { label: "Every field of the task", detail: "Wider, and it changes with the store." },
    ],
    recommended: 1,
  },
];
const PLAN_DECISIONS = [
  {
    title: "Quote the fields: how",
    options: [
      { label: "Written in the repository", detail: "Twenty lines, tested; no dependency." },
      { label: "Add csv-stringify", detail: "A new dependency for one function." },
    ],
    recommended: 1,
  },
];
const LEAD_RUNS = [
  // 1. The lead, scoping: the outcome and the boundaries, asked once for both.
  {
    sleepMs: 1500,
    calls: [{ name: "doc_write", arguments: { title: "Brief", body: BRIEF.split("\n## Decisions")[0] } }],
    ask: "Outcome: you can take the board into a spreadsheet. Reached when: you have run `sameboard export > board.csv` and opened it, one row per task.\n\nIn: the open tasks, `--closed` for the others. Out: importing, any other format. Must not change: the output of `task list`.\n\nAre the outcome and the boundaries right?",
  },
  // 2. The lead, resumed: the critical decisions, in one round.
  { sleepMs: 1500, ask: "Two decisions shape the rest of the feature:", decisions: SCOPING_DECISIONS },
  // 3. The lead, resumed: slices, contracts and the rehearsal written; what the Brief cannot answer, asked in one ask.
  {
    sleepMs: 1500,
    calls: [{ name: "doc_write", arguments: { title: "Brief", body: BRIEF } }],
    ask: "Three slices: the rows, the quoting, then the command. Rehearsing their questions left one plan decision open, for the quoting:",
    decisions: PLAN_DECISIONS,
  },
  // 4. The lead, resumed: the read-back.
  {
    sleepMs: 1200,
    ask: "The Brief is ready: the outcome, three slices (the rows, the quoting, the command) and the standard delegation. Please approve it, or correct it.",
    askKind: "plan",
  },
  // 5. The lead, approved: three slices, the first released; it waits.
  {
    calls: [
      slice("Write the board's rows as CSV", "Each open task as one row: id, title, type, state, priority."),
      slice("Quote the fields as RFC 4180 says", "A field holding a comma, a quote or a line break is quoted."),
      slice("The sameboard export command", "Prints the rows; --closed adds the closed tasks.", { depends_on: [ROWS, QUOTING] }),
      { name: "ready_task", arguments: { task: ROWS } },
    ],
    ask: "Waiting for #2.",
    askKind: "waiting",
  },
  // 6. The rows: a question, with its lead.
  { ask: "Should the header row hold the field names, or should there be no header?" },
  // 7. The lead, woken: once the script lets it go on, it answers from its Brief, releases the quoting and waits, holding
  // its place a few seconds so that the rows' resume is claimed alone.
  {
    awaitLine: true,
    sleepMs: 3000,
    calls: [
      { name: "answer_task", arguments: { task: ROWS, text: "The field names: Brief, Decisions, line 2 names the columns, and spreadsheets read them as titles." } },
      { name: "ready_task", arguments: { task: QUOTING } },
    ],
    ask: "Waiting for #2 and #3.",
    askKind: "waiting",
  },
  // 8. The rows, resumed with the lead's answer: at work until the end.
  { sleepMs: 600_000 },
  // 9. The quoting: its pull request, then its hand-back, with its lead.
  { sleepMs: 1500, pullRequests: [PR], ask: "The quoting is in acme/widgets#52. Please check it.", askKind: "handback" },
  // 10. The lead, woken: it passes the hand-back on to you, then waits.
  {
    calls: [{ name: "pass_to_developer", arguments: { task: QUOTING, recommendation: RECOMMENDATION } }],
    ask: "Waiting for #2 and #3.",
    askKind: "waiting",
  },
];

if (!existsSync(join(ROOT, "dist", "web", "index.html"))) {
  console.error("Run npm run build first.");
  process.exit(1);
}
const has = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8" });
const ffmpegEncoders = has("ffmpeg", ["-hide_banner", "-encoders"]);
if (ffmpegEncoders.error !== undefined) {
  console.error("The demo needs ffmpeg to make the picture: brew install ffmpeg webp");
  process.exit(1);
}
const FFMPEG_WEBP = /libwebp_anim/.test(ffmpegEncoders.stdout);
if (!FFMPEG_WEBP && has("img2webp", ["-version"]).error !== undefined) {
  console.error("This ffmpeg has no WebP encoder, and img2webp is missing: brew install webp");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, timeout = 30_000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Gave up waiting for ${what}.`);
    await sleep(100);
  }
}

// The home, and everything the daemon reads from the environment, set before the daemon's modules load.
const home = realpathSync(mkdtempSync(join(tmpdir(), "sameboard-demo-")));
const repo = join(home, "widgets");
mkdirSync(repo);
const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
git("init", "-q", "-b", "main");
git("-c", "user.name=Sameboard", "-c", "user.email=sameboard@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
writeFileSync(join(home, "page.key"), KEY + "\n", { mode: 0o600 });
const ghStates = join(home, "gh.json");
const github = (head, checks) =>
  writeFileSync(ghStates, JSON.stringify({ [PR]: { state: "OPEN", headRefOid: head, baseRefName: "main", statusCheckRollup: checks, mergeable: "MERGEABLE" } }));
const FAILED = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const RUNNING = [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }];
const PASSED = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
if (SCENARIO === "first") github(HEAD_RED, FAILED);
else github(HEAD_SLICE, PASSED);
const { SETTING_VARIABLES } = await import("../dist/core/settings.js");
for (const name of SETTING_VARIABLES) delete process.env[name];
Object.assign(process.env, {
  SAMEBOARD_HOME: home,
  SAMEBOARD_DAEMONS_DIR: join(home, "daemons"),
  SAMEBOARD_PORT: "0",
  SAMEBOARD_CLAUDE_BIN: join(ROOT, "test", "fixtures", "fake-agent.mjs"),
  SAMEBOARD_GH_BIN: join(ROOT, "test", "fixtures", "fake-gh.mjs"),
  SAMEBOARD_TELEGRAM_API: "http://127.0.0.1:0",
  SAMEBOARD_NOTIFY: "off",
  SAMEBOARD_KEEP_AWAKE: "off",
  FAKE_GH_STATES: ghStates,
  FAKE_AGENT_RECORD: join(home, "agent.jsonl"),
  FAKE_AGENT_RUNS: JSON.stringify(SCENARIO === "first" ? FIRST_RUNS : LEAD_RUNS),
});
const FAKE_RECORD = process.env.FAKE_AGENT_RECORD;
/** Runs the CLI of this checkout on the demo's home, as the developer would in a terminal, and returns what it printed. */
const cli = (...args) => {
  const r = spawnSync(process.execPath, [join(ROOT, "dist", "cli.js"), ...args], { encoding: "utf8", env: process.env });
  if (r.status !== 0) throw new Error(`sameboard ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const tell = (task, text) => cli("task", "tell", String(task), text);
/** The part of `stats --lead` the scenario ends on: its first line, then from its scoping to the asks with the lead and with you. */
const statsExcerpt = (out) => {
  const lines = out.split("\n");
  const from = lines.findIndex((l) => l.startsWith("Scoping"));
  const to = lines.findIndex((l) => l.startsWith("Rounds per slice"));
  if (from < 0 || to < 0) throw new Error(`Unexpected stats --lead output:\n${out}`);
  return [`$ sameboard stats --lead ${LEAD}`, lines[0], "", ...lines.slice(from, to)].join("\n").trimEnd();
};
const { startDaemon } = await import("../dist/daemon/index.js");
const { PAGE_KEY_HEADER } = await import("../dist/daemon/control.js");

const said = [];
let daemon;
let browser;
let cleaned;
const cleanup = () =>
  (cleaned ??= (async () => {
    await browser?.close().catch(() => {});
    await daemon?.stop().catch(() => {});
    rmSync(home, { recursive: true, force: true });
  })());
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => cleanup().finally(() => process.exit(130)));

/**
 * Runs in the page, from its first script: the caption bar and a pointer that follows the mouse, drawn over the page by the recording only.
 * Styled through the CSSOM: the page's Content-Security-Policy (`style-src 'self'`) refuses a `<style>` or a `style` attribute.
 */
function overlay() {
  const show = (caption) => {
    const html = window.__demoCaption ?? "";
    caption.innerHTML = html;
    caption.style.opacity = html === "" ? "0" : "1";
    for (const b of caption.querySelectorAll("b")) Object.assign(b.style, { color: "#a5b4fc", fontWeight: "700", whiteSpace: "nowrap" });
  };
  window.__demoShow = () => {
    const caption = document.getElementById("demo-caption");
    if (caption) show(caption);
    const terminal = document.getElementById("demo-terminal");
    if (terminal) showTerminal(terminal);
  };
  // A terminal's output over the page (the lead's scenario ends on `sameboard stats --lead`), or nothing.
  const showTerminal = (terminal) => {
    const text = window.__demoTerminal ?? "";
    terminal.textContent = text;
    terminal.style.display = text === "" ? "none" : "block";
  };
  const install = () => {
    if (document.getElementById("demo-caption")) return;
    const caption = document.createElement("div");
    caption.id = "demo-caption";
    caption.popover = "manual";
    Object.assign(caption.style, {
      inset: "auto", margin: "0", border: "0", overflow: "visible",
      position: "fixed", left: "50%", bottom: "28px", transform: "translateX(-50%)", zIndex: "2147483647", pointerEvents: "none",
      maxWidth: "940px", padding: "14px 22px", borderRadius: "12px", background: "rgba(17, 24, 39, 0.92)", color: "#fff",
      font: '500 20px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif', boxShadow: "0 10px 30px rgba(0,0,0,.25)",
      display: "flex", gap: "14px", alignItems: "baseline", transition: "opacity .25s",
    });
    const pointer = document.createElement("div");
    pointer.id = "demo-pointer";
    pointer.popover = "manual";
    Object.assign(pointer.style, { inset: "auto", margin: "0", border: "0", padding: "0", background: "transparent", overflow: "visible", position: "fixed", left: "0", top: "0", zIndex: "2147483647", pointerEvents: "none", width: "22px", height: "22px" });
    pointer.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 13.8 L10.6 20.5 L13.4 19.2 L10.4 12.6 L16.5 12.4 Z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    const at = window.__demoPointer ?? { x: -100, y: -100 };
    pointer.style.transform = `translate(${at.x}px, ${at.y}px)`;
    const terminal = document.createElement("pre");
    terminal.id = "demo-terminal";
    terminal.popover = "manual";
    Object.assign(terminal.style, {
      inset: "auto", margin: "0", border: "0", overflow: "hidden",
      position: "fixed", left: "50%", top: "24px", transform: "translateX(-50%)", zIndex: "2147483646", pointerEvents: "none",
      width: "880px", padding: "20px 24px", borderRadius: "12px", background: "#0b1020", color: "#e5e7eb",
      font: '13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace', whiteSpace: "pre", boxShadow: "0 16px 40px rgba(0,0,0,.35)",
    });
    document.body.append(terminal, caption, pointer);
    show(caption);
    showTerminal(terminal);
    // In the top layer, above the page's own modal dialogs (the New task form, the doc viewer): shown again after each one opens.
    const raise = () => {
      for (const el of [terminal, caption, pointer]) {
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
      }
    };
    raise();
    new MutationObserver((changes) => {
      if (changes.some((c) => c.target instanceof HTMLDialogElement && c.target.open)) raise();
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  };
  addEventListener("mousemove", (e) => {
    window.__demoPointer = { x: e.clientX, y: e.clientY };
    const p = document.getElementById("demo-pointer");
    if (p) p.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
  }, true);
  const press = (scale) => () => {
    const svg = document.querySelector("#demo-pointer svg");
    if (svg) svg.style.transform = `scale(${scale})`;
  };
  addEventListener("mousedown", press(0.8), true);
  addEventListener("mouseup", press(1), true);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", install);
  else install();
}

try {
  const started = await startDaemon({ pollMs: 500, pullRequestCheckMs: 1000, ...(SCENARIO === "lead" ? { maxAgents: 2 } : {}), print: (line) => said.push(line), version: "sameboard demo" });
  if (!("daemon" in started)) throw new Error(`A daemon already runs in ${home}.`);
  daemon = started.daemon;
  const base = new URL(daemon.pageUrl).origin;
  const api = async (path) => (await fetch(base + path, { headers: { [PAGE_KEY_HEADER]: KEY } })).json();
  const state = async (id) => (await api(`/api/tasks/${id}`)).state;

  const videos = join(home, "video");
  // The browser is closed by `cleanup`, not by Playwright on a signal: Playwright would end the process before the daemon stops.
  browser = await chromium.launch({ slowMo: 60, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const context = await browser.newContext({
    viewport: SIZE,
    colorScheme: "light",
    extraHTTPHeaders: { [PAGE_KEY_HEADER]: KEY },
    recordVideo: { dir: videos, size: SIZE },
  });
  await context.addInitScript(overlay);
  const page = await context.newPage();
  // The pointer is where the last caption left it, across navigations.
  let pointer = { x: SIZE.width / 2, y: SIZE.height / 2 };
  // The caption on the screen, put back after each navigation.
  let shown = "";

  /** Shows a caption, and holds it for as long as it takes to read once the page shows what it says. */
  const caption = async (step, text) => {
    const html = step === null ? text : `<b>${step}</b><span>${text}</span>`;
    shown = html;
    await page.evaluate((h) => {
      window.__demoCaption = h;
      window.__demoShow();
    }, html);
  };
  const hold = (text, extra = 0) => sleep(900 + text.length * 38 + extra);
  /** Moves the pointer to the element in visible steps. */
  const point = async (locator, steps = 18) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.move(to.x, to.y, { steps });
    pointer = to;
  };
  /** Moves the pointer to the element, then clicks it: `steps` sets the pointer's pace, `before` how long it rests on the element first. */
  const click = async (locator, { steps = 18, before = 150 } = {}) => {
    await point(locator, steps);
    await sleep(before);
    await locator.click();
  };
  const type = async (locator, text) => {
    await click(locator);
    await locator.pressSequentially(text, { delay: 18 });
  };
  const goto = async (path) => {
    await page.goto(base + path);
    await page.evaluate((h) => {
      window.__demoCaption = h;
      window.__demoShow();
    }, shown);
    await page.mouse.move(pointer.x, pointer.y);
  };
  const createTask = async ({ title, description, type: kind, dependsOn }) => {
    await click(page.getByRole("button", { name: "New task" }));
    const form = page.getByRole("form", { name: "New task" });
    await type(form.getByLabel("Title (optional)"), title);
    await type(form.getByLabel(/^Description/), description);
    await click(form.getByLabel("Type"));
    await form.getByLabel("Type").selectOption(kind);
    await form.getByLabel("Directory").fill(repo);
    if (dependsOn !== undefined) {
      await type(form.getByLabel(/^Depends on/), String(dependsOn));
      await page.keyboard.press("Escape").catch(() => {});
      if (!(await form.isVisible())) throw new Error("Escape closed the New task form.");
    }
    await click(form.getByRole("button", { name: "Create task" }));
    await form.waitFor({ state: "detached" });
    let id;
    await until(`the task "${title}"`, async () => {
      id = (await api("/api/tasks")).find((t) => t.title === title)?.id;
      return id !== undefined;
    });
    return id;
  };

  /** Waits for a card on the board: `selector` inside its lane, `text` in it when given. */
  const card = async (selector, text) => {
    const found = page.locator(selector).first();
    if (text === undefined) await found.waitFor({ timeout: 60_000 });
    else await until(`"${text}" on the board`, async () => ((await found.textContent().catch(() => null)) ?? "").includes(text), 60_000);
    return found;
  };
  const prompted = (run) =>
    existsSync(FAKE_RECORD) && readFileSync(FAKE_RECORD, "utf8").split("\n").some((l) => l.includes('"event":"prompt"') && l.includes(`"run":${run},`));

  async function playLead() {
    // 0. The empty board.
    await goto("/");
    await page.getByRole("button", { name: "New task" }).waitFor();
    const opening = "A lead: one agent scopes a feature with you, cuts it into slices, and answers their asks before you do.";
    await caption(null, opening);
    await hold(opening);

    // 1. Scoping: the outcome and the boundaries, confirmed before anything else.
    const one = "You give a lead a feature. Its first ask: the outcome, how you will see it reached, and what is in and out.";
    await caption("1/7", one);
    const lead = await createTask({ title: "Export the board as CSV", description: "Add `sameboard export`, writing the board as CSV.", type: "lead" });
    if (lead !== LEAD) throw new Error(`The lead is task ${lead}, not ${LEAD}.`);
    await goto(`/tasks/${LEAD}?view=conversation`);
    const box = page.getByRole("form", { name: /^Message to / });
    /** Waits for the lead's ask `n` in its box, showing `text`. */
    const asked = async (n, text) => {
      await until(`the lead's ask ${n}`, async () => (await state(LEAD)) === "attention", 60_000);
      await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    };
    /** Waits for your answer to the lead's ask `n`, and for the lead to go on. */
    const answered = async (n) => {
      await page.locator(`[data-answer="${LEAD}-${n}"]`).waitFor({ timeout: 30_000 });
      await until("the lead to go on", async () => (await state(LEAD)) !== "attention", 60_000);
    };
    await asked(1, "Outcome: you can take the board");
    await point(page.getByText("Reached when").filter({ visible: true }).first());
    await hold(one);
    await click(box.getByRole("button", { name: "Approve", exact: true }));
    await answered(1);

    // 2. The critical decisions, in a round, each with its recommendation.
    const two = "Then the decisions that shape the rest, each with its options and the one it recommends.";
    await caption("2/7", two);
    await asked(2, "Two decisions shape the rest");
    await box.getByRole("group", { name: /Which columns/ }).waitFor();
    await point(box.getByRole("group", { name: /Where the export is written/ }));
    await hold(two);
    await click(box.getByRole("button", { name: "Accept all recommended" }));
    await answered(2);

    // 3. Slices, contracts and the rehearsal of their questions; what the Brief cannot answer, asked once.
    const three = "It cuts the slices, writes each one's contract, rehearses their questions, and asks what is left open.";
    await caption("3/7", three);
    await asked(3, "Three slices");
    await point(box.getByRole("group", { name: /Quote the fields: how/ }));
    await hold(three);
    await click(box.getByRole("radio", { name: /^Written in the repository/ }));
    await click(box.getByRole("button", { name: "Send" }));
    await answered(3);

    // 4. The read-back: the Brief, approved; only then the slices are created.
    const four = "Last, the read-back: you read the Brief, with its slices and what the lead may answer without you, and approve it.";
    await caption("4/7", four);
    await asked(4, "The Brief is ready");
    await hold(four, -800);
    await click(page.locator("[data-field=docs-to-read]").getByRole("link", { name: "Brief" }));
    const viewer = page.locator("dialog[data-viewer]");
    await viewer.getByText("Delegation").first().waitFor();
    await hold("The Brief: the outcome, the boundaries, the decisions, the slices and the delegation.", 800);
    await click(viewer.getByRole("button", { name: "Close" }));
    await viewer.waitFor({ state: "hidden" });
    await click(box.getByRole("button", { name: "Approve", exact: true }));
    await answered(4);
    const created = "Approved: it creates the three slices, with create_task, and releases the first.";
    await caption("4/7", created);
    await goto("/");
    const leading = `[data-task='${LEAD}'] [data-field=leading]`;
    await point(await card(leading, "of 3 slices done"));
    await hold(created);

    // 5. A slice asks; the lead answers it; you are never asked.
    const five = "A slice asks. Its ask goes to its lead, not to you: it is under With lead, and nothing waits for you.";
    await caption("5/7", five);
    await point(await card(`[data-state=withLead] [data-task='${ROWS}']`));
    await hold(five);
    // The lead's woken run goes on once told: sent once it has taken its prompt, so the line is not part of it.
    await until("the lead to be woken", async () => prompted(7), 60_000);
    tell(LEAD, "Go on.");
    const leadAnswered = "The lead answers it from its Brief, with answer_task, and the slice goes back to work.";
    await caption("5/7", leadAnswered);
    await until("the slice to resume", async () => (await state(ROWS)) === "doing", 60_000);
    await point(await card(`[data-state=doing] [data-task='${ROWS}']`));
    await hold(leadAnswered);

    // 6. Another slice hands back; the lead passes it on to you.
    const six = "Another slice hands back its pull request. The lead passes it on to you, with pass_to_developer and its recommendation.";
    await caption("6/7", six);
    await point(await card(`[data-state=attention] [data-task='${QUOTING}']`));
    await hold(six, 400);
    await goto(`/tasks/${QUOTING}`);
    const recommendation = page.locator("[data-callout=attention] [data-field=recommendation]");
    await recommendation.waitFor({ timeout: 30_000 });
    await point(recommendation);
    await hold(RECOMMENDATION, -1500);

    // 6. You approve it; the queue merges it; the board counts the slice done.
    const merged = "You approve its pull request. The queue merges it, and the slice is Done.";
    await caption("6/7", merged);
    await box.getByText(`head ${HEAD_SLICE.slice(0, 7)}`).waitFor({ timeout: 30_000 });
    await click(box.getByRole("button", { name: "Approve PR #52" }), { steps: 30, before: 600 });
    await until("the merge to close the slice", async () => (await state(QUOTING)) === "done", 60_000);
    await page.locator("[data-message=system]").filter({ hasText: /merged/i }).first().waitFor();
    await hold(merged);
    await goto("/");
    const counted = "The board counts the lead's slices: 1 of 3 done, one at work, one waiting for both.";
    await caption("6/7", counted);
    await point(await card(leading, "1 of 3 slices done"));
    await hold(counted);

    // 7. `sameboard stats --lead`: the asks it answered, and the ones it passed on to you.
    const seven = "sameboard stats --lead 1: its scoping asks and your picks, the slices\u2019 asks that went to it first, and the one it passed on to you.";
    await caption("7/7", seven);
    const stats = cli("stats", "--lead", String(LEAD));
    await page.evaluate((t) => {
      window.__demoTerminal = t;
      window.__demoShow();
    }, statsExcerpt(stats));
    await page.mouse.move(SIZE.width - 40, SIZE.height - 40, { steps: 12 });
    await hold(seven, 5000);
  }

  if (SCENARIO === "first") {
    // 0. The empty board.
    await goto("/");
    await page.getByRole("button", { name: "New task" }).waitFor();
    const opening = "Sameboard: one board for you and your agents. Every task has an outcome.";
    await caption(null, opening);
    await hold(opening);

    // 1. A task of yours, and an agent's task that waits for it.
    const one = "You add a task of your own, and an agent's task that needs it.";
    await caption("1/5", one);
    const mine = await createTask({ title: "Grant read access to the exports bucket", description: "The export job writes to the bucket; it needs the role first.", type: "human" });
    await goto("/");
    const agents = await createTask({
      title: "Export the board as CSV",
      description: "Add `sameboard export` writing every task as CSV.",
      type: "builder",
      dependsOn: mine,
    });
    await goto("/");
    const waited = page.getByRole("region", { name: "Agents wait for you" });
    await waited.locator(`li[data-task='${mine}']`).waitFor();
    await page.locator(`li[data-task='${agents}'] [data-field=held]`).first().waitFor();
    const oneSeen = "The board says so: the agent's task waits for yours, under Agents wait for you.";
    await caption("1/5", oneSeen);
    await point(waited.locator(`li[data-task='${mine}'] [data-field=waited-for-by]`));
    await hold(oneSeen);

    // 2. You close yours; the agent starts.
    const two = "You close yours. The agent's task is no longer held, and an agent starts on it.";
    await caption("5/7", two);
    await goto(`/tasks/${mine}`);
    const rail = page.getByRole("complementary", { name: "Task rail" });
    await click(rail.getByRole("button", { name: "Start" }));
    await click(rail.getByRole("button", { name: "Close as done" }));
    await click(rail.getByRole("button", { name: "Yes, close as Done" }));
    await until("your task to close", async () => (await state(mine)) === "done");
    await rail.getByRole("button", { name: "Reopen" }).waitFor();
    await goto("/");
    await until("the agent's task to start", async () => ["doing", "attention"].includes(await state(agents)));
    await page.locator(`[data-state=doing] [data-task='${agents}'], [data-state=attention] [data-task='${agents}']`).first().waitFor();
    await hold(two);

    // 3. Its plan in a doc, and a decision with options; you read the plan and pick one.
    const three = "It writes its plan in a doc and asks you a decision. You read the plan, then pick an option.";
    await caption("6/7", three);
    await until("the agent's question", async () => (await state(agents)) === "attention", 60_000);
    await goto(`/tasks/${agents}`);
    const box = page.getByRole("form", { name: /^Message to / });
    await box.getByRole("group", { name: /Where the export is written/ }).waitFor();
    await hold(three);
    // The doc the ask names, opened from the ask itself.
    await click(page.locator("[data-field=docs-to-read]").getByRole("link", { name: "Plan" }));
    const viewer = page.locator("dialog[data-viewer]");
    await viewer.getByText("Acceptance criteria").first().waitFor();
    await hold("The plan opens over the page: its acceptance criteria and how it will be built.", 1200);
    await click(viewer.getByRole("button", { name: "Close" }));
    await viewer.waitFor({ state: "hidden" });
    await box.getByRole("group", { name: /Where the export is written/ }).waitFor();
    await click(box.getByRole("radio", { name: /^Standard output/ }));
    await click(box.getByRole("button", { name: "Send" }));
    await page.locator(`[data-answer="${agents}-1"]`).waitFor();
    await until("the agent to resume", async () => (await state(agents)) === "doing");
    await hold("The agent goes on with your choice.");

    // 4. Its pull request fails CI, and goes back to the agent by itself.
    const four = "Its pull request fails CI. Sameboard sends it back to the agent by itself; you are not asked.";
    await caption("6/7", four);
    const record = join(home, "agent.jsonl");
    const prompts = () => (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter((l) => l.includes('"event":"prompt"')).length : 0);
    // The third run's prompt is the nudge: the failed check, answered on the agent's hand-back without the developer.
    await until("the nudge for the failed check", async () => prompts() >= 3, 60_000);
    await page.getByRole("region", { name: "Pull requests" }).getByRole("link", { name: "acme/widgets#42" }).waitFor();
    const nudge = page.locator("[data-message]").filter({ hasText: "CI failed on" }).first();
    await nudge.waitFor();
    await point(nudge);
    // The agent pushes its fix; its checks run.
    github(HEAD_FIXED, RUNNING);
    await hold(four, 800);

    // 5. You approve; the queue waits for CI, then merges; the task closes.
    const five = "It hands back. You approve the pull request: the queue waits for its checks, merges it, and the merge closes the task.";
    await caption("7/7", five);
    await until("the hand-back after the fix", async () => (await state(agents)) === "attention", 60_000);
    const prs = page.getByRole("region", { name: "Pull requests" });
    // The ask's own Approve, at the head GitHub gave last: the one in view, at the top of the conversation.
    await box.getByText(`head ${HEAD_FIXED.slice(0, 7)}`).waitFor({ timeout: 30_000 });
    const approve = box.getByRole("button", { name: "Approve PR #42" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await hold(five);
    await click(approve, { steps: 45, before: 900 });
    await prs.locator("[data-field=pr-approved]").waitFor();
    await page.locator("[data-field=pr-queue]").filter({ hasText: "waiting for CI" }).first().waitFor();
    await hold("Approved: next in the queue, waiting for CI.", 800);
    // The checks pass: the queue merges it at its next round.
    github(HEAD_FIXED, PASSED);
    await until("the merge to close the task", async () => (await state(agents)) === "done", 60_000);
    await page.locator("[data-message=system]").filter({ hasText: /merged/i }).first().waitFor();
    await hold("Merged, and the task is Done.", 800);
    await goto("/");
    await page.getByRole("checkbox", { name: "Show closed" }).click();
    await page.getByRole("region", { name: "Done" }).locator(`li[data-task='${agents}']`).waitFor();
    const end = "Both tasks Done: yours, and the agent's, closed by its merged pull request.";
    await caption(null, end);
    await hold(end, 600);
  } else await playLead();

  const video = page.video();
  await context.close();
  const webm = join(OUT, `${NAME}.webm`);
  mkdirSync(OUT, { recursive: true });
  renameSync(await video.path(), webm);
  const webp = join(OUT, `${NAME}.webp`);
  const filter = `fps=${FPS},scale=${PICTURE_WIDTH}:-1:flags=lanczos`;
  if (FFMPEG_WEBP) {
    const r = has("ffmpeg", ["-y", "-loglevel", "error", "-i", webm, "-vf", filter, "-c:v", "libwebp_anim", "-lossless", "0", "-q:v", "70", "-loop", "0", "-an", webp]);
    if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  } else {
    const frames = join(home, "frames");
    mkdirSync(frames);
    const r = has("ffmpeg", ["-loglevel", "error", "-i", webm, "-vf", filter, join(frames, "%05d.png")]);
    if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
    const files = readdirSync(frames).sort().map((f) => join(frames, f));
    const w = has("img2webp", ["-loop", "0", "-lossy", "-q", "70", "-m", "4", "-d", String(1000 / FPS), "-o", webp, ...files]);
    if (w.status !== 0) throw new Error(`img2webp: ${w.stderr}`);
  }
  const mb = (statSync(webp).size / 1e6).toFixed(1);
  console.log(`The walk-through: ${webp} (${mb} MB), from ${webm}.`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  console.error(`What the daemon said:\n${said.slice(-30).join("\n")}`);
  process.exitCode = 1;
} finally {
  await cleanup();
}
